import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { DurableServerManager } from './DurableServerManager';
import { DurableJupyterServerCollection } from './jupyterServerCollection';
import {
	dumpKernelNamespace,
	probeKernelNamespace,
	restoreKernelNamespace,
} from './checkpointNamespace';
import { formatRestoreSummary } from './restoreSummary';
import { listServerSessions } from './durableServerApi';
import { notebookServerRelativePath } from './durableSessionMatch';
import { getNotebookKernel } from './kernelExec';
import { selectDurableNotebookKernel } from './selectDurableKernel';
import { DurableRuntime } from './durableRuntime';
import {
	findRobustMapping,
	ROBUST_MAPPING_STATE_KEY,
	RobustKernelMapping,
	upsertRobustMapping,
} from './robustMapping';
import { isFeatureEnabled } from '../util/featureFlags';
import { robustLog, robustLogError, RobustLogSink } from './robustLog';

export async function notebookKernelCanBeMadeRobust(
	notebookUri: vscode.Uri,
	extensionPath: string
): Promise<boolean> {
	const kernel = await getNotebookKernel(notebookUri);
	if (!kernel) {
		return false;
	}
	if (kernel.language && kernel.language.toLowerCase() !== 'python') {
		return false;
	}
	// Do not execute kernel code just to build the Durable menu. Jupyter kernel
	// access is requested when Make Kernel Robust actually runs.
	void extensionPath;
	return true;
}

const BUSY_STATUSES = new Set(['busy', 'starting', 'restarting', 'autorestarting', 'terminating']);

export type MakeRobustDeps = {
	context: vscode.ExtensionContext;
	manager: DurableServerManager;
	collection: DurableJupyterServerCollection;
	runtime: DurableRuntime;
	ensureCollection: () => Promise<void>;
};

function notebookKey(uri: vscode.Uri): string {
	return uri.toString();
}

function dumpDir(context: vscode.ExtensionContext): string {
	return path.join(context.globalStorageUri.fsPath, 'robust-kernel');
}

function dumpPathFor(context: vscode.ExtensionContext, notebookUri: vscode.Uri): string {
	const hash = crypto.createHash('sha1').update(notebookKey(notebookUri)).digest('hex').slice(0, 16);
	return path.join(dumpDir(context), `${hash}-${Date.now()}.json`);
}

async function readMappings(context: vscode.ExtensionContext): Promise<RobustKernelMapping[]> {
	return context.globalState.get<RobustKernelMapping[]>(ROBUST_MAPPING_STATE_KEY) ?? [];
}

async function writeMappings(
	context: vscode.ExtensionContext,
	mappings: RobustKernelMapping[]
): Promise<void> {
	await context.globalState.update(ROBUST_MAPPING_STATE_KEY, mappings);
}

async function persistMapping(
	context: vscode.ExtensionContext,
	mapping: RobustKernelMapping
): Promise<void> {
	const next = upsertRobustMapping(await readMappings(context), mapping);
	await writeMappings(context, next);
}

function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function waitForKernelPidChange(
	notebookUri: vscode.Uri,
	previousPid: number,
	extensionPath: string,
	timeoutMs: number,
	sink?: RobustLogSink
): Promise<number> {
	const start = Date.now();
	let lastState = '';
	while (Date.now() - start < timeoutMs) {
		const kernel = await getNotebookKernel(notebookUri);
		if (!kernel) {
			if (lastState !== 'none') {
				robustLog(sink, 'Waiting for durable kernel: notebook has no kernel');
				lastState = 'none';
			}
		} else if (kernel.status === 'dead' || kernel.status === 'starting') {
			const state = `status:${kernel.status}`;
			if (lastState !== state) {
				robustLog(sink, `Waiting for durable kernel: status=${kernel.status}`);
				lastState = state;
			}
		} else {
			try {
				const probe = await probeKernelNamespace(kernel, extensionPath);
				if (probe.pid !== previousPid) {
					robustLog(sink, `Kernel pid changed ${previousPid} -> ${probe.pid}`);
					return probe.pid;
				}
				const state = `pid:${probe.pid}`;
				if (lastState !== state) {
					robustLog(sink, `Waiting for durable kernel: still pid ${probe.pid} status=${kernel.status}`);
					lastState = state;
				}
			} catch (err) {
				robustLogError(sink, 'Probe while waiting for durable kernel', err);
			}
		}
		await delay(400);
	}
	throw new Error('Timed out waiting for the notebook to switch to the durable kernel.');
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function selectDurableKernel(
	editor: vscode.NotebookEditor,
	manager: DurableServerManager,
	runtime: DurableRuntime
): Promise<void> {
	await selectDurableNotebookKernel(editor, manager, runtime);
}

export async function makeNotebookKernelRobust(deps: MakeRobustDeps): Promise<void> {
	const sink = deps.manager.outputChannel;
	robustLog(sink, 'Make Kernel Robust started');
	if (!isFeatureEnabled('durableKernel')) {
		robustLog(sink, 'Skipped: durableKernel feature is disabled');
		return;
	}
	if (!vscode.workspace.isTrusted) {
		robustLog(sink, 'Skipped: workspace is not trusted');
		vscode.window.showWarningMessage(
			'Trust this workspace before using Make Kernel Robust. Jupyter blocks kernel access in untrusted workspaces.'
		);
		return;
	}
	const editor = vscode.window.activeNotebookEditor;
	if (!editor || editor.notebook.notebookType !== 'jupyter-notebook') {
		robustLog(sink, 'Skipped: no active Jupyter notebook');
		vscode.window.showWarningMessage('Open a Jupyter notebook first, then use Make Kernel Robust.');
		return;
	}

	robustLog(sink, `Notebook ${editor.notebook.uri.toString()}`);
	const kernel = await getNotebookKernel(editor.notebook.uri);
	if (!kernel) {
		robustLog(sink, 'Skipped: notebook has no live kernel');
		vscode.window.showWarningMessage(
			'Run a cell first so the notebook has a kernel, then use Make Kernel Robust.'
		);
		return;
	}
	robustLog(sink, `Current kernel language=${kernel.language ?? '(unknown)'} status=${kernel.status}`);
	if (kernel.language && kernel.language.toLowerCase() !== 'python') {
		robustLog(sink, 'Skipped: kernel is not Python');
		vscode.window.showWarningMessage('Make Kernel Robust currently supports Python kernels only.');
		return;
	}
	if (BUSY_STATUSES.has(kernel.status)) {
		robustLog(sink, `Skipped: kernel is ${kernel.status}`);
		vscode.window.showWarningMessage(
			`The kernel is ${kernel.status}. Wait until it is idle, then use Make Kernel Robust.`
		);
		return;
	}

	const extensionPath = deps.context.extensionPath;
	const probe = await probeKernelNamespace(kernel, extensionPath, sink);
	if (probe.robust) {
		robustLog(sink, 'Notebook is already using a robust durable kernel');
		vscode.window.showInformationMessage('This notebook is already using a robust durable kernel.');
		return;
	}

	await deps.ensureCollection();
	robustLog(sink, 'Durable Jupyter collection is registered');

	// Same-process adoption cannot survive VS Code Jupyter dispose (taskkill /F).
	// Keep the probe so the dump/restore path can confirm the PID changed.
	robustLog(sink, `Local kernel pid ${probe.pid} connection ${probe.connectionFile ?? '(unknown)'}`);
	if (probe.connectionFile && fs.existsSync(probe.connectionFile)) {
		try {
			const copyDir = path.join(dumpDir(deps.context), 'connection-files');
			await fs.promises.mkdir(copyDir, { recursive: true });
			const copied = path.join(copyDir, path.basename(probe.connectionFile));
			await fs.promises.copyFile(probe.connectionFile, copied);
			robustLog(sink, `Copied connection file to ${copied}`);
		} catch (err) {
			robustLogError(sink, 'Could not copy connection file', err);
		}
	}

	const dumpPath = dumpPathFor(deps.context, editor.notebook.uri);
	await fs.promises.mkdir(path.dirname(dumpPath), { recursive: true });

	robustLog(sink, 'Saving notebook variables before switching to a durable kernel…');
	const dump = await vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: 'Saving notebook variables before switching to a durable kernel…',
			cancellable: false,
		},
		async () => dumpKernelNamespace(kernel, extensionPath, dumpPath, sink)
	);

	robustLog(sink, 'Starting durable Jupyter server…');
	const record = await vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: 'Starting durable Jupyter server…',
			cancellable: true,
		},
		async (_progress, token) => deps.manager.startManaged(token)
	);
	robustLog(sink, `Durable server ${record.baseUrl} id=${record.id}`);

	robustLog(sink, 'Attaching the notebook kernel already shown in the kernel dropdown');
	await selectDurableKernel(editor, deps.manager, deps.runtime);
	const sessions = await listServerSessions(record);
	const relative = notebookServerRelativePath(
		editor.notebook.uri.fsPath,
		(vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath)
	);
	const attached = sessions.find(
		(session) => (session.path || session.notebook?.path || '').replace(/\\/g, '/') === relative
	);
	const remoteKernel = {
		id: attached?.kernel?.id || 'durable-attached',
		name: attached?.kernel?.name || 'displayed',
	};
	robustLog(sink, `Durable server kernel ${remoteKernel.id} (${remoteKernel.name})`);

	const newPid = await waitForKernelPidChange(
		editor.notebook.uri,
		probe.pid,
		extensionPath,
		20_000,
		sink
	);
	if (processAlive(probe.pid) && newPid === probe.pid) {
		throw new Error('The notebook is still using the original local kernel.');
	}

	const durableKernel = await getNotebookKernel(editor.notebook.uri);
	if (!durableKernel) {
		throw new Error('Durable kernel is not attached after selection.');
	}

	robustLog(sink, 'Restoring notebook variables on the durable kernel…');
	const restore = await vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: 'Restoring notebook variables on the durable kernel…',
			cancellable: false,
		},
		async () => restoreKernelNamespace(durableKernel, extensionPath, dumpPath, sink)
	);

	await persistMapping(deps.context, {
		notebookUri: notebookKey(editor.notebook.uri),
		serverId: record.id,
		kernelId: remoteKernel.id,
		convertedAt: Date.now(),
		mode: 'checkpoint',
	});
	robustLog(sink, `Saved robust mapping for ${editor.notebook.uri.toString()}`);

	try {
		await fs.promises.unlink(dumpPath);
	} catch (err) {
		robustLogError(sink, `Could not delete dump ${dumpPath}`, err);
	}

	const summary = formatRestoreSummary(dump, restore);
	robustLog(sink, summary);
	vscode.window.showInformationMessage(summary);
}

export async function reconnectRobustNotebooks(deps: MakeRobustDeps): Promise<void> {
	if (!isFeatureEnabled('durableKernel')) {
		return;
	}
	const mappings = await readMappings(deps.context);
	if (mappings.length === 0) {
		return;
	}
	const servers = deps.manager.getServers();
	if (servers.length === 0) {
		return;
	}

	try {
		await deps.ensureCollection();
	} catch {
		return;
	}

	for (const editor of vscode.window.visibleNotebookEditors) {
		await reconnectNotebookIfMapped(deps, editor.notebook.uri, editor);
	}
}

async function reconnectNotebookIfMapped(
	deps: MakeRobustDeps,
	notebookUri: vscode.Uri,
	editor?: vscode.NotebookEditor
): Promise<void> {
	if (!isFeatureEnabled('durableKernel')) {
		return;
	}
	const mapping = findRobustMapping(await readMappings(deps.context), notebookKey(notebookUri));
	if (!mapping) {
		return;
	}
	const sink = deps.manager.outputChannel;
	const kernel = await getNotebookKernel(notebookUri);
	if (kernel && kernel.language?.toLowerCase() === 'python' && kernel.status === 'idle') {
		try {
			const probe = await probeKernelNamespace(kernel, deps.context.extensionPath);
			if (probe.robust) {
				return;
			}
		} catch (err) {
			robustLogError(sink, 'Reconnect probe failed', err);
		}
	}

	const targetEditor =
		editor ??
		vscode.window.visibleNotebookEditors.find(
			(item) => item.notebook.uri.toString() === notebookUri.toString()
		);
	if (!targetEditor) {
		return;
	}

	robustLog(sink, `Reconnecting ${notebookUri.toString()} to durable kernel`);

	// Jupyter often auto-reconnects remote kernels. Wait briefly before prompting.
	const autoStart = Date.now();
	while (Date.now() - autoStart < 8000) {
		const current = await getNotebookKernel(notebookUri);
		if (current && current.status === 'idle') {
			try {
				const probe = await probeKernelNamespace(current, deps.context.extensionPath);
				if (probe.robust) {
					robustLog(sink, 'Reconnect found a robust kernel');
					return;
				}
			} catch (err) {
				robustLogError(sink, 'Reconnect wait probe failed', err);
			}
		}
		await delay(500);
	}

	const choice = await vscode.window.showInformationMessage(
		'This notebook was made robust. Reconnect it to the durable kernel to keep its variables.',
		'Reconnect'
	);
	if (choice !== 'Reconnect') {
		return;
	}
	try {
		await selectDurableKernel(targetEditor, deps.manager, deps.runtime);
	} catch (err) {
		if (err instanceof vscode.CancellationError) {
			return;
		}
		robustLogError(deps.manager.outputChannel, 'Reconnect selectKernel failed', err);
	}
}

export function registerRobustKernelReconnect(deps: MakeRobustDeps): vscode.Disposable {
	const timers = new Map<string, ReturnType<typeof setTimeout>>();
	const schedule = (uri: vscode.Uri) => {
		const key = notebookKey(uri);
		const existing = timers.get(key);
		if (existing) {
			clearTimeout(existing);
		}
		timers.set(
			key,
			setTimeout(() => {
				timers.delete(key);
				void reconnectNotebookIfMapped(deps, uri);
			}, 1500)
		);
	};

	const openSub = vscode.workspace.onDidOpenNotebookDocument((doc) => {
		if (doc.notebookType === 'jupyter-notebook') {
			schedule(doc.uri);
		}
	});
	const editorSub = vscode.window.onDidChangeActiveNotebookEditor((editor) => {
		if (editor?.notebook.notebookType === 'jupyter-notebook') {
			schedule(editor.notebook.uri);
		}
	});

	void reconnectRobustNotebooks(deps);

	return new vscode.Disposable(() => {
		openSub.dispose();
		editorSub.dispose();
		for (const timer of timers.values()) {
			clearTimeout(timer);
		}
		timers.clear();
	});
}
