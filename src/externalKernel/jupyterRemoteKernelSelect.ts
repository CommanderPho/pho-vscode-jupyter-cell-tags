import * as vscode from 'vscode';
import { DurableServerRecord } from './DurableServerManager';
import { JupyterKernelSpecInfo } from './durableServerApi';
import { DURABLE_COLLECTION_ID } from './jupyterServerCollection';
import { JUPYTER_EXTENSION_ID, THIS_EXTENSION_ID } from './jupyterKernelIds';
import {
	formatHiddenQuickPickItems,
	HIDDEN_PICK_WAIT_MS,
	hiddenPickerTimedOut,
	pickHiddenJupyterQuickPickItem,
} from './jupyterRemoteKernelPick';
import { throwIfCancelled } from './durableProgress';
import { DurableLogSink, durableLog, durableLogError } from './durableLog';

const JUPYTER_SELECT_COLLECTION_KERNEL = 'jupyter.kernel.selectJupyterServerKernel';
const AUTO_PICK_POLL_MS = 50;
const COLLECTION_SELECT_TIMEOUT_MS = 12000;

/** Jupyter attributes collections to this id when it cannot read the caller from the stack. */
const UNKNOWN_CALLER_EXTENSION_ID = 'unknown';

type QuickPickLike = vscode.QuickPick<vscode.QuickPickItem>;

type HiddenPickerSession = {
	sink?: DurableLogSink;
	fail: (err: Error) => void;
};

/**
 * Ask Jupyter to register and select a kernelspec from our durable collection.
 * Jupyter only creates those remote controllers after the collection picker path
 * runs, so this drives that path while auto-answering the intermediate prompts.
 */
export async function selectDurableKernelThroughJupyter(
	editor: vscode.NotebookEditor,
	record: DurableServerRecord,
	spec: JupyterKernelSpecInfo,
	token?: vscode.CancellationToken,
	sink?: DurableLogSink
): Promise<boolean> {
	await vscode.window.showNotebookDocument(editor.notebook, {
		viewColumn: editor.viewColumn,
		preserveFocus: false,
	});

	for (const extensionId of collectionExtensionIds()) {
		throwIfCancelled(token);
		durableLog(
			sink,
			`Asking Jupyter to select ${spec.name} from collection ${extensionId}/${DURABLE_COLLECTION_ID}`
		);
		try {
			const controllerId = await withHiddenJupyterQuickPicks(spec, record.label, sink, token, () =>
				vscode.commands.executeCommand<string | undefined>(
					JUPYTER_SELECT_COLLECTION_KERNEL,
					extensionId,
					DURABLE_COLLECTION_ID
				)
			);
			durableLog(sink, `Jupyter collection select returned controller ${controllerId ?? '(none)'}`);
			if (!controllerId) {
				continue;
			}
			const ok = await vscode.commands.executeCommand<boolean>('notebook.selectKernel', {
				notebookEditor: editor,
				id: controllerId,
				extension: JUPYTER_EXTENSION_ID,
			});
			durableLog(sink, `notebook.selectKernel ${controllerId} -> ${String(ok)}`);
			if (ok) {
				durableLog(
					sink,
					`Jupyter selected ${spec.name} via collection ${extensionId}/${DURABLE_COLLECTION_ID}`
				);
				return true;
			}
			durableLog(sink, `notebook.selectKernel failed for controller ${controllerId}`);
		} catch (err) {
			if (err instanceof vscode.CancellationError) {
				throw err;
			}
			durableLogError(sink, `Jupyter collection select (${extensionId}) failed`, err);
		}
	}
	durableLog(sink, 'Jupyter collection select did not attach a controller');
	return false;
}

function collectionExtensionIds(): string[] {
	const ids = [
		vscode.extensions.getExtension(THIS_EXTENSION_ID)?.id,
		THIS_EXTENSION_ID,
		UNKNOWN_CALLER_EXTENSION_ID,
	].filter((id): id is string => !!id);
	return [...new Set(ids)];
}

async function withHiddenJupyterQuickPicks<T>(
	spec: JupyterKernelSpecInfo,
	serverLabel: string,
	sink: DurableLogSink | undefined,
	token: vscode.CancellationToken | undefined,
	fn: () => Thenable<T>
): Promise<T> {
	const originalCreate = vscode.window.createQuickPick;
	const originalShow = vscode.window.showQuickPick;
	let failHidden: ((err: Error) => void) | undefined;
	const failure = new Promise<never>((_, reject) => {
		failHidden = reject;
	});
	const session: HiddenPickerSession = {
		sink,
		fail: (err) => failHidden?.(err),
	};

	vscode.window.createQuickPick = <TItem extends vscode.QuickPickItem>() =>
		createAutoQuickPick<TItem>(spec, serverLabel, session);
	vscode.window.showQuickPick = (async (
		items: readonly vscode.QuickPickItem[] | Thenable<readonly vscode.QuickPickItem[]>
	) => {
		const resolved = await items;
		durableLog(sink, `hidden showQuickPick items: ${formatHiddenQuickPickItems(resolved)}`);
		const picked = pickHiddenJupyterQuickPickItem(resolved, spec, serverLabel);
		if (!picked) {
			const err = new Error('Hidden Jupyter picker found no matching row');
			durableLog(sink, err.message);
			throw err;
		}
		durableLog(sink, `hidden showQuickPick picked ${picked.label}`);
		return picked;
	}) as unknown as typeof vscode.window.showQuickPick;

	let timeout: ReturnType<typeof setTimeout> | undefined;
	const timedOut = new Promise<never>((_, reject) => {
		timeout = setTimeout(() => {
			reject(new Error(`Jupyter collection select timed out after ${COLLECTION_SELECT_TIMEOUT_MS}ms`));
		}, COLLECTION_SELECT_TIMEOUT_MS);
	});

	try {
		throwIfCancelled(token);
		return await Promise.race([Promise.resolve(fn()), failure, timedOut]);
	} finally {
		if (timeout) {
			clearTimeout(timeout);
		}
		vscode.window.createQuickPick = originalCreate;
		vscode.window.showQuickPick = originalShow;
	}
}

function createAutoQuickPick<T extends vscode.QuickPickItem>(
	spec: JupyterKernelSpecInfo,
	serverLabel: string,
	session: HiddenPickerSession
): vscode.QuickPick<T> {
	const accept = new vscode.EventEmitter<void>();
	const hide = new vscode.EventEmitter<void>();
	const changeValue = new vscode.EventEmitter<string>();
	const changeActive = new vscode.EventEmitter<readonly T[]>();
	const changeSelection = new vscode.EventEmitter<readonly T[]>();
	const triggerButton = new vscode.EventEmitter<vscode.QuickInputButton>();
	const triggerItemButton = new vscode.EventEmitter<vscode.QuickPickItemButtonEvent<T>>();

	let items: readonly T[] = [];
	let selectedItems: readonly T[] = [];
	let activeItems: readonly T[] = [];
	let busy = false;
	let shown = false;
	let disposed = false;
	let accepted = false;
	let waitTimer: ReturnType<typeof setTimeout> | undefined;
	let title: string | undefined;

	const fireSelection = (next: readonly T[]) => {
		selectedItems = next;
		activeItems = next;
		changeSelection.fire(selectedItems);
		changeActive.fire(activeItems);
	};

	const cancelUnmatched = (reason: string) => {
		if (disposed || accepted) {
			return;
		}
		durableLog(
			session.sink,
			`${reason}; title=${title ?? '(none)'} items=${formatHiddenQuickPickItems(items)}`
		);
		hide.fire();
		session.fail(new Error(reason));
	};

	const tryAutoPick = () => {
		if (disposed || accepted || !shown || busy) {
			return;
		}
		const match = pickHiddenJupyterQuickPickItem(items, spec, serverLabel) as T | undefined;
		if (!match) {
			return;
		}
		accepted = true;
		durableLog(session.sink, `hidden picker picked ${match.label}`);
		fireSelection([match]);
		accept.fire();
	};

	const scheduleAutoPick = () => {
		if (waitTimer) {
			clearTimeout(waitTimer);
		}
		const started = Date.now();
		const poll = () => {
			if (disposed || accepted) {
				return;
			}
			tryAutoPick();
			if (accepted) {
				return;
			}
			if (hiddenPickerTimedOut(started, Date.now(), HIDDEN_PICK_WAIT_MS)) {
				cancelUnmatched('Hidden Jupyter picker timed out with no matching row');
				return;
			}
			waitTimer = setTimeout(poll, AUTO_PICK_POLL_MS);
		};
		waitTimer = setTimeout(poll, AUTO_PICK_POLL_MS);
	};

	const pick: QuickPickLike = {
		value: '',
		placeholder: undefined,
		title: undefined,
		prompt: undefined,
		step: undefined,
		totalSteps: undefined,
		enabled: true,
		busy: false,
		ignoreFocusOut: true,
		matchOnDescription: false,
		matchOnDetail: false,
		keepScrollPosition: false,
		canSelectMany: false,
		buttons: [],
		get items() {
			return items as readonly vscode.QuickPickItem[];
		},
		set items(value: readonly vscode.QuickPickItem[]) {
			items = value as readonly T[];
			durableLog(
				session.sink,
				`hidden picker items title=${title ?? '(none)'}: ${formatHiddenQuickPickItems(items)}`
			);
			scheduleAutoPick();
		},
		get selectedItems() {
			return selectedItems as readonly vscode.QuickPickItem[];
		},
		set selectedItems(value: readonly vscode.QuickPickItem[]) {
			fireSelection(value as readonly T[]);
		},
		get activeItems() {
			return activeItems as readonly vscode.QuickPickItem[];
		},
		set activeItems(value: readonly vscode.QuickPickItem[]) {
			activeItems = value as readonly T[];
			changeActive.fire(activeItems);
		},
		onDidChangeValue: changeValue.event,
		onDidAccept: accept.event,
		onDidHide: hide.event,
		onDidChangeActive: changeActive.event,
		onDidChangeSelection: changeSelection.event,
		onDidTriggerButton: triggerButton.event,
		onDidTriggerItemButton: triggerItemButton.event,
		show: () => {
			shown = true;
			durableLog(session.sink, `hidden picker shown title=${title ?? '(none)'}`);
			scheduleAutoPick();
		},
		hide: () => {
			hide.fire();
		},
		dispose: () => {
			disposed = true;
			if (waitTimer) {
				clearTimeout(waitTimer);
			}
			accept.dispose();
			hide.dispose();
			changeValue.dispose();
			changeActive.dispose();
			changeSelection.dispose();
			triggerButton.dispose();
			triggerItemButton.dispose();
		},
	};

	Object.defineProperty(pick, 'title', {
		get: () => title,
		set: (value: string | undefined) => {
			title = value;
		},
		enumerable: true,
		configurable: true,
	});

	Object.defineProperty(pick, 'busy', {
		get: () => busy,
		set: (value: boolean) => {
			busy = value;
			if (!busy) {
				scheduleAutoPick();
			}
		},
		enumerable: true,
		configurable: true,
	});

	return pick as unknown as vscode.QuickPick<T>;
}
