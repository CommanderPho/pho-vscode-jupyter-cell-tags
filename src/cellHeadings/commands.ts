import * as vscode from 'vscode';
import { isFilteredNotebook } from '../notebookFilter/filteredNotebookScheme';
import { getSelectionDetector, getSyncManager } from '../outlineSync/startup';
import { findNotebookEditor } from '../util/notebookSelection';
import {
    CellRange,
    CellSummary,
    SectionMovePlan,
    computeMoveSectionDown,
    computeMoveSectionUp,
    expandSelectionToSections,
    getSectionRangeAt,
    parseCellHeading,
    resolveContiguousSectionRange,
} from './sectionUtils';

export function notebookToSummaries(notebook: vscode.NotebookDocument): CellSummary[] {
    const summaries: CellSummary[] = [];
    for (let i = 0; i < notebook.cellCount; i++) {
        const cell = notebook.cellAt(i);
        summaries.push({
            isMarkup: cell.kind === vscode.NotebookCellKind.Markup,
            text: cell.document.getText(),
        });
    }
    return summaries;
}

function toNotebookRanges(ranges: readonly CellRange[]): vscode.NotebookRange[] {
    return ranges.map(r => new vscode.NotebookRange(r.start, r.end));
}

export function cellToCellData(cell: vscode.NotebookCell): vscode.NotebookCellData {
    const data = new vscode.NotebookCellData(
        cell.kind,
        cell.document.getText(),
        cell.document.languageId
    );
    data.metadata = cell.metadata ? { ...cell.metadata } : undefined;
    data.outputs = cell.outputs.map(
        out => new vscode.NotebookCellOutput([...out.items], out.metadata ? { ...out.metadata } : undefined)
    );
    data.executionSummary = cell.executionSummary ? { ...cell.executionSummary } : undefined;
    return data;
}

/**
 * Resolve a writable notebook editor. Outline focus can clear
 * `activeNotebookEditor`, so fall back to a visible non-filtered editor.
 */
export function resolveWritableNotebookEditor(uri?: vscode.Uri): vscode.NotebookEditor | undefined {
    const preferred = findNotebookEditor(uri);
    if (preferred && !preferred.notebook.isClosed && !isFilteredNotebook(preferred.notebook)) {
        return preferred;
    }
    if (uri) {
        return undefined;
    }
    return vscode.window.visibleNotebookEditors.find(
        editor => !editor.notebook.isClosed && !isFilteredNotebook(editor.notebook)
    );
}

export interface ApplySectionMoveOptions {
    /** Reveal the moved section in the notebook. Default true. */
    reveal?: boolean;
    /**
     * Refresh the built-in Outline via focus steal. Default true for
     * existing Move Up/Down commands; outline drag-and-drop must pass false.
     */
    syncBuiltInOutline?: boolean;
}

/**
 * Apply a planned section reorder, preserving cell metadata, outputs, and tags.
 * Returns false when the edit is rejected or the notebook is not writable.
 */
export async function applySectionMovePlan(
    editor: vscode.NotebookEditor,
    plan: SectionMovePlan,
    options?: ApplySectionMoveOptions
): Promise<boolean> {
    if (!editor || editor.notebook.isClosed || isFilteredNotebook(editor.notebook)) {
        return false;
    }
    if (
        plan.replaceStart < 0 ||
        plan.replaceEnd > editor.notebook.cellCount ||
        plan.replaceEnd < plan.replaceStart ||
        plan.reorderedIndices.length !== plan.replaceEnd - plan.replaceStart
    ) {
        return false;
    }
    for (const index of plan.reorderedIndices) {
        if (index < 0 || index >= editor.notebook.cellCount) {
            return false;
        }
    }

    const reordered = plan.reorderedIndices.map(i => cellToCellData(editor.notebook.cellAt(i)));
    const replaceRange = new vscode.NotebookRange(plan.replaceStart, plan.replaceEnd);
    const edit = new vscode.WorkspaceEdit();
    edit.set(editor.notebook.uri, [vscode.NotebookEdit.replaceCells(replaceRange, reordered)]);
    const applied = await vscode.workspace.applyEdit(edit);
    if (!applied) {
        return false;
    }

    const newRange = new vscode.NotebookRange(plan.newSelection.start, plan.newSelection.end);
    await applyNotebookSelections(
        editor,
        [newRange],
        options?.reveal !== false,
        options?.syncBuiltInOutline !== false
    );
    return true;
}

function extractOutlineCellIndex(arg: unknown): number | undefined {
    if (arg && typeof arg === 'object' && 'cellIndex' in arg && typeof (arg as { cellIndex: unknown }).cellIndex === 'number') {
        return (arg as { cellIndex: number }).cellIndex;
    }
    return undefined;
}

async function applyNotebookSelections(
    editor: vscode.NotebookEditor,
    ranges: vscode.NotebookRange[],
    reveal = false,
    syncBuiltInOutline = true
): Promise<void> {
    const selectionDetector = getSelectionDetector();
    if (selectionDetector) {
        selectionDetector.triggerSelectionChange(editor, ranges);
    } else {
        editor.selections = ranges;
    }

    if (reveal && ranges.length > 0) {
        await editor.revealRange(ranges[0], vscode.NotebookEditorRevealType.InCenterIfOutsideViewport);
    }

    if (!syncBuiltInOutline) {
        return;
    }
    const outlineSyncManager = getSyncManager();
    if (outlineSyncManager) {
        await outlineSyncManager.syncOutline(editor);
    }
}

function resolveExpandedRanges(editor: vscode.NotebookEditor, arg?: unknown): CellRange[] | undefined {
    const summaries = notebookToSummaries(editor.notebook);
    const outlineIndex = extractOutlineCellIndex(arg);
    if (outlineIndex !== undefined) {
        const range = getSectionRangeAt(summaries, outlineIndex);
        return range ? [range] : undefined;
    }
    if (!editor.selections.length) {
        return undefined;
    }
    const expanded = expandSelectionToSections(
        summaries,
        editor.selections.map(s => ({ start: s.start, end: s.end }))
    );
    return expanded.length > 0 ? expanded : undefined;
}

function resolveSingleContiguousSection(editor: vscode.NotebookEditor, arg?: unknown): CellRange | undefined {
    const summaries = notebookToSummaries(editor.notebook);
    const outlineIndex = extractOutlineCellIndex(arg);
    if (outlineIndex !== undefined) {
        return getSectionRangeAt(summaries, outlineIndex);
    }
    if (!editor.selections.length) {
        vscode.window.showErrorMessage('No cell is selected.');
        return undefined;
    }
    const resolved = resolveContiguousSectionRange(
        summaries,
        editor.selections.map(s => ({ start: s.start, end: s.end }))
    );
    if (!resolved) {
        vscode.window.showErrorMessage('No valid cell selection found.');
        return undefined;
    }
    if ('nonContiguous' in resolved) {
        vscode.window.showWarningMessage('Select a single section or contiguous sections to perform this action.');
        return undefined;
    }
    return resolved.range;
}

async function selectCellsUnderHeading(arg?: unknown) {
    const notebookEditor = vscode.window.activeNotebookEditor;
    if (!notebookEditor) {
        vscode.window.showErrorMessage('No active notebook editor found.');
        return;
    }
    const ranges = resolveExpandedRanges(notebookEditor, arg);
    if (!ranges || ranges.length === 0) {
        vscode.window.showErrorMessage('No cell is selected.');
        return;
    }
    const nbRanges = toNotebookRanges(ranges);
    await applyNotebookSelections(notebookEditor, nbRanges, true);

    const totalCells = ranges.reduce((sum, r) => sum + (r.end - r.start), 0);
    const firstHeading = parseCellHeading(notebookToSummaries(notebookEditor.notebook)[ranges[0].start]);
    if (firstHeading && ranges.length === 1) {
        vscode.window.showInformationMessage(`Selected ${totalCells} cell${totalCells === 1 ? '' : 's'} for "${firstHeading.text}".`);
    } else {
        vscode.window.showInformationMessage(`Selected ${totalCells} cell${totalCells === 1 ? '' : 's'} across ${ranges.length} section${ranges.length === 1 ? '' : 's'}.`);
    }
}

async function expandSelectionToSectionsCommand() {
    const notebookEditor = vscode.window.activeNotebookEditor;
    if (!notebookEditor) {
        vscode.window.showErrorMessage('No active notebook editor found.');
        return;
    }
    const ranges = resolveExpandedRanges(notebookEditor);
    if (!ranges || ranges.length === 0) {
        vscode.window.showErrorMessage('No cell is selected.');
        return;
    }
    await applyNotebookSelections(notebookEditor, toNotebookRanges(ranges), false);
}

async function copySection(arg?: unknown) {
    const notebookEditor = vscode.window.activeNotebookEditor;
    if (!notebookEditor) {
        vscode.window.showErrorMessage('No active notebook editor found.');
        return;
    }
    const ranges = resolveExpandedRanges(notebookEditor, arg);
    if (!ranges || ranges.length === 0) {
        vscode.window.showErrorMessage('No cell is selected.');
        return;
    }

    const nbRanges = toNotebookRanges(ranges);
    await vscode.window.showNotebookDocument(notebookEditor.notebook, {
        viewColumn: notebookEditor.viewColumn,
        preserveFocus: false,
    });
    await applyNotebookSelections(notebookEditor, nbRanges, false);
    await vscode.commands.executeCommand('notebook.cell.copy');

    const totalCells = ranges.reduce((sum, r) => sum + (r.end - r.start), 0);
    vscode.window.showInformationMessage(`Copied ${totalCells} cell${totalCells === 1 ? '' : 's'} (entire section${ranges.length === 1 ? '' : 's'}).`);
}

async function cutSection(arg?: unknown) {
    const notebookEditor = vscode.window.activeNotebookEditor;
    if (!notebookEditor) {
        vscode.window.showErrorMessage('No active notebook editor found.');
        return;
    }
    const ranges = resolveExpandedRanges(notebookEditor, arg);
    if (!ranges || ranges.length === 0) {
        vscode.window.showErrorMessage('No cell is selected.');
        return;
    }

    const nbRanges = toNotebookRanges(ranges);
    await vscode.window.showNotebookDocument(notebookEditor.notebook, {
        viewColumn: notebookEditor.viewColumn,
        preserveFocus: false,
    });
    await applyNotebookSelections(notebookEditor, nbRanges, false);
    await vscode.commands.executeCommand('notebook.cell.cut');
}

async function duplicateSection(arg?: unknown) {
    const notebookEditor = vscode.window.activeNotebookEditor;
    if (!notebookEditor) {
        vscode.window.showErrorMessage('No active notebook editor found.');
        return;
    }
    const section = resolveSingleContiguousSection(notebookEditor, arg);
    if (!section) {
        return;
    }

    const clonedCells: vscode.NotebookCellData[] = [];
    for (let i = section.start; i < section.end; i++) {
        clonedCells.push(cellToCellData(notebookEditor.notebook.cellAt(i)));
    }

    const edit = new vscode.WorkspaceEdit();
    edit.set(notebookEditor.notebook.uri, [vscode.NotebookEdit.insertCells(section.end, clonedCells)]);
    const applied = await vscode.workspace.applyEdit(edit);
    if (!applied) {
        vscode.window.showErrorMessage('Failed to duplicate section.');
        return;
    }

    const newRange = new vscode.NotebookRange(section.end, section.end + clonedCells.length);
    await applyNotebookSelections(notebookEditor, [newRange], true);
}

async function moveSectionUp(arg?: unknown) {
    const notebookEditor = resolveWritableNotebookEditor();
    if (!notebookEditor) {
        vscode.window.showErrorMessage('No active notebook editor found.');
        return;
    }
    const section = resolveSingleContiguousSection(notebookEditor, arg);
    if (!section) {
        return;
    }

    const summaries = notebookToSummaries(notebookEditor.notebook);
    const plan = computeMoveSectionUp(summaries, section);
    if ('reason' in plan) {
        const msg = plan.reason === 'at-parent-top'
            ? 'Section is already at the top of its parent section.'
            : 'Section is already at the top of the notebook.';
        vscode.window.showInformationMessage(msg);
        return;
    }

    const applied = await applySectionMovePlan(notebookEditor, plan);
    if (!applied) {
        vscode.window.showErrorMessage('Failed to move section up.');
    }
}

async function moveSectionDown(arg?: unknown) {
    const notebookEditor = resolveWritableNotebookEditor();
    if (!notebookEditor) {
        vscode.window.showErrorMessage('No active notebook editor found.');
        return;
    }
    const section = resolveSingleContiguousSection(notebookEditor, arg);
    if (!section) {
        return;
    }

    const summaries = notebookToSummaries(notebookEditor.notebook);
    const plan = computeMoveSectionDown(summaries, section);
    if ('reason' in plan) {
        const msg = plan.reason === 'at-parent-bottom'
            ? 'Section is already at the bottom of its parent section.'
            : 'Section is already at the bottom of the notebook.';
        vscode.window.showInformationMessage(msg);
        return;
    }

    const applied = await applySectionMovePlan(notebookEditor, plan);
    if (!applied) {
        vscode.window.showErrorMessage('Failed to move section down.');
    }
}


async function increaseSelectionDepth() {
    const notebookEditor = vscode.window.activeNotebookEditor;
    if (!notebookEditor) {
        vscode.window.showErrorMessage('No active notebook editor found.');
        return;
    }

    const notebook = notebookEditor.notebook;
    const selection = notebookEditor.selection;
    if (!selection) {
        vscode.window.showErrorMessage('No cells are selected.');
        return;
    }

    let startIndex = selection.start;
    const endIndex = Math.min(notebook.cellCount, Math.max(startIndex + 1, selection.end));

    // Find the first markdown heading cell in the selection
    let foundFirstHeadingCell = false;
    let initialHeadingLevel = 0;

    for (let i = startIndex; i < endIndex; i++) {
        const cell = notebook.cellAt(i);
        if (cell.kind === vscode.NotebookCellKind.Markup) {
            const text = cell.document.getText();
            const match = text.match(/^(#+)\s+(.*)/);
            if (match) {
                initialHeadingLevel = match[1].length;
                foundFirstHeadingCell = true;
                startIndex = i; // Update start index to this cell
                break;
            }
        }
    }

    if (!foundFirstHeadingCell) {
        vscode.window.showErrorMessage('No markdown heading cell found in the selection.');
        return;
    }

    // Collect all nested markdown heading cells under the first heading
    const cellsToModify: vscode.NotebookCell[] = [];
    for (let i = startIndex; i < endIndex; i++) {
        const cell = notebook.cellAt(i);
        if (cell.kind === vscode.NotebookCellKind.Markup) {
            const text = cell.document.getText();
            const match = text.match(/^(#+)\s+(.*)/);
            if (match) {
                const currentHeadingLevel = match[1].length;
                if (i !== startIndex && currentHeadingLevel <= initialHeadingLevel) {
                    // Reached a heading of the same or higher level
                    break;
                }
                cellsToModify.push(cell);
            } else {
                // Non-heading markdown cell
                cellsToModify.push(cell);
            }
        } else {
            // Code cell
            cellsToModify.push(cell);
        }
    }

    // Increase heading levels in the collected markdown cells
    for (const cell of cellsToModify) {
        if (cell.kind === vscode.NotebookCellKind.Markup) {
            const text = cell.document.getText();
            const lines = text.split('\n');
            let modified = false;

            const newLines = lines.map(line => {
                const match = line.match(/^(#+)\s+(.*)/);
                if (match) {
                    // Increase heading level by adding a '#'
                    const hashes = match[1] + '#';
                    const content = match[2];
                    modified = true;
                    return `${hashes} ${content}`;
                } else {
                    return line;
                }
            });

            if (modified) {
                const newText = newLines.join('\n');
                const edit = new vscode.WorkspaceEdit();
                const range = new vscode.Range(0, 0, cell.document.lineCount, 0);
                edit.replace(cell.document.uri, range, newText);
                await vscode.workspace.applyEdit(edit);
            }
        }
    }
}

async function decreaseSelectionDepth() {
    const notebookEditor = vscode.window.activeNotebookEditor;
    if (!notebookEditor) {
        vscode.window.showErrorMessage('No active notebook editor found.');
        return;
    }

    const notebook = notebookEditor.notebook;
    const selection = notebookEditor.selection;
    if (!selection) {
        vscode.window.showErrorMessage('No cells are selected.');
        return;
    }

    let startIndex = selection.start;
    const endIndex = Math.min(notebook.cellCount, Math.max(startIndex + 1, selection.end));

    // Find the first markdown heading cell in the selection
    let foundFirstHeadingCell = false;
    let initialHeadingLevel = 0;

    for (let i = startIndex; i < endIndex; i++) {
        const cell = notebook.cellAt(i);
        if (cell.kind === vscode.NotebookCellKind.Markup) {
            const text = cell.document.getText();
            const match = text.match(/^(#+)\s+(.*)/);
            if (match) {
                initialHeadingLevel = match[1].length;
                foundFirstHeadingCell = true;
                startIndex = i; // Update start index to this cell
                break;
            }
        }
    }

    if (!foundFirstHeadingCell) {
        vscode.window.showErrorMessage('No markdown heading cell found in the selection.');
        return;
    }

    // Collect all nested markdown heading cells under the first heading
    const cellsToModify: vscode.NotebookCell[] = [];
    for (let i = startIndex; i < endIndex; i++) {
        const cell = notebook.cellAt(i);
        if (cell.kind === vscode.NotebookCellKind.Markup) {
            const text = cell.document.getText();
            const match = text.match(/^(#+)\s+(.*)/);
            if (match) {
                const currentHeadingLevel = match[1].length;
                if (i !== startIndex && currentHeadingLevel <= initialHeadingLevel) {
                    // Reached a heading of the same or higher level
                    break;
                }
                cellsToModify.push(cell);
            } else {
                // Non-heading markdown cell
                cellsToModify.push(cell);
            }
        } else {
            // Code cell
            cellsToModify.push(cell);
        }
    }

    // Decrease heading levels in the collected markdown cells
    for (const cell of cellsToModify) {
        if (cell.kind === vscode.NotebookCellKind.Markup) {
            const text = cell.document.getText();
            const lines = text.split('\n');
            let modified = false;

            const newLines = lines.map(line => {
                const match = line.match(/^(#+)\s+(.*)/);
                if (match) {
                    const headingLevel = match[1].length;
                    if (headingLevel > 1) {
                        // Decrease heading level by removing one '#'
                        const hashes = match[1].substring(1);
                        const content = match[2];
                        modified = true;
                        return `${hashes} ${content}`;
                    } else {
                        // Heading level is 1, remove '#' to make it normal text
                        const content = match[2];
                        modified = true;
                        return content;
                    }
                } else {
                    return line;
                }
            });

            if (modified) {
                const newText = newLines.join('\n');
                const edit = new vscode.WorkspaceEdit();
                const range = new vscode.Range(0, 0, cell.document.lineCount, 0);
                edit.replace(cell.document.uri, range, newText);
                await vscode.workspace.applyEdit(edit);
            }
        }
    }
}


async function deleteCellsUnderHeading() {
    const notebookEditor = vscode.window.activeNotebookEditor;
    // if (!notebookEditor) {
    //     vscode.window.showErrorMessage('No active notebook editor found.');
    //     return;
    // }

    // const notebook = notebookEditor.notebook;
    // const selection = notebookEditor.selection;
    // if (!selection) {
    //     vscode.window.showErrorMessage('No cell is selected.');
    //     return;
    // }

    // const selectedCell = notebook.cellAt(selection.start);
    // if (selectedCell.kind !== vscode.NotebookCellKind.Markup) {
    //     vscode.window.showErrorMessage('Selected cell is not a markdown cell.');
    //     return;
    // }

    // const headingMatch = selectedCell.document.getText().match(/^(#+)\s+(.*)/);
    // if (!headingMatch) {
    //     vscode.window.showErrorMessage('Selected markdown cell does not contain a heading.');
    //     return;
    // }

    // const headingLevel = headingMatch[1].length;
    // const headingText = headingMatch[1].valueOf();
    // const cellsToDelete = getCellsUnderHeading(notebook, selection.start, headingLevel);

    // if (cellsToDelete.length === 0) {
    //     vscode.window.showInformationMessage('No cells to delete under the selected heading.');
    //     return;
    // }

    // const edit = new vscode.WorkspaceEdit();
    // cellsToDelete.forEach(cell => {
    //     // cell.index

    //     edit.delete(notebook.uri, cell.index);
    //     // edit.deleteNotebookCell(notebook.uri, notebook.cells.indexOf(cell));
    //     // vscode.Range.create(cell.document.range.start, cell.document.rangeIncludingLineBreak.end);
    //     notebook.getCells().indexOf(cell)
    // });

    // await vscode.workspace.applyEdit(edit);
    // vscode.window.showInformationMessage(`Deleted ${cellsToDelete.length} cells under the heading "${headingText}".`);
}


// Register our commands for run groups
export function registerCommands(context: vscode.ExtensionContext) {

    const deleteCommand = vscode.commands.registerCommand('jupyter-cell-tags.deleteCellsUnderHeading', deleteCellsUnderHeading);
    const selectCommand = vscode.commands.registerCommand('jupyter-cell-tags.selectCellsUnderHeading', selectCellsUnderHeading);
    const expandSelectionCommand = vscode.commands.registerCommand('jupyter-cell-tags.expandSelectionToSections', expandSelectionToSectionsCommand);
    const copySectionCommand = vscode.commands.registerCommand('jupyter-cell-tags.copySection', copySection);
    const cutSectionCommand = vscode.commands.registerCommand('jupyter-cell-tags.cutSection', cutSection);
    const duplicateSectionCommand = vscode.commands.registerCommand('jupyter-cell-tags.duplicateSection', duplicateSection);
    const moveSectionUpCommand = vscode.commands.registerCommand('jupyter-cell-tags.moveSectionUp', moveSectionUp);
    const moveSectionDownCommand = vscode.commands.registerCommand('jupyter-cell-tags.moveSectionDown', moveSectionDown);
    const increaseSelectionHeadingDepthCommand = vscode.commands.registerCommand('jupyter-cell-tags.increaseSelectionHeadingDepth', increaseSelectionDepth);
    const decreaseSelectionHeadingDepthCommand = vscode.commands.registerCommand('jupyter-cell-tags.decreaseSelectionHeadingDepth', decreaseSelectionDepth);

    context.subscriptions.push(
        deleteCommand,
        selectCommand,
        expandSelectionCommand,
        copySectionCommand,
        cutSectionCommand,
        duplicateSectionCommand,
        moveSectionUpCommand,
        moveSectionDownCommand,
        increaseSelectionHeadingDepthCommand,
        decreaseSelectionHeadingDepthCommand
    );

    // context.subscriptions.push(
    //     vscode.commands.registerCommand('jupyter-cell-tags.selectCellsUnderHeading', (args) => {
    //         selectCellsUnderHeading();
    //     })
    // );
    // context.subscriptions.push(
    //     vscode.commands.registerCommand('jupyter-cell-tags.deleteCellsUnderHeading', (args) => {
    //         deleteCellsUnderHeading();
    //     })
    // );
}
