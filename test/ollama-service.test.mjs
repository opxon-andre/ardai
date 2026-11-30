import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { effectiveOllama, sanitizeSettings, createProbe, resolveTask, readSettings, writeSettings, describeOllama, modelInstalled } from '../lib/ollama-service.mjs';
import { buildSettingsHtml } from '../lib/settings-ui.mjs';
import { createTriage } from '../lib/triage.mjs';

const config = { ollama: { enabled: true, url: 'http://localhost:11434', model: 'qwen2.5:1.5b', triage: { enabled: true, model: 'llama3.1:8b', timeoutSeconds: 120 } } };
const fakeFetch = (routes) => async (url) => {
  const route = Object.entries(routes).find(([suffix]) => url.endsWith(suffix));
  if (!route) throw new Error('refused');
  return { ok: true, status: 200, json: async () => route[1] };
};
const tags = { models: [{ name: 'llama3.1:8b', size: 4.6e9, details: { parameter_size: '8.0B' } }, { name: 'qwen2.5:3b', size: 1.8e9, details: {} }] };

test('settings override the environment default, which overrides config; the address stays editable', () => {
  const settings = { url: 'http://ollama.example:11434', tasks: { triage: { model: 'qwen2.5:3b' } } };
  const eff = effectiveOllama(config, settings, {});
  assert.equal(eff.url, 'http://ollama.example:11434');
  assert.equal(eff.tasks.triage.model, 'qwen2.5:3b');
  assert.equal(eff.tasks.polish.model, 'qwen2.5:1.5b');
  const withEnv = effectiveOllama(config, settings, { ARDAI_OLLAMA_URL: 'http://env:11434/' });
  assert.deepEqual([withEnv.url, withEnv.urlLocked], ['http://ollama.example:11434', false]);
  const envOnly = effectiveOllama(config, { tasks: {} }, { ARDAI_OLLAMA_URL: 'http://env:11434/' });
  assert.deepEqual([envOnly.url, envOnly.urlDefault], ['http://env:11434', 'http://env:11434']);
  assert.equal(effectiveOllama(config, { enabled: false }, {}).enabled, false);
  assert.equal(effectiveOllama({}, {}, {}).enabled, false, 'ohne Adresse nicht eingerichtet');
});

test('sanitizeSettings validates input and ignores unknown tasks', () => {
  assert.deepEqual(sanitizeSettings({ url: 'http://h:1/', keepAlive: '5m', tasks: { triage: { model: ' m ' }, evil: { model: 'x' } } }), { url: 'http://h:1', keepAlive: '5m', tasks: { triage: { model: 'm' } } });
  assert.throws(() => sanitizeSettings({ url: 'ftp://x' }), /http/);
  assert.throws(() => sanitizeSettings({ keepAlive: 'lang' }), /keep_alive/);
});

test('probe lists models, is cached, and reports unreachable Ollama', async () => {
  let calls = 0, clock = 0;
  const fetchImpl = async (url) => { calls += 1; return fakeFetch({ '/api/tags': tags, '/api/ps': { models: [{ name: 'llama3.1:8b', size_vram: 0 }] } })(url); };
  const probe = createProbe({ fetchImpl, now: () => clock, ttlMs: 1000 });
  const first = await probe('http://x');
  assert.equal(first.reachable, true); assert.equal(first.cpuOnly, true); assert.equal(first.models[0].sizeGB, 4.6);
  await probe('http://x'); assert.equal(calls, 2);
  clock = 2000; await probe('http://x'); assert.equal(calls, 4);
  const down = await createProbe({ fetchImpl: fakeFetch({}) })('http://x');
  assert.equal(down.reachable, false); assert.match(down.error, /refused/);
});

test('resolveTask falls back when Ollama is off, unreachable or the model is missing', async () => {
  const probe = createProbe({ fetchImpl: fakeFetch({ '/api/tags': tags }) });
  const status = await probe('http://x');
  const eff = effectiveOllama(config, {}, {});
  assert.equal(resolveTask(eff, 'triage', status).available, true);
  assert.match(resolveTask(eff, 'polish', status).reason, /qwen2.5:1.5b ist nicht installiert/);
  assert.match(resolveTask(eff, 'triage', { reachable: false, error: 'ECONNREFUSED' }).reason, /nicht erreichbar \(ECONNREFUSED\)/);
  assert.match(resolveTask(effectiveOllama(config, { enabled: false }, {}), 'triage', status).reason, /abgeschaltet/);
  assert.match(resolveTask(effectiveOllama(config, { tasks: { triage: { enabled: false } } }, {}), 'triage', status).reason, /Aufgabe abgeschaltet/);
  assert.equal(modelInstalled([{ name: 'llama3.1:latest' }], 'llama3.1'), true);
});

test('settings file round trip and description for the page', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-set-'));
  assert.deepEqual(readSettings(dir), {});
  writeSettings(dir, { url: 'http://h:1' });
  assert.deepEqual(readSettings(dir), { url: 'http://h:1' });
  const probe = createProbe({ fetchImpl: fakeFetch({ '/api/tags': tags }) });
  const info = await describeOllama({ config, settings: readSettings(dir), env: {}, probe });
  assert.equal(info.reachable, true);
  assert.deepEqual(info.tasks.map((t) => [t.name, t.available]), [['triage', true], ['polish', false], ['chat', true], ['embed', false]]);
});

test('triage sends keep_alive and the settings page is escaped', async () => {
  let body;
  const triage = createTriage({ enabled: true, url: 'http://x', keepAlive: '2m' }, { fetchImpl: async (_u, init) => { body = JSON.parse(init.body); return { ok: false }; } });
  await triage({ question: { question: 'q' }, task: { id: 'T-1', title: 't' } });
  assert.equal(body.keep_alive, '2m');
  const html = buildSettingsHtml({ token: '</script>', brand: { name: 'a<b' }, language: 'de' });
  assert.doesNotMatch(html, /<\/script>"/);
  assert.match(html, /aria-current="page">Ollama</);
});

test('embeddings follow the Ollama settings (same address, /v1, embedding model) and are off when Ollama or the task is off', async () => {
  const { embeddingEnv, effectiveOllama } = await import('../lib/ollama-service.mjs');
  const env = embeddingEnv(effectiveOllama({}, { url: 'http://ollama.example:11434' }, {}));
  assert.equal(env.CRG_OPENAI_BASE_URL, 'http://ollama.example:11434/v1');
  assert.equal(env.CRG_OPENAI_MODEL, 'qwen3-embedding:0.6b'); assert.equal(env.CRG_OPENAI_DIMENSION, '1024');
  assert.equal(embeddingEnv(effectiveOllama({}, { url: 'http://ollama.example:11434', tasks: { embed: { enabled: false } } }, {})).CRG_OPENAI_BASE_URL, undefined);
  assert.deepEqual(embeddingEnv(effectiveOllama({}, {}, {})), {});
  assert.equal(embeddingEnv(effectiveOllama({}, { url: 'http://ollama.example:11434', tasks: { embed: { model: 'bge-large' } } }, {})).CRG_OPENAI_MODEL, 'bge-large');
});
