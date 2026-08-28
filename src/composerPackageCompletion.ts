import * as vscode from 'vscode';
import * as https from 'https';

interface PackagistResult {
	name: string;
	description: string;
}

function searchPackagist(query: string): Promise<PackagistResult[]> {
	return new Promise((resolve) => {
		const url = `https://packagist.org/search.json?q=${encodeURIComponent(query)}&per_page=15`;
		let settled = false;
		const finish = (value: PackagistResult[]) => {
			if (!settled) {
				settled = true;
				resolve(value);
			}
		};

		const req = https.get(url, { timeout: 3000 }, (res) => {
			let data = '';
			res.on('data', (chunk) => (data += chunk));
			res.on('end', () => {
				try {
					const parsed = JSON.parse(data);
					const results = Array.isArray(parsed.results) ? parsed.results : [];
					finish(results.map((r: any) => ({ name: String(r.name), description: String(r.description ?? '') })));
				} catch {
					finish([]);
				}
			});
		});
		req.on('error', () => finish([]));
		req.on('timeout', () => {
			req.destroy();
			finish([]);
		});
	});
}

export function isInsideRequireBlock(document: vscode.TextDocument, position: vscode.Position): boolean {
	for (let i = position.line; i >= 0; i--) {
		const text = document.lineAt(i).text;
		if (/"require(-dev)?"\s*:\s*\{/.test(text)) {
			return true;
		}
		if (i < position.line && /^\s*\}/.test(text)) {
			return false;
		}
	}
	return false;
}

/** Autocompletes package names from Packagist while editing `require`/`require-dev` in composer.json. */
export class ComposerPackageCompletionProvider implements vscode.CompletionItemProvider {
	async provideCompletionItems(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.CompletionItem[]> {
		const enabled = vscode.workspace.getConfiguration('phptoolkit').get<boolean>('composer.packagistCompletion', true);
		if (!enabled || !isInsideRequireBlock(document, position)) {
			return [];
		}

		const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
		const match = linePrefix.match(/"([a-z0-9_.\-]*(?:\/[a-z0-9_.\-]*)?)$/i);
		if (!match || match[1].length < 2) {
			return [];
		}

		const results = await searchPackagist(match[1]);
		return results.map((r) => {
			const item = new vscode.CompletionItem(r.name, vscode.CompletionItemKind.Module);
			item.detail = r.description;
			item.filterText = r.name;
			return item;
		});
	}
}
