import * as assert from 'assert';
import {
	formatHiddenQuickPickItems,
	HIDDEN_PICK_WAIT_MS,
	hiddenPickerTimedOut,
	pickHiddenJupyterQuickPickItem,
} from './jupyterRemoteKernelPick';

const python3 = {
	name: 'python3',
	displayName: 'ipython',
	language: 'python',
	argv: ['python', '-m', 'ipykernel_launcher', '-f', '{connection_file}'],
	executable: 'python',
};

suite('hidden Jupyter durable kernel picker matching', () => {
	test('picks the durable server instead of Start/Connect commands', () => {
		const picked = pickHiddenJupyterQuickPickItem(
			[
				{ label: 'Durable :59702' },
				{ label: '', kind: -1 },
				{ label: 'Connect to Existing Server URL…' },
			],
			python3,
			'Durable :59702'
		);
		assert.strictEqual(picked?.label, 'Durable :59702');
	});

	test('picks the kernelspec the user already chose', () => {
		const picked = pickHiddenJupyterQuickPickItem(
			[
				{ label: 'Python 3', description: 'python3' },
				{ label: 'ipython', description: 'ipython-kernel' },
			],
			python3,
			'Durable :59702'
		);
		assert.strictEqual(picked?.label, 'ipython');
	});

	test('picks Python 3 (ipykernel) from the Jupyter kernel list', () => {
		const picked = pickHiddenJupyterQuickPickItem(
			[
				{ label: 'Python 3 (ipykernel)' },
				{ label: 'R', description: 'ir' },
			],
			{ ...python3, displayName: 'Python 3 (ipykernel)', name: 'python3' },
			'Durable :62780'
		);
		assert.strictEqual(picked?.label, 'Python 3 (ipykernel)');
	});

	test('does not guess when several unmatched kernels are listed', () => {
		const picked = pickHiddenJupyterQuickPickItem(
			[
				{ label: 'Python 3', description: 'python3' },
				{ label: 'R', description: 'ir' },
			],
			{ ...python3, displayName: 'missing-kernel', name: 'missing-kernel' },
			'Durable :59702'
		);
		assert.strictEqual(picked, undefined);
	});

	test('times out unmatched hidden picker waits instead of hanging', () => {
		assert.strictEqual(hiddenPickerTimedOut(1000, 1000 + HIDDEN_PICK_WAIT_MS - 1), false);
		assert.strictEqual(hiddenPickerTimedOut(1000, 1000 + HIDDEN_PICK_WAIT_MS), true);
	});

	test('formats hidden picker rows for durable logging', () => {
		assert.strictEqual(
			formatHiddenQuickPickItems([
				{ label: 'Durable :51788' },
				{ label: 'Python 3 (ipykernel)', description: 'python3' },
			]),
			'Durable :51788; Python 3 (ipykernel) | python3'
		);
	});
});
