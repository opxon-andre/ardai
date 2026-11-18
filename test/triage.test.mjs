import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTriage, safeDomainAdditions, duplicatesOf, createTriage, triagePrompt } from '../lib/triage.mjs';
import { buildReportHtml } from '../lib/report.mjs';

const task = { id: 'T-1', title: 'Modul Epg', domain: ['src/Backend/Epg/'] };

test('Triage: Bereichsvorschläge nur für Tests/Doku des eigenen Moduls und gemeinsame Bereiche, nie Sensibles', () => {
  const ok = safeDomainAdditions(['testing/Backend/Epg/', 'docs/schnittstellen/', 'src/Backend/Other/', 'deploy/prod.yaml', 'config/secrets.json', '../x', 'docs/keycloak.md'], task, ['docs/schnittstellen/']);
  assert.deepEqual(ok, ['testing/Backend/Epg/', 'docs/schnittstellen/']);
});

test('Triage: Antworten werden validiert, unzulässige Bereiche stufen auf "braucht Mensch" zurück', () => {
  const a = parseTriage('{"kind":"a","summary":"Tests des Moduls","answer":"Ja, Tests ergänzen","domainAdd":["testing/Backend/Epg/"]}', { task });
  assert.deepEqual(a, { kind: 'a', summary: 'Tests des Moduls', answer: 'Ja, Tests ergänzen', domainAdd: ['testing/Backend/Epg/'] });
  const down = parseTriage('{"kind":"a","summary":"x","answer":"ok","domainAdd":["testing/Backend/Epg/","deploy/prod/"]}', { task });
  assert.equal(down.kind, 'b');
  const b = parseTriage('Text {"kind":"b","summary":"s","question":"Welche?","options":[{"label":"A","answer":"Nimm A"},{"label":"B"}],"recommendation":"A"} Ende', { task });
  assert.equal(b.options.length, 2);
  assert.equal(b.recommendation, 'A');
  const c = parseTriage('{"kind":"c","summary":"zu groß","split":[{"title":"Teil 1","domain":["src/x/"],"size":"S"},{"title":""}]}', { task });
  assert.deepEqual(c.split, [{ title: 'Teil 1', domain: ['src/x/'], size: 'S' }]);
  for (const bad of ['', 'kein json', '{"kind":"z"}', '{"kind":"a","answer":""}']) assert.equal(parseTriage(bad, { task }), null);
});

test('Triage: gleichartige Fragen derselben Aufgabe werden erkannt', () => {
  const qs = [{ id: 'Q1', taskId: 'T-1', blocking: true, question: 'Darf ich docs/ ändern?' }, { id: 'Q2', taskId: 'T-1', blocking: true, question: 'darf ich DOCS/ ändern' }, { id: 'Q3', taskId: 'T-2', blocking: true, question: 'Darf ich docs/ ändern?' }];
  assert.deepEqual(duplicatesOf(qs[1], qs), ['Q1']);
  assert.deepEqual(duplicatesOf(qs[2], qs), []);
});

test('Triage: aus, ohne Modell oder bei Fehlern/Timeouts -> null, nie ein Absturz', async () => {
  assert.equal(createTriage({ enabled: false, url: 'http://x' }), null);
  assert.equal(createTriage({ enabled: true }), null, 'ohne URL');
  const input = { question: { question: 'F?' }, task };
  const failing = createTriage({ enabled: true, url: 'http://x' }, { fetchImpl: async () => { throw new Error('down'); } });
  assert.equal(await failing(input), null);
  const bad = createTriage({ enabled: true, url: 'http://x' }, { fetchImpl: async () => ({ ok: true, json: async () => ({ message: { content: 'Unsinn' } }) }) });
  assert.equal(await bad(input), null);
  const good = createTriage({ enabled: true, url: 'http://x', model: 'm' }, { fetchImpl: async (url, init) => { assert.match(JSON.parse(init.body).messages[0].content, /Darf ich\?/); return { ok: true, json: async () => ({ message: { content: '{"kind":"b","summary":"s","question":"q","options":[{"label":"A"}]}' } }) }; } });
  const r = await good({ question: { question: 'Darf ich?' }, task });
  assert.equal(r.kind, 'b');
  assert.equal(r.model, 'm');
  assert.match(triagePrompt({ question: { question: 'Darf ich?' }, task }), /Darf ich\?/);
});

test('Bericht zeigt Vorschlag mit Übernehmen-Knopf nur in der Oberfläche', () => {
  const state = { tasks: [{ id: 'T-1', title: 't', status: 'needs-human', branch: 'b', domain: [], acceptanceCriteria: [] }], agents: {}, testResults: [], questions: [{ id: 'Q1', taskId: 'T-1', blocking: true, question: 'F?', answer: null, triage: { kind: 'a', summary: 'Regelfall', answer: 'Ja', domainAdd: ['docs/'], model: 'm' } }, { id: 'Q2', taskId: 'T-1', blocking: true, question: 'F?', answer: null, duplicateOf: 'Q1' }] };
  const html = buildReportHtml(state, {});
  assert.match(html, /Vorschlag \(m\)/);
  assert.match(html, /Gleichartig zu Q1/);
  assert.doesNotMatch(html, /data-action="triage-accept"/);
});
