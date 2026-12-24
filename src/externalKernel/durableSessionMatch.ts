import * as path from 'path';

export type JupyterSessionInfo = {
	id?: string;
	path?: string;
	notebook?: { path?: string };
	kernel?: { id?: string; name?: string };
};

function normalizeFsPath(value: string): string {
	const normalized = path.normalize(value).replace(/[\\/]+/g, '/');
	return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function sessionRelativePath(session: JupyterSessionInfo): string | undefined {
	const raw = session.path || session.notebook?.path;
	if (!raw) {
		return undefined;
	}
	return raw.replace(/\\/g, '/');
}

/** True when a durable-server session path refers to this notebook file. */
export function notebookMatchesServerSession(
	notebookFsPath: string,
	session: JupyterSessionInfo,
	serverRoots: string[]
): boolean {
	const relative = sessionRelativePath(session);
	if (!relative) {
		return false;
	}

	const notebook = normalizeFsPath(notebookFsPath);
	const sessionPath = normalizeFsPath(relative);
	if (notebook === sessionPath || notebook.endsWith('/' + sessionPath)) {
		return true;
	}

	for (const root of serverRoots) {
		if (!root) {
			continue;
		}
		const joined = normalizeFsPath(path.join(root, relative));
		if (notebook === joined) {
			return true;
		}
	}
	return false;
}

/** Path of this notebook relative to the durable server cwd, using forward slashes. */
export function notebookServerRelativePath(notebookFsPath: string, serverRoots: string[]): string {
	const notebook = normalizeFsPath(notebookFsPath);
	for (const root of serverRoots) {
		if (!root) {
			continue;
		}
		const normalizedRoot = normalizeFsPath(root).replace(/\/+$/, '');
		if (notebook === normalizedRoot) {
			return '';
		}
		if (notebook.startsWith(normalizedRoot + '/')) {
			return path.relative(root, notebookFsPath).replace(/\\/g, '/');
		}
	}
	return notebookFsPath.replace(/\\/g, '/').split('/').pop() || notebookFsPath;
}

export function notebookHasDurableServerSession(
	notebookFsPath: string,
	sessions: JupyterSessionInfo[],
	serverRoots: string[]
): boolean {
	return sessions.some((session) => notebookMatchesServerSession(notebookFsPath, session, serverRoots));
}
