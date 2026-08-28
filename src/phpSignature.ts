/**
 * Lightweight, regex/heuristic based parsing of PHP declarations.
 * Not a full PHP parser — good enough to drive PHPDoc generation.
 */

export interface ParsedParam {
	name: string;
	type: string | undefined;
	defaultValue: string | undefined;
	variadic: boolean;
	byRef: boolean;
}

export interface ParsedFunction {
	kind: 'function';
	name: string;
	visibility: 'public' | 'protected' | 'private';
	params: ParsedParam[];
	returnType: string | undefined;
	isConstructor: boolean;
}

export interface ParsedClassLike {
	kind: 'class' | 'interface' | 'trait' | 'enum';
	name: string;
}

export interface ParsedProperty {
	kind: 'property';
	name: string;
	type: string | undefined;
}

export type ParsedDeclaration = ParsedFunction | ParsedClassLike | ParsedProperty;

const FUNCTION_HEAD = /^\s*((?:(?:public|protected|private|static|abstract|final)\s+)*)function\s+&?\s*(\w+)\s*\(/;
const CLASS_HEAD = /^\s*(?:abstract\s+|final\s+|readonly\s+)*(class|interface|trait|enum)\s+(\w+)/;
const PROPERTY_HEAD = /^\s*(?:public|protected|private)\s+(?:static\s+|readonly\s+)*(\??[\w\\|]+\s+)?\$(\w+)\s*(?:=|;)/;

/**
 * Joins `lines` starting at `startIndex` until the parameter list's
 * parentheses are balanced, returning the combined declaration text.
 */
function collectBalanced(lines: string[], startIndex: number): string {
	let text = '';
	let depth = 0;
	let started = false;
	for (let i = startIndex; i < lines.length && i < startIndex + 25; i++) {
		const line = lines[i];
		text += (i === startIndex ? '' : ' ') + line;
		for (const ch of line) {
			if (ch === '(') { depth++; started = true; }
			else if (ch === ')') { depth--; }
		}
		if (started && depth <= 0) {
			break;
		}
	}
	return text;
}

function splitTopLevel(paramList: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let current = '';
	for (const ch of paramList) {
		if (ch === '(' || ch === '[' || ch === '{') { depth++; }
		if (ch === ')' || ch === ']' || ch === '}') { depth--; }
		if (ch === ',' && depth === 0) {
			parts.push(current);
			current = '';
			continue;
		}
		current += ch;
	}
	if (current.trim().length > 0) {
		parts.push(current);
	}
	return parts;
}

function parseParam(raw: string): ParsedParam | undefined {
	const text = raw.trim();
	if (!text) {
		return undefined;
	}
	const match = text.match(
		/^(?:(?:public|protected|private)\s+(?:readonly\s+)?)?(?:readonly\s+)?([?\w\\|]+(?:\s*\|\s*[?\w\\|]+)*\s+)?(&)?\s*(\.\.\.)?\$(\w+)\s*(?:=\s*(.+))?$/
	);
	if (!match) {
		return undefined;
	}
	const [, type, byRef, variadic, name, defaultValue] = match;
	return {
		name,
		type: type ? type.trim() : undefined,
		defaultValue: defaultValue ? defaultValue.trim() : undefined,
		variadic: Boolean(variadic),
		byRef: Boolean(byRef)
	};
}

/**
 * Looks at the declaration starting on `lineIndex` (skipping blank lines)
 * and returns a structural description, or undefined if none is found.
 */
export function parseDeclarationAt(lines: string[], lineIndex: number): { decl: ParsedDeclaration; line: number } | undefined {
	let line = lineIndex;
	while (line < lines.length && lines[line].trim() === '') {
		line++;
	}
	if (line >= lines.length) {
		return undefined;
	}
	const text = lines[line];

	const classMatch = text.match(CLASS_HEAD);
	if (classMatch) {
		const kind = classMatch[1] as ParsedClassLike['kind'];
		return { decl: { kind, name: classMatch[2] }, line };
	}

	const propMatch = text.match(PROPERTY_HEAD);
	if (propMatch && !FUNCTION_HEAD.test(text)) {
		return { decl: { kind: 'property', name: propMatch[2], type: propMatch[1]?.trim() }, line };
	}

	const funcMatch = text.match(FUNCTION_HEAD);
	if (funcMatch) {
		const full = collectBalanced(lines, line);
		const parenStart = full.indexOf('(');
		const parenEnd = full.lastIndexOf(')');
		const paramList = parenStart >= 0 && parenEnd > parenStart ? full.slice(parenStart + 1, parenEnd) : '';
		const params = splitTopLevel(paramList)
			.map(parseParam)
			.filter((p): p is ParsedParam => p !== undefined);

		const afterParen = full.slice(parenEnd + 1);
		const returnMatch = afterParen.match(/:\s*([?\w\\|]+)/);

		const name = funcMatch[2];
		const visibilityMatch = /\b(public|protected|private)\b/.exec(funcMatch[1]);
		return {
			decl: {
				kind: 'function',
				name,
				visibility: (visibilityMatch?.[1] as ParsedFunction['visibility']) ?? 'public',
				params,
				returnType: returnMatch ? returnMatch[1].trim() : undefined,
				isConstructor: name.toLowerCase() === '__construct'
			},
			line
		};
	}

	return undefined;
}

/** Guesses a PHPDoc type from a PHP default-value literal. */
export function inferTypeFromDefault(defaultValue: string): string {
	const v = defaultValue.trim();
	if (v === 'null') return 'mixed';
	if (v === 'true' || v === 'false') return 'bool';
	if (/^-?\d+$/.test(v)) return 'int';
	if (/^-?\d*\.\d+$/.test(v)) return 'float';
	if (/^(['"]).*\1$/.test(v)) return 'string';
	if (v.startsWith('[') || /^array\s*\(/.test(v)) return 'array';
	return 'mixed';
}

/** Converts a PHP type-hint (possibly nullable/union) into a PHPDoc type. */
export function normalizeTypeHint(type: string): string {
	let t = type.trim();
	let nullable = false;
	if (t.startsWith('?')) {
		nullable = true;
		t = t.slice(1);
	}
	if (nullable && !t.split('|').includes('null')) {
		t = `${t}|null`;
	}
	return t;
}
