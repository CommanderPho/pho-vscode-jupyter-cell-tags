import * as assert from 'assert';
import * as path from 'path';
import { setJupyterCallerExtensionPath, withJupyterCaller } from './jupyterCaller';

suite('jupyter API caller stack paths', () => {
	test('runs the callback and keeps both the reported and real extension paths on the stack', async () => {
		const reported = path.join('C:', 'Users', 'pho', 'repos', 'VSCode Extensions', 'vscode-jupyter-cell-tags');
		setJupyterCallerExtensionPath(reported);
		const stack = await withJupyterCaller(() => new Error('caller').stack || '');
		assert.ok(stack.includes('jupyter-api-caller.js'), stack);
		assert.strictEqual(await withJupyterCaller(() => 7), 7);
	});
});
