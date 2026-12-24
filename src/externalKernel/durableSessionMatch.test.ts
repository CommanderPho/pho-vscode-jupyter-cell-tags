import * as assert from 'assert';
import * as path from 'path';
import { notebookHasDurableServerSession, notebookMatchesServerSession } from './durableSessionMatch';

suite('durable server session path matching', () => {
	const root = path.join('C:', 'work', 'examples');
	const notebook = path.join(root, 'notebooks', 'Simple_TestNB.ipynb');

	test('matches a session path relative to the durable server cwd', () => {
		assert.strictEqual(
			notebookMatchesServerSession(notebook, { path: 'notebooks/Simple_TestNB.ipynb' }, [root]),
			true
		);
	});

	test('matches notebook.path when session.path is absent', () => {
		assert.strictEqual(
			notebookMatchesServerSession(
				notebook,
				{ notebook: { path: 'notebooks/Simple_TestNB.ipynb' } },
				[root]
			),
			true
		);
	});

	test('does not match a different notebook on the same server', () => {
		assert.strictEqual(
			notebookHasDurableServerSession(
				notebook,
				[{ path: 'notebooks/Other.ipynb' }],
				[root]
			),
			false
		);
	});
});
