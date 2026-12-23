import * as fs from 'fs';
import * as path from 'path';
import { Kernel } from '@vscode/jupyter-extension';
import { executeKernelCode, parseLastJsonLine } from './kernelExec';
import { formatRestoreSummary } from './restoreSummary';

export { formatRestoreSummary };

export const ROBUST_SENTINEL = '_pho_robust_kernel';

export type KernelProbe = {
	pid: number;
	connectionFile: string | null;
	robust: boolean;
	executable?: string;
};

export type DumpResult = {
	dumped: string[];
	skipped: string[];
	serializer: string;
	imports: string[];
	path: string;
};

export type RestoreResult = {
	restored: string[];
	failed: { name: string; reason: string }[];
	skipped: string[];
	serializer: string;
};

export function findCheckpointScript(extensionPath: string): string {
	const candidates = [
		path.join(extensionPath, 'src', 'externalKernel', 'checkpointNamespace.py'),
		path.join(extensionPath, 'out', 'externalKernel', 'checkpointNamespace.py'),
	];
	for (const candidate of candidates) {
		if (fs.existsSync(candidate)) {
			return candidate;
		}
	}
	throw new Error('Could not find checkpointNamespace.py in the extension.');
}

export function loadCheckpointHelperSource(extensionPath: string): string {
	return fs.readFileSync(findCheckpointScript(extensionPath), 'utf8');
}

function pythonString(value: string): string {
	return JSON.stringify(value);
}

function wrapHelperCall(helperSource: string, fnName: string, argsLiteral = ''): string {
	return [
		'_pho_helper_ns = dict(globals())',
		`exec(${JSON.stringify(helperSource)}, _pho_helper_ns)`,
		'import json as _pho_json',
		`print(_pho_json.dumps(_pho_helper_ns[${JSON.stringify(fnName)}](${argsLiteral})))`,
		'',
	].join('\n');
}

export async function probeKernelNamespace(
	kernel: Kernel,
	extensionPath: string
): Promise<KernelProbe> {
	const source = loadCheckpointHelperSource(extensionPath);
	const result = await executeKernelCode(kernel, wrapHelperCall(source, 'probe_kernel'));
	if (result.errorText) {
		throw new Error(`Kernel probe failed: ${result.errorText.trim()}`);
	}
	const parsed = parseLastJsonLine<KernelProbe>(result.stdout);
	if (!parsed || typeof parsed.pid !== 'number') {
		throw new Error(`Kernel probe returned no PID: ${result.stdout.slice(0, 200)}`);
	}
	return parsed;
}

export async function dumpKernelNamespace(
	kernel: Kernel,
	extensionPath: string,
	dumpPath: string
): Promise<DumpResult> {
	const source = loadCheckpointHelperSource(extensionPath);
	const result = await executeKernelCode(
		kernel,
		wrapHelperCall(source, 'dump_namespace', pythonString(dumpPath))
	);
	if (result.errorText) {
		throw new Error(`Kernel dump failed: ${result.errorText.trim()}`);
	}
	const parsed = parseLastJsonLine<DumpResult>(result.stdout);
	if (!parsed || !Array.isArray(parsed.dumped)) {
		throw new Error(`Kernel dump returned no result: ${result.stdout.slice(0, 200)}`);
	}
	return parsed;
}

export async function restoreKernelNamespace(
	kernel: Kernel,
	extensionPath: string,
	dumpPath: string
): Promise<RestoreResult> {
	const source = loadCheckpointHelperSource(extensionPath);
	const result = await executeKernelCode(
		kernel,
		wrapHelperCall(source, 'restore_namespace', pythonString(dumpPath))
	);
	if (result.errorText) {
		throw new Error(`Kernel restore failed: ${result.errorText.trim()}`);
	}
	const parsed = parseLastJsonLine<RestoreResult>(result.stdout);
	if (!parsed || !Array.isArray(parsed.restored)) {
		throw new Error(`Kernel restore returned no result: ${result.stdout.slice(0, 200)}`);
	}
	return parsed;
}

