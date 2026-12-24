import * as vscode from 'vscode';

type DurablePreExecuteHook = (notebook: vscode.NotebookDocument) => Promise<void>;

let hook: DurablePreExecuteHook | undefined;

export function setDurablePreExecuteHook(next: DurablePreExecuteHook | undefined): void {
	hook = next;
}

export async function runDurablePreExecuteHook(notebook: vscode.NotebookDocument): Promise<void> {
	if (!hook) {
		return;
	}
	await hook(notebook);
}
