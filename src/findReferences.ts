import * as vscode from 'vscode';
import { wordRangeForClassAt } from './namespaceResolver';

function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Best-effort "Find All References" for class/interface/trait/enum names: a workspace-wide
 * word-boundary text search (no real symbol resolution, so a name shared by two different
 * classes in different namespaces will show both — same trade-off as the Namespace Resolver).
 */
export class ClassReferenceProvider implements vscode.ReferenceProvider {
	async provideReferences(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Location[]> {
		const range = wordRangeForClassAt(document, position);
		if (!range) {
			return [];
		}
		const name = document.getText(range);
		const wordRe = new RegExp(`\\b${escapeRegex(name)}\\b`, 'g');

		const files = await vscode.workspace.findFiles('**/*.php', '**/{vendor,node_modules}/**', 5000);
		const locations: vscode.Location[] = [];
		for (const uri of files) {
			let text: string;
			try {
				const bytes = await vscode.workspace.fs.readFile(uri);
				text = Buffer.from(bytes).toString('utf8');
			} catch {
				continue;
			}
			const lines = text.split(/\r?\n/);
			for (let i = 0; i < lines.length; i++) {
				wordRe.lastIndex = 0;
				let m: RegExpExecArray | null;
				while ((m = wordRe.exec(lines[i])) !== null) {
					locations.push(new vscode.Location(uri, new vscode.Range(i, m.index, i, m.index + name.length)));
				}
			}
		}
		return locations;
	}
}
