import * as assert from 'assert';
import {
	CellSummary,
	computeMoveSectionDown,
	computeMoveSectionUp,
	expandSelectionToSections,
	getSectionRangeAt,
	mergeRanges,
	parseCellHeading,
	resolveContiguousSectionRange,
} from './sectionUtils';

function md(text: string): CellSummary {
	return { isMarkup: true, text };
}

function code(text = 'x = 1'): CellSummary {
	return { isMarkup: false, text };
}

suite('sectionUtils', () => {
	const notebook: CellSummary[] = [
		md('intro preamble'),   // 0: preamble
		md('# Section A'),      // 1: H1 A
		code('a1'),             // 2
		md('## Sub A1'),        // 3: H2 A1
		code('a1_code'),        // 4
		md('## Sub A2'),        // 5: H2 A2
		code('a2_code'),        // 6
		md('# Section B'),      // 7: H1 B
		code('b1'),             // 8
		md('# Empty Section C') // 9: H1 C (no children)
	];

	test('parseCellHeading extracts level and text only from markup cells', () => {
		assert.deepStrictEqual(parseCellHeading(md('## Hello World')), { level: 2, text: 'Hello World' });
		assert.deepStrictEqual(parseCellHeading(md('### Trailing ###')), { level: 3, text: 'Trailing' });
		assert.strictEqual(parseCellHeading(md('plain markdown')), undefined);
		assert.strictEqual(parseCellHeading(code('# comment in code')), undefined);
	});

	test('getSectionRangeAt works on heading, child cell, preamble, and childless heading', () => {
		assert.deepStrictEqual(getSectionRangeAt(notebook, 0), { start: 0, end: 1 });
		assert.deepStrictEqual(getSectionRangeAt(notebook, 1), { start: 1, end: 7 });
		assert.deepStrictEqual(getSectionRangeAt(notebook, 2), { start: 1, end: 7 });
		assert.deepStrictEqual(getSectionRangeAt(notebook, 3), { start: 3, end: 5 });
		assert.deepStrictEqual(getSectionRangeAt(notebook, 4), { start: 3, end: 5 });
		assert.deepStrictEqual(getSectionRangeAt(notebook, 6), { start: 5, end: 7 });
		assert.deepStrictEqual(getSectionRangeAt(notebook, 7), { start: 7, end: 9 });
		assert.deepStrictEqual(getSectionRangeAt(notebook, 8), { start: 7, end: 9 });
		assert.deepStrictEqual(getSectionRangeAt(notebook, 9), { start: 9, end: 10 });
		assert.strictEqual(getSectionRangeAt(notebook, -1), undefined);
		assert.strictEqual(getSectionRangeAt(notebook, 10), undefined);
	});

	test('mergeRanges coalesces overlapping and adjacent ranges', () => {
		assert.deepStrictEqual(
			mergeRanges([
				{ start: 5, end: 7 },
				{ start: 1, end: 3 },
				{ start: 3, end: 5 },
				{ start: 8, end: 8 }, // empty
			]),
			[
				{ start: 1, end: 7 },
			]
		);
	});

	test('expandSelectionToSections expands partial and multi-range selections to full sections', () => {
		// Selecting cell 4 (inside Sub A1) and cell 8 (inside Section B)
		assert.deepStrictEqual(
			expandSelectionToSections(notebook, [
				{ start: 4, end: 5 },
				{ start: 8, end: 9 },
			]),
			[
				{ start: 3, end: 5 },
				{ start: 7, end: 9 },
			]
		);

		// Selecting cell 4..6 (Sub A1 + Sub A2) coalesces into [3, 7)
		assert.deepStrictEqual(
			expandSelectionToSections(notebook, [{ start: 4, end: 6 }]),
			[{ start: 3, end: 7 }]
		);
	});

	test('resolveContiguousSectionRange detects single contiguous vs disjoint sections', () => {
		assert.deepStrictEqual(
			resolveContiguousSectionRange(notebook, [{ start: 4, end: 6 }]),
			{ range: { start: 3, end: 7 } }
		);
		assert.deepStrictEqual(
			resolveContiguousSectionRange(notebook, [
				{ start: 4, end: 5 },
				{ start: 8, end: 9 },
			]),
			{ nonContiguous: true }
		);
	});

	test('computeMoveSectionUp moves sibling H1 section before previous H1 including its children', () => {
		const plan = computeMoveSectionUp(notebook, { start: 7, end: 9 });
		assert.ok('reorderedIndices' in plan);
		assert.strictEqual(plan.replaceStart, 1);
		assert.strictEqual(plan.replaceEnd, 9);
		assert.deepStrictEqual(plan.reorderedIndices, [7, 8, 1, 2, 3, 4, 5, 6]);
		assert.deepStrictEqual(plan.newSelection, { start: 1, end: 3 });
	});

	test('computeMoveSectionUp moves sibling H2 section before previous H2', () => {
		const plan = computeMoveSectionUp(notebook, { start: 5, end: 7 });
		assert.ok('reorderedIndices' in plan);
		assert.strictEqual(plan.replaceStart, 3);
		assert.strictEqual(plan.replaceEnd, 7);
		assert.deepStrictEqual(plan.reorderedIndices, [5, 6, 3, 4]);
		assert.deepStrictEqual(plan.newSelection, { start: 3, end: 5 });
	});

	test('computeMoveSectionUp blocks when at top or at top of parent section', () => {
		assert.deepStrictEqual(computeMoveSectionUp(notebook, { start: 0, end: 1 }), { reason: 'at-top' });
		assert.deepStrictEqual(computeMoveSectionUp(notebook, { start: 3, end: 5 }), { reason: 'at-parent-top' });
	});

	test('computeMoveSectionDown moves H1 section past next H1 section', () => {
		const plan = computeMoveSectionDown(notebook, { start: 1, end: 7 });
		assert.ok('reorderedIndices' in plan);
		assert.strictEqual(plan.replaceStart, 1);
		assert.strictEqual(plan.replaceEnd, 9);
		assert.deepStrictEqual(plan.reorderedIndices, [7, 8, 1, 2, 3, 4, 5, 6]);
		assert.deepStrictEqual(plan.newSelection, { start: 3, end: 9 });
	});

	test('computeMoveSectionDown moves H2 section past next H2 section', () => {
		const plan = computeMoveSectionDown(notebook, { start: 3, end: 5 });
		assert.ok('reorderedIndices' in plan);
		assert.strictEqual(plan.replaceStart, 3);
		assert.strictEqual(plan.replaceEnd, 7);
		assert.deepStrictEqual(plan.reorderedIndices, [5, 6, 3, 4]);
		assert.deepStrictEqual(plan.newSelection, { start: 5, end: 7 });
	});

	test('computeMoveSectionDown blocks when at bottom or at bottom of parent section', () => {
		assert.deepStrictEqual(computeMoveSectionDown(notebook, { start: 9, end: 10 }), { reason: 'at-bottom' });
		assert.deepStrictEqual(computeMoveSectionDown(notebook, { start: 5, end: 7 }), { reason: 'at-parent-bottom' });
	});
});
