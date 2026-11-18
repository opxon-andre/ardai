import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { connectAsync } from 'mqtt';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { prepareCentral, BROKER_IMAGE } from '../lib/distributed/broker.mjs';
import { initializeWorker, createInvitation } from '../lib/distributed/registry.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';
import { pairWorker } from '../lib/distributed/cli.mjs';
import { baseTopic, message } from '../lib/distributed/protocol.mjs';
import { createProject, assignProject, updateProject } from '../lib/distributed/projects.mjs';
import { SharedBudgetGate, SharedBudgetWait } from '../lib/distributed/shared-budget.mjs';
import { submitTask, pauseWorker } from '../lib/distributed/management.mjs';
import { configureDispatcher, commandTopic } from '../lib/distributed/routing.mjs';

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve)); return port;
}
async function until(fn, description, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error('Timeout: ' + description);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
test('real TLS broker: pairing, ACL isolation, duplicate recovery, central restart and credential revocation', { skip: process.env.ARDAI_TEST_MQTT !== '1', timeout: 150000 }, async () => {
  const root = fs.mkdtempSync('/tmp/ardai-mqtt-');
  const centralStore = new InstallationStore(path.join(root, 'central'));
  const workerStore = new InstallationStore(path.join(root, 'worker'));
  const workerBStore = new InstallationStore(path.join(root, 'worker-b'));
  const container = 'ardai-m2-test-' + crypto.randomBytes(6).toString('hex');
  let central, worker, workerB, attacker, started = false;
  let starts = 0, startsA = 0;
  const held = new Map();
  const adapter = { agents: () => ['codex'], select: () => 'codex', check: async () => {}, start: async (task, e, onStart) => {
    starts++; onStart(123);
    if (['failover', 'local-force', 'planned-transfer', 'other-running'].includes(task.input?.title)) return new Promise((resolve) => held.set(e.executionId, resolve));
    return { mergeProof: { verified: true, commit: 'a'.repeat(40) } };
  }, stop: (id) => { held.get(id)?.({ publishedCommit: 'c'.repeat(40), branch: 'task/local-force', handoff: { content: 'Saved local work', publishedCommit: 'c'.repeat(40) } }); held.delete(id); }, supersede: (id) => { held.get(id)?.({ superseded: true }); held.delete(id); } };
  const adapterA = { agents: () => ['codex'], select: () => 'codex', check: async () => {}, verify: async () => ({ checks: { jira: true, git: true, ownership: true, completed: false }, resume: null }),
    start: async (_task, _e, onStart) => { startsA++; onStart(123); return { mergeProof: { verified: true, commit: 'b'.repeat(40) } }; } };
  const errors = [];
  try {
    const mqttPort = await freePort(), port = await freePort();
    await prepareCentral(centralStore, { hostname: '127.0.0.1', mqttPort, port });
    const croot = centralStore.root;
    const stack = JSON.parse(docker('compose', '-f', path.join(croot, 'compose.central.yaml'), 'config', '--format', 'json'));
    assert.equal(stack.services.mosquitto.ports[0].target, mqttPort);
    docker('run', '-d', '--name', container, '--user', `${process.getuid()}:${process.getgid()}`, '-p', `127.0.0.1:${mqttPort}:${mqttPort}`,
      '--mount', `type=bind,source=${croot}/broker/mosquitto.conf,target=/mosquitto/config/mosquitto.conf,readonly`,
      '--mount', `type=bind,source=${croot}/broker/data,target=/mosquitto/data`,
      '--mount', `type=bind,source=${croot}/tls/server.crt,target=/mosquitto/tls/server.crt,readonly`,
      '--mount', `type=bind,source=${croot}/tls/server.key,target=/mosquitto/tls/server.key,readonly`, BROKER_IMAGE);
    started = true;
    central = await serveInstallation(centralStore, { host: '127.0.0.1', onDiagnostic: (e) => errors.push(e.stack), log: (...args) => errors.push(args.join(' ')) });
    await until(() => central.link.online, 'central MQTT online');
    const stableIdentity = initializeWorker(workerStore, 'A');
    worker = await serveInstallation(workerStore, { adapter: adapterA, host: '127.0.0.1', port: 0, log: (...args) => errors.push(args.join(' ')) });
    const invitation = createInvitation(centralStore);
    let paired;
    try { paired = await pairWorker(workerStore, invitation); }
    catch (error) {
      const r = centralStore.list('registration')[0];
      if (r) await central.registry.pair(invitation.token, { workerId: r.workerId, name: r.name, pairingRequestId: r.pairingRequestId });
      throw error;
    }
    // A duplicate HTTP attempt after a lost response returns the same credential.
    const retry = await central.registry.pair(invitation.token, { workerId: stableIdentity.workerId, name: 'A', pairingRequestId: workerStore.get('connection', 'central').pairingRequestId });
    assert.equal(retry.registrationId, paired.registrationId);
    // A crash after broker provisioning but before the local commit must be retryable.
    const registration = centralStore.get('registration', paired.registrationId);
    centralStore.put('registration', paired.registrationId, { ...registration, state: 'provisioning' });
    const recovered = await central.registry.pair(invitation.token, { workerId: stableIdentity.workerId, name: 'A', pairingRequestId: retry.pairingRequestId });
    assert.equal(recovered.registrationId, paired.registrationId);
    await until(() => central.registry.publicList()[0]?.state === 'active', 'worker registration acknowledgement');
    assert.equal(central.registry.publicList()[0].workerId, stableIdentity.workerId);
    assert.equal(JSON.stringify(central.status()).includes(retry.password), false);
    initializeWorker(workerBStore, 'B');
    await pairWorker(workerBStore, createInvitation(centralStore));
    const b = workerBStore.get('connection', 'central');
    workerB = await serveInstallation(workerBStore, { adapter, host: '127.0.0.1', port: 0, log: (...args) => errors.push(args.join(' ')) });
    await until(() => central.registry.publicList().filter((r) => r.state === 'active').length === 2, 'worker B active');
    const project = createProject(centralStore, { name: 'Assigned', repository: { url: 'https://example.org/repo.git', baseBranch: 'main', integrationBranch: 'integration' } });
    assignProject(centralStore, project.projectId, paired.registrationId);
    await until(() => workerStore.get('project', project.projectId)?.revision === 1, 'project delivered');
    assert.equal(workerBStore.get('project', project.projectId), null, 'unassigned worker receives no definition');
    updateProject(centralStore, project.projectId, 1, { ...project.definition, name: 'Updated' });
    await until(() => workerStore.get('project', project.projectId)?.revision === 2, 'project update delivered');
    const conflictingProject = { ...centralStore.get('project', project.projectId), definition: { ...project.definition, name: 'Conflicting equal revision' } };
    const conflict = message('project.definition', { kind: 'central', id: b.installationId }, { kind: 'worker', id: stableIdentity.workerId }, 2, conflictingProject, { projectId: project.projectId, registrationId: paired.registrationId });
    centralStore.enqueue(`${baseTopic(b.installationId)}/workers/${stableIdentity.workerId}/inbox`, conflict);
    await until(() => centralStore.get('outbox-blocked', conflict.messageId), 'conflicting definition rejected without retry loop');
    assert.equal(workerStore.get('project', project.projectId).definition.name, 'Updated');
    assignProject(centralStore, project.projectId, b.registrationId);
    await until(() => workerBStore.get('project', project.projectId), 'worker B project definition');
    workerBStore.put('project-binding', project.projectId, { projectId: project.projectId });
    workerB.runtime.capacity.pause(true);
    const routing = await configureDispatcher(centralStore, central.registry.security, project.projectId, paired.registrationId);
    await until(() => worker.runtime.route(project.projectId) && workerB.runtime.route(project.projectId), 'worker dispatcher routing');
    const prerequisite = { taskId: crypto.randomUUID(), submissionId: crypto.randomUUID(), input: { title: 'local prerequisite' }, dependencies: [] };
    submitTask(workerBStore, project.projectId, prerequisite);
    const task = { taskId: crypto.randomUUID(), submissionId: crypto.randomUUID(), target: { kind: 'worker', workerId: b.workerId }, queueClass: 'normal', dependencies: [prerequisite.taskId], input: { title: 'test' }, agentPreference: 'claude' };
    const submit = message('task.submit', { kind: 'central', id: b.installationId }, { kind: 'worker', id: routing.dispatcherId }, 1, task, { projectId: project.projectId, taskId: task.taskId, registrationId: routing.dispatcherRegistrationId, dispatcherEpoch: routing.epoch });
    centralStore.enqueue(`${baseTopic(b.installationId)}/projects/${project.projectId}/dispatch/${routing.dispatcherId}/central`, submit);
    await until(() => worker.runtime.queue(project.projectId).get(task.taskId), 'queue persisted before central shutdown');
    // Wrong clientId with valid B credentials must be refused; it may not impersonate A.
    await assert.rejects(connectAsync(b.brokerUrl, { protocolVersion: 5, clientId: retry.registrationId, username: b.username, password: b.password, ca: b.ca, reconnectPeriod: 0, connectTimeout: 2000 }), /refused|authorized|identifier/i);
    const foreignTopic = `${baseTopic(b.installationId)}/workers/${stableIdentity.workerId}/inbox`;
    await assert.rejects(workerB.link.client.subscribeAsync(foreignTopic, { qos: 1 }), /authorized/i);
    await assert.rejects(workerB.link.client.subscribeAsync(`${baseTopic(b.installationId)}/handoffs/#`, { qos: 1 }), /authorized/i);
    const budgetKey = 'd'.repeat(64), gateA = new SharedBudgetGate(workerStore, budgetKey, 'git'), gateB = new SharedBudgetGate(workerBStore, budgetKey, 'git');
    assert.throws(() => gateA.ensure(5), SharedBudgetWait); assert.throws(() => gateB.ensure(5), SharedBudgetWait);
    await until(() => workerStore.get('budget-credit', budgetKey)?.remaining >= 5 && workerBStore.get('budget-credit', budgetKey)?.remaining >= 5, 'both workers receive shared account budget grants');
    assert.equal(centralStore.get('shared-provider-budget', `git:${budgetKey}`).used, 16);
    const brokerId = docker('inspect', '--format', '{{.Id}}', container);
    await central.close(); central = null;
    for (let i = 0; i < 8; i++) gateA.authorize();
    assert.throws(() => gateA.ensure(5), SharedBudgetWait);
    assert.equal(gateA.ensure(5, Date.now() + 5100), 'fallback', 'coordinator outage keeps local provider operations possible');
    workerB.runtime.capacity.pause(false); workerB.runtime.lastAvailability = 0;
    await until(() => worker.runtime.queue(project.projectId).get(task.taskId)?.state === 'completed', 'assigned task completed while central application stopped');
    assert.equal(starts, 2, 'local prerequisite and dependent pool task execute once each while central is stopped');
    assert.equal(workerStore.get('project', project.projectId).definition.name, 'Updated', 'configuration remains locally available');
    // Only our temporary central service is stopped; the test broker stays running.
    central = await serveInstallation(centralStore, { host: '127.0.0.1', onDiagnostic: (e) => errors.push(e.stack), log: (...args) => errors.push(args.join(' ')) });
    await until(() => central.link.online, 'central reconnect');
    assert.equal(docker('inspect', '--format', '{{.Id}}', container), brokerId);
    assert.equal(central.registry.publicList().filter((r) => r.state === 'active').length, 2);
    await until(() => centralStore.get('task-view', `local:${b.workerId}:${prerequisite.taskId}`)?.state === 'completed', 'direct local completion becomes visible after central returns');
    docker('stop', '-t', '5', container);
    await until(() => !central.link.online && !worker.link.online && !workerB.link.online, 'all test services observe broker outage');
    const offlineLocal = { taskId: crypto.randomUUID(), submissionId: crypto.randomUUID(), input: { title: 'fresh local work without broker' }, dependencies: [] };
    submitTask(workerStore, project.projectId, offlineLocal);
    await until(() => workerStore.get('local-task', `${project.projectId}:${offlineLocal.taskId}`)?.state === 'completed', 'fresh direct local work finishes without broker');
    const afterBroker = { taskId: crypto.randomUUID(), submissionId: crypto.randomUUID(), input: { title: 'queued during broker outage' }, dependencies: [], target: { kind: 'worker', workerId: b.workerId } };
    submitTask(centralStore, project.projectId, afterBroker);
    assert.equal(worker.runtime.queue(project.projectId).get(afterBroker.taskId), null);
    assert.equal(starts, 2, 'no new distributed takeover without broker');
    docker('start', container);
    await until(() => central.link.online && worker.link.online && workerB.link.online, 'same broker and identities reconnect');
    await until(() => worker.runtime.queue(project.projectId).get(afterBroker.taskId)?.state === 'completed', 'durable pending submission runs after broker returns');

    // Simulate an unreachable executor while the separate dispatcher stays up.
    const failoverTask = { ...task, taskId: crypto.randomUUID(), submissionId: crypto.randomUUID(), target: { kind: 'pool' }, dependencies: [], input: { title: 'failover' } };
    const failoverSubmit = message('task.submit', { kind: 'central', id: b.installationId }, { kind: 'worker', id: routing.dispatcherId }, 1, failoverTask, { projectId: project.projectId, taskId: failoverTask.taskId, registrationId: routing.dispatcherRegistrationId, dispatcherEpoch: routing.epoch });
    centralStore.enqueue(`${baseTopic(b.installationId)}/projects/${project.projectId}/dispatch/${routing.dispatcherId}/central`, failoverSubmit);
    await until(() => held.size === 1, 'old execution starts on B');
    const oldExecutionId = [...held.keys()][0];
    workerStore.put('project-binding', project.projectId, { projectId: project.projectId }); worker.runtime.lastAvailability = 0;
    await until(() => central.registry.publicList().find((r) => r.workerId === stableIdentity.workerId)?.availability?.projects.includes(project.projectId), 'A offers capacity');
    workerB.link.client.options.reconnectPeriod = 0; workerB.link.client.stream.destroy();
    await until(() => central.registry.publicList().find((r) => r.registrationId === b.registrationId)?.presence?.state === 'offline', 'current last will');
    const offline = centralStore.get('registration', b.registrationId);
    centralStore.put('registration', b.registrationId, { ...offline, presence: { ...offline.presence, observedAt: new Date(Date.now() - 16 * 60000).toISOString() } });
    await until(() => startsA === 2 && worker.runtime.queue(project.projectId).get(failoverTask.taskId)?.state === 'completed', 'checked automatic reassignment after grace period');
    assert.notEqual(worker.runtime.queue(project.projectId).get(failoverTask.taskId).executionId, oldExecutionId);
    workerB.link.client.reconnect();
    await until(() => !held.size, 'returning B reconciles and stops its superseded execution');
    assert.equal(starts, 4, 'B never starts its old execution a second time');
    const direct = { taskId: crypto.randomUUID(), submissionId: crypto.randomUUID(), input: { title: 'local-force' }, dependencies: [] };
    submitTask(workerBStore, project.projectId, direct);
    await until(() => held.size === 1, 'direct local task starts on B');
    const directExecutionId = [...held.keys()][0];
    pauseWorker(centralStore, { registrationId: b.registrationId, desired: 'paused', force: true });
    await until(() => worker.runtime.queue(project.projectId).get(direct.taskId)?.state === 'completed', 'force-paused direct work securely enters the pool and completes on A');
    await until(() => workerBStore.get('execution', directExecutionId)?.state === 'released', 'source receives durable release confirmation');
    await until(() => centralStore.get('worker-pause', b.workerId)?.readyToStop, 'central readiness updates after handoff drains');
    assert.equal(workerBStore.get('local-task', `${project.projectId}:${direct.taskId}`).state, 'released');
    assert.equal(starts, 5, 'local source executes once');
    assert.equal(startsA, 3, 'A executes the failover and direct handoff once each');
    pauseWorker(centralStore, { registrationId: b.registrationId, desired: 'active' });
    const planned = { taskId: crypto.randomUUID(), submissionId: crypto.randomUUID(), input: { title: 'planned-transfer' }, dependencies: [], target: { kind: 'worker', workerId: b.workerId } };
    submitTask(centralStore, project.projectId, planned);
    await until(() => held.size === 1, 'planned task starts on its fixed source B');
    await until(() => centralStore.get('task-view', `${project.projectId}:${planned.taskId}`)?.executionId, 'central observes planned source execution');
    central.runtime.requestHandoff(project.projectId, planned.taskId, { kind: 'worker', workerId: stableIdentity.workerId }, { changeBinding: true, paused: true });
    await until(() => worker.runtime.queue(project.projectId).get(planned.taskId)?.state === 'queued' && worker.runtime.queue(project.projectId).get(planned.taskId)?.paused, 'planned handoff remains paused at explicitly changed target');
    assert.equal(startsA, 3, 'destination cannot start a further-paused handoff');
    const unpause = message('task.pause', central.link.sender(), { kind: 'worker', id: routing.dispatcherId }, 1, { desired: 'active' }, { projectId: project.projectId, taskId: planned.taskId, registrationId: routing.dispatcherRegistrationId, dispatcherEpoch: routing.epoch, commandId: crypto.randomUUID() });
    centralStore.enqueue(`${baseTopic(b.installationId)}/projects/${project.projectId}/dispatch/${routing.dispatcherId}/central`, unpause);
    await until(() => worker.runtime.queue(project.projectId).get(planned.taskId)?.state === 'completed', 'explicit activation runs the targeted handoff');
    assert.equal(startsA, 4); assert.equal(starts, 6);


    const other = createProject(centralStore, { name: 'Isolation', repository: { url: 'https://example.org/other.git', baseBranch: 'main', integrationBranch: 'integration' } });
    assignProject(centralStore, other.projectId, paired.registrationId); assignProject(centralStore, other.projectId, b.registrationId);
    await until(() => workerStore.get('project', other.projectId) && workerBStore.get('project', other.projectId), 'second project definitions arrive');
    await configureDispatcher(centralStore, central.registry.security, other.projectId, paired.registrationId);
    await until(() => worker.runtime.route(other.projectId) && workerB.runtime.route(other.projectId), 'independent second project dispatcher permissions');
    workerBStore.put('project-binding', other.projectId, { projectId: other.projectId }); workerB.runtime.lastAvailability = 0;
    const otherTask = { taskId: crypto.randomUUID(), submissionId: crypto.randomUUID(), input: { title: 'other-running' }, dependencies: [], target: { kind: 'worker', workerId: b.workerId } };
    submitTask(centralStore, other.projectId, otherTask);
    await until(() => held.size === 1, 'another project remains running on B during dispatcher switch');
    const otherExecution = [...held.keys()][0];
    const transfer = central.runtime.dispatcherTransfers.begin(project.projectId, b.registrationId);
    await until(() => centralStore.get('dispatcher-transfer', project.projectId)?.phase === 'completed', 'controlled dispatcher epoch switch completes without application restarts', 40000);
    assert.equal(workerStore.list('queue-task').filter((t) => t.projectId === project.projectId).length, 0);
    assert.equal(workerB.runtime.route(project.projectId).epoch, 2);
    assert.equal(workerB.runtime.route(project.projectId).dispatcherId, b.workerId);
    assert.equal(centralStore.get('dispatcher-transfer', project.projectId).transferId, transfer.transferId);
    await assert.rejects(worker.link.client.subscribeAsync(`${baseTopic(b.installationId)}/projects/${project.projectId}/dispatch/${routing.dispatcherId}/central`, { qos: 1 }), /authorized/i);
    const afterSwitch = { taskId: crypto.randomUUID(), submissionId: crypto.randomUUID(), input: { title: 'new coordinator works' }, dependencies: [], target: { kind: 'worker', workerId: stableIdentity.workerId } };
    submitTask(centralStore, project.projectId, afterSwitch);
    await until(() => workerB.runtime.queue(project.projectId).get(afterSwitch.taskId)?.state === 'completed', 'new dispatcher executes the next task with the old worker as executor');
    assert.equal(startsA, 5);
    assert.equal(held.has(otherExecution), true, 'session cleanup does not restart an agent from another project');
    held.get(otherExecution)({ mergeProof: { verified: true, commit: 'e'.repeat(40) } }); held.delete(otherExecution);
    await until(() => worker.runtime.queue(other.projectId).get(otherTask.taskId)?.state === 'completed', 'unrelated project keeps its original dispatcher permissions');
    assert.equal(starts, 7, 'unrelated running task executes once across MQTT session cleanup');
    const forgedTaskId = crypto.randomUUID(), forgedOfferId = crypto.randomUUID();
    const forged = message('task.offer', { kind: 'worker', id: b.workerId }, { kind: 'worker', id: b.workerId }, 1,
      { projectId: project.projectId, taskId: forgedTaskId, input: { title: 'must never be accepted' }, target: { kind: 'pool' }, queueClass: 'normal', dependencies: [],
        offer: { offerId: forgedOfferId, workerId: b.workerId, availabilityId: crypto.randomUUID(), validUntil: Date.now() + 30000 } },
      { projectId: project.projectId, taskId: forgedTaskId, registrationId: b.registrationId, dispatcherEpoch: 2 });
    await worker.link.client.publishAsync(commandTopic(baseTopic(b.installationId), other.projectId, b.workerId, stableIdentity.workerId), JSON.stringify(forged), { qos: 1 });
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(workerBStore.get('worker-offer', forgedOfferId), null);
    assert.equal(workerBStore.list('execution').some((e) => e.taskId === forgedTaskId), false, 'dispatcher rights for another project cannot forge the payload sender');
    await worker.close(); worker = null;
    assert.deepEqual(initializeWorker(workerStore), stableIdentity);
    worker = await serveInstallation(workerStore, { host: '127.0.0.1', port: 0, log: (...args) => errors.push(args.join(' ')) });
    await until(() => central.registry.publicList().find((r) => r.workerId === stableIdentity.workerId)?.presence?.state === 'online', 'same worker returns');
    await central.registry.revoke(retry.registrationId);
    await until(() => !worker.status().connected, 'revoked worker disconnected');
    await assert.rejects(connectAsync(retry.brokerUrl, { protocolVersion: 5, clientId: retry.clientId, username: retry.username, password: retry.password, ca: retry.ca, reconnectPeriod: 0, connectTimeout: 2000 }), /refused|authorized/i);
    assert.equal(central.registry.publicList().find((r) => r.registrationId === retry.registrationId).state, 'revoked');
  } catch (error) {
    console.error('Scenario failure:', error.stack);
    if (started) console.error('Temporary broker log:', docker('logs', container).slice(-6000));
    console.error('Test service events:', errors.slice(-10));
    console.error('Verification state:', centralStore.list('verification'));
    console.error('Blocked commands:', workerStore.list('outbox-blocked'));
    console.error('Blocked command types:', workerStore.pending().filter((r) => workerStore.get('outbox-blocked', r.id)).map((r) => ({ type: r.message.type, taskId: r.message.taskId })));
    console.error('Queue states:', workerStore.list('queue-task').map(({ taskId, state, revision, executionId, ownerWorkerId }) => ({ taskId, state, revision, executionId, ownerWorkerId })));
    throw error;
  } finally {
    for (const resolve of held.values()) resolve({});
    await attacker?.endAsync(true);
    await worker?.close(); await workerB?.close(); await central?.close();
    if (started) docker('rm', '-f', container);
    centralStore.close(); workerStore.close(); workerBStore.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
