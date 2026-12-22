---
name: Outline section drag-drop
overview: Add drag-and-drop on the custom notebook outline so a heading and all of its nested cells move together as one section, with deterministic drop rules and a shared, metadata-preserving notebook reorder.
todos:
  - id: section-move-to
    content: Add computeMoveSectionTo and outline drop-index resolution with unit tests
    status: completed
  - id: shared-apply
    content: Extract metadata-preserving applySectionMovePlan and use it from Move Up/Down and drops
    status: completed
  - id: outline-dnd
    content: Wire TreeDragAndDropController on custom-notebook-outline with the drop rules
    status: completed
  - id: host-tests
    content: Add host coverage that a section move preserves nested cells and tags
    status: completed
isProject: false
---

# Outline drag-and-drop for whole sections

## Goal

From the custom outline, drag a heading and move that **entire section** (header cell plus nested code/markdown until the next same-or-higher heading). Heading levels stay unchanged. Existing context-menu **Move Section Up/Down** stays as-is.

VS Code `TreeDragAndDropController` only reports the drop target item (or `undefined` for the tree root). It does not report before/after. Drop rules below are written for that API.

## Drop rules

```mermaid
flowchart TD
  drag[Drag heading] --> drop{Drop target}
  drop -->|settings or filtered outline| reject[Ignore]
  drop -->|self or descendant| reject
  drop -->|executed-cell row| resolve[Use enclosing heading]
  drop -->|root empty area| endNb[Insert at notebook end]
  drop -->|heading| level{Target vs dragged level}
  resolve --> level
  level -->|same level| before[Insert before target heading]
  level -->|target is higher level parent| append[Append at end of parent section]
  level -->|target is deeper| walk[Walk up to same-level ancestor or parent then apply]
```

- Drag payload is one heading. If several outline rows are selected, drag the focused heading only when the selection is not one contiguous section; if the selected headings merge into one contiguous cell range, move that range.
- Refuse drag/drop while the outline filter is active (flat list hides hierarchy).
- Refuse a heading whose markdown cell contains more than one outline heading (a cell-block move cannot split that cell).
- After a successful drop, select and reveal the moved section. Do not call [`OutlineSyncManager.syncOutline`](src/outlineSync/OutlineSyncManager.ts) (it runs `workbench.action.focusActiveEditorGroup` and would yank focus out of the outline).

## Implementation

### 1. Arbitrary section insert planner

Extend [`src/cellHeadings/sectionUtils.ts`](src/cellHeadings/sectionUtils.ts) with `computeMoveSectionTo(cells, section, insertBeforeIndex)`:

- `insertBeforeIndex` is in `[0, cellCount]`.
- No-op when the insert point is already the section start, or lies inside `(start, end]`.
- Return the same `SectionMovePlan` shape used by `computeMoveSectionUp` / `computeMoveSectionDown` (`replaceStart`, `replaceEnd`, `reorderedIndices`, `newSelection`).
- Keep heading text and `#` levels unchanged.

Add a pure helper `resolveOutlineDropInsertIndex(...)` (same file or [`src/customOutline/outlineDragDrop.ts`](src/customOutline/outlineDragDrop.ts)) that maps dragged heading + drop target to `insertBeforeIndex` using the rules above. Cover it in [`src/cellHeadings/sectionUtils.test.ts`](src/cellHeadings/sectionUtils.test.ts) and, if the helper lives with the outline, a new unit test file listed in `package.json` `test:unit`.

### 2. Shared notebook apply path

In [`src/cellHeadings/commands.ts`](src/cellHeadings/commands.ts), extract `cellToCellData` and a `applySectionMovePlan(editor, plan)` helper used by Move Up/Down and by outline drops.

The apply path must:

- Resolve the notebook with [`findNotebookEditor`](src/util/notebookSelection.ts) so the command still works when the outline has focus.
- Copy kind, text, language, metadata (including tags), outputs, and execution summary.
- Apply one `WorkspaceEdit` `replaceCells` over the planned span.
- Skip filtered notebooks (`pho-filtered`) and closed editors.
- Re-check cell count / heading identity after the drag so a stale drop cannot rewrite the wrong range.

### 3. Outline `TreeDragAndDropController`

Add [`src/customOutline/outlineDragDrop.ts`](src/customOutline/outlineDragDrop.ts) and pass it into `createTreeView` in [`src/customOutline/startup.ts`](src/customOutline/startup.ts):

- Mime type: `application/vnd.code.tree.custom-notebook-outline`
- `handleDrag`: accept `OutlineItem` only; stash cell index, heading level, and notebook URI
- `handleDrop`: resolve target (`OutlineItem`, enclosing heading for `ExecutedCellLineItem`, root for `undefined`), compute insert index, apply the move, refresh outline

Provider needs a small read API for parent lookup / filter state (already have `getFilter()` and parent maps internally on [`NotebookOutlineTreeDataProvider`](src/customOutline/NotebookOutlineTreeDataProvider.ts)).

### 4. Tests

- Unit: move H1/H2 to an arbitrary index; no-op and invalid insert points; drop-index resolution for sibling, parent-append, deeper-target walk-up, root-append, and descendant reject.
- Host: in [`src/test/commands/headings.vscode.test.ts`](src/test/commands/headings.vscode.test.ts) or [`src/test/commands/outline.vscode.test.ts`](src/test/commands/outline.vscode.test.ts), apply a planned move and assert heading order, nested cell order, and tags. Drive the drop handler with synthetic outline items if the host can construct them.
- After TypeScript changes: `npm run test:unit`. Host matrix (`npm test`) if the apply path is covered there.

## Out of scope

- Keyboard shortcuts for section move
- Changing heading depth on drop
- Drag-and-drop of individual non-heading cells
- GUI Webdriver drag of tree rows (no stable tree-item page object today)