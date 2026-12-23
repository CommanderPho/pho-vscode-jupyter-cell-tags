import * as assert from 'assert';
import {
	FOLLOW_SEQUENTIAL_GAP_MS,
	createFollowSessionState,
	endIdleSession,
	markExplicitMultiCellRun,
	onCellFinished,
	onCellStarted,
} from './followSession';

suite('follow execution session rules', () => {
	test('does not follow an isolated single-cell start', () => {
		const state = createFollowSessionState();
		assert.strictEqual(onCellStarted(state, 'a', 1000), false);
		assert.strictEqual(state.sessionActive, false);
	});

	test('follows the second cell when it starts soon after the first finishes', () => {
		const state = createFollowSessionState();
		assert.strictEqual(onCellStarted(state, 'a', 1000), false);
		onCellFinished(state, 'a', 1100);
		assert.strictEqual(onCellStarted(state, 'b', 1200), true);
		assert.strictEqual(state.sessionActive, true);
	});

	test('does not promote a later isolated start after the sequential gap', () => {
		const state = createFollowSessionState();
		onCellStarted(state, 'a', 1000);
		onCellFinished(state, 'a', 1100);
		assert.strictEqual(endIdleSession(state, 1100 + FOLLOW_SEQUENTIAL_GAP_MS), false);
		assert.strictEqual(onCellStarted(state, 'b', 1100 + FOLLOW_SEQUENTIAL_GAP_MS + 1), false);
	});

	test('follows when a second cell starts while another is still running', () => {
		const state = createFollowSessionState();
		assert.strictEqual(onCellStarted(state, 'a', 1000), false);
		assert.strictEqual(onCellStarted(state, 'b', 1001), true);
	});

	test('follows the first cell of an explicit multi-cell command', () => {
		const state = createFollowSessionState();
		markExplicitMultiCellRun(state);
		assert.strictEqual(onCellStarted(state, 'a', 1000), true);
	});

	test('clears the session after the idle timeout with nothing running', () => {
		const state = createFollowSessionState();
		markExplicitMultiCellRun(state);
		onCellStarted(state, 'a', 1000);
		onCellFinished(state, 'a', 1100);
		assert.strictEqual(endIdleSession(state, 1100 + FOLLOW_SEQUENTIAL_GAP_MS - 1), false);
		assert.strictEqual(state.sessionActive, true);
		assert.strictEqual(endIdleSession(state, 1100 + FOLLOW_SEQUENTIAL_GAP_MS), true);
		assert.strictEqual(state.sessionActive, false);
		assert.strictEqual(state.explicitMultiCell, false);
	});

	test('does not end the session while a cell is still running', () => {
		const state = createFollowSessionState();
		markExplicitMultiCellRun(state);
		onCellStarted(state, 'a', 1000);
		assert.strictEqual(endIdleSession(state, 1000 + FOLLOW_SEQUENTIAL_GAP_MS + 50), false);
		assert.strictEqual(state.sessionActive, true);
	});
});
