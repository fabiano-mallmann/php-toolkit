import * as vscode from 'vscode';
import { inferTypeFromDefault, normalizeTypeHint, parseDeclarationAt, ParsedDeclaration } from './phpSignature';

function buildDocLines(decl: ParsedDeclaration): string[] {
	const lines: string[] = [];

	if (decl.kind === 'function') {
		for (const param of decl.params) {
			let type = param.type ? normalizeTypeHint(param.type) : undefined;
			if (!type) {
				type = param.defaultValue ? inferTypeFromDefault(param.defaultValue) : 'mixed';
			}
			if (param.variadic) {
				type = `${type}...`;
			}
			const name = `${param.byRef ? '&' : ''}${param.variadic ? '...' : ''}$${param.name}`;
			lines.push(`@param ${type} ${name}`);
		}
		if (!decl.isConstructor) {
			const returnType = decl.returnType ? normalizeTypeHint(decl.returnType) : 'mixed';
			if (returnType !== 'void') {
				lines.push(`@return ${returnType}`);
			}
		}
		if (lines.length === 0) {
			lines.push('');
		}
	} else if (decl.kind === 'property') {
		lines.push(`@var ${decl.type ? normalizeTypeHint(decl.type) : 'mixed'}`);
	} else {
		lines.push(decl.name);
	}

	return lines;
}

function formatDocBlock(indent: string, lines: string[]): string {
	const body = lines.map((l) => `${indent} * ${l}`.replace(/\s+$/, ''));
	return [`${indent}/**`, ...body, `${indent} */`].join('\n');
}

function findDeclarationBelow(document: vscode.TextDocument, fromLine: number): { decl: ParsedDeclaration; line: number } | undefined {
	const lines: string[] = [];
	for (let i = 0; i < document.lineCount; i++) {
		lines.push(document.lineAt(i).text);
	}
	return parseDeclarationAt(lines, fromLine);
}

function indentOf(text: string): string {
	const match = text.match(/^\s*/);
	return match ? match[0] : '';
}

/** Inserts a PHPDoc block above the declaration found at/after `anchorLine`. */
async function insertDocBlock(editor: vscode.TextEditor, anchorLine: number): Promise<boolean> {
	const found = findDeclarationBelow(editor.document, anchorLine);
	if (!found) {
		return false;
	}
	const { decl, line } = found;
	const indent = indentOf(editor.document.lineAt(line).text);
	const docLines = buildDocLines(decl);
	const block = formatDocBlock(indent, docLines) + '\n';

	const insertPos = new vscode.Position(line, 0);
	await editor.edit((builder) => builder.insert(insertPos, block));
	return true;
}

function hasDocBlockAbove(lines: string[], declLine: number): boolean {
	let i = declLine - 1;
	while (i >= 0 && lines[i].trim() === '') {
		i--;
	}
	return i >= 0 && lines[i].trim().endsWith('*/');
}

export function registerGenerateAllDocBlocksCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.generateDocBlocksForFile', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor || editor.document.languageId !== 'php') {
			return;
		}
		const lines: string[] = [];
		for (let i = 0; i < editor.document.lineCount; i++) {
			lines.push(editor.document.lineAt(i).text);
		}

		const targets: { line: number; decl: ParsedDeclaration }[] = [];
		let cursor = 0;
		while (cursor < lines.length) {
			const found = parseDeclarationAt(lines, cursor);
			if (!found) {
				cursor++;
				continue;
			}
			if (!hasDocBlockAbove(lines, found.line)) {
				targets.push({ line: found.line, decl: found.decl });
			}
			cursor = found.line + 1;
		}

		if (targets.length === 0) {
			void vscode.window.showInformationMessage('PHP Toolkit: nada para documentar (tudo já tem docblock).');
			return;
		}

		await editor.edit((builder) => {
			for (const { line, decl } of targets) {
				const indent = indentOf(editor.document.lineAt(line).text);
				const block = formatDocBlock(indent, buildDocLines(decl)) + '\n';
				builder.insert(new vscode.Position(line, 0), block);
			}
		});

		void vscode.window.showInformationMessage(`PHP Toolkit: ${targets.length} docblock(s) adicionado(s).`);
	});
}

export function registerGenerateDocBlockCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.generateDocBlock', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor || editor.document.languageId !== 'php') {
			return;
		}
		const line = editor.selection.active.line;
		const inserted = await insertDocBlock(editor, line);
		if (!inserted) {
			void vscode.window.showInformationMessage('PHP Toolkit: No function, class or property found below the cursor.');
		}
	});
}

/**
 * Watches for the user typing `/**` followed by Enter directly above a
 * declaration and expands it into a full PHPDoc block, mirroring the
 * behaviour of popular PHPDoc extensions.
 */
export function registerPhpDocAutoTrigger(): vscode.Disposable {
	return vscode.workspace.onDidChangeTextDocument(async (event) => {
		const cfg = vscode.workspace.getConfiguration('phptoolkit');
		if (!cfg.get<boolean>('phpdoc.autoTrigger', true)) {
			return;
		}
		if (event.document.languageId !== 'php' || event.contentChanges.length !== 1) {
			return;
		}
		const change = event.contentChanges[0];
		if (change.text !== '\n' && change.text !== '\r\n') {
			return;
		}

		const editor = vscode.window.visibleTextEditors.find((e) => e.document === event.document);
		if (!editor) {
			return;
		}

		const triggerLineNumber = change.range.start.line;
		if (triggerLineNumber >= event.document.lineCount) {
			return;
		}
		const triggerLine = event.document.lineAt(triggerLineNumber).text;
		if (!/^\s*\/\*\*\s*$/.test(triggerLine)) {
			return;
		}

		const cursorLine = triggerLineNumber + 1;
		if (cursorLine >= event.document.lineCount) {
			return;
		}
		const cursorLineText = event.document.lineAt(cursorLine).text;
		if (cursorLineText.trim() !== '') {
			// Not the empty "/**\n|\n" shape a normal docblock-open produces.
			return;
		}
		const closingLine = event.document.lineAt(cursorLine + 1)?.text ?? '';
		if (!/^\s*\*\/\s*$/.test(closingLine)) {
			return;
		}

		const found = findDeclarationBelow(event.document, cursorLine + 1);
		if (!found) {
			return;
		}

		const indent = indentOf(event.document.lineAt(triggerLineNumber).text);
		const docLines = buildDocLines(found.decl);
		const replacement = formatDocBlock(indent, docLines);

		const startPos = new vscode.Position(triggerLineNumber, 0);
		const endPos = new vscode.Position(cursorLine + 1, closingLine.length);
		await editor.edit((builder) => builder.replace(new vscode.Range(startPos, endPos), replacement));

		const finalLine = triggerLineNumber + docLines.length;
		const lastDocLine = editor.document.lineAt(Math.min(finalLine, editor.document.lineCount - 1));
		editor.selection = new vscode.Selection(lastDocLine.range.end, lastDocLine.range.end);
	});
}
