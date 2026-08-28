import * as vscode from 'vscode';
import * as path from 'path';

async function pickWorkspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
	const folders = vscode.workspace.workspaceFolders;
	if (!folders || folders.length === 0) {
		void vscode.window.showErrorMessage('PHP Toolkit: nenhuma pasta de workspace aberta.');
		return undefined;
	}
	if (folders.length === 1) {
		return folders[0];
	}
	return vscode.window.showWorkspaceFolderPick();
}

async function fileExists(uri: vscode.Uri): Promise<boolean> {
	try {
		await vscode.workspace.fs.stat(uri);
		return true;
	} catch {
		return false;
	}
}

async function detectConsoleScript(folder: vscode.WorkspaceFolder): Promise<{ label: string; script: string } | undefined> {
	if (await fileExists(vscode.Uri.joinPath(folder.uri, 'artisan'))) {
		return { label: 'Artisan', script: 'artisan' };
	}
	if (await fileExists(vscode.Uri.joinPath(folder.uri, 'bin', 'console'))) {
		return { label: 'Symfony Console', script: path.join('bin', 'console') };
	}
	return undefined;
}

/** Detects Laravel's `artisan` or Symfony's `bin/console` and runs an arbitrary command through it. */
export function registerConsoleCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.runConsoleCommand', async () => {
		const folder = await pickWorkspaceFolder();
		if (!folder) {
			return;
		}

		const detected = await detectConsoleScript(folder);
		if (!detected) {
			void vscode.window.showErrorMessage('PHP Toolkit: não encontrei "artisan" nem "bin/console" na raiz do workspace.');
			return;
		}

		const args = await vscode.window.showInputBox({
			prompt: `Comando ${detected.label} (ex: make:controller UserController, list, migrate)`,
			placeHolder: 'list'
		});
		if (args === undefined) {
			return;
		}

		const phpExe = vscode.workspace.getConfiguration('phptoolkit').get<string>('executablePath', 'php');
		const terminal = vscode.window.createTerminal({ name: detected.label, cwd: folder.uri });
		terminal.show();
		terminal.sendText(`${phpExe} ${detected.script} ${args}`.trim());
	});
}
