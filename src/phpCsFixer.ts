import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { resolveVendorBin } from './util/vendorBin';

function getConfig() {
	const cfg = vscode.workspace.getConfiguration('phptoolkit');
	return {
		enable: cfg.get<boolean>('csFixer.enable', false),
		executablePath: cfg.get<string>('csFixer.executablePath', ''),
		rules: cfg.get<string>('csFixer.rules', '@PSR12'),
		phpExecutable: cfg.get<string>('executablePath', 'php')
	};
}

function run(command: string, args: string[], cwd: string): Promise<{ code: number | null }> {
	return new Promise((resolve) => {
		let child;
		try {
			child = spawn(command, args, { cwd });
		} catch {
			resolve({ code: null });
			return;
		}
		child.on('error', () => resolve({ code: null }));
		child.on('close', (code) => resolve({ code }));
	});
}

/**
 * Formats PHP files with `php-cs-fixer`. Since php-cs-fixer only rewrites files in place
 * (no stdin/stdout mode), the document text is written to a temp file, fixed there, and the
 * result is returned as a single whole-document edit.
 */
export class PhpCsFixerFormatter implements vscode.DocumentFormattingEditProvider {
	async provideDocumentFormattingEdits(document: vscode.TextDocument): Promise<vscode.TextEdit[]> {
		const cfg = getConfig();
		if (!cfg.enable) {
			return [];
		}

		const folder = vscode.workspace.getWorkspaceFolder(document.uri);
		const cwd = folder?.uri.fsPath ?? path.dirname(document.uri.fsPath);
		const { command, prefixArgs } = resolveVendorBin(cwd, 'php-cs-fixer', cfg.executablePath, cfg.phpExecutable);

		const tempFile = path.join(os.tmpdir(), `phptoolkit-cs-fixer-${Date.now()}-${path.basename(document.uri.fsPath)}`);
		fs.writeFileSync(tempFile, document.getText(), 'utf8');

		try {
			const hasConfigFile = fs.existsSync(path.join(cwd, '.php-cs-fixer.php')) || fs.existsSync(path.join(cwd, '.php-cs-fixer.dist.php'));
			const args = [...prefixArgs, 'fix', tempFile, '--using-cache=no'];
			if (!hasConfigFile) {
				args.push(`--rules=${cfg.rules}`);
			}

			const { code } = await run(command, args, cwd);
			if (code === null) {
				void vscode.window.showWarningMessage('PHP Toolkit: não foi possível executar php-cs-fixer (verifique "phptoolkit.csFixer.executablePath").');
				return [];
			}

			const fixed = fs.readFileSync(tempFile, 'utf8');
			if (fixed === document.getText()) {
				return [];
			}
			const fullRange = new vscode.Range(
				document.positionAt(0),
				document.positionAt(document.getText().length)
			);
			return [vscode.TextEdit.replace(fullRange, fixed)];
		} finally {
			try {
				fs.unlinkSync(tempFile);
			} catch {
				/* ignore */
			}
		}
	}
}
