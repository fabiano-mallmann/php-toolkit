import * as vscode from 'vscode';
import { findAllClassDeclarations, listMethodSignatures, listProperties } from './refactor/classBody';

const KIND_MAP: Record<string, vscode.SymbolKind> = {
	class: vscode.SymbolKind.Class,
	interface: vscode.SymbolKind.Interface,
	trait: vscode.SymbolKind.Struct,
	enum: vscode.SymbolKind.Enum
};

/** Outline/breadcrumbs for PHP files, built on the same regex-based class parser used by the refactorings. */
export class PhpDocumentSymbolProvider implements vscode.DocumentSymbolProvider {
	provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
		const lines: string[] = [];
		for (let i = 0; i < document.lineCount; i++) {
			lines.push(document.lineAt(i).text);
		}

		const results: vscode.DocumentSymbol[] = [];
		for (const { header, body } of findAllClassDeclarations(lines)) {
			const endLine = Math.min(body.closeBraceLine, document.lineCount - 1);
			const classRange = new vscode.Range(header.line, 0, endLine, lines[endLine]?.length ?? 0);
			const selectionRange = document.lineAt(header.line).range;
			const classSymbol = new vscode.DocumentSymbol(
				header.name,
				header.kind,
				KIND_MAP[header.kind] ?? vscode.SymbolKind.Class,
				classRange,
				selectionRange
			);

			for (const prop of listProperties(lines, body)) {
				const range = document.lineAt(prop.line).range;
				classSymbol.children.push(
					new vscode.DocumentSymbol(`$${prop.name}`, prop.type ?? '', vscode.SymbolKind.Property, range, range)
				);
			}

			for (const method of listMethodSignatures(lines, body, false)) {
				const lineNumber = Math.min(method.line, document.lineCount - 1);
				const range = document.lineAt(lineNumber).range;
				const label = `${method.name}(${method.params.map((p) => `$${p.name}`).join(', ')})`;
				classSymbol.children.push(
					new vscode.DocumentSymbol(label, method.returnType ?? '', vscode.SymbolKind.Method, range, range)
				);
			}

			results.push(classSymbol);
		}
		return results;
	}
}
