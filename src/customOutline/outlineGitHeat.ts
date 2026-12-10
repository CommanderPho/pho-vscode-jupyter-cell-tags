/** Default count that maps to full heat intensity */
export const DEFAULT_GIT_HEAT_MAX_COUNT = 8;

/** Peak heat color (matches tag hot red) */
export const DEFAULT_GIT_HEAT_COLOR = '#e74c3c';

/** Debounce for expensive git vs HEAD outline heat refreshes */
export const GIT_HEAT_DEBOUNCE_MS = 900;

/** Below this opacity, treat as no heat */
const MIN_VISIBLE_OPACITY = 0.12;

export interface CellRangeLike {
	start: number;
	end: number;
}

/**
 * Count dirty (modified/added) cell indices that fall in [range.start, range.end).
 */
export function countDirtyInRange(range: CellRangeLike, dirtyIndices: Iterable<number>): number {
	const start = range.start;
	const end = range.end;
	let count = 0;
	for (const idx of dirtyIndices) {
		if (idx >= start && idx < end) {
			count++;
		}
	}
	return count;
}

/**
 * Linear intensity in [0, 1] from dirty count, clamped to maxCount.
 * Returns 0 when count <= 0 or maxCount is invalid (falls back to default max).
 */
export function heatIntensity(count: number, maxCount: number = DEFAULT_GIT_HEAT_MAX_COUNT): number {
	if (!Number.isFinite(count) || count <= 0) {
		return 0;
	}
	const safeMax = Number.isFinite(maxCount) && maxCount > 0 ? maxCount : DEFAULT_GIT_HEAT_MAX_COUNT;
	return Math.max(0, Math.min(1, count / safeMax));
}

/**
 * Opacity for SVG fill from heat intensity. Returns undefined when too cool to show.
 */
export function heatOpacity(intensity: number): number | undefined {
	if (!Number.isFinite(intensity) || intensity <= 0) {
		return undefined;
	}
	// Keep a visible floor so low counts still read as "warm"
	const opacity = Math.max(MIN_VISIBLE_OPACITY, Math.min(1, intensity));
	return opacity;
}

/**
 * Build a colored circle SVG markup for outline heat icons.
 * Returns undefined when intensity is 0 / too cool (caller keeps the level ThemeIcon).
 */
export function buildHeatIconSvg(
	intensity: number,
	color: string = DEFAULT_GIT_HEAT_COLOR
): string | undefined {
	const opacity = heatOpacity(intensity);
	if (opacity === undefined) {
		return undefined;
	}
	const safeColor = sanitizeHexColor(color) ?? DEFAULT_GIT_HEAT_COLOR;
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">` +
		`<circle cx="8" cy="8" r="6" fill="${safeColor}" fill-opacity="${opacity}"/>` +
		`</svg>`
	);
}

/**
 * Union modified + added cell indices from a git cell diff.
 */
export function unionDirtyIndices(modified: Iterable<number>, added: Iterable<number>): Set<number> {
	const dirty = new Set<number>();
	for (const idx of modified) {
		dirty.add(idx);
	}
	for (const idx of added) {
		dirty.add(idx);
	}
	return dirty;
}

function sanitizeHexColor(color: string): string | undefined {
	if (typeof color !== 'string') {
		return undefined;
	}
	const trimmed = color.trim();
	// Accept #RGB, #RRGGBB, #RRGGBBAA
	if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) {
		return trimmed;
	}
	return undefined;
}
