import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { ProjectQueue, WorkerCapacity } from '../lib/distributed/queue.mjs';

const id = () => crypto.randomUUID();
function fixture(t) {
  const root = fs.mkdtempSync('/tmp/ardai-queue-'), store = new InstallationStore(root);
  initializeWorker(store);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const projectId = id(), queue = new ProjectQueue(store, projectId, 1);
  const available = (projects = [projectId]) => ({ availabilityId: id(), freeSlots: 1, paused: false, projects, agents: ['codex'], validUntil: new Date(Date.now() + 30000).toISOString() });
  return { store, projectId, queue, available };
}
function submit(queue, extra = {}) { return queue.submit({ taskId: id(), submissionId: id(), target: { kind: 'pool' }, queueClass: 'normal', dependencies: [], agentPreference: 'claude', ...extra }); }
function accept(queue, task, workerId) { return queue.accept({ taskId: task.taskId, workerId, executionId: id(), offerId: task.offer.offerId, dispatcherEpoch: 1 }); }
test('normal tasks retain submission order; dependencies and fixed targets remain eligibility constraints', (t) => {
  const { queue, available } = fixture(t), a = id(), b = id();
  const first = submit(queue), second = submit(queue, { target: { kind: 'worker', workerId: a } });
  const dependent = submit(queue, { dependencies: [first.taskId] });
  assert.equal(queue.offer(b, available()).taskId, first.taskId);
  assert.equal(queue.offer(b, available()), null);
  assert.equal(queue.offer(a, available()).taskId, second.taskId);
  assert.equal(queue.get(dependent.taskId).state, 'queued');
});
test('released handoffs are FIFO before normal work; release requires a successful push', (t) => {
  const { queue, available } = fixture(t), worker = id();
  const a = submit(queue), b = submit(queue), normal = submit(queue);
  const ea = accept(queue, queue.offer(worker, available()), worker);
  const eb = accept(queue, queue.offer(worker, available()), worker);
  assert.throws(() => queue.release(a.taskId, { executionId: ea.executionId, workerId: worker, branch: 'task/a', commit: 'a'.repeat(40), pushConfirmed: false }), /push_failed/);
  queue.release(a.taskId, { executionId: ea.executionId, workerId: worker, branch: 'task/a', commit: 'a'.repeat(40), pushConfirmed: true });
  queue.release(b.taskId, { executionId: eb.executionId, workerId: worker, branch: 'task/b', commit: 'b'.repeat(40), pushConfirmed: true });
  assert.equal(queue.offer(worker, available()).taskId, a.taskId);
  assert.equal(queue.offer(worker, available()).taskId, b.taskId);
  assert.equal(queue.offer(worker, available()).taskId, normal.taskId);
});
test('lost accept/commit replies are recoverable without returning an assigned task to the queue', (t) => {
  const { queue, available } = fixture(t), worker = id(); submit(queue);
  const offered = queue.offer(worker, available()), executionId = id();
  const request = { taskId: offered.taskId, workerId: worker, executionId, offerId: offered.offer.offerId, dispatcherEpoch: 1 };
  const committed = queue.accept(request);
  assert.deepEqual(queue.accept(request, Date.now() + 60000), committed);
  assert.equal(queue.offer(id(), available(), undefined, Date.now() + 60000), null);
  assert.equal(queue.get(offered.taskId).state, 'assigned');
  assert.equal(queue.get(offered.taskId).agentPreference, 'claude');
  assert.throws(() => queue.accept({ ...request, executionId: id() }), /offer_rejected/);
});
test('expired offers cannot be accepted; duplicate submissions retain identity', (t) => {
  const { queue, available } = fixture(t), worker = id();
  const input = { taskId: id(), submissionId: id(), target: { kind: 'pool' }, queueClass: 'normal', dependencies: [] };
  const task = queue.submit(input); assert.deepEqual(queue.submit(input), task);
  assert.throws(() => queue.submit({ ...input, target: { kind: 'worker', workerId: worker } }), /submission_conflict/);
  const offered = queue.offer(worker, available());
  assert.throws(() => queue.accept({ taskId: task.taskId, workerId: worker, executionId: id(), offerId: offered.offer.offerId, dispatcherEpoch: 1 }, Date.now() + 60000), /offer_rejected/);
});
test('one worker capacity account covers all projects; pause and restart block starts durably', (t) => {
  const { store, queue, projectId, available } = fixture(t), capacity = new WorkerCapacity(store, 1);
  submit(queue);
  const workerId = store.get('installation', 'self').workerId, offered = queue.offer(workerId, available());
  const e = capacity.prepare(offered, 'codex');
  const otherProject = { ...offered, projectId: id(), taskId: id(), offer: { offerId: id() } };
  assert.throws(() => capacity.prepare(otherProject, 'claude'), /no_capacity/);
  assert.deepEqual(capacity.prepare(offered, 'codex'), e);
  const committed = queue.accept({ taskId: offered.taskId, workerId, executionId: e.executionId, offerId: offered.offer.offerId, dispatcherEpoch: 1 });
  capacity.pause(true);
  assert.equal(capacity.commit(e.executionId, committed).start, false);
  assert.equal(capacity.commit(e.executionId, committed).start, false, 'duplicate commit never starts a second run');
  assert.equal(capacity.free(), 0);
  capacity.recover();
  assert.equal(store.get('execution', e.executionId).state, 'reconciliation_required');
  assert.equal(store.get('worker-control', 'pause').paused, true);
  assert.equal(store.get('execution', e.executionId).projectId, projectId);
});
test('old execution status cannot affect reassigned work; fixed bindings require explicit manual change', (t) => {
  const { queue, available } = fixture(t), worker = id(), newWorker = id();
  submit(queue, { target: { kind: 'worker', workerId: worker } });
  const old = accept(queue, queue.offer(worker, available()), worker);
  const checks = { jira: true, git: true, ownership: true, completed: false };
  assert.throws(() => queue.reassign(old.taskId, { expectedRevision: old.revision, target: { kind: 'pool' }, lostExecutionId: old.executionId, checks }), /manuellen/);
  queue.reassign(old.taskId, { expectedRevision: old.revision, target: { kind: 'worker', workerId: newWorker }, lostExecutionId: old.executionId, manualBindingChange: true, checks });
  const next = accept(queue, queue.offer(newWorker, available()), newWorker);
  assert.notEqual(next.executionId, old.executionId);
  assert.equal(queue.status({ taskId: old.taskId, workerId: worker, executionId: old.executionId, revision: 99, state: 'running' }).outcome, 'stale');
  assert.equal(queue.get(old.taskId).ownerWorkerId, newWorker);
  assert.throws(() => queue.status({ taskId: next.taskId, workerId: newWorker, executionId: next.executionId, revision: 1, state: 'completed' }), /Merge-Beleg/);
});
