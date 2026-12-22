import * as vscode from 'vscode';
import {
    applySectionMovePlan,
    notebookToSummaries,
    resolveWritableNotebookEditor,
} from '../cellHeadings/commands';
import {
    CellRange,
    computeMoveSectionTo,
    countCellHeadings,
    getSectionRangeAt,
    mergeRanges,
    parseCellHeading,
    resolveOutlineDropInsertIndex,
    OutlineDropTarget,
} from '../cellHeadings/sectionUtils';
import { log } from '../util/logging';
import { INotebookOutlineTreeDataProvider } from './INotebookOutlineTreeDataProvider';
import {
    ExecutedCellLineItem,
    NotebookTreeItem,
    OutlineItem,
    OutlineSettingsItem,
} from './models';

export const OUTLINE_TREE_MIME = 'application/vnd.code.tree.custom-notebook-outline';

export interface OutlineDragPayload {
    notebookUri: string;
    cellCount: number;
    draggedCellIndex: number;
    headingLevel: number;
    headingText: string;
    section: CellRange;
}

function isOutlineItem(item: NotebookTreeItem): item is OutlineItem {
    return item instanceof OutlineItem;
}

function headingIdentityMatches(
    notebook: vscode.NotebookDocument,
    payload: OutlineDragPayload
): boolean {
    if (notebook.uri.toString() !== payload.notebookUri) {
        return false;
    }
    if (notebook.cellCount !== payload.cellCount) {
        return false;
    }
    if (
        payload.section.start !== payload.draggedCellIndex ||
        payload.section.start < 0 ||
        payload.section.end > notebook.cellCount ||
        payload.section.end <= payload.section.start
    ) {
        return false;
    }
    const summaries = notebookToSummaries(notebook);
    const heading = parseCellHeading(summaries[payload.draggedCellIndex]);
    return !!heading && heading.level === payload.headingLevel && heading.text === payload.headingText;
}

/**
 * Resolve the dragged outline rows into one contiguous section range.
 * Non-contiguous multi-select falls back to the last heading in the drag.
 */
export function resolveDraggedSection(
    summaries: ReturnType<typeof notebookToSummaries>,
    outlineItems: readonly OutlineItem[]
): { dragged: OutlineItem; section: CellRange } | undefined {
    if (outlineItems.length === 0) {
        return undefined;
    }

    const ranges: CellRange[] = [];
    for (const item of outlineItems) {
        if (countCellHeadings(summaries[item.cellIndex] ?? { isMarkup: false, text: '' }) > 1) {
            return undefined;
        }
        const range = getSectionRangeAt(summaries, item.cellIndex);
        if (!range) {
            return undefined;
        }
        ranges.push(range);
    }

    const merged = mergeRanges(ranges);
    if (merged.length === 1) {
        const section = merged[0];
        const dragged = outlineItems.find(item => item.cellIndex === section.start) ?? outlineItems[0];
        if (!parseCellHeading(summaries[section.start] ?? { isMarkup: false, text: '' })) {
            return undefined;
        }
        return { dragged, section };
    }

    const focused = outlineItems[outlineItems.length - 1];
    const section = getSectionRangeAt(summaries, focused.cellIndex);
    if (!section) {
        return undefined;
    }
    return { dragged: focused, section };
}

export function dropTargetFromTreeItem(
    target: NotebookTreeItem | undefined,
    provider: INotebookOutlineTreeDataProvider
): OutlineDropTarget {
    if (!target) {
        return { type: 'root' };
    }
    if (target instanceof OutlineSettingsItem) {
        return { type: 'reject' };
    }
    if (target instanceof OutlineItem) {
        return { type: 'heading', cellIndex: target.cellIndex };
    }
    if (target instanceof ExecutedCellLineItem) {
        const enclosing = provider.findDeepestHeadingForCell(target.cellIndex);
        if (!enclosing) {
            return { type: 'cell', cellIndex: target.cellIndex };
        }
        return { type: 'heading', cellIndex: enclosing.cellIndex };
    }
    return { type: 'reject' };
}

/**
 * Drag-and-drop controller that moves whole notebook sections from the outline.
 */
export class OutlineDragAndDropController implements vscode.TreeDragAndDropController<NotebookTreeItem> {
    readonly dropMimeTypes = [OUTLINE_TREE_MIME];
    readonly dragMimeTypes = [OUTLINE_TREE_MIME];

    private activePayload: OutlineDragPayload | undefined;

    private treeView: vscode.TreeView<NotebookTreeItem> | undefined;

    constructor(
        private readonly provider: INotebookOutlineTreeDataProvider
    ) {}

    setTreeView(treeView: vscode.TreeView<NotebookTreeItem>): void {
        this.treeView = treeView;
    }

    handleDrag(
        source: readonly NotebookTreeItem[],
        dataTransfer: vscode.DataTransfer,
        _token: vscode.CancellationToken
    ): void {
        this.activePayload = undefined;
        if (this.provider.getFilter()) {
            return;
        }

        const editor = resolveWritableNotebookEditor();
        if (!editor) {
            return;
        }

        const outlineItems = source.filter(isOutlineItem);
        const summaries = notebookToSummaries(editor.notebook);
        if (outlineItems.some(item => this.provider.countHeadingsInCell(item.cellIndex) > 1
            || countCellHeadings(summaries[item.cellIndex] ?? { isMarkup: false, text: '' }) > 1)) {
            void vscode.window.showInformationMessage(
                'Cannot drag a markdown cell that contains multiple headings.'
            );
            return;
        }
        const resolved = resolveDraggedSection(summaries, outlineItems);
        if (!resolved) {
            return;
        }

        const heading = parseCellHeading(summaries[resolved.section.start]);
        if (!heading) {
            return;
        }

        const payload: OutlineDragPayload = {
            notebookUri: editor.notebook.uri.toString(),
            cellCount: editor.notebook.cellCount,
            draggedCellIndex: resolved.section.start,
            headingLevel: heading.level,
            headingText: heading.text,
            section: resolved.section,
        };
        this.activePayload = payload;
        dataTransfer.set(OUTLINE_TREE_MIME, new vscode.DataTransferItem(payload));
    }

    async handleDrop(
        target: NotebookTreeItem | undefined,
        dataTransfer: vscode.DataTransfer,
        token: vscode.CancellationToken
    ): Promise<void> {
        if (token.isCancellationRequested) {
            return;
        }
        if (this.provider.getFilter()) {
            return;
        }

        const payload = this.readPayload(dataTransfer);
        this.activePayload = undefined;
        if (!payload) {
            return;
        }

        const editor = resolveWritableNotebookEditor(vscode.Uri.parse(payload.notebookUri));
        if (!editor) {
            void vscode.window.showErrorMessage('No writable notebook editor found for this outline drop.');
            return;
        }
        if (!headingIdentityMatches(editor.notebook, payload)) {
            void vscode.window.showWarningMessage(
                'The notebook changed during the drag. Drop was cancelled.'
            );
            return;
        }

        const summaries = notebookToSummaries(editor.notebook);
        const dropTarget = dropTargetFromTreeItem(target, this.provider);
        const resolution = resolveOutlineDropInsertIndex(
            summaries,
            { cellIndex: payload.draggedCellIndex, section: payload.section },
            dropTarget
        );

        if ('reject' in resolution) {
            return;
        }
        if ('noop' in resolution) {
            return;
        }

        const plan = computeMoveSectionTo(summaries, payload.section, resolution.insertBeforeIndex);
        if ('reason' in plan) {
            return;
        }

        const applied = await applySectionMovePlan(editor, plan, {
            reveal: true,
            syncBuiltInOutline: false,
        });
        if (!applied) {
            void vscode.window.showErrorMessage('Failed to move section.');
            return;
        }

        this.provider.refresh(editor.notebook);
        const moved = this.provider.getOutlineItems().find(item => item.cellIndex === plan.newSelection.start);
        if (moved && this.treeView) {
            try {
                await this.treeView.reveal(moved, { select: true, focus: false, expand: true });
            } catch (error) {
                log(`Failed to reveal moved outline section: ${error}`);
            }
        }
    }

    private readPayload(dataTransfer: vscode.DataTransfer): OutlineDragPayload | undefined {
        const item = dataTransfer.get(OUTLINE_TREE_MIME);
        const value = item?.value;
        if (value && typeof value === 'object' && 'notebookUri' in value && 'section' in value) {
            return value as OutlineDragPayload;
        }
        return this.activePayload;
    }
}
