import * as vscode from 'vscode';
import { ParsedFunction, ParsedParam } from '../phpSignature';
import { NamespaceIndex } from '../namespaceIndex';
import {
	ClassBodyRange,
	ClassHeader,
	ClassProperty,
	findClassDeclaration,
	findEnclosingClass,
	listMethodNames,
	listMethodSignatures,
	listProperties
} from './classBody';

export function docLines(document: vscode.TextDocument): string[] {
	const lines: string[] = [];
	for (let i = 0; i < document.lineCount; i++) {
		lines.push(document.lineAt(i).text);
	}
	return lines;
}

function indentUnit(document: vscode.TextDocument, body: ClassBodyRange): string {
	const sampleLine = Math.min(body.openBraceLine + 1, body.closeBraceLine);
	const match = document.lineAt(sampleLine).text.match(/^[ \t]+/);
	return match ? match[0] : '    ';
}

export function paramSignature(p: ParsedParam): string {
	const type = p.type ? `${p.type} ` : '';
	const ref = p.byRef ? '&' : '';
	const variadic = p.variadic ? '...' : '';
	const def = p.defaultValue !== undefined ? ` = ${p.defaultValue}` : '';
	return `${type}${ref}${variadic}$${p.name}${def}`;
}

function pascalCase(name: string): string {
	return name.charAt(0).toUpperCase() + name.slice(1);
}

async function requireClassAtCursor(): Promise<
	{ editor: vscode.TextEditor; lines: string[]; header: ClassHeader; body: ClassBodyRange } | undefined
> {
	const editor = vscode.window.activeTextEditor;
	if (!editor || editor.document.languageId !== 'php') {
		return undefined;
	}
	const lines = docLines(editor.document);
	const found = findEnclosingClass(lines, editor.selection.active.line);
	if (!found) {
		void vscode.window.showInformationMessage('PHP Toolkit: posicione o cursor dentro de uma classe.');
		return undefined;
	}
	return { editor, lines, header: found.header, body: found.body };
}

export function registerGenerateConstructorCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.generateConstructor', async () => {
		const ctx = await requireClassAtCursor();
		if (!ctx) {
			return;
		}
		const { editor, lines, body } = ctx;

		if (listMethodNames(lines, body).has('__construct')) {
			void vscode.window.showInformationMessage('PHP Toolkit: essa classe já tem um construtor.');
			return;
		}
		const properties = listProperties(lines, body);
		if (properties.length === 0) {
			void vscode.window.showInformationMessage('PHP Toolkit: nenhuma propriedade tipada encontrada para gerar o construtor.');
			return;
		}

		const indent = indentUnit(editor.document, body);
		const params = properties.map((p) => `${p.type ? p.type + ' ' : ''}$${p.name}`).join(', ');
		const assigns = properties.map((p) => `${indent}${indent}$this->${p.name} = $${p.name};`).join('\n');
		const block = `\n${indent}public function __construct(${params})\n${indent}{\n${assigns}\n${indent}}\n`;

		const insertLine = properties[properties.length - 1].line + 1;
		await editor.edit((builder) => builder.insert(new vscode.Position(insertLine, 0), block));
	});
}

export function registerGenerateAccessorsCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.generateAccessors', async () => {
		const ctx = await requireClassAtCursor();
		if (!ctx) {
			return;
		}
		const { editor, lines, body } = ctx;

		const properties = listProperties(lines, body);
		if (properties.length === 0) {
			void vscode.window.showInformationMessage('PHP Toolkit: nenhuma propriedade tipada encontrada.');
			return;
		}

		const cursorLine = editor.selection.active.line;
		const onProperty = properties.find((p) => p.line === cursorLine);
		let selected: ClassProperty[];
		if (onProperty) {
			selected = [onProperty];
		} else {
			const picks = await vscode.window.showQuickPick(
				properties.map((p) => ({ label: `$${p.name}`, description: p.type ?? 'mixed', picked: true, prop: p })),
				{ canPickMany: true, placeHolder: 'Escolha as propriedades para gerar getters/setters' }
			);
			if (!picks || picks.length === 0) {
				return;
			}
			selected = picks.map((p) => p.prop);
		}

		const indent = indentUnit(editor.document, body);
		const methodNames = listMethodNames(lines, body);
		const blocks: string[] = [];
		for (const prop of selected) {
			const pascal = pascalCase(prop.name);
			const type = prop.type ?? 'mixed';
			if (!methodNames.has(`get${pascal}`)) {
				blocks.push(`\n${indent}public function get${pascal}(): ${type}\n${indent}{\n${indent}${indent}return $this->${prop.name};\n${indent}}\n`);
			}
			if (!prop.readonly && !methodNames.has(`set${pascal}`)) {
				blocks.push(
					`\n${indent}public function set${pascal}(${type} $${prop.name}): static\n${indent}{\n${indent}${indent}$this->${prop.name} = $${prop.name};\n${indent}${indent}return $this;\n${indent}}\n`
				);
			}
		}

		if (blocks.length === 0) {
			void vscode.window.showInformationMessage('PHP Toolkit: getters/setters já existem para as propriedades selecionadas.');
			return;
		}

		await editor.edit((builder) => builder.insert(new vscode.Position(body.closeBraceLine, 0), blocks.join('')));
	});
}

export function registerImplementMissingMethodsCommand(index: NamespaceIndex): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.implementMissingMethods', async () => {
		const ctx = await requireClassAtCursor();
		if (!ctx) {
			return;
		}
		const { editor, lines, header, body } = ctx;
		await index.whenReady();

		const sourceNames = [...header.implements, ...header.extends];
		if (sourceNames.length === 0) {
			void vscode.window.showInformationMessage('PHP Toolkit: essa classe não implementa nem estende nada.');
			return;
		}

		const existingMethods = listMethodNames(lines, body);
		const toGenerate: ParsedFunction[] = [];
		const notFound: string[] = [];

		for (const rawName of sourceNames) {
			const shortName = rawName.split('\\').pop() ?? rawName;
			const matches = index.lookup(shortName);
			if (matches.length === 0) {
				notFound.push(shortName);
				continue;
			}

			let text: string;
			try {
				const bytes = await vscode.workspace.fs.readFile(matches[0].uri);
				text = Buffer.from(bytes).toString('utf8');
			} catch {
				continue;
			}
			const targetLines = text.split(/\r?\n/);
			const targetDecl = findClassDeclaration(targetLines, shortName);
			if (!targetDecl) {
				continue;
			}
			const onlyAbstract = targetDecl.header.kind !== 'interface';
			for (const method of listMethodSignatures(targetLines, targetDecl.body, onlyAbstract)) {
				if (method.name === '__construct') {
					continue;
				}
				if (!existingMethods.has(method.name) && !toGenerate.some((m) => m.name === method.name)) {
					toGenerate.push(method);
				}
			}
		}

		if (toGenerate.length === 0) {
			const msg =
				notFound.length > 0
					? `PHP Toolkit: nada a implementar. Não encontrei no workspace: ${notFound.join(', ')}.`
					: 'PHP Toolkit: nenhum método pendente de implementação.';
			void vscode.window.showInformationMessage(msg);
			return;
		}

		const indent = indentUnit(editor.document, body);
		const blocks = toGenerate.map((m) => {
			const params = m.params.map(paramSignature).join(', ');
			const returnType = m.returnType ? `: ${m.returnType}` : '';
			return `\n${indent}${m.visibility} function ${m.name}(${params})${returnType}\n${indent}{\n${indent}${indent}throw new \\RuntimeException(sprintf('%s::%s() not implemented', static::class, __FUNCTION__));\n${indent}}\n`;
		});

		await editor.edit((builder) => builder.insert(new vscode.Position(body.closeBraceLine, 0), blocks.join('')));

		if (notFound.length > 0) {
			void vscode.window.showWarningMessage(`PHP Toolkit: não encontrei no workspace: ${notFound.join(', ')}.`);
		}
	});
}
