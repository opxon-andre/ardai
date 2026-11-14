import test from 'node:test';
import assert from 'node:assert/strict';
import { canBulkAction } from '../lib/task-actions.mjs';

test('bulk resume excludes unstarted tasks, completed work and running agents', () => {
  for (const status of ['ready', 'blocked', 'running', 'done']) {
    assert.equal(canBulkAction({ status, lastAgent: 'codex' }, 'retry'), false);
  }
  for (const status of ['stopped', 'failed', 'needs-human', 'interrupted']) {
    assert.equal(canBulkAction({ status }, 'retry'), false);
    assert.equal(canBulkAction({ status, lastAgent: 'codex' }, 'retry'), true);
    assert.equal(canBulkAction({ status, attempts: 1 }, 'retry'), true);
  }
});

test('mixed selections have independent archive, stop and clean eligibility', () => {
  const tasks = ['ready', 'running', 'stopped', 'failed', 'done'].map((status) => ({ status }));
  const selected = (action) => tasks.filter((t) => canBulkAction(t, action)).map((t) => t.status);
  assert.deepEqual(selected('stop'), ['ready', 'running']);
  assert.deepEqual(selected('archive'), ['stopped', 'failed', 'done']);
  assert.deepEqual(selected('clean'), ['ready', 'running', 'stopped', 'failed']);
  for (const action of ['retry', 'stop', 'archive', 'clean']) {
    assert.equal(canBulkAction({ status: 'failed', lastAgent: 'codex', archivedAt: 'today' }, action), false);
    assert.equal(canBulkAction(null, action), false);
  }
});
