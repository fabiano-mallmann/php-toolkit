import * as vscode from 'vscode';
import * as path from 'path';
import { spawn } from 'child_process';
import { resolveVendorBin } from '../util/vendorBin';

interface PhpstanMessage {
	message: string;
	line: number;
}

function getConfig() {
	const cfg = vscode.workspace.getConfiguration('phptoolkit');
	return {
		enable: cfg.get<boolean>('phpstan.enable', false),
		level: cfg.get<string>('phpstan.level', ''),
		executablePath: cfg.get<string>('phpstan.executablePath', ''),
		phpExecutable: cfg.get<string>('executablePath', 'php')
	};
}

function spawnAndCollect(command: string, args: string[], cwd: string): Promise<string | undefined> {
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
	});
}

/**
 * Runs `phpstan analyse` against the saved file on disk (PHPStan needs real project
 * context/autoloading, so unlike the syntax linter this only reacts to saves).
 */
export class PhpstanProvider implements vscode.Disposable {
	private readonly collection = vscode.languages.createDiagnosticCollection('phptoolkit-phpstan');
	private readonly disposables: vscode.Disposable[] = [];

	constructor() {
		this.disposables.push(
			this.collection,
			vscode.workspace.onDidSaveTextDocument((doc) => void this.run(doc)),
			vscode.workspace.onDidCloseTextDocument((doc) => this.collection.delete(doc.uri))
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
		const { command, prefixArgs } = resolveVendorBin(cwd, 'phpstan', cfg.executablePath, cfg.phpExecutable);

		const args = [...prefixArgs, 'analyse', '--error-format=json', '--no-progress', '--no-interaction'];
		if (cfg.level) {
			args.push(`--level=${cfg.level}`);
		}
		args.push(document.uri.fsPath);

		const output = await spawnAndCollect(command, args, cwd);
		if (output === undefined || output.trim() === '') {
			this.collection.delete(document.uri);
			return;
		}

		try {
			const parsed = JSON.parse(output);
			const fileReport = parsed.files?.[document.uri.fsPath];
			const messages: PhpstanMessage[] = fileReport?.messages ?? [];
			this.collection.set(
				document.uri,
				messages.map((m) => this.toDiagnostic(document, m))
			);
		} catch {
			this.collection.delete(document.uri);
		}
	}

	private toDiagnostic(document: vscode.TextDocument, m: PhpstanMessage): vscode.Diagnostic {
		const lineNumber = Math.max(0, Math.min((m.line || 1) - 1, document.lineCount - 1));
		const line = document.lineAt(lineNumber);
		const diagnostic = new vscode.Diagnostic(
			new vscode.Range(lineNumber, 0, lineNumber, line.text.length),
			m.message,
			vscode.DiagnosticSeverity.Warning
		);
		diagnostic.source = 'phpstan';
		return diagnostic;
	}

	dispose(): void {
		for (const d of this.disposables) {
			d.dispose();
		}
	}
}
