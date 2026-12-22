import * as vscode from 'vscode';
import { NotebookTreeItem, OutlineItem } from './models';

/**
 * Interface for the custom notebook outline tree data provider
 */
export interface INotebookOutlineTreeDataProvider extends vscode.TreeDataProvider<NotebookTreeItem> {
    /** Refresh the outline view for the current notebook */
    refresh(notebook?: vscode.NotebookDocument): void;

    /** Get flat list of outline items for the active notebook */
    getOutlineItems(): OutlineItem[];

    /** Parent heading in the outline tree, if any */
    getParent(item: OutlineItem): OutlineItem | undefined;

    /** Deepest heading whose section contains `cellIndex` */
    findDeepestHeadingForCell(cellIndex: number): OutlineItem | undefined;

    /** How many outline headings were parsed from this notebook cell */
    countHeadingsInCell(cellIndex: number): number;

    /** Get currently selected outline items (if tracked) */
    getSelectedItems(): OutlineItem[];

    /** Select outline items corresponding to the given cell indices */
    selectItems(cellIndices: number[]): void;

    /**
     * Update which outline items are currently "in view" in the notebook.
     * Implementations should update any visual indicators and refresh the tree.
     */
    updateVisibleItems(visibleItems: Set<OutlineItem>): void;

    /**
     * Set the filter text to filter displayed items.
     * Items matching the filter (case-insensitive) will be shown.
     */
    setFilter(filterText: string): void;

    /**
     * Get the current filter text.
     */
    getFilter(): string;

    /**
     * Clear the current filter.
     */
    clearFilter(): void;
}
