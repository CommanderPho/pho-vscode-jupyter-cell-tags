export type DurableLogSink = {
	appendLine(line: string): void;
};

export function durableLog(sink: DurableLogSink | undefined, message: string): void {
	if (!sink) {
		return;
	}
	for (const line of message.split(/\r?\n/)) {
		sink.appendLine(`[durable] ${line}`);
	}
}

export function durableLogError(sink: DurableLogSink | undefined, label: string, err: unknown): void {
	if (err instanceof Error) {
		durableLog(sink, `${label}: ${err.message}`);
		if (err.stack) {
			durableLog(sink, err.stack);
		}
		return;
	}
	durableLog(sink, `${label}: ${String(err)}`);
}
