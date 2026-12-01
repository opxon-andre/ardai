import test from 'node:test';
import assert from 'node:assert/strict';
import { embedOptions, EMBED_SCRIPT } from '../lib/code-graph-embed.mjs';

test('embeddings only run with CRG_OPENAI_BASE_URL and unless switched off', () => {
  assert.equal(embedOptions({}, {}).enabled, false);
  assert.equal(embedOptions({}, { CRG_OPENAI_BASE_URL: '  ' }).enabled, false);
  assert.equal(embedOptions({}, { CRG_OPENAI_BASE_URL: 'http://x/v1' }).enabled, true);
  assert.equal(embedOptions({ embed: false }, { CRG_OPENAI_BASE_URL: 'http://x/v1' }).enabled, false);
});

test('embedding defaults: short wait, long job limit; overrides apply', () => {
  const env = { CRG_OPENAI_BASE_URL: 'http://x/v1' };
  assert.deepEqual(embedOptions({}, env), { enabled: true, waitSeconds: 120, timeoutMinutes: 240, resumeMinutes: 10 });
  assert.deepEqual(embedOptions({ embedWaitSeconds: 5, embedTimeoutMinutes: 10 }, env), { enabled: true, waitSeconds: 5, timeoutMinutes: 10, resumeMinutes: 10 });
});

test('embed script uses the code_review_graph stores on the worktree graph', () => {
  assert.match(EMBED_SCRIPT, /GraphStore/);
  assert.match(EMBED_SCRIPT, /EmbeddingStore/);
  assert.match(EMBED_SCRIPT, /embed_all_nodes/);
  assert.match(EMBED_SCRIPT, /\.code-review-graph/);
});

test('Embedding-Ergebnis: Abdeckung aus der JSON-Zusammenfassung, Protokolltext mit Anzahl, Abdeckung und Dauer', async () => {
  const { parseEmbedSummary, describeEmbedSummary } = await import('../lib/code-graph-embed.mjs');
  const s = parseEmbedSummary('Warnung\n{"embedded": 2059, "vectors": 21188, "nodes": 21188}\n');
  assert.deepEqual(s, { embedded: 2059, reused: 0, vectors: 21188, nodes: 21188, coverage: 1 });
  assert.match(describeEmbedSummary(s, 42), /2\.059 Knoten eingebettet, Abdeckung 100\.0 % \(21\.188 von 21\.188\), 42 s/);
  const partial = parseEmbedSummary('{"embedded":0,"vectors":19129,"nodes":21188}');
  assert.ok(partial.coverage < 0.91 && partial.coverage > 0.9);
  assert.equal(parseEmbedSummary('kein json'), null);
  assert.equal(parseEmbedSummary('{"embedded":1,"vectors":1,"nodes":0}').coverage, null);
  assert.match(describeEmbedSummary(parseEmbedSummary('{"embedded":5,"reused":20000,"vectors":20005,"nodes":20005}'), 3), /5 Knoten eingebettet, 20.000 aus dem Vektor-Cache übernommen/);
  assert.match(describeEmbedSummary(null, 5), /abgeschlossen \(5 s\)/);
});

test('Unvollständige Graphen werden erkannt; ein laufender externer Refresh (Sperrdatei mit lebender PID) wird respektiert', async () => {
  const { needsEmbedding, externalRefreshRunning } = await import('../lib/code-graph-embed.mjs');
  assert.equal(needsEmbedding({ status: 'ready', embeddable: 21188, vectors: 19129 }), true);
  assert.equal(needsEmbedding({ status: 'ready', embeddable: 21188, vectors: 21188 }), false);
  assert.equal(needsEmbedding({ status: 'ready', embeddable: 0, vectors: 0 }), false);
  assert.equal(needsEmbedding({ status: 'unavailable', embeddable: 5, vectors: 0 }), false);
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crg-lock-'));
  try {
    assert.equal(externalRefreshRunning(dir), null, 'ohne Sperre');
    fs.mkdirSync(path.join(dir, '.code-review-graph'));
    fs.writeFileSync(path.join(dir, '.code-review-graph', 'refresh.lock'), '4242');
    assert.equal(externalRefreshRunning(dir, (pid) => pid === 4242), 4242);
    assert.equal(externalRefreshRunning(dir, () => false), null, 'verwaiste Sperre');
    fs.writeFileSync(path.join(dir, '.code-review-graph', 'refresh.lock'), 'abc');
    assert.equal(externalRefreshRunning(dir, () => true), null, 'ungültige PID');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Vektor-Cache: Standardort im Laufzeitordner, eigener Pfad mit Variablen, abschaltbar; Skript nutzt (text_hash, provider)', async () => {
  const { embedCachePath } = await import('../lib/code-graph-embed.mjs');
  const path = await import('node:path');
  assert.equal(embedCachePath({}, { runtimeDir: '/r' }), path.join('/r', 'embedding-cache.db'));
  assert.equal(embedCachePath({ embedCache: false }, { runtimeDir: '/r' }), '');
  assert.equal(embedCachePath({ embedCache: '%X%/c.db' }, { expand: (v) => v.replace('%X%', '/shared') }), path.resolve('/shared/c.db'));
  assert.match(EMBED_SCRIPT, /ARDAI_EMBED_CACHE/);
  assert.match(EMBED_SCRIPT, /text_hash, provider/);
});

test('provider name follows the graph tool: model and address (host, non-default port, path) identify the vectors', async () => {
  const { embeddingProviderName } = await import('../lib/code-graph-embed.mjs');
  const name = (url) => embeddingProviderName({ CRG_OPENAI_BASE_URL: url, CRG_OPENAI_MODEL: 'qwen3-embedding:0.6b' });
  assert.equal(name('http://127.0.0.1:11434/v1'), 'openai:qwen3-embedding:0.6b@http://127.0.0.1:11434/v1');
  assert.equal(name('http://Ollama.example:11434/v1/'), 'openai:qwen3-embedding:0.6b@http://ollama.example:11434/v1');
  assert.equal(name('https://gw.example:443/openai/v1/embeddings'), 'openai:qwen3-embedding:0.6b@https://gw.example/openai/v1');
  assert.notEqual(name('http://127.0.0.1:11434/v1'), name('http://ollama.example:11434/v1'), 'a new address means new vectors');
  assert.equal(embeddingProviderName({}), null);
});
