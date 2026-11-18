import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker, WorkerRegistry } from '../lib/distributed/registry.mjs';
import { decode, message, fingerprint } from '../lib/distributed/protocol.mjs';
import { workerACL, assertPortFree } from '../lib/distributed/broker.mjs';
import { discoverWorkers } from '../lib/distributed/discovery.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';
import { importLegacyCandidates } from '../lib/distributed/migration.mjs';

function fixture(t) {
  const root = fs.mkdtempSync('/tmp/ardai-distributed-');
  const store = new InstallationStore(root);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return store;
}
test('installation identity survives reopening; partial transactions and outbox writes roll back together', (t) => {
  const store = fixture(t), identity = initializeWorker(store, 'A');
  const reopened = new InstallationStore(store.root);
  assert.deepEqual(initializeWorker(reopened, 'B'), identity);
  reopened.close();
  const m = { messageId: crypto.randomUUID(), payload: 'work' };
  assert.throws(() => store.transaction(() => { store.put('execution', 'e1', { state: 'prepared' }); store.enqueue('topic', m); throw Error('crash'); }));
  assert.equal(store.get('execution', 'e1'), null);
  assert.deepEqual(store.pending(), []);
  store.transaction(() => { store.put('execution', 'e1', { state: 'prepared' }); store.enqueue('topic', m); });
  assert.equal(store.pending().length, 1);
  assert.throws(() => store.enqueue('topic', { ...m, payload: 'changed' }), /messageId/);
});
test('inbox deduplicates mutations and detects changed content, including across restarts', (t) => {
  const store = fixture(t), id = crypto.randomUUID();
  let count = 0;
  store.receive(id, 'hash', () => { count++; store.put('counter', 'test', { count }); return { accepted: true }; });
  const other = new InstallationStore(store.root);
  try {
    assert.equal(other.receive(id, 'hash', () => count++).duplicate, true);
    assert.throws(() => other.receive(id, 'changed', () => count++), /Konflikt/);
    assert.equal(count, 1);
  } finally { other.close(); }
});
test('store rejects project-clone paths and symbolic links', (t) => {
  const store = fixture(t);
  const project = path.join(store.root, 'project'); fs.mkdirSync(project); fs.mkdirSync(path.join(project, '.git'));
  fs.writeFileSync(path.join(project, '.git/HEAD'), 'ref: refs/heads/main');
  assert.throws(() => new InstallationStore(path.join(project, '.ardai', 'installation')), /Projektklon/);
  fs.symlinkSync(store.root, path.join(store.root, 'linked'));
  assert.throws(() => new InstallationStore(path.join(store.root, 'linked')), /Links/);
});
test('MQTT envelopes reject unsupported versions, malformed IDs and oversize payloads', () => {
  const sender = { kind: 'worker', id: crypto.randomUUID() }, recipient = { kind: 'central', id: crypto.randomUUID() };
  const m = message('worker.presence', sender, recipient, 1, { state: 'online' });
  assert.deepEqual(decode(JSON.stringify(m)), m);
  assert.throws(() => decode(JSON.stringify({ ...m, protocolVersion: 2 })), /unsupported/);
  assert.throws(() => decode(JSON.stringify({ ...m, sender: { ...sender, id: '#' } })), /UUID/);
  assert.throws(() => decode(JSON.stringify({ ...m, payload: { value: 'x'.repeat(262144) } })), /groß/);
  assert.equal(fingerprint({ b: 1, a: 2 }), fingerprint({ a: 2, b: 1 }));
});
test('revocation remains pending on broker failure; stale and foreign presence cannot replace current identity', async (t) => {
  const store = fixture(t), workerId = crypto.randomUUID(), registrationId = crypto.randomUUID(), installationId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  store.put('installation', 'self', { role: 'central', installationId });
  store.put('registration', registrationId, { registrationId, workerId, state: 'active', password: 'private' });
  let fail = true;
  const registry = new WorkerRegistry(store, { revoke: async () => { if (fail) throw Error('offline'); } });
  const m = message('worker.presence', { kind: 'worker', id: workerId }, { kind: 'central', id: installationId }, 3, { state: 'online', sessionId }, { registrationId, sessionId });
  registry.apply(m);
  assert.equal(registry.apply({ ...m, revision: 2, payload: { ...m.payload, state: 'offline' } }).outcome, 'stale');
  assert.equal(registry.publicList()[0].presence.state, 'online');
  assert.throws(() => registry.apply({ ...m, sender: { kind: 'worker', id: crypto.randomUUID() } }), /Unberechtigt/);
  await assert.rejects(registry.revoke(registrationId), /offline/);
  assert.equal(store.get('registration', registrationId).state, 'revoking');
  fail = false; await registry.recoverRevocations();
  assert.equal(store.get('registration', registrationId).state, 'revoked');
  assert.equal(store.get('registration', registrationId).password, undefined);
  assert.equal(JSON.stringify(registry.publicList()).includes('private'), false);
});
test('worker ACL only subscribes to its own inbox and sends handoff solely to central', () => {
  const id = crypto.randomUUID(), worker = crypto.randomUUID();
  const acls = workerACL(id, worker);
  assert.equal(acls.filter((a) => a.acltype.startsWith('subscribe')).length, 1);
  assert.ok(acls.find((a) => a.acltype === 'subscribeLiteral').topic.endsWith(`/workers/${worker}/inbox`));
  assert.ok(!acls.some((a) => a.acltype === 'publishClientReceive' && a.topic.includes('handoff')));
});
test('legacy registry import is explicit, repeatable and never imports or exposes tokens', (t) => {
  const store = fixture(t);
  store.put('installation', 'self', { role: 'central', installationId: crypto.randomUUID() });
  const old = { version: 1, instances: [{ id: 'old-host', name: 'Old worker', url: 'https://example.org/ardai', token: 'never-copy' }] };
  const imported = importLegacyCandidates(store, old);
  assert.equal(imported[0].state, 'pending');
  assert.equal(JSON.stringify(imported).includes('never-copy'), false);
  assert.deepEqual(importLegacyCandidates(store, old), imported);
  assert.deepEqual(store.list('registration'), [], 'import is not authorization or pairing');
  assert.throws(() => importLegacyCandidates(store, { ...old, instances: [{ ...old.instances[0], url: 'https://token@example.org' }] }), /Instanzadresse/);
});
test('worker without broker serves safe discovery; discovery is manual, bounded and excludes paired instances', async (t) => {
  const store = fixture(t); initializeWorker(store, 'Local');
  const service = await serveInstallation(store, { port: 0, host: '127.0.0.1', log: () => {} });
  try {
    const discovery = await fetch(`http://127.0.0.1:${service.port}/.well-known/ardai`).then((r) => r.json());
    assert.deepEqual(Object.keys(discovery).sort(), ['paired', 'protocolVersion', 'role', 'service', 'workerId']);
    const found = await discoverWorkers(['127.0.0.1/32'], { port: service.port });
    assert.equal(found[0].workerId, discovery.workerId);
    const response = await fetch(`http://127.0.0.1:${service.port}/api/distributed`);
    assert.equal(response.status, 403);
    const html = await fetch(service.url).then((r) => r.text());
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    assert.ok(script); assert.doesNotThrow(() => new Function(script));
    await assert.rejects(discoverWorkers(['10.0.0.0/8']), /256/);
    await assert.rejects(discoverWorkers(['example.org']), /IPv4/);
    await assert.rejects(assertPortFree(service.port, '127.0.0.1'), /EADDRINUSE/);
    const conflict = net.createServer();
    await assert.rejects(new Promise((resolve, reject) => { conflict.once('error', reject); conflict.listen(service.port, '127.0.0.1', resolve); }), /EADDRINUSE/);
  } finally { await service.close(); }
});
