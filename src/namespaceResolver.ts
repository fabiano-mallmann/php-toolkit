import * as vscode from 'vscode';
import { ClassIndexEntry, NamespaceIndex } from './namespaceIndex';

const USE_RE = /^[ \t]*use\s+([\w\\]+)(?:\s+as\s+(\w+))?\s*;[ \t]*$/;
const NAMESPACE_LINE_RE = /^[ \t]*namespace\s+([\w\\]+)\s*;[ \t]*$/;
const CLASS_WORD_RE = /^[A-Za-z_\x80-\xff][\w\x80-\xff]*$/;

const BUILTIN_TYPES = new Set([
	'self', 'static', 'parent', 'array', 'string', 'int', 'float', 'bool', 'void',
	'mixed', 'object', 'callable', 'iterable', 'never', 'true', 'false', 'null'
]);

interface UseStatement {
	line: number;
	fqn: string;
	alias: string | undefined;
}

function parseUseStatements(document: vscode.TextDocument): { uses: UseStatement[]; firstLine: number; lastLine: number } {
	const uses: UseStatement[] = [];
	let firstLine = -1;
	let lastLine = -1;
	for (let i = 0; i < document.lineCount; i++) {
		const text = document.lineAt(i).text;
		const match = text.match(USE_RE);
		if (match) {
			if (firstLine === -1) firstLine = i;
			lastLine = i;
			uses.push({ line: i, fqn: match[1].replace(/^\\/, ''), alias: match[2] });
		} else if (firstLine !== -1 && text.trim() === '') {
			// allow blank lines inside the use block without ending it
			continue;
		} else if (firstLine !== -1) {
			break;
		}
	}
	return { uses, firstLine, lastLine };
}

function getCurrentNamespace(document: vscode.TextDocument): string | undefined {
	for (let i = 0; i < document.lineCount; i++) {
		const match = document.lineAt(i).text.match(NAMESPACE_LINE_RE);
		if (match) {
			return match[1];
		}
	}
	return undefined;
}

function findInsertLine(document: vscode.TextDocument, existing: ReturnType<typeof parseUseStatements>): number {
	if (existing.lastLine !== -1) {
		return existing.lastLine + 1;
	}
	for (let i = 0; i < document.lineCount; i++) {
		if (NAMESPACE_LINE_RE.test(document.lineAt(i).text)) {
			return i + 1;
		}
	}
	for (let i = 0; i < document.lineCount; i++) {
		if (/^\s*<\?php/.test(document.lineAt(i).text)) {
			return i + 1;
		}
	}
	return 0;
}

function alreadyAvailable(fqn: string, currentNamespace: string | undefined, uses: UseStatement[]): boolean {
	if (currentNamespace && fqn.toLowerCase().startsWith(currentNamespace.toLowerCase() + '\\')) {
		const rest = fqn.slice(currentNamespace.length + 1);
		if (!rest.includes('\\')) {
			return true;
		}
	}
	return uses.some((u) => u.fqn.toLowerCase() === fqn.toLowerCase());
}

/** A single-insertion `use` edit for `fqn`, or undefined if it's already imported/in scope. Used by completion. */
export function buildUseInsertionEdit(document: vscode.TextDocument, fqn: string): vscode.TextEdit | undefined {
	const currentNamespace = getCurrentNamespace(document);
	const existing = parseUseStatements(document);
	if (alreadyAvailable(fqn, currentNamespace, existing.uses)) {
		return undefined;
	}
	const insertLine = findInsertLine(document, existing);
	const suffix = existing.lastLine !== -1 ? '\n' : '\n\n';
	return vscode.TextEdit.insert(new vscode.Position(insertLine, 0), `use ${fqn};${suffix}`);
}

/** Inserts one or more `use` statements, keeping the block sorted and de-duplicated. */
async function insertUseStatements(editor: vscode.TextEditor, fqns: string[]): Promise<void> {
	const document = editor.document;
	const existing = parseUseStatements(document);
	const merged = new Map<string, string>();
	for (const u of existing.uses) {
		merged.set(u.fqn.toLowerCase(), u.fqn);
	}
	for (const fqn of fqns) {
		merged.set(fqn.toLowerCase(), fqn);
	}
	const sortedFqns = Array.from(merged.values()).sort((a, b) => a.localeCompare(b));
	const newBlock = sortedFqns.map((fqn) => `use ${fqn};`).join('\n');

	await editor.edit((builder) => {
		if (existing.firstLine !== -1) {
			const start = new vscode.Position(existing.firstLine, 0);
			const end = document.lineAt(existing.lastLine).range.end;
			builder.replace(new vscode.Range(start, end), newBlock);
		} else {
			const insertLine = findInsertLine(document, existing);
			const pos = new vscode.Position(insertLine, 0);
			builder.insert(pos, `${newBlock}\n\n`);
		}
	});
}

export function wordRangeForClassAt(document: vscode.TextDocument, position: vscode.Position): vscode.Range | undefined {
	const range = document.getWordRangeAtPosition(position, /[A-Za-z_\x80-\xff][\w\x80-\xff]*/);
	if (!range) {
		return undefined;
	}
	const word = document.getText(range);
	if (!CLASS_WORD_RE.test(word) || !/^[A-Z]/.test(word) || BUILTIN_TYPES.has(word.toLowerCase())) {
		return undefined;
	}
	// Skip `$Variable`-like or `->word` / `::word` member accesses.
	const before = document.getText(new vscode.Range(new vscode.Position(range.start.line, Math.max(0, range.start.character - 2)), range.start));
	if (before.endsWith('$') || before.endsWith('->')) {
		return undefined;
	}
	return range;
}

async function resolveAndPick(index: NamespaceIndex, shortName: string): Promise<ClassIndexEntry | undefined> {
	const matches = index.lookup(shortName);
	if (matches.length === 0) {
		void vscode.window.showInformationMessage(`PHP Toolkit: nenhuma classe "${shortName}" encontrada no workspace.`);
		return undefined;
	}
	if (matches.length === 1) {
		return matches[0];
	}
	const pick = await vscode.window.showQuickPick(
		matches.map((m) => ({ label: m.fqn, description: m.uri.fsPath, entry: m })),
		{ placeHolder: `Múltiplas classes "${shortName}" encontradas — escolha uma` }
	);
	return pick?.entry;
}

export function registerImportClassCommand(index: NamespaceIndex): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.importClass', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor || editor.document.languageId !== 'php') {
			return;
		}
		await index.whenReady();

		const range = wordRangeForClassAt(editor.document, editor.selection.active);
		if (!range) {
			void vscode.window.showInformationMessage('PHP Toolkit: posicione o cursor sobre o nome de uma classe.');
			return;
		}
		const shortName = editor.document.getText(range);
		const entry = await resolveAndPick(index, shortName);
		if (!entry) {
			return;
		}

		const currentNamespace = getCurrentNamespace(editor.document);
		const { uses } = parseUseStatements(editor.document);
		if (alreadyAvailable(entry.fqn, currentNamespace, uses)) {
			void vscode.window.showInformationMessage(`PHP Toolkit: "${entry.fqn}" já está disponível.`);
			return;
		}

		await insertUseStatements(editor, [entry.fqn]);
	});
}

export function registerSortUsesCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.sortUses', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor || editor.document.languageId !== 'php') {
			return;
		}
		await insertUseStatements(editor, []);
	});
}

export function registerImportAllCommand(index: NamespaceIndex): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.importAll', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor || editor.document.languageId !== 'php') {
			return;
		}
		await index.whenReady();

		const document = editor.document;
		const currentNamespace = getCurrentNamespace(document);
		const { uses } = parseUseStatements(document);
		const alreadyImportedShort = new Set(
			uses.map((u) => (u.alias ?? u.fqn.split('\\').pop() ?? u.fqn).toLowerCase())
		);

		const text = document.getText();
		const candidates = new Set<string>();
		const wordRe = /[A-Za-z_\x80-\xff][\w\x80-\xff]*/g;
		let m: RegExpExecArray | null;
		while ((m = wordRe.exec(text)) !== null) {
			const word = m[0];
			if (!/^[A-Z]/.test(word) || BUILTIN_TYPES.has(word.toLowerCase())) {
				continue;
			}
			const charBefore = text[m.index - 1];
			if (charBefore === '$' || charBefore === '\\') {
				continue;
			}
			const before2 = text.slice(Math.max(0, m.index - 2), m.index);
			if (before2 === '->') {
				continue;
			}
			if (alreadyImportedShort.has(word.toLowerCase())) {
				continue;
			}
			candidates.add(word);
		}

		const toImport: string[] = [];
		const ambiguous: string[] = [];
		const notFound: string[] = [];
		for (const shortName of candidates) {
			const matches = index.lookup(shortName);
			if (matches.length === 0) {
				notFound.push(shortName);
			} else if (matches.length === 1) {
				if (!alreadyAvailable(matches[0].fqn, currentNamespace, uses)) {
					toImport.push(matches[0].fqn);
				}
			} else {
				ambiguous.push(shortName);
			}
		}

		if (toImport.length > 0) {
			await insertUseStatements(editor, toImport);
		}

		const parts: string[] = [`PHP Toolkit: ${toImport.length} import(s) adicionado(s).`];
		if (ambiguous.length > 0) {
			parts.push(`Ambíguos (resolva manualmente): ${ambiguous.join(', ')}.`);
		}
		void vscode.window.showInformationMessage(parts.join(' '));
	});
}

export function registerImportCodeActionProvider(index: NamespaceIndex): vscode.Disposable {
	return vscode.languages.registerCodeActionsProvider('php', {
		provideCodeActions(document, range) {
			const wordRange = wordRangeForClassAt(document, range.start);
			if (!wordRange) {
				return [];
			}
			const shortName = document.getText(wordRange);
			if (index.lookup(shortName).length === 0) {
				return [];
			}
			const action = new vscode.CodeAction(`Import "${shortName}"`, vscode.CodeActionKind.QuickFix);
			action.command = { command: 'phptoolkit.importClass', title: 'Import class' };
			return [action];
		}
	});
}
