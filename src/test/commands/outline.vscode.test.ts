import * as assert from 'assert';
import * as vscode from 'vscode';
import {
	OutlineSelectionSync,
	notebookRangesFromOutlineSelection
} from '../../customOutline/OutlineSelectionSync';
import { OutlineItem, ExecutedCellLineItem, OutlineSettingsItem, NotebookTreeItem } from '../../customOutline/models';
import { OutlineDragAndDropController } from '../../customOutline/outlineDragDrop';
import { INotebookOutlineTreeDataProvider } from '../../customOutline/INotebookOutlineTreeDataProvider';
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
import { UiStubs } from '../helpers/uiStubs';

function headingItem(cellIndex: number, text: string, childEnd: number, level = 1): OutlineItem {
	return new OutlineItem(
		{ text, level, lineNumber: 0 },
		cellIndex,
		new vscode.NotebookRange(cellIndex, childEnd),
		vscode.TreeItemCollapsibleState.Collapsed
	);
}

function stubOutlineProvider(filter = ''): INotebookOutlineTreeDataProvider {
	return {
		getFilter: () => filter,
		countHeadingsInCell: () => 1,
		findDeepestHeadingForCell: () => undefined,
		refresh: () => undefined,
		getOutlineItems: () => [],
		getParent: () => undefined,
		getSelectedItems: () => [],
		selectItems: () => undefined,
		updateVisibleItems: () => undefined,
		setFilter: () => undefined,
		clearFilter: () => undefined,
		getTreeItem: (item: NotebookTreeItem) => item,
		getChildren: () => []
	} as unknown as INotebookOutlineTreeDataProvider;
}

suite('Custom outline commands', () => {
	let editor: vscode.NotebookEditor;
	let stubs: UiStubs;

	suiteSetup(async () => {
		await activateExtension();
	});

	setup(async () => {
		stubs = new UiStubs();
		editor = await openFixtureNotebook();
	});

	teardown(async () => {
		stubs.restore();
		await closeEditors();
	});

	test('showCustomNotebookOutline and clearFilter do not throw', async () => {
		await vscode.commands.executeCommand('jupyter-cell-tags.showCustomNotebookOutline');
		await vscode.commands.executeCommand('jupyter-cell-tags.customOutline.clearFilter');
	});

	test('customOutline.openSettings opens without throwing', async () => {
		await vscode.commands.executeCommand('jupyter-cell-tags.customOutline.openSettings');
		// Close any webview editors the command opened so teardown stays clean.
		await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
	});

	test('customOutline.filter accepts stubbed input', async () => {
		stubs.stubInputBox('Heading');
		await vscode.commands.executeCommand('jupyter-cell-tags.customOutline.filter');
	});

	test('customOutline.selectCell selects the heading cell', async () => {
		const item = headingItem(Fixture.heading, 'Heading', editor.notebook.cellCount);
		await vscode.commands.executeCommand('jupyter-cell-tags.customOutline.selectCell', item);
		assert.ok(selectedStarts(editor).includes(Fixture.heading));
	});

	test('customOutline.selectAllChildCells selects the child range', async () => {
		const item = headingItem(Fixture.heading, 'Heading', Fixture.taggedB + 1);
		await vscode.commands.executeCommand('jupyter-cell-tags.customOutline.selectAllChildCells', item);
		assert.ok(editor.selections.length >= 1);
	});

	test('customOutline.deleteCellsUnderHeading deletes children after confirm', async () => {
		const before = editor.notebook.cellCount;
		const item = headingItem(Fixture.childHeading, 'Child', Fixture.taggedA + 1);
		stubs.stubWarningConfirm('Delete');
		selectCells(editor, Fixture.childHeading);
		await vscode.commands.executeCommand('jupyter-cell-tags.customOutline.deleteCellsUnderHeading', item);
		assert.ok(editor.notebook.cellCount <= before);
	});

	test('outline tree items omit TreeItem.command so multi-select is not collapsed', () => {
		const heading = headingItem(Fixture.heading, 'Heading', editor.notebook.cellCount);
		const executed = new ExecutedCellLineItem(Fixture.taggedA, '#00ff00');
		assert.strictEqual(heading.command, undefined);
		assert.strictEqual(executed.command, undefined);
	});

	test('outline settings row keeps a command so it works without view/title icons', () => {
		const settings = new OutlineSettingsItem();
		assert.ok(settings.command);
		assert.strictEqual(settings.command?.command, 'jupyter-cell-tags.customOutline.openSettings');
	});

	test('notebookRangesFromOutlineSelection maps headings and executed cells, deduping', () => {
		const headingA = headingItem(Fixture.heading, 'Heading', editor.notebook.cellCount);
		const headingB = headingItem(Fixture.childHeading, 'Child', Fixture.taggedA + 1);
		const executed = new ExecutedCellLineItem(Fixture.taggedA, '#00ff00');
		const duplicateHeading = headingItem(Fixture.heading, 'Heading again', editor.notebook.cellCount);

		const ranges = notebookRangesFromOutlineSelection([headingA, headingB, executed, duplicateHeading]);
		assert.deepStrictEqual(
			ranges.map((r) => r.start),
			[Fixture.heading, Fixture.childHeading, Fixture.taggedA]
		);
		assert.ok(ranges.every((r) => r.end === r.start + 1));
	});

	test('syncOutlineToEditor selects multiple outline rows including executed children', async () => {
		const treeView = {
			reveal: async () => undefined
		} as unknown as vscode.TreeView<NotebookTreeItem>;
		const sync = new OutlineSelectionSync(treeView);

		const heading = headingItem(Fixture.heading, 'Heading', editor.notebook.cellCount);
		const executed = new ExecutedCellLineItem(Fixture.taggedB, '#00ff00');
		await sync.syncOutlineToEditor([heading, executed]);

		assert.deepStrictEqual(selectedStarts(editor), [Fixture.heading, Fixture.taggedB].sort((a, b) => a - b));
	});

	test('syncOutlineToEditor coalesces concurrent calls to the latest selection', async () => {
		const treeView = {
			reveal: async () => undefined
		} as unknown as vscode.TreeView<NotebookTreeItem>;
		const sync = new OutlineSelectionSync(treeView);

		const first = headingItem(Fixture.heading, 'Heading', editor.notebook.cellCount);
		const second = headingItem(Fixture.childHeading, 'Child', Fixture.taggedA + 1);
		const third = new ExecutedCellLineItem(Fixture.taggedB, '#00ff00');

		await Promise.all([
			sync.syncOutlineToEditor([first]),
			sync.syncOutlineToEditor([first, second]),
			sync.syncOutlineToEditor([third])
		]);

		assert.deepStrictEqual(selectedStarts(editor), [Fixture.taggedB]);
	});

	test('syncOutlineToEditor skips re-apply when selection ids are unchanged', async () => {
		const treeView = {
			reveal: async () => undefined
		} as unknown as vscode.TreeView<NotebookTreeItem>;
		const sync = new OutlineSelectionSync(treeView);

		const heading = headingItem(Fixture.heading, 'Heading', editor.notebook.cellCount);
		await sync.syncOutlineToEditor([heading]);
		assert.deepStrictEqual(selectedStarts(editor), [Fixture.heading]);

		selectCells(editor, Fixture.taggedA);
		assert.deepStrictEqual(selectedStarts(editor), [Fixture.taggedA]);

		await sync.syncOutlineToEditor([heading]);
		assert.deepStrictEqual(selectedStarts(editor), [Fixture.taggedA]);
	});

	test('outline drop moves a sibling heading with nested cells and preserves tags', async () => {
		const siblingHeading = new vscode.NotebookCellData(vscode.NotebookCellKind.Markup, '## Sibling', 'markdown');
		const siblingCode = new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'sibling_var = 42', 'python');
		siblingCode.metadata = { metadata: { tags: ['sibling-tag'] } };
		const insertAt = editor.notebook.cellCount;
		const edit = new vscode.WorkspaceEdit();
		edit.set(editor.notebook.uri, [vscode.NotebookEdit.insertCells(insertAt, [siblingHeading, siblingCode])]);
		await vscode.workspace.applyEdit(edit);

		const child = headingItem(Fixture.childHeading, 'Child', insertAt, 2);
		const sibling = headingItem(insertAt, 'Sibling', editor.notebook.cellCount, 2);
		const controller = new OutlineDragAndDropController(stubOutlineProvider());
		const transfer = new vscode.DataTransfer();
		const token = new vscode.CancellationTokenSource().token;

		controller.handleDrag([sibling], transfer, token);
		await controller.handleDrop(child, transfer, token);

		assert.match(cellAt(editor, Fixture.childHeading).document.getText(), /^##\s+Sibling/);
		assert.match(cellAt(editor, Fixture.childHeading + 1).document.getText(), /sibling_var/);
		assertCellTags(cellAt(editor, Fixture.childHeading + 1), ['sibling-tag']);
		assert.match(cellAt(editor, Fixture.childHeading + 2).document.getText(), /^##\s+Child/);
		assert.match(cellAt(editor, Fixture.childHeading + 3).document.getText(), /tagged-a/);
		assertCellTags(cellAt(editor, Fixture.childHeading + 3), [EXISTING_TAG]);
	});
});
