import * as vscode from 'vscode';
import { DurableLogSink, durableLog } from './durableLog';

/** Notification progress for durable-kernel work that can take several seconds. */
export async function withDurableKernelProgress<T>(
	title: string,
	task: (
		progress: vscode.Progress<{ message?: string; increment?: number }>,
		token: vscode.CancellationToken
	) => Promise<T>,
	options?: { cancellable?: boolean; sink?: DurableLogSink }
): Promise<T> {
	durableLog(options?.sink, title);
	return vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title,
			cancellable: options?.cancellable ?? true,
		},
		async (progress, token) => {
			const wrapped: vscode.Progress<{ message?: string; increment?: number }> = {
				report: (value) => {
					if (value.message) {
						durableLog(options?.sink, `${title} ${value.message}`);
					}
					progress.report(value);
				},
			};
			return task(wrapped, token);
		}
	);
}

export function throwIfCancelled(token?: vscode.CancellationToken): void {
	if (token?.isCancellationRequested) {
		throw new vscode.CancellationError();
	}
}
