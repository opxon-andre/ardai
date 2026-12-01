import test from 'node:test';
import assert from 'node:assert/strict';
import { createStats, instrumentFetch } from '../lib/ollama-stats.mjs';
import { buildReportHtml } from '../lib/report.mjs';

test('requests to the Ollama address are counted by kind and outcome, other hosts are not', async () => {
  const stats = createStats();
  const calls = [];
  const target = { fetch: async (url) => { calls.push(String(url)); if (String(url).includes('boom')) throw new Error('down'); return { ok: !String(url).includes('/fail') }; } };
  instrumentFetch(stats, () => 'http://127.0.0.1:11434', target);
  await target.fetch('http://127.0.0.1:11434/api/tags');
  await target.fetch('http://127.0.0.1:11434/api/ps');
  await target.fetch('http://127.0.0.1:11434/api/chat');
  await target.fetch('http://127.0.0.1:11434/api/fail');
  await assert.rejects(target.fetch('http://127.0.0.1:11434/api/boom'));
  await target.fetch('https://example.org/api/tags');
  assert.deepEqual(stats.data.status, { ok: 2, failed: 0 });
  assert.deepEqual(stats.data.generate, { ok: 1, failed: 2 });
  assert.equal(calls.length, 6, 'every request still goes through');
  const again = target.fetch; instrumentFetch(stats, () => 'http://x:1', target);
  assert.equal(target.fetch, again, 'wrapping twice does nothing');
});

test('embedding runs are summarised and shown in the Ollama tile', () => {
  const stats = createStats();
  stats.embedRun({ ok: true, vectors: 120 }); stats.embedRun({ ok: false }); stats.embedSkipped(); stats.embedSkipped();
  assert.equal(stats.snapshot().embedVectors, 120);
  const html = buildReportHtml({ tasks: [], questions: [], agents: {}, testResults: [] }, { ui: { t: (k) => k, token: 'tok' }, ollama: { enabled: true, url: 'http://127.0.0.1:11434', reachable: false, error: 'ECONNREFUSED', models: [], loaded: [], calls: stats.snapshot() } });
  assert.match(html, /Embeddings 120 Vektoren in 2 Läufen \(1 fehlgeschlagen\), 2× pausiert/);
  assert.match(html, /Aufrufe seit Start: Status 0, Anfragen 0/);
});

test('tile shows live embedding progress and warns when a foreign CRG address is overridden', () => {
  const html = buildReportHtml({ tasks: [], questions: [], agents: {}, testResults: [] }, { ui: { t: (k) => k, token: 'tok' }, ollama: { enabled: true, url: 'http://127.0.0.1:11434', reachable: true, models: [{ name: 'm' }], loaded: [], embed: { active: true, model: 'm', running: 2, graphs: [{ name: 'claude', vectors: 120, embeddable: 2284 }, { name: 'codex', vectors: 0, embeddable: 2280 }], overridden: 'http://old.example:11434/v1' } } });
  assert.match(html, /läuft \(2 Graph\(en\)\)/);
  assert.match(html, /Vektoren claude 120\/2284 · codex 0\/2280/);
  assert.match(html, /CRG_OPENAI_BASE_URL \(http:\/\/old\.example:11434\/v1\) aus Umgebung oder \.ardai\.env wird ignoriert/);
});
