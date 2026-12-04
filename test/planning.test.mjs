import test from 'node:test';
import assert from 'node:assert/strict';
import { depsDone, selectTask } from '../lib/planning.mjs';

const agents = { codex: { enabled: true, preferredDomains: ['tools/'] }, claude: { enabled: true } };
const task = (id, extra = {}) => ({ id, status: 'ready', domain: [`${id}/`], ...extra });
const select = (tasks, opts) => selectTask('codex', tasks, agents, opts);

test('domain and exclusive resource conflicts block even preferred or interrupted work', () => {
  const busy = task('busy', { status: 'running', domain: ['src\\rules\\'], resources: ['docker'] });
  const conflict = task('conflict', { status: 'interrupted', domain: ['src/rules/a.mjs'], preferredAgent: 'codex' });
  const resource = task('resource', { resources: ['docker'] });
  const free = task('free');
  assert.equal(select([busy, conflict, resource, free]), free);
  assert.equal(select([busy, conflict, resource]), null);
  busy.status = 'done';
  assert.equal(select([busy, conflict, resource, free]), conflict);
});

test('dependency order works independently of input order and waits for all predecessors', () => {
  const a = task('A');
  const b = task('B', { dependsOn: ['A'] });
  const c = task('C', { dependsOn: ['A', 'B'] });
  const tasks = [c, b, a];
  assert.equal(select(tasks), a);
  a.status = 'done';
  assert.equal(select(tasks), b);
  b.status = 'done';
  assert.equal(select(tasks), c);
  c.status = 'done';
  assert.equal(select(tasks), null);
  assert.equal(depsDone(task('legacy', { dependsOn: ['archived-away'] }), tasks), true);
  for (const status of ['ready', 'running', 'interrupted', 'failed', 'blocked', 'needs-human', 'stopped']) {
    a.status = status;
    assert.equal(depsDone(c, tasks), false, status);
  }
});

test('cycles and unresolved work states never yield a runnable candidate', () => {
  assert.equal(select([task('A', { dependsOn: ['B'] }), task('B', { dependsOn: ['A'] })]), null);
  for (const status of ['done', 'failed', 'blocked', 'needs-human', 'stopped']) {
    assert.equal(select([task('A', { status })]), null, status);
  }
  assert.equal(select([]), null);
});

test('selection honors scope, owner availability and resume ownership', () => {
  const owned = task('A', { preferredAgent: 'claude' });
  assert.equal(select([owned]), null);
  assert.equal(select([owned], { isAvailable: () => false }), owned);
  assert.equal(select([owned], { inScope: () => false, isAvailable: () => false }), null);
  const resume = task('B', { status: 'interrupted', lastAgent: 'claude' });
  assert.equal(select([resume]), null);
  assert.equal(select([resume], { isAvailable: () => false }), resume);
  assert.equal(selectTask('codex', [owned], { ...agents, claude: { enabled: false } }), owned);
});

test('selection ranks resume, preferred agent, domain and plain tasks above phase tests (development first) with stable ties', () => {
  const plain = task('plain');
  const domain = task('domain', { domain: ['tools/scheduler/'] });
  const owner = task('owner', { preferredAgent: 'codex' });
  const phase = task('phase', { type: 'phase-test' });
  const resume = task('resume', { status: 'interrupted' });
  const tasks = [phase, plain, domain, owner, resume];
  const before = structuredClone(tasks);
  for (const expected of [phase, plain, domain, owner, resume]) {
    assert.equal(select(tasks.filter((x) => tasks.indexOf(x) <= tasks.indexOf(expected))), expected);
  }
  assert.equal(select([plain, task('tie')]), plain);
  assert.deepEqual(tasks, before);
});

test('a task is not held back for a busy preferred agent, only for an idle one', () => {
  const task = { id: 'T-1', status: 'ready', preferredAgent: 'claude', domain: ['a/'], dependsOn: [], resources: [] };
  const idle = selectTask('codex', [task], agents, { isAvailable: () => true, busyAgents: new Set() });
  assert.equal(idle, null, 'idle preferred agent keeps its task');
  const busy = selectTask('codex', [task], agents, { isAvailable: () => true, busyAgents: new Set(['claude']) });
  assert.equal(busy, task, 'busy preferred agent releases its task to a free agent');
  const strict = selectTask('codex', [task], agents, { isAvailable: () => true, busyAgents: new Set(['claude']), stealWhenBusy: false });
  assert.equal(strict, null, 'stealWhenBusy=false restores the strict reservation');
});

test('soft domains do not serialize tasks that only overlap in append-only areas', () => {
  const agents = { claude: { enabled: true }, codex: { enabled: true } };
  const running = { id: 'A', status: 'running', domain: ['Backend/Gateway/routers/', 'Backend/AdWyse/src/'], dependsOn: [] };
  const sameHard = { id: 'B', status: 'ready', domain: ['Backend/AdWyse/src/', 'Backend/Gateway/routers/'], dependsOn: [] };
  const softOnly = { id: 'C', status: 'ready', domain: ['Backend/DataHub/', 'Backend/Gateway/routers/', 'docs/schnittstellen/'], dependsOn: [] };
  const soft = ['Backend/Gateway/routers/', 'docs/schnittstellen/'];
  assert.equal(selectTask('codex', [running, softOnly], agents, {}), null, 'without soft domains the shared routers area serializes');
  assert.equal(selectTask('codex', [running, softOnly], agents, { softDomains: soft })?.id, 'C');
  assert.equal(selectTask('codex', [running, sameHard], agents, { softDomains: soft }), null, 'a real overlap still serializes');
});

test('phase tests lock no code areas when phaseTestsLockDomains is false, docker still serializes', () => {
  const agents = { claude: { enabled: true }, codex: { enabled: true } };
  const phase = { id: 'P', type: 'phase-test', status: 'running', domain: ['testing/', 'Backend/Gateway/'], resources: ['docker'], dependsOn: [] };
  const impl = { id: 'I', status: 'ready', domain: ['Backend/Gateway/core/'], dependsOn: [] };
  const dockerImpl = { id: 'D', status: 'ready', domain: ['Backend/Streamer/'], resources: ['docker'], dependsOn: [] };
  assert.equal(selectTask('codex', [phase, impl], agents, {}), null, 'default keeps the old behaviour');
  assert.equal(selectTask('codex', [phase, impl], agents, { phaseTestsLockDomains: false })?.id, 'I');
  assert.equal(selectTask('codex', [phase, dockerImpl], agents, { phaseTestsLockDomains: false }), null, 'docker resource still serializes');
  const runningImpl = { id: 'R', status: 'running', domain: ['Backend/Gateway/'], dependsOn: [] };
  const readyPhase = { id: 'P2', type: 'phase-test', status: 'ready', domain: ['Backend/Gateway/'], resources: ['docker'], dependsOn: [] };
  assert.equal(selectTask('codex', [runningImpl, readyPhase], agents, { phaseTestsLockDomains: false })?.id, 'P2');
});

import { phaseTestsEnabled } from '../lib/phasetests.mjs';

test('phase tests: environment overrides the config, default is on, invalid values are rejected', () => {
  assert.equal(phaseTestsEnabled({}, {}), true);
  assert.equal(phaseTestsEnabled({ phaseTests: { enabled: false } }, {}), false);
  assert.equal(phaseTestsEnabled({ phaseTests: { enabled: false } }, { ARDAI_PHASE_TESTS: 'on' }), true);
  for (const off of ['off', 'OFF', '0', 'false', 'no']) assert.equal(phaseTestsEnabled({}, { ARDAI_PHASE_TESTS: off }), false, off);
  assert.equal(phaseTestsEnabled({}, { ARDAI_PHASE_TESTS: '' }), true, 'empty (compose placeholder) means: use the config');
  assert.throws(() => phaseTestsEnabled({}, { ARDAI_PHASE_TESTS: 'maybe' }), /on or off/);
});

test('an explicit agent patch reserves interrupted work even when the agent is busy or unavailable', () => {
  const pinned = task('pinned', { status: 'interrupted', preferredAgent: 'claude', agentPinned: true, lastAgent: 'codex' });
  for (const options of [{ busyAgents: new Set(['claude']) }, { isAvailable: () => false }]) {
    assert.equal(select([pinned], options), null);
    assert.equal(selectTask('claude', [pinned], agents, options), pinned);
  }
});

test('stallInfo: Stillstand durch offene Fragen, auch wenn abhängige Aufgaben noch ready sind', async () => {
  const { stallInfo, describeStall } = await import('../lib/planning.mjs');
  const tasks = [
    { id: 'A', status: 'failed' },
    { id: 'B', status: 'ready', dependsOn: ['A'] },
    { id: 'C', status: 'ready', dependsOn: ['B'] },
  ];
  const questions = [{ taskId: 'A', blocking: true, answer: null }, { taskId: 'A', blocking: true, answer: 'ok' }];
  const s = stallInfo(tasks, questions);
  assert.deepEqual(s, { questions: 1, waiting: ['A'], heldByDependencies: ['B', 'C'] });
  assert.match(describeStall(s), /Stillstand: kein Agent läuft, 1 offene Frage/);
  assert.equal(stallInfo([...tasks, { id: 'D', status: 'ready' }], questions), null, 'eine startbare Aufgabe: kein Stillstand');
  assert.equal(stallInfo([...tasks, { id: 'D', status: 'running' }], questions), null);
  assert.equal(stallInfo([{ id: 'X', status: 'done' }], []), null);
});

test('a task without work area (empty entry) is detected and blocks every other task from running in parallel', async () => {
  const { hasNoDomain, selectTask } = await import('../lib/planning.mjs');
  assert.equal(hasNoDomain({ domain: [''] }), true);
  assert.equal(hasNoDomain({ domain: [] }), true);
  assert.equal(hasNoDomain({}), true);
  assert.equal(hasNoDomain({ domain: ['/', '*'] }), true);
  assert.equal(hasNoDomain({ domain: ['src/'] }), false);
  const agents = { a: {}, b: {} };
  const tasks = [
    { id: 'T1', status: 'running', domain: [''], resources: [] },
    { id: 'T2', status: 'ready', domain: ['src/x/'], resources: [] },
  ];
  assert.equal(selectTask('b', tasks, agents), null, 'running task without area holds back everything');
  tasks[0].domain = ['src/y/'];
  assert.equal(selectTask('b', tasks, agents)?.id, 'T2', 'with real areas both agents work in parallel');
});
