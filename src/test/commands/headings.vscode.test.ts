import * as assert from 'assert';
import * as vscode from 'vscode';
import {
	applySectionMovePlan,
	notebookToSummaries
} from '../../cellHeadings/commands';
import { computeMoveSectionTo } from '../../cellHeadings/sectionUtils';
import {
	EXISTING_TAG,
	Fixture,
	activateExtension,
	assertCellTags,
	cellAt,
	closeEditors,
	openFixtureNotebook,
	selectCells,
	selectedStarts
} from '../helpers/notebook';

suite('Heading commands', () => {
	let editor: vscode.NotebookEditor;

	suiteSetup(async () => {
		await activateExtension();
	});

	setup(async () => {
		editor = await openFixtureNotebook();
	});

	teardown(async () => {
		await closeEditors();
	});

	test('selectCellsUnderHeading selects the heading and its children', async () => {
		selectCells(editor, Fixture.heading);
		await vscode.commands.executeCommand('jupyter-cell-tags.selectCellsUnderHeading');
		const starts = selectedStarts(editor);
		assert.ok(starts.includes(Fixture.heading) || editor.selection.start === Fixture.heading);
		assert.ok(editor.selection.end > Fixture.heading);
	});

	test('selectCellsUnderHeading works when invoked from a child cell inside a section', async () => {
		selectCells(editor, Fixture.taggedA);
		await vscode.commands.executeCommand('jupyter-cell-tags.selectCellsUnderHeading');
		assert.strictEqual(editor.selection.start, Fixture.childHeading);
		assert.strictEqual(editor.selection.end, editor.notebook.cellCount);
	});

	test('expandSelectionToSections expands partial selection to full section boundaries', async () => {
		selectCells(editor, Fixture.taggedB);
		await vscode.commands.executeCommand('jupyter-cell-tags.expandSelectionToSections');
		assert.strictEqual(editor.selection.start, Fixture.childHeading);
		assert.strictEqual(editor.selection.end, editor.notebook.cellCount);
	});

	test('duplicateSection clones the section right after it and selects the clone', async () => {
		const beforeCount = editor.notebook.cellCount;
		selectCells(editor, Fixture.childHeading);
		const sectionLen = beforeCount - Fixture.childHeading;
		await vscode.commands.executeCommand('jupyter-cell-tags.duplicateSection');
		assert.strictEqual(editor.notebook.cellCount, beforeCount + sectionLen);
		assert.strictEqual(editor.selection.start, beforeCount);
		assert.strictEqual(editor.selection.end, beforeCount + sectionLen);
	});

	test('moveSectionUp and moveSectionDown reorder sibling sections and preserve tags', async () => {
		// Append a sibling H2 section at the end so Child has a sibling to swap with
		const siblingHeading = new vscode.NotebookCellData(vscode.NotebookCellKind.Markup, '## Sibling', 'markdown');
		const siblingCode = new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'sibling_var = 42', 'python');
		const edit = new vscode.WorkspaceEdit();
		const insertAt = editor.notebook.cellCount;
		edit.set(editor.notebook.uri, [vscode.NotebookEdit.insertCells(insertAt, [siblingHeading, siblingCode])]);
		await vscode.workspace.applyEdit(edit);

		// Move Sibling up before Child
		selectCells(editor, insertAt);
		await vscode.commands.executeCommand('jupyter-cell-tags.moveSectionUp');
		assert.strictEqual(editor.selection.start, Fixture.childHeading);
		assert.strictEqual(editor.selection.end, Fixture.childHeading + 2);
		assert.match(cellAt(editor, Fixture.childHeading).document.getText(), /^##\s+Sibling/);

		// Move Sibling back down after Child
		await vscode.commands.executeCommand('jupyter-cell-tags.moveSectionDown');
		assert.strictEqual(editor.selection.start, insertAt);
		assert.strictEqual(editor.selection.end, insertAt + 2);
		assert.match(cellAt(editor, insertAt).document.getText(), /^##\s+Sibling/);
		assert.match(cellAt(editor, Fixture.childHeading).document.getText(), /^##\s+Child/);
	});

	test('applySectionMovePlan moves a heading with nested cells and preserves tags', async () => {
		const siblingHeading = new vscode.NotebookCellData(vscode.NotebookCellKind.Markup, '## Sibling', 'markdown');
		const siblingCode = new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'sibling_var = 42', 'python');
		siblingCode.metadata = { metadata: { tags: ['sibling-tag'] } };
		const insertAt = editor.notebook.cellCount;
		const edit = new vscode.WorkspaceEdit();
		edit.set(editor.notebook.uri, [vscode.NotebookEdit.insertCells(insertAt, [siblingHeading, siblingCode])]);
		await vscode.workspace.applyEdit(edit);

		const childSection = { start: Fixture.childHeading, end: insertAt };
		const plan = computeMoveSectionTo(
			notebookToSummaries(editor.notebook),
			childSection,
			editor.notebook.cellCount
		);
		assert.ok(!('reason' in plan));
		const applied = await applySectionMovePlan(editor, plan, { reveal: false, syncBuiltInOutline: false });
		assert.strictEqual(applied, true);

		assert.match(cellAt(editor, Fixture.childHeading).document.getText(), /^##\s+Sibling/);
		assert.match(cellAt(editor, Fixture.childHeading + 1).document.getText(), /sibling_var/);
		assertCellTags(cellAt(editor, Fixture.childHeading + 1), ['sibling-tag']);
		assert.match(cellAt(editor, Fixture.childHeading + 2).document.getText(), /^##\s+Child/);
		assert.match(cellAt(editor, Fixture.childHeading + 3).document.getText(), /tagged-a/);
		assertCellTags(cellAt(editor, Fixture.childHeading + 3), [EXISTING_TAG]);
		assert.strictEqual(editor.selection.start, Fixture.childHeading + 2);
		assert.strictEqual(editor.selection.end, editor.notebook.cellCount);
	});

	test('copySection selects the full section and does not throw', async () => {
		selectCells(editor, Fixture.taggedA);
		await vscode.commands.executeCommand('jupyter-cell-tags.copySection');
		assert.strictEqual(editor.selection.start, Fixture.childHeading);
		assert.strictEqual(editor.selection.end, editor.notebook.cellCount);
	});

	test('increaseSelectionHeadingDepth adds a hash to the heading', async () => {
		selectCells(editor, Fixture.heading);
		await vscode.commands.executeCommand('jupyter-cell-tags.increaseSelectionHeadingDepth');
		assert.match(cellAt(editor, Fixture.heading).document.getText(), /^##\s+Heading/);
	});

	test('decreaseSelectionHeadingDepth removes a hash from a nested heading', async () => {
		selectCells(editor, Fixture.childHeading);
		await vscode.commands.executeCommand('jupyter-cell-tags.decreaseSelectionHeadingDepth');
		assert.match(cellAt(editor, Fixture.childHeading).document.getText(), /^#\s+Child/);
	});

	test('deleteCellsUnderHeading does not throw (handler is currently a no-op)', async () => {
		selectCells(editor, Fixture.heading);
		await vscode.commands.executeCommand('jupyter-cell-tags.deleteCellsUnderHeading');
		assert.ok(editor.notebook.cellCount > 0);
	});
});
