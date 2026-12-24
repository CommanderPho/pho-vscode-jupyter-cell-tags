import * as vscode from 'vscode';
import { DurableServerManager } from './DurableServerManager';
import { JupyterKernelSpecInfo, listServerKernelSpecs } from './durableServerApi';
import {
	DisplayedNotebookKernel,
	matchDisplayedKernelToDurableSpec,
} from './matchDurableSpec';
import { notebookHasBeenRun } from './notebookRunState';
import { selectDurableKernelThroughJupyter } from './jupyterRemoteKernelSelect';
import { durableLog } from './durableLog';
import { DurableRuntime } from './durableRuntime';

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

const attachInFlight = new Map<string, Promise<JupyterKernelSpecInfo>>();

export async function attachDisplayedKernelToDurableServer(
	editor: vscode.NotebookEditor,
	manager: DurableServerManager,
	runtime: DurableRuntime,
	options?: {
		token?: vscode.CancellationToken;
		startIfNeeded?: boolean;
		allowReplaceLocal?: boolean;
	}
): Promise<JupyterKernelSpecInfo> {
	const key = editor.notebook.uri.toString();
	const existing = attachInFlight.get(key);
	if (existing) {
		durableLog(runtime.output, `Durable attach already in progress for ${key}`);
		return existing;
	}
	const pending = attachDisplayedKernelToDurableServerOnce(editor, manager, runtime, options).finally(
		() => {
			attachInFlight.delete(key);
			runtime.setAttaching(key, false);
		}
	);
	attachInFlight.set(key, pending);
	return pending;
}

async function attachDisplayedKernelToDurableServerOnce(
	editor: vscode.NotebookEditor,
	manager: DurableServerManager,
	runtime: DurableRuntime,
	options?: {
		token?: vscode.CancellationToken;
		startIfNeeded?: boolean;
		allowReplaceLocal?: boolean;
	}
): Promise<JupyterKernelSpecInfo> {
	const sink = runtime.output;
	const notebookKey = editor.notebook.uri.toString();
	runtime.setAttaching(notebookKey, true);
	durableLog(sink, `attach start ${notebookKey}`);

	if (options?.startIfNeeded !== false) {
		if (!manager.managedServer && manager.getServers().length === 0) {
			durableLog(sink, 'Starting durable Jupyter server for notebook attach');
			runtime.setStarting(true);
			try {
				await manager.startManaged(options?.token);
			} finally {
				runtime.setStarting(false);
			}
		} else if (manager.managedServer && manager.getHealth(manager.managedServer.id) !== 'up') {
			await manager.refreshHealth();
		}
	}

	const record = manager.managedServer ?? manager.getServers()[0];
	if (!record) {
		throw new Error('No durable Jupyter server is available.');
	}

	let snapshot = await runtime.refresh(editor.notebook);
	if (snapshot.durableReady) {
		const specs = await listServerKernelSpecs(record);
		const matched = matchDisplayedKernelToDurableSpec(
			specs,
			displayedKernelFromNotebook(editor.notebook)
		);
		durableLog(sink, 'Notebook already has a durable-ready kernel');
		return matched ?? specs[0];
	}

	if (snapshot.notebook.state === 'local-kernel' && options?.allowReplaceLocal === false) {
		durableLog(sink, 'Skipping automatic attach because the notebook already has a live local kernel');
		throw new Error('Notebook is running a local kernel. Use Make Kernel Robust to convert it.');
	}

	const specs = await listServerKernelSpecs(record);
	const displayed = displayedKernelFromNotebook(editor.notebook);
	const chosen = matchDisplayedKernelToDurableSpec(specs, displayed);
	if (!chosen) {
		throw new Error('The durable Jupyter server has no kernelspec to attach.');
	}
	durableLog(
		sink,
		`Attaching displayed kernel ${displayed.displayName || displayed.name || '(unknown)'} as durable ${chosen.displayName} (${chosen.name})`
	);

	await vscode.window.showNotebookDocument(editor.notebook, {
		viewColumn: editor.viewColumn,
		preserveFocus: false,
	});

	durableLog(sink, `Registering ${chosen.displayName} with Jupyter`);
	const selected = await selectDurableKernelThroughJupyter(
		editor,
		record,
		chosen,
		options?.token,
		sink
	);
	if (!selected) {
		snapshot = await runtime.refresh(editor.notebook);
		throw new Error(
			`Could not attach durable kernel ${chosen.displayName}. notebook.selectKernel did not succeed. ${snapshot.session.mismatchReason ?? snapshot.notebook.state}`
		);
	}

	durableLog(sink, 'Waiting until the notebook kernel is durable-ready');
	snapshot = await runtime.waitUntilDurableReady(editor.notebook, options?.token);
	if (!snapshot.durableReady) {
		throw new Error(
			`Could not attach durable kernel ${chosen.displayName}. Notebook kernel status=${snapshot.kernel.status ?? 'none'}. ${snapshot.session.mismatchReason ?? snapshot.notebook.state}`
		);
	}

	durableLog(sink, `Durable kernel attached through Jupyter collection`);
	return chosen;
}

export async function ensureDurableKernelForFirstRun(
	notebook: vscode.NotebookDocument,
	manager: DurableServerManager,
	runtime: DurableRuntime
): Promise<void> {
	if (notebook.notebookType !== 'jupyter-notebook') {
		return;
	}
	if (notebookHasBeenRun(notebookRunCells(notebook))) {
		durableLog(runtime.output, 'First-run attach skipped: notebook has already run');
		return;
	}
	const editor =
		vscode.window.visibleNotebookEditors.find(
			(item) => item.notebook.uri.toString() === notebook.uri.toString()
		) ?? vscode.window.activeNotebookEditor;
	if (!editor || editor.notebook.uri.toString() !== notebook.uri.toString()) {
		return;
	}
	const snapshot = await runtime.refresh(notebook);
	if (snapshot.durableReady) {
		durableLog(runtime.output, 'First-run attach skipped: notebook is already durable-ready');
		return;
	}
	await attachDisplayedKernelToDurableServer(editor, manager, runtime, {
		startIfNeeded: true,
		allowReplaceLocal: true,
	});
}
