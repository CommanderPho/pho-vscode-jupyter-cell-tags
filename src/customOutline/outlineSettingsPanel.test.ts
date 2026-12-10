import * as assert from 'assert';
import { installVscodeStub } from '../test/unit/stubVscode';

suite('Custom outline settings panel helpers', () => {
	let restoreVscode: (() => void) | undefined;
	let isValidOutlineHexColor: typeof import('./outlineSettingsPanel').isValidOutlineHexColor;
	let normalizeOutlineSettingValue: typeof import('./outlineSettingsPanel').normalizeOutlineSettingValue;

	suiteSetup(() => {
		restoreVscode = installVscodeStub();
		({
			isValidOutlineHexColor,
			normalizeOutlineSettingValue
		} = require('./outlineSettingsPanel') as typeof import('./outlineSettingsPanel'));
	});

	suiteTeardown(() => {
		restoreVscode?.();
		try {
			delete require.cache[require.resolve('./outlineSettingsPanel')];
		} catch {
			// ignore
		}
	});

	test('isValidOutlineHexColor accepts 3/6/8 digit hex', () => {
		assert.strictEqual(isValidOutlineHexColor('#e74'), true);
		assert.strictEqual(isValidOutlineHexColor('#e74c3c'), true);
		assert.strictEqual(isValidOutlineHexColor('#FFFF0033'), true);
		assert.strictEqual(isValidOutlineHexColor('e74c3c'), false);
		assert.strictEqual(isValidOutlineHexColor('#gg0000'), false);
		assert.strictEqual(isValidOutlineHexColor(''), false);
	});

	test('normalizeOutlineSettingValue clamps and rejects bad values', () => {
		assert.strictEqual(normalizeOutlineSettingValue('showGitHeat', true), true);
		assert.strictEqual(normalizeOutlineSettingValue('showGitHeat', 'yes'), undefined);
		assert.strictEqual(normalizeOutlineSettingValue('gitHeatMaxCount', 8.9), 8);
		assert.strictEqual(normalizeOutlineSettingValue('gitHeatMaxCount', 0), undefined);
		assert.strictEqual(normalizeOutlineSettingValue('gitHeatColor', ' #abc '), '#abc');
		assert.strictEqual(normalizeOutlineSettingValue('gitHeatColor', 'red'), undefined);
		assert.strictEqual(normalizeOutlineSettingValue('executedCellColor', '#FFFF0033'), '#FFFF0033');
	});
});
