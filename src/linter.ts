import * as vscode from 'vscode';
import { spawn } from 'child_process';

const DIAGNOSTIC_SOURCE = 'php -l';

// Matches e.g.:
//   PHP Parse error:  syntax error, unexpected token "}" in - on line 12
//   Parse error: syntax error, ... in - on line 12
const ERROR_LINE = /(?:PHP\s+)?(?:Parse|Fatal) error:\s*(.+?)\s+in\s+.*?\s+on\s+line\s+(\d+)/i;

function getConfig() {
	const cfg = vscode.workspace.getConfiguration('phptoolkit');
	return {
		enable: cfg.get<boolean>('lint.enable', true),
		onType: cfg.get<boolean>('lint.onType', true),
		debounceMs: cfg.get<number>('lint.debounceMs', 500),
		executablePath: cfg.get<string>('executablePath', 'php')
	};
}

function runPhpLint(executablePath: string, source: string, cwd: string | undefined): Promise<{ ok: boolean; message?: string; line?: number }> {
	return new Promise((resolve) => {
		let child;
		try {
			child = spawn(executablePath, ['-l', '-d', 'display_errors=stderr'], { cwd });
		} catch (err) {
			resolve({ ok: true });
			return;
		}

		let stderr = '';
		let stdout = '';
		child.on('error', () => resolve({ ok: true }));
		child.stdout.on('data', (chunk) => (stdout += chunk.toString()));
		child.stderr.on('data', (chunk) => (stderr += chunk.toString()));
		child.on('close', () => {
			const combined = `${stdout}\n${stderr}`;
			const match = combined.match(ERROR_LINE);
			if (match) {
				resolve({ ok: false, message: match[1].trim(), line: parseInt(match[2], 10) });
			} else {
				resolve({ ok: true });
			}
		});

		child.stdin.write(source);
		child.stdin.end();
	});
}

export class PhpLinter implements vscode.Disposable {
	private readonly collection: vscode.DiagnosticCollection;
	private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly disposables: vscode.Disposable[] = [];

	constructor() {
		this.collection = vscode.languages.createDiagnosticCollection('phptoolkit-lint');

		this.disposables.push(
			this.collection,
			vscode.workspace.onDidOpenTextDocument((doc) => this.scheduleLint(doc, 0)),
			vscode.workspace.onDidSaveTextDocument((doc) => this.scheduleLint(doc, 0)),
			vscode.workspace.onDidChangeTextDocument((e) => {
				const { onType } = getConfig();
				if (onType) {
					this.scheduleLint(e.document, getConfig().debounceMs);
				}
			}),
			vscode.workspace.onDidCloseTextDocument((doc) => {
				this.collection.delete(doc.uri);
				this.clearTimer(doc.uri.toString());
			})
		);

		for (const doc of vscode.workspace.textDocuments) {
			this.scheduleLint(doc, 0);
		}
	}

	private clearTimer(key: string) {
		const existing = this.timers.get(key);
		if (existing) {
			clearTimeout(existing);
			this.timers.delete(key);
		}
	}

	private scheduleLint(document: vscode.TextDocument, delayMs: number) {
		if (document.languageId !== 'php') {
			return;
		}
		const key = document.uri.toString();
		this.clearTimer(key);
		const timer = setTimeout(() => {
			this.timers.delete(key);
			void this.lint(document);
		}, delayMs);
		this.timers.set(key, timer);
	}

	async lint(document: vscode.TextDocument): Promise<void> {
		const { enable, executablePath } = getConfig();
		if (!enable || document.languageId !== 'php') {
			this.collection.delete(document.uri);
			return;
		}

		const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);
		const result = await runPhpLint(executablePath, document.getText(), workspaceFolder?.uri.fsPath);

		if (result.ok) {
			this.collection.delete(document.uri);
			return;
		}

		const lineNumber = Math.max(0, (result.line ?? 1) - 1);
		const line = document.lineAt(Math.min(lineNumber, document.lineCount - 1));
		const range = new vscode.Range(line.lineNumber, 0, line.lineNumber, line.text.length);
		const diagnostic = new vscode.Diagnostic(
			range,
			result.message ?? 'Syntax error',
			vscode.DiagnosticSeverity.Error
		);
		diagnostic.source = DIAGNOSTIC_SOURCE;
		this.collection.set(document.uri, [diagnostic]);
	}

	dispose(): void {
		for (const timer of this.timers.values()) {
			clearTimeout(timer);
		}
		this.timers.clear();
		for (const d of this.disposables) {
			d.dispose();
		}
	}
}
