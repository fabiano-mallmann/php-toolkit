import * as path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';

export interface PathMapping {
	serverPath: string;
	localPath: string;
}

/** Converts between local workspace filesystem paths and the `file://` URIs Xdebug sends. */
export class PathMapper {
	constructor(private readonly mappings: PathMapping[] = []) {}

	/** Local absolute path -> DBGp file URI to send in `breakpoint_set -f`. */
	localToDbgpUri(localPath: string): string {
		let p = localPath;
		for (const mapping of this.mappings) {
			if (p.startsWith(mapping.localPath)) {
				p = mapping.serverPath + p.slice(mapping.localPath.length);
				break;
			}
		}
		return pathToFileURL(p).toString();
	}

	/** DBGp file URI (from stack_get etc.) -> local absolute path for the DAP Source. */
	dbgpUriToLocal(fileUri: string): string {
		let p: string;
		try {
			p = fileURLToPath(fileUri);
		} catch {
			p = fileUri.replace(/^file:\/\//, '');
		}
		for (const mapping of this.mappings) {
			if (p.startsWith(mapping.serverPath)) {
				return path.normalize(mapping.localPath + p.slice(mapping.serverPath.length));
			}
		}
		return path.normalize(p);
	}
}
