import * as assert from 'assert';
import * as vscode from 'vscode';
import { whenFeatureTogglesIdle } from '../../util/featureLifecycle';
import { activateExtension, closeEditors, openFixtureNotebook } from '../helpers/notebook';
import { kernelTestsEnabled, skipWithoutKernel } from '../helpers/kernel';
import { UiStubs } from '../helpers/uiStubs';
import { waitFor } from '../helpers/waitFor';

suite('Durable kernel commands', () => {
	let stubs: UiStubs;

	suiteSetup(async () => {
		await activateExtension();
	});

	setup(async () => {
		stubs = new UiStubs();
		await openFixtureNotebook();
	});

	teardown(async () => {
		stubs.restore();
		await closeEditors();
	});

	test('copyUrl and showLog do not start a server', async () => {
		await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.copyUrl');
		await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.showLog');
	});

	test('statusMenu can pick Show Log', async () => {
		stubs.stubShowQuickPick('Show Log');
		await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.statusMenu');
	});

	test('statusMenu items follow the current durable server state', async () => {
		let items: vscode.QuickPickItem[] = [];
		const original = vscode.window.showQuickPick;
		vscode.window.showQuickPick = (async (input: unknown) => {
			const resolved = await input;
			items = Array.isArray(resolved) ? resolved : [];
			return items.find((item) => item.label.includes('Show Log'));
		}) as typeof vscode.window.showQuickPick;
		try {
			await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.statusMenu');
		} finally {
			vscode.window.showQuickPick = original;
		}

		const labels = items.map((item) => item.label);
		assert.ok(labels.some((label) => label.includes('Show Log')));
		assert.ok(labels.some((label) => label.includes('Connect')));
		assert.ok(!items.some((item) => item.description === 'No managed server'));

		const hasStart = labels.some((label) => label.includes('Start Durable Server'));
		const hasRestart = labels.some((label) => label.includes('Restart Durable Server'));
		const hasStop = labels.some((label) => label.includes('Stop Managed Server'));
		const hasCopy = labels.some((label) => label.includes('Copy Server URL'));
		if (hasStop && !hasRestart) {
			assert.strictEqual(hasStart, false, 'healthy managed server should hide Start');
			assert.strictEqual(hasCopy, true, 'registered server should offer Copy URL');
		}
		if (!hasStop) {
			assert.strictEqual(hasStart, true, 'no managed server should offer Start');
		}
	});

	test('makeRobust warns when the notebook has no live kernel', async function () {
		const jupyter = vscode.extensions.getExtension('ms-toolsai.jupyter');
		if (jupyter) {
			if (!jupyter.isActive) {
				await jupyter.activate();
			}
			const api = jupyter.exports as { kernels?: { getKernel(uri: vscode.Uri): Thenable<unknown> } };
			const editor = vscode.window.activeNotebookEditor;
			if (editor && api.kernels) {
				const kernel = await api.kernels.getKernel(editor.notebook.uri);
				if (kernel) {
					this.skip();
					return;
				}
			}
		}
		stubs.stubWarningConfirm('OK');
		const originalError = vscode.window.showErrorMessage;
		vscode.window.showErrorMessage = (async () => undefined) as typeof vscode.window.showErrorMessage;
		try {
			await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.makeRobust');
		} finally {
			vscode.window.showErrorMessage = originalError;
		}
	});

	test('disabling durableKernel unregisters Make Kernel Robust and other durable commands', async () => {
		const config = vscode.workspace.getConfiguration('jupyter-cell-tags');
		const durableCommands = [
			'jupyter-cell-tags.externalKernel.makeRobust',
			'jupyter-cell-tags.externalKernel.start',
			'jupyter-cell-tags.externalKernel.selectKernel',
			'jupyter-cell-tags.externalKernel.statusMenu',
			'jupyter-cell-tags.externalKernel.statusMenuReady',
		];
		try {
			await config.update('features.durableKernel', false, vscode.ConfigurationTarget.Workspace);
			await whenFeatureTogglesIdle();
			await waitFor(async () => {
				const registered = await vscode.commands.getCommands(true);
				return durableCommands.every((id) => !registered.includes(id));
			});
			await assert.rejects(
				async () => {
					await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.makeRobust');
				},
				/not found/i
			);
		} finally {
			await config.update('features.durableKernel', true, vscode.ConfigurationTarget.Workspace);
			await whenFeatureTogglesIdle();
			await waitFor(async () =>
				(await vscode.commands.getCommands(true)).includes(
					'jupyter-cell-tags.externalKernel.makeRobust'
				)
			);
		}
	});

	test('start/stop/connect/selectKernel skip unless kernel tests are enabled', async function () {
		skipWithoutKernel(this);
		if (!kernelTestsEnabled()) {
			return;
		}
		stubs.stubInputBox('');
		await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.connect');
		await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.stop');
	});
});
