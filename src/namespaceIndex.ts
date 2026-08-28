import * as vscode from 'vscode';

const NAMESPACE_RE = /^\s*namespace\s+([\w\\]+)\s*;/m;
const CLASS_LIKE_RE = /\b(?:class|interface|trait|enum)\s+(\w+)/g;

export interface ClassIndexEntry {
	fqn: string;
	shortName: string;
	uri: vscode.Uri;
}

/**
 * Best-effort workspace-wide index of PHP class/interface/trait/enum
 * declarations, keyed by short name, used to resolve `use` imports.
 */
export class NamespaceIndex implements vscode.Disposable {
	private readonly byShortName = new Map<string, Map<string, ClassIndexEntry>>();
	private readonly byFile = new Map<string, ClassIndexEntry[]>();
	private readonly disposables: vscode.Disposable[] = [];
	private ready: Promise<void> = Promise.resolve();

	constructor() {
		const watcher = vscode.workspace.createFileSystemWatcher('**/*.php');
		this.disposables.push(
			watcher,
			watcher.onDidCreate((uri) => void this.indexFile(uri)),
			watcher.onDidChange((uri) => void this.indexFile(uri)),
			watcher.onDidDelete((uri) => this.removeFile(uri))
		);
		this.ready = this.buildAll();
	}

	async whenReady(): Promise<void> {
		await this.ready;
	}

	private removeFile(uri: vscode.Uri) {
		const key = uri.toString();
		const existing = this.byFile.get(key);
		if (!existing) {
			return;
		}
		for (const entry of existing) {
			const bucket = this.byShortName.get(entry.shortName.toLowerCase());
			bucket?.delete(key + '#' + entry.fqn);
		}
		this.byFile.delete(key);
	}

	private async indexFile(uri: vscode.Uri): Promise<void> {
		let text: string;
		try {
			const bytes = await vscode.workspace.fs.readFile(uri);
			text = Buffer.from(bytes).toString('utf8');
		} catch {
			return;
		}

		this.removeFile(uri);

		const nsMatch = text.match(NAMESPACE_RE);
		const namespace = nsMatch ? nsMatch[1] : undefined;

		const entries: ClassIndexEntry[] = [];
		let m: RegExpExecArray | null;
		CLASS_LIKE_RE.lastIndex = 0;
		while ((m = CLASS_LIKE_RE.exec(text)) !== null) {
			const shortName = m[1];
			const fqn = namespace ? `${namespace}\\${shortName}` : shortName;
			entries.push({ fqn, shortName, uri });
		}

		this.byFile.set(uri.toString(), entries);
		for (const entry of entries) {
			const key = entry.shortName.toLowerCase();
			let bucket = this.byShortName.get(key);
			if (!bucket) {
				bucket = new Map();
				this.byShortName.set(key, bucket);
			}
			bucket.set(uri.toString() + '#' + entry.fqn, entry);
		}
	}

	private async buildAll(): Promise<void> {
		const files = await vscode.workspace.findFiles('**/*.php', '**/{node_modules,vendor}/**', 5000);
		await Promise.all(files.map((uri) => this.indexFile(uri)));
	}

	/** Returns all known class-like entries matching a short name (case-insensitive). */
	lookup(shortName: string): ClassIndexEntry[] {
		const bucket = this.byShortName.get(shortName.toLowerCase());
		return bucket ? Array.from(bucket.values()) : [];
	}

	/** Returns every indexed entry, across all short names — used for prefix-based completion. */
	allEntries(): ClassIndexEntry[] {
		const all: ClassIndexEntry[] = [];
		for (const bucket of this.byShortName.values()) {
			all.push(...bucket.values());
		}
		return all;
	}

	dispose(): void {
		for (const d of this.disposables) {
			d.dispose();
		}
	}
}
