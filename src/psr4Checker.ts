import * as vscode from 'vscode';
import { expectedNamespaceFor, loadPsr4Mappings, Psr4Mapping } from './composerAutoload';

const NAMESPACE_LINE_RE = /^(\s*namespace\s+)([\w\\]+)(\s*;)/;
const PSR4_MISMATCH_CODE = 'psr4-mismatch';

/** Warns when a file's `namespace` declaration doesn't match composer.json's PSR-4 autoload map. */
export class Psr4Checker implements vscode.Disposable {
	private readonly collection = vscode.languages.createDiagnosticCollection('phptoolkit-psr4');
	private readonly disposables: vscode.Disposable[] = [];
	private readonly mappingsByFolder = new Map<string, Psr4Mapping[]>();

	constructor() {
		this.disposables.push(
			this.collection,
			vscode.workspace.onDidOpenTextDocument((doc) => void this.check(doc)),
			vscode.workspace.onDidSaveTextDocument((doc) => {
				if (doc.uri.path.endsWith('composer.json')) {
					this.mappingsByFolder.clear();
				}
				void this.check(doc);
			}),
			vscode.workspace.onDidCloseTextDocument((doc) => this.collection.delete(doc.uri))
		);
		for (const doc of vscode.workspace.textDocuments) {
			void this.check(doc);
		}
	}

	private async getMappings(folder: vscode.WorkspaceFolder): Promise<Psr4Mapping[]> {
		const key = folder.uri.toString();
		let mappings = this.mappingsByFolder.get(key);
		if (!mappings) {
			mappings = await loadPsr4Mappings(folder);
			this.mappingsByFolder.set(key, mappings);
		}
		return mappings;
	}

	async check(document: vscode.TextDocument): Promise<void> {
		if (document.languageId !== 'php') {
			return;
		}
		const enable = vscode.workspace.getConfiguration('phptoolkit').get<boolean>('psr4Check.enable', true);
		const folder = vscode.workspace.getWorkspaceFolder(document.uri);
		if (!enable || !folder) {
			this.collection.delete(document.uri);
			return;
		}

		const mappings = await this.getMappings(folder);
		const expected = mappings.length > 0 ? expectedNamespaceFor(document.uri.fsPath, mappings) : undefined;
		if (!expected) {
			this.collection.delete(document.uri);
			return;
		}

		for (let i = 0; i < document.lineCount; i++) {
			const match = document.lineAt(i).text.match(NAMESPACE_LINE_RE);
			if (!match) {
				continue;
			}
			if (match[2] === expected) {
				this.collection.delete(document.uri);
				return;
			}
			const start = match[1].length;
			const range = new vscode.Range(i, start, i, start + match[2].length);
			const diagnostic = new vscode.Diagnostic(
				range,
				`Namespace não bate com o autoload PSR-4 do composer.json (esperado: ${expected}).`,
				vscode.DiagnosticSeverity.Warning
			);
			diagnostic.source = 'phptoolkit-psr4';
			diagnostic.code = PSR4_MISMATCH_CODE;
			this.collection.set(document.uri, [diagnostic]);
			return;
		}
		this.collection.delete(document.uri);
	}

	dispose(): void {
		for (const d of this.disposables) {
			d.dispose();
		}
	}
}

export function registerPsr4QuickFix(): vscode.Disposable {
	return vscode.languages.registerCodeActionsProvider(
		'php',
		{
			provideCodeActions(document, _range, context) {
				const diag = context.diagnostics.find((d) => d.code === PSR4_MISMATCH_CODE);
				if (!diag) {
					return [];
				}
				const expected = /esperado: ([\w\\]+)/.exec(diag.message)?.[1];
				if (!expected) {
					return [];
				}
				const action = new vscode.CodeAction('Corrigir namespace para bater com composer.json', vscode.CodeActionKind.QuickFix);
				action.diagnostics = [diag];
				action.edit = new vscode.WorkspaceEdit();
				action.edit.replace(document.uri, diag.range, expected);
				return [action];
			}
		},
		{ providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
	);
}
