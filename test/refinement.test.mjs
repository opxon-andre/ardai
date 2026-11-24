import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createDraft, setEstimate, refinementGaps, transition, recordReview, immediateEligibility,
  release, bundleFor, saveDraft, loadDraft, loadDrafts, nextDraftId,
} from '../lib/refinement.mjs';

function complete(id, extra = {}) {
  const d = createDraft({ id, mode: extra.mode || 'adhoc', epic: extra.epic ?? null, title: 'Titel' });
  d.story = 'Als Nutzer will ich …';
  d.subtasks = [{ title: 'Umsetzen' }];
  d.acceptance = [{ id: 'AC1', text: 'Funktioniert', coverage: { kind: 'existing', refs: ['test/a.test.mjs'] } }];
  d.domain = extra.domain || [`src/${id}/`];
  setEstimate(d, { size: extra.size || 'S', complexity: 'low', agent: 'claude' });
  transition(d, 'drafted');
  transition(d, 'refined');
  return d;
}

test('refined requires story, subtasks, criteria, test coverage decision and estimate', () => {
  const d = createDraft({ id: 'DRAFT-1', title: 'x' });
  transition(d, 'drafted');
  assert.throws(() => transition(d, 'refined'), /User Story fehlt/);
  assert.ok(refinementGaps(d).includes('Aufwand (size) fehlt'));
  d.story = 's'; d.subtasks = [{ title: 't' }]; d.domain = ['a/'];
  d.acceptance = [{ id: 'AC1', text: 'x', coverage: { kind: 'new' } }];
  setEstimate(d, { size: 'M', complexity: 'medium', agent: 'codex' });
  assert.throws(() => transition(d, 'refined'), /Neuer Test nicht beschrieben: AC1/);
  d.acceptance[0].coverage.newTest = 'Testfall beschreiben';
  assert.equal(transition(d, 'refined').status, 'refined');
});

test('estimate accepts partial early values and rejects invalid ones', () => {
  const d = createDraft({ id: 'DRAFT-1' });
  setEstimate(d, { size: 'L' });
  assert.deepEqual(d.estimate, { size: 'L', complexity: null, agent: null });
  assert.throws(() => setEstimate(d, { size: 'XL' }), /size/);
  assert.throws(() => setEstimate(d, { agent: 'gpt' }), /agent/);
  assert.throws(() => setEstimate(d, { cost: 1 }), /Unbekanntes/);
});

test('invalid transitions are rejected', () => {
  const d = createDraft({ id: 'DRAFT-1' });
  assert.throws(() => transition(d, 'ready'), /nicht erlaubt/);
});

test('review loop: rework returns to refinement and blocks after the round limit', () => {
  const d = complete('A');
  recordReview(d, { verdict: 'rework', findings: ['AK unklar'] });
  assert.equal(d.status, 'rework');
  transition(d, 'refined');
  recordReview(d, { verdict: 'rework' });
  transition(d, 'refined');
  recordReview(d, { verdict: 'rework' });
  assert.equal(d.status, 'blocked');
  assert.equal(d.review.rounds, 3);
  transition(d, 'refined');
  assert.equal(recordReview(d, { verdict: 'ok' }).status, 'reviewed');
});

test('immediate release only for conflict-free S tickets', () => {
  const tasks = [{ id: 'T-1', status: 'running', domain: ['src/busy/'] }];
  const small = complete('A', { domain: ['src/free/'] });
  recordReview(small, { verdict: 'ok' });
  assert.equal(immediateEligibility(small, tasks).ok, true);

  const clash = complete('B', { domain: ['src/busy/x.mjs'] });
  recordReview(clash, { verdict: 'ok' });
  assert.match(immediateEligibility(clash, tasks).reasons.join(), /T-1/);
  assert.throws(() => release(clash, tasks, { immediate: true }), /Sofortübergabe nicht möglich/);

  const medium = complete('C', { size: 'M', domain: ['src/c/'] });
  recordReview(medium, { verdict: 'ok' });
  assert.match(immediateEligibility(medium, []).reasons.join(), /nicht S/);
});

test('ad-hoc defaults to immediate when eligible, plan with epic defaults to bundle but can go direct', () => {
  const adhoc = complete('A', { domain: ['src/a/'] });
  recordReview(adhoc, { verdict: 'ok' });
  assert.equal(release(adhoc, []).release, 'immediate');

  const plan = complete('P', { mode: 'plan', epic: 'EPIC-1', domain: ['src/p/'] });
  recordReview(plan, { verdict: 'ok' });
  assert.equal(release(plan, []).release, 'bundle');
  assert.deepEqual(bundleFor([plan], 'EPIC-1'), [plan]);

  const direct = complete('Q', { mode: 'plan', epic: 'EPIC-1', domain: ['src/q/'] });
  recordReview(direct, { verdict: 'ok' });
  assert.equal(release(direct, [], { immediate: true }).release, 'immediate');
});

test('drafts persist and ids count up', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drafts-'));
  try {
    assert.deepEqual(loadDrafts(dir), []);
    assert.equal(nextDraftId(dir), 'DRAFT-1');
    saveDraft(dir, createDraft({ id: nextDraftId(dir), title: 'a' }));
    assert.equal(nextDraftId(dir), 'DRAFT-2');
    assert.equal(loadDraft(dir, 'DRAFT-1').title, 'a');
    assert.throws(() => loadDraft(dir, '../x'), /Ungültige/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('loadDrafts skips damaged or foreign files instead of failing the whole list', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const pth = await import('node:path');
  const { loadDrafts } = await import('../lib/refinement.mjs');
  const dir = fs.mkdtempSync(pth.join(os.tmpdir(), 'drafts-'));
  fs.writeFileSync(pth.join(dir, 'DRAFT-1.json'), JSON.stringify({ id: 'DRAFT-1', createdAt: '2026-01-02' }));
  fs.writeFileSync(pth.join(dir, 'DRAFT-2.json'), JSON.stringify({ id: 'DRAFT-2' }));
  fs.writeFileSync(pth.join(dir, 'other.json'), JSON.stringify({ x: 1 }));
  fs.writeFileSync(pth.join(dir, 'broken.json'), '{nope');
  assert.deepEqual(loadDrafts(dir).map((d) => d.id), ['DRAFT-2', 'DRAFT-1']);
});
