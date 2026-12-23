/** Gap after a cell finishes in which the next start still counts as the same batch. */
export const FOLLOW_SEQUENTIAL_GAP_MS = 2000;

export interface FollowSessionState {
	explicitMultiCell: boolean;
	sessionActive: boolean;
	running: Set<string>;
	lastFinishedAt: number | undefined;
}

export function createFollowSessionState(): FollowSessionState {
	return {
		explicitMultiCell: false,
		sessionActive: false,
		running: new Set<string>(),
		lastFinishedAt: undefined,
	};
}

/** Mark a known multi-cell command (Run Tag / Run Group with 2+ cells). */
export function markExplicitMultiCellRun(state: FollowSessionState): void {
	state.explicitMultiCell = true;
	state.sessionActive = true;
}

/**
 * Record a cell start. Returns whether the viewport should follow this cell.
 * Isolated single-cell starts stay unfollowed until a second cell proves a batch.
 */
export function onCellStarted(state: FollowSessionState, cellId: string, now: number): boolean {
	const overlapping = [...state.running].some((id) => id !== cellId);
	const sequential =
		state.lastFinishedAt !== undefined && now - state.lastFinishedAt <= FOLLOW_SEQUENTIAL_GAP_MS;

	if (state.explicitMultiCell || state.sessionActive || overlapping || sequential) {
		state.sessionActive = true;
	}

	state.running.add(cellId);
	return state.sessionActive;
}

export function onCellFinished(state: FollowSessionState, cellId: string, now: number): void {
	state.running.delete(cellId);
	state.lastFinishedAt = now;
}

/**
 * End the batch after the sequential gap with nothing running.
 * Returns true when a session was cleared.
 */
export function endIdleSession(state: FollowSessionState, now: number): boolean {
	if (state.running.size > 0) {
		return false;
	}
	if (state.lastFinishedAt === undefined) {
		return false;
	}
	if (now - state.lastFinishedAt < FOLLOW_SEQUENTIAL_GAP_MS) {
		return false;
	}

	const hadSession = state.sessionActive || state.explicitMultiCell;
	state.sessionActive = false;
	state.explicitMultiCell = false;
	state.lastFinishedAt = undefined;
	return hadSession;
}

export function resetFollowSession(state: FollowSessionState): void {
	state.explicitMultiCell = false;
	state.sessionActive = false;
	state.running.clear();
	state.lastFinishedAt = undefined;
}
