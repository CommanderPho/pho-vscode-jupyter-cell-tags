import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { DurableServerManager } from './DurableServerManager';
import { DurableJupyterServerCollection } from './jupyterServerCollection';
import { DurableKernelStatusMonitor } from './statusMonitor';
import { DurableRuntime } from './durableRuntime';
import { selectDurableNotebookKernel } from './selectDurableKernel';
import { ensureDurableKernelForFirstRun } from './attachDurableKernel';
import { setDurablePreExecuteHook } from './durablePreExecute';
import {
	buildDurableStatusMenuItems,
	durableStatusMenuStateFromSnapshot,
} from './durableStatusMenu';
import { throwIfCancelled, withDurableKernelProgress } from './durableProgress';
import { isKernelAccessRevokedError } from './kernelAccess';
import { durableLog, durableLogError } from './durableLog';
import { robustLogError } from './robustLog';
import { makeNotebookKernelRobust, registerRobustKernelReconnect } from './makeRobust';
import { isFeatureEnabled } from '../util/featureFlags';
import { log } from '../util/logging';

export function activateExternalKernel(context: vscode.ExtensionContext): DurableServerManager | undefined {
	if (!isFeatureEnabled('durableKernel')) {
		log('[DurableJupyter] Feature disabled via jupyter-cell-tags.features.durableKernel');
		return undefined;
	}

	const manager = new DurableServerManager(context);
	const runtime = new DurableRuntime(manager);
	const collection = new DurableJupyterServerCollection(manager);
	const monitor = new DurableKernelStatusMonitor(runtime);

	context.subscriptions.push(manager, runtime, collection, monitor, manager.outputChannel);

	// Red Select toolbar until durable server health probes as up.
	void vscode.commands.executeCommand(
		'setContext',
		'jupyter-cell-tags.externalKernel.healthy',
		false
	);
	void vscode.commands.executeCommand(
		'setContext',
		'jupyter-cell-tags.externalKernel.notebookHasKernel',
		false
	);
	void vscode.commands.executeCommand(
		'setContext',
		'jupyter-cell-tags.externalKernel.notebookDurableKernel',
		false
	);
	void vscode.commands.executeCommand(
		'setContext',
		'jupyter-cell-tags.externalKernel.managed',
		false
	);
	void vscode.commands.executeCommand(
		'setContext',
		'jupyter-cell-tags.externalKernel.running',
		false
	);

	const robustDeps = {
		context,
		manager,
		collection,
		runtime,
		ensureCollection: async () => {
			await collection.ensureRegistered();
		},
	};

	let disposed = false;
	context.subscriptions.push({
		dispose: () => {
			disposed = true;
		},
	});

	void manager.initialize().then(() => {
		if (disposed || !isFeatureEnabled('durableKernel')) {
			return;
		}
		void monitor.refresh();
		context.subscriptions.push(registerRobustKernelReconnect(robustDeps));
	});

	const autoRegister = () =>
		vscode.workspace
			.getConfiguration('jupyter-cell-tags')
			.get<boolean>('externalKernel.autoRegisterOnNotebookOpen', true) !== false;

	const ensureCollection = async () => {
		if (!autoRegister() && !collection.isRegistered) {
			// Still allow explicit commands to register
		}
		try {
			await collection.ensureRegistered();
		} catch (err) {
			durableLogError(manager.outputChannel, 'Failed to register server collection', err);
			throw err;
		}
	};

	const registerWhenNotebookPresent = async () => {
		if (!autoRegister()) {
			return;
		}
		if (
			vscode.window.activeNotebookEditor ||
			vscode.workspace.notebookDocuments.length > 0
		) {
			try {
				await ensureCollection();
			} catch {
				// Jupyter may not be ready yet
			}
		}
	};

	const prepareFirstRun = async (notebook: vscode.NotebookDocument) => {
		try {
			await ensureCollection();
			await ensureDurableKernelForFirstRun(notebook, manager, runtime);
			await monitor.refresh();
		} catch (err) {
			durableLogError(manager.outputChannel, 'Could not attach durable kernel before first run', err);
			throw err;
		}
	};

	setDurablePreExecuteHook(prepareFirstRun);
	context.subscriptions.push({
		dispose: () => setDurablePreExecuteHook(undefined),
	});

	const executeHijacks: vscode.Disposable[] = [];
	const enhancementsOwnExecute = () => isFeatureEnabled('jupyterEnhancements');
	let executeHijackGeneration = 0;
	const registerDurableExecuteHijacks = () => {
		executeHijackGeneration += 1;
		const generation = executeHijackGeneration;
		while (executeHijacks.length > 0) {
			executeHijacks.pop()?.dispose();
		}
		if (enhancementsOwnExecute()) {
			return;
		}
		for (const command of [
			'notebook.cell.execute',
			'notebook.execute',
			'notebook.cell.executeAndSelectBelow',
			'notebook.cell.executeAndFocusContainer',
		]) {
			const wrapper = vscode.commands.registerCommand(command, async (args) => {
				const notebook = vscode.window.activeNotebookEditor?.notebook;
				if (notebook) {
					await prepareFirstRun(notebook);
				}
				wrapper.dispose();
				try {
					await vscode.commands.executeCommand(command, args);
				} finally {
					if (generation === executeHijackGeneration) {
						registerDurableExecuteHijacks();
					}
				}
			});
			executeHijacks.push(wrapper);
		}
	};
	registerDurableExecuteHijacks();
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration('jupyter-cell-tags.features.jupyterEnhancements')) {
				registerDurableExecuteHijacks();
			}
		}),
		{
			dispose: () => {
				while (executeHijacks.length > 0) {
					executeHijacks.pop()?.dispose();
				}
			},
		}
	);

	context.subscriptions.push(
		vscode.window.onDidChangeActiveNotebookEditor(() => {
			void registerWhenNotebookPresent();
		}),
		vscode.workspace.onDidOpenNotebookDocument(() => {
			void registerWhenNotebookPresent();
		})
	);

	void registerWhenNotebookPresent();

	context.subscriptions.push(
		vscode.commands.registerCommand('jupyter-cell-tags.externalKernel.start', async () => {
			try {
				await ensureCollection();
				runtime.setStarting(true);
				const record = await vscode.window.withProgress(
					{
						location: vscode.ProgressLocation.Notification,
						title: 'Starting durable Jupyter server…',
						cancellable: true,
					},
					async (_p, token) => manager.startManaged(token)
				);
				runtime.setStarting(false);
				vscode.window.showInformationMessage(
					`Durable Jupyter ready at ${record.baseUrl} — Select Kernel → Durable Jupyter to connect.`
				);
				await monitor.refresh();
			} catch (err) {
				runtime.setStarting(false);
				if (err instanceof vscode.CancellationError) {
					return;
				}
				const detail = err instanceof Error ? err.message : String(err);
				const choice = await vscode.window.showErrorMessage(
					`Failed to start durable Jupyter: ${detail}`,
					'Show Log'
				);
				if (choice === 'Show Log') {
					await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.showLog');
				}
			}
		}),

		vscode.commands.registerCommand('jupyter-cell-tags.externalKernel.stop', async () => {
			await manager.stopManaged();
			await monitor.refresh();
		}),

		vscode.commands.registerCommand('jupyter-cell-tags.externalKernel.connect', async () => {
			try {
				await ensureCollection();
				const url = await vscode.window.showInputBox({
					title: 'Connect to Existing Jupyter Server',
					prompt: 'Server URL (e.g. http://127.0.0.1:8888/?token=…)',
					ignoreFocusOut: true,
				});
				if (!url) {
					return;
				}
				let tokenValue: string | undefined;
				try {
					const u = new URL(url.includes('://') ? url : `http://${url}`);
					if (!u.searchParams.get('token')) {
						tokenValue = await vscode.window.showInputBox({
							title: 'Jupyter Token (optional)',
							password: true,
							ignoreFocusOut: true,
						});
						if (tokenValue === undefined) {
							return;
						}
					}
				} catch {
					// manager will validate
				}
				const record = await manager.connectExisting(url, tokenValue);
				vscode.window.showInformationMessage(
					`Connected durable server ${record.baseUrl} — Select Kernel → Durable Jupyter to use it.`
				);
				await monitor.refresh();
			} catch (err) {
				vscode.window.showErrorMessage(`Failed to connect: ${err}`);
			}
		}),

		vscode.commands.registerCommand('jupyter-cell-tags.externalKernel.copyUrl', async () => {
			const primary = manager.managedServer ?? manager.getServers()[0];
			if (!primary) {
				vscode.window.showWarningMessage('No durable Jupyter server is registered.');
				return;
			}
			const withToken = primary.token
				? `${primary.baseUrl}/?token=${primary.token}`
				: primary.baseUrl;
			await vscode.env.clipboard.writeText(withToken);
			vscode.window.setStatusBarMessage('Durable Jupyter URL copied', 2000);
		}),

		vscode.commands.registerCommand('jupyter-cell-tags.externalKernel.showLog', async () => {
			manager.outputChannel.show(true);
			manager.outputChannel.appendLine('——— Durable Jupyter / Make Kernel Robust log ———');
			const snapshot = await runtime.refresh();
			durableLog(manager.outputChannel, `show log snapshot ${JSON.stringify(snapshot.menu)}`);
			const logPath =
				manager.managedServer?.logPath ||
				// Fall back to newest durable-jupyter-*.log in globalStorage after a failed start
				findNewestDurableLog(context.globalStorageUri.fsPath);
			if (logPath && fs.existsSync(logPath)) {
				try {
					const text = await fs.promises.readFile(logPath, 'utf8');
					const tail = text.slice(-8000);
					manager.outputChannel.appendLine(`——— log file tail (${logPath}) ———`);
					manager.outputChannel.appendLine(tail);
				} catch (err) {
					manager.outputChannel.appendLine(`Could not read log file: ${err}`);
				}
			} else {
				manager.outputChannel.appendLine('No durable Jupyter log file found yet.');
			}
		}),

		vscode.commands.registerCommand('jupyter-cell-tags.externalKernel.selectKernel', async () => {
			// Capture before progress/dialogs steal focus — notebook.selectKernel requires a real editor.
			const editor = vscode.window.activeNotebookEditor;
			if (!editor) {
				vscode.window.showWarningMessage(
					'Open a Jupyter notebook first, then use Select Durable Kernel.'
				);
				return;
			}

			let startError: unknown;
			try {
				await withDurableKernelProgress(
					'Selecting durable kernel…',
					async (progress, token) => {
						progress.report({ message: 'Preparing durable Jupyter…' });
						throwIfCancelled(token);
						await ensureCollection();
						throwIfCancelled(token);

						if (!manager.managedServer && manager.getServers().length === 0) {
							progress.report({ message: 'Starting durable Jupyter server…' });
							try {
								runtime.setStarting(true);
								await manager.startManaged(token);
							} catch (err) {
								if (err instanceof vscode.CancellationError) {
									throw err;
								}
								startError = err;
							} finally {
								runtime.setStarting(false);
							}
						}
					},
					{ sink: manager.outputChannel }
				);
			} catch (err) {
				if (err instanceof vscode.CancellationError) {
					return;
				}
				vscode.window.showErrorMessage(`Durable kernel select failed: ${err}`);
				return;
			}

			if (startError) {
				const detail = startError instanceof Error ? startError.message : String(startError);
				const choice = await vscode.window.showErrorMessage(
					`Could not auto-start durable server: ${detail}.`,
					'Show Log'
				);
				if (choice === 'Show Log') {
					await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.showLog');
				}
				return;
			}

			try {
				await selectDurableNotebookKernel(editor, manager, runtime);
				await monitor.refresh();
			} catch (err) {
				if (err instanceof vscode.CancellationError) {
					return;
				}
				vscode.window.showErrorMessage(`Durable kernel select failed: ${err}`);
			}
		}),

		vscode.commands.registerCommand('jupyter-cell-tags.externalKernel.makeRobust', async () => {
			if (disposed || !isFeatureEnabled('durableKernel')) {
				return;
			}
			try {
				await makeNotebookKernelRobust({
					...robustDeps,
					ensureCollection,
				});
				await monitor.refresh();
			} catch (err) {
				if (err instanceof vscode.CancellationError) {
					robustLogError(manager.outputChannel, 'Make Kernel Robust cancelled', err);
					return;
				}
				robustLogError(manager.outputChannel, 'Make Kernel Robust failed', err);
				if (isKernelAccessRevokedError(err)) {
					const choice = await vscode.window.showErrorMessage(
						'Make Kernel Robust needs Jupyter kernel access to save and restore variables. Allow this extension when Jupyter asks, or grant access in Manage Access To Jupyter Kernels.',
						'Manage Access',
						'Show Log'
					);
					if (choice === 'Manage Access') {
						await vscode.commands.executeCommand('jupyter.manageAccessToKernels');
					} else if (choice === 'Show Log') {
						await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.showLog');
					}
					return;
				}
				const detail = err instanceof Error ? err.message : String(err);
				const choice = await vscode.window.showErrorMessage(
					`Make Kernel Robust failed: ${detail}`,
					'Show Log'
				);
				if (choice === 'Show Log') {
					await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.showLog');
				}
			}
		}),

		vscode.commands.registerCommand(
			'jupyter-cell-tags.externalKernel.statusMenu',
			() => openDurableStatusMenu()
		),

		vscode.commands.registerCommand(
			'jupyter-cell-tags.externalKernel.statusMenuReady',
			() => openDurableStatusMenu()
		)
	);

	async function openDurableStatusMenu(): Promise<void> {
		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Window,
				title: 'Durable Jupyter',
			},
			async () => {
				await runtime.refresh();
			}
		);
		await monitor.refresh();

		const snapshot = runtime.snapshot;
		durableLog(manager.outputChannel, `menu ${snapshot.notebook.state} makeRobust=${snapshot.menu.canMakeRobust}`);
		const items = buildDurableStatusMenuItems(durableStatusMenuStateFromSnapshot(snapshot));
		const pick = await vscode.window.showQuickPick(items, {
			title: 'Durable Jupyter',
			placeHolder: snapshot.durableReady
				? 'Notebook kernel is durable'
				: 'Choose an action',
		});
		if (!pick) {
			return;
		}
		switch (pick.action) {
			case 'robust':
				await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.makeRobust');
				break;
			case 'start':
				await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.start');
				break;
			case 'connect':
				await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.connect');
				break;
			case 'stop':
				await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.stop');
				break;
			case 'copy':
				await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.copyUrl');
				break;
			case 'log':
				await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.showLog');
				break;
			case 'select':
				await vscode.commands.executeCommand('jupyter-cell-tags.externalKernel.selectKernel');
				break;
		}
	}

	durableLog(manager.outputChannel, 'External kernel feature activated');
	log('[DurableJupyter] External kernel feature activated');
	return manager;
}

function findNewestDurableLog(storageDir: string): string | undefined {
	try {
		if (!fs.existsSync(storageDir)) {
			return undefined;
		}
		const files = fs
			.readdirSync(storageDir)
			.filter((f) => f.startsWith('durable-jupyter-') && f.endsWith('.log'))
			.map((f) => {
				const full = path.join(storageDir, f);
				return { full, mtime: fs.statSync(full).mtimeMs };
			})
			.sort((a, b) => b.mtime - a.mtime);
		return files[0]?.full;
	} catch {
		return undefined;
	}
}
