import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReportHtml } from '../lib/report.mjs';

const page = (ollama) => buildReportHtml({ tasks: [], questions: [], agents: {}, testResults: [] }, { ui: { t: (k) => k, token: 'tok' }, ollama });

test('Ollama tile shows not enabled and links to the settings', () => {
  const html = page({ enabled: false });
  assert.match(html, /class="agent-card ollama-card" href="settings\?t=tok"/);
  assert.match(html, /Nicht aktiviert/);
});

test('Ollama tile shows connected, unreachable and pending states', () => {
  const ok = page({ enabled: true, url: 'http://ollama.example:11434', reachable: true, models: [{ name: 'm' }], loaded: ['m'], cpuOnly: false, checkedAt: '2026-11-30T10:00:00Z' });
  assert.match(ok, /Verbunden/); assert.match(ok, /1 Modell\(e\) installiert; geladen: m/);
  const down = page({ enabled: true, url: 'http://ollama.example:11434', reachable: false, error: 'ECONNREFUSED', models: [], loaded: [] });
  assert.match(down, /Nicht erreichbar/); assert.match(down, /ECONNREFUSED/);
  assert.match(page({ enabled: true, url: 'http://x:1', reachable: null, models: [], loaded: [] }), /Wird geprüft/);
  assert.doesNotMatch(page(null), /ollama-card/);
});
