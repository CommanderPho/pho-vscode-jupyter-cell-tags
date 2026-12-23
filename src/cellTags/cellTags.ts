// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import * as vscode from 'vscode';
import * as json from '../json';
import { getCellTags, updateCellTags } from '../helper';
// import { getAllTagsFromActiveNotebook } from './allNotebookTagsTreeDataProvider';
import { quickPickAllTags } from '../notebookRunGroups/util/cellActionHelpers';
import { getAllTagsFromActiveNotebook, reviveCell } from '../util/notebookSelection';
import { getActiveCell, getActiveCells } from '../util/notebookSelection';
import { log } from '../util/logging';
import { TagPropertiesManager } from '../tagProperties/tagPropertiesManager';
import {
    DEFAULT_TAG_SUGGESTION_TIMEOUT_SECONDS,
    shouldShowTagSuggestion,
    suggestionChipText,
    tagSuggestionStore,
} from './tagSuggestions';

// Map of common hex colors to colored circle unicode characters
const COLOR_TO_EMOJI: Record<string, string> = {
    '#e74c3c': '🔴', '#ff0000': '🔴', '#dc3545': '🔴', // Red variants
    '#e67e22': '🟠', '#ff8c00': '🟠', '#fd7e14': '🟠', // Orange variants
    '#f1c40f': '🟡', '#ffff00': '🟡', '#ffc107': '🟡', // Yellow variants
    '#2ecc71': '🟢', '#00ff00': '🟢', '#28a745': '🟢', '#008000': '🟢', // Green variants
    '#3498db': '🔵', '#0000ff': '🔵', '#007bff': '🔵', '#0d6efd': '🔵', // Blue variants
    '#9b59b6': '🟣', '#800080': '🟣', '#6f42c1': '🟣', // Purple variants
    '#795548': '🟤', '#8b4513': '🟤', // Brown variants
    '#000000': '⚫', // Black
    '#ffffff': '⚪', '#f8f9fa': '⚪', // White variants
};

// Helper function to get a colored indicator for a hex color
function getColorIndicator(hexColor: string): string {
    const normalizedColor = hexColor.toLowerCase();
    // Check for exact match first
    if (COLOR_TO_EMOJI[normalizedColor]) {
        return COLOR_TO_EMOJI[normalizedColor];
    }
    // For custom colors, use a generic colored square unicode
    return '◆';
}


export async function addCellTag(cell: vscode.NotebookCell, tags: string[]) {
    const oldTags = getCellTags(cell);
    const newTags: string[] = [];
    for (const tag of tags) {
        if (!oldTags.includes(tag)) {
            newTags.push(tag);
        }
    }
    if (newTags.length) {
        oldTags.push(...newTags);
    }

    await updateCellTags(cell, oldTags);

    // Stamp creation time only when a tag name is first introduced to this notebook
    if (newTags.length) {
        const notebook = cell.notebook;
        for (const tag of newTags) {
            const existsElsewhere = notebook.getCells().some(
                (c) => c !== cell && getCellTags(c).includes(tag)
            );
            if (!existsElsewhere) {
                try {
                    await TagPropertiesManager.ensureCreatedAt(notebook, tag);
                } catch (err) {
                    log(`Failed to stamp createdAt for tag "${tag}":`, err);
                }
            }
        }
        recordTagSuggestions(cell, newTags);
    }
}

function tagSuggestionTimeoutSeconds(): number {
    const configured = vscode.workspace
        .getConfiguration('jupyter-cell-tags')
        .get<number>('tagSuggestionTimeoutSeconds', DEFAULT_TAG_SUGGESTION_TIMEOUT_SECONDS);
    return typeof configured === 'number' && Number.isFinite(configured) ? configured : DEFAULT_TAG_SUGGESTION_TIMEOUT_SECONDS;
}

function recordTagSuggestions(cell: vscode.NotebookCell, tags: string[]): void {
    const timeoutSeconds = tagSuggestionTimeoutSeconds();
    const notebookUri = cell.notebook.uri.toString();
    const originCellUri = cell.document.uri.toString();
    for (const tag of tags) {
        tagSuggestionStore.record(notebookUri, tag, originCellUri, timeoutSeconds);
    }
    refreshTagSuggestionStatusBar();
}

function originIndexForSuggestion(notebook: vscode.NotebookDocument, originCellUri: string): number | undefined {
    for (const candidate of notebook.getCells()) {
        if (candidate.document.uri.toString() === originCellUri) {
            return candidate.index;
        }
    }
    return undefined;
}

function suggestedTagsForCell(cell: vscode.NotebookCell): string[] {
    const now = Date.now();
    const notebookUri = cell.notebook.uri.toString();
    const cellTags = getCellTags(cell);
    const tags: string[] = [];
    for (const suggestion of tagSuggestionStore.listActive(notebookUri, now)) {
        const originIndex = originIndexForSuggestion(cell.notebook, suggestion.originCellUri);
        if (
            shouldShowTagSuggestion({
                cellIndex: cell.index,
                originIndex,
                cellHasTag: cellTags.includes(suggestion.tag),
                expiresAt: suggestion.expiresAt,
                now,
            })
        ) {
            tags.push(suggestion.tag);
        }
    }
    return tags;
}

let cellTagStatusBarProvider: CellTagStatusBarProvider | undefined;
let suggestionExpiryTimer: ReturnType<typeof setTimeout> | undefined;

function refreshTagSuggestionStatusBar(): void {
    cellTagStatusBarProvider?.refresh();
    scheduleTagSuggestionExpiry();
}

function scheduleTagSuggestionExpiry(): void {
    if (suggestionExpiryTimer) {
        clearTimeout(suggestionExpiryTimer);
        suggestionExpiryTimer = undefined;
    }
    const nextExpiry = tagSuggestionStore.nextExpiry();
    if (nextExpiry === undefined) {
        return;
    }
    const delay = Math.max(0, nextExpiry - Date.now());
    suggestionExpiryTimer = setTimeout(() => {
        suggestionExpiryTimer = undefined;
        tagSuggestionStore.pruneExpired();
        refreshTagSuggestionStatusBar();
    }, delay);
}

export async function addTagsToMultipleCells(cells: vscode.NotebookCell[], tags: string[]) {
    for (const cell of cells) {
        await addCellTag(cell, tags);
    }
}

export class CellTagStatusBarProvider implements vscode.NotebookCellStatusBarItemProvider {
    private readonly _onDidChange = new vscode.EventEmitter<void>();
    readonly onDidChangeCellStatusBarItems = this._onDidChange.event;

    refresh(): void {
        this._onDidChange.fire();
    }

    dispose(): void {
        this._onDidChange.dispose();
    }

    provideCellStatusBarItems(cell: vscode.NotebookCell, token: vscode.CancellationToken): vscode.ProviderResult<vscode.NotebookCellStatusBarItem[]> {
        const items: vscode.NotebookCellStatusBarItem[] = [];
        const notebook = cell.notebook;
        
        getCellTags(cell).forEach((tag: string) => {
            // Get tag properties to check for custom color
            const tagProperties = TagPropertiesManager.getTagProperties(notebook, tag);
            const tagColor = tagProperties?.color;
            
            // Build the display text with optional color indicator
            let displayText = '$(close) ' + tag;
            let tooltipText = tag;
            
            if (tagColor) {
                const colorIndicator = getColorIndicator(tagColor);
                displayText = `${colorIndicator} $(close) ${tag}`;
                tooltipText = `${tag} (${tagColor})`;
            }
            
            items.push({
                text: displayText,
                tooltip: tooltipText,
                command: { title: `Remove Tag ${tag}`, command: 'jupyter-cell-tags.removeTag', arguments: [cell, tag] },
                alignment: vscode.NotebookCellStatusBarAlignment.Left
            });
        });

        // add insert tag status bar item
        items.push({
            text: '$(plus) Tag',
            tooltip: 'Add Tag',
            command: { title: 'Add Tag', command: 'jupyter-cell-tags.addTag', arguments: [cell] },
            alignment: vscode.NotebookCellStatusBarAlignment.Left
        });

        for (const tag of suggestedTagsForCell(cell)) {
            items.push({
                text: suggestionChipText(tag),
                tooltip: `Add suggested tag ${tag}`,
                command: {
                    title: `Add suggested tag ${tag}`,
                    command: 'jupyter-cell-tags.applySuggestedTag',
                    arguments: [cell, tag],
                },
                alignment: vscode.NotebookCellStatusBarAlignment.Left,
                accessibilityInformation: { label: `Add suggested tag ${tag}` },
            });
        }

        return items;
    }
}

export function register(context: vscode.ExtensionContext) {
    cellTagStatusBarProvider = new CellTagStatusBarProvider();
    context.subscriptions.push(
        vscode.notebooks.registerNotebookCellStatusBarItemProvider('jupyter-notebook', cellTagStatusBarProvider),
        cellTagStatusBarProvider,
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('jupyter-cell-tags.tagSuggestionTimeoutSeconds')) {
                refreshTagSuggestionStatusBar();
            }
        }),
        {
            dispose: () => {
                if (suggestionExpiryTimer) {
                    clearTimeout(suggestionExpiryTimer);
                    suggestionExpiryTimer = undefined;
                }
            },
        }
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('jupyter-cell-tags.removeTag',
            async (cell: vscode.NotebookCell | string, tag: string) => {
                let activeCell: vscode.NotebookCell | undefined;
                if (typeof cell === 'string') {
                    // find active cell
                    activeCell = getActiveCell();
                    tag = cell;
                } else {
                    activeCell = cell;
                }

                if (!activeCell) {
                    return;
                }

                const tags = getCellTags(activeCell);
                // remove tag from tags
                const index = tags.indexOf(tag);
                if (index > -1) {
                    tags.splice(index, 1);
                    await updateCellTags(activeCell, tags);
                }
            }
        )
    );

    // Test getAllTagsFromActiveNotebook function
    const tags = getAllTagsFromActiveNotebook();
    log('Retrieved tags:', tags);

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'jupyter-cell-tags.addTag',
            async (cell: vscode.NotebookCell | vscode.Uri | undefined) => {
                cell = reviveCell(cell);
                if (!cell) {
                    return;
                }
                const tag = await quickPickAllTags();
                if (tag) {
                    await addCellTag(cell, [tag]);
                }


                // const disposables: vscode.Disposable[] = [];
                // try {
                //     // const knownTags = cell.notebook.getCells().map(cell => cell.metadata.custom?.metadata?.tags ?? []).flat().sort();
                //     // const knownTagsLowerCased =  new Set(knownTags.map(tag => tag.toLowerCase()));
                //     // const knownTagQuickPickItems = Array.from(new Set(knownTags)).map(tag => ({ label: tag }));
                //     // const quickPick = vscode.window.createQuickPick();
                //     // disposables.push(quickPick);
                //     // quickPick.placeholder = 'Type to select or create a cell tag';
                //     // quickPick.items = knownTagQuickPickItems;
                //     // quickPick.show();
                //     // quickPick.onDidChangeValue(e => {
                //     //     e = e.trim().toLowerCase();
                //     //     if (!e || knownTagsLowerCased.has(e)) {
                //     //         return;
                //     //     }
                //     //     quickPick.items = knownTagQuickPickItems.concat({ label: e }).sort();
                //     // }, undefined, disposables);
                //     // const tag = await new Promise<string>(resolve => {
                //     //     quickPick.onDidHide(() => resolve(''), undefined, disposables);
                //     //     quickPick.onDidAccept(() => {
                //     //         if (quickPick.selectedItems.length) {
                //     //             resolve(quickPick.selectedItems[0].label);
                //     //             quickPick.hide();
                //     //         }
                //     //     }, undefined, disposables);
                //     // });
                //     const tag = await quickPickAllTags();
                //     if (tag) {
                //         await addCellTag(cell, [tag]);
                //     }
                // }
                // finally{
                //     disposables.forEach(d => d.dispose());
                // }

            }
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'jupyter-cell-tags.applySuggestedTag',
            async (cellArg: vscode.NotebookCell | vscode.Uri | undefined, tag: string) => {
                const cell = reviveCell(cellArg);
                if (!cell || !tag) {
                    return;
                }
                if (!suggestedTagsForCell(cell).includes(tag)) {
                    return;
                }
                await addCellTag(cell, [tag]);
            }
        )
    );

	context.subscriptions.push(vscode.commands.registerCommand('jupyter-cell-tags.addTagsToSelectedCells', async () => {
	    const activeCells = getActiveCells();
	    if (!activeCells) {
	        return;
	    }
        const tag = await quickPickAllTags();
        if (tag) {
            await addTagsToMultipleCells(activeCells, [tag]);
        }
	    // const disposables: vscode.Disposable[] = [];
	    // try {
		// 	const tag = await vscode.window.showInputBox({
		// 		placeHolder: 'Type to create a cell tag'
		// 	});

	    //     if (tag) {
	    //         await addTagsToMultipleCells(activeCells, [tag]);
	    //     }
	    // } finally {
	    //     disposables.forEach(d => d.dispose());
	    // }
	}));


    context.subscriptions.push(
        vscode.commands.registerCommand(
            'jupyter-cell-tags.paramaterize',
            async (cell: vscode.NotebookCell | vscode.Uri | undefined) => {
                cell = reviveCell(cell);
                if (!cell) {
                    return;
                }
                await addCellTag(cell, ['parameters']);
            }
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'jupyter-cell-tags.editTagsInJSON',
            async (cell: vscode.NotebookCell | vscode.Uri | undefined) => {
                cell = reviveCell(cell);
                if (!cell) {
                    return;
                }
                const resourceUri = cell.notebook.uri;
                const document = await vscode.workspace.openTextDocument(resourceUri);
                const tree = json.parseTree(document.getText());
                const cells = json.findNodeAtLocation(tree, ['cells']);
                if (cells && cells.children && cells.children[cell.index]) {
                    const cellNode = cells.children[cell.index];
                    const metadata = json.findNodeAtLocation(cellNode, ['metadata']);
                    if (metadata) {
                        const tags = json.findNodeAtLocation(metadata, ['tags']);
                        if (tags) {
                            const range = new vscode.Range(
                                document.positionAt(tags.offset),
                                document.positionAt(tags.offset + tags.length)
                            );
                            await vscode.window.showTextDocument(document, {
                                selection: range,
                                viewColumn: vscode.ViewColumn.Beside
                            });
                        } else {
                            const range = new vscode.Range(
                                document.positionAt(metadata.offset),
                                document.positionAt(metadata.offset + metadata.length)
                            );
                            await vscode.window.showTextDocument(document, {
                                selection: range,
                                viewColumn: vscode.ViewColumn.Beside
                            });
                        }
                    } else {
                        const range = new vscode.Range(
                            document.positionAt(cellNode.offset),
                            document.positionAt(cellNode.offset + cellNode.length)
                        );
                        await vscode.window.showTextDocument(document, {
                            selection: range,
                            viewColumn: vscode.ViewColumn.Beside
                        });
                    }
                }
            }
        )
    );
}
