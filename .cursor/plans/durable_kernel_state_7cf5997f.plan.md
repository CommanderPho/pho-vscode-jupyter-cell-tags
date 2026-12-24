---
name: Durable kernel state
overview: Replace the scattered durable-kernel checks with one runtime state model so toolbar color, menu actions, attach, and the Jupyter kernel picker all follow the same notebook/server truth, and log every transition plus any wait or retry.
todos:
  - id: runtime-snapshot
    content: Add DurableRuntime snapshot as the single durable server/notebook/kernel/session state
    status: completed
  - id: attach-until-ready
    content: Rewrite attach and hidden Jupyter picker so success requires durable-ready, with timeouts and no hang
    status: completed
  - id: ui-from-snapshot
    content: Drive toolbar, status bar, context keys, and Durable menu from the snapshot, including Make Kernel Robust visibility
    status: completed
  - id: durable-logging
    content: Log snapshot transitions, attach waits, picker items, and mismatch reasons to the Durable Jupyter channel
    status: completed
  - id: tests-docs
    content: Add unit tests for snapshot/menu/picker behavior, update changelog and test README, compile and run unit tests
    status: completed
isProject: false
---

# Rewrite durable kernel state

## What is going wrong

The Durable UI currently infers state from separate probes that can disagree:

- Toolbar/status green in [`src/externalKernel/statusMonitor.ts`](src/externalKernel/statusMonitor.ts) is true when `/api/sessions` matches the notebook path. It does not require a live Jupyter kernel, and it does not require that kernel to be idle.
- The Durable menu in [`src/externalKernel/startup.ts`](src/externalKernel/startup.ts) offers **Make Kernel Robust** whenever [`notebookKernelCanBeMadeRobust`](src/externalKernel/makeRobust.ts) sees any Python kernel. That is why a green Durable notebook can still show a convert action.
- Attach in [`src/externalKernel/attachDurableKernel.ts`](src/externalKernel/attachDurableKernel.ts) can return as soon as Jupyter’s collection command returns a controller. The latest change no longer waits for a settled session, and [`selectDurableKernelThroughJupyter`](src/externalKernel/jupyterRemoteKernelSelect.ts) returns `true` even if `notebook.selectKernel` failed.
- Hidden Jupyter pickers in [`jupyterRemoteKernelSelect.ts`](src/externalKernel/jupyterRemoteKernelSelect.ts) poll for 8s, then stop polling without accepting or cancelling. If the kernelspec label does not match, `jupyter.kernel.selectJupyterServerKernel` can hang and the notebook kernel picker keeps spinning. The hang is not logged.
- Durable Jupyter output records server start/rehydrate, but not the derived notebook state, kernel status, session match, picker items, or why a wait is still looping. Attach currently logs through the Make Kernel Robust prefix.

```mermaid
flowchart TD
  observe[Observe server health Jupyter kernel durable sessions]
  snapshot[DurableRuntime snapshot]
  ui[Toolbar status menu]
  attach[Attach or skip]
  log[Durable Jupyter log]
  observe --> snapshot
  snapshot --> ui
  snapshot --> attach
  snapshot --> log
```

## Target state model

Add [`src/externalKernel/durableRuntime.ts`](src/externalKernel/durableRuntime.ts) as the single source of truth. One snapshot per refresh:

- Server: none / starting / up / down, URL, managed vs connected
- Notebook: none / no kernel / local kernel / attaching / durable connecting / durable ready
- Kernel: missing, language, status
- Session: matching durable session id and kernel id, or the mismatch reason
- UI: red Select, yellow Durable, green Durable
- Menu flags: start/restart, stop, copy, select, make robust

Green means all of these are true: durable server is up, this notebook has a live Jupyter kernel whose status is not `starting`/`unknown`, and that notebook has a matching durable-server session whose kernel still exists on the server.

Yellow means the server is up but the notebook is not yet in that durable-ready state.

**Make Kernel Robust** appears only when the snapshot says the notebook has a live local Python kernel. It stays hidden when the notebook is already durable-ready.

Keep spawn/rehydrate/stop in [`DurableServerManager.ts`](src/externalKernel/DurableServerManager.ts). The runtime reads the manager; it does not replace process management.

## Attach until the kernel is actually durable

Rewrite attach so it is driven by the runtime, not by “Jupyter returned a controller id”:

1. Refresh the snapshot. If already durable-ready, log that and return.
2. If the notebook has no kernel or has never run, attach the displayed kernelspec to the durable server.
3. If the notebook has a live local kernel, do not silently switch; leave it yellow and let the menu offer Make Kernel Robust.
4. Select the Jupyter controller, then wait until the snapshot becomes durable-ready or a timeout fires.
5. Treat attach as failed unless `notebook.selectKernel` succeeded **and** the wait reached durable-ready.

Hidden picker rules:

- Log every picker title and item list.
- If no row matches, cancel the hidden picker and fail that attempt instead of hanging.
- Restore `createQuickPick` / `showQuickPick` in `finally`, including timeout and cancel paths.
- Do not retry collection extension ids forever; log each attempt and stop.

First-run attach in [`ensureDurableKernelForFirstRun`](src/externalKernel/attachDurableKernel.ts) stays limited to notebooks that have not run yet, so a live local kernel is not replaced without Make Kernel Robust.

## UI and logging follow the snapshot

- [`statusMonitor.ts`](src/externalKernel/statusMonitor.ts) becomes a subscriber: colors, context keys, and tooltip come from the runtime snapshot.
- [`durableStatusMenu.ts`](src/externalKernel/durableStatusMenu.ts) builds items from snapshot menu flags, including hiding Make Kernel Robust when the notebook is already durable.
- Add [`src/externalKernel/durableLog.ts`](src/externalKernel/durableLog.ts) and write every durable event to the Durable Jupyter channel with a `[durable]` prefix.
- Log snapshot transitions: server health, kernel status, session match/mismatch, attach start/wait/success/fail, hidden-picker items, and wait loops (`still waiting: kernel status=starting, session=none, elapsed=…`).
- Keep Make Kernel Robust probe/dump/restore logs, but stop using that prefix for ordinary durable attach.

## Tests and docs

- Unit-test snapshot derivation: session without live kernel is not green; live local kernel is not green; matching session plus idle kernel is green; Make Kernel Robust only for local kernels.
- Unit-test hidden-picker timeout/cancel behavior and menu items from snapshot flags.
- Update [`CHANGELOG.md`](CHANGELOG.md) and [`src/test/README.md`](src/test/README.md).
- After TypeScript changes, run `npm run compile` and `npm run test:unit`.

## Manual check

- Open a never-run notebook with the durable server up: yellow, picker not spinning, menu does not claim the kernel is already durable.
- First cell run attaches durable: picker settles, toolbar/status turn green, menu no longer offers Make Kernel Robust.
- Notebook already running a local kernel: yellow, Make Kernel Robust available.
- Durable Jupyter log shows the snapshot and, if attach waits, the reason it is still waiting.