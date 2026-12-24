import { KernelExecResult } from './kernelExec';

export type RobustLogSink = {
	appendLine(line: string): void;
};

export function robustLog(sink: RobustLogSink | undefined, message: string): void {
	if (!sink) {
		return;
	}
	for (const line of message.split(/\r?\n/)) {
		sink.appendLine(`[MakeRobust] ${line}`);
	}
}

export function robustLogError(sink: RobustLogSink | undefined, label: string, err: unknown): void {
	if (err instanceof Error) {
		robustLog(sink, `${label}: ${err.message}`);
		if (err.stack) {
			robustLog(sink, err.stack);
		}
		return;
	}
	robustLog(sink, `${label}: ${String(err)}`);
}

export function robustLogKernelResult(
	sink: RobustLogSink | undefined,
	label: string,
	result: KernelExecResult
): void {
	robustLog(sink, `${label} stdout:\n${result.stdout || '(empty)'}`);
	if (result.stderr) {
		robustLog(sink, `${label} stderr:\n${result.stderr}`);
	}
	if (result.errorText) {
		robustLog(sink, `${label} error:\n${result.errorText}`);
	}
}
