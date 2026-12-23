import * as vscode from 'vscode';
import { Jupyter, Kernel } from '@vscode/jupyter-extension';
import { parseLastJsonLine } from './jsonLine';

export { parseLastJsonLine };

const StdOutMimeType = vscode.NotebookCellOutputItem.stdout('').mime;
const StdErrMimeType = vscode.NotebookCellOutputItem.stderr('').mime;
const ErrorMimeType = vscode.NotebookCellOutputItem.error(new Error('')).mime;
const textDecoder = new TextDecoder();

export async function getJupyterApi(): Promise<Jupyter | undefined> {
	const extension = vscode.extensions.getExtension<Jupyter>('ms-toolsai.jupyter');
	if (!extension) {
		return undefined;
	}
	if (!extension.isActive) {
		await extension.activate();
	}
	return extension.exports;
}

export async function getNotebookKernel(notebookUri: vscode.Uri): Promise<Kernel | undefined> {
	const api = await getJupyterApi();
	if (!api) {
		return undefined;
	}
	return api.kernels.getKernel(notebookUri);
}

export type KernelExecResult = {
	stdout: string;
	stderr: string;
	errorText: string;
};

export async function executeKernelCode(
	kernel: Kernel,
	code: string,
	token?: vscode.CancellationToken
): Promise<KernelExecResult> {
	const tokenSource = token ? undefined : new vscode.CancellationTokenSource();
	const effectiveToken = token ?? tokenSource!.token;
	let stdout = '';
	let stderr = '';
	let errorText = '';
	try {
		for await (const output of kernel.executeCode(code, effectiveToken)) {
			for (const item of output.items) {
				const text = textDecoder.decode(item.data);
				if (item.mime === ErrorMimeType) {
					errorText += text + '\n';
				} else if (item.mime === StdErrMimeType) {
					stderr += text;
				} else if (item.mime === StdOutMimeType || item.mime === 'text/plain') {
					stdout += text;
				} else {
					stdout += text;
				}
			}
		}
		return { stdout, stderr, errorText };
	} finally {
		tokenSource?.dispose();
	}
}

