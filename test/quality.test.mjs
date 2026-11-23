import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeQualitySummary, readQualitySummary, safeUrl } from '../lib/quality.mjs';
import { buildReportHtml } from '../lib/report.mjs';

const raw = () => ({
  schema: 1, generated_at: '2026-10-24T18:00:00Z', revision: 'abc1234', overall_gate: 'failed', report_url: 'file:///C:/x/report.html',
  components: [
    { name: 'gateway', coverage: { lines_percent: 94.9, branches_percent: 80, baseline_lines_percent: 95.2 }, findings: { total: 5, new: 2, error: 1, warning: 4, info: 0 }, gate: 'failed', detail_url: 'http://127.0.0.1:9100/dashboard?id=gw' },
    { name: 'spa', coverage: { lines_percent: 91.4 }, findings: { total: 0 }, gate: 'passed', detail_url: 'javascript:alert(1)' },
  ],
});

test('summary is normalized, unknown or unsafe values are dropped', () => {
  const q = normalizeQualitySummary(raw());
  assert.equal(q.gate, 'failed');
  assert.equal(q.components[0].coverage.baseline, 95.2);
  assert.equal(q.components[1].coverage.branches, null);
  assert.equal(q.components[1].url, '', 'javascript: links are rejected');
  assert.equal(safeUrl('https://example.org/a'), 'https://example.org/a');
  assert.equal(safeUrl('data:text/html,x'), '');
  assert.equal(normalizeQualitySummary({ schema: 2, components: [] }), null);
  assert.equal(normalizeQualitySummary({ schema: 1, components: [] }), null);
});

test('reader returns null without a file and an error object for broken files', () => {
  assert.equal(readQualitySummary(null), null);
  assert.deepEqual(readQualitySummary('does-not-exist.json'), { empty: true });
  const file = new URL('.quality-broken.json', import.meta.url);
  fs.writeFileSync(file, '{ nope');
  try { assert.deepEqual(readQualitySummary(file.pathname.replace(/^\/([A-Za-z]:)/, '$1')), { error: 'unlesbar oder falsches Schema' }); } finally { fs.rmSync(file, { force: true }); }
});

test('status page shows coverage, findings, gate and detail links; hidden without a summary', () => {
  const quality = normalizeQualitySummary(raw());
  const html = buildReportHtml({ agents: {} }, { quality, fragmentOnly: true });
  assert.match(html, /quality-card/);
  assert.match(html, /94,9 %/);
  assert.match(html, /2 neu/);
  assert.match(html, /nicht bestanden/);
  assert.match(html, /href="http:\/\/127\.0\.0\.1:9100\/dashboard\?id=gw"/);
  assert.doesNotMatch(html, /javascript:/);
  assert.doesNotMatch(buildReportHtml({ agents: {} }, { quality: null, fragmentOnly: true }), /quality-card/);
});

test('configured but missing summary shows a placeholder card', () => {
  const html = buildReportHtml({ agents: {} }, { quality: { empty: true }, fragmentOnly: true });
  assert.match(html, /quality-card/);
  assert.match(html, /noch keine Prüfung gelaufen/);
});

test('safeUrl erlaubt einfache Berichtsnamen, aber keine Pfade oder Skripte', () => {
  assert.equal(safeUrl('semgrep-report.html'), 'semgrep-report.html');
  assert.equal(safeUrl('../x.html'), '');
  assert.equal(safeUrl('javascript:alert(1)'), '');
  assert.equal(safeUrl('a/b.html'), '');
});

test('Berichtslinks sind relativ mit Token und funktionieren unabhängig von der Host-Bindung', () => {
  const q = normalizeQualitySummary({ ...raw(), report_url: 'semgrep-report.html' });
  const html = buildReportHtml({ agents: {} }, { quality: q, fragmentOnly: true, ui: { token: 'tok en', t: (k) => k } });
  assert.match(html, /href="reports\/semgrep-report\.html\?t=tok%20en"/);
  assert.doesNotMatch(buildReportHtml({ agents: {} }, { quality: q, fragmentOnly: true }), /semgrep-report\.html/);
});

test('submitted summary: stored without project file links, shown with its source, newer of file and submission wins', async () => {
  const { prepareSubmission, writeSubmittedQuality, readQuality } = await import('../lib/quality.mjs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-q-'));
  try {
    const submitted = path.join(dir, 'quality-submitted.json'), projectFile = path.join(dir, 'summary.json');
    const input = raw();
    input.components[0].detail_url = 'https://sonar.example.test/dashboard?id=gw';
    const sub = prepareSubmission(input, { source: 'analyze.ps1', now: () => Date.parse('2026-11-23T14:00:00Z') });
    assert.equal(sub.components, 2);
    assert.equal(sub.summary.report_url, '', 'file:// links are dropped');
    assert.equal(sub.summary.components[0].detail_url, 'https://sonar.example.test/dashboard?id=gw');
    assert.equal(sub.summary.components[1].detail_url, '');
    assert.equal(raw().components[0].detail_url !== '', true, 'the input object is not modified');
    assert.throws(() => prepareSubmission({ schema: 1, components: [] }), /Ungültige Zusammenfassung/);
    assert.throws(() => prepareSubmission({ schema: 1, components: [{ name: 'x'.repeat(10), junk: 'y'.repeat(250_000) }] }), /zu groß/);
    // nur eine Übermittlung vorhanden, Projektdatei nicht konfiguriert: Kachel erscheint
    writeSubmittedQuality(submitted, sub);
    const only = readQuality(null, submitted);
    assert.equal(only.via, 'mcp');
    assert.equal(only.source, 'analyze.ps1');
    assert.equal(only.components.length, 2);
    // Projektdatei jünger als die Übermittlung: Datei gewinnt; älter: Übermittlung gewinnt
    fs.writeFileSync(projectFile, JSON.stringify(raw()));
    fs.utimesSync(projectFile, new Date('2026-11-24T00:00:00Z'), new Date('2026-11-24T00:00:00Z'));
    assert.equal(readQuality(projectFile, submitted).via, undefined, 'newer project file wins');
    fs.utimesSync(projectFile, new Date('2026-11-01T00:00:00Z'), new Date('2026-11-01T00:00:00Z'));
    assert.equal(readQuality(projectFile, submitted).via, 'mcp', 'newer submission wins');
    // ohne Übermittlung bleibt alles wie bisher
    assert.deepEqual(readQuality('does-not-exist.json', path.join(dir, 'none.json')), { empty: true });
    assert.equal(readQuality(null, path.join(dir, 'none.json')), null);
    // beschädigte Ablage wird ignoriert
    fs.writeFileSync(submitted, '{kaputt');
    assert.equal(readQuality(null, submitted), null);
    // Anzeige: Herkunft, nichts Fremdes ungeschützt, Hinweis bei altem Stand
    const html = buildReportHtml({ agents: {} }, { quality: { ...only, source: 'a<b>' }, fragmentOnly: true });
    assert.match(html, /übermittelt per MCP am/);
    assert.match(html, /von a&lt;b&gt;/);
    assert.match(html, /älter als 7 Tage/, 'generated_at 2026-10-24 is older than seven days');
    assert.doesNotMatch(buildReportHtml({ agents: {} }, { quality: normalizeQualitySummary({ ...raw(), generated_at: new Date().toISOString() }), fragmentOnly: true }), /älter als 7 Tage/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
