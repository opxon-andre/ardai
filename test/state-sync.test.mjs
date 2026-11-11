import test from 'node:test';
import assert from 'node:assert/strict';
import { exportBundle, mergeBundle, releaseTasks, checkBundle, sameRepository, formatReport, HANDED_OVER } from '../lib/state-sync.mjs';
import { mcpEndpoint, callRemote, remoteToken } from '../lib/state-transfer.mjs';

const task = (id, status, extra = {}) => ({ id, title: id, status, branch: `task/${id}`, ...extra });
const stateOf = (tasks, questions = []) => ({ tasks, questions, nextQuestion: questions.length + 1, agents: {} });
const draft = (id, updatedAt, createdAt = '2026-01-01') => ({ id, status: 'ready', createdAt, updatedAt, title: id });

test('export drops machine-local fields, hand-over placeholders and discarded drafts', () => {
  const state = stateOf([task('A-1', 'interrupted', { sessions: { claude: 's' }, assignedAgent: 'claude' }), task('A-2', HANDED_OVER)], [{ id: 'Q1', taskId: 'A-1' }, { id: 'Q2', taskId: 'A-2' }]);
  const bundle = exportBundle({ state, drafts: [draft('DRAFT-1', 'x'), { ...draft('DRAFT-2', 'x'), status: 'discarded' }], remoteUrl: 'git@host:me/repo.git' });
  assert.deepEqual(bundle.tasks.map((x) => x.id), ['A-1']);
  assert.equal(bundle.tasks[0].sessions, undefined);
  assert.equal(bundle.tasks[0].assignedAgent, undefined);
  assert.deepEqual(bundle.questions.map((q) => q.taskId), ['A-1']);
  assert.deepEqual(bundle.drafts.map((d) => d.id), ['DRAFT-1']);
});

test('export refuses while a task is running', () => {
  assert.throws(() => exportBundle({ state: stateOf([task('A-1', 'running')]) }), /A-1/);
});

test('merge: new tasks are added, the more advanced side wins, equal progress keeps local', () => {
  const local = stateOf([task('A-1', 'ready'), task('A-2', 'done'), task('A-3', 'stopped'), task('A-4', HANDED_OVER)]);
  const bundle = exportBundle({ state: stateOf([task('A-1', 'done'), task('A-2', 'ready'), task('A-3', 'failed'), task('A-4', 'ready'), task('A-5', 'blocked')]) });
  const { report, state } = mergeBundle(local, [], bundle, { apply: true });
  assert.deepEqual(report.added, ['A-5']);
  assert.deepEqual(report.updated.sort(), ['A-1', 'A-4']);
  assert.deepEqual(report.kept, ['A-2']);
  assert.deepEqual(report.conflicts, [{ id: 'A-3', local: 'stopped', incoming: 'failed' }]);
  assert.equal(state.tasks.find((x) => x.id === 'A-1').status, 'done');
  assert.equal(state.tasks.find((x) => x.id === 'A-2').status, 'done');
  assert.equal(state.tasks.find((x) => x.id === 'A-3').status, 'stopped');
});

test('merge preview leaves the state untouched', () => {
  const local = stateOf([]);
  const { report } = mergeBundle(local, [], exportBundle({ state: stateOf([task('A-1', 'ready')]) }));
  assert.deepEqual(report.added, ['A-1']);
  assert.equal(local.tasks.length, 0);
});

test('merge keeps local machine fields and renumbers incoming questions', () => {
  const local = stateOf([task('A-1', 'ready', { assignedAgent: 'codex' })], [{ id: 'Q1', taskId: 'B-1', question: 'mine' }]);
  const bundle = exportBundle({ state: stateOf([task('A-1', 'needs-human')], [{ id: 'Q1', taskId: 'A-1', question: 'theirs', answer: null }]) });
  const { state } = mergeBundle(local, [], bundle, { apply: true });
  assert.equal(state.tasks[0].assignedAgent, 'codex');
  assert.deepEqual(state.questions.map((q) => [q.id, q.question]), [['Q1', 'mine'], ['Q2', 'theirs']]);
  assert.equal(state.nextQuestion, 3);
});

test('merge: drafts are added or updated by age; same id with another origin is a conflict', () => {
  const bundle = exportBundle({ state: stateOf([]), drafts: [draft('DRAFT-1', '2'), draft('DRAFT-2', '1'), draft('DRAFT-3', '1', '2026-02-02'), draft('DRAFT-4', '1')] });
  const { report, drafts } = mergeBundle(stateOf([]), [draft('DRAFT-1', '1'), draft('DRAFT-2', '5'), draft('DRAFT-3', '1')], bundle);
  assert.deepEqual(report.drafts.added, ['DRAFT-4']);
  assert.deepEqual(report.drafts.updated, ['DRAFT-1']);
  assert.deepEqual(report.drafts.kept, ['DRAFT-2']);
  assert.equal(report.drafts.conflicts[0].id, 'DRAFT-3');
  assert.deepEqual(drafts.map((d) => d.id).sort(), ['DRAFT-1', 'DRAFT-4']);
});

test('release locks only open tasks and hands them back on a round trip', () => {
  const source = stateOf([task('A-1', 'ready'), task('A-2', 'done'), task('A-3', 'running'), task('A-4', 'stopped')]);
  const { released, skipped } = releaseTasks(source, ['A-1', 'A-2', 'A-3', 'A-9'], { to: 'server' });
  assert.deepEqual(released, ['A-1']);
  assert.deepEqual(skipped.map((x) => x.id), ['A-2', 'A-3', 'A-9']);
  assert.equal(source.tasks[0].status, HANDED_OVER);
  // The other side worked meanwhile and sends the task back: the placeholder gives way.
  const back = exportBundle({ state: stateOf([task('A-1', 'done')]) });
  const { state } = mergeBundle(source, [], back, { apply: true });
  assert.equal(state.tasks[0].status, 'done');
  assert.equal(state.tasks[0].handedOver, undefined);
});

test('bundle validation and repository comparison', () => {
  assert.throws(() => checkBundle({}), /Kein ardai/);
  assert.throws(() => checkBundle({ format: 'ardai-state', version: 9, tasks: [], questions: [], drafts: [] }), /Version 9/);
  assert.throws(() => checkBundle({ format: 'ardai-state', version: 1, tasks: [{}], questions: [], drafts: [] }), /ohne ID/);
  assert.throws(() => checkBundle({ format: 'ardai-state', version: 1, tasks: [], questions: [], drafts: [{ id: '../x' }] }), /ungültiger/);
  assert.ok(sameRepository('git@github.com:me/repo.git', 'https://github.com/me/repo'));
  assert.ok(!sameRepository('git@github.com:me/repo.git', 'https://github.com/me/other'));
  assert.ok(!sameRepository(null, 'x'));
});

test('report text', () => {
  assert.equal(formatReport({ added: [], updated: [], kept: [], conflicts: [], drafts: { added: [], updated: [], kept: [], conflicts: [] } }), 'Nichts zu übertragen.');
});

test('remote endpoint, token and call handling', async () => {
  assert.equal(mcpEndpoint('https://h.example/ardai/'), 'https://h.example/ardai/mcp');
  assert.equal(mcpEndpoint('https://h.example/mcp?x=1'), 'https://h.example/mcp');
  assert.equal(mcpEndpoint('http://localhost:4711'), 'http://localhost:4711/mcp');
  assert.equal(mcpEndpoint('http://nas.lan:4711/'), 'http://nas.lan:4711/mcp', 'plain http is allowed between instances');
  assert.throws(() => mcpEndpoint('ftp://h.example'), /http/);
  assert.throws(() => mcpEndpoint('not a url'));
  assert.throws(() => remoteToken({}), /ARDAI_REMOTE_TOKEN/);
  assert.equal(remoteToken({ ARDAI_REMOTE_TOKEN: ' tok ' }), 'tok');
  const reply = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });
  const ok = await callRemote('https://h.example', 't', 'x', {}, { fetchImpl: reply(200, { result: { isError: false, content: [{ text: '{"a":1}' }] } }) });
  assert.deepEqual(ok, { a: 1 });
  await assert.rejects(callRemote('https://h.example', 't', 'x', {}, { fetchImpl: reply(401, {}) }), /401/);
  await assert.rejects(callRemote('https://h.example', 't', 'x', {}, { fetchImpl: reply(200, { result: { isError: true, content: [{ text: 'kaputt' }] } }) }), /kaputt/);
});

test('partial export leaves running tasks out and reports them as pending', () => {
  const state = stateOf([task('A-1', 'done'), task('A-2', 'running', { sessions: { claude: 's' } }), task('A-3', 'ready')], [{ id: 'Q1', taskId: 'A-2' }, { id: 'Q2', taskId: 'A-3' }]);
  const bundle = exportBundle({ state, partial: true });
  assert.deepEqual(bundle.tasks.map((x) => x.id), ['A-1', 'A-3']);
  assert.deepEqual(bundle.pending, ['A-2']);
  assert.deepEqual(bundle.questions.map((q) => q.taskId), ['A-3']);
  assert.deepEqual(exportBundle({ state: stateOf([task('A-1', 'done')]) }).pending, []);
});

test('tasks stopped for a handover arrive resumable, others stay as they are', () => {
  const bundle = exportBundle({ state: stateOf([task('A-1', 'stopped', { resumeOnImport: true }), task('A-2', 'stopped')]) });
  const { state } = mergeBundle(stateOf([]), [], bundle, { apply: true });
  assert.equal(state.tasks.find((x) => x.id === 'A-1').status, 'interrupted');
  assert.equal(state.tasks.find((x) => x.id === 'A-1').resumeOnImport, undefined);
  assert.equal(state.tasks.find((x) => x.id === 'A-2').status, 'stopped');
});

test('a pull gate blocks starting but never sends by itself', async () => {
  const { scheduleTransfer, transferDue } = await import('../lib/state-sync.mjs');
  const state = { tasks: [] };
  scheduleTransfer(state, { to: 'laptop', via: 'pull' });
  assert.equal(state.transfer.via, 'pull');
  assert.equal(transferDue(state, { running: 0 }), false);
});

test('export records per task whether the source has a branch, so tasks without work never block the import', () => {
  const state = stateOf([task('A-1', 'stopped'), task('A-2', 'interrupted'), task('A-3', 'done')]);
  const bundle = exportBundle({ state, branches: { 'A-1': false, 'A-2': true } });
  const flag = (id) => bundle.tasks.find((x) => x.id === id).hasBranch;
  assert.equal(flag('A-1'), false, 'stopped from Jira, never started: nothing to fetch');
  assert.equal(flag('A-2'), true);
  assert.equal(flag('A-3'), undefined, 'not reported means no check');
  assert.equal(exportBundle({ state }).tasks[0].hasBranch, undefined, 'older callers stay compatible');
});
