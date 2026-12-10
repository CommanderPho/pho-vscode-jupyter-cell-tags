import * as assert from 'assert';
import {
	DEFAULT_GIT_HEAT_MAX_COUNT,
	buildHeatIconSvg,
	countDirtyInRange,
	heatIntensity,
	heatOpacity,
	unionDirtyIndices
} from './outlineGitHeat';

suite('outlineGitHeat', () => {
	test('countDirtyInRange counts indices inside half-open range', () => {
		const dirty = new Set([0, 2, 3, 5, 9]);
		assert.strictEqual(countDirtyInRange({ start: 2, end: 6 }, dirty), 3);
		assert.strictEqual(countDirtyInRange({ start: 0, end: 1 }, dirty), 1);
		assert.strictEqual(countDirtyInRange({ start: 6, end: 9 }, dirty), 0);
	});

	test('countDirtyInRange returns 0 for empty dirty set', () => {
		assert.strictEqual(countDirtyInRange({ start: 0, end: 10 }, []), 0);
	});

	test('heatIntensity is linear and clamped', () => {
		assert.strictEqual(heatIntensity(0), 0);
		assert.strictEqual(heatIntensity(-1), 0);
		assert.strictEqual(heatIntensity(4, 8), 0.5);
		assert.strictEqual(heatIntensity(8, 8), 1);
		assert.strictEqual(heatIntensity(20, 8), 1);
		assert.strictEqual(heatIntensity(1, 0), heatIntensity(1, DEFAULT_GIT_HEAT_MAX_COUNT));
	});

	test('heatOpacity hides cooled icons', () => {
		assert.strictEqual(heatOpacity(0), undefined);
		assert.ok((heatOpacity(0.01) ?? 0) > 0);
		assert.strictEqual(heatOpacity(1), 1);
	});

	test('unionDirtyIndices merges modified and added', () => {
		const dirty = unionDirtyIndices([1, 2], [2, 4]);
		assert.deepStrictEqual([...dirty].sort((a, b) => a - b), [1, 2, 4]);
	});

	test('buildHeatIconSvg returns undefined for zero intensity', () => {
		assert.strictEqual(buildHeatIconSvg(0), undefined);
	});

	test('buildHeatIconSvg encodes color and opacity', () => {
		const svg = buildHeatIconSvg(0.5, '#e74c3c');
		assert.ok(svg);
		assert.ok(svg!.includes('fill="#e74c3c"'));
		assert.ok(svg!.includes('fill-opacity="0.5"'));
	});
});
