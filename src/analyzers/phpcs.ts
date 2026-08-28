import * as vscode from 'vscode';
import * as path from 'path';
import { spawn } from 'child_process';
import { resolveVendorBin } from '../util/vendorBin';

interface PhpcsMessage {
	message: string;
	source: string;
	severity: number;
	type: 'ERROR' | 'WARNING';
	line: number;
	column: number;
}

function getConfig() {
	const cfg = vscode.workspace.getConfiguration('phptoolkit');
	return {
		enable: cfg.get<boolean>('phpcs.enable', false),
		standard: cfg.get<string>('phpcs.standard', ''),
		executablePath: cfg.get<string>('phpcs.executablePath', ''),
		phpExecutable: cfg.get<string>('executablePath', 'php')
	};
}

function spawnAndCollect(command: string, args: string[], stdin: string, cwd: string): Promise<string | undefined> {
	return new Promise((resolve) => {
		let child;
		try {
			child = spawn(command, args, { cwd });
		} catch {
			resolve(undefined);
			return;
		}
		let stdout = '';
		child.on('error', () => resolve(undefined));
		child.stdout.on('data', (d) => (stdout += d.toString()));
		child.on('close', () => resolve(stdout));
		child.stdin.write(stdin);
		child.stdin.end();
	});
}

/** Runs `phpcs` (PHP_CodeSniffer) via stdin and surfaces its findings as diagnostics. */
export class PhpcsProvider implements vscode.Disposable {
	private readonly collection = vscode.languages.createDiagnosticCollection('phptoolkit-phpcs');
	private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly disposables: vscode.Disposable[] = [];

	constructor() {
		this.disposables.push(
			this.collection,
			vscode.workspace.onDidOpenTextDocument((doc) => this.schedule(doc)),
			vscode.workspace.onDidSaveTextDocument((doc) => this.schedule(doc)),
			vscode.workspace.onDidCloseTextDocument((doc) => {
				this.collection.delete(doc.uri);
				this.clearTimer(doc.uri.toString());
			})
		);
		for (const doc of vscode.workspace.textDocuments) {
			this.schedule(doc);
		}
	}

	private clearTimer(key: string): void {
		const t = this.timers.get(key);
		if (t) {
			clearTimeout(t);
			this.timers.delete(key);
		}
	}

	private schedule(document: vscode.TextDocument): void {
		if (document.languageId !== 'php') {
			return;
		}
		const key = document.uri.toString();
		this.clearTimer(key);
		this.timers.set(
			key,
			setTimeout(() => {
				this.timers.delete(key);
				void this.run(document);
			}, 400)
		);
	}

	async run(document: vscode.TextDocument): Promise<void> {
		const cfg = getConfig();
		if (!cfg.enable || document.languageId !== 'php') {
			this.collection.delete(document.uri);
			return;
		}

		const folder = vscode.workspace.getWorkspaceFolder(document.uri);
		const cwd = folder?.uri.fsPath ?? path.dirname(document.uri.fsPath);
		const { command, prefixArgs } = resolveVendorBin(cwd, 'phpcs', cfg.executablePath, cfg.phpExecutable);

		const args = [...prefixArgs, '--report=json', '-q'];
		if (cfg.standard) {
			args.push(`--standard=${cfg.standard}`);
		}
		args.push(`--stdin-path=${document.uri.fsPath}`, '-');

		const output = await spawnAndCollect(command, args, document.getText(), cwd);
		if (output === undefined || output.trim() === '') {
			this.collection.delete(document.uri);
			return;
		}

		try {
			const parsed = JSON.parse(output);
			const fileKey = Object.keys(parsed.files ?? {})[0];
			const messages: PhpcsMessage[] = fileKey ? parsed.files[fileKey].messages ?? [] : [];
			this.collection.set(
				document.uri,
				messages.map((m) => this.toDiagnostic(document, m))
			);
		} catch {
			// phpcs not installed / misconfigured standard / non-JSON output — stay quiet.
			this.collection.delete(document.uri);
		}
	}

	private toDiagnostic(document: vscode.TextDocument, m: PhpcsMessage): vscode.Diagnostic {
		const lineNumber = Math.max(0, Math.min((m.line || 1) - 1, document.lineCount - 1));
		const line = document.lineAt(lineNumber);
		const col = Math.max(0, (m.column || 1) - 1);
		const range = new vscode.Range(lineNumber, col, lineNumber, line.text.length);
		const severity = m.type === 'ERROR' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
		const diagnostic = new vscode.Diagnostic(range, m.message, severity);
		diagnostic.source = m.source ? `phpcs (${m.source})` : 'phpcs';
		return diagnostic;
	}

	dispose(): void {
		for (const t of this.timers.values()) {
			clearTimeout(t);
		}
		for (const d of this.disposables) {
			d.dispose();
		}
	}
}
