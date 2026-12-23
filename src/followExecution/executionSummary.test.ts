import * as assert from 'assert';
import {
	didExecutionFinish,
	didExecutionStart,
	isExecutionInFlight,
	isFailedSummary,
} from './executionSummary';

suite('follow execution summary helpers', () => {
	test('detects a new startTime as a cell start', () => {
		assert.strictEqual(
			didExecutionStart(undefined, { timing: { startTime: 10 } }),
			true
		);
		assert.strictEqual(
			didExecutionStart({ timing: { startTime: 10 } }, { timing: { startTime: 10 } }),
			false
		);
		assert.strictEqual(
			didExecutionStart({ timing: { startTime: 10 } }, { timing: { startTime: 20 } }),
			true
		);
	});

	test('treats a simultaneous start and end as a start', () => {
		assert.strictEqual(
			didExecutionStart(undefined, {
				executionOrder: 1,
				success: true,
				timing: { startTime: 10, endTime: 12 },
			}),
			true
		);
	});

	test('detects a new executionOrder with no end as a start', () => {
		assert.strictEqual(
			didExecutionStart({ executionOrder: 1 }, { executionOrder: 2 }),
			true
		);
		assert.strictEqual(
			didExecutionStart(
				{ executionOrder: 1, success: true, timing: { startTime: 1, endTime: 2 } },
				{ executionOrder: 2, success: true, timing: { startTime: 1, endTime: 2 } }
			),
			false
		);
	});

	test('detects finish from a new endTime or success flag', () => {
		assert.strictEqual(
			didExecutionFinish(
				{ timing: { startTime: 10 } },
				{ success: true, timing: { startTime: 10, endTime: 15 } }
			),
			true
		);
		assert.strictEqual(
			didExecutionFinish(
				{ timing: { startTime: 10, endTime: 15 }, success: true },
				{ timing: { startTime: 10, endTime: 15 }, success: true }
			),
			false
		);
		assert.strictEqual(isFailedSummary({ success: false }), true);
		assert.strictEqual(isFailedSummary({ success: true }), false);
	});

	test('reports in-flight when start is set and the run has not finished', () => {
		assert.strictEqual(isExecutionInFlight({ timing: { startTime: 10 } }), true);
		assert.strictEqual(
			isExecutionInFlight({ timing: { startTime: 10, endTime: 11 }, success: true }),
			false
		);
		assert.strictEqual(isExecutionInFlight(undefined), false);
	});
});
