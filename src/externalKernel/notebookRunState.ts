export type NotebookRunCell = {
	executionOrder?: number | null;
	outputCount: number;
};

/** True when any cell in the notebook has already been executed. */
export function notebookHasBeenRun(cells: NotebookRunCell[]): boolean {
	return cells.some(
		(cell) =>
			(typeof cell.executionOrder === 'number' && cell.executionOrder >= 0) || cell.outputCount > 0
	);
}
