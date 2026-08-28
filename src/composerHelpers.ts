import * as vscode from 'vscode';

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

async function readComposerJson(folder: vscode.WorkspaceFolder): Promise<any | undefined> {
	const uri = vscode.Uri.joinPath(folder.uri, 'composer.json');
	try {
		const bytes = await vscode.workspace.fs.readFile(uri);
		return JSON.parse(Buffer.from(bytes).toString('utf8'));
	} catch {
		void vscode.window.showErrorMessage('PHP Toolkit: composer.json não encontrado ou inválido.');
		return undefined;
	}
}

function runInTerminal(name: string, cwd: vscode.Uri, command: string): void {
	const terminal = vscode.window.createTerminal({ name, cwd });
	terminal.show();
	terminal.sendText(command);
}

export function registerComposerRunScriptCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.composerRunScript', async () => {
		const folder = await pickWorkspaceFolder();
		if (!folder) {
			return;
		}
		const composer = await readComposerJson(folder);
		if (!composer) {
			return;
		}
		const scripts: Record<string, unknown> = composer.scripts ?? {};
		const names = Object.keys(scripts);
		if (names.length === 0) {
			void vscode.window.showInformationMessage('PHP Toolkit: nenhum script definido em composer.json.');
			return;
		}
		const picked = await vscode.window.showQuickPick(names, { placeHolder: 'Escolha um script do composer.json' });
		if (!picked) {
			return;
		}
		runInTerminal(`composer ${picked}`, folder.uri, `composer run ${picked}`);
	});
}

export function registerComposerRequireCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.composerRequire', async () => {
		const folder = await pickWorkspaceFolder();
		if (!folder) {
			return;
		}
		const isDev = await vscode.window.showQuickPick(['require', 'require --dev'], {
			placeHolder: 'Dependência de produção ou de desenvolvimento?'
		});
		if (!isDev) {
			return;
		}
		const pkg = await vscode.window.showInputBox({
			prompt: 'Pacote a instalar (ex: symfony/http-foundation, ou "symfony/http-foundation:^6.0")',
			placeHolder: 'vendor/package'
		});
		if (!pkg) {
			return;
		}
		runInTerminal(`composer ${isDev}`, folder.uri, `composer ${isDev} ${pkg}`);
	});
}
