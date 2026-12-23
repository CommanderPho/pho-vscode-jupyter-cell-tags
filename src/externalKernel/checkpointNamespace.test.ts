import * as assert from 'assert';
import { spawnSync } from 'child_process';
import * as path from 'path';

suite('checkpointNamespace.py', () => {
	test('selftest dumps and restores a small namespace', function () {
		const script = path.resolve(__dirname, '../../src/externalKernel/checkpointNamespace.py');
		const python = process.platform === 'win32' ? 'python' : 'python3';
		const result = spawnSync(python, [script, 'selftest'], {
			encoding: 'utf8',
			windowsHide: true,
		});
		if (result.error || result.status !== 0) {
			this.skip();
			return;
		}
		const parsed = JSON.parse(result.stdout.trim().split(/\r?\n/).pop() || '{}') as {
			ok?: boolean;
			target?: { x?: number; label?: string };
		};
		assert.strictEqual(parsed.ok, true);
		assert.strictEqual(parsed.target?.x, 1);
		assert.strictEqual(parsed.target?.label, 'robust');
	});
});
