export type DurableStatusMenuAction =
	| 'robust'
	| 'start'
	| 'connect'
	| 'stop'
	| 'copy'
	| 'log'
	| 'select';

export interface DurableStatusMenuState {
	hasNotebook: boolean;
	canMakeRobust: boolean;
	hasManagedServer: boolean;
	/** True when the managed server last probed as up. */
	managedHealthy: boolean;
	hasAnyServer: boolean;
}

export function durableStatusMenuStateFromSnapshot(snapshot: {
	menu: DurableStatusMenuState;
}): DurableStatusMenuState {
	return {
		hasNotebook: snapshot.menu.hasNotebook,
		canMakeRobust: snapshot.menu.canMakeRobust,
		hasManagedServer: snapshot.menu.hasManagedServer,
		managedHealthy: snapshot.menu.managedHealthy,
		hasAnyServer: snapshot.menu.hasAnyServer,
	};
}

export interface DurableStatusMenuItem {
	label: string;
	action: DurableStatusMenuAction;
	description?: string;
}

/** True when Start/Restart should be offered for the managed durable server. */
export function durableManagedServerNeedsStart(state: {
	hasManagedServer: boolean;
	managedHealthy: boolean;
}): boolean {
	return !state.hasManagedServer || !state.managedHealthy;
}

/**
 * Build the Durable Jupyter QuickPick from the current server and notebook state.
 * Start, Stop, Copy URL, Make Kernel Robust, and Select Kernel appear only when
 * they apply.
 */
export function buildDurableStatusMenuItems(
	state: DurableStatusMenuState
): DurableStatusMenuItem[] {
	const items: DurableStatusMenuItem[] = [];

	if (state.hasNotebook && state.canMakeRobust) {
		items.push({ label: '$(shield) Make Kernel Robust', action: 'robust' });
	}

	if (durableManagedServerNeedsStart(state)) {
		items.push({
			label: state.hasManagedServer
				? '$(play) Restart Durable Server'
				: '$(play) Start Durable Server',
			action: 'start',
			description: state.hasManagedServer ? 'Managed server is not responding' : undefined,
		});
	}

	items.push({ label: '$(plug) Connect to Existing URL…', action: 'connect' });

	if (state.hasManagedServer) {
		items.push({ label: '$(debug-stop) Stop Managed Server', action: 'stop' });
	}

	if (state.hasAnyServer) {
		items.push({ label: '$(copy) Copy Server URL', action: 'copy' });
	}

	items.push({ label: '$(output) Show Log', action: 'log' });

	if (state.hasNotebook) {
		items.push({ label: '$(vm) Select Kernel…', action: 'select' });
	}

	return items;
}
