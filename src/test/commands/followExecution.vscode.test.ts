import * as assert from 'assert';
import * as vscode from 'vscode';
import {
	EXISTING_TAG,
	Fixture,
	activateExtension,
	closeEditors,
	openFixtureNotebook,
} from '../helpers/notebook';
import { kernelTestsEnabled } from '../helpers/kernel';
import { waitFor } from '../helpers/waitFor';
import {
	FOLLOW_EXECUTION_DISABLE_COMMAND,
	FOLLOW_EXECUTION_ENABLE_COMMAND,
	isFollowExecutionEnabled,
	resetFollowExecutionForTests,
} from '../../followExecution/followExecution';

suite('Follow executing cells', () => {
	let editor: vscode.NotebookEditor;

	suiteSetup(async () => {
		await activateExtension();
	});

	setup(async () => {
		resetFollowExecutionForTests();
		editor = await openFixtureNotebook();
	});

	teardown(async () => {
		resetFollowExecutionForTests();
		await closeEditors();
	});

	test('enable and disable commands are registered', async () => {
		const registered = await vscode.commands.getCommands(true);
		assert.ok(registered.includes(FOLLOW_EXECUTION_ENABLE_COMMAND));
		assert.ok(registered.includes(FOLLOW_EXECUTION_DISABLE_COMMAND));
	});

	test('enable turns follow on for the active notebook and disable turns it off', async () => {
		assert.strictEqual(isFollowExecutionEnabled(editor.notebook.uri), false);

		await vscode.commands.executeCommand(FOLLOW_EXECUTION_ENABLE_COMMAND);
		assert.strictEqual(isFollowExecutionEnabled(editor.notebook.uri), true);

		await vscode.commands.executeCommand(FOLLOW_EXECUTION_DISABLE_COMMAND);
		assert.strictEqual(isFollowExecutionEnabled(editor.notebook.uri), false);
	});

	test('disable is a no-op when follow is already off', async () => {
		assert.strictEqual(isFollowExecutionEnabled(editor.notebook.uri), false);
		await vscode.commands.executeCommand(FOLLOW_EXECUTION_DISABLE_COMMAND);
		assert.strictEqual(isFollowExecutionEnabled(editor.notebook.uri), false);
	});

	test('follow state is stored per notebook', async () => {
		const firstUri = editor.notebook.uri;
		await vscode.commands.executeCommand(FOLLOW_EXECUTION_ENABLE_COMMAND);
		assert.strictEqual(isFollowExecutionEnabled(firstUri), true);

		const second = await openFixtureNotebook();
		assert.strictEqual(isFollowExecutionEnabled(second.notebook.uri), false);
		assert.strictEqual(isFollowExecutionEnabled(firstUri), true);

		await vscode.commands.executeCommand(FOLLOW_EXECUTION_ENABLE_COMMAND);
		assert.strictEqual(isFollowExecutionEnabled(second.notebook.uri), true);

		await vscode.window.showNotebookDocument(editor.notebook);
		await vscode.commands.executeCommand(FOLLOW_EXECUTION_DISABLE_COMMAND);
		assert.strictEqual(isFollowExecutionEnabled(firstUri), false);
		assert.strictEqual(isFollowExecutionEnabled(second.notebook.uri), true);
	});
});

suite('Follow executing cells (kernel required)', () => {
	let editor: vscode.NotebookEditor;

	suiteSetup(async function () {
		if (!kernelTestsEnabled()) {
			this.skip();
		}
		await activateExtension();
	});

	setup(async () => {
		resetFollowExecutionForTests();
		editor = await openFixtureNotebook();
	});

	teardown(async () => {
		resetFollowExecutionForTests();
		await closeEditors();
	});

	test('Run Tag follows the later tagged cell while enabled', async () => {
		await vscode.commands.executeCommand(FOLLOW_EXECUTION_ENABLE_COMMAND);
		editor.revealRange(
			new vscode.NotebookRange(Fixture.heading, Fixture.heading + 1),
			vscode.NotebookEditorRevealType.AtTop
		);

		await vscode.commands.executeCommand('jupyter-cell-tags.runTag', EXISTING_TAG);

		await waitFor(() => {
			const later = editor.notebook.cellAt(Fixture.taggedB);
			return later.executionSummary?.success !== undefined;
		}, 20000);

		const visible = editor.visibleRanges.some(
			(range) => range.start <= Fixture.taggedB && Fixture.taggedB < range.end
		);
		assert.ok(visible, 'later tagged cell should be in the notebook viewport');
		assert.strictEqual(isFollowExecutionEnabled(editor.notebook.uri), true);
	});

	test('a failing cell in a multi-cell run is revealed while follow is enabled', async () => {
		await vscode.commands.executeCommand(FOLLOW_EXECUTION_ENABLE_COMMAND);
		editor.revealRange(
			new vscode.NotebookRange(Fixture.heading, Fixture.heading + 1),
			vscode.NotebookEditorRevealType.AtTop
		);

		await vscode.commands.executeCommand('notebook.cell.execute', {
			ranges: [
				{ start: Fixture.defineX, end: Fixture.defineX + 1 },
				{ start: Fixture.useX, end: Fixture.useX + 1 },
				{ start: Fixture.error, end: Fixture.error + 1 },
			],
			document: editor.notebook.uri,
		});

		await waitFor(() => editor.notebook.cellAt(Fixture.error).executionSummary?.success === false, 20000);
		await waitFor(() => {
			return editor.visibleRanges.some(
				(range) => range.start <= Fixture.error && Fixture.error < range.end
			);
		});
	});
});
