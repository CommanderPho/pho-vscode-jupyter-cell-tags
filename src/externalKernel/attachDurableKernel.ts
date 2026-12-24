import * as vscode from 'vscode';
import { DurableServerManager, DurableServerRecord } from './DurableServerManager';
import {
	createServerSession,
	JupyterKernelSpecInfo,
	listServerKernelSpecs,
	listServerSessions,
} from './durableServerApi';
import { notebookHasDurableServerSession, notebookServerRelativePath } from './durableSessionMatch';
import {
	DisplayedNotebookKernel,
	matchDisplayedKernelToDurableSpec,
} from './matchDurableSpec';
import { notebookHasBeenRun } from './notebookRunState';
import { selectDurableKernelThroughJupyter } from './jupyterRemoteKernelSelect';
import { durableControllerIds, JUPYTER_EXTENSION_ID } from './jupyterKernelIds';
import { DURABLE_COLLECTION_ID } from './jupyterServerCollection';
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
		  }
		| undefined;
	return {
		name: metadata?.kernelspec?.name,
		displayName: metadata?.kernelspec?.display_name,
		language: metadata?.kernelspec?.language || metadata?.language_info?.name || 'python',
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

async function selectController(
	editor: vscode.NotebookEditor,
	id: string,
	sink: vscode.OutputChannel
): Promise<void> {
	const ok = await vscode.commands.executeCommand('notebook.selectKernel', {
		notebookEditor: editor,
		id,
		extension: JUPYTER_EXTENSION_ID,
	});
	robustLog(sink, `notebook.selectKernel ${id} -> ${String(ok)}`);
}

export async function attachDisplayedKernelToDurableServer(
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

	for (const id of durableControllerIds(DURABLE_COLLECTION_ID, record.id, chosen)) {
		throwIfCancelled(options?.token);
		try {
			await selectController(editor, id, sink);
			if (await waitForDurableSession(editor.notebook, record, options?.token)) {
				robustLog(sink, `Durable session attached with controller ${id}`);
				return chosen;
			}
		} catch (err) {
			if (err instanceof vscode.CancellationError) {
				throw err;
			}
			robustLogError(sink, `Direct attach ${id} failed`, err);
		}
	}

	robustLog(sink, `Registering ${chosen.displayName} with Jupyter`);
	await selectDurableKernelThroughJupyter(editor, record, chosen, options?.token, sink);
	if (await waitForDurableSession(editor.notebook, record, options?.token)) {
		robustLog(sink, `Durable session attached through Jupyter collection`);
		return chosen;
	}

	const relativePath = notebookServerRelativePath(editor.notebook.uri.fsPath, serverRoots());
	robustLog(sink, `Creating durable session ${relativePath} with kernel ${chosen.name}`);
	try {
		await createServerSession(record, relativePath, chosen.name);
	} catch (err) {
		robustLogError(sink, 'Could not create durable session', err);
	}
	await selectDurableKernelThroughJupyter(editor, record, chosen, options?.token, sink);
	if (await waitForDurableSession(editor.notebook, record, options?.token)) {
		robustLog(sink, `Durable session attached after creating the server session`);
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
