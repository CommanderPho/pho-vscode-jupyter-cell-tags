import * as vscode from 'vscode';
import { DurableServerManager } from './DurableServerManager';
import { attachDisplayedKernelToDurableServer } from './attachDurableKernel';
import { withDurableKernelProgress } from './durableProgress';
import { robustLogError } from './robustLog';

const SELECT_PROGRESS_TITLE = 'Selecting durable kernel…';

/** Attach the kernel already shown for this notebook to the durable server. */
export async function selectDurableNotebookKernel(
	editor: vscode.NotebookEditor,
	manager: DurableServerManager
): Promise<void> {
	try {
		await withDurableKernelProgress(
			SELECT_PROGRESS_TITLE,
			async (progress, token) => {
				progress.report({ message: 'Using the kernel already selected for this notebook…' });
				await attachDisplayedKernelToDurableServer(editor, manager, {
					token,
					startIfNeeded: true,
				});
			},
			{ sink: manager.outputChannel }
		);
	} catch (err) {
		if (err instanceof vscode.CancellationError) {
			throw err;
		}
		robustLogError(manager.outputChannel, 'Durable kernel attach failed', err);
		throw err;
	}
}
