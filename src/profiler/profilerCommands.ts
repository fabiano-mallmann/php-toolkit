import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { parseCachegrind } from './cachegrindParser';
import { showProfilePanel } from './profilerPanel';

function getConfig() {
	const cfg = vscode.workspace.getConfiguration('phptoolkit');
	return {
		executablePath: cfg.get<string>('executablePath', 'php'),
		outputDir: cfg.get<string>('profiler.outputDir', '')
	};
}

async function openAndShow(uri: vscode.Uri): Promise<void> {
	let text: string;
	try {
		const bytes = await vscode.workspace.fs.readFile(uri);
		text = Buffer.from(bytes).toString('utf8');
	} catch (err) {
		void vscode.window.showErrorMessage(`PHP Toolkit: não foi possível ler o arquivo: ${(err as Error).message}`);
		return;
	}
	const profile = parseCachegrind(text);
	if (profile.functions.length === 0) {
		void vscode.window.showWarningMessage(
			'PHP Toolkit: nenhum dado de função encontrado — o arquivo não parece ser um profile válido do Xdebug (cachegrind).'
		);
		return;
	}
	showProfilePanel(profile, path.basename(uri.fsPath));
}

export function registerOpenProfileCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.openXdebugProfile', async (uri?: vscode.Uri) => {
		let target = uri;
		if (!target) {
			const picked = await vscode.window.showOpenDialog({
				canSelectMany: false,
				filters: { 'Cachegrind profile': ['out'], 'Todos os arquivos': ['*'] },
				openLabel: 'Abrir profile'
			});
			target = picked?.[0];
		}
		if (!target) {
			return;
		}
		await openAndShow(target);
	});
}

function safeListCachegrindFiles(dir: string): string[] {
	try {
		return fs.readdirSync(dir).filter((f) => f.startsWith('cachegrind.out.'));
	} catch {
		return [];
	}
}

export function registerProfileScriptCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('phptoolkit.profileScript', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor || editor.document.languageId !== 'php') {
			void vscode.window.showInformationMessage('PHP Toolkit: abra um arquivo PHP para gerar o profile.');
			return;
		}
		if (editor.document.isDirty) {
			await editor.document.save();
		}

		const cfg = getConfig();
		const outputDir = cfg.outputDir || fs.mkdtempSync(path.join(os.tmpdir(), 'phptoolkit-profile-'));
		try {
			fs.mkdirSync(outputDir, { recursive: true });
		} catch {
			/* already exists */
		}

		const scriptPath = editor.document.uri.fsPath;
		const args = [
			'-dxdebug.mode=profile',
			`-dxdebug.output_dir=${outputDir}`,
			'-dxdebug.profiler_output_name=cachegrind.out.%p',
			scriptPath
		];

		await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'PHP Toolkit: gerando profile...' }, () =>
			runAndOpenProfile(cfg.executablePath, args, path.dirname(scriptPath), outputDir)
		);
	});
}

function runAndOpenProfile(executablePath: string, args: string[], cwd: string, outputDir: string): Promise<void> {
	return new Promise((resolve) => {
		const beforeMtimes = new Map<string, number>();
		for (const f of safeListCachegrindFiles(outputDir)) {
			beforeMtimes.set(f, fs.statSync(path.join(outputDir, f)).mtimeMs);
		}

		let child;
		try {
			child = spawn(executablePath, args, { cwd });
		} catch (err) {
			void vscode.window.showErrorMessage(`PHP Toolkit: falha ao executar PHP: ${(err as Error).message}`);
			resolve();
			return;
		}

		let stderr = '';
		child.stderr?.on('data', (d) => (stderr += d.toString()));
		child.on('error', (err) => {
			void vscode.window.showErrorMessage(`PHP Toolkit: falha ao executar PHP: ${err.message}`);
			resolve();
		});
		child.on('close', () => {
			const after = safeListCachegrindFiles(outputDir);
			const newest = after
				.map((f) => ({ f, mtime: fs.statSync(path.join(outputDir, f)).mtimeMs }))
				.filter(({ f, mtime }) => !beforeMtimes.has(f) || mtime > (beforeMtimes.get(f) ?? 0))
				.sort((a, b) => b.mtime - a.mtime)[0];

			if (!newest) {
				void vscode.window.showErrorMessage(
					`PHP Toolkit: nenhum arquivo cachegrind.out.* gerado em ${outputDir}. Verifique se a extensão Xdebug está instalada e habilitada (rode "php -v" no terminal).${
						stderr ? `\n${stderr}` : ''
					}`
				);
				resolve();
				return;
			}
			void openAndShow(vscode.Uri.file(path.join(outputDir, newest.f))).then(resolve);
		});
	});
}
