---
name: "Follow executing cells"
overview: "Add a per-notebook toolbar toggle that, when on, scrolls the notebook to each newly executing cell during multi-cell runs and to the error output if a followed cell fails. Esc turns following off while the notebook is focused."
todos:
  - id: "follow-module"
    content: "Add src/followExecution session state, executionSummary start/fail detection, multi-cell session rules, and reveal helpers"
    status: completed
  - id: "commands-ui"
    content: "Register enable/disable commands, toolbar toggle, context key, and Esc keybinding in package.json and extension activation"
    status: completed
  - id: "mark-multicell"
    content: "Start a follow session from runTag and executeRunGroup when two or more cells will run"
    status: completed
  - id: "tests-docs"
    content: "Add unit/host tests, update CHANGELOG, README, and src/test/README.md; compile and run unit tests"
    status: completed
isProject: false
---

# Auto-follow notebook cell executions

## Behavior

- Add a notebook toolbar toggle. Follow is **off by default**, stored **per notebook URI for the current session only**.
- While follow is on for that notebook, **multi-cell runs** scroll the viewport to the cell that just started executing. Covered runs include Run All, Run Cell and Below/Above, Run Tag, Execute Tag Run Group, and other `notebook.cell.execute` batches with two or more cells.
- Single-cell runs (Shift+Enter, Run Cell, a tag with one cell) do not auto-scroll.
- If a cell fails during a followed multi-cell run, wait for the error output to appear, then reveal that cell so the traceback under the cell is brought into view.
- Clicking the toolbar button again, or pressing **Esc** while follow is on and the notebook has focus, turns follow off immediately (including mid-run).
- Reveal without changing the notebook selection.

## Why execution tracking looks like this

[`onDidChangeNotebookCellExecutionState`](https://github.com/microsoft/vscode/pull/248522) was removed in VS Code 1.101. This extension targets `^1.98.0`, so follow must use the public [`NotebookCell.executionSummary`](https://code.visualstudio.com/api/references/vscode-api#NotebookCellExecutionSummary) (`timing.startTime` / `endTime`, `success`) via `workspace.onDidChangeNotebookDocument`. Existing helpers in [`src/jupyterEnhancements/extension.ts`](src/jupyterEnhancements/extension.ts) and [`src/cellMemory/tracker.ts`](src/cellMemory/tracker.ts) already treat the old event as optional; the new feature will not depend on it.

There is no stable `onDidExecuteCommand`, and this extension must not override `notebook.execute` / `notebook.cell.execute` (Jupyter owns those; [`src/jupyterEnhancements/extension.ts`](src/jupyterEnhancements/extension.ts) already hijacks them when that optional feature is on). Multi-cell detection therefore uses:

- Explicit session start from this extension’s multi-cell commands: [`jupyter-cell-tags.runTag`](src/noteAllTags/allNotebookTagsTreeDataProvider.ts) and [`jupyter-cell-tags.executeRunGroup`](src/notebookRunGroups/commands.ts) / [`executeGroup`](src/notebookRunGroups/util/cellActionHelpers.ts), only when two or more cells will run.
- Observed batch execution for native/Jupyter runs: a cell start while another cell in the same notebook is still running, or a new cell start shortly after the previous cell in that notebook finished (sequential Run All / Run Below). A short idle timeout ends the session.

```mermaid
flowchart TD
  toggle[Toolbar toggle on for notebook]
  start[Cell executionSummary startTime]
  multi{Multi-cell session?}
  follow[revealRange executing cell]
  fail{Cell failed?}
  error[Wait for error output then reveal failed cell]
  esc[Esc or toggle off]
  toggle --> start
  start --> multi
  multi -->|yes| follow
  follow --> fail
  fail -->|yes| error
  fail -->|no| start
  esc --> toggle
```

## Implementation

New module [`src/followExecution/`](src/followExecution/):

- Session state map keyed by notebook URI; context key `jupyter-cell-tags.followExecution.enabled` tracks the **active** notebook so the toolbar icon and Esc binding stay in sync when the user switches notebooks.
- Commands `jupyter-cell-tags.followExecution.enable` and `jupyter-cell-tags.followExecution.disable` (same two-command toolbar pattern as notebook filter).
- Listener on `onDidChangeNotebookDocument` for start (`startTime` changed, `endTime` absent or newly started) and failure (`success === false` or error MIME output).
- Reveal via `NotebookEditor.revealRange`: `InCenterIfOutsideViewport` while following; after failure, `InCenter` once outputs include the error.
- Activate from [`src/extension.ts`](src/extension.ts) as a core feature (always available, like run groups). Hide the button on filtered `pho-filtered` notebooks.

[`package.json`](package.json):

- Contribute the two commands, activation events, and `notebook/toolbar` entries on the main actions bar (`navigation/execute`), with mutually exclusive `when` clauses for off vs on.
- Icons: `$(eye-closed)` when off, `$(eye)` when on. Titles mention Esc to stop.
- Keybinding: `escape` → disable, `when` includes `notebookEditorFocused && jupyter-cell-tags.followExecution.enabled` and excludes find/suggest/inline-chat so Esc still closes those widgets first.

Docs: [`CHANGELOG.md`](CHANGELOG.md) Unreleased, [`README.md`](README.md) Features list, [`src/test/README.md`](src/test/README.md).

## Tests

- Node unit tests for start/fail detection from `executionSummary`, multi-cell session promotion, and idle timeout. Keep VS Code APIs out of those helpers where possible.
- Host tests: commands registered; enable/disable flips the context key; state is per notebook; disable is a no-op when already off.
- Kernel-gated host tests (`JUPYTER_CELL_TAGS_KERNEL_TESTS=1`): with follow on, Run Tag / a multi-cell execute updates `visibleRanges` toward the later cell; a failing cell in that batch is revealed. Default `npm test` stays kernel-free.
- After TypeScript changes: `npm run compile` and `npm run test:unit`. Run `npm test` for the host command matrix.

## Out of scope

- Following every single-cell execution.
- Persisting the toggle across reloads.
- Pausing follow because the user scrolled; Esc and the toolbar button are the off switches.
- Depending on the removed execution-state proposed API.