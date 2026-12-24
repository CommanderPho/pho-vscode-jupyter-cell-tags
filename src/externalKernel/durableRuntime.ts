import * as vscode from 'vscode';
import { DurableServerManager, DurableServerRecord } from './DurableServerManager';
import { listServerKernels, listServerSessions } from './durableServerApi';
import { notebookHasBeenRun } from './notebookRunState';
import { getNotebookKernel } from './kernelExec';
import { durableLog, durableLogError } from './durableLog';
import { throwIfCancelled } from './durableProgress';
import {
	deriveDurableSnapshot,
	DurableRuntimeObservation,
	DurableRuntimeServerObservation,
	DurableRuntimeSnapshot,
	emptyDurableObservation,
	formatDurableSnapshot,
} from './durableSnapshot';

export {
	deriveDurableSnapshot,
	formatDurableSnapshot,
	DurableRuntimeSnapshot,
} from './durableSnapshot';

const ATTACH_WAIT_MS = 15000;
const ATTACH_POLL_MS = 250;
const WAIT_LOG_MS = 1000;

function notebookRunCells(notebook: vscode.NotebookDocument) {
	return notebook.getCells().map((cell) => ({
		executionOrder: cell.executionSummary?.executionOrder,
		outputCount: cell.outputs.length,
	}));
}

function serverRoots(): string[] {
	return (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
}

export class DurableRuntime implements vscode.Disposable {
	private readonly _onDidChangeSnapshot = new vscode.EventEmitter<DurableRuntimeSnapshot>();
	readonly onDidChangeSnapshot = this._onDidChangeSnapshot.event;

	private lastSnapshot: DurableRuntimeSnapshot | undefined;
	private lastLogLine = '';
	private readonly attaching = new Set<string>();
	private starting = false;
	private refreshingHealth = false;
	private readonly disposables: vscode.Disposable[] = [];

	constructor(private readonly manager: DurableServerManager) {
		this.disposables.push(
			this._onDidChangeSnapshot,
			this.manager.onDidChangeServers(() => {
				if (!this.refreshingHealth) {
					void this.refresh();
				}
			})
		);
	}

	get snapshot(): DurableRuntimeSnapshot {
		return this.lastSnapshot ?? deriveDurableSnapshot(emptyDurableObservation());
	}

	get output(): vscode.OutputChannel {
		return this.manager.outputChannel;
	}

	setStarting(starting: boolean): void {
		this.starting = starting;
	}

	setAttaching(notebookUri: string, attaching: boolean): void {
		if (attaching) {
			this.attaching.add(notebookUri);
		} else {
			this.attaching.delete(notebookUri);
		}
	}

	async refresh(notebook?: vscode.NotebookDocument): Promise<DurableRuntimeSnapshot> {
		if (!this.refreshingHealth) {
			this.refreshingHealth = true;
			try {
				await this.manager.refreshHealth();
			} finally {
				this.refreshingHealth = false;
			}
		}
		const observation = await this.observe(notebook);
		const snapshot = deriveDurableSnapshot(observation);
		this.lastSnapshot = snapshot;
		const line = formatDurableSnapshot(snapshot);
		if (line !== this.lastLogLine) {
			durableLog(this.output, `state ${line}`);
			this.lastLogLine = line;
		}
		this._onDidChangeSnapshot.fire(snapshot);
		return snapshot;
	}

	async waitUntilDurableReady(
		notebook: vscode.NotebookDocument,
		token?: vscode.CancellationToken,
		timeoutMs: number = ATTACH_WAIT_MS
	): Promise<DurableRuntimeSnapshot> {
		const started = Date.now();
		let lastWaitLog = 0;
		while (Date.now() - started < timeoutMs) {
			throwIfCancelled(token);
			const snapshot = await this.refresh(notebook);
			if (snapshot.durableReady) {
				durableLog(this.output, `durable-ready after ${Date.now() - started}ms`);
				return snapshot;
			}
			if (Date.now() - lastWaitLog >= WAIT_LOG_MS) {
				durableLog(
					this.output,
					`still waiting: kernel status=${snapshot.kernel.status ?? 'none'}, session=${
						snapshot.session.matched ? snapshot.session.sessionId ?? 'matched' : 'none'
					}, reason=${snapshot.session.mismatchReason ?? snapshot.notebook.state}, elapsed=${Math.round(
						(Date.now() - started) / 1000
					)}s`
				);
				lastWaitLog = Date.now();
			}
			await delay(ATTACH_POLL_MS);
		}
		const snapshot = await this.refresh(notebook);
		if (!snapshot.durableReady) {
			durableLog(this.output, `timed out waiting for durable-ready: ${formatDurableSnapshot(snapshot)}`);
		}
		return snapshot;
	}

	private async observe(notebook?: vscode.NotebookDocument): Promise<DurableRuntimeObservation> {
		const editorNotebook =
			notebook ??
			(vscode.window.activeNotebookEditor?.notebook.notebookType === 'jupyter-notebook'
				? vscode.window.activeNotebookEditor.notebook
				: undefined);
		const servers = this.manager.getServers().map((record) => this.observeServer(record));
		const observation: DurableRuntimeObservation = {
			servers,
			managedServerId: this.manager.managedServer?.id,
			starting: this.starting,
			sessions: [],
			serverKernels: [],
			attaching: editorNotebook ? this.attaching.has(editorNotebook.uri.toString()) : false,
			serverRoots: serverRoots(),
		};

		if (editorNotebook) {
			observation.notebook = {
				uri: editorNotebook.uri.toString(),
				fsPath: editorNotebook.uri.fsPath,
				notebookType: editorNotebook.notebookType,
				hasBeenRun: notebookHasBeenRun(notebookRunCells(editorNotebook)),
			};
			try {
				const kernel = await getNotebookKernel(editorNotebook.uri);
				if (kernel) {
					observation.kernel = {
						language: kernel.language,
						status: kernel.status,
					};
				}
			} catch (err) {
				durableLogError(this.output, 'Could not read notebook kernel', err);
			}
		}

		const primary = this.manager.managedServer ?? this.manager.getServers()[0];
		if (primary && this.manager.getHealth(primary.id) === 'up') {
			try {
				observation.sessions = await listServerSessions(primary);
				observation.serverKernels = await listServerKernels(primary);
			} catch (err) {
				observation.sessionError = err instanceof Error ? err.message : String(err);
				durableLogError(this.output, 'Could not read durable server sessions/kernels', err);
			}
		} else if (primary) {
			observation.sessionError = `durable server health=${this.manager.getHealth(primary.id)}`;
		}

		return observation;
	}

	private observeServer(record: DurableServerRecord): DurableRuntimeServerObservation {
		return {
			id: record.id,
			baseUrl: record.baseUrl,
			port: record.port,
			managed: record.managed,
			label: record.label,
			pid: record.pid,
			health: this.manager.getHealth(record.id),
		};
	}

	dispose(): void {
		for (const disposable of this.disposables) {
			disposable.dispose();
		}
	}
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
