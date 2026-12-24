import * as vscode from 'vscode';
import { Kernel } from '@vscode/jupyter-extension';
import { DurableRuntime } from './durableRuntime';
import { getNotebookKernel } from './kernelExec';
import { DurableRuntimeSnapshot } from './durableSnapshot';

export class DurableKernelStatusMonitor implements vscode.Disposable {
	private readonly statusBar: vscode.StatusBarItem;
	private readonly disposables: vscode.Disposable[] = [];
	private pollTimer: ReturnType<typeof setInterval> | undefined;
	private kernelStatusSub: vscode.Disposable | undefined;
	private attachedKernel: Kernel | undefined;
	private refreshChain: Promise<void> = Promise.resolve();

	constructor(private readonly runtime: DurableRuntime) {
		this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
		this.statusBar.command = 'jupyter-cell-tags.externalKernel.statusMenu';
		this.disposables.push(this.statusBar);

		this.disposables.push(
			this.runtime.onDidChangeSnapshot((snapshot) => {
				void this.applySnapshot(snapshot);
			}),
			vscode.window.onDidChangeActiveNotebookEditor(() => void this.refresh()),
			vscode.workspace.onDidOpenNotebookDocument(() => this.ensurePolling()),
			vscode.workspace.onDidCloseNotebookDocument(() => this.ensurePolling()),
			vscode.workspace.onDidChangeNotebookDocument((event) => {
				if (event.cellChanges.some((change) => change.executionSummary)) {
					void this.refresh();
				}
			})
		);

		this.ensurePolling();
		void this.refresh();
	}

	private ensurePolling(): void {
		const shouldPoll = vscode.workspace.notebookDocuments.length > 0 || this.runtime.snapshot.menu.hasAnyServer;
		if (shouldPoll && !this.pollTimer) {
			this.pollTimer = setInterval(() => {
				void this.refresh();
			}, 5000);
		} else if (!shouldPoll && this.pollTimer) {
			clearInterval(this.pollTimer);
			this.pollTimer = undefined;
		}
	}

	async refresh(): Promise<void> {
		this.refreshChain = this.refreshChain.then(
			() => this.refreshOnce(),
			() => this.refreshOnce()
		);
		return this.refreshChain;
	}

	private async refreshOnce(): Promise<void> {
		this.ensurePolling();
		await this.attachActiveKernelListener();
		const snapshot = await this.runtime.refresh();
		await this.applySnapshot(snapshot);
	}

	private async applySnapshot(snapshot: DurableRuntimeSnapshot): Promise<void> {
		await this.syncContextKeys(snapshot);
		this.render(snapshot);
	}

	private render(snapshot: DurableRuntimeSnapshot): void {
		if (!snapshot.menu.hasAnyServer) {
			this.statusBar.color = undefined;
			this.statusBar.backgroundColor = undefined;
			this.statusBar.hide();
			return;
		}

		const portPart = snapshot.server.port ? `:${snapshot.server.port}` : '';
		const healthIcon =
			snapshot.ui === 'green'
				? '$(server-environment)'
				: snapshot.ui === 'yellow'
					? '$(circle-filled)'
					: snapshot.server.health === 'down'
						? '$(error)'
						: '$(question)';
		const kernelLabel = snapshot.kernel.status ?? '';
		const suffix = kernelLabel ? ` ${kernelLabel}` : snapshot.server.state === 'up' ? '' : ` ${snapshot.server.health ?? snapshot.server.state}`;

		this.statusBar.text = `${healthIcon} Durable ${portPart}${suffix}`;
		if (snapshot.ui === 'green') {
			this.statusBar.color = new vscode.ThemeColor('charts.green');
			this.statusBar.backgroundColor = undefined;
		} else if (snapshot.ui === 'yellow') {
			this.statusBar.color = new vscode.ThemeColor('charts.yellow');
			this.statusBar.backgroundColor = undefined;
		} else {
			this.statusBar.color = new vscode.ThemeColor('errorForeground');
			this.statusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
		}

		const lines = [
			`${snapshot.server.label ?? 'Durable Jupyter'} — ${snapshot.server.url ?? ''}`.trim(),
			snapshot.server.managed
				? `Managed process${snapshot.server.pid ? ` pid ${snapshot.server.pid}` : ''}`
				: 'Connected (external; Stop will not kill process)',
			`Health: ${snapshot.server.health ?? snapshot.server.state}`,
			`Notebook: ${snapshot.notebook.state}`,
			snapshot.durableReady
				? 'Notebook kernel: durable'
				: `Notebook kernel: ${snapshot.session.mismatchReason ?? 'not on the durable server'}`,
		];
		if (kernelLabel) {
			lines.push(`Kernel status: ${kernelLabel}`);
		}
		lines.push('Click for durable Jupyter actions');
		this.statusBar.tooltip = lines.join('\n');
		this.statusBar.command =
			snapshot.ui === 'green'
				? 'jupyter-cell-tags.externalKernel.statusMenu'
				: 'jupyter-cell-tags.externalKernel.statusMenuReady';
		this.statusBar.show();
	}

	private async syncContextKeys(snapshot: DurableRuntimeSnapshot): Promise<void> {
		await vscode.commands.executeCommand(
			'setContext',
			'jupyter-cell-tags.externalKernel.notebookHasKernel',
			snapshot.kernel.present
		);
		await vscode.commands.executeCommand(
			'setContext',
			'jupyter-cell-tags.externalKernel.notebookDurableKernel',
			snapshot.durableReady
		);
		await vscode.commands.executeCommand(
			'setContext',
			'jupyter-cell-tags.externalKernel.healthy',
			snapshot.server.state === 'up'
		);
	}

	private async attachActiveKernelListener(): Promise<void> {
		const editor = vscode.window.activeNotebookEditor;
		if (!editor) {
			this.detachKernelListener();
			return;
		}
		try {
			const kernel = await getNotebookKernel(editor.notebook.uri);
			if (!kernel) {
				this.detachKernelListener();
				return;
			}
			this.attachKernelListener(kernel);
		} catch {
			this.detachKernelListener();
		}
	}

	private attachKernelListener(kernel: Kernel): void {
		if (this.attachedKernel === kernel && this.kernelStatusSub) {
			return;
		}
		this.detachKernelListener();
		this.attachedKernel = kernel;
		this.kernelStatusSub = kernel.onDidChangeStatus(() => {
			void this.refresh();
		});
	}

	private detachKernelListener(): void {
		this.kernelStatusSub?.dispose();
		this.kernelStatusSub = undefined;
		this.attachedKernel = undefined;
	}

	dispose(): void {
		if (this.pollTimer) {
			clearInterval(this.pollTimer);
			this.pollTimer = undefined;
		}
		this.detachKernelListener();
		void vscode.commands.executeCommand('setContext', 'jupyter-cell-tags.externalKernel.healthy', false);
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
		for (const d of this.disposables) {
			d.dispose();
		}
	}
}
