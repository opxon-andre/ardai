import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';
import { ApiTokens } from '../lib/distributed/api-tokens.mjs';
const { RpcClient } = createRequire(import.meta.url)('../vscode-extension/src/client.cjs');
const token = () => crypto.randomBytes(32).toString('hex');

test('multiple UI-managed tokens work immediately and revocation survives restart without exposing values', async t => {
  const root = fs.mkdtempSync('/tmp/ardai-api-tokens-'), store = new InstallationStore(root); initializeWorker(store);
  const first = token(), second = token();
  let service = await serveInstallation(store, { port: 0, host: '127.0.0.1', env: {}, log: () => {} });
  t.after(async () => { await service.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const call = async (action, body, authenticated = true) => fetch(new URL('/api/' + action, service.url), { method: 'POST', headers: authenticated ? { 'X-Orchestrator-Token': store.get('private', 'ui-token').value } : {}, body: JSON.stringify(body) });
  await assert.rejects(new RpcClient(service.url.split('?')[0], first).call('ardai_console_snapshot'), /401/);
  assert.equal((await call('distributed-api-token-add', { name: 'First', value: first }, false)).status, 403);
  const a = await (await call('distributed-api-token-add', { name: 'First', value: first })).json();
  await call('distributed-api-token-add', { name: 'Second', value: second });
  assert.equal((await call('distributed-api-token-add', { name: 'Duplicate', value: first })).status, 400);
  for (const value of [first, second]) assert.equal((await new RpcClient(service.url.split('?')[0], value).call('ardai_console_snapshot')).backend, 'distributed');
  const exposed = JSON.stringify(service.status());
  assert.equal(exposed.includes(first), false); assert.equal(exposed.includes(second), false);
  assert.equal(JSON.stringify(store.list('api-token')).includes(first), false);
  assert.equal(service.status().apiTokens.length, 2);
  assert.ok(service.status().apiTokens.every(entry => entry.lastUsedAt));
  await call('distributed-api-token-revoke', { id: a.data.id });
  await assert.rejects(new RpcClient(service.url.split('?')[0], first).call('ardai_console_snapshot'), /401/);
  assert.equal((await new RpcClient(service.url.split('?')[0], second).call('ardai_console_snapshot')).backend, 'distributed');
  await service.close();
  // Even a later file/env configuration must not resurrect a revoked value.
  service = await serveInstallation(store, { port: 0, host: '127.0.0.1', env: { ARDAI_API_TOKEN: first }, log: () => {} });
  await assert.rejects(new RpcClient(service.url.split('?')[0], first).call('ardai_console_snapshot'), /401/);
  assert.equal((await new RpcClient(service.url.split('?')[0], second).call('ardai_console_snapshot')).backend, 'distributed');
});

test('legacy token import is idempotent and deleting it does not modify its source or restore it on startup', t => {
  const root = fs.mkdtempSync('/tmp/ardai-api-token-import-'), store = new InstallationStore(root);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const legacy = token(); let tokens = new ApiTokens(store, legacy);
  assert.equal(tokens.list().length, 1); assert.equal(tokens.accepts(legacy), true);
  const id = tokens.list()[0].id; tokens.revoke(id);
  tokens = new ApiTokens(store, legacy);
  assert.equal(tokens.accepts(legacy), false); assert.deepEqual(tokens.list(), []);
  assert.throws(() => tokens.add('Unsafe', 'a'.repeat(31)), /32/);
  assert.throws(() => tokens.add('Unsafe', 'a'.repeat(32) + '\n'), /Steuerzeichen/);
  const entry = tokens.add('Explicitly restored by the owner', legacy);
  assert.notEqual(entry.id, id); assert.equal(new ApiTokens(store, legacy).accepts(legacy), true);
});
