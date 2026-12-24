import * as assert from 'assert';
import {
	buildDurableStatusMenuItems,
	durableManagedServerNeedsStart,
	durableStatusMenuStateFromSnapshot,
	DurableStatusMenuState,
} from './durableStatusMenu';

function labels(state: DurableStatusMenuState): string[] {
	return buildDurableStatusMenuItems(state).map((item) => item.label);
}

suite('durable status menu items', () => {
	const idleNotebook: DurableStatusMenuState = {
		hasNotebook: true,
		canMakeRobust: false,
		hasManagedServer: false,
		managedHealthy: false,
		hasAnyServer: false,
	};

	test('offers Start and hides Stop/Copy when no durable server is registered', () => {
		assert.deepStrictEqual(labels(idleNotebook), [
			'$(play) Start Durable Server',
			'$(plug) Connect to Existing URL…',
			'$(output) Show Log',
			'$(vm) Select Kernel…',
		]);
		assert.strictEqual(durableManagedServerNeedsStart(idleNotebook), true);
	});

	test('hides Start and offers Stop/Copy when the managed server is healthy', () => {
		const items = labels({
			...idleNotebook,
			hasManagedServer: true,
			managedHealthy: true,
			hasAnyServer: true,
		});
		assert.deepStrictEqual(items, [
			'$(plug) Connect to Existing URL…',
			'$(debug-stop) Stop Managed Server',
			'$(copy) Copy Server URL',
			'$(output) Show Log',
			'$(vm) Select Kernel…',
		]);
		assert.ok(!items.some((label) => label.includes('Start Durable Server')));
	});

	test('offers Restart and Stop when the managed server is registered but down', () => {
		const items = buildDurableStatusMenuItems({
			...idleNotebook,
			hasManagedServer: true,
			managedHealthy: false,
			hasAnyServer: true,
		});
		assert.strictEqual(items[0]?.label, '$(play) Restart Durable Server');
		assert.strictEqual(items[0]?.description, 'Managed server is not responding');
		assert.ok(items.some((item) => item.action === 'stop'));
		assert.ok(items.some((item) => item.action === 'copy'));
	});

	test('still offers Start when only an external connected server is registered', () => {
		const items = labels({
			...idleNotebook,
			hasManagedServer: false,
			managedHealthy: false,
			hasAnyServer: true,
		});
		assert.ok(items.includes('$(play) Start Durable Server'));
		assert.ok(items.includes('$(copy) Copy Server URL'));
		assert.ok(!items.includes('$(debug-stop) Stop Managed Server'));
	});

	test('includes Make Kernel Robust only when the notebook kernel can convert', () => {
		const withRobust = labels({ ...idleNotebook, canMakeRobust: true });
		assert.strictEqual(withRobust[0], '$(shield) Make Kernel Robust');

		const withoutNotebook = labels({
			...idleNotebook,
			hasNotebook: false,
			canMakeRobust: true,
		});
		assert.ok(!withoutNotebook.includes('$(shield) Make Kernel Robust'));
		assert.ok(!withoutNotebook.includes('$(vm) Select Kernel…'));
	});

	test('hides Make Kernel Robust when snapshot flags say the notebook is already durable', () => {
		const items = buildDurableStatusMenuItems(
			durableStatusMenuStateFromSnapshot({
				menu: {
					hasNotebook: true,
					canMakeRobust: false,
					hasManagedServer: true,
					managedHealthy: true,
					hasAnyServer: true,
				},
			})
		).map((item) => item.label);
		assert.ok(!items.includes('$(shield) Make Kernel Robust'));
		assert.ok(items.includes('$(debug-stop) Stop Managed Server'));
	});
});
