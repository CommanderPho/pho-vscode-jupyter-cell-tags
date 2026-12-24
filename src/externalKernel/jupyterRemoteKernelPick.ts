import { JupyterKernelSpecInfo } from './durableServerApi';

export const HIDDEN_PICK_WAIT_MS = 8000;

export type HiddenQuickPickItem = {
	label: string;
	description?: string;
	detail?: string;
	kind?: number;
};

export function hiddenPickerTimedOut(
	startedAt: number,
	now: number,
	waitMs: number = HIDDEN_PICK_WAIT_MS
): boolean {
	return now - startedAt >= waitMs;
}

export function formatHiddenQuickPickItems(items: readonly HiddenQuickPickItem[]): string {
	if (items.length === 0) {
		return '(none)';
	}
	return items
		.map((item) => {
			const parts = [item.label || '(blank)'];
			if (item.description) {
				parts.push(item.description);
			}
			if (item.detail) {
				parts.push(item.detail);
			}
			return parts.join(' | ');
		})
		.join('; ');
}

const COMMAND_LABELS = [
	'start durable server',
	'restart durable server',
	'connect to existing server url',
	'connect to existing url',
];

function normalize(value: string | undefined): string {
	return (value || '').replace(/\$\([^)]+\)\s*/g, '').trim().toLowerCase();
}

function isSeparator(item: HiddenQuickPickItem): boolean {
	return item.kind === -1 || (!item.label && item.kind !== undefined);
}

function isCommandItem(item: HiddenQuickPickItem): boolean {
	const label = normalize(item.label);
	return COMMAND_LABELS.some((command) => label.includes(command));
}

function matchesKernelDisplay(item: HiddenQuickPickItem, spec: JupyterKernelSpecInfo): boolean {
	const label = normalize(item.label);
	const description = normalize(item.description);
	const detail = normalize(item.detail);
	const display = normalize(spec.displayName);
	return (
		!!display &&
		(label === display ||
			label.includes(display) ||
			description === display ||
			description.includes(display) ||
			detail.includes(display))
	);
}

function matchesKernelName(item: HiddenQuickPickItem, spec: JupyterKernelSpecInfo): boolean {
	const label = normalize(item.label);
	const description = normalize(item.description);
	const detail = normalize(item.detail);
	const name = normalize(spec.name);
	return !!name && (label === name || description === name || detail === name);
}

function matchesServer(item: HiddenQuickPickItem, serverLabel: string): boolean {
	const label = normalize(item.label);
	const wanted = normalize(serverLabel);
	return !!wanted && (label === wanted || label.includes(wanted));
}

/**
 * Choose the Jupyter collection picker row that continues the durable-kernel
 * selection the user already made: first the kernelspec, otherwise the server.
 */
export function pickHiddenJupyterQuickPickItem(
	items: readonly HiddenQuickPickItem[],
	spec: JupyterKernelSpecInfo,
	serverLabel: string
): HiddenQuickPickItem | undefined {
	const usable = items.filter((item) => !isSeparator(item) && !isCommandItem(item));
	const kernel =
		usable.find((item) => matchesKernelDisplay(item, spec)) ??
		usable.find((item) => matchesKernelName(item, spec));
	if (kernel) {
		return kernel;
	}
	const server = usable.find((item) => matchesServer(item, serverLabel));
	if (server) {
		return server;
	}
	if (usable.length === 1) {
		return usable[0];
	}
	return undefined;
}
