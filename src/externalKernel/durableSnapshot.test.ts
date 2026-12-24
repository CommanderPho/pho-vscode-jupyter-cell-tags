import * as assert from 'assert';
import * as path from 'path';
import {
	deriveDurableSnapshot,
	DurableRuntimeObservation,
	emptyDurableObservation,
} from './durableSnapshot';

const root = path.join('C:', 'work', 'examples');
const notebookPath = path.join(root, 'notebooks', 'Simple_TestNB.ipynb');

function baseObservation(
	overrides: Partial<DurableRuntimeObservation> = {}
): DurableRuntimeObservation {
	return {
		...emptyDurableObservation(),
		servers: [
			{
				id: 'durable-managed',
				baseUrl: 'http://127.0.0.1:51788',
				port: 51788,
				managed: true,
				label: 'Durable :51788',
				pid: 42,
				health: 'up',
			},
		],
		managedServerId: 'durable-managed',
		notebook: {
			uri: 'file:///notebooks/Simple_TestNB.ipynb',
			fsPath: notebookPath,
			notebookType: 'jupyter-notebook',
			hasBeenRun: true,
		},
		serverRoots: [root],
		...overrides,
	};
}

suite('durable runtime snapshot', () => {
	test('session without a live kernel is not green', () => {
		const snapshot = deriveDurableSnapshot(
			baseObservation({
				sessions: [
					{
						id: 'sess-1',
						path: 'notebooks/Simple_TestNB.ipynb',
						kernel: { id: 'k1', name: 'python3' },
					},
				],
				serverKernels: [{ id: 'k1', name: 'python3', execution_state: 'idle' }],
			})
		);
		assert.strictEqual(snapshot.durableReady, false);
		assert.strictEqual(snapshot.ui, 'yellow');
		assert.strictEqual(snapshot.notebook.state, 'durable-connecting');
		assert.strictEqual(snapshot.menu.canMakeRobust, false);
	});

	test('live local kernel is not green and can be made robust', () => {
		const snapshot = deriveDurableSnapshot(
			baseObservation({
				kernel: { language: 'python', status: 'idle' },
				sessions: [],
				serverKernels: [],
			})
		);
		assert.strictEqual(snapshot.durableReady, false);
		assert.strictEqual(snapshot.ui, 'yellow');
		assert.strictEqual(snapshot.notebook.state, 'local-kernel');
		assert.strictEqual(snapshot.menu.canMakeRobust, true);
	});

	test('matching session plus idle kernel is green', () => {
		const snapshot = deriveDurableSnapshot(
			baseObservation({
				kernel: { language: 'python', status: 'idle' },
				sessions: [
					{
						id: 'sess-1',
						path: 'notebooks/Simple_TestNB.ipynb',
						kernel: { id: 'k1', name: 'python3' },
					},
				],
				serverKernels: [{ id: 'k1', name: 'python3', execution_state: 'idle' }],
			})
		);
		assert.strictEqual(snapshot.durableReady, true);
		assert.strictEqual(snapshot.ui, 'green');
		assert.strictEqual(snapshot.notebook.state, 'durable-ready');
		assert.strictEqual(snapshot.menu.canMakeRobust, false);
	});

	test('starting durable kernel stays yellow', () => {
		const snapshot = deriveDurableSnapshot(
			baseObservation({
				kernel: { language: 'python', status: 'starting' },
				sessions: [
					{
						id: 'sess-1',
						path: 'notebooks/Simple_TestNB.ipynb',
						kernel: { id: 'k1', name: 'python3' },
					},
				],
				serverKernels: [{ id: 'k1', name: 'python3', execution_state: 'starting' }],
			})
		);
		assert.strictEqual(snapshot.durableReady, false);
		assert.strictEqual(snapshot.ui, 'yellow');
		assert.strictEqual(snapshot.notebook.state, 'durable-connecting');
		assert.ok(snapshot.session.mismatchReason?.includes('starting'));
	});

	test('Make Kernel Robust is hidden when the notebook is already durable', () => {
		const snapshot = deriveDurableSnapshot(
			baseObservation({
				kernel: { language: 'python', status: 'busy' },
				sessions: [
					{
						id: 'sess-1',
						path: 'notebooks/Simple_TestNB.ipynb',
						kernel: { id: 'k1', name: 'python3' },
					},
				],
				serverKernels: [{ id: 'k1', name: 'python3', execution_state: 'busy' }],
			})
		);
		assert.strictEqual(snapshot.menu.canMakeRobust, false);
		assert.strictEqual(snapshot.durableReady, true);
	});
});
