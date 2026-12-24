import * as assert from 'assert';
import { matchDisplayedKernelToDurableSpec } from './matchDurableSpec';
import { notebookHasBeenRun } from './notebookRunState';

const python3 = {
	name: 'python3',
	displayName: 'Python 3 (ipykernel)',
	language: 'python',
	argv: ['python', '-m', 'ipykernel_launcher', '-f', '{connection_file}'],
	executable: 'python',
};
const venv = {
	name: 'examples-venv',
	displayName: '.venv',
	language: 'python',
	argv: [
		'c:\\Users\\pho\\repos\\VSCode Extensions\\vscode-jupyter-cell-tags\\examples\\.venv\\Scripts\\python.exe',
		'-m',
		'ipykernel_launcher',
		'-f',
		'{connection_file}',
	],
	executable:
		'c:\\Users\\pho\\repos\\VSCode Extensions\\vscode-jupyter-cell-tags\\examples\\.venv\\Scripts\\python.exe',
};

suite('durable kernelspec matching', () => {
	test('matches the notebook kernelspec name already shown for the notebook', () => {
		const matched = matchDisplayedKernelToDurableSpec([venv, python3], {
			name: 'python3',
			displayName: '.venv',
			language: 'python',
		});
		assert.strictEqual(matched?.name, 'python3');
	});

	test('matches a displayed venv interpreter path', () => {
		const matched = matchDisplayedKernelToDurableSpec([python3, venv], {
			displayName: "Python 3.9.13 ('.venv': venv)",
			executable: venv.executable,
			language: 'python',
		});
		assert.strictEqual(matched?.name, 'examples-venv');
	});

	test('falls back to python3 when the displayed kernel is a local Python env', () => {
		const matched = matchDisplayedKernelToDurableSpec([venv, python3], {
			displayName: "Python 3.9.13 ('.venv': venv)",
			language: 'python',
		});
		assert.strictEqual(matched?.name, 'python3');
	});
});

suite('notebook first-run detection', () => {
	test('treats a notebook with no execution order or outputs as never run', () => {
		assert.strictEqual(
			notebookHasBeenRun([
				{ executionOrder: undefined, outputCount: 0 },
				{ executionOrder: null, outputCount: 0 },
			]),
			false
		);
	});

	test('detects a notebook that already ran a cell', () => {
		assert.strictEqual(notebookHasBeenRun([{ executionOrder: 1, outputCount: 0 }]), true);
		assert.strictEqual(notebookHasBeenRun([{ outputCount: 1 }]), true);
	});
});
