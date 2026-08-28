import { ParsedFunction, parseDeclarationAt } from '../phpSignature';

const CLASS_HEAD_RE =
	/^\s*(?:abstract\s+|final\s+|readonly\s+)*(class|interface|trait|enum)\s+(\w+)(?:\s+extends\s+([\w\\,\s]+?))?(?:\s+implements\s+([\w\\,\s]+?))?\s*(\{)?\s*$/;
const METHOD_NAME_RE = /^\s*(?:(?:public|protected|private|static|abstract|final)\s+)*function\s+&?\s*(\w+)\s*\(/;
const PROPERTY_RE =
	/^\s*(public|protected|private)\s+(?:(static)\s+)?(?:(readonly)\s+)?(\??[\w\\|]+\s+)?\$(\w+)\s*(?:=\s*(.+?))?;/;

export interface ClassHeader {
	kind: string;
	name: string;
	extends: string[];
	implements: string[];
	line: number;
}

export interface ClassBodyRange {
	openBraceLine: number;
	closeBraceLine: number;
}

export interface ClassProperty {
	visibility: string;
	name: string;
	type: string | undefined;
	readonly: boolean;
	line: number;
}

function findBodyRange(lines: string[], classLine: number): ClassBodyRange | undefined {
	let openLine = -1;
	let depth = 0;
	for (let i = classLine; i < lines.length; i++) {
		const line = lines[i];
		for (const ch of line) {
			if (ch === '{') {
				if (openLine === -1) {
					openLine = i;
				}
				depth++;
			} else if (ch === '}') {
				depth--;
				if (depth === 0 && openLine !== -1) {
					return { openBraceLine: openLine, closeBraceLine: i };
				}
			}
		}
	}
	return undefined;
}

function toHeader(match: RegExpMatchArray, line: number): ClassHeader {
	return {
		kind: match[1],
		name: match[2],
		extends: match[3] ? match[3].split(',').map((s) => s.trim()).filter(Boolean) : [],
		implements: match[4] ? match[4].split(',').map((s) => s.trim()).filter(Boolean) : [],
		line
	};
}

/** Finds the class/interface/trait whose body contains `fromLine` (searching upward). */
export function findEnclosingClass(
	lines: string[],
	fromLine: number
): { header: ClassHeader; body: ClassBodyRange } | undefined {
	for (let i = Math.min(fromLine, lines.length - 1); i >= 0; i--) {
		const match = lines[i].match(CLASS_HEAD_RE);
		if (!match) {
			continue;
		}
		const body = findBodyRange(lines, i);
		if (!body || fromLine < i || fromLine > body.closeBraceLine) {
			continue;
		}
		return { header: toHeader(match, i), body };
	}
	return undefined;
}

/** Finds every top-level class/interface/trait/enum declaration in a file (usually just one). */
export function findAllClassDeclarations(lines: string[]): { header: ClassHeader; body: ClassBodyRange }[] {
	const results: { header: ClassHeader; body: ClassBodyRange }[] = [];
	for (let i = 0; i < lines.length; i++) {
		const match = lines[i].match(CLASS_HEAD_RE);
		if (!match) {
			continue;
		}
		const body = findBodyRange(lines, i);
		if (!body) {
			continue;
		}
		results.push({ header: toHeader(match, i), body });
		i = body.closeBraceLine;
	}
	return results;
}

/** Finds a top-level class/interface/trait declaration by name anywhere in the file. */
export function findClassDeclaration(
	lines: string[],
	name: string
): { header: ClassHeader; body: ClassBodyRange } | undefined {
	for (let i = 0; i < lines.length; i++) {
		const match = lines[i].match(CLASS_HEAD_RE);
		if (match && match[2] === name) {
			const body = findBodyRange(lines, i);
			if (!body) {
				return undefined;
			}
			return { header: toHeader(match, i), body };
		}
	}
	return undefined;
}

/** Lists typed properties declared directly in the class body (not inside methods). */
export function listProperties(lines: string[], body: ClassBodyRange): ClassProperty[] {
	const props: ClassProperty[] = [];
	let depth = 0;
	for (let i = body.openBraceLine; i <= body.closeBraceLine; i++) {
		const line = lines[i];
		if (depth === 1) {
			const m = line.match(PROPERTY_RE);
			if (m) {
				props.push({
					visibility: m[1],
					readonly: Boolean(m[3]),
					type: m[4] ? m[4].trim() : undefined,
					name: m[5],
					line: i
				});
			}
		}
		for (const ch of line) {
			if (ch === '{') depth++;
			else if (ch === '}') depth--;
		}
	}
	return props;
}

/** Names of all methods declared directly in the class body. */
export function listMethodNames(lines: string[], body: ClassBodyRange): Set<string> {
	const names = new Set<string>();
	let depth = 0;
	for (let i = body.openBraceLine; i <= body.closeBraceLine; i++) {
		const line = lines[i];
		if (depth === 1) {
			const m = line.match(METHOD_NAME_RE);
			if (m) {
				names.add(m[1]);
			}
		}
		for (const ch of line) {
			if (ch === '{') depth++;
			else if (ch === '}') depth--;
		}
	}
	return names;
}

/** Full signatures of methods declared directly in the class body (optionally only `abstract` ones). */
export function listMethodSignatures(
	lines: string[],
	body: ClassBodyRange,
	onlyAbstract: boolean
): (ParsedFunction & { line: number })[] {
	const results: (ParsedFunction & { line: number })[] = [];
	let depth = 0;
	for (let i = body.openBraceLine; i <= body.closeBraceLine; i++) {
		const line = lines[i];
		if (depth === 1 && METHOD_NAME_RE.test(line) && (!onlyAbstract || /\babstract\b/.test(line))) {
			const parsed = parseDeclarationAt(lines, i);
			if (parsed && parsed.decl.kind === 'function') {
				results.push({ ...parsed.decl, line: parsed.line });
			}
		}
		for (const ch of line) {
			if (ch === '{') depth++;
			else if (ch === '}') depth--;
		}
	}
	return results;
}
