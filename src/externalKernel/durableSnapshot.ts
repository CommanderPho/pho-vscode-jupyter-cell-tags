import { JupyterSessionInfo, notebookMatchesServerSession } from './durableSessionMatch';

export type DurableServerKernelInfo = {
	id: string;
	name?: string;
	execution_state?: string;
};

export type DurableServerHealth = 'unknown' | 'up' | 'down';

export type DurableServerState = 'none' | 'starting' | 'up' | 'down';
export type DurableNotebookState =
	| 'none'
	| 'no-kernel'
	| 'local-kernel'
	| 'attaching'
	| 'durable-connecting'
	| 'durable-ready';
export type DurableUiState = 'red' | 'yellow' | 'green';

export interface DurableRuntimeServerObservation {
	id: string;
	baseUrl: string;
	port: number;
	managed: boolean;
	label: string;
	pid?: number;
	health: DurableServerHealth;
}

export interface DurableRuntimeObservation {
	servers: DurableRuntimeServerObservation[];
	managedServerId?: string;
	starting: boolean;
	notebook?: {
		uri: string;
		fsPath: string;
		notebookType: string;
		hasBeenRun: boolean;
	};
	kernel?: {
		language?: string;
		status: string;
	};
	sessions: JupyterSessionInfo[];
	serverKernels: DurableServerKernelInfo[];
	sessionError?: string;
	attaching: boolean;
	serverRoots: string[];
}

export interface DurableRuntimeSnapshot {
	server: {
		state: DurableServerState;
		url?: string;
		managed: boolean;
		port?: number;
		label?: string;
		health?: DurableServerHealth;
		pid?: number;
		id?: string;
	};
	notebook: {
		uri?: string;
		path?: string;
		state: DurableNotebookState;
		hasBeenRun: boolean;
	};
	kernel: {
		present: boolean;
		language?: string;
		status?: string;
	};
	session: {
		matched: boolean;
		sessionId?: string;
		kernelId?: string;
		kernelAlive: boolean;
		mismatchReason?: string;
	};
	ui: DurableUiState;
	menu: {
		hasNotebook: boolean;
		canMakeRobust: boolean;
		hasManagedServer: boolean;
		managedHealthy: boolean;
		hasAnyServer: boolean;
		start: boolean;
		restart: boolean;
		stop: boolean;
		copy: boolean;
		select: boolean;
	};
	attaching: boolean;
	durableReady: boolean;
}

const CONNECTING_KERNEL_STATUSES = new Set([
	'starting',
	'unknown',
	'restarting',
	'autorestarting',
	'terminating',
	'dead',
]);

export function kernelStatusIsSettled(status: string | undefined): boolean {
	return !!status && !CONNECTING_KERNEL_STATUSES.has(status);
}

export function findMatchingDurableSession(
	notebookFsPath: string,
	sessions: JupyterSessionInfo[],
	serverRoots: string[]
): JupyterSessionInfo | undefined {
	return sessions.find((session) => notebookMatchesServerSession(notebookFsPath, session, serverRoots));
}

export function sessionKernelIsAlive(
	session: JupyterSessionInfo | undefined,
	serverKernels: DurableServerKernelInfo[]
): boolean {
	if (!session) {
		return false;
	}
	const kernelId = session.kernel?.id;
	if (!kernelId) {
		return serverKernels.length > 0;
	}
	return serverKernels.some((kernel) => kernel.id === kernelId);
}

function primaryServer(
	observation: DurableRuntimeObservation
): DurableRuntimeServerObservation | undefined {
	if (observation.managedServerId) {
		const managed = observation.servers.find((server) => server.id === observation.managedServerId);
		if (managed) {
			return managed;
		}
	}
	return observation.servers[0];
}

function serverState(observation: DurableRuntimeObservation): DurableServerState {
	if (observation.starting) {
		return 'starting';
	}
	const primary = primaryServer(observation);
	if (!primary) {
		return 'none';
	}
	return primary.health === 'up' ? 'up' : 'down';
}

function pythonKernel(language: string | undefined): boolean {
	return !language || language.toLowerCase() === 'python';
}

/** Derive toolbar, menu, and attach state from one observation. */
export function deriveDurableSnapshot(observation: DurableRuntimeObservation): DurableRuntimeSnapshot {
	const primary = primaryServer(observation);
	const state = serverState(observation);
	const notebook = observation.notebook;
	const hasNotebook = notebook?.notebookType === 'jupyter-notebook';
	const kernelPresent = !!observation.kernel;
	const kernelStatus = observation.kernel?.status;
	const matchedSession =
		hasNotebook && notebook
			? findMatchingDurableSession(notebook.fsPath, observation.sessions, observation.serverRoots)
			: undefined;
	const sessionMatched = !!matchedSession;
	const kernelAlive = sessionKernelIsAlive(matchedSession, observation.serverKernels);

	let mismatchReason: string | undefined;
	if (observation.sessionError) {
		mismatchReason = observation.sessionError;
	} else if (hasNotebook && state === 'up' && !sessionMatched) {
		mismatchReason = observation.sessions.length
			? 'no durable session matches this notebook'
			: 'durable server has no sessions';
	} else if (sessionMatched && !kernelAlive) {
		mismatchReason = 'durable session kernel is not running on the server';
	} else if (sessionMatched && !kernelPresent) {
		mismatchReason = 'notebook has no live Jupyter kernel';
	} else if (sessionMatched && !kernelStatusIsSettled(kernelStatus)) {
		mismatchReason = `notebook kernel status=${kernelStatus ?? 'missing'}`;
	}

	const durableReady =
		state === 'up' &&
		kernelPresent &&
		kernelStatusIsSettled(kernelStatus) &&
		sessionMatched &&
		kernelAlive;

	let notebookState: DurableNotebookState = 'none';
	if (hasNotebook) {
		if (durableReady) {
			notebookState = 'durable-ready';
		} else if (observation.attaching) {
			notebookState = 'attaching';
		} else if (sessionMatched) {
			notebookState = 'durable-connecting';
		} else if (kernelPresent) {
			notebookState = 'local-kernel';
		} else {
			notebookState = 'no-kernel';
		}
	}

	const ui: DurableUiState =
		durableReady ? 'green' : state === 'up' || state === 'starting' ? 'yellow' : 'red';
	const hasManagedServer = !!observation.managedServerId;
	const managedHealthy =
		hasManagedServer &&
		observation.servers.some(
			(server) => server.id === observation.managedServerId && server.health === 'up'
		);
	const canMakeRobust =
		hasNotebook && notebookState === 'local-kernel' && pythonKernel(observation.kernel?.language);

	return {
		server: {
			state,
			url: primary?.baseUrl,
			managed: !!primary?.managed,
			port: primary?.port,
			label: primary?.label,
			health: primary?.health,
			pid: primary?.pid,
			id: primary?.id,
		},
		notebook: {
			uri: notebook?.uri,
			path: notebook?.fsPath,
			state: notebookState,
			hasBeenRun: !!notebook?.hasBeenRun,
		},
		kernel: {
			present: kernelPresent,
			language: observation.kernel?.language,
			status: kernelStatus,
		},
		session: {
			matched: sessionMatched,
			sessionId: matchedSession?.id,
			kernelId: matchedSession?.kernel?.id,
			kernelAlive,
			mismatchReason,
		},
		ui,
		menu: {
			hasNotebook,
			canMakeRobust,
			hasManagedServer,
			managedHealthy,
			hasAnyServer: observation.servers.length > 0,
			start: !hasManagedServer,
			restart: hasManagedServer && !managedHealthy,
			stop: hasManagedServer,
			copy: observation.servers.length > 0,
			select: hasNotebook,
		},
		attaching: observation.attaching,
		durableReady,
	};
}

export function formatDurableSnapshot(snapshot: DurableRuntimeSnapshot): string {
	const session = snapshot.session.matched
		? `session=${snapshot.session.sessionId ?? '?'} kernel=${snapshot.session.kernelId ?? '?'} alive=${snapshot.session.kernelAlive}`
		: `session=none${snapshot.session.mismatchReason ? ` (${snapshot.session.mismatchReason})` : ''}`;
	return [
		`server=${snapshot.server.state}${snapshot.server.url ? ` ${snapshot.server.url}` : ''}`,
		`notebook=${snapshot.notebook.state}`,
		`kernel=${snapshot.kernel.present ? snapshot.kernel.status ?? 'present' : 'none'}`,
		session,
		`ui=${snapshot.ui}`,
		`makeRobust=${snapshot.menu.canMakeRobust}`,
	].join(' ');
}

export function emptyDurableObservation(): DurableRuntimeObservation {
	return {
		servers: [],
		starting: false,
		sessions: [],
		serverKernels: [],
		attaching: false,
		serverRoots: [],
	};
}
