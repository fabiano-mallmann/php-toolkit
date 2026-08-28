import * as fs from 'fs';
import * as path from 'path';

/**
 * Resolves how to invoke a Composer-installed CLI tool (phpunit, phpcs, phpstan, php-cs-fixer, ...):
 * prefers `<configuredPath>` if set, then `vendor/bin/<name>` (run through the PHP executable so it
 * works the same on every OS), and finally falls back to a global `<name>` on PATH.
 */
export function resolveVendorBin(
	cwd: string,
	name: string,
	configuredPath: string,
	phpExecutable: string
): { command: string; prefixArgs: string[] } {
	if (configuredPath) {
		return { command: phpExecutable, prefixArgs: [configuredPath] };
	}
	const local = path.join(cwd, 'vendor', 'bin', name);
	if (fs.existsSync(local)) {
		return { command: phpExecutable, prefixArgs: [local] };
	}
	return { command: name, prefixArgs: [] };
}
