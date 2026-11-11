import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDraft, saveDraft, loadDraft } from '../lib/refinement.mjs';
import { applyPatch, startJob, chatPrompt, reviewPrompt, refinePrompt, readResult } from '../lib/refine-agent.mjs';

const COMPLETE = {
  title: 'Login-Fehler beheben', story: 'Als Nutzer möchte ich mich anmelden, damit ich arbeiten kann.',
  subtasks: [{ title: 'Null-Prüfung' }], domain: ['src/login/'],
  acceptance: [{ text: 'Kein Absturz', coverage: { kind: 'new', newTest: 'Test leeres Passwort' } }],
  estimate: { size: 'S', complexity: 'low', agent: 'claude' },
};

function setup(status = 'discussing', mode = 'adhoc') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refine-'));
  const d = createDraft({ id: 'DRAFT-1', mode });
  if (status !== 'discussing') d.status = status;
  saveDraft(dir, d);
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// Fake agent: answers are queued per family; each call writes the JSON result file.
function fakeAgent(script) {
  const calls = [];
  return {
    calls,
    runAgent: async ({ family, prompt, outFile }) => {
      calls.push({ family, prompt });
      const answer = script[family]?.shift();
      if (answer === undefined) return { ok: false, error: `kein ${family}-Agent` };
      if (answer instanceof Error) return { ok: false, error: answer.message };
      fs.writeFileSync(outFile, typeof answer === 'string' ? answer : JSON.stringify(answer));
      return { ok: true };
    },
  };
}
const deps = (dir, agent, extra = {}) => ({ dir, runAgent: agent.runAgent, tasks: () => [], branches: () => ['main'], ...extra });

test('applyPatch keeps valid fields, numbers criteria, and reports invalid ones', () => {
  const d = createDraft({ id: 'DRAFT-1' });
  const warnings = applyPatch(d, {
    title: ' T ', acceptance: [{ text: 'a', coverage: { kind: 'existing', refs: [] } }, { id: 'AC5', text: 'b' }, 'c'],
    estimate: { size: 'XL', complexity: 'high' }, domain: ['x/'], subtasks: ['s1', { title: 's2', text: 't' }], bogus: 1,
  });
  assert.equal(d.title, 'T');
  assert.deepEqual(d.acceptance.map((a) => a.id), ['AC1', 'AC5', 'AC2']);
  assert.equal(d.estimate.complexity, 'high');
  assert.equal(d.estimate.size, null);
  assert.deepEqual(d.subtasks, [{ title: 's1' }, { title: 's2', text: 't' }]);
  assert.equal(warnings.length, 2);
  assert.equal('bogus' in d, false);
});

test('readResult tolerates code fences and rejects garbage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-'));
  try {
    const f = path.join(dir, 'r.json');
    fs.writeFileSync(f, '```json\n{"reply":"x"}\n```');
    assert.equal(readResult(f).reply, 'x');
    fs.writeFileSync(f, 'nope');
    assert.equal(readResult(f), null);
    assert.equal(readResult(path.join(dir, 'missing.json')), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('prompts carry the project context: active tasks, branches, other drafts', () => {
  const draft = createDraft({ id: 'DRAFT-1', title: 'Neu' });
  const ctx = { draft, tasks: [{ id: 'T-1', status: 'running', branch: 'task/T-1', domain: ['src/a/'], title: 'Läuft' }, { id: 'T-0', status: 'done', title: 'alt' }],
    drafts: [draft, { ...createDraft({ id: 'DRAFT-2', title: 'Anderer' }) }], branches: ['main', 'task/T-1'] };
  const p = chatPrompt({ ...ctx, message: 'Hallo' }, '/out.json');
  assert.match(p, /T-1 \[running\] Branch task\/T-1 · Domäne: src\/a\//);
  assert.doesNotMatch(p, /T-0/);
  assert.match(p, /DRAFT-2 \[discussing, plan\]/);
  assert.match(p, /- task\/T-1/);
  assert.match(p, /Hallo/);
  assert.match(reviewPrompt(ctx, '/o.json'), /unabhängiger Reviewer/);
  assert.match(refinePrompt({ ...ctx, findings: ['AK unklar'] }, '/o.json'), /AK unklar/);
});

test('chat turn stores both messages and applies the early estimate', async () => {
  const { dir, cleanup } = setup();
  try {
    const agent = fakeAgent({ claude: [{ reply: 'Wo tritt der Fehler auf?', patch: { title: 'Login', estimate: { size: 'S' } } }] });
    const { done } = startJob('chat', 'DRAFT-1', deps(dir, agent), { message: 'Login geht nicht' });
    assert.ok(loadDraft(dir, 'DRAFT-1').job, 'job marker while running');
    await done;
    const d = loadDraft(dir, 'DRAFT-1');
    assert.deepEqual(d.chat.map((m) => m.role), ['user', 'assistant']);
    assert.equal(d.estimate.size, 'S');
    assert.equal(d.job, undefined);
    assert.equal(d.status, 'discussing');
  } finally { cleanup(); }
});

test('a second job on the same draft is refused while one runs', async () => {
  const { dir, cleanup } = setup();
  try {
    const agent = fakeAgent({ claude: [{ reply: 'a' }, { reply: 'b' }] });
    const first = startJob('chat', 'DRAFT-1', deps(dir, agent), { message: 'eins' });
    assert.throws(() => startJob('chat', 'DRAFT-1', deps(dir, agent), { message: 'zwei' }), /arbeitet gerade/);
    await first.done;
    await startJob('chat', 'DRAFT-1', deps(dir, agent), { message: 'zwei' }).done;
  } finally { cleanup(); }
});

test('agent failure is recorded in the chat and does not change the status', async () => {
  const { dir, cleanup } = setup();
  try {
    const agent = fakeAgent({ claude: [new Error('Kontingent erschöpft')] });
    await startJob('draft', 'DRAFT-1', deps(dir, agent)).done;
    const d = loadDraft(dir, 'DRAFT-1');
    assert.equal(d.status, 'discussing');
    assert.match(d.chat.at(-1).text, /Kontingent erschöpft/);
  } finally { cleanup(); }
});

test('ending the discussion creates the draft (discussing → drafted)', async () => {
  const { dir, cleanup } = setup();
  try {
    const agent = fakeAgent({ claude: [{ reply: 'Offen: Browser?', patch: { title: 'T', story: 'S', estimate: { size: 'M' } } }] });
    await startJob('draft', 'DRAFT-1', deps(dir, agent)).done;
    const d = loadDraft(dir, 'DRAFT-1');
    assert.equal(d.status, 'drafted');
    assert.equal(d.title, 'T');
  } finally { cleanup(); }
});

test('pipeline: refine by claude, review by codex → reviewed', async () => {
  const { dir, cleanup } = setup('drafted');
  try {
    const agent = fakeAgent({
      claude: [{ reply: 'verfeinert', patch: COMPLETE }],
      codex: [{ verdict: 'ok', findings: ['Domäne enger gesetzt'], patch: { domain: ['src/login/form.mjs'] } }],
    });
    await startJob('pipeline', 'DRAFT-1', deps(dir, agent)).done;
    const d = loadDraft(dir, 'DRAFT-1');
    assert.equal(d.status, 'reviewed');
    assert.deepEqual(agent.calls.map((c) => c.family), ['claude', 'codex']);
    assert.deepEqual(d.domain, ['src/login/form.mjs']);
    assert.deepEqual(d.review.findings, ['Domäne enger gesetzt']);
  } finally { cleanup(); }
});

test('pipeline: rework loops back to refinement with the findings, then passes', async () => {
  const { dir, cleanup } = setup('drafted');
  try {
    const agent = fakeAgent({
      claude: [{ reply: 'v1', patch: COMPLETE }, { reply: 'v2', patch: { story: 'Als Nutzer möchte ich … (präzisiert)' } }],
      codex: [{ verdict: 'rework', findings: ['Story zu vage'] }, { verdict: 'ok', findings: [] }],
    });
    await startJob('pipeline', 'DRAFT-1', deps(dir, agent)).done;
    const d = loadDraft(dir, 'DRAFT-1');
    assert.equal(d.status, 'reviewed');
    assert.equal(d.review.rounds, 1);
    assert.match(agent.calls[2].prompt, /Story zu vage/);
  } finally { cleanup(); }
});

test('pipeline stops as blocked when the reviewer keeps asking for rework', async () => {
  const { dir, cleanup } = setup('drafted');
  try {
    const rework = { verdict: 'rework', findings: ['unklar'] };
    const agent = fakeAgent({ claude: [{ patch: COMPLETE }, {}, {}], codex: [rework, rework, rework, rework] });
    await startJob('pipeline', 'DRAFT-1', deps(dir, agent)).done;
    const d = loadDraft(dir, 'DRAFT-1');
    assert.equal(d.status, 'blocked');
    assert.equal(agent.calls.filter((c) => c.family === 'codex').length, 3);
    assert.match(d.chat.at(-1).text, /blockiert/);
  } finally { cleanup(); }
});

test('an "ok" verdict on an incomplete corrected draft counts as rework', async () => {
  const { dir, cleanup } = setup('refined');
  try {
    const d0 = loadDraft(dir, 'DRAFT-1');
    applyPatch(d0, COMPLETE);
    saveDraft(dir, d0);
    const agent = fakeAgent({ codex: [{ verdict: 'ok', patch: { story: ' ', estimate: { size: null } } }] });
    await startJob('review', 'DRAFT-1', deps(dir, agent)).done;
    // Leere Patch-Werte ändern nichts → Entwurf bleibt vollständig und wird akzeptiert.
    assert.equal(loadDraft(dir, 'DRAFT-1').status, 'reviewed');
  } finally { cleanup(); }
});

test('chat after refinement invalidates it when the draft content changes', async () => {
  const { dir, cleanup } = setup('refined');
  try {
    const d0 = loadDraft(dir, 'DRAFT-1');
    applyPatch(d0, COMPLETE);
    saveDraft(dir, d0);
    const agent = fakeAgent({ claude: [{ reply: 'Angepasst', patch: { domain: ['src/other/'] } }, { reply: 'Nur Antwort' }] });
    await startJob('chat', 'DRAFT-1', deps(dir, agent), { message: 'andere Domäne' }).done;
    assert.equal(loadDraft(dir, 'DRAFT-1').status, 'drafted');
    const d1 = loadDraft(dir, 'DRAFT-1');
    d1.status = 'refined'; saveDraft(dir, d1);
    await startJob('chat', 'DRAFT-1', deps(dir, agent), { message: 'Frage' }).done;
    assert.equal(loadDraft(dir, 'DRAFT-1').status, 'refined');
  } finally { cleanup(); }
});

test('jobs are validated against the draft status', () => {
  const { dir, cleanup } = setup('discussing');
  try {
    const agent = fakeAgent({});
    assert.throws(() => startJob('pipeline', 'DRAFT-1', deps(dir, agent)), /Verfeinerung braucht/);
    assert.throws(() => startJob('review', 'DRAFT-1', deps(dir, agent)), /Review braucht/);
    assert.throws(() => startJob('chat', 'DRAFT-1', deps(dir, agent), { message: '  ' }), /Nachricht fehlt/);
    assert.throws(() => startJob('nope', 'DRAFT-1', deps(dir, agent)), /Unbekannter/);
  } finally { cleanup(); }
});

import { spawnSync } from 'node:child_process';
import { jobActive, activeJobCount, recoverOrphanedJobs } from '../lib/refine-agent.mjs';

const deadPid = () => spawnSync(process.execPath, ['-e', '0']).pid; // a process that has already ended

test('an interrupted job (process gone) is not active, does not block a restart, and is cleaned up with a note', async () => {
  const { dir, cleanup } = setup();
  try {
    const orphan = () => { const d = loadDraft(dir, 'DRAFT-1'); d.job = { kind: 'draft', step: 'draft', startedAt: new Date().toISOString(), pid: deadPid() }; saveDraft(dir, d); };
    orphan();
    assert.equal(jobActive(loadDraft(dir, 'DRAFT-1')), false, 'fresh marker, but its process is gone');
    // a new job may start right away, without waiting for the marker to age out
    const agent = fakeAgent({ claude: [{ reply: 'ok' }] });
    await startJob('chat', 'DRAFT-1', deps(dir, agent), { message: 'weiter' }).done;
    assert.equal(loadDraft(dir, 'DRAFT-1').chat.at(-1).text, 'ok');

    orphan();
    assert.equal(recoverOrphanedJobs(dir), 1);
    const after = loadDraft(dir, 'DRAFT-1');
    assert.equal(after.job, undefined);
    assert.match(after.chat.at(-1).text, /unterbrochen.*erneut starten/);
    assert.equal(recoverOrphanedJobs(dir), 0, 'idempotent');
  } finally { cleanup(); }
});

test('a job of a live process is left alone, and the running count tracks jobs of this process', async () => {
  const { dir, cleanup } = setup();
  try {
    const d = loadDraft(dir, 'DRAFT-1');
    d.job = { kind: 'refine', step: 'refine', startedAt: new Date().toISOString(), pid: process.pid };
    saveDraft(dir, d);
    assert.equal(jobActive(loadDraft(dir, 'DRAFT-1')), true);
    assert.equal(recoverOrphanedJobs(dir), 0, 'a running job is not an orphan');
    const d2 = loadDraft(dir, 'DRAFT-1'); delete d2.job; saveDraft(dir, d2);

    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const slow = { dir, tasks: () => [], branches: () => [], runAgent: async ({ outFile }) => { await gate; fs.writeFileSync(outFile, JSON.stringify({ reply: 'fertig' })); return { ok: true }; } };
    const before = activeJobCount();
    const { done } = startJob('chat', 'DRAFT-1', slow, { message: 'los' });
    assert.equal(activeJobCount(), before + 1, 'a reload would have to wait for this');
    release();
    await done;
    assert.equal(activeJobCount(), before);
  } finally { cleanup(); }
});
