import * as vscode from 'vscode';
import * as path from 'path';

export interface Psr4Mapping {
	prefix: string;
	dir: string;
}

/** Reads `autoload["psr-4"]` + `autoload-dev["psr-4"]` from composer.json, sorted most-specific-dir-first. */
export async function loadPsr4Mappings(folder: vscode.WorkspaceFolder): Promise<Psr4Mapping[]> {
	const uri = vscode.Uri.joinPath(folder.uri, 'composer.json');
	let json: any;
	try {
		const bytes = await vscode.workspace.fs.readFile(uri);
		json = JSON.parse(Buffer.from(bytes).toString('utf8'));
	} catch {
		return [];
	}

	const mappings: Psr4Mapping[] = [];
	const collect = (autoload: any) => {
		const psr4 = autoload?.['psr-4'];
		if (!psr4 || typeof psr4 !== 'object') {
			return;
		}
		for (const [prefix, dirs] of Object.entries(psr4)) {
			const dirList = Array.isArray(dirs) ? dirs : [dirs];
			for (const dir of dirList as string[]) {
				mappings.push({ prefix, dir: path.join(folder.uri.fsPath, dir) });
			}
		}
	};
	collect(json.autoload);
	collect(json['autoload-dev']);

	return mappings.sort((a, b) => b.dir.length - a.dir.length);
}

/** Computes the namespace composer.json's PSR-4 map expects for an absolute file path. */
export function expectedNamespaceFor(filePath: string, mappings: Psr4Mapping[]): string | undefined {
	for (const mapping of mappings) {
		const dirWithSep = mapping.dir.endsWith(path.sep) ? mapping.dir : mapping.dir + path.sep;
		if (!filePath.startsWith(dirWithSep)) {
			continue;
		}
		const relativeDir = path.dirname(filePath).slice(dirWithSep.length);
		const prefix = mapping.prefix.replace(/\\+$/, '');
		if (relativeDir === '' || relativeDir === '.') {
			return prefix;
		}
		const suffix = relativeDir.split(path.sep).filter(Boolean).join('\\');
		return suffix ? `${prefix}\\${suffix}` : prefix;
	}
	return undefined;
}
