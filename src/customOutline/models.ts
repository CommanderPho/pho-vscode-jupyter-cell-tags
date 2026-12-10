import * as vscode from 'vscode';
import {
    DEFAULT_GIT_HEAT_COLOR,
    DEFAULT_GIT_HEAT_MAX_COUNT,
    buildHeatIconSvg,
    heatIntensity
} from './outlineGitHeat';

/**
 * Represents a markdown heading with its text, level, and position
 */
export interface Heading {
    /** The text content of the heading */
    text: string;
    
    /** The heading level (1-6 for # through ######) */
    level: number;
    
    /** The line number within the cell where the heading appears */
    lineNumber: number;
}

/**
 * Represents an item in the custom notebook outline tree view
 * Extends vscode.TreeItem to integrate with VS Code's tree view API
 */
export class OutlineItem extends vscode.TreeItem {
    private baseIcon: vscode.ThemeIcon;
    private inView: boolean = false;
    private baseLabel: string;
    private showCellIndices: boolean;
    private gitHeatCount: number = 0;
    private gitHeatMaxCount: number = DEFAULT_GIT_HEAT_MAX_COUNT;
    private gitHeatColor: string = DEFAULT_GIT_HEAT_COLOR;

    /**
     * Creates a new outline item
     * @param heading The heading information (text, level, line number)
     * @param cellIndex The index of the cell containing this heading
     * @param childCellRange The range of cells under this heading
     * @param collapsibleState Whether the item can be expanded/collapsed
     */
    constructor(
        public readonly heading: Heading,
        public readonly cellIndex: number,
        public readonly childCellRange: vscode.NotebookRange,
        collapsibleState: vscode.TreeItemCollapsibleState
    ) {
        super(heading.text, collapsibleState);
        this.id = `outline:${cellIndex}:${heading.level}:${heading.lineNumber}`;
        this.baseLabel = heading.text;

        // Respect configuration for showing cell indices in the outline
        const config = vscode.workspace.getConfiguration('jupyter-cell-tags.customOutline');
        this.showCellIndices = config.get<boolean>('showCellIndices', false);
        this.gitHeatMaxCount = config.get<number>('gitHeatMaxCount', DEFAULT_GIT_HEAT_MAX_COUNT);
        this.gitHeatColor = config.get<string>('gitHeatColor', DEFAULT_GIT_HEAT_COLOR);
        
        // Set context value for context menu items
        this.contextValue = 'outlineItem';

        // Set icon based on heading level and keep a base copy
        this.baseIcon = new vscode.ThemeIcon(this.getIconForLevel(heading.level));
        this.iconPath = this.baseIcon;
        this.applyPresentation();
        // Intentionally no TreeItem.command: click selection is owned by
        // TreeView onDidChangeSelection so Ctrl/Shift multi-select works.
    }

    /**
     * Mark this outline item as being within the currently visible notebook range.
     * This is used to provide a \"scroll bar\" style indicator in the custom view.
     */
    public setInView(inView: boolean): void {
        this.inView = inView;
        this.applyPresentation();
    }

    /**
     * Apply git-vs-HEAD heat for dirty cells under this heading.
     * Count 0 clears heat and restores the level icon (unless in-view eye).
     */
    public setGitHeat(count: number, maxCount?: number, color?: string): void {
        this.gitHeatCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
        if (typeof maxCount === 'number' && Number.isFinite(maxCount) && maxCount > 0) {
            this.gitHeatMaxCount = maxCount;
        }
        if (typeof color === 'string' && color.trim().length > 0) {
            this.gitHeatColor = color;
        }
        this.applyPresentation();
    }

    /** Current git heat dirty-cell count under this heading. */
    public getGitHeatCount(): number {
        return this.gitHeatCount;
    }

    /**
     * Check whether this item is currently marked as in view.
     */
    public isInView(): boolean {
        return this.inView;
    }

    private applyPresentation(): void {
        this.label = this.inView ? `👁 ${this.baseLabel}` : this.baseLabel;

        const descriptionParts: string[] = [];
        if (this.showCellIndices) {
            descriptionParts.push(`Cell ${this.cellIndex}`);
        }
        if (this.gitHeatCount > 0) {
            descriptionParts.push(`Δ${this.gitHeatCount}`);
        }
        this.description = descriptionParts.length > 0 ? descriptionParts.join(' · ') : undefined;

        const tooltipParts = [
            this.heading.text,
            `Cell: ${this.cellIndex}`,
            `Level: ${this.heading.level}`,
            `Child cells: ${this.childCellRange.start}-${this.childCellRange.end - 1}`
        ];
        if (this.gitHeatCount > 0) {
            tooltipParts.push(`Git changes under heading: ${this.gitHeatCount}`);
        }
        this.tooltip = tooltipParts.join('\n');

        const intensity = heatIntensity(this.gitHeatCount, this.gitHeatMaxCount);
        const heatSvg = buildHeatIconSvg(intensity, this.gitHeatColor);
        if (heatSvg) {
            // Heat SVG wins over level / eye ThemeIcon so heat remains visible while in-view.
            this.iconPath = vscode.Uri.parse(
                `data:image/svg+xml;charset=utf-8,${encodeURIComponent(heatSvg)}`
            );
        } else if (this.inView) {
            this.iconPath = new vscode.ThemeIcon(
                'eye',
                new vscode.ThemeColor('charts.yellow')
            );
        } else {
            this.iconPath = this.baseIcon;
        }
    }
    
    /**
     * Get the appropriate icon for a heading level
     * @param level The heading level (1-6)
     * @returns The icon name
     */
    private getIconForLevel(level: number): string {
        // Allow users to customize icons per heading level via configuration.
        const config = vscode.workspace.getConfiguration('jupyter-cell-tags.customOutline');
        const defaultIcons = [
            'symbol-class',    // level 1
            'symbol-method',   // level 2
            'symbol-property', // level 3
            'symbol-field',    // level 4
            'symbol-variable', // level 5
            'symbol-constant'  // level 6
        ];
        const configured = config.get<string[]>('headingIcons', defaultIcons);
        const index = Math.max(1, Math.min(6, level)) - 1;
        return configured[index] ?? defaultIcons[index] ?? 'symbol-misc';
    }
}

/**
 * Represents the complete outline structure for a notebook
 */
export interface OutlineStructure {
    /** Flat list of all outline items in document order */
    items: OutlineItem[];
    
    /** Map from cell index to outline items in that cell */
    cellToItems: Map<number, OutlineItem[]>;
    
    /** Map from outline item to its child cell range */
    itemToRange: Map<OutlineItem, vscode.NotebookRange>;
}

/**
 * A thin colored indicator line in the outline for a cell executed in this session.
 */
export class ExecutedCellLineItem extends vscode.TreeItem {
    constructor(
        public readonly cellIndex: number,
        color: string
    ) {
        super('', vscode.TreeItemCollapsibleState.None);
        this.id = `executed:${cellIndex}`;
        this.description = `Cell ${cellIndex}`;
        this.tooltip = `Executed cell ${cellIndex}`;
        this.contextValue = 'executedCellLineItem';
        this.iconPath = ExecutedCellLineItem.createLineIcon(color);
        // Intentionally no TreeItem.command: selection sync owns navigation
        // so Ctrl/Shift multi-select is not collapsed by a single-item command.
    }

    private static createLineIcon(color: string): vscode.Uri {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">
            <line x1="0" y1="8" x2="16" y2="8" stroke="${color}" stroke-width="2"/>
        </svg>`;
        return vscode.Uri.parse(`data:image/svg+xml,${encodeURIComponent(svg)}`);
    }
}

/**
 * Always-visible outline action row. Cursor's Agents / secondary-sidebar tab
 * chrome often hides extension view/title icons, so settings lives in-tree.
 */
export class OutlineSettingsItem extends vscode.TreeItem {
    constructor() {
        super('Outline settings…', vscode.TreeItemCollapsibleState.None);
        this.id = 'outline:__settings__';
        this.description = 'Git heat, indices, markers';
        this.tooltip = 'Open Custom NB Outline settings';
        this.contextValue = 'outlineSettingsItem';
        this.iconPath = new vscode.ThemeIcon('gear');
        this.command = {
            command: 'jupyter-cell-tags.customOutline.openSettings',
            title: '★ Notebook Outline: Settings'
        };
    }
}

export type NotebookTreeItem = OutlineItem | ExecutedCellLineItem | OutlineSettingsItem;

/**
 * Represents the current selection state in the outline view
 */
export interface OutlineSelectionState {
    /** Currently selected outline items */
    selectedItems: OutlineItem[];
    
    /** Corresponding cell indices for selected items */
    selectedCellIndices: number[];
    
    /** Whether the selection originated from the outline or the editor */
    source: 'outline' | 'editor';
}
