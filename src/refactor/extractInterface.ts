import * as vscode from 'vscode';
import * as path from 'path';
import { findEnclosingClass, listMethodSignatures } from './classBody';
import { docLines, paramSignature } from './generators';
import { fileExists } from '../newClassCommand';

/** Generates a new interface file from a class's public methods and offers to add `implements`. */
export function registerExtractInterfaceCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.extractInterface', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor || editor.document.languageId !== 'php') {
			return;
		}
		const lines = docLines(editor.document);
		const found = findEnclosingClass(lines, editor.selection.active.line);
		if (!found || found.header.kind !== 'class') {
			void vscode.window.showInformationMessage('PHP Toolkit: posicione o cursor dentro de uma classe.');
			return;
		}

		const publicMethods = listMethodSignatures(lines, found.body, false).filter(
			(m) => m.visibility === 'public' && m.name !== '__construct'
		);
		if (publicMethods.length === 0) {
			void vscode.window.showInformationMessage('PHP Toolkit: nenhum método público para extrair.');
			return;
		}

		const interfaceName = await vscode.window.showInputBox({
			prompt: 'Nome da interface',
			value: `${found.header.name}Interface`,
			validateInput: (v) => (/^[A-Za-z_]\w*$/.test(v) ? undefined : 'Use um identificador PHP válido.')
		});
		if (!interfaceName) {
			return;
		}

		const namespaceMatch = editor.document.getText().match(/^\s*namespace\s+([\w\\]+)\s*;/m);
		const namespace = namespaceMatch ? namespaceMatch[1] : undefined;

		const methodDeclarations = publicMethods
			.map((m) => {
				const params = m.params.map(paramSignature).join(', ');
				const returnType = m.returnType ? `: ${m.returnType}` : '';
				return `    public function ${m.name}(${params})${returnType};`;
			})
			.join('\n\n');

		const nsLine = namespace ? `namespace ${namespace};\n\n` : '';
		const content = `<?php\n\ndeclare(strict_types=1);\n\n${nsLine}interface ${interfaceName}\n{\n${methodDeclarations}\n}\n`;

		const dir = path.dirname(editor.document.uri.fsPath);
		const fileUri = vscode.Uri.file(path.join(dir, `${interfaceName}.php`));
		if (await fileExists(fileUri)) {
			void vscode.window.showErrorMessage(`PHP Toolkit: ${interfaceName}.php já existe.`);
			return;
		}
		await vscode.workspace.fs.writeFile(fileUri, Buffer.from(content, 'utf8'));

		const addImplements = await vscode.window.showQuickPick(['Sim', 'Não'], {
			placeHolder: `Adicionar "implements ${interfaceName}" à classe ${found.header.name}?`
		});
		if (addImplements === 'Sim') {
			const headerLine = editor.document.lineAt(found.header.line).text;
			const newHeaderLine = headerLine.includes('implements')
				? headerLine.replace(/implements\s+/, `implements ${interfaceName}, `)
				: headerLine.replace(/(\{?\s*)$/, (m) => ` implements ${interfaceName}${m}`);
			await editor.edit((builder) => builder.replace(editor.document.lineAt(found.header.line).range, newHeaderLine));
		}

		const doc = await vscode.workspace.openTextDocument(fileUri);
		await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
	});
}
