import * as vscode from 'vscode';

const ENV_KEY_LINE_RE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/;
const ENV_CALL_RE = /\benv\(\s*(['"])([A-Za-z_][A-Za-z0-9_]*)\1/g;
const ENV_FILE_NAMES = ['.env', '.env.example'];

export function parseEnvKeysFromText(text: string): Set<string> {
	const keys = new Set<string>();
	for (const line of text.split(/\r?\n/)) {
		const m = line.match(ENV_KEY_LINE_RE);
		if (m) {
			keys.add(m[1]);
		}
	}
	return keys;
}

async function loadEnvKeys(folder: vscode.WorkspaceFolder): Promise<Set<string> | undefined> {
	const keys = new Set<string>();
	let foundAny = false;
	for (const name of ENV_FILE_NAMES) {
		try {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder.uri, name));
			foundAny = true;
			for (const key of parseEnvKeysFromText(Buffer.from(bytes).toString('utf8'))) {
				keys.add(key);
			}
		} catch {
			/* file doesn't exist */
		}
	}
	return foundAny ? keys : undefined;
}

/** Warns when `env('KEY')` in PHP code references a key missing from `.env`/`.env.example`. Opt-in. */
export class EnvChecker implements vscode.Disposable {
	private readonly collection = vscode.languages.createDiagnosticCollection('phptoolkit-env');
	private readonly disposables: vscode.Disposable[] = [];
	private readonly keysByFolder = new Map<string, Set<string> | undefined>();

	constructor() {
		this.disposables.push(
			this.collection,
			vscode.workspace.onDidOpenTextDocument((doc) => void this.check(doc)),
			vscode.workspace.onDidSaveTextDocument((doc) => {
				if (ENV_FILE_NAMES.includes(doc.uri.path.split('/').pop() ?? '')) {
					this.keysByFolder.clear();
				}
				void this.check(doc);
			}),
			vscode.workspace.onDidCloseTextDocument((doc) => this.collection.delete(doc.uri))
		);
		for (const doc of vscode.workspace.textDocuments) {
			void this.check(doc);
		}
	}

	private async getKeys(folder: vscode.WorkspaceFolder): Promise<Set<string> | undefined> {
		const key = folder.uri.toString();
		if (!this.keysByFolder.has(key)) {
			this.keysByFolder.set(key, await loadEnvKeys(folder));
		}
		return this.keysByFolder.get(key);
	}

	async check(document: vscode.TextDocument): Promise<void> {
		if (document.languageId !== 'php') {
			return;
		}
		const enable = vscode.workspace.getConfiguration('phptoolkit').get<boolean>('env.enable', false);
		const folder = vscode.workspace.getWorkspaceFolder(document.uri);
		if (!enable || !folder) {
			this.collection.delete(document.uri);
			return;
		}

		const knownKeys = await this.getKeys(folder);
		if (!knownKeys) {
			this.collection.delete(document.uri);
			return;
		}

		const diagnostics: vscode.Diagnostic[] = [];
		for (let i = 0; i < document.lineCount; i++) {
			const text = document.lineAt(i).text;
			ENV_CALL_RE.lastIndex = 0;
			let m: RegExpExecArray | null;
			while ((m = ENV_CALL_RE.exec(text)) !== null) {
				const key = m[2];
				if (!knownKeys.has(key)) {
					const start = m.index + m[0].lastIndexOf(key);
					const range = new vscode.Range(i, start, i, start + key.length);
					const diagnostic = new vscode.Diagnostic(
						range,
						`Chave "${key}" não encontrada em .env/.env.example.`,
						vscode.DiagnosticSeverity.Warning
					);
					diagnostic.source = 'phptoolkit-env';
					diagnostics.push(diagnostic);
				}
			}
		}

		if (diagnostics.length > 0) {
			this.collection.set(document.uri, diagnostics);
		} else {
			this.collection.delete(document.uri);
		}
	}

	dispose(): void {
		for (const d of this.disposables) {
			d.dispose();
		}
	}
}
