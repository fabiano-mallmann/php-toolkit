import * as net from 'net';
import * as path from 'path';
import { ChildProcess, spawn } from 'child_process';
import {
	LoggingDebugSession,
	InitializedEvent,
	StoppedEvent,
	TerminatedEvent,
	ThreadEvent,
	OutputEvent,
	Thread,
	Scope,
	Source,
	StackFrame,
	Handles,
	Breakpoint
} from '@vscode/debugadapter';
import { DebugProtocol } from '@vscode/debugprotocol';
import { DbgpConnection, DbgpResponse } from './dbgpConnection';
import { PathMapper } from './pathMapper';

const FRAME_ID_MULTIPLIER = 100000;

interface LaunchArgs extends DebugProtocol.LaunchRequestArguments {
	port?: number;
	stopOnEntry?: boolean;
	pathMappings?: { serverPath: string; localPath: string }[];
	program?: string;
	runtimeExecutable?: string;
	runtimeArgs?: string[];
	args?: string[];
	cwd?: string;
	log?: boolean;
	serve?: { docroot: string; port?: number; router?: string };
}

interface AttachArgs extends DebugProtocol.AttachRequestArguments {
	port?: number;
	stopOnEntry?: boolean;
	pathMappings?: { serverPath: string; localPath: string }[];
	log?: boolean;
}

type VariableHandle =
	| { kind: 'context'; contextId: number; frameLevel: number; threadId: number }
	| { kind: 'property'; fullName: string; contextId: number; frameLevel: number; threadId: number };

interface StoredBreakpoint {
	line: number;
	condition?: string;
}

interface ThreadState {
	threadId: number;
	connection: DbgpConnection;
	started: boolean;
	lastStepWasContinuation: boolean;
}

const EXCEPTION_FILTER = 'throwable';

/**
 * A DAP debug session bridging to one or more Xdebug (DBGp) engine connections.
 * Each incoming DBGp connection (one per PHP request/process) is surfaced as its
 * own DAP thread, so multiple concurrent web requests can be debugged at once.
 */
export class PhpDebugSession extends LoggingDebugSession {
	private server: net.Server | undefined;
	private childProcess: ChildProcess | undefined;
	private pathMapper = new PathMapper();

	private configurationDone = false;
	private isLaunchMode = false;
	private stopOnEntry = false;
	private verbose = false;

	private readonly threads = new Map<number, ThreadState>();
	private nextThreadId = 1;

	private readonly breakpointsByFile = new Map<string, StoredBreakpoint[]>();
	private exceptionFilters = new Set<string>();

	private variableHandles = new Handles<VariableHandle>();

	constructor() {
		super();
		this.setDebuggerLinesStartAt1(true);
		this.setDebuggerColumnsStartAt1(false);
	}

	private log(msg: string) {
		if (this.verbose) {
			this.sendEvent(new OutputEvent(`[php-toolkit] ${msg}\n`, 'console'));
		}
	}

	private encodeFrame(threadId: number, level: number): number {
		return threadId * FRAME_ID_MULTIPLIER + level;
	}

	private decodeFrame(frameId: number): { threadId: number; level: number } {
		return { threadId: Math.floor(frameId / FRAME_ID_MULTIPLIER), level: frameId % FRAME_ID_MULTIPLIER };
	}

	protected initializeRequest(response: DebugProtocol.InitializeResponse): void {
		response.body = response.body ?? {};
		response.body.supportsConfigurationDoneRequest = true;
		response.body.supportsEvaluateForHovers = true;
		response.body.supportsConditionalBreakpoints = true;
		response.body.exceptionBreakpointFilters = [
			{ filter: EXCEPTION_FILTER, label: 'Uncaught Exceptions/Errors', default: false }
		];
		this.sendResponse(response);
		this.sendEvent(new InitializedEvent());
	}

	private startServer(port: number): Promise<void> {
		return new Promise((resolve, reject) => {
			this.server = net.createServer((socket) => this.onEngineConnected(socket));
			this.server.once('error', reject);
			this.server.listen(port, '0.0.0.0', () => resolve());
		});
	}

	private xdebugIniArgs(port: number): string[] {
		return [
			'-dxdebug.mode=debug',
			'-dxdebug.start_with_request=yes',
			'-dxdebug.client_host=127.0.0.1',
			`-dxdebug.client_port=${port}`
		];
	}

	private spawnPhpProcess(exe: string, fullArgs: string[], cwd: string | undefined): void {
		this.childProcess = spawn(exe, fullArgs, { cwd });
		this.childProcess.stdout?.on('data', (d) => this.sendEvent(new OutputEvent(d.toString(), 'stdout')));
		this.childProcess.stderr?.on('data', (d) => this.sendEvent(new OutputEvent(d.toString(), 'stderr')));
		this.childProcess.on('error', (err) => this.sendEvent(new OutputEvent(`Falha ao iniciar PHP: ${err.message}\n`, 'stderr')));
		this.childProcess.on('exit', (code) => {
			this.log(`processo PHP finalizado (code=${code})`);
			if (this.threads.size === 0) {
				this.sendEvent(new TerminatedEvent());
			}
		});
	}

	protected async launchRequest(response: DebugProtocol.LaunchResponse, args: LaunchArgs): Promise<void> {
		this.verbose = Boolean(args.log);
		this.stopOnEntry = Boolean(args.stopOnEntry);
		this.pathMapper = new PathMapper(args.pathMappings ?? []);

		try {
			await this.startServer(args.port ?? 9003);
		} catch (err) {
			this.sendErrorResponse(response, 1001, `Não foi possível abrir a porta de debug: ${(err as Error).message}`);
			return;
		}

		const exe = args.runtimeExecutable ?? 'php';
		if (args.program) {
			this.isLaunchMode = true;
			const iniArgs = this.xdebugIniArgs(args.port ?? 9003);
			const fullArgs = [...(args.runtimeArgs ?? []), ...iniArgs, args.program, ...(args.args ?? [])];
			this.spawnPhpProcess(exe, fullArgs, args.cwd);
		} else if (args.serve) {
			this.isLaunchMode = false;
			const servePort = args.serve.port ?? 8080;
			const iniArgs = this.xdebugIniArgs(args.port ?? 9003);
			const fullArgs = [
				...(args.runtimeArgs ?? []),
				...iniArgs,
				'-S',
				`127.0.0.1:${servePort}`,
				'-t',
				args.serve.docroot,
				...(args.serve.router ? [args.serve.router] : [])
			];
			this.spawnPhpProcess(exe, fullArgs, args.cwd ?? args.serve.docroot);
			this.sendEvent(new OutputEvent(`PHP built-in server: http://127.0.0.1:${servePort}\n`, 'console'));
		}

		this.sendResponse(response);
	}

	protected async attachRequest(response: DebugProtocol.AttachResponse, args: AttachArgs): Promise<void> {
		this.verbose = Boolean(args.log);
		this.stopOnEntry = Boolean(args.stopOnEntry);
		this.pathMapper = new PathMapper(args.pathMappings ?? []);
		this.isLaunchMode = false;

		try {
			await this.startServer(args.port ?? 9003);
		} catch (err) {
			this.sendErrorResponse(response, 1001, `Não foi possível abrir a porta de debug: ${(err as Error).message}`);
			return;
		}
		this.sendResponse(response);
	}

	private onEngineConnected(socket: net.Socket): void {
		const threadId = this.nextThreadId++;
		const conn = new DbgpConnection(socket, this.verbose ? (m) => this.log(m) : undefined);
		const state: ThreadState = { threadId, connection: conn, started: false, lastStepWasContinuation: false };
		this.threads.set(threadId, state);

		conn.once('init', (initPacket) => {
			this.log(`engine conectado (thread ${threadId}): ${initPacket?.['@_fileuri'] ?? '?'}`);
			this.sendEvent(new ThreadEvent('started', threadId));
			void this.initializeEngine(state);
		});
		conn.on('stream', (pkt) => {
			const text = pkt['#text'] ? Buffer.from(pkt['#text'], 'base64').toString('utf8') : '';
			const category = pkt['@_type'] === 'stderr' ? 'stderr' : 'stdout';
			if (text) {
				this.sendEvent(new OutputEvent(text, category));
			}
		});
		conn.on('close', () => {
			this.log(`engine desconectado (thread ${threadId})`);
			this.threads.delete(threadId);
			this.sendEvent(new ThreadEvent('exited', threadId));
			if (this.isLaunchMode && this.threads.size === 0) {
				this.sendEvent(new TerminatedEvent());
			}
		});
		conn.on('error', (err: Error) => this.log(`erro (thread ${threadId}): ${err.message}`));
	}

	private async initializeEngine(state: ThreadState): Promise<void> {
		try {
			await state.connection.send('feature_set', ['-n', 'max_children', '-v', '64']);
			await state.connection.send('feature_set', ['-n', 'max_data', '-v', '8192']);
			await state.connection.send('feature_set', ['-n', 'max_depth', '-v', '4']);
			await state.connection.send('stdout', ['-c', '1']);
			await state.connection.send('stderr', ['-c', '1']);
		} catch (err) {
			this.log(`falha na negociação de features (thread ${state.threadId}): ${(err as Error).message}`);
		}
		if (this.configurationDone) {
			await this.startThread(state);
		}
	}

	private async startThread(state: ThreadState): Promise<void> {
		if (state.started) {
			return;
		}
		state.started = true;

		for (const [localPath, breakpoints] of this.breakpointsByFile) {
			await this.applyBreakpointsForFile(state.connection, localPath, breakpoints);
		}
		await this.applyExceptionBreakpoints(state.connection);

		if (this.stopOnEntry) {
			this.sendEvent(new StoppedEvent('entry', state.threadId));
		} else {
			void this.resume(state, 'run');
		}
	}

	protected setBreakPointsRequest(
		response: DebugProtocol.SetBreakpointsResponse,
		args: DebugProtocol.SetBreakpointsArguments
	): void {
		const localPath = args.source.path;
		if (!localPath) {
			response.body = { breakpoints: [] };
			this.sendResponse(response);
			return;
		}
		const stored: StoredBreakpoint[] = (args.breakpoints ?? []).map((b) => ({ line: b.line, condition: b.condition }));
		this.breakpointsByFile.set(localPath, stored);

		void (async () => {
			for (const state of this.threads.values()) {
				if (state.started) {
					await this.applyBreakpointsForFile(state.connection, localPath, stored);
				}
			}
			response.body = { breakpoints: stored.map((b) => new Breakpoint(true, b.line)) };
			this.sendResponse(response);
		})();
	}

	private async applyBreakpointsForFile(connection: DbgpConnection, localPath: string, breakpoints: StoredBreakpoint[]): Promise<void> {
		const fileUri = this.pathMapper.localToDbgpUri(localPath);
		for (const bp of breakpoints) {
			try {
				await connection.send('breakpoint_set', ['-t', 'line', '-f', fileUri, '-n', String(bp.line)], bp.condition);
			} catch (err) {
				this.log(`falha ao definir breakpoint ${localPath}:${bp.line}: ${(err as Error).message}`);
			}
		}
	}

	protected setExceptionBreakPointsRequest(
		response: DebugProtocol.SetExceptionBreakpointsResponse,
		args: DebugProtocol.SetExceptionBreakpointsArguments
	): void {
		this.exceptionFilters = new Set(args.filters);
		void (async () => {
			for (const state of this.threads.values()) {
				if (state.started) {
					await this.applyExceptionBreakpoints(state.connection);
				}
			}
			this.sendResponse(response);
		})();
	}

	private async applyExceptionBreakpoints(connection: DbgpConnection): Promise<void> {
		if (this.exceptionFilters.has(EXCEPTION_FILTER)) {
			try {
				await connection.send('breakpoint_set', ['-t', 'exception', '-x', 'Throwable']);
			} catch (err) {
				this.log(`falha ao definir exception breakpoint: ${(err as Error).message}`);
			}
		}
	}

	protected configurationDoneRequest(response: DebugProtocol.ConfigurationDoneResponse): void {
		this.configurationDone = true;
		this.sendResponse(response);
		for (const state of this.threads.values()) {
			void this.startThread(state);
		}
	}

	protected threadsRequest(response: DebugProtocol.ThreadsResponse): void {
		response.body = {
			threads: Array.from(this.threads.values()).map((s) => new Thread(s.threadId, `Request #${s.threadId}`))
		};
		this.sendResponse(response);
	}

	protected async stackTraceRequest(
		response: DebugProtocol.StackTraceResponse,
		args: DebugProtocol.StackTraceArguments
	): Promise<void> {
		const state = this.threads.get(args.threadId);
		if (!state) {
			response.body = { stackFrames: [], totalFrames: 0 };
			this.sendResponse(response);
			return;
		}
		try {
			const res = await state.connection.send('stack_get');
			const frames: DbgpResponse[] = res.stack ?? [];
			const stackFrames = frames.map((f) => {
				const level = parseInt(f['@_level'], 10);
				const localPath = this.pathMapper.dbgpUriToLocal(f['@_filename']);
				const line = parseInt(f['@_lineno'], 10) || 1;
				const name = f['@_where'] || (level === 0 ? '{main}' : '?');
				return new StackFrame(this.encodeFrame(args.threadId, level), name, new Source(path.basename(localPath), localPath), line);
			});
			response.body = { stackFrames, totalFrames: stackFrames.length };
		} catch (err) {
			response.body = { stackFrames: [], totalFrames: 0 };
			this.log(`stack_get falhou: ${(err as Error).message}`);
		}
		this.sendResponse(response);
	}

	protected async scopesRequest(
		response: DebugProtocol.ScopesResponse,
		args: DebugProtocol.ScopesArguments
	): Promise<void> {
		const { threadId, level } = this.decodeFrame(args.frameId);
		const state = this.threads.get(threadId);
		if (!state) {
			response.body = { scopes: [] };
			this.sendResponse(response);
			return;
		}
		try {
			const res = await state.connection.send('context_names', ['-d', String(level)]);
			const contexts: DbgpResponse[] = Array.isArray(res.context) ? res.context : res.context ? [res.context] : [];
			const scopes = contexts.map((ctx) => {
				const contextId = parseInt(ctx['@_id'], 10);
				const handle = this.variableHandles.create({ kind: 'context', contextId, frameLevel: level, threadId });
				return new Scope(ctx['@_name'] ?? `Context ${contextId}`, handle, contextId !== 0);
			});
			response.body = { scopes };
		} catch (err) {
			response.body = { scopes: [] };
			this.log(`context_names falhou: ${(err as Error).message}`);
		}
		this.sendResponse(response);
	}

	private formatValue(p: DbgpResponse): string {
		const type = p['@_type'] ?? 'mixed';
		if (type === 'array') {
			return `array (${p['@_numchildren'] ?? p.property?.length ?? 0})`;
		}
		if (type === 'object') {
			const cls = p['@_classname'] ?? 'object';
			return `${cls} (${p['@_numchildren'] ?? p.property?.length ?? 0})`;
		}
		if (type === 'uninitialized') {
			return 'uninitialized';
		}
		if (type === 'null') {
			return 'null';
		}
		const raw = p['#text'];
		if (raw === undefined) {
			return type === 'string' ? '""' : '';
		}
		const text = p['@_encoding'] === 'base64' ? Buffer.from(String(raw), 'base64').toString('utf8') : String(raw);
		return type === 'string' ? `"${text}"` : text;
	}

	private propertyToVariable(p: DbgpResponse, contextId: number, frameLevel: number, threadId: number): DebugProtocol.Variable {
		const name = p['@_name'] ?? p['@_fullname'] ?? '?';
		const hasChildren = p['@_children'] === '1' || (Array.isArray(p.property) && p.property.length > 0);
		const variablesReference = hasChildren
			? this.variableHandles.create({
					kind: 'property',
					fullName: p['@_fullname'] ?? name,
					contextId,
					frameLevel,
					threadId
			  })
			: 0;
		return {
			name,
			value: this.formatValue(p),
			type: p['@_type'],
			variablesReference
		};
	}

	protected async variablesRequest(
		response: DebugProtocol.VariablesResponse,
		args: DebugProtocol.VariablesArguments
	): Promise<void> {
		const handle = this.variableHandles.get(args.variablesReference);
		const state = handle ? this.threads.get(handle.threadId) : undefined;
		if (!handle || !state) {
			response.body = { variables: [] };
			this.sendResponse(response);
			return;
		}
		try {
			let properties: DbgpResponse[] = [];
			if (handle.kind === 'context') {
				const res = await state.connection.send('context_get', ['-d', String(handle.frameLevel), '-c', String(handle.contextId)]);
				properties = res.property ?? [];
			} else {
				const res = await state.connection.send('property_get', [
					'-d', String(handle.frameLevel),
					'-c', String(handle.contextId),
					'-n', handle.fullName
				]);
				const root: DbgpResponse | undefined = res.property?.[0];
				properties = root?.property ?? [];
			}
			response.body = {
				variables: properties.map((p) => this.propertyToVariable(p, handle.contextId, handle.frameLevel, handle.threadId))
			};
		} catch (err) {
			response.body = { variables: [] };
			this.log(`variables falhou: ${(err as Error).message}`);
		}
		this.sendResponse(response);
	}

	private async resume(state: ThreadState, command: 'run' | 'step_over' | 'step_into' | 'step_out'): Promise<void> {
		state.lastStepWasContinuation = command !== 'run';
		try {
			const res = await state.connection.send(command);
			this.handleContinuationResult(state, res);
		} catch (err) {
			this.log(`comando ${command} falhou (thread ${state.threadId}): ${(err as Error).message}`);
		}
	}

	private handleContinuationResult(state: ThreadState, res: DbgpResponse): void {
		const status = res['@_status'];
		this.variableHandles.reset();
		if (status === 'break') {
			const reason = state.lastStepWasContinuation ? 'step' : 'breakpoint';
			this.sendEvent(new StoppedEvent(reason, state.threadId));
		} else if (status === 'stopping' || status === 'stopped') {
			void state.connection.send('stop').catch(() => undefined);
			state.connection.close();
		}
	}

	protected continueRequest(response: DebugProtocol.ContinueResponse, args: DebugProtocol.ContinueArguments): void {
		response.body = { allThreadsContinued: false };
		this.sendResponse(response);
		const state = this.threads.get(args.threadId);
		if (state) {
			void this.resume(state, 'run');
		}
	}

	protected nextRequest(response: DebugProtocol.NextResponse, args: DebugProtocol.NextArguments): void {
		this.sendResponse(response);
		const state = this.threads.get(args.threadId);
		if (state) {
			void this.resume(state, 'step_over');
		}
	}

	protected stepInRequest(response: DebugProtocol.StepInResponse, args: DebugProtocol.StepInArguments): void {
		this.sendResponse(response);
		const state = this.threads.get(args.threadId);
		if (state) {
			void this.resume(state, 'step_into');
		}
	}

	protected stepOutRequest(response: DebugProtocol.StepOutResponse, args: DebugProtocol.StepOutArguments): void {
		this.sendResponse(response);
		const state = this.threads.get(args.threadId);
		if (state) {
			void this.resume(state, 'step_out');
		}
	}

	protected pauseRequest(response: DebugProtocol.PauseResponse, args: DebugProtocol.PauseArguments): void {
		this.sendResponse(response);
		const state = this.threads.get(args.threadId);
		if (state) {
			void state.connection
				.send('break')
				.then((res) => this.handleContinuationResult(state, res))
				.catch(() => undefined);
		}
	}

	protected async evaluateRequest(
		response: DebugProtocol.EvaluateResponse,
		args: DebugProtocol.EvaluateArguments
	): Promise<void> {
		const { threadId, level } = args.frameId !== undefined ? this.decodeFrame(args.frameId) : { threadId: -1, level: 0 };
		const state = this.threads.get(threadId);
		if (!state) {
			this.sendErrorResponse(response, 1002, 'Nenhuma sessão de debug ativa para este frame.');
			return;
		}
		try {
			const res = await state.connection.send('eval', ['-d', String(level)], args.expression);
			const prop: DbgpResponse | undefined = res.property?.[0];
			if (!prop) {
				response.body = { result: '', variablesReference: 0 };
			} else {
				response.body = {
					result: this.formatValue(prop),
					variablesReference:
						prop['@_children'] === '1'
							? this.variableHandles.create({
									kind: 'property',
									fullName: prop['@_fullname'] ?? args.expression,
									contextId: 0,
									frameLevel: level,
									threadId
							  })
							: 0
				};
			}
		} catch (err) {
			response.body = { result: `<erro: ${(err as Error).message}>`, variablesReference: 0 };
		}
		this.sendResponse(response);
	}

	protected async disconnectRequest(response: DebugProtocol.DisconnectResponse): Promise<void> {
		for (const state of this.threads.values()) {
			try {
				await state.connection.send('stop');
			} catch {
				/* ignore */
			}
			state.connection.close();
		}
		this.threads.clear();
		this.server?.close();
		this.server = undefined;
		if (this.childProcess && !this.childProcess.killed) {
			this.childProcess.kill();
		}
		this.sendResponse(response);
	}
}
