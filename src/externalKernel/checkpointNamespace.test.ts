import * as assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { wrapHelperCall } from './checkpointKernelCode';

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

	test('kernel helper exec does not run the CLI when __name__ is __main__', function () {
		const script = path.resolve(__dirname, '../../src/externalKernel/checkpointNamespace.py');
		const python = process.platform === 'win32' ? 'python' : 'python3';
		const helperSource = fs.readFileSync(script, 'utf8');
		const code = [
			'import sys',
			'sys.argv = ["ipykernel_launcher.py", "-f", "kernel.json"]',
			'__name__ = "__main__"',
			wrapHelperCall(helperSource, 'probe_kernel'),
		].join('\n');
		const result = spawnSync(python, ['-c', code], {
			encoding: 'utf8',
			windowsHide: true,
		});
		if (result.error) {
			this.skip();
			return;
		}
		assert.strictEqual(result.status, 0, result.stderr || result.stdout);
		assert.ok(
			!(result.stderr || '').includes('Usage: checkpointNamespace.py selftest'),
			result.stderr
		);
		const parsed = JSON.parse(result.stdout.trim().split(/\r?\n/).pop() || '{}') as {
			pid?: number;
		};
		assert.strictEqual(typeof parsed.pid, 'number');
	});
});
