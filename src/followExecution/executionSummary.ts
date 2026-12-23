/** Public-API snapshot of a notebook cell execution. */
export interface ExecutionSummaryLike {
	executionOrder?: number;
	success?: boolean;
	timing?: {
		startTime?: number;
		endTime?: number;
	};
}

/**
 * True when `next` shows a new run compared with the last snapshot.
 * Fast cells may publish startTime and endTime in the same update.
 */
export function didExecutionStart(
	previous: ExecutionSummaryLike | undefined,
	next: ExecutionSummaryLike | undefined
): boolean {
	if (!next) {
		return false;
	}

	const nextStart = next.timing?.startTime;
	const previousStart = previous?.timing?.startTime;
	if (nextStart !== undefined && nextStart !== previousStart) {
		return true;
	}

	const nextOrder = next.executionOrder;
	const previousOrder = previous?.executionOrder;
	if (
		nextOrder !== undefined &&
		nextOrder !== previousOrder &&
		next.success === undefined &&
		next.timing?.endTime === undefined
	) {
		return true;
	}

	return false;
}

/** True when `next` shows that the current run has finished. */
export function didExecutionFinish(
	previous: ExecutionSummaryLike | undefined,
	next: ExecutionSummaryLike | undefined
): boolean {
	if (!next) {
		return false;
	}

	const nextEnd = next.timing?.endTime;
	const previousEnd = previous?.timing?.endTime;
	if (nextEnd !== undefined && nextEnd !== previousEnd) {
		return true;
	}

	return next.success !== undefined && next.success !== previous?.success;
}

export function isFailedSummary(summary: ExecutionSummaryLike | undefined): boolean {
	return summary?.success === false;
}

export function isExecutionInFlight(summary: ExecutionSummaryLike | undefined): boolean {
	if (!summary) {
		return false;
	}
	if (summary.timing?.endTime !== undefined || summary.success !== undefined) {
		return false;
	}
	return summary.timing?.startTime !== undefined || summary.executionOrder !== undefined;
}
