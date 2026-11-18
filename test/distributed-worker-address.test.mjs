import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker, WorkerRegistry } from '../lib/distributed/registry.mjs';
import { advertisedAddress, workerAddress } from '../lib/distributed/worker-address.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';
import { deploymentHelp } from '../lib/distributed/installation-ui.mjs';
import { spawnSync } from 'node:child_process';
const uuid = () => crypto.randomUUID();

test('worker links accept LAN/DNS endpoints, keep ports and refuse credentials or executable URLs', () => {
  assert.equal(workerAddress('worker-host.example.org'), 'http://worker-host.example.org:4711/');
  assert.equal(workerAddress('192.168.42.10:4811'), 'http://192.168.42.10:4811/');
  assert.equal(workerAddress('https://worker.example.org'), 'https://worker.example.org/');
  for (const url of ['javascript:alert(1)', 'file:///tmp/test', 'https://user:password@worker/', 'http://worker/?t=secret', 'http://worker/#token']) assert.throws(() => workerAddress(url));
});

test('container does not publish a bridge IP and explicit settings override auto-detection', t => {
  const root = fs.mkdtempSync('/tmp/ardai-worker-address-'), store = new InstallationStore(root);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  initializeWorker(store);
  const bridge = { eth0: [{ address: '172.18.0.2', internal: false }] };
  assert.deepEqual(advertisedAddress(store, { ARDAI_CONTAINER: '1' }, bridge), { url: null, source: 'unknown' });
  assert.equal(advertisedAddress(store, { ARDAI_CONTAINER: '1' }, { eth0: [{ address: '192.168.42.10', internal: false }] }).url, 'http://192.168.42.10:4711/');
  store.put('worker-settings', 'address', { url: 'http://worker.example.org:4711/' });
  assert.equal(advertisedAddress(store, { ARDAI_CONTAINER: '1', ARDAI_WORKER_PUBLIC_URL: 'http://other:4711' }, bridge).url, 'http://worker.example.org:4711/');
});

test('central receives only validated worker links with the normal availability watermark', t => {
  const root = fs.mkdtempSync('/tmp/ardai-worker-address-central-'), store = new InstallationStore(root);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const registrationId = uuid(), workerId = uuid();
  store.put('registration', registrationId, { registrationId, workerId, state: 'active' });
  const registry = new WorkerRegistry(store, {}), m = { type: 'worker.availability', registrationId, sender: { id: workerId }, revision: 1,
    payload: { availabilityId: uuid(), freeSlots: 1, paused: false, projects: [], agents: [], validUntil: new Date(Date.now() + 30000).toISOString(), webUrl: 'http://worker.example.org:4711/' } };
  registry.apply(m); assert.equal(registry.publicList()[0].availability.webUrl, m.payload.webUrl);
  assert.throws(() => registry.apply({ ...m, revision: 2, payload: { ...m.payload, webUrl: 'https://user:password@host' } }));
  assert.equal(registry.publicList()[0].availability.revision, 1);
});

test('worker address settings persist and immediately allow the configured Host without restarting', async t => {
  const root = fs.mkdtempSync('/tmp/ardai-worker-address-http-'), store = new InstallationStore(root); initializeWorker(store);
  const service = await serveInstallation(store, { port: 0, host: '127.0.0.1', env: {}, log: () => {} });
  t.after(async () => { await service.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const endpoint = new URL('/api/distributed-worker-address', service.url), token = store.get('private', 'ui-token').value;
  const response = await fetch(endpoint, { method: 'POST', headers: { 'X-Orchestrator-Token': token }, body: JSON.stringify({ url: 'http://worker.example.org:4711' }) });
  assert.equal(response.status, 200); assert.equal(service.status().workerAddress.url, 'http://worker.example.org:4711/');
  const { default: http } = await import('node:http');
  const status = await new Promise((resolve, reject) => { http.get(new URL('/healthz', service.url), { headers: { Host: 'worker.example.org:4711' } }, r => { r.resume(); resolve(r.statusCode); }).on('error', reject); });
  assert.equal(status, 200);
});

test('deployment help commands are shell syntax checked and keep manual setup separate', () => {
  assert.match(deploymentHelp, /Wie ein neuer Worker deployed wird/);
  for (const [, block] of deploymentHelp.matchAll(/<pre>([\s\S]*?)<\/pre>/g)) {
    const result = spawnSync('bash', ['-n'], { input: block.replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&amp;', '&'), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
});
