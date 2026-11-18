import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker, WorkerRegistry } from '../lib/distributed/registry.mjs';
import { MqttLink } from '../lib/distributed/mqtt.mjs';
import { createProject, updateProject } from '../lib/distributed/projects.mjs';
import { requestProjectTransfer, decideProjectTransfer, applyProjectTransfer } from '../lib/distributed/project-transfer.mjs';
import { message } from '../lib/distributed/protocol.mjs';
import { execFileSync } from 'node:child_process';
import net from 'node:net';
import https from 'node:https';
import { prepareCentral, BROKER_IMAGE } from '../lib/distributed/broker.mjs';
import { createInvitation } from '../lib/distributed/registry.mjs';
import { pairWorker } from '../lib/distributed/cli.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';
const uuid = () => crypto.randomUUID();

function fixture(t) {
  const root = fs.mkdtempSync('/tmp/ardai-project-transfer-'), worker = new InstallationStore(path.join(root, 'worker')), central = new InstallationStore(path.join(root, 'central'));
  t.after(() => { worker.close(); central.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const { workerId } = initializeWorker(worker), centralId = uuid(), registrationId = uuid();
  central.put('installation', 'self', { role: 'central', installationId: centralId, brokerUrl: 'mqtts://127.0.0.1:4713', credentials: { clientId: centralId, username: centralId, password: 'unused' } });
  worker.put('connection', 'central', { installationId: centralId, registrationId, brokerUrl: 'mqtts://127.0.0.1:4713', clientId: registrationId, username: registrationId, password: 'unused' });
  central.put('registration', registrationId, { registrationId, workerId, name: 'Source', state: 'active' });
  const wl = new MqttLink(worker), cl = new MqttLink(central); cl.registry = new WorkerRegistry(central, {});
  wl.client = { publishAsync: (topic, raw) => cl.incoming(topic, raw) }; cl.client = { publishAsync: (topic, raw) => wl.incoming(topic, raw) };
  const pump = async (from, to) => { for (const row of from.store.pending()) await to.incoming(row.topic, JSON.stringify(row.message)); };
  const local = createProject(worker, { name: 'Existing project', repository: { url: 'https://example.org/existing.git', baseBranch: 'main', integrationBranch: 'integration' } });
  return { worker, central, wl, cl, pump, local, centralId, registrationId, workerId };
}

test('UI-requested adoption crosses the MQTT inbox durably and keeps identity, bindings, tasks and agent state', async t => {
  const { worker, central, wl, cl, pump, local, registrationId, centralId } = fixture(t);
  const binding = { projectId: local.projectId, clone: '/existing/repo', worktrees: '/existing/worktrees', agentConfigFile: '/private/agents.json' };
  worker.put('project-binding', local.projectId, binding);
  const executionId = uuid(), execution = { executionId, projectId: local.projectId, taskId: uuid(), state: 'running', agent: 'codex', pid: 123 };
  worker.put('execution', executionId, execution);
  const requestId = uuid();
  requestProjectTransfer(worker, local.projectId, local.revision, requestId);
  requestProjectTransfer(worker, local.projectId, local.revision, requestId);
  assert.equal(worker.pending().length, 1);
  const wire = JSON.stringify(worker.pending()[0].message);
  assert.equal(wire.includes('/private/'), false); assert.equal(wire.includes('/existing/'), false);
  assert.throws(() => updateProject(worker, local.projectId, 1, { ...local.definition, name: 'Concurrent edit' }), /übertragung/i);
  await pump(wl, cl);
  assert.equal(worker.pending().length, 0); assert.equal(central.get('project', local.projectId), null, 'central consent is required before adoption');
  await assert.rejects(cl.registry.revoke(registrationId), /Projektübertragung/);
  decideProjectTransfer(central, requestId, true);
  decideProjectTransfer(central, requestId, true);
  assert.equal(central.list('project').length, 1); assert.equal(central.pending().length, 2);
  await pump(cl, wl);
  assert.equal(central.pending().length, 0);
  assert.equal(worker.get('project', local.projectId).authority.id, centralId);
  assert.equal(worker.get('project', local.projectId).revision, 2);
  assert.deepEqual(worker.get('project-binding', local.projectId), binding);
  assert.deepEqual(worker.get('execution', executionId), execution);
  assert.ok(central.get('project-assignment', local.projectId + ':' + registrationId));
  assert.equal(worker.get('project-transfer', local.projectId), null);
  assert.equal(worker.get('project-transfer-history', requestId).state, 'completed');
  assert.equal(central.get('project-transfer-incoming', requestId).state, 'completed');
  assert.equal(central.get('project-transfer-incoming', requestId).deliveryConfirmed, true);
  assert.equal(decideProjectTransfer(central, requestId, true).state, 'completed');
  assert.throws(() => updateProject(worker, local.projectId, 2, local.definition), /zuständigen/);
});

test('declined transfer unlocks local settings and stale or spoofed requests do not overwrite projects', async t => {
  const { worker, central, wl, cl, pump, local, workerId, registrationId, centralId } = fixture(t);
  assert.throws(() => requestProjectTransfer(worker, local.projectId, 2, uuid()), /revision/);
  assert.equal(worker.get('project-transfer', local.projectId), null);
  const requestId = uuid(); requestProjectTransfer(worker, local.projectId, 1, requestId); await pump(wl, cl);
  decideProjectTransfer(central, requestId, false); await pump(cl, wl);
  assert.equal(worker.get('project', local.projectId).authority.kind, 'local');
  assert.equal(worker.get('project-transfer-history', requestId).state, 'rejected');
  updateProject(worker, local.projectId, 1, { ...local.definition, name: 'Still local' });
  const forged = message('project.transfer.request', { kind: 'worker', id: workerId }, { kind: 'central', id: centralId }, 1,
    { requestId: uuid(), project: { ...local, authority: { kind: 'local', id: uuid() } } }, { projectId: local.projectId, registrationId });
  assert.throws(() => applyProjectTransfer(central, forged), /Unberechtigte/);
  assert.equal(central.list('project').length, 0);
});

test('old central rejects unsupported transfers without leaving a frozen local project or blocked outbox', async t => {
  const { worker, wl, local, centralId, registrationId } = fixture(t);
  const requestId = uuid(); requestProjectTransfer(worker, local.projectId, 1, requestId);
  const row = worker.pending()[0];
  const ack = message('ack', { kind: 'central', id: centralId }, wl.sender(), 1, { messageId: row.id, outcome: 'rejected', code: 'invalid_message' }, { registrationId });
  await wl.incoming(`${wl.base}/workers/${wl.identity.workerId}/inbox`, JSON.stringify(ack));
  assert.equal(worker.pending().length, 0); assert.equal(worker.list('outbox-blocked').length, 0);
  assert.equal(worker.get('project-transfer', local.projectId), null);
  assert.equal(worker.get('project-transfer-history', requestId).state, 'failed');
  updateProject(worker, local.projectId, 1, { ...local.definition, name: 'Recovered' });
});

test('real broker and web APIs transfer an existing worker project after the central application returns', {
  skip: process.env.ARDAI_TEST_PROJECT_TRANSFER !== '1', timeout: 90000,
}, async () => {
  const root = fs.mkdtempSync('/tmp/ardai-project-transfer-real-'), worker = new InstallationStore(path.join(root, 'worker')), central = new InstallationStore(path.join(root, 'central'));
  const broker = 'ardai-transfer-test-' + crypto.randomBytes(5).toString('hex');
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  const port = async () => { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; };
  const until = async fn => { for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 50)); } throw new Error('project transfer integration timeout'); };
  let ws, cs, started = false;
  try {
    const mqttPort = await port(); await prepareCentral(central, { hostname: '127.0.0.1', port: await port(), mqttPort });
    docker('run', '-d', '--name', broker, '--user', `${process.getuid()}:${process.getgid()}`, '-p', `127.0.0.1:${mqttPort}:${mqttPort}`,
      '-v', `${central.root}/broker/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro`, '-v', `${central.root}/broker/data:/mosquitto/data`,
      '-v', `${central.root}/tls/server.crt:/mosquitto/tls/server.crt:ro`, '-v', `${central.root}/tls/server.key:/mosquitto/tls/server.key:ro`, BROKER_IMAGE); started = true;
    cs = await serveInstallation(central, { host: '127.0.0.1', env: {}, log: () => {} }); await until(() => cs.link.online);
    initializeWorker(worker, 'Existing local worker');
    const local = createProject(worker, { name: 'Existing local project', repository: { url: 'https://example.org/local.git', baseBranch: 'main', integrationBranch: 'integration' } });
    const binding = { projectId: local.projectId, clone: '/existing/clone', worktrees: '/existing/worktrees', agentConfigFile: '/existing/agents.json' };
    worker.put('project-binding', local.projectId, binding);
    const paired = await pairWorker(worker, createInvitation(central));
    ws = await serveInstallation(worker, { host: '127.0.0.1', port: 0, env: {}, log: () => {} });
    await until(() => cs.registry.publicList()[0]?.state === 'active');
    const workerToken = worker.get('private', 'ui-token').value, centralToken = central.get('private', 'ui-token').value;
    const centralUrl = cs.url;
    await cs.close(); cs = null;
    const response = await fetch(new URL('/api/distributed-project-transfer-request', ws.url), { method: 'POST', headers: { 'X-Orchestrator-Token': workerToken },
      body: JSON.stringify({ projectId: local.projectId, expectedRevision: 1, requestId: uuid() }) });
    assert.equal(response.status, 200);
    cs = await serveInstallation(central, { host: '127.0.0.1', env: {}, log: () => {} });
    await until(() => central.list('project-transfer-incoming').length === 1);
    const request = central.list('project-transfer-incoming')[0];
    const body = JSON.stringify({ requestId: request.requestId, accept: true });
    const status = await new Promise((resolve, reject) => {
      const req = https.request(new URL('/api/distributed-project-transfer-decide', centralUrl), { method: 'POST', ca: fs.readFileSync(path.join(central.root, 'tls/ca.crt')),
        headers: { 'X-Orchestrator-Token': centralToken, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject); req.end(body);
    });
    assert.equal(status, 200);
    await until(() => worker.get('project', local.projectId).authority.kind === 'central');
    assert.deepEqual(worker.get('project-binding', local.projectId), binding);
    assert.ok(central.get('project-assignment', local.projectId + ':' + paired.registrationId));
    assert.equal(worker.get('project-transfer-history', request.requestId).state, 'completed');
    assert.equal(worker.list('project').length, 1); assert.equal(central.list('project').length, 1);
  } finally {
    await ws?.close(); await cs?.close(); if (started) docker('rm', '-f', broker);
    worker.close(); central.close(); fs.rmSync(root, { recursive: true, force: true });
  }
});
