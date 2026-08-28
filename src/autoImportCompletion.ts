import * as vscode from 'vscode';
import { NamespaceIndex } from './namespaceIndex';
import { buildUseInsertionEdit } from './namespaceResolver';

const MAX_RESULTS = 30;

/**
 * Suggests classes from the workspace namespace index as you type an identifier, adding the
 * matching `use` statement automatically (as a completion's additionalTextEdit) on accept —
 * the same behavior as "Import Class Under Cursor", offered proactively while typing.
 */
export class AutoImportCompletionProvider implements vscode.CompletionItemProvider {
	constructor(private readonly index: NamespaceIndex) {}

	async provideCompletionItems(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.CompletionItem[]> {
		const range = document.getWordRangeAtPosition(position, /[A-Za-z_]\w*/);
		if (!range || range.end.character !== position.character) {
			return [];
		}
		const prefix = document.getText(range);
		if (prefix.length < 2 || !/^[A-Z]/.test(prefix)) {
			return [];
		}

		await this.index.whenReady();
		const lowerPrefix = prefix.toLowerCase();
		const items: vscode.CompletionItem[] = [];
		for (const entry of this.index.allEntries()) {
			if (items.length >= MAX_RESULTS) {
				break;
			}
			if (!entry.shortName.toLowerCase().startsWith(lowerPrefix)) {
				continue;
			}
			const item = new vscode.CompletionItem(entry.shortName, vscode.CompletionItemKind.Class);
			item.detail = entry.fqn;
			item.sortText = `0_${entry.shortName}`;
			const importEdit = buildUseInsertionEdit(document, entry.fqn);
			if (importEdit) {
				item.additionalTextEdits = [importEdit];
			}
			items.push(item);
		}
		return items;
	}
}
