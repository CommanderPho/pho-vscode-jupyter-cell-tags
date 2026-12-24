import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

let callerFiles: string[] = [];

/**
 * Jupyter identifies the calling extension from stack filenames.
 * Development hosts can load this repo through a symlink, so Node stacks
 * show the real path while extensionUri still uses the workspace path.
 */
export function setJupyterCallerExtensionPath(extensionPath: string): void {
	const roots = new Set<string>([extensionPath]);
	try {
		roots.add(fs.realpathSync(extensionPath));
	} catch {
		// Keep the path VS Code reported.
	}
	callerFiles = [...roots].map((root) => path.join(root, 'jupyter-api-caller.js'));
}

export async function withJupyterCaller<T>(fn: () => T | PromiseLike<T>): Promise<T> {
	if (callerFiles.length === 0) {
		return await fn();
	}

	let invoke: () => Promise<T> = async () => await fn();
	for (const filename of callerFiles) {
		const inner = invoke;
		const wrapped = vm.runInThisContext('(function (fn) { return fn(); })', {
			filename,
		}) as (fn: () => Promise<T>) => Promise<T>;
		invoke = () => wrapped(inner);
	}
	return await invoke();
}
