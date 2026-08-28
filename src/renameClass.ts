import * as vscode from 'vscode';
import * as path from 'path';
import { wordRangeForClassAt } from './namespaceResolver';
import { findClassDeclaration } from './refactor/classBody';

function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * "Rename Symbol" (F2) for class/interface/trait/enum names: a workspace-wide word-boundary
 * text replace (same search strategy — and same precision trade-off — as Find All References),
 * plus renaming the declaring file when its name matches the class (common PSR-4 convention).
 * VS Code shows a multi-file preview before applying, so the user reviews every change first.
 */
export class ClassRenameProvider implements vscode.RenameProvider {
	prepareRename(document: vscode.TextDocument, position: vscode.Position): vscode.Range {
		const range = wordRangeForClassAt(document, position);
		if (!range) {
			throw new Error('PHP Toolkit: só é possível renomear nomes de classe/interface/trait/enum.');
		}
		return range;
	}

	async provideRenameEdits(
		document: vscode.TextDocument,
		position: vscode.Position,
		newName: string
	): Promise<vscode.WorkspaceEdit | undefined> {
		if (!/^[A-Za-z_]\w*$/.test(newName)) {
			void vscode.window.showErrorMessage('PHP Toolkit: nome inválido para renomear.');
			return undefined;
		}
		const range = wordRangeForClassAt(document, position);
		if (!range) {
			return undefined;
		}
		const oldName = document.getText(range);
		if (oldName === newName) {
			return undefined;
		}

		const wordRe = new RegExp(`\\b${escapeRegex(oldName)}\\b`, 'g');
		const files = await vscode.workspace.findFiles('**/*.php', '**/{vendor,node_modules}/**', 5000);
		const edit = new vscode.WorkspaceEdit();
		let matchCount = 0;

		for (const uri of files) {
			let text: string;
			try {
				text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
			} catch {
				continue;
			}
			if (!wordRe.test(text)) {
				continue;
			}
			const lines = text.split(/\r?\n/);

			for (let i = 0; i < lines.length; i++) {
				wordRe.lastIndex = 0;
				let m: RegExpExecArray | null;
				while ((m = wordRe.exec(lines[i])) !== null) {
					edit.replace(uri, new vscode.Range(i, m.index, i, m.index + oldName.length), newName);
					matchCount++;
				}
			}

			if (path.basename(uri.fsPath, '.php') === oldName && findClassDeclaration(lines, oldName)) {
				const newUri = vscode.Uri.file(path.join(path.dirname(uri.fsPath), `${newName}.php`));
				edit.renameFile(uri, newUri, { overwrite: false });
			}
		}

		if (matchCount === 0) {
			return undefined;
		}
		return edit;
	}
}
