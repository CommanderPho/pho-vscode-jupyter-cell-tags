export const ROBUST_MAPPING_STATE_KEY = 'externalKernel.robustNotebooks';

export type RobustKernelMapping = {
	notebookUri: string;
	serverId: string;
	kernelId?: string;
	convertedAt: number;
	mode: 'checkpoint' | 'adopted';
};

export function upsertRobustMapping(
	existing: RobustKernelMapping[] | undefined,
	next: RobustKernelMapping
): RobustKernelMapping[] {
	const list = existing ? [...existing] : [];
	const index = list.findIndex((item) => item.notebookUri === next.notebookUri);
	if (index >= 0) {
		list[index] = next;
	} else {
		list.push(next);
	}
	return list;
}

export function findRobustMapping(
	existing: RobustKernelMapping[] | undefined,
	notebookUri: string
): RobustKernelMapping | undefined {
	return existing?.find((item) => item.notebookUri === notebookUri);
}

export function removeRobustMapping(
	existing: RobustKernelMapping[] | undefined,
	notebookUri: string
): RobustKernelMapping[] {
	return (existing ?? []).filter((item) => item.notebookUri !== notebookUri);
}
