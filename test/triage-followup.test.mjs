import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { autoEligible, parseTriage } from '../lib/triage.mjs';
import { notifyOptions, shouldNotify, stallKey, sendWebhook } from '../lib/notify.mjs';
import { draftCommand } from '../lib/draft-cli.mjs';
import { loadDraft } from '../lib/refinement.mjs';
import { buildReportHtml } from '../lib/report.mjs';

const task = { id: 'T-1', title: 'Modul Epg', domain: ['src/Backend/Epg/'] };

test('Auto-Übernahme: nur Klasse a mit zulässiger Bereichsergänzung, nichts Sensibles', () => {
  const a = parseTriage('{"kind":"a","summary":"Tests","answer":"Ja, Tests ergänzen","domainAdd":["testing/Backend/Epg/"]}', { task });
  assert.equal(autoEligible(a), true);
  assert.equal(autoEligible(parseTriage('{"kind":"a","summary":"x","answer":"Ja","domainAdd":[]}', { task })), false, 'reine Textantwort: Mensch');
  assert.equal(autoEligible(parseTriage('{"kind":"a","summary":"x","answer":"Ja, Secrets anpassen","domainAdd":["testing/Backend/Epg/"]}', { task })), false);
  assert.equal(autoEligible(parseTriage('{"kind":"a","summary":"x","answer":"ok","domainAdd":["testing/Backend/Epg/","deploy/prod/"]}', { task })), false, 'herabgestuft');
  assert.equal(autoEligible(parseTriage('{"kind":"b","summary":"s","question":"q","options":[{"label":"A"}]}', { task })), false);
  assert.equal(autoEligible(parseTriage('{"kind":"c","summary":"s","split":[{"title":"T"}]}', { task })), false);
  assert.equal(autoEligible(null), false);
});

test('Schnittvorschlag lässt sich als Entwurf anlegen (dieselben Befehle wie triage-accept)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-draft-'));
  try {
    const ctx = { dir, tasks: [], softDomains: [] };
    const created = draftCommand(['new', '--mode', 'adhoc', '--epic', 'EP-1', 'Neuschnitt T-1: Modul Epg'], ctx);
    const id = /^(\S+) angelegt/.exec(created)?.[1];
    assert.ok(id, created);
    draftCommand(['set', id, '--domain', '+src/a/', '--domain', '+src/b/'], ctx);
    draftCommand(['subtask', id, 'Teil 1', '--text', 'Bereich: src/a/; Größe: S'], ctx);
    draftCommand(['subtask', id, 'Teil 2', '--text', 'Bereich: src/b/; Größe: M'], ctx);
    const draft = loadDraft(dir, id);
    assert.equal(draft.epic, 'EP-1');
    assert.deepEqual(draft.subtasks.map((s) => s.title), ['Teil 1', 'Teil 2']);
    assert.deepEqual(draft.domain, ['src/a/', 'src/b/']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Bericht: Schnittvorschlag hat einen Übernehmen-Knopf nur in der Oberfläche', () => {
  const q = { id: 'Q1', taskId: 'T-1', blocking: true, question: 'F?', answer: null, triage: { kind: 'c', summary: 'zu groß', split: [{ title: 'Teil 1', domain: ['src/a/'], size: 'S' }], model: 'm' } };
  const state = { tasks: [{ id: 'T-1', title: 't', status: 'needs-human', branch: 'b', domain: [], acceptanceCriteria: [] }], agents: {}, testResults: [], questions: [q] };
  const noUi = buildReportHtml(state, {});
  assert.match(noUi, /Neu schneiden: Teil 1/);
  assert.doesNotMatch(noUi, /Als Entwurf übernehmen/);
});

test('Benachrichtigung: einmal je neuem Stillstand, Wiederholung nach der Pause, Standardwerte', () => {
  assert.deepEqual(notifyOptions({}), { webhookUrl: null, repeatMinutes: 360 });
  assert.equal(notifyOptions({ webhookUrl: ' http://x ' }).webhookUrl, 'http://x');
  const key = stallKey({ waiting: ['B', 'A'], questions: 2 });
  assert.equal(key, 'A,B|2');
  assert.equal(shouldNotify(null, key, 1000, 360), true);
  assert.equal(shouldNotify({ key, at: 1000 }, key, 1000 + 59 * 60_000, 60), false);
  assert.equal(shouldNotify({ key, at: 1000 }, key, 1000 + 60 * 60_000, 60), true);
  assert.equal(shouldNotify({ key, at: 1000 }, 'anderer', 2000, 360), true, 'anderer Stillstand: sofort');
});

test('Webhook: JSON-POST, nur http(s), Fehler werden gemeldet statt geworfen', async () => {
  let seen;
  const ok = await sendWebhook('https://example.invalid/hook', { text: 'hi' }, { fetchImpl: async (url, init) => { seen = { url, init }; return { ok: true }; } });
  assert.equal(ok.ok, true);
  assert.equal(seen.init.method, 'POST');
  assert.deepEqual(JSON.parse(seen.init.body), { text: 'hi' });
  assert.equal((await sendWebhook('ftp://x', {}, { fetchImpl: async () => ({ ok: true }) })).ok, false);
  assert.equal((await sendWebhook('not a url', {})).ok, false);
  assert.deepEqual(await sendWebhook('http://x', {}, { fetchImpl: async () => ({ ok: false, status: 500 }) }), { ok: false, error: 'HTTP 500' });
  assert.equal((await sendWebhook('http://x', {}, { fetchImpl: async () => { throw new Error('down'); } })).ok, false);
});
