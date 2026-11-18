import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { HandoffStore } from '../lib/distributed/handoffs.mjs';
import { ProviderBudget, ProviderWait } from '../lib/distributed/provider-budget.mjs';

test('handoffs keep only current data, reject superseded executions, and Done tombstones survive late delivery', (t) => {
  const root = fs.mkdtempSync('/tmp/ardai-handoffs-'), store = new InstallationStore(root), handoffs = new HandoffStore(store);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const projectId = crypto.randomUUID(), taskId = crypto.randomUUID(), executionId = crypto.randomUUID(), workerId = crypto.randomUUID();
  const m = { projectId, taskId, executionId, sender: { id: workerId }, revision: 1, payload: { content: 'work', handoffCycle: 1 } };
  handoffs.apply(m);
  handoffs.apply({ ...m, revision: 2, payload: { ...m.payload, content: 'new work' } });
  assert.equal(store.list('handoff').length, 1);
  assert.equal(store.list('handoff')[0].payload.content, 'new work');
  store.put('task-view', `${projectId}:${taskId}`, { executionId: crypto.randomUUID(), state: 'active' });
  store.put('closed-execution', executionId, { projectId, taskId });
  assert.equal(handoffs.apply({ ...m, revision: 99 }).outcome, 'stale');
  handoffs.done(projectId, taskId);
  assert.deepEqual(store.list('handoff'), []);
  assert.equal(handoffs.apply({ ...m, revision: 100 }).outcome, 'stale');
});
test('open handoffs do not expire; completed handoffs expire at fourteen days', (t) => {
  const root = fs.mkdtempSync('/tmp/ardai-handoff-retention-'), store = new InstallationStore(root), handoffs = new HandoffStore(store);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const projectId = crypto.randomUUID(), taskId = crypto.randomUUID();
  const m = { projectId, taskId, executionId: crypto.randomUUID(), sender: { id: crypto.randomUUID() }, revision: 1, payload: { content: 'work', handoffCycle: 1 } };
  handoffs.apply(m); handoffs.cleanup(Date.now() + 30 * 86400000); assert.equal(store.list('handoff').length, 1);
  handoffs.completed(projectId, taskId, 1000);
  handoffs.cleanup(1000 + 14 * 86400000 - 1); assert.equal(store.list('handoff').length, 1);
  handoffs.cleanup(1000 + 14 * 86400000); assert.equal(store.list('handoff').length, 0);
});
test('provider budgets serialize requests across projects and persist Retry-After and measured counts', (t) => {
  const root = fs.mkdtempSync('/tmp/ardai-provider-budget-'), store = new InstallationStore(root);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const a = new ProviderBudget(store, 'same-account', 100), b = new ProviderBudget(store, 'same-account', 100);
  const token = a.begin(1000);
  assert.throws(() => b.begin(1001), ProviderWait);
  a.finish(token, { failed: true, retryAfterMs: 60000 }, 1002);
  assert.throws(() => b.begin(2000), ProviderWait);
  const next = b.begin(61002); b.finish(next, {}, 61003);
  assert.equal(store.get('provider-budget', 'same-account').calls, 2);
  assert.equal(store.get('provider-budget', 'same-account').failures, 0);
});
