import * as assert from 'assert';
import {
	findRobustMapping,
	removeRobustMapping,
	RobustKernelMapping,
	upsertRobustMapping,
} from './robustMapping';
import { parseLastJsonLine } from './jsonLine';
import { formatRestoreSummary } from './restoreSummary';
import {
	isKernelAccessRevokedError,
	KERNEL_ACCESS_REVOKED_MESSAGE,
} from './kernelAccess';

suite('robust kernel mapping helpers', () => {
	const first: RobustKernelMapping = {
		notebookUri: 'file:///a.ipynb',
		serverId: 'durable-managed',
		kernelId: 'k1',
		convertedAt: 1,
		mode: 'checkpoint',
	};
	const second: RobustKernelMapping = {
		notebookUri: 'file:///b.ipynb',
		serverId: 'durable-managed',
		convertedAt: 2,
		mode: 'checkpoint',
	};

	test('upserts by notebook URI and finds the stored mapping', () => {
		const once = upsertRobustMapping(undefined, first);
		assert.deepStrictEqual(once, [first]);
		const twice = upsertRobustMapping(once, second);
		assert.strictEqual(twice.length, 2);
		const updated = upsertRobustMapping(twice, { ...first, kernelId: 'k2', convertedAt: 3 });
		assert.strictEqual(findRobustMapping(updated, first.notebookUri)?.kernelId, 'k2');
		assert.strictEqual(findRobustMapping(updated, second.notebookUri)?.notebookUri, second.notebookUri);
	});

	test('removes a mapping without touching the others', () => {
		const list = upsertRobustMapping(upsertRobustMapping([], first), second);
		assert.deepStrictEqual(removeRobustMapping(list, first.notebookUri), [second]);
	});
});

suite('robust kernel stdout helpers', () => {
	test('parses the last JSON line from mixed kernel stdout', () => {
		const parsed = parseLastJsonLine<{ pid: number }>(
			'note\n{"pid": 12, "robust": false}\n{"pid": 44, "robust": true}\n'
		);
		assert.strictEqual(parsed?.pid, 44);
	});

	test('summarizes restored and skipped names', () => {
		const summary = formatRestoreSummary(
			{
				dumped: ['x'],
				skipped: ['sock'],
				serializer: 'dill',
				imports: ['os'],
				path: 'dump.json',
			},
			{
				restored: ['x', 'os'],
				failed: [{ name: 'gpu', reason: 'unpicklable' }],
				skipped: ['sock'],
				serializer: 'dill',
			}
		);
		assert.ok(summary.includes('Restored 2 name(s) with dill.'));
		assert.ok(summary.includes('Could not restore: sock, gpu'));
	});

	test('detects Jupyter kernel API access revocation', () => {
		const revoked = new Error('Access to Jupyter Kernel has been revoked');
		revoked.name = 'vscode.jupyter.apiAccessRevoked';
		assert.strictEqual(isKernelAccessRevokedError(revoked), true);
		assert.strictEqual(isKernelAccessRevokedError(new Error(KERNEL_ACCESS_REVOKED_MESSAGE)), true);
		assert.strictEqual(isKernelAccessRevokedError(new Error('Kernel is disposed')), false);
	});
});
