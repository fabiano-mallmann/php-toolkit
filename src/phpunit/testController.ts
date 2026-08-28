import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { spawn } from 'child_process';
import { XMLParser } from 'fast-xml-parser';
import { discoverTests } from './testDiscovery';
import { resolveVendorBin } from '../util/vendorBin';

const junitParser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	textNodeName: '#text',
	isArray: (name) => name === 'testsuite' || name === 'testcase'
});

interface TestMeta {
	uri: vscode.Uri;
	fqcn: string;
	method?: string;
}

function getConfig() {
	const cfg = vscode.workspace.getConfiguration('phptoolkit');
	return {
		enable: cfg.get<boolean>('phpunit.enable', true),
		phpunitPath: cfg.get<string>('phpunit.phpunitPath', ''),
		args: cfg.get<string[]>('phpunit.args', []),
		testFilePattern: cfg.get<string>('phpunit.testFilePattern', '**/*Test.php'),
		executablePath: cfg.get<string>('executablePath', 'php')
	};
}

function resolvePhpunit(cwd: string): { command: string; prefixArgs: string[] } {
	const cfg = getConfig();
	return resolveVendorBin(cwd, 'phpunit', cfg.phpunitPath, cfg.executablePath);
}

function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectTestCases(root: any): any[] {
	const acc: any[] = [];
	const visit = (node: any) => {
		if (!node) return;
		const suites: any[] = node.testsuite ?? [];
		for (const s of suites) {
			visit(s);
			for (const tc of s.testcase ?? []) {
				acc.push(tc);
			}
		}
	};
	visit(root);
	return acc;
}

export class PhpUnitTestProvider implements vscode.Disposable {
	private readonly controller: vscode.TestController;
	private readonly disposables: vscode.Disposable[] = [];
	private readonly fileItems = new Map<string, vscode.TestItem>();
	private readonly meta = new Map<string, TestMeta>();

	constructor() {
		this.controller = vscode.tests.createTestController('phptoolkit.phpunit', 'PHPUnit');
		this.controller.resolveHandler = async (item) => {
			if (!item) {
				await this.discoverAll();
			}
		};
		this.controller.refreshHandler = () => this.discoverAll();

		const runProfile = this.controller.createRunProfile(
			'Run',
			vscode.TestRunProfileKind.Run,
			(request, token) => this.runHandler(request, token, false),
			true
		);
		const debugProfile = this.controller.createRunProfile(
			'Debug',
			vscode.TestRunProfileKind.Debug,
			(request, token) => this.runHandler(request, token, true),
			true
		);

		const watcher = vscode.workspace.createFileSystemWatcher(getConfig().testFilePattern);
		this.disposables.push(
			this.controller,
			runProfile,
			debugProfile,
			watcher,
			watcher.onDidCreate((uri) => void this.discoverFile(uri)),
			watcher.onDidChange((uri) => void this.discoverFile(uri)),
			watcher.onDidDelete((uri) => this.removeFile(uri))
		);

		void this.discoverAll();
	}

	private async discoverAll(): Promise<void> {
		const cfg = getConfig();
		if (!cfg.enable) {
			return;
		}
		const files = await vscode.workspace.findFiles(cfg.testFilePattern, '**/{vendor,node_modules}/**', 2000);
		await Promise.all(files.map((uri) => this.discoverFile(uri)));
	}

	private removeFile(uri: vscode.Uri): void {
		const key = uri.toString();
		const item = this.fileItems.get(key);
		if (item) {
			this.controller.items.delete(item.id);
			this.fileItems.delete(key);
		}
		for (const id of Array.from(this.meta.keys())) {
			if (id.startsWith(`${key}::`)) {
				this.meta.delete(id);
			}
		}
	}

	private async discoverFile(uri: vscode.Uri): Promise<void> {
		let text: string;
		try {
			const bytes = await vscode.workspace.fs.readFile(uri);
			text = Buffer.from(bytes).toString('utf8');
		} catch {
			return;
		}

		const classes = discoverTests(text);
		if (classes.length === 0 || classes.every((c) => c.methods.length === 0)) {
			this.removeFile(uri);
			return;
		}

		this.removeFile(uri);
		const fileId = uri.toString();
		const fileItem = this.controller.createTestItem(fileId, path.basename(uri.fsPath), uri);
		this.controller.items.add(fileItem);
		this.fileItems.set(fileId, fileItem);

		for (const cls of classes) {
			const classId = `${fileId}::${cls.fqcn}`;
			const classItem = this.controller.createTestItem(classId, cls.name, uri);
			classItem.range = new vscode.Range(cls.line, 0, cls.line, 0);
			this.meta.set(classId, { uri, fqcn: cls.fqcn });
			fileItem.children.add(classItem);

			for (const method of cls.methods) {
				const methodId = `${classId}::${method.name}`;
				const methodItem = this.controller.createTestItem(methodId, method.name, uri);
				methodItem.range = new vscode.Range(method.line, 0, method.line, 0);
				this.meta.set(methodId, { uri, fqcn: cls.fqcn, method: method.name });
				classItem.children.add(methodItem);
			}
		}
	}

	private collectLeaves(items: vscode.TestItem[]): vscode.TestItem[] {
		const leaves: vscode.TestItem[] = [];
		const visit = (item: vscode.TestItem) => {
			if (item.children.size > 0) {
				item.children.forEach(visit);
			} else {
				leaves.push(item);
			}
		};
		items.forEach(visit);
		return leaves;
	}

	private async runHandler(
		request: vscode.TestRunRequest,
		token: vscode.CancellationToken,
		debug: boolean
	): Promise<void> {
		const run = this.controller.createTestRun(request);
		const roots: vscode.TestItem[] = [];
		if (request.include) {
			roots.push(...request.include);
		} else {
			this.controller.items.forEach((item) => roots.push(item));
		}
		const leaves = this.collectLeaves(roots).filter((item) => !request.exclude?.includes(item));
		for (const item of leaves) {
			run.started(item);
		}

		if (leaves.length === 0) {
			run.end();
			return;
		}

		const anyMeta = this.meta.get(leaves[0].id);
		const folder = anyMeta ? vscode.workspace.getWorkspaceFolder(anyMeta.uri) : vscode.workspace.workspaceFolders?.[0];
		const cwd = folder?.uri.fsPath ?? process.cwd();

		if (debug) {
			await this.debugLeaves(leaves, folder, cwd);
			for (const item of leaves) {
				run.skipped(item);
			}
			run.appendOutput('Debug session launched — see the Debug Console for PHPUnit output.\r\n');
			run.end();
			return;
		}

		const { command, prefixArgs, target } = this.buildTarget(leaves, cwd);
		const junitFile = path.join(os.tmpdir(), `phptoolkit-phpunit-${Date.now()}.xml`);
		const cfg = getConfig();

		await new Promise<void>((resolve) => {
			const child = spawn(command, [...prefixArgs, ...target, '--log-junit', junitFile, ...cfg.args], { cwd });
			child.stdout?.on('data', (d) => run.appendOutput(d.toString().replace(/\r?\n/g, '\r\n')));
			child.stderr?.on('data', (d) => run.appendOutput(d.toString().replace(/\r?\n/g, '\r\n')));
			child.on('close', () => resolve());
			child.on('error', (err) => {
				run.appendOutput(`Falha ao executar phpunit: ${err.message}\r\n`);
				resolve();
			});
			token.onCancellationRequested(() => child.kill());
		});

		this.applyJunitResults(junitFile, run);
		try {
			fs.unlinkSync(junitFile);
		} catch {
			/* ignore */
		}
		run.end();
	}

	/** Builds the phpunit CLI target args for the requested leaves (best-effort; falls back to running the whole suite). */
	private buildTarget(leaves: vscode.TestItem[], cwd: string): { command: string; prefixArgs: string[]; target: string[] } {
		const { command, prefixArgs } = resolvePhpunit(cwd);
		const uris = new Set(leaves.map((l) => this.meta.get(l.id)?.uri.fsPath));

		if (leaves.length === 1) {
			const meta = this.meta.get(leaves[0].id);
			if (meta) {
				const target = meta.method ? ['--filter', `/::${escapeRegex(meta.method)}$/`, meta.uri.fsPath] : [meta.uri.fsPath];
				return { command, prefixArgs, target };
			}
		}
		if (uris.size === 1) {
			const [file] = uris;
			return { command, prefixArgs, target: file ? [file] : [] };
		}
		return { command, prefixArgs, target: [] };
	}

	private applyJunitResults(junitFile: string, run: vscode.TestRun): void {
		let xml: string;
		try {
			xml = fs.readFileSync(junitFile, 'utf8');
		} catch (err) {
			run.appendOutput(`Não foi possível ler o relatório JUnit: ${(err as Error).message}\r\n`);
			return;
		}
		const parsed = junitParser.parse(xml);
		const root = parsed.testsuites ?? parsed;
		const testcases = collectTestCases(root);

		const byKey = new Map<string, vscode.TestItem>();
		for (const [id, meta] of this.meta) {
			if (meta.method) {
				byKey.set(`${meta.fqcn}::${meta.method}`, this.findItemById(id));
			}
		}

		for (const tc of testcases) {
			const classname = tc['@_class'] ?? tc['@_classname'];
			const name = tc['@_name'];
			const item = byKey.get(`${classname}::${name}`);
			if (!item) {
				continue;
			}
			const durationMs = tc['@_time'] ? Math.round(parseFloat(tc['@_time']) * 1000) : undefined;
			if (tc.failure || tc.error) {
				const problem = tc.failure ?? tc.error;
				const message = typeof problem === 'string' ? problem : problem['#text'] ?? problem['@_message'] ?? 'Test failed';
				run.failed(item, new vscode.TestMessage(String(message)), durationMs);
			} else if (tc.skipped !== undefined) {
				run.skipped(item);
			} else {
				run.passed(item, durationMs);
			}
		}
	}

	private findItemById(id: string): vscode.TestItem {
		const parts = id.split('::');
		let collection: vscode.TestItemCollection = this.controller.items;
		let item: vscode.TestItem | undefined;
		let currentId = '';
		for (const part of parts) {
			currentId = currentId ? `${currentId}::${part}` : part;
			item = collection.get(currentId);
			if (!item) {
				break;
			}
			collection = item.children;
		}
		return item as vscode.TestItem;
	}

	private async debugLeaves(leaves: vscode.TestItem[], folder: vscode.WorkspaceFolder | undefined, cwd: string): Promise<void> {
		const { prefixArgs } = resolvePhpunit(cwd);
		if (prefixArgs.length === 0) {
			void vscode.window.showWarningMessage(
				'PHP Toolkit: não encontrei vendor/bin/phpunit para debugar. Configure "phptoolkit.phpunit.phpunitPath".'
			);
			return;
		}
		const { target } = this.buildTarget(leaves, cwd);
		const cfg = getConfig();

		await vscode.debug.startDebugging(folder, {
			type: 'php-toolkit',
			name: 'Debug PHPUnit',
			request: 'launch',
			program: prefixArgs[0],
			runtimeExecutable: cfg.executablePath,
			args: [...target, ...cfg.args],
			cwd
		});
	}

	dispose(): void {
		for (const d of this.disposables) {
			d.dispose();
		}
	}
}
