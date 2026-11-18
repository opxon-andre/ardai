import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { createProject } from '../lib/distributed/projects.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';
import { installationConsole } from '../lib/distributed/console.mjs';
const { RpcClient } = createRequire(import.meta.url)('../vscode-extension/src/client.cjs');
const uuid = () => crypto.randomUUID();

test('extension RPC connects without projects, uses a separate token and controls only eligible local work', async t => {
  const root = fs.mkdtempSync('/tmp/ardai-console-'), store = new InstallationStore(root);
  const self = initializeWorker(store), apiToken = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(`${root}/secrets`); fs.writeFileSync(`${root}/secrets/api_token`, apiToken);
  const service = await serveInstallation(store, { port: 0, host: '127.0.0.1', env: { ARDAI_API_TOKEN_FILE: 'api_token' }, log: () => {} });
  t.after(async () => { await service.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const base = service.url.split('?')[0], client = new RpcClient(base, apiToken);
  const empty = await client.call('ardai_console_snapshot');
  assert.equal(empty.backend, 'distributed'); assert.deepEqual(empty.projects, []); assert.deepEqual(empty.tasks, []);
  assert.equal(empty.self, self.workerId); assert.equal(empty.instances[0].online, true, 'standalone HTTP does not depend on MQTT');
  const uiToken = store.get('private', 'ui-token').value;
  await assert.rejects(new RpcClient(base, uiToken).call('ardai_console_snapshot'), /401/);
  const scope = { repository: empty.repository, confirm: true };
  await client.call('ardai_installation_worker_control', { ...scope, workerId: self.workerId, desired: 'paused' });
  const project = createProject(store, { name: 'Example', repository: { url: 'https://example.org/repo.git', baseBranch: 'main', integrationBranch: 'integration' } });
  const submission = { ...scope, projectId: project.projectId, taskId: uuid(), submissionId: uuid(), title: 'Useful test', description: 'Do the requested work' };
  await client.call('ardai_installation_submit', submission);
  await client.call('ardai_installation_submit', submission);
  assert.equal(store.list('local-task').length, 1);
  let view = await client.call('ardai_console_snapshot'), task = view.tasks[0];
  assert.equal(task.title, submission.title); assert.equal(task.projectName, 'Example'); assert.deepEqual(task.remoteActions, ['pause']);
  assert.equal(JSON.stringify(view).includes(apiToken), false); assert.equal(JSON.stringify(view).includes('secretReferences'), false);
  await client.call('ardai_console_action', { ...scope, task: task.id, action: 'pause' });
  view = await client.call('ardai_console_snapshot'); assert.deepEqual(view.tasks[0].remoteActions, ['activate']);
  await assert.rejects(client.call('ardai_console_action', { ...scope, repository: 'other', task: task.id, action: 'activate' }), /Installation/);
  await assert.rejects(client.call('ardai_console_action', { ...scope, task: task.id, action: 'clean' }), /invalid|enum|action/i);
  await assert.rejects(client.call('ardai_installation_worker_control', { ...scope, workerId: uuid(), desired: 'active' }), /Worker/);
});

test('central console separates equal task UUIDs across projects and never offers controls for active executions', t => {
  const root = fs.mkdtempSync('/tmp/ardai-console-central-'), store = new InstallationStore(root);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  store.put('installation', 'self', { role: 'central', installationId: uuid() });
  const a = uuid(), b = uuid(), taskId = uuid(), workerId = uuid();
  const tasks = [{ projectId: a, taskId, state: 'queued', ownerWorkerId: workerId }, { projectId: b, taskId, state: 'active', executionId: uuid(), ownerWorkerId: workerId }];
  for (const task of tasks) { store.put('task-view', `${task.projectId}:${taskId}`, task); store.put('project-routing', task.projectId, { epoch: 1 }); }
  const tools = installationConsole(store, () => ({ projects: [{ projectId: a, name: 'A' }, { projectId: b, name: 'B' }], workers: [{ workerId, state: 'active', presence: { state: 'online' } }], tasks, submissions: [] }));
  const view = tools[0].run();
  assert.notEqual(view.tasks[0].id, view.tasks[1].id);
  assert.deepEqual(view.tasks[0].remoteActions, ['pause']); assert.deepEqual(view.tasks[1].remoteActions, []);
  assert.equal(view.tasks[1].status, 'running');
});
