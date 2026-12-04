---
name: Outline sync hardening
overview: Harden custom-outline selection sync against races and the outline↔notebook feedback loop by coalescing outline→editor writes, marking outline-driven changes, and skipping editor→outline reveal for programmatic selections.
todos:
  - id: coalesce-sync
    content: Add latest-wins coalesce + syncingFromOutline + id no-op skip in OutlineSelectionSync
    status: completed
  - id: startup-guards
    content: Gate onDidChangeSelection on treeView.visible; skip editor→outline when programmatic or syncingFromOutline
    status: completed
  - id: tests
    content: Extend outline.vscode.test.ts for coalesce latest-wins and no-op reapply
    status: completed
isProject: false
---

# Outline selection sync hardening

Implement the two High Bugbot findings plus the Medium feedback-loop fix that prevents outline-driven notebook writes from bouncing back into the tree. Skip empty-selection clearing and AtTop scroll behavior (lower severity / UX polish).

```mermaid
sequenceDiagram
  participant Tree as OutlineTree
  participant Sync as OutlineSelectionSync
  participant Det as SelectionChangeDetector
  participant Nb as NotebookEditor

  Tree->>Sync: onDidChangeSelection
  Note over Sync: coalesce latest selection
  Sync->>Sync: syncingFromOutline=true
  Sync->>Det: triggerSelectionChange
  Det->>Nb: editor.selections=
  Det-->>Sync: onSelectionChange debounced
  Note over Sync: skip if programmatic or syncingFromOutline
```

## 1. Coalesce outline→editor + `syncingFromOutline` flag

In [`src/customOutline/OutlineSelectionSync.ts`](src/customOutline/OutlineSelectionSync.ts):

- Add a **latest-wins drain**: stash the newest `selectedItems`, share one in-flight `Promise`, and loop until no pending work remains so overlapping `await syncOutlineToEditor()` cannot apply stale ranges.
- Set `syncingFromOutline` for the duration of the drain (clear on a microtask after finish) and expose `isSyncingFromOutline()`.
- Skip no-op re-applies when the joined `TreeItem.id` list matches the last successfully applied selection (stops refresh re-fires from rewriting the notebook).
- Keep reveal-last-cell behavior; leave empty selection as early-return (no notebook clear).

Update [`src/customOutline/IOutlineSelectionSync.ts`](src/customOutline/IOutlineSelectionSync.ts) only if callers need the new getter on the interface (startup can use the concrete class as today).

## 2. Gate outline→editor on visible tree + existing editor-sync guard

In [`src/customOutline/startup.ts`](src/customOutline/startup.ts) `treeView.onDidChangeSelection`:

```ts
if (selectionSync.isSyncingFromEditor()) return;
if (!treeView.visible) return;
await selectionSync.syncOutlineToEditor(event.selection);
```

This is the practical stand-in for “user intent / focus” without a public TreeView-focused API: invisible trees never push selections; editor-driven reveal already uses `select: false` and `isSyncingFromEditor`.

Direct `selectCell` / tests still call `syncOutlineToEditor` and bypass the visibility check (unchanged).

## 3. Skip editor→outline on programmatic / outline-driven changes

In the same file, `selectionDetector.onSelectionChange` callback (today always calls `syncEditorToOutline`):

- Return early when `selectionDetector.isProgrammaticChange(editor)` (same pattern as [`src/outlineSync/startup.ts`](src/outlineSync/startup.ts) lines 76–80).
- Return early when `selectionSync.isSyncingFromOutline()`.

That stops the debounce(~300ms) `reveal(..., { expand: true })` from running after outline multi-select and fighting focus/selection.

## 4. Tests

Extend [`src/test/commands/outline.vscode.test.ts`](src/test/commands/outline.vscode.test.ts):

- Concurrent `syncOutlineToEditor` calls with different item sets → final `editor.selections` match the **last** set only.
- Second call with the same item ids is a no-op (selections unchanged if mutated externally first, or spy that apply path skips — prefer asserting final ranges after A then B then A-ids-again).

Run `npm run test:unit` and the outline host test file via the existing matrix if practical.

## Out of scope

- Clearing notebook selection when the outline selection is emptied
- Changing `AtTop` reveal to a softer reveal type
- Broader arrow-plan items (per-item visible-range refresh, cellHistory default, `focusActiveEditorGroup` on select-all)
