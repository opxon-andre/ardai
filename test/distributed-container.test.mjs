import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { prepareCentral, BROKER_IMAGE } from '../lib/distributed/broker.mjs';
import { initializeWorker, createInvitation } from '../lib/distributed/registry.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';

async function port() { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; }
async function until(fn) { for (let i = 0; i < 300; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error('container worker state timed out'); }
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
test('actual application image: Compose worker pairs over TLS and returns with the same identity after its own restart', { skip: process.env.ARDAI_TEST_CONTAINER_WORKER !== '1', timeout: 90000 }, async () => {
  const root = fs.mkdtempSync('/tmp/ardai-container-worker-');
  const cstore = new InstallationStore(path.join(root, 'central')), wstore = new InstallationStore(path.join(root, 'worker'));
  const name = 'ardai-container-test-' + crypto.randomBytes(5).toString('hex'), broker = name + '-broker';
  const file = path.join(root, 'compose.json'), compose = (...args) => docker('compose', '-p', name, '-f', file, ...args);
  let central, brokerStarted = false, workerStarted = false;
  try {
    const mqttPort = await port(), centralPort = await port(), workerPort = await port();
    await prepareCentral(cstore, { hostname: 'host.docker.internal', mqttPort, port: centralPort });
    docker('run', '-d', '--name', broker, '--user', `${process.getuid()}:${process.getgid()}`, '-p', `${mqttPort}:${mqttPort}`,
      '--mount', `type=bind,source=${cstore.root}/broker/mosquitto.conf,target=/mosquitto/config/mosquitto.conf,readonly`,
      '--mount', `type=bind,source=${cstore.root}/broker/data,target=/mosquitto/data`,
      '--mount', `type=bind,source=${cstore.root}/tls/server.crt,target=/mosquitto/tls/server.crt,readonly`,
      '--mount', `type=bind,source=${cstore.root}/tls/server.key,target=/mosquitto/tls/server.key,readonly`, BROKER_IMAGE);
    brokerStarted = true;
    central = await serveInstallation(cstore, { env: { ARDAI_MQTT_CONNECT_URL: `mqtts://127.0.0.1:${mqttPort}`, ARDAI_MQTT_SERVERNAME: 'host.docker.internal' }, log: () => {} });
    await until(() => central.link.online);
    const identity = initializeWorker(wstore, 'Container');
    fs.writeFileSync(file, JSON.stringify({ services: { worker: {
      image: process.env.ARDAI_TEST_IMAGE || 'ardai:distributed-review', user: `${process.getuid()}:${process.getgid()}`, init: true,
      command: ['distributed', 'serve', '--root', wstore.root], extra_hosts: ['host.docker.internal:host-gateway'],
      ports: [`127.0.0.1:${workerPort}:4711`], volumes: [`${wstore.root}:${wstore.root}`],
    } } }));
    compose('up', '-d', 'worker'); workerStarted = true;
    // Use http so the internal Host header survives random external port mapping.
    const discovery = () => new Promise((resolve) => {
      const req = http.get({ hostname: '127.0.0.1', port: workerPort, path: '/.well-known/ardai', headers: { Host: '127.0.0.1:4711' } }, (res) => {
        let body = ''; res.on('data', (chunk) => { body += chunk; }); res.on('end', () => { try { resolve(res.statusCode === 200 ? JSON.parse(body) : null); } catch { resolve(null); } });
      });
      req.setTimeout(1000, () => req.destroy()); req.on('error', () => resolve(null));
    });
    await until(async () => (await discovery())?.workerId === identity.workerId);
    assert.equal((await discovery()).paired, false);
    fs.writeFileSync(path.join(wstore.root, 'invitation.json'), JSON.stringify(createInvitation(cstore)), { mode: 0o600 });
    // execFileSync would block the host-side TLS provisioning server; use an
    // asynchronous child for the only command that calls back to that server.
    const { execFile } = await import('node:child_process');
    await new Promise((resolve, reject) => execFile('docker', ['compose', '-p', name, '-f', file, 'exec', '-T', 'worker', 'node', '/opt/ardai/orchestrator.mjs', 'distributed', 'pair', '--root', wstore.root, '--invitation', path.join(wstore.root, 'invitation.json')], { timeout: 20000 }, (error) => error ? reject(error) : resolve()));
    await until(() => central.registry.publicList()[0]?.state === 'active');
    const before = central.registry.publicList()[0];
    compose('stop', 'worker'); compose('up', '-d', 'worker');
    await until(() => central.registry.publicList()[0]?.presence?.state === 'online' && central.registry.publicList()[0].presence.sessionId !== before.presence.sessionId);
    const after = central.registry.publicList()[0];
    assert.equal(after.workerId, identity.workerId); assert.equal(after.registrationId, before.registrationId);
    assert.equal((await discovery()).paired, true);
  } catch (error) {
    if (workerStarted) console.error(compose('logs', '--no-color', '--tail', '20', 'worker'));
    throw error;
  } finally {
    if (workerStarted) compose('down', '--timeout', '5');
    await central?.close(); if (brokerStarted) docker('rm', '-f', broker);
    cstore.close(); wstore.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});
