export type DumpSummaryInput = {
	skipped: string[];
	dumped?: string[];
	serializer?: string;
	imports?: string[];
	path?: string;
};

export type RestoreSummaryInput = {
	restored: string[];
	failed: { name: string; reason: string }[];
	skipped: string[];
	serializer: string;
};

export function formatRestoreSummary(dump: DumpSummaryInput, restore: RestoreSummaryInput): string {
	const skipped = Array.from(new Set([...(dump.skipped ?? []), ...(restore.skipped ?? [])]));
	const failed = (restore.failed ?? []).map((item) => item.name);
	const unrestored = Array.from(new Set([...skipped, ...failed]));
	const parts = [
		`Restored ${restore.restored.length} name(s) with ${restore.serializer}.`,
		'Threads, GPU state, open files, and running cells are not preserved.',
	];
	if (unrestored.length > 0) {
		parts.push(`Could not restore: ${unrestored.join(', ')}`);
	}
	return parts.join(' ');
}
