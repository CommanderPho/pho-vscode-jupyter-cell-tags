import * as vscode from 'vscode';

/** Action label on the failed-execution toast. Host tests click this. */
export const GO_TO_FAILED_CELL_ACTION = 'Go to Cell';

export interface FailedCellTarget {
	notebookUri: vscode.Uri;
	cellUri: string;
	cellIndex: number;
}

export function snapshotFailedCell(cell: vscode.NotebookCell): FailedCellTarget {
	return {
		notebookUri: cell.notebook.uri,
		cellUri: cell.document.uri.toString(),
		cellIndex: cell.index
	};
}

/**
 * Prefer the original cell document URI so a later insert/delete still lands
 * on the cell that failed. Fall back to the captured index if that URI is gone.
 */
export function resolveFailedCell(
	notebook: vscode.NotebookDocument,
	target: FailedCellTarget
): vscode.NotebookCell | undefined {
	for (let i = 0; i < notebook.cellCount; i++) {
		const cell = notebook.cellAt(i);
		if (cell.document.uri.toString() === target.cellUri) {
			return cell;
		}
	}
	if (target.cellIndex >= 0 && target.cellIndex < notebook.cellCount) {
		return notebook.cellAt(target.cellIndex);
	}
	return undefined;
}

export async function revealFailedNotebookCell(target: FailedCellTarget): Promise<boolean> {
	const notebook =
		vscode.workspace.notebookDocuments.find(
			(doc) => doc.uri.toString() === target.notebookUri.toString()
		) ?? (await vscode.workspace.openNotebookDocument(target.notebookUri));

	const cell = resolveFailedCell(notebook, target);
	if (!cell) {
		void vscode.window.showWarningMessage(
			`Could not find the failed cell (was cell ${target.cellIndex}).`
		);
		return false;
	}

	const editor = await vscode.window.showNotebookDocument(notebook);
	const range = new vscode.NotebookRange(cell.index, cell.index + 1);
	editor.selection = range;
	editor.selections = [range];
	await editor.revealRange(range, vscode.NotebookEditorRevealType.InCenter);
	return true;
}

/**
 * Show the execution-failure toast with a Go to Cell action.
 * Does not block the caller: the jump runs only if the user clicks the action.
 */
export function notifyFailedCellExecution(
	cell: vscode.NotebookCell,
	message: string
): Thenable<void> {
	const target = snapshotFailedCell(cell);
	return vscode.window.showErrorMessage(message, GO_TO_FAILED_CELL_ACTION).then(async (choice) => {
		if (choice === GO_TO_FAILED_CELL_ACTION) {
			await revealFailedNotebookCell(target);
		}
	});
}
