import * as vscode from 'vscode';
import { log } from '../util/logging';
import {
	didExecutionFinish,
	didExecutionStart,
	isExecutionInFlight,
	isFailedSummary,
	type ExecutionSummaryLike,
} from './executionSummary';
import {
	FOLLOW_SEQUENTIAL_GAP_MS,
	createFollowSessionState,
	endIdleSession,
	markExplicitMultiCellRun,
	onCellFinished,
	onCellStarted,
	resetFollowSession,
	type FollowSessionState,
} from './followSession';

export const FOLLOW_EXECUTION_CONTEXT_KEY = 'jupyter-cell-tags.followExecution.enabled';
export const FOLLOW_EXECUTION_ENABLE_COMMAND = 'jupyter-cell-tags.followExecution.enable';
export const FOLLOW_EXECUTION_DISABLE_COMMAND = 'jupyter-cell-tags.followExecution.disable';

const ERROR_OUTPUT_MIME = vscode.NotebookCellOutputItem.error(new Error('')).mime;
const ERROR_OUTPUT_WAIT_MS = 1500;

interface NotebookFollowState {
	enabled: boolean;
	session: FollowSessionState;
	summaries: Map<string, ExecutionSummaryLike>;
	idleTimer: ReturnType<typeof setTimeout> | undefined;
	pendingErrorReveal: Map<string, ReturnType<typeof setTimeout>>;
}

const notebooks = new Map<string, NotebookFollowState>();

function notebookKey(uri: vscode.Uri): string {
	return uri.toString();
}

function getState(uri: vscode.Uri): NotebookFollowState {
	const key = notebookKey(uri);
	let state = notebooks.get(key);
	if (!state) {
		state = {
			enabled: false,
			session: createFollowSessionState(),
			summaries: new Map(),
			idleTimer: undefined,
			pendingErrorReveal: new Map(),
		};
		notebooks.set(key, state);
	}
	return state;
}

function snapshotSummary(cell: vscode.NotebookCell): ExecutionSummaryLike | undefined {
	const summary = cell.executionSummary;
	if (!summary) {
		return undefined;
	}
	return {
		executionOrder: summary.executionOrder,
		success: summary.success,
		timing: summary.timing
			? { startTime: summary.timing.startTime, endTime: summary.timing.endTime }
			: undefined,
	};
}

function seedNotebookSummaries(notebook: vscode.NotebookDocument): void {
	const state = getState(notebook.uri);
	for (const cell of notebook.getCells()) {
		const id = cell.document.uri.toString();
		if (!state.summaries.has(id)) {
			const summary = snapshotSummary(cell);
			if (summary) {
				state.summaries.set(id, summary);
			}
		}
	}
}

function cellHasErrorOutput(cell: vscode.NotebookCell): boolean {
	for (const output of cell.outputs) {
		for (const item of output.items) {
			if (item.mime === ERROR_OUTPUT_MIME) {
				return true;
			}
		}
	}
	return false;
}

function findNotebookEditor(uri: vscode.Uri): vscode.NotebookEditor | undefined {
	const key = notebookKey(uri);
	return (
		vscode.window.visibleNotebookEditors.find((editor) => notebookKey(editor.notebook.uri) === key) ??
		(vscode.window.activeNotebookEditor &&
		notebookKey(vscode.window.activeNotebookEditor.notebook.uri) === key
			? vscode.window.activeNotebookEditor
			: undefined)
	);
}

function revealCell(
	cell: vscode.NotebookCell,
	revealType: vscode.NotebookEditorRevealType
): void {
	const editor = findNotebookEditor(cell.notebook.uri);
	if (!editor || cell.index < 0) {
		return;
	}
	const range = new vscode.NotebookRange(cell.index, cell.index + 1);
	editor.revealRange(range, revealType);
}

function clearIdleTimer(state: NotebookFollowState): void {
	if (state.idleTimer) {
		clearTimeout(state.idleTimer);
		state.idleTimer = undefined;
	}
}

function scheduleIdleEnd(uri: vscode.Uri, state: NotebookFollowState): void {
	clearIdleTimer(state);
	state.idleTimer = setTimeout(() => {
		state.idleTimer = undefined;
		endIdleSession(state.session, Date.now());
	}, FOLLOW_SEQUENTIAL_GAP_MS);
}

function clearPendingErrorReveals(state: NotebookFollowState): void {
	for (const timer of state.pendingErrorReveal.values()) {
		clearTimeout(timer);
	}
	state.pendingErrorReveal.clear();
}

function revealFailedCell(cell: vscode.NotebookCell): void {
	revealCell(cell, vscode.NotebookEditorRevealType.InCenter);
}

function scheduleFailedCellReveal(cell: vscode.NotebookCell, state: NotebookFollowState): void {
	const cellId = cell.document.uri.toString();
	const existing = state.pendingErrorReveal.get(cellId);
	if (existing) {
		clearTimeout(existing);
	}

	if (cellHasErrorOutput(cell)) {
		state.pendingErrorReveal.delete(cellId);
		revealFailedCell(cell);
		return;
	}

	const timer = setTimeout(() => {
		state.pendingErrorReveal.delete(cellId);
		if (!state.enabled) {
			return;
		}
		revealFailedCell(cell);
	}, ERROR_OUTPUT_WAIT_MS);
	state.pendingErrorReveal.set(cellId, timer);
}

function resolveNotebookUri(args: unknown): vscode.Uri | undefined {
	if (args && typeof args === 'object') {
		const value = args as {
			notebookEditor?: vscode.NotebookEditor;
			document?: vscode.Uri | vscode.NotebookDocument;
			uri?: vscode.Uri;
		};
		if (value.notebookEditor?.notebook?.uri) {
			return value.notebookEditor.notebook.uri;
		}
		if (value.document instanceof vscode.Uri) {
			return value.document;
		}
		if (value.document && typeof value.document === 'object' && 'uri' in value.document) {
			return (value.document as vscode.NotebookDocument).uri;
		}
		if (value.uri instanceof vscode.Uri) {
			return value.uri;
		}
	}
	return vscode.window.activeNotebookEditor?.notebook.uri;
}

export function isFollowExecutionEnabled(uri: vscode.Uri | undefined): boolean {
	if (!uri) {
		return false;
	}
	return notebooks.get(notebookKey(uri))?.enabled === true;
}

export function refreshFollowExecutionContext(): void {
	const enabled = isFollowExecutionEnabled(vscode.window.activeNotebookEditor?.notebook.uri);
	void vscode.commands.executeCommand('setContext', FOLLOW_EXECUTION_CONTEXT_KEY, enabled);
}

export function setFollowExecutionEnabled(uri: vscode.Uri, enabled: boolean): void {
	const state = getState(uri);
	state.enabled = enabled;
	if (!enabled) {
		clearIdleTimer(state);
		clearPendingErrorReveals(state);
		resetFollowSession(state.session);
	} else {
		const notebook = vscode.workspace.notebookDocuments.find(
			(doc) => notebookKey(doc.uri) === notebookKey(uri)
		);
		if (notebook) {
			seedNotebookSummaries(notebook);
			revealCurrentlyRunningCell(notebook, state);
		}
	}
	refreshFollowExecutionContext();
}

function revealCurrentlyRunningCell(
	notebook: vscode.NotebookDocument,
	state: NotebookFollowState
): void {
	if (!state.enabled) {
		return;
	}
	for (const cell of notebook.getCells()) {
		const summary = snapshotSummary(cell);
		if (!isExecutionInFlight(summary)) {
			continue;
		}
		const shouldFollow = onCellStarted(state.session, cell.document.uri.toString(), Date.now());
		if (shouldFollow) {
			revealCell(cell, vscode.NotebookEditorRevealType.InCenterIfOutsideViewport);
		}
		return;
	}
}

/**
 * Call before a known multi-cell command so the first cell of the batch is followed.
 * No-ops unless follow is already enabled for that notebook.
 */
export function beginFollowSession(notebookUri: vscode.Uri, cellCount: number): void {
	if (cellCount < 2 || !isFollowExecutionEnabled(notebookUri)) {
		return;
	}
	const state = getState(notebookUri);
	markExplicitMultiCellRun(state.session);
	log(`Follow execution: multi-cell session for ${notebookUri.toString()} (${cellCount} cells)`);
}

function handleCellChange(
	notebook: vscode.NotebookDocument,
	cell: vscode.NotebookCell,
	nextSummary: ExecutionSummaryLike | undefined,
	outputsChanged: boolean
): void {
	const state = getState(notebook.uri);
	const cellId = cell.document.uri.toString();
	const previous = state.summaries.get(cellId);
	const summary = nextSummary ?? snapshotSummary(cell);

	if (summary) {
		state.summaries.set(cellId, summary);
	}

	if (!state.enabled) {
		return;
	}

	const started = didExecutionStart(previous, summary);
	const finished = didExecutionFinish(previous, summary);

	if (started) {
		clearIdleTimer(state);
		const shouldFollow = onCellStarted(state.session, cellId, Date.now());
		if (shouldFollow) {
			revealCell(cell, vscode.NotebookEditorRevealType.InCenterIfOutsideViewport);
		}
	}

	if (finished) {
		onCellFinished(state.session, cellId, Date.now());
		scheduleIdleEnd(notebook.uri, state);
		if (state.session.sessionActive && isFailedSummary(summary)) {
			scheduleFailedCellReveal(cell, state);
		}
	}

	if (outputsChanged && state.pendingErrorReveal.has(cellId) && cellHasErrorOutput(cell)) {
		const timer = state.pendingErrorReveal.get(cellId);
		if (timer) {
			clearTimeout(timer);
		}
		state.pendingErrorReveal.delete(cellId);
		if (state.enabled) {
			revealFailedCell(cell);
		}
	}
}

export function activateFollowExecution(context: vscode.ExtensionContext): void {
	for (const notebook of vscode.workspace.notebookDocuments) {
		seedNotebookSummaries(notebook);
	}

	context.subscriptions.push(
		vscode.commands.registerCommand(FOLLOW_EXECUTION_ENABLE_COMMAND, (args?: unknown) => {
			const uri = resolveNotebookUri(args);
			if (!uri) {
				return;
			}
			setFollowExecutionEnabled(uri, true);
		}),
		vscode.commands.registerCommand(FOLLOW_EXECUTION_DISABLE_COMMAND, (args?: unknown) => {
			const uri = resolveNotebookUri(args);
			if (!uri) {
				return;
			}
			setFollowExecutionEnabled(uri, false);
		}),
		vscode.workspace.onDidOpenNotebookDocument((notebook) => {
			seedNotebookSummaries(notebook);
		}),
		vscode.workspace.onDidCloseNotebookDocument((notebook) => {
			const key = notebookKey(notebook.uri);
			const state = notebooks.get(key);
			if (state) {
				clearIdleTimer(state);
				clearPendingErrorReveals(state);
				notebooks.delete(key);
			}
			refreshFollowExecutionContext();
		}),
		vscode.workspace.onDidChangeNotebookDocument((event) => {
			const state = getState(event.notebook.uri);
			for (const change of event.cellChanges) {
				const cellId = change.cell.document.uri.toString();
				if (change.executionSummary === undefined && !state.summaries.has(cellId)) {
					const summary = snapshotSummary(change.cell);
					if (summary) {
						state.summaries.set(cellId, summary);
					}
				}
				handleCellChange(
					event.notebook,
					change.cell,
					change.executionSummary,
					change.outputs !== undefined
				);
			}
		}),
		vscode.window.onDidChangeActiveNotebookEditor(() => {
			refreshFollowExecutionContext();
		}),
		{
			dispose: () => {
				for (const state of notebooks.values()) {
					clearIdleTimer(state);
					clearPendingErrorReveals(state);
				}
				notebooks.clear();
			},
		}
	);

	refreshFollowExecutionContext();
}

/** Test helper: drop session maps between host tests. */
export function resetFollowExecutionForTests(): void {
	for (const state of notebooks.values()) {
		clearIdleTimer(state);
		clearPendingErrorReveals(state);
	}
	notebooks.clear();
	refreshFollowExecutionContext();
}
