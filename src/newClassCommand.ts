import * as vscode from 'vscode';
import * as path from 'path';
import { expectedNamespaceFor, loadPsr4Mappings } from './composerAutoload';

async function isDirectory(uri: vscode.Uri): Promise<boolean> {
	try {
		const stat = await vscode.workspace.fs.stat(uri);
		return (stat.type & vscode.FileType.Directory) !== 0;
	} catch {
		return false;
	}
}

export async function fileExists(uri: vscode.Uri): Promise<boolean> {
	try {
		await vscode.workspace.fs.stat(uri);
		return true;
	} catch {
		return false;
	}
}

function buildTemplate(kind: string, name: string, namespace: string | undefined): string {
	const nsLine = namespace ? `namespace ${namespace};\n\n` : '';
	return `<?php\n\ndeclare(strict_types=1);\n\n${nsLine}${kind} ${name}\n{\n}\n`;
}

export function registerNewClassCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.newClass', async (clickedUri?: vscode.Uri) => {
		const folder = clickedUri
			? vscode.workspace.getWorkspaceFolder(clickedUri)
			: vscode.workspace.workspaceFolders?.[0];
		if (!folder) {
			void vscode.window.showErrorMessage('PHP Toolkit: nenhuma pasta de workspace aberta.');
			return;
		}

		const kind = await vscode.window.showQuickPick(['class', 'interface', 'trait', 'enum'], {
			placeHolder: 'Tipo de declaração'
		});
		if (!kind) {
			return;
		}

		const targetDir = clickedUri && (await isDirectory(clickedUri)) ? clickedUri : clickedUri ? vscode.Uri.file(path.dirname(clickedUri.fsPath)) : folder.uri;

		const name = await vscode.window.showInputBox({
			prompt: `Nome ${kind === 'class' ? 'da classe' : kind === 'interface' ? 'da interface' : kind === 'trait' ? 'do trait' : 'do enum'}`,
			placeHolder: 'MinhaClasse',
			validateInput: (v) => (/^[A-Za-z_]\w*$/.test(v) ? undefined : 'Use um identificador PHP válido (ex: MinhaClasse).')
		});
		if (!name) {
			return;
		}

		const filePath = path.join(targetDir.fsPath, `${name}.php`);
		const fileUri = vscode.Uri.file(filePath);
		if (await fileExists(fileUri)) {
			void vscode.window.showErrorMessage(`PHP Toolkit: ${name}.php já existe.`);
			return;
		}

		const mappings = await loadPsr4Mappings(folder);
		const namespace = expectedNamespaceFor(filePath, mappings);

		await vscode.workspace.fs.writeFile(fileUri, Buffer.from(buildTemplate(kind, name, namespace), 'utf8'));
		const doc = await vscode.workspace.openTextDocument(fileUri);
		const editor = await vscode.window.showTextDocument(doc);
		const bodyLine = doc.lineCount - 2;
		editor.selection = new vscode.Selection(bodyLine, 0, bodyLine, 0);
	});
}
