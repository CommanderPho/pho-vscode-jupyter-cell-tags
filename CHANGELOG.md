# Change Log

All notable changes to the "jupyter-cell-tags" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## Unreleased

- **Follow Executing Cells** adds a notebook toolbar toggle. When it is on, multi-cell runs (Run All, Run Tag, Run Group, Run Below, and similar batches) scroll the notebook to each cell as it starts, and a failed cell in that batch is revealed so the error output is in view. Esc turns following off while the notebook is focused. The toggle is per notebook and lasts for the current session. The toolbar button uses an on/off switch icon so the current state is visible.
- **Select Durable Kernel** attaches a kernelspec from the durable Jupyter server directly, so Windows no longer opens the stock kernel picker that flashes empty console windows while it probes local Pythons. After you choose a durable kernelspec, the notebook attaches that kernel without a second Jupyter environment picker. Durable server probes and startup also use windowless Python launchers on Windows.
- **Select Durable Kernel** shows a progress notification while it prepares the durable server, starts it if needed, reads kernelspecs, and attaches the notebook kernel.
- Durable Jupyter now tracks one runtime snapshot for the server, notebook kernel, and durable session. The toolbar, status bar, and Durable menu all follow that snapshot: green and **Make Kernel Robust** hidden only when the notebook is actually durable-ready. Attach waits until that ready state, hidden Jupyter pickers time out instead of hanging, and the Durable Jupyter log records state changes, picker rows, and wait reasons.
- **Make Kernel Robust** converts a notebook already running on a normal VS Code kernel onto the durable Jupyter server. VS Code still kills the original local process, so restorable variables are checkpointed and restored on the durable kernel, then the notebook reconnects after restart. The command and reconnect path turn off with `features.durableKernel`. **Make Kernel Robust** appears in the Durable menu when the notebook has a live local Python kernel. If Jupyter blocks kernel API access, the command asks you to trust the workspace or grant access in **Jupyter: Manage Access To Jupyter Kernels**.
- The Durable Jupyter menu and command palette now follow server state: **Start** hides while the managed server is healthy, **Stop** and **Copy URL** appear only when they apply, and a down managed server offers **Restart**.
- The Durable toolbar button and status bar stay **yellow** while the durable server is ready but the notebook is not running on a durable kernel. They turn **green** only when that notebook has an active durable kernel.
- **Select Durable Kernel** now attaches the controller Jupyter returns, so running cells uses the durable server instead of staying on the local kernel. Jupyter kernel API calls also identify this extension when the repo is opened through a symlink, so **Make Kernel Robust** can request access and run.
- **Make Kernel Robust** loads its checkpoint helper inside the live kernel without running the helper's command-line entry point, so the probe no longer fails with `Usage: checkpointNamespace.py selftest`.
- **Make Kernel Robust** writes its full progress, kernel probe/dump/restore output, and failure details to the **Durable Jupyter** output channel opened by **Show Log**. Progress stages such as **Selecting durable kernel…** are written to that channel as they happen. **Show Log** still appends the durable server log file tail when opened.
- If a notebook has never run a cell, the first run now starts that work on the durable Jupyter server using the kernel already shown in the notebook kernel dropdown. Durable attach no longer asks you to pick the kernel again, and it no longer opens Jupyter's server/kernel pickers for that automatic attach.
- After a tag is added to a cell, neighboring cells (within 5) show a one-click `+?` suggestion for that tag for 10 seconds (`tagSuggestionTimeoutSeconds`). Applying a suggestion moves the origin cell and restarts the timeout.
- Bundle the extension into a single `out/extension.js` file so the VSIX loads one JavaScript file instead of the unbundled `out/` tree.
- Open matching cells from the active notebook in a read-only filtered tab (no outputs) with a criteria bar on top.
- Optional tag color cell borders (`features.tagColorCellBorders`, default off): a thin box around a cell for the first tag with a set color, plus extra left/right stripes for additional colored tags.

## 0.7.4

- Uninstall the official Microsoft Jupyter Cell Tags pack member (`ms-toolsai.vscode-jupyter-cell-tags`) after the Jupyter dependency is installed, and offer a window reload.

## 0.7.2

- Feature flags under **Features** so Jumpbacks, Custom Outline, Git Diff, Dependency Chain, Notebook Filter, Durable Kernel, and related tools can be toggled independently.
- Explorer views: All Notebook Tags, Jumpbacks, Custom NB Outline, Executed Cells, Git Modified Cells, Dependency Chain, and Notebook Cell Filter.
- Durable Jupyter server that survives Extension Host restart, with kernel picker integration.
- Tag color, hot-age fade, sort order, rename, and remove-from-all-cells from the All Notebook Tags view.
- Git diff highlights and a Git Modified Cells list vs HEAD or a chosen commit.
- Notebook cell filter/collapse by criteria, jumpbacks for cells and text lines, and dependency-chain highlighting.
- Emoji prefixes on custom views, related settings, and commands.

## 0.5.9

- Added colored tags
