import * as vscode from 'vscode';
import { DurableServerManager, DurableServerRecord } from './DurableServerManager';
import { listServerKernelSpecs, JupyterKernelSpecInfo } from './durableServerApi';
import { throwIfCancelled, withDurableKernelProgress } from './durableProgress';
import { DURABLE_COLLECTION_ID } from './jupyterServerCollection';
import {
	durableControllerIds,
	JUPYTER_EXTENSION_ID,
} from './jupyterKernelIds';
import { getNotebookKernel } from './kernelExec';
import { selectDurableKernelThroughJupyter } from './jupyterRemoteKernelSelect';
import { log } from '../util/logging';

const SELECT_RETRY_MS = 1500;
const SELECT_RETRY_INTERVAL_MS = 300;
const SELECT_PROGRESS_TITLE = 'Selecting durable kernel…';

export async function selectDurableNotebookKernel(
	editor: vscode.NotebookEditor,
	manager: DurableServerManager
): Promise<void> {
	const record = manager.managedServer ?? manager.getServers()[0];
	if (!record) {
		await openStockKernelPicker(editor);
		return;
	}

	let specs: JupyterKernelSpecInfo[] = [];
	try {
		specs = await withDurableKernelProgress(
			SELECT_PROGRESS_TITLE,
			async (progress, token) => {
				progress.report({ message: 'Reading kernels on the durable server…' });
				throwIfCancelled(token);
				return listServerKernelSpecs(record);
			}
		);
	} catch (err) {
		if (err instanceof vscode.CancellationError) {
			throw err;
		}
		log(`[DurableJupyter] Could not list durable kernelspecs: ${err}`);
		await openStockKernelPicker(editor);
		return;
	}

	if (specs.length === 0) {
		await openStockKernelPicker(editor);
		return;
	}

	const chosen = await pickKernelSpec(specs);
	if (!chosen) {
		return;
	}

	const selected = await withDurableKernelProgress(
		SELECT_PROGRESS_TITLE,
		async (progress, token) => {
			progress.report({ message: `Attaching ${chosen.displayName}…` });
			if (await selectRemoteKernel(editor, record, chosen, token)) {
				return true;
			}
			progress.report({ message: `Registering ${chosen.displayName} with Jupyter…` });
			if (await selectDurableKernelThroughJupyter(editor, record, chosen, token)) {
				return true;
			}
			return selectRemoteKernel(editor, record, chosen, token);
		}
	);
	if (selected) {
		return;
	}

	throw new Error(
		`Could not attach durable kernel ${chosen.displayName}. The durable server is running, but Jupyter did not register that kernelspec.`
	);
}

async function pickKernelSpec(
	specs: JupyterKernelSpecInfo[]
): Promise<JupyterKernelSpecInfo | undefined> {
	if (specs.length === 0) {
		return undefined;
	}
	const python = specs.filter((spec) => spec.language === 'python');
	const choices = python.length > 0 ? python : specs;
	if (choices.length === 1) {
		return choices[0];
	}
	const pick = await vscode.window.showQuickPick(
		choices.map((spec) => ({
			label: spec.displayName,
			description: spec.name,
			spec,
		})),
		{
			title: 'Select Durable Kernel',
			placeHolder: 'Kernel on the durable Jupyter server',
		}
	);
	return pick?.spec;
}

async function selectRemoteKernel(
	editor: vscode.NotebookEditor,
	record: DurableServerRecord,
	spec: JupyterKernelSpecInfo,
	token?: vscode.CancellationToken
): Promise<boolean> {
	const ids = durableControllerIds(DURABLE_COLLECTION_ID, record.id, spec);
	const hadKernel = !!(await getNotebookKernel(editor.notebook.uri));
	const deadline = Date.now() + SELECT_RETRY_MS;
	while (Date.now() < deadline) {
		throwIfCancelled(token);
		for (const id of ids) {
			throwIfCancelled(token);
			try {
				const ok = await vscode.commands.executeCommand<boolean>('notebook.selectKernel', {
					notebookEditor: editor,
					id,
					extension: JUPYTER_EXTENSION_ID,
				});
				if (ok === true) {
					return true;
				}
				if (ok !== false && !hadKernel && (await getNotebookKernel(editor.notebook.uri))) {
					return true;
				}
			} catch (err) {
				if (err instanceof vscode.CancellationError) {
					throw err;
				}
				log(`[DurableJupyter] notebook.selectKernel ${id} failed: ${err}`);
			}
		}
		await delay(SELECT_RETRY_INTERVAL_MS);
	}
	return false;
}

async function openStockKernelPicker(editor: vscode.NotebookEditor): Promise<void> {
	await vscode.commands.executeCommand('notebook.selectKernel', {
		notebookEditor: editor,
	});
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
