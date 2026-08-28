const NAMESPACE_RE = /^\s*namespace\s+([\w\\]+)\s*;/m;
const CLASS_RE = /^\s*(?:abstract\s+|final\s+)?class\s+(\w+)(?:\s+extends\s+([\w\\]+))?/;
const METHOD_RE = /^\s*(?:public\s+|protected\s+|private\s+|static\s+|final\s+)*function\s+(\w+)\s*\(/;
const TEST_ATTRIBUTE_RE = /#\[\s*(?:PHPUnit\\Framework\\Attributes\\)?Test\b/;
const TEST_ANNOTATION_RE = /@test\b/;
const COMMENTY_LINE_RE = /^\s*(?:\/\*\*?|\*|\/\/|#\[)/;

export interface DiscoveredTestMethod {
	name: string;
	line: number;
}

export interface DiscoveredTestClass {
	name: string;
	fqcn: string;
	line: number;
	methods: DiscoveredTestMethod[];
}

/** Best-effort scan for PHPUnit test classes/methods in a single file's text. */
export function discoverTests(text: string): DiscoveredTestClass[] {
	const lines = text.split(/\r?\n/);
	const nsMatch = text.match(NAMESPACE_RE);
	const namespace = nsMatch ? nsMatch[1] : undefined;

	const classes: DiscoveredTestClass[] = [];
	let current: DiscoveredTestClass | undefined;
	let pendingTestMarker = false;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];

		const classMatch = line.match(CLASS_RE);
		if (classMatch) {
			const extendsName = classMatch[2] ?? '';
			const looksLikeTest = /TestCase$/.test(extendsName) || /Test$/.test(classMatch[1]);
			current = looksLikeTest
				? {
						name: classMatch[1],
						fqcn: namespace ? `${namespace}\\${classMatch[1]}` : classMatch[1],
						line: i,
						methods: []
				  }
				: undefined;
			if (current) {
				classes.push(current);
			}
			pendingTestMarker = false;
			continue;
		}

		if (!current) {
			continue;
		}

		if (TEST_ATTRIBUTE_RE.test(line) || TEST_ANNOTATION_RE.test(line)) {
			pendingTestMarker = true;
			continue;
		}

		const methodMatch = line.match(METHOD_RE);
		if (methodMatch) {
			const name = methodMatch[1];
			if (/^test/.test(name) || pendingTestMarker) {
				current.methods.push({ name, line: i });
			}
			pendingTestMarker = false;
			continue;
		}

		if (line.trim() !== '' && !COMMENTY_LINE_RE.test(line)) {
			pendingTestMarker = false;
		}
	}

	return classes;
}
