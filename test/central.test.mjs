import test from 'node:test';
import assert from 'node:assert/strict';
import { CentralMonitor, centralTaskKey, monitorActions } from '../lib/central.mjs';

const repository = 'example.invalid/project';
const peers = [{ id: 'a', name: 'Local', url: 'https://a.invalid' }, { id: 'b', name: 'Server', url: 'https://b.invalid' }];
const task = (status = 'stopped') => ({ id: 'TASK-1', title: 'Shared ID', status, lastAgent: 'codex', attempts: 1 });
const snapshot = (tasks = [task()]) => ({ version: 1, repository, runner: true, tasks, usage: { 'TASK-1': { total: 42 } } });
function setup(call, options = {}) {
  return new CentralMonitor({ instances: () => peers, repository: () => repository, self: 'hub', call, ...options });
}

test('central snapshots distinguish identical ticket IDs and never become scheduler state', async () => {
  const monitor = setup(async () => snapshot());
  await monitor.refresh();
  const view = monitor.view();
  assert.equal(view.state.tasks.length, 2);
  assert.notEqual(view.state.tasks[0].id, view.state.tasks[1].id);
  assert.deepEqual(view.state.tasks.map((t) => t.remoteTaskId), ['TASK-1', 'TASK-1']);
  assert.equal(view.state.tasks[1].instanceName, 'Server');
  assert.equal(view.usage[centralTaskKey('a', 'TASK-1')].total, 42);
  assert.deepEqual(view.state.agents, {});
});

test('offline and stale snapshots stay visible but cannot be controlled', async () => {
  let now = 10000, offline = false;
  const monitor = setup(async () => { if (offline) throw new Error('offline'); return snapshot(); }, { now: () => now });
  await monitor.refresh();
  now += 31000;
  assert.equal(monitor.view().state.tasks[0].remoteAvailable, false);
  offline = true;
  await monitor.refresh();
  assert.equal(monitor.view().state.tasks.length, 2);
  assert.deepEqual(monitor.view().state.tasks[0].remoteActions, []);
  await assert.rejects(monitor.act('retry', [centralTaskKey('a', 'TASK-1')]), /nicht erreichbar/);
});

test('other repositories, missing protocol versions and repointed endpoints fail closed', async () => {
  for (const response of [{ ...snapshot(), repository: 'other/project' }, { tasks: [] }, { ...snapshot(), tasks: [null] }]) {
    const monitor = setup(async () => response);
    await monitor.refresh();
    assert.equal(monitor.view().state.tasks.length, 0);
    assert.ok(monitor.view().instances.every((peer) => !peer.online));
  }
  let current = [peers[0]], offline = false;
  const monitor = setup(async () => { if (offline) throw new Error('offline'); return snapshot(); }, { instances: () => current });
  await monitor.refresh();
  current = [{ ...peers[0], url: 'https://replacement.invalid' }]; offline = true;
  await monitor.refresh(true);
  assert.equal(monitor.view().state.tasks.length, 0);
});

test('remote commands are routed to the right peer and timeouts are never retried', async () => {
  const commands = [];
  const monitor = setup(async (peer, name, args) => {
    if (name === 'ardai_monitor_snapshot') return snapshot();
    commands.push({ id: peer.id, args });
    if (peer.id === 'a') throw new Error('timeout');
    return 'Befehl angenommen';
  });
  await monitor.refresh();
  const result = await monitor.act('retry', peers.map((peer) => centralTaskKey(peer.id, 'TASK-1')));
  assert.deepEqual(commands.map((call) => call.id), ['a', 'b']);
  assert.ok(commands.every((call) => call.args.task === 'TASK-1' && call.args.repository === repository));
  assert.match(result, /Nicht automatisch wiederholt/);
  assert.match(result, /Server: TASK-1: Befehl angenommen/);
  await assert.rejects(monitor.act('clean', [centralTaskKey('a', 'TASK-1')]), /Bestätigung/);
  assert.equal(commands.length, 2);
});

test('ownership and action eligibility are rechecked immediately before sending', async () => {
  let moved = false, calls = 0;
  const monitor = setup(async (_, name) => {
    if (name === 'ardai_monitor_snapshot') return snapshot([task(moved ? 'handed-over' : 'stopped')]);
    calls++; return 'unexpected';
  });
  await monitor.refresh(); moved = true;
  assert.match(await monitor.act('retry', [centralTaskKey('a', 'TASK-1')]), /übersprungen/);
  assert.equal(calls, 0);
  assert.deepEqual(monitorActions(task('handed-over')), []);
  assert.deepEqual(monitorActions({ id: 'new', status: 'stopped' }), ['clean', 'archive']);
  assert.deepEqual(monitorActions({ ...task(), archivedAt: 'today' }), ['unarchive']);
});

test('concurrent polling shares pending requests and one slow peer does not discard healthy data', async () => {
  let release, calls = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const monitor = setup(async (peer) => { calls++; if (peer.id === 'a') await gate; return snapshot(); });
  const first = monitor.refresh();
  const second = monitor.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.equal(monitor.view().state.tasks.length, 1);
  release(); await Promise.all([first, second]);
  assert.equal(monitor.view().state.tasks.length, 2);
});

test('monitor MCP tools require repository binding and explicit confirmation', async () => {
  const { buildTools } = await import('../lib/mcp-tools.mjs');
  const { validateArgs } = await import('../lib/mcp.mjs');
  let calls = 0;
  const tools = buildTools({ monitorAction: async () => { calls++; return 'accepted'; }, monitorSnapshot: () => snapshot() });
  const action = tools.find((tool) => tool.name === 'ardai_monitor_action');
  assert.ok(validateArgs(action.inputSchema, { action: 'clean', task: 'TASK-1', confirm: true }).some((problem) => problem.includes('repository')));
  assert.throws(() => action.run({ action: 'clean', task: 'TASK-1', repository, confirm: false }));
  assert.equal(calls, 0);
  assert.equal(await action.run({ action: 'clean', task: 'TASK-1', repository, confirm: true }), 'accepted');
  assert.equal(calls, 1);
});
