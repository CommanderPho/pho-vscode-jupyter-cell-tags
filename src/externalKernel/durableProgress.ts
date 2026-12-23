import * as vscode from 'vscode';

/** Notification progress for durable-kernel work that can take several seconds. */
export async function withDurableKernelProgress<T>(
	title: string,
	task: (
		progress: vscode.Progress<{ message?: string; increment?: number }>,
		token: vscode.CancellationToken
	) => Promise<T>,
	options?: { cancellable?: boolean }
): Promise<T> {
	return vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title,
			cancellable: options?.cancellable ?? true,
		},
		task
	);
}

export function throwIfCancelled(token?: vscode.CancellationToken): void {
	if (token?.isCancellationRequested) {
		throw new vscode.CancellationError();
	}
}
