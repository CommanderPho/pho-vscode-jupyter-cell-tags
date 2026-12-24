import * as vscode from 'vscode';
import { HeadingParser } from './HeadingParser';
import { NotebookOutlineTreeDataProvider } from './NotebookOutlineTreeDataProvider';
import { OutlineItem, NotebookTreeItem } from './models';
import { OutlineDragAndDropController } from './outlineDragDrop';
import { UpdateCoordinator } from './UpdateCoordinator';
import { OutlineSelectionSync } from './OutlineSelectionSync';
import { showCustomOutlineSettingsPanel } from './outlineSettingsPanel';
import { getSelectionDetector, getSyncManager } from '../outlineSync/startup';
import { log } from '../util/logging';

/**
 * Register the custom notebook outline view, commands, and synchronization.
 */
export function registerCustomOutline(context: vscode.ExtensionContext): void {
    const customOutlineConfig = vscode.workspace.getConfiguration('jupyter-cell-tags.customOutline');
    const debounceMs = customOutlineConfig.get<number>('updateDebounceMs', 200);

    log('Registering custom notebook outline view...');

    const headingParser = new HeadingParser();
    const provider = new NotebookOutlineTreeDataProvider(headingParser, context);
    context.subscriptions.push({ dispose: () => provider.dispose() });

    const dragAndDropController = new OutlineDragAndDropController(provider);
    const treeView = vscode.window.createTreeView<NotebookTreeItem>('custom-notebook-outline', {
        treeDataProvider: provider,
        canSelectMany: true,
        dragAndDropController
    });
    dragAndDropController.setTreeView(treeView);
    context.subscriptions.push(treeView);

    const updateCoordinator = new UpdateCoordinator(treeView, provider, debounceMs);
    context.subscriptions.push({ dispose: () => updateCoordinator.dispose() });

    // Initial population based on the active notebook
    updateCoordinator.scheduleUpdate();

    // Listen to notebook editor and document changes.
    // When no notebook is active, clear cached outline state immediately so we do not
    // retain parsed headings in memory while the view is hidden by its when-clause.
    context.subscriptions.push(
        vscode.window.onDidChangeActiveNotebookEditor((editor) => {
            if (!editor) {
                updateCoordinator.cancelPendingUpdates();
                provider.refresh();
                return;
            }
            updateCoordinator.scheduleUpdate();
        })
    );

    context.subscriptions.push(
        vscode.workspace.onDidChangeNotebookDocument((e) => {
            const active = vscode.window.activeNotebookEditor;
            if (!active || e.notebook !== active.notebook) {
                return;
            }
            updateCoordinator.scheduleUpdate();
        })
    );

    // Configuration change handling for customOutline.* (feature toggle is owned by FeatureController)
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('jupyter-cell-tags.customOutline')) {
                const cfg = vscode.workspace.getConfiguration('jupyter-cell-tags.customOutline');
                const newDebounce = cfg.get<number>('updateDebounceMs', debounceMs);
                updateCoordinator.setDebounceDelay(newDebounce);
                updateCoordinator.scheduleUpdate();

                // showCellIndices and showExecutedCells are respected by the provider;
                // a refresh will recreate tree items with new labels.
                provider.refresh();
            }
        })
    );

    const selectionSync = new OutlineSelectionSync(treeView);

    // Sync outline -> editor when tree view selection changes.
    // Skip reveal-driven selection so editor-to-outline sync cannot steal focus.
    // Invisible trees never push selections (stand-in for user intent without a focus API).
    context.subscriptions.push(
        treeView.onDidChangeSelection(async event => {
            if (selectionSync.isSyncingFromEditor()) {
                return;
            }
            if (!treeView.visible) {
                return;
            }
            await selectionSync.syncOutlineToEditor(event.selection);
        })
    );

    // Sync editor -> outline via shared SelectionChangeDetector when outlineSync is live,
    // otherwise fall back to the raw notebook selection event.
    let detectorSub: vscode.Disposable | undefined;
    const bindDetector = () => {
        detectorSub?.dispose();
        detectorSub = undefined;
        const selectionDetector = getSelectionDetector();
        if (!selectionDetector) {
            return;
        }
        detectorSub = selectionDetector.onSelectionChange(async (editor, _selections) => {
            // Outline-driven / programmatic notebook writes must not bounce into reveal.
            if (selectionDetector.isProgrammaticChange(editor) || selectionSync.isSyncingFromOutline()) {
                return;
            }
            const items = provider.getOutlineItems();
            await selectionSync.syncEditorToOutline(editor, items);
        });
    };
    bindDetector();
    context.subscriptions.push(
        { dispose: () => detectorSub?.dispose() },
        vscode.window.onDidChangeNotebookEditorSelection(async (e) => {
            if (getSelectionDetector()) {
                return;
            }
            await selectionSync.syncEditorToOutline(e.notebookEditor, provider.getOutlineItems());
        }),
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('jupyter-cell-tags.features.outlineSync')) {
                bindDetector();
            }
        })
    );

    // Track which outline items are currently within the visible notebook range.
    // Coalesce rapid scroll/caret visible-range events into one tree update.
    let visibleRangeTimer: NodeJS.Timeout | undefined;
    const applyVisibleItems = (editor: vscode.NotebookEditor) => {
        if (!treeView.visible) {
            return;
        }
        const outlineItems = provider.getOutlineItems();
        if (!outlineItems.length) {
            provider.updateVisibleItems(new Set());
            return;
        }

        const visibleRanges = editor.visibleRanges ?? [];
        if (!visibleRanges.length) {
            provider.updateVisibleItems(new Set());
            return;
        }

        // Mark headings whose *heading cell* is currently within any visible
        // notebook range. This tends to match user expectation better than
        // using the full child range, and avoids gaps between items.
        const visibleItems = new Set<OutlineItem>();
        for (const item of outlineItems) {
            const cellIndex = item.cellIndex;
            const isHeadingCellVisible = visibleRanges.some(v =>
                v.start <= cellIndex && cellIndex < v.end
            );
            if (isHeadingCellVisible) {
                visibleItems.add(item);
            }
        }

        provider.updateVisibleItems(visibleItems);
    };
    context.subscriptions.push(
        vscode.window.onDidChangeNotebookEditorVisibleRanges(event => {
            const editor = event.notebookEditor;
            if (!editor || editor !== vscode.window.activeNotebookEditor || !treeView.visible) {
                return;
            }
            if (visibleRangeTimer) {
                clearTimeout(visibleRangeTimer);
            }
            visibleRangeTimer = setTimeout(() => {
                visibleRangeTimer = undefined;
                applyVisibleItems(editor);
            }, debounceMs);
        }),
        {
            dispose: () => {
                if (visibleRangeTimer) {
                    clearTimeout(visibleRangeTimer);
                    visibleRangeTimer = undefined;
                }
            }
        }
    );

    // Programmatic/palette select for a single outline row.
    // Tree clicks use onDidChangeSelection instead (no TreeItem.command)
    // so Ctrl/Shift multi-select is not collapsed to one item.
    context.subscriptions.push(
        vscode.commands.registerCommand('jupyter-cell-tags.customOutline.selectCell', async (item: NotebookTreeItem) => {
            if (!item) {
                return;
            }
            await selectionSync.syncOutlineToEditor([item]);
        })
    );

    // Command: select all child cells under a heading
    context.subscriptions.push(
        vscode.commands.registerCommand('jupyter-cell-tags.customOutline.selectAllChildCells', async (item: OutlineItem) => {
            const editor = vscode.window.activeNotebookEditor;
            if (!editor || !item) {
                return;
            }

            const range = item.childCellRange;
            const ranges = [range];

            try {
                const selectionDetector = getSelectionDetector();
                if (selectionDetector) {
                    selectionDetector.triggerSelectionChange(editor, ranges);
                } else {
                    editor.selections = ranges;
                }

                const outlineSyncManager = getSyncManager();
                if (outlineSyncManager) {
                    await outlineSyncManager.syncOutline(editor);
                }
            } catch (error) {
                log(`Failed to execute Select All Child Cells for custom outline: ${error}`);
            }
        })
    );

    // Command: delete all cells under a heading
    context.subscriptions.push(
        vscode.commands.registerCommand('jupyter-cell-tags.customOutline.deleteCellsUnderHeading', async (item: OutlineItem) => {
            const editor = vscode.window.activeNotebookEditor;
            if (!editor || !item) {
                return;
            }

            const range = item.childCellRange;
            const cellCount = range.end - range.start;

            if (cellCount === 0) {
                vscode.window.showInformationMessage('No cells to delete under this heading.');
                return;
            }

            // Show confirmation dialog
            const confirmation = await vscode.window.showWarningMessage(
                `Delete ${cellCount} cell${cellCount === 1 ? '' : 's'} under heading "${item.heading.text}"?`,
                { modal: true },
                'Delete',
                'Cancel'
            );

            if (confirmation !== 'Delete') {
                return;
            }

            try {
                // First, select the cells (using existing command logic)
                const ranges = [range];
                const selectionDetector = getSelectionDetector();
                if (selectionDetector) {
                    selectionDetector.triggerSelectionChange(editor, ranges);
                } else {
                    editor.selections = ranges;
                }

                // Create and apply the delete edit
                const edit = new vscode.WorkspaceEdit();
                const notebookEdit = vscode.NotebookEdit.deleteCells(range);
                edit.set(editor.notebook.uri, [notebookEdit]);
                
                const success = await vscode.workspace.applyEdit(edit);
                if (success) {
                    log(`Deleted ${cellCount} cell${cellCount === 1 ? '' : 's'} under heading "${item.heading.text}"`);
                } else {
                    vscode.window.showErrorMessage('Failed to delete cells.');
                    log(`Failed to delete cells under heading "${item.heading.text}"`);
                }
            } catch (error) {
                const errorMessage = `Failed to delete cells under heading: ${error}`;
                vscode.window.showErrorMessage(errorMessage);
                log(errorMessage);
            }
        })
    );

    // Command: show the custom notebook outline view
    context.subscriptions.push(
        vscode.commands.registerCommand('jupyter-cell-tags.showCustomNotebookOutline', () => {
            log('showCustomNotebookOutline command triggered');
            // Show the view in the explorer
            vscode.commands.executeCommand('workbench.view.explorer');
            log('Explorer view opened');
            // Focus/reveal the custom-notebook-outline view
            vscode.commands.executeCommand('custom-notebook-outline.focus');
            log('Tried to focus custom-notebook-outline view');
        })
    );

    // Command: filter outline items by text
    context.subscriptions.push(
        vscode.commands.registerCommand('jupyter-cell-tags.customOutline.filter', async () => {
            const currentFilter = provider.getFilter();
            const result = await vscode.window.showInputBox({
                prompt: 'Filter outline items',
                placeHolder: 'Type to filter headings...',
                value: currentFilter,
                validateInput: () => null // Allow any input
            });

            if (result !== undefined) {
                provider.setFilter(result);
                if (result) {
                    log(`Custom outline filtered by: "${result}"`);
                } else {
                    log('Custom outline filter cleared');
                }
            }
        })
    );

    // Command: clear outline filter
    context.subscriptions.push(
        vscode.commands.registerCommand('jupyter-cell-tags.customOutline.clearFilter', () => {
            const hadFilter = provider.getFilter();
            provider.clearFilter();
            if (hadFilter) {
                log('Custom outline filter cleared');
            }
        })
    );

    // Command: open live settings webview for custom outline
    context.subscriptions.push(
        vscode.commands.registerCommand('jupyter-cell-tags.customOutline.openSettings', () => {
            showCustomOutlineSettingsPanel(context);
        })
    );

    log('Custom notebook outline view registered successfully.');
}
