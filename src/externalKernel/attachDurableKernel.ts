import * as vscode from 'vscode';
import { DurableServerManager, DurableServerRecord } from './DurableServerManager';
import {
	JupyterKernelSpecInfo,
	listServerKernelSpecs,
	listServerSessions,
} from './durableServerApi';
import { notebookHasDurableServerSession } from './durableSessionMatch';
import {
	DisplayedNotebookKernel,
	matchDisplayedKernelToDurableSpec,
} from './matchDurableSpec';
import { notebookHasBeenRun } from './notebookRunState';
import { selectDurableKernelThroughJupyter } from './jupyterRemoteKernelSelect';
import { getNotebookKernel } from './kernelExec';
import { robustLog, robustLogError } from './robustLog';
import { throwIfCancelled } from './durableProgress';

const ATTACH_WAIT_MS = 8000;
const ATTACH_POLL_MS = 250;

export function notebookRunCells(notebook: vscode.NotebookDocument) {
	return notebook.getCells().map((cell) => ({
		executionOrder: cell.executionSummary?.executionOrder,
		outputCount: cell.outputs.length,
	}));
}

export function displayedKernelFromNotebook(notebook: vscode.NotebookDocument): DisplayedNotebookKernel {
	const metadata = notebook.metadata as
		| {
				kernelspec?: { name?: string; display_name?: string; language?: string };
				language_info?: { name?: string };
				custom?: {
					kernelspec?: { name?: string; display_name?: string; language?: string };
					metadata?: {
						kernelspec?: { name?: string; display_name?: string; language?: string };
						language_info?: { name?: string };
					};
				};
		  }
		| undefined;
	const kernelspec =
		metadata?.kernelspec ?? metadata?.custom?.metadata?.kernelspec ?? metadata?.custom?.kernelspec;
	const languageInfo = metadata?.language_info ?? metadata?.custom?.metadata?.language_info;
	return {
		name: kernelspec?.name,
		displayName: kernelspec?.display_name,
		language: kernelspec?.language || languageInfo?.name || 'python',
	};
}

function serverRoots(): string[] {
	return (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
}

export async function notebookIsOnDurableServer(
	notebook: vscode.NotebookDocument,
	record: DurableServerRecord
): Promise<boolean> {
	try {
		const sessions = await listServerSessions(record);
		return notebookHasDurableServerSession(notebook.uri.fsPath, sessions, serverRoots());
	} catch {
		return false;
	}
}

async function waitForDurableSession(
	notebook: vscode.NotebookDocument,
	record: DurableServerRecord,
	token?: vscode.CancellationToken
): Promise<boolean> {
	const deadline = Date.now() + ATTACH_WAIT_MS;
	while (Date.now() < deadline) {
		throwIfCancelled(token);
		if (await notebookIsOnDurableServer(notebook, record)) {
			return true;
		}
		await delay(ATTACH_POLL_MS);
	}
	return notebookIsOnDurableServer(notebook, record);
}

const attachInFlight = new Map<string, Promise<JupyterKernelSpecInfo>>();

export async function attachDisplayedKernelToDurableServer(
	editor: vscode.NotebookEditor,
	manager: DurableServerManager,
	options?: { token?: vscode.CancellationToken; startIfNeeded?: boolean }
): Promise<JupyterKernelSpecInfo> {
	const key = editor.notebook.uri.toString();
	const existing = attachInFlight.get(key);
	if (existing) {
		robustLog(manager.outputChannel, `Durable attach already in progress for ${key}`);
		return existing;
	}
	const pending = attachDisplayedKernelToDurableServerOnce(editor, manager, options).finally(() => {
		attachInFlight.delete(key);
	});
	attachInFlight.set(key, pending);
	return pending;
}

async function attachDisplayedKernelToDurableServerOnce(
	editor: vscode.NotebookEditor,
	manager: DurableServerManager,
	options?: { token?: vscode.CancellationToken; startIfNeeded?: boolean }
): Promise<JupyterKernelSpecInfo> {
	const sink = manager.outputChannel;
	if (options?.startIfNeeded !== false) {
		if (!manager.managedServer && manager.getServers().length === 0) {
			robustLog(sink, 'Starting durable Jupyter server for notebook attach');
			await manager.startManaged(options?.token);
		} else if (manager.managedServer && manager.getHealth(manager.managedServer.id) !== 'up') {
			await manager.refreshHealth();
		}
	}

	const record = manager.managedServer ?? manager.getServers()[0];
	if (!record) {
		throw new Error('No durable Jupyter server is available.');
	}

	if (await notebookIsOnDurableServer(editor.notebook, record)) {
		const specs = await listServerKernelSpecs(record);
		const matched = matchDisplayedKernelToDurableSpec(specs, displayedKernelFromNotebook(editor.notebook));
		robustLog(sink, `Notebook already has a durable server session`);
		return matched ?? specs[0];
	}

	const specs = await listServerKernelSpecs(record);
	const displayed = displayedKernelFromNotebook(editor.notebook);
	const chosen = matchDisplayedKernelToDurableSpec(specs, displayed);
	if (!chosen) {
		throw new Error('The durable Jupyter server has no kernelspec to attach.');
	}
	robustLog(
		sink,
		`Attaching displayed kernel ${displayed.displayName || displayed.name || '(unknown)'} as durable ${chosen.displayName} (${chosen.name})`
	);

	await vscode.window.showNotebookDocument(editor.notebook, {
		viewColumn: editor.viewColumn,
		preserveFocus: false,
	});

	// Guessed controller ids return false and open the Jupyter kernel picker.
	// Ask Jupyter for the registered controller, then select that exact id.
	robustLog(sink, `Registering ${chosen.displayName} with Jupyter`);
	if (await selectDurableKernelThroughJupyter(editor, record, chosen, options?.token, sink)) {
		robustLog(sink, `Durable kernel attached through Jupyter collection`);
		return chosen;
	}

	if (await waitForDurableSession(editor.notebook, record, options?.token)) {
		robustLog(sink, `Durable session appeared after attach retries`);
		return chosen;
	}

	const kernel = await getNotebookKernel(editor.notebook.uri);
	throw new Error(
		`Could not attach durable kernel ${chosen.displayName}. Notebook kernel status=${kernel?.status ?? 'none'}.`
	);
}

export async function ensureDurableKernelForFirstRun(
	notebook: vscode.NotebookDocument,
	manager: DurableServerManager
): Promise<void> {
	if (notebook.notebookType !== 'jupyter-notebook') {
		return;
	}
	if (notebookHasBeenRun(notebookRunCells(notebook))) {
		return;
	}
	const editor =
		vscode.window.visibleNotebookEditors.find(
			(item) => item.notebook.uri.toString() === notebook.uri.toString()
		) ?? vscode.window.activeNotebookEditor;
	if (!editor || editor.notebook.uri.toString() !== notebook.uri.toString()) {
		return;
	}
	await attachDisplayedKernelToDurableServer(editor, manager, { startIfNeeded: true });
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
