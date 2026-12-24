import * as crypto from 'crypto';
import * as path from 'path';
import { JupyterKernelSpecInfo } from './durableServerApi';

export const JUPYTER_EXTENSION_ID = 'ms-toolsai.jupyter';
export const THIS_EXTENSION_ID = 'phohale.pho-vscode-jupyter-cell-tags';

/**
 * Jupyter identifies a contributed server collection entry with this remote URI.
 * Current Jupyter builds use the URI itself as the remote kernel prefix.
 */
export function durableRemoteServerUri(
	collectionId: string,
	serverHandle: string,
	extensionId: string = THIS_EXTENSION_ID
): string {
	return (
		`https://remote/?id=${collectionId}` +
		`&uriHandle=${encodeURI(serverHandle)}` +
		`&extensionId=${encodeURI(extensionId)}`
	);
}

export function sha256Hex(value: string): string {
	return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function jupyterSpecPath(executable: string): string {
	if (!executable) {
		return '';
	}
	if (process.platform !== 'win32') {
		return executable;
	}
	// Jupyter's getFilePath(Uri.file('python')) drops the leading slash VS Code
	// adds for a relative Windows path, leaving `python`.
	const normalized = executable.replace(/\//g, '\\');
	if (normalized.startsWith('\\') && !normalized.startsWith('\\\\')) {
		return normalized.slice(1);
	}
	return path.normalize(normalized);
}

function kernelIdSuffixes(spec: JupyterKernelSpecInfo): string[] {
	const language = spec.language.toLowerCase();
	const isPython =
		language === 'python' ||
		spec.argv.some((arg) => arg.toLowerCase().includes('ipykernel'));
	const args = (isPython ? spec.argv.slice(1) : spec.argv)
		.filter((item) => item !== '-f' && item !== '{connection_file}')
		.join('#')
		.toLowerCase();
	const specPath = jupyterSpecPath(spec.executable);
	// Jupyter: `${serverId}.${spec.id || ''}.${specName}.${specPath}.${interpreterPath}.${args}`
	// Remote specs commonly use `.\\` on Windows and `.` elsewhere when the
	// kernelspec executable is just `python`.
	const interpreters = process.platform === 'win32' ? ['.\\', '.', ''] : ['.', ''];
	return interpreters.map((interpreter) => `..${spec.name}.${specPath}.${interpreter}.${args}`);
}

/** Candidate VS Code notebook controller ids for a kernelspec on our durable server. */
export function durableControllerIds(
	collectionId: string,
	serverHandle: string,
	spec: JupyterKernelSpecInfo,
	extensionId: string = THIS_EXTENSION_ID
): string[] {
	const suffixes = kernelIdSuffixes(spec);
	const extensionIds = [...new Set([extensionId, 'unknown'])];
	const ids: string[] = [];
	for (const id of extensionIds) {
		const remoteUri = durableRemoteServerUri(collectionId, serverHandle, id);
		for (const suffix of suffixes) {
			ids.push(`${remoteUri}${suffix}`, `${sha256Hex(remoteUri)}${suffix}`);
		}
	}
	return [...new Set(ids)];
}
