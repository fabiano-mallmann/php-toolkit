/**
 * Parser for Xdebug's "cachegrind" profiler output format (the same format
 * KCachegrind/QCachegrind/Webgrind read). Reference: https://qcachegrindwin.sourceforge.io/html/CgFormat.html
 *
 * Aggregates cost per function by name across every occurrence in the file:
 * - `self`   — cost incurred directly at that function's own source lines.
 * - `inclusive` — self + the cost of every call it makes to other functions.
 * - `calls`  — how many times the function was invoked (summed across every call site).
 */

export interface FunctionStat {
	name: string;
	file: string;
	self: number[];
	inclusive: number[];
	calls: number;
}

export interface CachegrindProfile {
	events: string[];
	functions: FunctionStat[];
	creator: string | undefined;
	cmd: string | undefined;
	summary: number[] | undefined;
}

const EVENTS_RE = /^events:\s*(.+)$/;
const SUMMARY_RE = /^summary:\s*(.+)$/;
const FL_RE = /^fl=\((\d+)\)(?:\s+(.*))?$/;
const FN_RE = /^fn=\((\d+)\)(?:\s+(.*))?$/;
const CFN_RE = /^cfn=\((\d+)\)(?:\s+(.*))?$/;
const CALLS_RE = /^calls=(\d+)(?:\s+.*)?$/;
const POSITION_COST_RE = /^-?\d+((?:\s+-?\d+)+)\s*$/;

export function parseCachegrind(text: string): CachegrindProfile {
	let events: string[] = ['Time'];
	let creator: string | undefined;
	let cmd: string | undefined;
	let summary: number[] | undefined;

	const fileById = new Map<number, string>();
	const fnById = new Map<number, string>();
	const stats = new Map<string, FunctionStat>();

	function ensureStat(name: string, file: string): FunctionStat {
		let s = stats.get(name);
		if (!s) {
			s = { name, file, self: new Array(events.length).fill(0), inclusive: new Array(events.length).fill(0), calls: 0 };
			stats.set(name, s);
		} else if (!s.file && file) {
			s.file = file;
		}
		return s;
	}

	let currentFile = '';
	let currentFnName: string | undefined;
	let pendingCalleeName: string | undefined;
	let pendingCalleeCount = 0;

	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (line === '') {
			pendingCalleeName = undefined;
			continue;
		}

		let m: RegExpMatchArray | null;
		if ((m = line.match(EVENTS_RE))) {
			events = m[1].trim().split(/\s+/);
			continue;
		}
		if (line.startsWith('creator:')) {
			creator = line.slice('creator:'.length).trim();
			continue;
		}
		if (line.startsWith('cmd:')) {
			cmd = line.slice('cmd:'.length).trim();
			continue;
		}
		if ((m = line.match(SUMMARY_RE))) {
			summary = m[1].trim().split(/\s+/).map(Number);
			continue;
		}
		if ((m = line.match(FL_RE))) {
			const id = Number(m[1]);
			if (m[2]) {
				fileById.set(id, m[2].trim());
			}
			currentFile = fileById.get(id) ?? '';
			continue;
		}
		if ((m = line.match(FN_RE))) {
			const id = Number(m[1]);
			if (m[2]) {
				fnById.set(id, m[2].trim());
			}
			currentFnName = fnById.get(id) ?? `{unknown fn ${id}}`;
			ensureStat(currentFnName, currentFile);
			pendingCalleeName = undefined;
			continue;
		}
		if (line.startsWith('cfl=')) {
			continue; // callee's file — not needed for the aggregate view.
		}
		if ((m = line.match(CFN_RE))) {
			const id = Number(m[1]);
			if (m[2]) {
				fnById.set(id, m[2].trim());
			}
			pendingCalleeName = fnById.get(id) ?? `{unknown fn ${id}}`;
			continue;
		}
		if ((m = line.match(CALLS_RE))) {
			pendingCalleeCount = Number(m[1]);
			continue;
		}
		if ((m = line.match(POSITION_COST_RE)) && currentFnName) {
			const values = m[1].trim().split(/\s+/).map(Number);
			const callerStat = ensureStat(currentFnName, currentFile);
			if (pendingCalleeName) {
				const calleeStat = ensureStat(pendingCalleeName, '');
				for (let i = 0; i < events.length; i++) {
					callerStat.inclusive[i] += values[i] ?? 0;
				}
				calleeStat.calls += pendingCalleeCount || 1;
				pendingCalleeName = undefined;
				pendingCalleeCount = 0;
			} else {
				for (let i = 0; i < events.length; i++) {
					callerStat.self[i] += values[i] ?? 0;
					callerStat.inclusive[i] += values[i] ?? 0;
				}
			}
			continue;
		}
	}

	return { events, functions: Array.from(stats.values()), creator, cmd, summary };
}
