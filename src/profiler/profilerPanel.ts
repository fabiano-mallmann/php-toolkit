import * as vscode from 'vscode';
import * as path from 'path';
import { CachegrindProfile } from './cachegrindParser';

function escapeHtml(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatMicros(us: number): string {
	if (us >= 1_000_000) return `${(us / 1_000_000).toFixed(2)} s`;
	if (us >= 1_000) return `${(us / 1_000).toFixed(2)} ms`;
	return `${Math.round(us)} µs`;
}

/** Opens (or reuses) a Webview panel rendering an interactive function-cost table for a cachegrind profile. */
export function showProfilePanel(profile: CachegrindProfile, sourceLabel: string): void {
	const panel = vscode.window.createWebviewPanel(
		'phptoolkitProfile',
		`Xdebug Profile: ${sourceLabel}`,
		vscode.ViewColumn.Active,
		{ enableScripts: true, retainContextWhenHidden: true }
	);
	panel.webview.html = buildHtml(profile, sourceLabel);
}

export function buildHtml(profile: CachegrindProfile, sourceLabel: string): string {
	const timeIdx = profile.events.findIndex((e) => /time/i.test(e));
	const memIdx = profile.events.findIndex((e) => /mem/i.test(e));

	const rows = profile.functions.map((f) => ({
		name: f.name,
		file: f.file ? path.basename(f.file) : '',
		fullFile: f.file,
		calls: f.calls,
		selfTime: timeIdx >= 0 ? f.self[timeIdx] : 0,
		inclTime: timeIdx >= 0 ? f.inclusive[timeIdx] : 0,
		selfMem: memIdx >= 0 ? f.self[memIdx] : 0,
		inclMem: memIdx >= 0 ? f.inclusive[memIdx] : 0
	}));

	const totalSelfTime = rows.reduce((s, r) => s + r.selfTime, 0);
	rows.sort((a, b) => b.selfTime - a.selfTime);

	const rowsJson = JSON.stringify(rows);
	const meta = [
		profile.creator ? `<div><b>Creator:</b> ${escapeHtml(profile.creator)}</div>` : '',
		profile.cmd ? `<div><b>Cmd:</b> ${escapeHtml(profile.cmd)}</div>` : '',
		`<div><b>Total self time:</b> ${escapeHtml(formatMicros(totalSelfTime))}</div>`,
		`<div><b>Functions:</b> ${rows.length}</div>`
	]
		.filter(Boolean)
		.join('');

	return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
	:root {
		color-scheme: light dark;
	}
	body {
		font-family: var(--vscode-font-family, sans-serif);
		font-size: var(--vscode-font-size, 13px);
		color: var(--vscode-foreground, #cccccc);
		background: var(--vscode-editor-background, #1e1e1e);
		padding: 12px 16px;
	}
	h2 { margin: 0 0 4px 0; font-weight: 600; }
	.meta { color: var(--vscode-descriptionForeground, #9d9d9d); font-size: 12px; margin-bottom: 12px; display: flex; gap: 18px; flex-wrap: wrap; }
	.filter { margin-bottom: 8px; }
	.filter input {
		background: var(--vscode-input-background, #3c3c3c);
		color: var(--vscode-input-foreground, #cccccc);
		border: 1px solid var(--vscode-input-border, transparent);
		padding: 4px 8px;
		width: 260px;
		border-radius: 2px;
	}
	table { border-collapse: collapse; width: 100%; }
	th, td { padding: 4px 10px; text-align: right; white-space: nowrap; }
	th:nth-child(2), td:nth-child(2), th:last-child, td:last-child { text-align: left; }
	th {
		position: sticky; top: 0;
		background: var(--vscode-editor-background, #1e1e1e);
		border-bottom: 1px solid var(--vscode-panel-border, #8888);
		cursor: pointer;
		user-select: none;
	}
	th:hover { color: var(--vscode-textLink-activeForeground, #3794ff); }
	tbody tr:hover { background: var(--vscode-list-hoverBackground, #2a2d2e); }
	.bar-cell { position: relative; }
	.bar {
		position: absolute; left: 0; top: 0; bottom: 0;
		background: var(--vscode-textLink-foreground, #3794ff);
		opacity: 0.25;
	}
	.pct-text { position: relative; }
	.fn-name { font-family: var(--vscode-editor-font-family, monospace); }
	.file-name { color: var(--vscode-descriptionForeground, #9d9d9d); font-size: 11px; }
	.sort-arrow { opacity: 0.6; font-size: 10px; }
</style>
</head>
<body>
	<h2>${escapeHtml(sourceLabel)}</h2>
	<div class="meta">${meta}</div>
	<div class="filter"><input id="filter" type="text" placeholder="Filtrar por nome de função..." /></div>
	<table>
		<thead>
			<tr>
				<th data-key="selfTime">Self % <span class="sort-arrow"></span></th>
				<th data-key="name">Função <span class="sort-arrow"></span></th>
				<th data-key="selfTime">Self Time <span class="sort-arrow"></span></th>
				<th data-key="inclTime">Incl. Time <span class="sort-arrow"></span></th>
				<th data-key="selfMem">Self Mem <span class="sort-arrow"></span></th>
				<th data-key="inclMem">Incl. Mem <span class="sort-arrow"></span></th>
				<th data-key="calls">Calls <span class="sort-arrow"></span></th>
				<th data-key="file">Arquivo</th>
			</tr>
		</thead>
		<tbody id="rows"></tbody>
	</table>

<script>
(function() {
	const rows = ${rowsJson};
	const totalSelfTime = ${JSON.stringify(totalSelfTime)};
	const tbody = document.getElementById('rows');
	const filterInput = document.getElementById('filter');
	let sortKey = 'selfTime';
	let sortDir = -1;

	function fmtMicros(us) {
		if (us >= 1000000) return (us / 1000000).toFixed(2) + ' s';
		if (us >= 1000) return (us / 1000).toFixed(2) + ' ms';
		return Math.round(us) + ' µs';
	}
	function fmtBytes(b) {
		const abs = Math.abs(b);
		if (abs >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(2) + ' MB';
		if (abs >= 1024) return (b / 1024).toFixed(2) + ' KB';
		return b + ' B';
	}
	function escapeHtml(s) {
		return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	}

	function render() {
		const query = filterInput.value.trim().toLowerCase();
		let filtered = query ? rows.filter((r) => r.name.toLowerCase().includes(query)) : rows.slice();
		filtered.sort((a, b) => {
			const av = a[sortKey], bv = b[sortKey];
			if (typeof av === 'string') return av.localeCompare(bv) * sortDir;
			return (av - bv) * sortDir;
		});
		tbody.innerHTML = filtered.map((r) => {
			const pct = totalSelfTime > 0 ? (r.selfTime / totalSelfTime) * 100 : 0;
			return '<tr>' +
				'<td class="bar-cell"><div class="bar" style="width:' + pct.toFixed(1) + '%"></div>' +
				'<span class="pct-text">' + pct.toFixed(1) + '%</span></td>' +
				'<td class="fn-name" title="' + escapeHtml(r.fullFile) + '">' + escapeHtml(r.name) + '</td>' +
				'<td>' + fmtMicros(r.selfTime) + '</td>' +
				'<td>' + fmtMicros(r.inclTime) + '</td>' +
				'<td>' + fmtBytes(r.selfMem) + '</td>' +
				'<td>' + fmtBytes(r.inclMem) + '</td>' +
				'<td>' + r.calls + '</td>' +
				'<td class="file-name">' + escapeHtml(r.file) + '</td>' +
				'</tr>';
		}).join('');
	}

	document.querySelectorAll('th[data-key]').forEach((th) => {
		th.addEventListener('click', () => {
			const key = th.getAttribute('data-key');
			if (sortKey === key) {
				sortDir *= -1;
			} else {
				sortKey = key;
				sortDir = key === 'name' || key === 'file' ? 1 : -1;
			}
			document.querySelectorAll('.sort-arrow').forEach((s) => (s.textContent = ''));
			th.querySelector('.sort-arrow').textContent = sortDir === 1 ? '▲' : '▼';
			render();
		});
	});
	filterInput.addEventListener('input', render);

	render();
})();
</script>
</body>
</html>`;
}
