import * as vscode from 'vscode';
import {
	DEFAULT_GIT_HEAT_COLOR,
	DEFAULT_GIT_HEAT_MAX_COUNT
} from './outlineGitHeat';
import { log } from '../util/logging';

export const CUSTOM_OUTLINE_SETTINGS_SECTION = 'jupyter-cell-tags.customOutline';

export interface CustomOutlineSettings {
	showCellIndices: boolean;
	showExecutedCells: boolean;
	executedCellColor: string;
	showGitHeat: boolean;
	gitHeatMaxCount: number;
	gitHeatColor: string;
}

type SettingsKey = keyof CustomOutlineSettings;

type WebviewReadyMessage = { type: 'ready' };
type WebviewUpdateMessage = { type: 'update'; key: SettingsKey; value: boolean | number | string };
type WebviewOpenSettingsMessage = { type: 'openSettings' };
type WebviewToExtensionMessage =
	| WebviewReadyMessage
	| WebviewUpdateMessage
	| WebviewOpenSettingsMessage;

const SETTINGS_KEYS: SettingsKey[] = [
	'showCellIndices',
	'showExecutedCells',
	'executedCellColor',
	'showGitHeat',
	'gitHeatMaxCount',
	'gitHeatColor'
];

/** Accept #RGB, #RRGGBB, #RRGGBBAA */
export function isValidOutlineHexColor(value: unknown): value is string {
	return typeof value === 'string' && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value.trim());
}

export function readCustomOutlineSettings(
	config: vscode.WorkspaceConfiguration = vscode.workspace.getConfiguration(CUSTOM_OUTLINE_SETTINGS_SECTION)
): CustomOutlineSettings {
	const maxCount = config.get<number>('gitHeatMaxCount', DEFAULT_GIT_HEAT_MAX_COUNT);
	return {
		showCellIndices: config.get<boolean>('showCellIndices', false),
		showExecutedCells: config.get<boolean>('showExecutedCells', false),
		executedCellColor: config.get<string>('executedCellColor', '#FFFF0033') || '#FFFF0033',
		showGitHeat: config.get<boolean>('showGitHeat', true),
		gitHeatMaxCount:
			typeof maxCount === 'number' && Number.isFinite(maxCount) && maxCount > 0
				? Math.floor(maxCount)
				: DEFAULT_GIT_HEAT_MAX_COUNT,
		gitHeatColor: config.get<string>('gitHeatColor', DEFAULT_GIT_HEAT_COLOR) || DEFAULT_GIT_HEAT_COLOR
	};
}

export function normalizeOutlineSettingValue(
	key: SettingsKey,
	value: unknown
): boolean | number | string | undefined {
	switch (key) {
		case 'showCellIndices':
		case 'showExecutedCells':
		case 'showGitHeat':
			return typeof value === 'boolean' ? value : undefined;
		case 'gitHeatMaxCount': {
			const n = typeof value === 'number' ? value : Number(value);
			if (!Number.isFinite(n) || n < 1) {
				return undefined;
			}
			return Math.floor(n);
		}
		case 'executedCellColor':
		case 'gitHeatColor': {
			if (!isValidOutlineHexColor(value)) {
				return undefined;
			}
			return value.trim();
		}
		default:
			return undefined;
	}
}

let panel: vscode.WebviewPanel | undefined;

/**
 * Open (or reveal) the Custom NB Outline settings webview.
 * Edits write workspace/user config and the outline already live-refreshes on change.
 */
export function showCustomOutlineSettingsPanel(context: vscode.ExtensionContext): void {
	if (panel) {
		panel.reveal(vscode.ViewColumn.Beside, true);
		postState();
		return;
	}

	panel = vscode.window.createWebviewPanel(
		'jupyterCellTags.customOutlineSettings',
		'★ Custom NB Outline Settings',
		{ viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
		{
			enableScripts: true,
			retainContextWhenHidden: true
		}
	);

	panel.webview.html = getHtml(panel.webview);

	const disposables: vscode.Disposable[] = [];
	disposables.push(
		panel.webview.onDidReceiveMessage(async (message: WebviewToExtensionMessage) => {
			await handleMessage(message);
		}),
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (e.affectsConfiguration(CUSTOM_OUTLINE_SETTINGS_SECTION)) {
				postState();
			}
		}),
		panel.onDidDispose(() => {
			panel = undefined;
			for (const d of disposables) {
				d.dispose();
			}
		})
	);

	context.subscriptions.push({
		dispose: () => {
			panel?.dispose();
			panel = undefined;
		}
	});

	log('Custom outline settings panel opened');
	postState();
}

async function handleMessage(message: WebviewToExtensionMessage): Promise<void> {
	if (message.type === 'ready') {
		postState();
		return;
	}

	if (message.type === 'openSettings') {
		await vscode.commands.executeCommand(
			'workbench.action.openSettings',
			`@ext:phohale.pho-vscode-jupyter-cell-tags ${CUSTOM_OUTLINE_SETTINGS_SECTION}`
		);
		return;
	}

	if (message.type !== 'update') {
		return;
	}

	if (!SETTINGS_KEYS.includes(message.key)) {
		return;
	}

	const normalized = normalizeOutlineSettingValue(message.key, message.value);
	if (normalized === undefined) {
		postState();
		return;
	}

	const config = vscode.workspace.getConfiguration(CUSTOM_OUTLINE_SETTINGS_SECTION);
	const current = config.get(message.key);
	if (current === normalized) {
		return;
	}

	await config.update(message.key, normalized, vscode.ConfigurationTarget.Global);
	log(`Custom outline setting ${message.key}=${JSON.stringify(normalized)}`);
}

function postState(): void {
	if (!panel) {
		return;
	}
	void panel.webview.postMessage({
		type: 'state',
		settings: readCustomOutlineSettings()
	});
}

function getNonce(): string {
	const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	let nonce = '';
	for (let i = 0; i < 32; i++) {
		nonce += chars.charAt(Math.floor(Math.random() * chars.length));
	}
	return nonce;
}

function getHtml(webview: vscode.Webview): string {
	const nonce = getNonce();
	const csp = [
		`default-src 'none'`,
		`style-src ${webview.cspSource} 'unsafe-inline'`,
		`script-src 'nonce-${nonce}'`
	].join('; ');

	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="${csp}">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>Custom NB Outline Settings</title>
	<style>
		body {
			font-family: var(--vscode-font-family);
			font-size: var(--vscode-font-size);
			color: var(--vscode-foreground);
			background-color: var(--vscode-editor-background);
			padding: 14px 16px 20px;
			margin: 0;
			max-width: 420px;
		}
		h1 {
			font-size: 13px;
			font-weight: 600;
			margin: 0 0 12px;
		}
		.muted {
			color: var(--vscode-descriptionForeground);
			font-size: 12px;
			margin: 0 0 16px;
			line-height: 1.4;
		}
		section {
			margin-bottom: 18px;
		}
		h2 {
			font-size: 11px;
			font-weight: 600;
			text-transform: uppercase;
			letter-spacing: 0.04em;
			color: var(--vscode-descriptionForeground);
			margin: 0 0 8px;
		}
		.row {
			display: flex;
			align-items: center;
			gap: 8px;
			margin: 6px 0;
			min-height: 24px;
		}
		.row label.grow {
			flex: 1;
			cursor: pointer;
			user-select: none;
		}
		.field-label {
			flex: 1;
			color: var(--vscode-foreground);
		}
		input[type="checkbox"] {
			accent-color: var(--vscode-focusBorder);
		}
		input[type="number"],
		input[type="text"],
		input[type="color"] {
			font-family: var(--vscode-font-family);
			font-size: var(--vscode-font-size);
			color: var(--vscode-input-foreground);
			background: var(--vscode-input-background);
			border: 1px solid var(--vscode-input-border, transparent);
			border-radius: 2px;
			padding: 3px 6px;
		}
		input[type="number"] {
			width: 72px;
		}
		input[type="text"].hex {
			width: 110px;
			font-variant-numeric: tabular-nums;
		}
		input[type="color"] {
			width: 32px;
			height: 24px;
			padding: 0;
			cursor: pointer;
		}
		input.invalid {
			border-color: var(--vscode-inputValidation-errorBorder, #f14c4c);
		}
		.hint {
			color: var(--vscode-descriptionForeground);
			font-size: 11px;
			margin-top: 2px;
			margin-left: 22px;
		}
		.actions {
			display: flex;
			gap: 8px;
			margin-top: 8px;
		}
		button {
			font-family: var(--vscode-font-family);
			font-size: var(--vscode-font-size);
			padding: 4px 12px;
			border: 1px solid var(--vscode-button-border, transparent);
			border-radius: 2px;
			cursor: pointer;
			background: var(--vscode-button-secondaryBackground);
			color: var(--vscode-button-secondaryForeground);
		}
		button:hover {
			background: var(--vscode-button-secondaryHoverBackground);
		}
		.status {
			margin-top: 12px;
			min-height: 1.2em;
			font-size: 12px;
			color: var(--vscode-descriptionForeground);
		}
		.status.flash {
			color: var(--vscode-charts-green, #89d185);
		}
	</style>
</head>
<body>
	<h1>★ Custom NB Outline</h1>
	<p class="muted">Changes apply immediately to the outline view.</p>

	<section>
		<h2>Display</h2>
		<div class="row">
			<input type="checkbox" id="showCellIndices" data-key="showCellIndices">
			<label class="grow" for="showCellIndices">Show cell indices</label>
		</div>
		<div class="row">
			<input type="checkbox" id="showExecutedCells" data-key="showExecutedCells">
			<label class="grow" for="showExecutedCells">Show executed-cell markers</label>
		</div>
		<div class="row">
			<span class="field-label">Executed marker color</span>
			<input type="color" id="executedCellColorPicker" title="Pick RGB">
			<input type="text" class="hex" id="executedCellColor" data-key="executedCellColor" spellcheck="false" placeholder="#FFFF0033">
		</div>
		<div class="hint">Supports #RGB, #RRGGBB, or #RRGGBBAA</div>
	</section>

	<section>
		<h2>Git heat</h2>
		<div class="row">
			<input type="checkbox" id="showGitHeat" data-key="showGitHeat">
			<label class="grow" for="showGitHeat">Color headings by git changes vs HEAD</label>
		</div>
		<div class="row">
			<span class="field-label">Full heat at dirty-cell count</span>
			<input type="number" id="gitHeatMaxCount" data-key="gitHeatMaxCount" min="1" step="1">
		</div>
		<div class="hint">Higher values keep large dirty notebooks from looking all-red</div>
		<div class="row">
			<span class="field-label">Peak heat color</span>
			<input type="color" id="gitHeatColorPicker" title="Pick RGB">
			<input type="text" class="hex" id="gitHeatColor" data-key="gitHeatColor" spellcheck="false" placeholder="#e74c3c">
		</div>
	</section>

	<div class="actions">
		<button type="button" id="openSettingsBtn">Open in Settings…</button>
	</div>
	<div class="status" id="status"></div>

	<script nonce="${nonce}">
		const vscode = acquireVsCodeApi();
		const statusEl = document.getElementById('status');
		let applying = false;
		let statusTimer;

		const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

		function flash(text) {
			statusEl.textContent = text;
			statusEl.classList.add('flash');
			clearTimeout(statusTimer);
			statusTimer = setTimeout(() => {
				statusEl.textContent = '';
				statusEl.classList.remove('flash');
			}, 1200);
		}

		function toRgb6(hex) {
			const h = (hex || '').trim();
			if (/^#[0-9a-fA-F]{8}$/.test(h)) { return '#' + h.slice(1, 7); }
			if (/^#[0-9a-fA-F]{6}$/.test(h)) { return h; }
			if (/^#[0-9a-fA-F]{3}$/.test(h)) {
				return '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
			}
			return '#e74c3c';
		}

		function postUpdate(key, value) {
			vscode.postMessage({ type: 'update', key: key, value: value });
			flash('Updated');
		}

		function bindCheckbox(id) {
			const el = document.getElementById(id);
			el.addEventListener('change', () => {
				if (applying) { return; }
				postUpdate(el.dataset.key, el.checked);
			});
		}

		function bindNumber(id) {
			const el = document.getElementById(id);
			const commit = () => {
				if (applying) { return; }
				const n = Number(el.value);
				if (!Number.isFinite(n) || n < 1) {
					el.classList.add('invalid');
					return;
				}
				el.classList.remove('invalid');
				postUpdate(el.dataset.key, Math.floor(n));
			};
			el.addEventListener('change', commit);
			el.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') { commit(); }
			});
		}

		function bindHex(textId, pickerId) {
			const text = document.getElementById(textId);
			const picker = document.getElementById(pickerId);
			const commitText = () => {
				if (applying) { return; }
				const v = text.value.trim();
				if (!HEX_RE.test(v)) {
					text.classList.add('invalid');
					return;
				}
				text.classList.remove('invalid');
				picker.value = toRgb6(v);
				postUpdate(text.dataset.key, v);
			};
			text.addEventListener('change', commitText);
			text.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') { commitText(); }
			});
			picker.addEventListener('input', () => {
				if (applying) { return; }
				const prev = text.value.trim();
				let next = picker.value;
				if (/^#[0-9a-fA-F]{8}$/.test(prev)) {
					next = picker.value + prev.slice(7);
				}
				text.value = next;
				text.classList.remove('invalid');
				postUpdate(text.dataset.key, next);
			});
		}

		function applyState(settings) {
			applying = true;
			try {
				document.getElementById('showCellIndices').checked = !!settings.showCellIndices;
				document.getElementById('showExecutedCells').checked = !!settings.showExecutedCells;
				document.getElementById('showGitHeat').checked = !!settings.showGitHeat;
				document.getElementById('gitHeatMaxCount').value = String(settings.gitHeatMaxCount);
				document.getElementById('executedCellColor').value = settings.executedCellColor;
				document.getElementById('gitHeatColor').value = settings.gitHeatColor;
				document.getElementById('executedCellColorPicker').value = toRgb6(settings.executedCellColor);
				document.getElementById('gitHeatColorPicker').value = toRgb6(settings.gitHeatColor);
				document.getElementById('executedCellColor').classList.remove('invalid');
				document.getElementById('gitHeatColor').classList.remove('invalid');
				document.getElementById('gitHeatMaxCount').classList.remove('invalid');
			} finally {
				applying = false;
			}
		}

		bindCheckbox('showCellIndices');
		bindCheckbox('showExecutedCells');
		bindCheckbox('showGitHeat');
		bindNumber('gitHeatMaxCount');
		bindHex('executedCellColor', 'executedCellColorPicker');
		bindHex('gitHeatColor', 'gitHeatColorPicker');

		document.getElementById('openSettingsBtn').addEventListener('click', () => {
			vscode.postMessage({ type: 'openSettings' });
		});

		window.addEventListener('message', (event) => {
			const msg = event.data;
			if (msg && msg.type === 'state' && msg.settings) {
				applyState(msg.settings);
			}
		});

		vscode.postMessage({ type: 'ready' });
	</script>
</body>
</html>`;
}
