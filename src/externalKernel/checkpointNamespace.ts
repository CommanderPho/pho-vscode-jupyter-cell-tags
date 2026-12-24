import * as fs from 'fs';
import * as path from 'path';
import { Kernel } from '@vscode/jupyter-extension';
import { executeKernelCode, parseLastJsonLine } from './kernelExec';
import { formatRestoreSummary } from './restoreSummary';
import { wrapHelperCall } from './checkpointKernelCode';
import { RobustLogSink, robustLog, robustLogKernelResult } from './robustLog';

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

export async function probeKernelNamespace(
	kernel: Kernel,
	extensionPath: string,
	sink?: RobustLogSink
): Promise<KernelProbe> {
	const script = findCheckpointScript(extensionPath);
	robustLog(sink, `Probing kernel with ${script}`);
	const source = loadCheckpointHelperSource(extensionPath);
	const result = await executeKernelCode(kernel, wrapHelperCall(source, 'probe_kernel'));
	robustLogKernelResult(sink, 'probe', result);
	if (result.errorText) {
		throw new Error(`Kernel probe failed: ${result.errorText.trim()}`);
	}
	const parsed = parseLastJsonLine<KernelProbe>(result.stdout);
	if (!parsed || typeof parsed.pid !== 'number') {
		throw new Error(`Kernel probe returned no PID: ${result.stdout.slice(0, 200)}`);
	}
	robustLog(
		sink,
		`Probe pid=${parsed.pid} robust=${parsed.robust} executable=${parsed.executable ?? '(unknown)'} connection=${parsed.connectionFile ?? '(none)'}`
	);
	return parsed;
}

export async function dumpKernelNamespace(
	kernel: Kernel,
	extensionPath: string,
	dumpPath: string,
	sink?: RobustLogSink
): Promise<DumpResult> {
	robustLog(sink, `Dumping kernel namespace to ${dumpPath}`);
	const source = loadCheckpointHelperSource(extensionPath);
	const result = await executeKernelCode(
		kernel,
		wrapHelperCall(source, 'dump_namespace', pythonString(dumpPath))
	);
	robustLogKernelResult(sink, 'dump', result);
	if (result.errorText) {
		throw new Error(`Kernel dump failed: ${result.errorText.trim()}`);
	}
	const parsed = parseLastJsonLine<DumpResult>(result.stdout);
	if (!parsed || !Array.isArray(parsed.dumped)) {
		throw new Error(`Kernel dump returned no result: ${result.stdout.slice(0, 200)}`);
	}
	robustLog(
		sink,
		`Dump serializer=${parsed.serializer} dumped=${parsed.dumped.join(', ') || '(none)'} skipped=${parsed.skipped.join(', ') || '(none)'}`
	);
	return parsed;
}

export async function restoreKernelNamespace(
	kernel: Kernel,
	extensionPath: string,
	dumpPath: string,
	sink?: RobustLogSink
): Promise<RestoreResult> {
	robustLog(sink, `Restoring kernel namespace from ${dumpPath}`);
	const source = loadCheckpointHelperSource(extensionPath);
	const result = await executeKernelCode(
		kernel,
		wrapHelperCall(source, 'restore_namespace', pythonString(dumpPath))
	);
	robustLogKernelResult(sink, 'restore', result);
	if (result.errorText) {
		throw new Error(`Kernel restore failed: ${result.errorText.trim()}`);
	}
	const parsed = parseLastJsonLine<RestoreResult>(result.stdout);
	if (!parsed || !Array.isArray(parsed.restored)) {
		throw new Error(`Kernel restore returned no result: ${result.stdout.slice(0, 200)}`);
	}
	robustLog(
		sink,
		`Restore serializer=${parsed.serializer} restored=${parsed.restored.join(', ') || '(none)'} failed=${parsed.failed.map((item) => `${item.name}: ${item.reason}`).join('; ') || '(none)'}`
	);
	return parsed;
}

