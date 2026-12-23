import * as assert from 'assert';
import * as vscode from 'vscode';
import {
	GO_TO_FAILED_CELL_ACTION,
	notifyFailedCellExecution,
	resolveFailedCell,
	revealFailedNotebookCell,
	snapshotFailedCell
} from '../../jupyterEnhancements/failedCellNotification';
import {
	Fixture,
	activateExtension,
	closeEditors,
	openFixtureNotebook,
	selectCells,
	selectedStarts
} from '../helpers/notebook';

suite('Failed cell execution notification', () => {
	let editor: vscode.NotebookEditor;
	let originalError: typeof vscode.window.showErrorMessage;

	suiteSetup(async () => {
		await activateExtension();
	});

	setup(async () => {
		originalError = vscode.window.showErrorMessage;
		editor = await openFixtureNotebook();
	});

	teardown(async () => {
		vscode.window.showErrorMessage = originalError;
		await closeEditors();
	});

	test('Go to Cell on the failure toast selects the failed cell', async () => {
		vscode.window.showErrorMessage = (async (_message: string, ...items: unknown[]) => {
			const actions = items.filter((item): item is string => typeof item === 'string');
			assert.ok(actions.includes(GO_TO_FAILED_CELL_ACTION));
			return GO_TO_FAILED_CELL_ACTION;
		}) as typeof vscode.window.showErrorMessage;

		selectCells(editor, Fixture.heading);
		const failed = editor.notebook.cellAt(Fixture.error);
		await notifyFailedCellExecution(
			failed,
			`Failed to execute cell ${failed.index}. Execution stopped.`
		);

		assert.ok(selectedStarts(editor).includes(Fixture.error));
	});

	test('dismissing the failure toast leaves the notebook selection unchanged', async () => {
		vscode.window.showErrorMessage = (async () => undefined) as typeof vscode.window.showErrorMessage;

		selectCells(editor, Fixture.heading);
		const failed = editor.notebook.cellAt(Fixture.error);
		await notifyFailedCellExecution(
			failed,
			`Failed to execute cell ${failed.index}. Execution stopped.`
		);

		assert.deepStrictEqual(selectedStarts(editor), [Fixture.heading]);
	});

	test('revealFailedNotebookCell jumps by captured cell URI after the index moves', async () => {
		const failed = editor.notebook.cellAt(Fixture.useX);
		const target = snapshotFailedCell(failed);

		const insert = new vscode.WorkspaceEdit();
		insert.set(editor.notebook.uri, [
			vscode.NotebookEdit.insertCells(0, [
				new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'inserted = True', 'python')
			])
		]);
		assert.ok(await vscode.workspace.applyEdit(insert));

		const moved = resolveFailedCell(editor.notebook, target);
		assert.ok(moved);
		assert.strictEqual(moved.document.uri.toString(), target.cellUri);
		assert.notStrictEqual(moved.index, target.cellIndex);

		selectCells(editor, Fixture.heading);
		assert.ok(await revealFailedNotebookCell(target));
		assert.ok(selectedStarts(editor).includes(moved.index));
	});
});
