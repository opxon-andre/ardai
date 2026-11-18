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
  assert.deepEqual(embedOptions({}, env), { enabled: true, waitSeconds: 120, timeoutMinutes: 240 });
  assert.deepEqual(embedOptions({ embedWaitSeconds: 5, embedTimeoutMinutes: 10 }, env), { enabled: true, waitSeconds: 5, timeoutMinutes: 10 });
});

test('embed script uses the code_review_graph stores on the worktree graph', () => {
  assert.match(EMBED_SCRIPT, /GraphStore/);
  assert.match(EMBED_SCRIPT, /EmbeddingStore/);
  assert.match(EMBED_SCRIPT, /embed_all_nodes/);
  assert.match(EMBED_SCRIPT, /\.code-review-graph/);
});
