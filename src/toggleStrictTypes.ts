import * as vscode from 'vscode';

const STRICT_TYPES_RE = /^\s*declare\s*\(\s*strict_types\s*=\s*1\s*\)\s*;\s*$/;
const PHP_OPEN_RE = /^\s*<\?php/;

export function registerToggleStrictTypesCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.toggleStrictTypes', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor || editor.document.languageId !== 'php') {
			return;
		}
		const document = editor.document;

		for (let i = 0; i < Math.min(document.lineCount, 10); i++) {
			if (STRICT_TYPES_RE.test(document.lineAt(i).text)) {
				await editor.edit((builder) => builder.delete(document.lineAt(i).rangeIncludingLineBreak));
				return;
			}
		}

		let insertLine = 0;
		for (let i = 0; i < Math.min(document.lineCount, 5); i++) {
			if (PHP_OPEN_RE.test(document.lineAt(i).text)) {
				insertLine = i + 1;
				break;
			}
		}
		await editor.edit((builder) => builder.insert(new vscode.Position(insertLine, 0), '\ndeclare(strict_types=1);\n'));
	});
}
