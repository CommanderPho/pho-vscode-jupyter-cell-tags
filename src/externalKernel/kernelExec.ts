import * as vscode from 'vscode';
import { Jupyter, Kernel } from '@vscode/jupyter-extension';
import { withJupyterCaller } from '../util/jupyterCaller';
import { parseLastJsonLine } from './jsonLine';
import {
	isKernelAccessRevokedError,
	KERNEL_ACCESS_REVOKED_MESSAGE,
} from './kernelAccess';

export { parseLastJsonLine };
export { isKernelAccessRevokedError, KERNEL_ACCESS_REVOKED_MESSAGE };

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
	return withJupyterCaller(() => api.kernels.getKernel(notebookUri));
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
		try {
			await collectKernelOutput(kernel, code, effectiveToken, (chunk) => {
				stdout += chunk.stdout;
				stderr += chunk.stderr;
				errorText += chunk.errorText;
			});
		} catch (err) {
			if (!isKernelAccessRevokedError(err)) {
				throw err;
			}
			// Jupyter caches a denied/cancelled grant on the Kernel wrapper.
			// A later Allow clears that cache; retry once before surfacing the error.
			await delay(300);
			stdout = '';
			stderr = '';
			errorText = '';
			try {
				await collectKernelOutput(kernel, code, effectiveToken, (chunk) => {
					stdout += chunk.stdout;
					stderr += chunk.stderr;
					errorText += chunk.errorText;
				});
			} catch (retryErr) {
				if (isKernelAccessRevokedError(retryErr)) {
					throw new Error(KERNEL_ACCESS_REVOKED_MESSAGE);
				}
				throw retryErr;
			}
		}
		return { stdout, stderr, errorText };
	} finally {
		tokenSource?.dispose();
	}
}

type KernelOutputChunk = {
	stdout: string;
	stderr: string;
	errorText: string;
};

async function collectKernelOutput(
	kernel: Kernel,
	code: string,
	token: vscode.CancellationToken,
	onChunk: (chunk: KernelOutputChunk) => void
): Promise<void> {
	const outputs = await withJupyterCaller(() => kernel.executeCode(code, token));
	for await (const output of outputs) {
		for (const item of output.items) {
			const text = textDecoder.decode(item.data);
			if (item.mime === ErrorMimeType) {
				onChunk({ stdout: '', stderr: '', errorText: text + '\n' });
			} else if (item.mime === StdErrMimeType) {
				onChunk({ stdout: '', stderr: text, errorText: '' });
			} else {
				onChunk({ stdout: text, stderr: '', errorText: '' });
			}
		}
	}
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

