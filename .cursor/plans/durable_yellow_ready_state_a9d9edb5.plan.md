---
name: Durable yellow ready state
overview: Stop treating a healthy durable server as “this notebook is on a durable kernel.” Show yellow when the server is ready but the notebook has no active durable kernel, and turn green only after that notebook is actually running on a durable kernel.
todos:
  - id: detect-durable-kernel
    content: Detect an active notebook kernel that belongs to the durable server via getKernel + /api/sessions
    status: completed
  - id: yellow-icon-command
    content: Add yellow Durable toolbar command/icon and split when-clauses from the green in-use state
    status: completed
  - id: statusbar-colors
    content: Color the Durable status bar yellow until the notebook is on an active durable kernel; green only then
    status: completed
  - id: docs-check
    content: Update changelog and verify first-open yellow, local-kernel yellow, durable-kernel green
    status: completed
isProject: false
---

# Durable yellow until the notebook kernel is durable

## Problem

The toolbar and status bar currently turn **green** as soon as the durable **server** is healthy. Your screenshot shows that on first open: green Durable, status bar `Durable :5672`, and a local kernel label `Python 3.9.13`, with no cells run. Green currently means “server up,” which looks like the notebook is already using the durable server.

Green should mean: this notebook has an **active kernel**, and that kernel is **on the durable server**.

## Visual states

- **Red Select**: durable server is not healthy, and the notebook is not on an active durable kernel. Same inactive look as today.
- **Yellow Durable**: durable server is healthy, but the notebook has no active durable kernel. This is the first-open / local-kernel / not-yet-run state.
- **Green Durable**: the notebook has an active kernel, and that kernel belongs to the durable server.

Status bar colors follow the same three states. Server health stays available in the tooltip (`Health: up/down`). Start/Stop menu logic keeps using server health (`healthy` / `managed`), not the new green rule.

```mermaid
flowchart TD
  openNb[Notebook open]
  serverUp{Durable server healthy?}
  activeKernel{Notebook has active kernel?}
  durableKernel{That kernel is on durable server?}
  red[Red Select]
  yellow[Yellow Durable]
  green[Green Durable]
  openNb --> serverUp
  serverUp -->|no| red
  serverUp -->|yes| activeKernel
  activeKernel -->|no| yellow
  activeKernel -->|yes| durableKernel
  durableKernel -->|no| yellow
  durableKernel -->|yes| green
```

## Detect an active durable kernel

Do not use Make Kernel Robust’s `_pho_robust_kernel` sentinel. A normal durable kernel is durable before it is made robust.

In [`src/externalKernel/statusMonitor.ts`](src/externalKernel/statusMonitor.ts):

1. `kernels.getKernel(notebook.uri)` — no kernel means not green. This matches “no cells run yet.”
2. If a kernel exists, ask the durable server for sessions (`GET /api/sessions`) and treat the notebook as durable when a session path matches the open notebook.
3. Add `listServerSessions()` in [`src/externalKernel/durableServerApi.ts`](src/externalKernel/durableServerApi.ts). Match notebook path against the server cwd from [`DurableServerManager`](src/externalKernel/DurableServerManager.ts) (workspace folder).

Set a new context key `jupyter-cell-tags.externalKernel.notebookDurableKernel`. Keep `healthy` as server health.

## Toolbar and icons

Notebook toolbar icons are static per command, so add a yellow command that opens the same Durable menu:

- [`media/durable-kernel-ready.svg`](media/durable-kernel-ready.svg): yellow frame/badge, same glyph as the existing red/green icons.
- New command `jupyter-cell-tags.externalKernel.statusMenuReady` in [`package.json`](package.json) and [`src/externalKernel/startup.ts`](src/externalKernel/startup.ts), same handler as `statusMenu`.
- Toolbar when-clauses in [`package.json`](package.json):
  - red `selectKernel`: `!healthy && !notebookDurableKernel`
  - yellow `statusMenuReady`: `healthy && !notebookDurableKernel`
  - green `statusMenu`: `notebookDurableKernel`

[`src/externalKernel/statusMonitor.ts`](src/externalKernel/statusMonitor.ts) status bar:

- green only if `notebookDurableKernel`
- yellow (`charts.yellow`) if server healthy but notebook is not on a durable kernel
- red/error if server is down

## Tests and docs

- Unit-test session path matching if that helper is extracted.
- Keep Start/Stop when-clauses tied to server `healthy` / `managed`.
- Note the yellow/green meaning in [`CHANGELOG.md`](CHANGELOG.md).

## Manual check

- Open a notebook with the durable server already running and no cells executed: yellow Durable, not green.
- Run a cell on a local kernel: still yellow.
- Select/attach a durable kernel and run or start it: green.
- Stop the durable server: red Select, unless a durable kernel is somehow still active.