export interface CellSummary {
    isMarkup: boolean;
    text: string;
}

export interface CellRange {
    /** Inclusive start cell index. */
    start: number;
    /** Exclusive end cell index. */
    end: number;
}

export interface HeadingInfo {
    level: number;
    text: string;
}

export interface SectionMovePlan {
    /** Inclusive start index of the slice to replace. */
    replaceStart: number;
    /** Exclusive end index of the slice to replace. */
    replaceEnd: number;
    /** Original cell indices in their new order for [replaceStart, replaceEnd). */
    reorderedIndices: number[];
    /** New selection range [start, end) for the moved section. */
    newSelection: CellRange;
}

export type SectionMoveBlocked = {
    reason: 'at-top' | 'at-parent-top' | 'at-bottom' | 'at-parent-bottom';
};

export type SectionMoveToBlocked = {
    reason: 'noop' | 'invalid-index' | 'invalid-section';
};

export interface NotebookHeadingRef {
    cellIndex: number;
    level: number;
    text: string;
}

export type OutlineDropTarget =
    | { type: 'root' }
    | { type: 'heading'; cellIndex: number }
    | { type: 'cell'; cellIndex: number }
    | { type: 'reject' };

export type OutlineDropResolution =
    | { insertBeforeIndex: number }
    | { noop: true }
    | { reject: true; reason: string };

const HEADING_LINE_REGEX = /^(#{1,6})\s+(.+?)(?:\s*#+\s*)?$/;

/**
 * Parse the first markdown ATX heading from a cell, if it is a markup cell.
 */
export function parseCellHeading(cell: CellSummary): HeadingInfo | undefined {
    if (!cell.isMarkup) {
        return undefined;
    }
    const lines = cell.text.split(/\r?\n/);
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
            continue;
        }
        const match = HEADING_LINE_REGEX.exec(trimmed);
        if (match) {
            const text = match[2].replace(/\s*#+\s*$/, '').trim();
            if (text.length > 0) {
                return {
                    level: match[1].length,
                    text,
                };
            }
        }
    }
    return undefined;
}

/**
 * Count ATX headings in a markup cell. Used to refuse cell-block moves that
 * cannot split a multi-heading markdown cell.
 */
export function countCellHeadings(cell: CellSummary): number {
    if (!cell.isMarkup) {
        return 0;
    }
    let count = 0;
    for (const line of cell.text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) {
            continue;
        }
        const match = HEADING_LINE_REGEX.exec(trimmed);
        if (!match) {
            continue;
        }
        const text = match[2].replace(/\s*#+\s*$/, '').trim();
        if (text.length > 0) {
            count++;
        }
    }
    return count;
}

/** Flat list of notebook headings in document order (first heading per cell). */
export function listNotebookHeadings(cells: readonly CellSummary[]): NotebookHeadingRef[] {
    const headings: NotebookHeadingRef[] = [];
    for (let i = 0; i < cells.length; i++) {
        const heading = parseCellHeading(cells[i]);
        if (heading) {
            headings.push({ cellIndex: i, level: heading.level, text: heading.text });
        }
    }
    return headings;
}

/**
 * Compute the full section range [start, end) containing `cellIndex`.
 * - If `cellIndex` is a heading of level L, includes it and all following cells
 *   until the next heading of level <= L (or end of notebook).
 * - If `cellIndex` is not a heading, walks backwards to the nearest enclosing
 *   heading and returns that heading's full section.
 * - If no preceding heading exists (preamble), returns [0, firstHeadingIndex).
 */
export function getSectionRangeAt(cells: readonly CellSummary[], cellIndex: number): CellRange | undefined {
    if (cellIndex < 0 || cellIndex >= cells.length) {
        return undefined;
    }

    let sectionStart = -1;
    let sectionLevel = Infinity;

    const directHeading = parseCellHeading(cells[cellIndex]);
    if (directHeading) {
        sectionStart = cellIndex;
        sectionLevel = directHeading.level;
    } else {
        for (let i = cellIndex - 1; i >= 0; i--) {
            const heading = parseCellHeading(cells[i]);
            if (heading) {
                sectionStart = i;
                sectionLevel = heading.level;
                break;
            }
        }
        if (sectionStart === -1) {
            // Preamble before the first heading
            let end = cells.length;
            for (let i = 0; i < cells.length; i++) {
                if (parseCellHeading(cells[i])) {
                    end = i;
                    break;
                }
            }
            return { start: 0, end };
        }
    }

    let sectionEnd = cells.length;
    for (let i = sectionStart + 1; i < cells.length; i++) {
        const heading = parseCellHeading(cells[i]);
        if (heading && heading.level <= sectionLevel) {
            sectionEnd = i;
            break;
        }
    }

    return { start: sectionStart, end: sectionEnd };
}

/**
 * Sort and coalesce overlapping or adjacent cell ranges.
 */
export function mergeRanges(ranges: readonly CellRange[]): CellRange[] {
    const nonEmpty = ranges
        .filter(r => r.end > r.start)
        .map(r => ({ start: r.start, end: r.end }))
        .sort((a, b) => a.start - b.start || a.end - b.end);

    if (nonEmpty.length === 0) {
        return [];
    }

    const merged: CellRange[] = [nonEmpty[0]];
    for (let i = 1; i < nonEmpty.length; i++) {
        const current = nonEmpty[i];
        const last = merged[merged.length - 1];
        if (current.start <= last.end) {
            last.end = Math.max(last.end, current.end);
        } else {
            merged.push(current);
        }
    }
    return merged;
}

/**
 * Expand one or more notebook selection ranges so every touched section
 * is included in full.
 */
export function expandSelectionToSections(
    cells: readonly CellSummary[],
    selections: readonly CellRange[]
): CellRange[] {
    if (cells.length === 0 || selections.length === 0) {
        return [];
    }

    const sectionRanges: CellRange[] = [];
    for (const sel of selections) {
        const start = Math.max(0, sel.start);
        const end = Math.min(cells.length, Math.max(start + 1, sel.end));
        for (let i = start; i < end; i++) {
            const range = getSectionRangeAt(cells, i);
            if (range) {
                sectionRanges.push(range);
                // Skip ahead to the end of this section to avoid redundant lookups
                i = Math.max(i, range.end - 1);
            }
        }
    }

    return mergeRanges(sectionRanges);
}

/**
 * Resolve a single contiguous section range from the current selections.
 * Returns `undefined` if there is no valid selection, or `{ nonContiguous: true }`
 * if the expanded selection spans multiple disjoint sections.
 */
export function resolveContiguousSectionRange(
    cells: readonly CellSummary[],
    selections: readonly CellRange[]
): { range: CellRange } | { nonContiguous: true } | undefined {
    const expanded = expandSelectionToSections(cells, selections);
    if (expanded.length === 0) {
        return undefined;
    }
    if (expanded.length > 1) {
        return { nonContiguous: true };
    }
    return { range: expanded[0] };
}

/**
 * Compute an atomic reorder plan to move `section` up before the previous
 * sibling (or same/higher-level) section.
 */
export function computeMoveSectionUp(
    cells: readonly CellSummary[],
    section: CellRange
): SectionMovePlan | SectionMoveBlocked {
    const { start: secStart, end: secEnd } = section;
    if (secStart <= 0) {
        return { reason: 'at-top' };
    }

    const secHeading = parseCellHeading(cells[secStart]);
    const secLevel = secHeading ? secHeading.level : Infinity;

    let prevStart = 0;
    for (let i = secStart - 1; i >= 0; i--) {
        const heading = parseCellHeading(cells[i]);
        if (heading) {
            if (heading.level < secLevel) {
                return { reason: 'at-parent-top' };
            }
            if (heading.level <= secLevel) {
                prevStart = i;
                break;
            }
        }
    }

    const reorderedIndices: number[] = [];
    for (let i = secStart; i < secEnd; i++) {
        reorderedIndices.push(i);
    }
    for (let i = prevStart; i < secStart; i++) {
        reorderedIndices.push(i);
    }

    return {
        replaceStart: prevStart,
        replaceEnd: secEnd,
        reorderedIndices,
        newSelection: {
            start: prevStart,
            end: prevStart + (secEnd - secStart),
        },
    };
}

/**
 * Compute an atomic reorder plan to move `section` down after the next
 * sibling (or same-level) section.
 */
export function computeMoveSectionDown(
    cells: readonly CellSummary[],
    section: CellRange
): SectionMovePlan | SectionMoveBlocked {
    const { start: secStart, end: secEnd } = section;
    if (secEnd >= cells.length) {
        return { reason: 'at-bottom' };
    }

    const secHeading = parseCellHeading(cells[secStart]);
    const secLevel = secHeading ? secHeading.level : Infinity;
    const nextHeading = parseCellHeading(cells[secEnd]);

    if (secHeading && nextHeading && nextHeading.level < secLevel) {
        return { reason: 'at-parent-bottom' };
    }

    const nextLevel = nextHeading ? nextHeading.level : Infinity;
    let nextEnd = cells.length;
    for (let i = secEnd + 1; i < cells.length; i++) {
        const heading = parseCellHeading(cells[i]);
        if (heading && heading.level <= nextLevel) {
            nextEnd = i;
            break;
        }
    }

    const reorderedIndices: number[] = [];
    for (let i = secEnd; i < nextEnd; i++) {
        reorderedIndices.push(i);
    }
    for (let i = secStart; i < secEnd; i++) {
        reorderedIndices.push(i);
    }

    const secLen = secEnd - secStart;
    return {
        replaceStart: secStart,
        replaceEnd: nextEnd,
        reorderedIndices,
        newSelection: {
            start: nextEnd - secLen,
            end: nextEnd,
        },
    };
}

/**
 * Compute an atomic reorder plan that inserts `section` immediately before
 * `insertBeforeIndex` (or at the notebook end when equal to `cells.length`).
 */
export function computeMoveSectionTo(
    cells: readonly CellSummary[],
    section: CellRange,
    insertBeforeIndex: number
): SectionMovePlan | SectionMoveToBlocked {
    const { start: secStart, end: secEnd } = section;
    if (
        secStart < 0 ||
        secEnd > cells.length ||
        secEnd <= secStart
    ) {
        return { reason: 'invalid-section' };
    }
    if (
        !Number.isInteger(insertBeforeIndex) ||
        insertBeforeIndex < 0 ||
        insertBeforeIndex > cells.length
    ) {
        return { reason: 'invalid-index' };
    }
    // Already in place, or the insert point is inside the section body.
    if (insertBeforeIndex >= secStart && insertBeforeIndex <= secEnd) {
        return { reason: 'noop' };
    }

    const secLen = secEnd - secStart;

    if (insertBeforeIndex < secStart) {
        const reorderedIndices: number[] = [];
        for (let i = secStart; i < secEnd; i++) {
            reorderedIndices.push(i);
        }
        for (let i = insertBeforeIndex; i < secStart; i++) {
            reorderedIndices.push(i);
        }
        return {
            replaceStart: insertBeforeIndex,
            replaceEnd: secEnd,
            reorderedIndices,
            newSelection: {
                start: insertBeforeIndex,
                end: insertBeforeIndex + secLen,
            },
        };
    }

    const reorderedIndices: number[] = [];
    for (let i = secEnd; i < insertBeforeIndex; i++) {
        reorderedIndices.push(i);
    }
    for (let i = secStart; i < secEnd; i++) {
        reorderedIndices.push(i);
    }
    return {
        replaceStart: secStart,
        replaceEnd: insertBeforeIndex,
        reorderedIndices,
        newSelection: {
            start: insertBeforeIndex - secLen,
            end: insertBeforeIndex,
        },
    };
}

function headingAt(
    headings: readonly NotebookHeadingRef[],
    cellIndex: number
): NotebookHeadingRef | undefined {
    return headings.find(h => h.cellIndex === cellIndex);
}

function enclosingHeading(
    headings: readonly NotebookHeadingRef[],
    cellIndex: number
): NotebookHeadingRef | undefined {
    let found: NotebookHeadingRef | undefined;
    for (const heading of headings) {
        if (heading.cellIndex <= cellIndex) {
            found = heading;
        } else {
            break;
        }
    }
    return found;
}

/**
 * Walk from a deeper drop target up to a heading whose level is <= draggedLevel.
 */
function resolveEffectiveDropHeading(
    headings: readonly NotebookHeadingRef[],
    target: NotebookHeadingRef,
    draggedLevel: number
): NotebookHeadingRef | undefined {
    if (target.level <= draggedLevel) {
        return target;
    }
    for (let i = headings.length - 1; i >= 0; i--) {
        const heading = headings[i];
        if (heading.cellIndex >= target.cellIndex) {
            continue;
        }
        if (heading.level <= draggedLevel) {
            return heading;
        }
    }
    return undefined;
}

/**
 * Map an outline drop onto a notebook insert-before index.
 * Same-level targets insert before that heading; higher-level (parent)
 * targets append at the end of the parent section; deeper targets walk up.
 */
export function resolveOutlineDropInsertIndex(
    cells: readonly CellSummary[],
    dragged: { cellIndex: number; section?: CellRange },
    target: OutlineDropTarget
): OutlineDropResolution {
    if (target.type === 'reject') {
        return { reject: true, reason: 'Drop target is not a movable outline heading.' };
    }

    const draggedHeading = parseCellHeading(cells[dragged.cellIndex] ?? { isMarkup: false, text: '' });
    if (!draggedHeading) {
        return { reject: true, reason: 'Drag source is not a heading cell.' };
    }
    if (countCellHeadings(cells[dragged.cellIndex]) > 1) {
        return { reject: true, reason: 'Cannot move a markdown cell that contains multiple headings.' };
    }

    const draggedSection = dragged.section ?? getSectionRangeAt(cells, dragged.cellIndex);
    if (!draggedSection) {
        return { reject: true, reason: 'Could not resolve the dragged section.' };
    }

    if (target.type === 'root') {
        if (draggedSection.end === cells.length) {
            return { noop: true };
        }
        return { insertBeforeIndex: cells.length };
    }

    const headings = listNotebookHeadings(cells);
    let targetHeading: NotebookHeadingRef | undefined;
    if (target.type === 'heading') {
        targetHeading = headingAt(headings, target.cellIndex);
        if (!targetHeading) {
            return { reject: true, reason: 'Drop target is not a heading.' };
        }
    } else {
        targetHeading = enclosingHeading(headings, target.cellIndex);
        if (!targetHeading) {
            return { reject: true, reason: 'Drop target is not inside a heading section.' };
        }
    }

    if (
        targetHeading.cellIndex >= draggedSection.start &&
        targetHeading.cellIndex < draggedSection.end
    ) {
        return { reject: true, reason: 'Cannot drop a section onto itself or a nested heading.' };
    }

    const effective = resolveEffectiveDropHeading(headings, targetHeading, draggedHeading.level);
    if (!effective) {
        return { reject: true, reason: 'Could not resolve a parent heading for this drop.' };
    }

    if (
        effective.cellIndex >= draggedSection.start &&
        effective.cellIndex < draggedSection.end
    ) {
        return { reject: true, reason: 'Cannot drop a section onto itself or a nested heading.' };
    }

    let insertBeforeIndex: number;
    if (effective.level === draggedHeading.level) {
        insertBeforeIndex = effective.cellIndex;
    } else if (effective.level < draggedHeading.level) {
        const parentSection = getSectionRangeAt(cells, effective.cellIndex);
        if (!parentSection) {
            return { reject: true, reason: 'Could not resolve the parent section.' };
        }
        insertBeforeIndex = parentSection.end;
    } else {
        return { reject: true, reason: 'Drop target level could not be resolved.' };
    }

    const plan = computeMoveSectionTo(cells, draggedSection, insertBeforeIndex);
    if ('reason' in plan) {
        if (plan.reason === 'noop') {
            return { noop: true };
        }
        return { reject: true, reason: 'Drop would not produce a valid section move.' };
    }
    return { insertBeforeIndex };
}
