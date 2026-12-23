import * as assert from 'assert';
import {
	DEFAULT_TAG_SUGGESTION_TIMEOUT_SECONDS,
	TAG_SUGGESTION_NEIGHBOR_RADIUS,
	TagSuggestionStore,
	shouldShowTagSuggestion,
	suggestionChipText,
	toUnicodeItalic,
} from './tagSuggestions';

suite('tag suggestion helpers', () => {
	test('converts Latin letters to Unicode italic and leaves other characters', () => {
		assert.strictEqual(toUnicodeItalic('Tag-1'), '𝑇𝑎𝑔-1');
		assert.strictEqual(toUnicodeItalic('html'), 'ℎ𝑡𝑚𝑙');
		assert.strictEqual(toUnicodeItalic('run_group'), '𝑟𝑢𝑛_𝑔𝑟𝑜𝑢𝑝');
	});

	test('builds the +? suggestion chip label', () => {
		assert.strictEqual(suggestionChipText('plot'), '+? 𝑝𝑙𝑜𝑡');
	});

	test('shows a suggestion only on untagged neighbors within the radius', () => {
		const now = 1_000;
		const expiresAt = now + DEFAULT_TAG_SUGGESTION_TIMEOUT_SECONDS * 1000;
		const base = {
			originIndex: 5,
			cellHasTag: false,
			expiresAt,
			now,
			radius: TAG_SUGGESTION_NEIGHBOR_RADIUS,
		};

		assert.strictEqual(shouldShowTagSuggestion({ ...base, cellIndex: 5 }), false);
		assert.strictEqual(shouldShowTagSuggestion({ ...base, cellIndex: 4 }), true);
		assert.strictEqual(shouldShowTagSuggestion({ ...base, cellIndex: 0 }), true);
		assert.strictEqual(shouldShowTagSuggestion({ ...base, cellIndex: 10 }), true);
		assert.strictEqual(shouldShowTagSuggestion({ ...base, cellIndex: 11 }), false);
		assert.strictEqual(shouldShowTagSuggestion({ ...base, cellIndex: 4, cellHasTag: true }), false);
		assert.strictEqual(shouldShowTagSuggestion({ ...base, cellIndex: 4, originIndex: undefined }), false);
		assert.strictEqual(shouldShowTagSuggestion({ ...base, cellIndex: 4, now: expiresAt }), false);
	});

	test('records, refreshes, and expires suggestions per notebook tag', () => {
		const store = new TagSuggestionStore();
		store.record('nb', 'plot', 'cell-a', DEFAULT_TAG_SUGGESTION_TIMEOUT_SECONDS, 1_000);
		assert.deepStrictEqual(store.get('nb', 'plot', 1_000), {
			originCellUri: 'cell-a',
			expiresAt: 11_000,
		});

		store.record('nb', 'plot', 'cell-b', DEFAULT_TAG_SUGGESTION_TIMEOUT_SECONDS, 2_000);
		assert.deepStrictEqual(store.get('nb', 'plot', 2_000), {
			originCellUri: 'cell-b',
			expiresAt: 12_000,
		});
		assert.strictEqual(store.nextExpiry(2_000), 12_000);

		assert.strictEqual(store.get('nb', 'plot', 12_000), undefined);
		assert.deepStrictEqual(store.listActive('nb', 12_000), []);
	});

	test('timeout of 0 disables recording', () => {
		const store = new TagSuggestionStore();
		store.record('nb', 'plot', 'cell-a', 0, 1_000);
		assert.strictEqual(store.get('nb', 'plot', 1_000), undefined);
	});
});
