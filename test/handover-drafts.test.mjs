import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDraft, saveDraft, loadDraft, transition } from '../lib/refinement.mjs';
import { applyPatch } from '../lib/refine-agent.mjs';
import { handover, taskItem, subtaskList, localTaskId } from '../lib/handover.mjs';

const PATCH = {
  title: 'Login-Fehler', story: 'Als Nutzer möchte ich …', subtasks: [{ title: 'Null-Prüfung', text: 'src/login prüfen' }], domain: ['src/login/'],
  acceptance: [{ text: 'Kein Absturz', coverage: { kind: 'new', newTest: 'leeres Passwort' } }, { text: 'Fehlermeldung', coverage: { kind: 'existing', refs: ['test/login.test.mjs'] } }],
  estimate: { size: 'S', complexity: 'low', agent: 'codex' },
};

function ready(dir, id, extra = {}) {
  const d = createDraft({ id, mode: 'adhoc', epic: extra.epic });
  applyPatch(d, { ...PATCH, ...extra.patch });
  d.dependsOn = extra.dependsOn || [];
  for (const s of ['drafted', 'refined', 'reviewed', 'ready']) transition(d, s);
  d.release = 'immediate';
  saveDraft(dir, d);
  return d;
}

function env(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handover-'));
  const requests = [];
  let n = 100;
  const jira = extra.noJira ? null : { request: async (method, url, body) => {
    if (extra.failOn && requests.length === extra.failOn) { requests.push('fail'); throw new Error('Jira 500'); }
    requests.push({ method, url, body });
    return { key: `ABC-${++n}` };
  } };
  const queued = [];
  const deps = { dir, handoverDir: path.join(dir, '.handover'), jira, jiraCfg: { projectKey: 'ABC' }, keyRe: /^[A-Z][A-Z0-9]+-\d+$/, queueFile: async (f) => { queued.push(JSON.parse(fs.readFileSync(f, 'utf8'))); return 'eingeplant'; } };
  return { dir, deps, requests, queued, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('subtasks: technical requirements plus one per new test', () => {
  const d = createDraft({ id: 'DRAFT-1' }); applyPatch(d, PATCH);
  assert.deepEqual(subtaskList(d).map((s) => s.title), ['Null-Prüfung', 'Test: Kein Absturz']);
  const item = taskItem(d, 'ABC-1');
  assert.equal(item.preferredAgent, 'codex');
  assert.equal(item.size, 'S');
  assert.match(item.acceptanceCriteria[0], /\[Neuer Test: leeres Passwort\]/);
  assert.match(item.acceptanceCriteria[1], /Bestehende Tests: test\/login.test.mjs/);
  assert.equal(localTaskId(d), 'local-1');
});

test('handover creates the story with subtasks in Jira and queues the task', async () => {
  const e = env();
  try {
    ready(e.dir, 'DRAFT-1', { epic: 'ABC-7' });
    const out = await handover(['DRAFT-1'], e.deps);
    assert.deepEqual(out.tasks, [{ draft: 'DRAFT-1', task: 'ABC-101', jira: true }]);
    const [story, sub1, sub2] = e.requests;
    assert.equal(story.body.fields.issuetype.name, 'Story');
    assert.deepEqual(story.body.fields.parent, { key: 'ABC-7' });
    assert.equal(sub1.body.fields.issuetype.name, 'Sub-task');
    assert.deepEqual(sub2.body.fields.parent, { key: 'ABC-101' });
    assert.equal(e.requests.length, 3);
    assert.equal(e.queued[0][0].id, 'ABC-101');
    const d = loadDraft(e.dir, 'DRAFT-1');
    assert.equal(d.status, 'queued');
    assert.equal(d.taskId, 'ABC-101');
  } finally { e.cleanup(); }
});

test('a Jira failure keeps progress and a retry creates nothing twice', async () => {
  const e = env({ failOn: 2 });
  try {
    ready(e.dir, 'DRAFT-1');
    await assert.rejects(handover(['DRAFT-1'], e.deps), /Jira 500/);
    let d = loadDraft(e.dir, 'DRAFT-1');
    assert.equal(d.status, 'ready');
    assert.equal(d.jira.key, 'ABC-101');
    assert.equal(e.queued.length, 0);
    const retry = env();
    retry.deps.dir = e.dir; retry.deps.handoverDir = e.deps.handoverDir; retry.deps.queueFile = e.deps.queueFile;
    await handover(['DRAFT-1'], retry.deps);
    assert.equal(retry.requests.length, 1, 'only the missing second subtask; story and first subtask exist');
    assert.equal(loadDraft(e.dir, 'DRAFT-1').jira.subtasks.length, 2);
    assert.equal(loadDraft(e.dir, 'DRAFT-1').status, 'queued');
  } finally { e.cleanup(); }
});

test('without Jira access the handover needs explicit local confirmation', async () => {
  const e = env({ noJira: true });
  try {
    ready(e.dir, 'DRAFT-1');
    await assert.rejects(handover(['DRAFT-1'], e.deps), /Kein Jira-Zugang/);
    assert.equal(loadDraft(e.dir, 'DRAFT-1').status, 'ready');
    const out = await handover(['DRAFT-1'], e.deps, { local: true });
    assert.deepEqual(out.tasks, [{ draft: 'DRAFT-1', task: 'local-1', jira: false }]);
  } finally { e.cleanup(); }
});

test('bundle: dependencies between drafts are mapped to ticket keys and ordered', async () => {
  const e = env();
  try {
    ready(e.dir, 'DRAFT-1', { dependsOn: ['DRAFT-2'], patch: { domain: ['a/'] } });
    ready(e.dir, 'DRAFT-2', { patch: { domain: ['b/'] } });
    await handover(['DRAFT-1', 'DRAFT-2'], e.deps);
    const items = e.queued[0];
    assert.deepEqual(items.map((i) => i.id), ['ABC-101', 'ABC-104']);
    assert.equal(items.find((i) => i.title).dependsOn[0] || items[1].dependsOn[0], 'ABC-101');
    assert.deepEqual(items[1].dependsOn, ['ABC-101']);
  } finally { e.cleanup(); }
});

test('a dependency on an unhanded draft outside the bundle is refused', async () => {
  const e = env();
  try {
    ready(e.dir, 'DRAFT-1', { dependsOn: ['DRAFT-2'] });
    saveDraft(e.dir, createDraft({ id: 'DRAFT-2' }));
    await assert.rejects(handover(['DRAFT-1'], e.deps), /noch nicht übergeben/);
    assert.equal(e.requests.length, 0);
  } finally { e.cleanup(); }
});

test('only released drafts can be handed over', async () => {
  const e = env();
  try {
    saveDraft(e.dir, createDraft({ id: 'DRAFT-1' }));
    await assert.rejects(handover(['DRAFT-1'], e.deps), /nur für freigegebene/);
    await assert.rejects(handover(['DRAFT-9'], e.deps), /Unbekannter Entwurf/);
  } finally { e.cleanup(); }
});
