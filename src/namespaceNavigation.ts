import * as vscode from 'vscode';
import { ClassIndexEntry, NamespaceIndex } from './namespaceIndex';
import { findClassDeclaration } from './refactor/classBody';
import { wordRangeForClassAt } from './namespaceResolver';

async function resolveLocation(entry: ClassIndexEntry): Promise<vscode.Location | undefined> {
	let text: string;
	try {
		const bytes = await vscode.workspace.fs.readFile(entry.uri);
		text = Buffer.from(bytes).toString('utf8');
	} catch {
		return undefined;
	}
	const lines = text.split(/\r?\n/);
	const decl = findClassDeclaration(lines, entry.shortName);
	const line = decl ? decl.header.line : 0;
	return new vscode.Location(entry.uri, new vscode.Position(line, 0));
}

/** "Go to Definition" for class/interface/trait/enum names, backed by the workspace namespace index. */
export class ClassDefinitionProvider implements vscode.DefinitionProvider {
	constructor(private readonly index: NamespaceIndex) {}

	async provideDefinition(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Definition | undefined> {
		const range = wordRangeForClassAt(document, position);
		if (!range) {
			return undefined;
		}
		const shortName = document.getText(range);
		await this.index.whenReady();
		const matches = this.index.lookup(shortName);
		if (matches.length === 0) {
			return undefined;
		}
		const locations = (await Promise.all(matches.map(resolveLocation))).filter(
			(l): l is vscode.Location => l !== undefined
		);
		return locations.length > 0 ? locations : undefined;
	}
}

/** Hover showing the resolved FQN(s) for a class/interface/trait/enum name. */
export class ClassHoverProvider implements vscode.HoverProvider {
	constructor(private readonly index: NamespaceIndex) {}

	async provideHover(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Hover | undefined> {
		const range = wordRangeForClassAt(document, position);
		if (!range) {
			return undefined;
		}
		const shortName = document.getText(range);
		await this.index.whenReady();
		const matches = this.index.lookup(shortName);
		if (matches.length === 0) {
			return undefined;
		}

		const md = new vscode.MarkdownString();
		if (matches.length === 1) {
			md.appendCodeblock(matches[0].fqn, 'php');
		} else {
			md.appendMarkdown(`**${matches.length} classes com o nome "${shortName}" no workspace:**\n\n`);
			for (const m of matches) {
				md.appendMarkdown(`- \`${m.fqn}\`\n`);
			}
		}
		return new vscode.Hover(md, range);
	}
}
