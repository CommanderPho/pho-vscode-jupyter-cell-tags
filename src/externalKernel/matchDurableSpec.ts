import { JupyterKernelSpecInfo } from './durableServerApi';

export type DisplayedNotebookKernel = {
	name?: string;
	displayName?: string;
	executable?: string;
	language?: string;
};

function normalize(value: string | undefined): string {
	return (value || '').trim().toLowerCase();
}

function normalizePath(value: string | undefined): string {
	return normalize(value).replace(/\\/g, '/');
}

function specExecutable(spec: JupyterKernelSpecInfo): string {
	return normalizePath(spec.executable || spec.argv[0]);
}

/**
 * Choose the durable-server kernelspec that corresponds to the kernel already
 * shown for this notebook. Never asks the user to pick again.
 */
export function matchDisplayedKernelToDurableSpec(
	specs: JupyterKernelSpecInfo[],
	displayed: DisplayedNotebookKernel
): JupyterKernelSpecInfo | undefined {
	if (specs.length === 0) {
		return undefined;
	}

	const name = normalize(displayed.name);
	const displayName = normalize(displayed.displayName);
	const executable = normalizePath(displayed.executable);
	const language = normalize(displayed.language) || 'python';

	const byName = name ? specs.find((spec) => normalize(spec.name) === name) : undefined;
	if (byName) {
		return byName;
	}

	const byDisplay = displayName
		? specs.find((spec) => normalize(spec.displayName) === displayName)
		: undefined;
	if (byDisplay) {
		return byDisplay;
	}

	if (executable) {
		const byExecutable = specs.find((spec) => {
			const specPath = specExecutable(spec);
			return specPath === executable || specPath.endsWith('/' + executable) || executable.endsWith('/' + specPath);
		});
		if (byExecutable) {
			return byExecutable;
		}
	}

	const sameLanguage = specs.filter((spec) => !language || normalize(spec.language) === language);
	const pool = sameLanguage.length > 0 ? sameLanguage : specs;
	return (
		pool.find((spec) => normalize(spec.name) === 'python3') ??
		pool.find((spec) => normalize(spec.language) === 'python') ??
		pool[0]
	);
}
