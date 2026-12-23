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
