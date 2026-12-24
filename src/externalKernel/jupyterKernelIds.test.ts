import * as assert from 'assert';
import {
	durableControllerIds,
	durableRemoteServerUri,
	sha256Hex,
} from './jupyterKernelIds';

suite('durable Jupyter controller ids', () => {
	test('builds the remote server URI Jupyter uses for collection kernels', () => {
		assert.strictEqual(
			durableRemoteServerUri('jupyter-cell-tags.durable', 'durable-managed'),
			'https://remote/?id=jupyter-cell-tags.durable&uriHandle=durable-managed&extensionId=phohale.pho-vscode-jupyter-cell-tags'
		);
	});

	test('includes URI and legacy SHA-256 controller ids for a python kernelspec', () => {
		const ids = durableControllerIds('jupyter-cell-tags.durable', 'durable-managed', {
			name: 'python3',
			displayName: 'Python 3',
			language: 'python',
			argv: ['python', '-m', 'ipykernel_launcher', '-f', '{connection_file}'],
			executable: 'python',
		});
		const uri = durableRemoteServerUri('jupyter-cell-tags.durable', 'durable-managed');
		const interpreter = process.platform === 'win32' ? '.\\' : '.';
		assert.ok(
			ids.includes(`${uri}..python3.python.${interpreter}.-m#ipykernel_launcher`),
			`missing URI id in ${JSON.stringify(ids)}`
		);
		assert.ok(
			ids.includes(`${sha256Hex(uri)}..python3.python.${interpreter}.-m#ipykernel_launcher`),
			`missing hashed id in ${JSON.stringify(ids)}`
		);
		const unknownUri = durableRemoteServerUri(
			'jupyter-cell-tags.durable',
			'durable-managed',
			'unknown'
		);
		assert.ok(
			ids.includes(`${sha256Hex(unknownUri)}..python3.python.${interpreter}.-m#ipykernel_launcher`),
			`missing unknown-caller hashed id in ${JSON.stringify(ids)}`
		);
	});
});
