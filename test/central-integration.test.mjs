import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setPeerToken } from '../lib/instances.mjs';
import { callRemote } from '../lib/state-transfer.mjs';
import { centralTaskKey } from '../lib/central.mjs';

const cli = fileURLToPath(new URL('../orchestrator.mjs', import.meta.url));
const apiToken = 'central-test-api-token-0123456789';
const uiToken = 'central-test-ui-token-0123456789';
const repository = 'example.invalid/shared';
const delay = () => new Promise((resolve) => setTimeout(resolve, 50));
async function until(check, message) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) { if (await check()) return; await delay(); }
  throw new Error(message());
}
async function port() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const value = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return value;
}

test('central instance aggregates two real workers, routes controls and cannot start local agents', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-central-'));
  const children = [];
  t.after(async () => {
    for (const child of children) child.kill();
    await Promise.all(children.map((child) => child.exitCode !== null || child.signalCode !== null ? null : new Promise((resolve) => child.once('exit', resolve))));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const tokenFile = path.join(root, 'peer-tokens.json');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ARDAI_|ORCHESTRATOR_|ANTHROPIC_|CLAUDE_CODE_|CODEX_API_KEY|GIT_)/.test(key)));
  Object.assign(env, { ARDAI_API_TOKEN: apiToken, ARDAI_UI_TOKEN: uiToken, ARDAI_PEER_TOKENS_FILE: tokenFile, ARDAI_AGENT_NICE: '0' });
  const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
  async function instance(id, central = false, peers = []) {
    const dir = path.join(root, id); fs.mkdirSync(dir);
    const listenPort = await port();
    const url = `http://127.0.0.1:${listenPort}`;
    const git = (...args) => { const result = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' }); assert.equal(result.status, 0, result.stderr); };
    git('init', '-b', 'main'); git('remote', 'add', 'origin', 'https://example.invalid/shared.git');
    write(path.join(dir, 'ardai.config.json'), { schemaVersion: 2, runtimeDir: 'runtime', ui: { port: listenPort },
      central: { enabled: central, pollSeconds: 2 }, agents: central ? {} : { claude: { enabled: false }, codex: { enabled: false } } });
    fs.mkdirSync(path.join(dir, 'runtime'));
    const stateFile = path.join(dir, 'runtime', 'state.json');
    write(stateFile, { tasks: central ? [] : [{ id: 'TASK-1', title: `On ${id}`, status: 'stopped', lastAgent: 'codex', attempts: 1, jira: false,
      domain: ['src/'], jiraSize: 'XL', sessions: { codex: 'PRIVATE-SESSION' } }], agents: {}, questions: [], testResults: [], nextQuestion: 1 });
    write(path.join(dir, 'ardai.instances.json'), { version: 1, instances: peers });
    const child = spawn(process.execPath, [cli, 'serve', '--no-open'], { cwd: dir, env: { ...env, ARDAI_INSTANCE_ID: id }, windowsHide: true });
    children.push(child);
    let output = ''; child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
    await until(() => output.includes(url), () => `Instance ${id} failed: ${output}`);
    return { id, name: id, dir, url, child, stateFile, output: () => output };
  }
  const a = await instance('worker-a'), b = await instance('worker-b');
  const peers = [a, b].map(({ id, name, url }) => ({ id, name, url }));
  for (const peer of peers) setPeerToken(tokenFile, peer.url, apiToken);
  const hub = await instance('hub', true, peers);
  const fragment = async () => (await fetch(hub.url + '/fragment', { headers: { 'X-Orchestrator-Token': uiToken } })).text();
  let html;
  await until(async () => { html = await fragment(); return html.includes('On worker-a') && html.includes('On worker-b'); }, () => hub.output());
  assert.match(html, /codex<div class="muted">worker-a/);
  assert.match(html, /data-central-filter/);
  assert.doesNotMatch(html, /PRIVATE-SESSION|id="newjob"/);
  const snapshot = await callRemote(a.url, apiToken, 'ardai_monitor_snapshot');
  assert.equal(snapshot.repository, repository);
  assert.equal(snapshot.tasks[0].jiraSize, 'XL');
  assert.equal(JSON.stringify(snapshot).includes('PRIVATE-SESSION'), false);
  const native = await callRemote(hub.url, apiToken, 'ardai_console_snapshot');
  assert.equal(native.mode, 'central');
  assert.equal(native.tasks.length, 2);
  assert.equal(native.tasks[0].remoteTaskId, 'TASK-1');
  assert.equal(JSON.stringify(native).includes('PRIVATE-SESSION'), false);
  const nativeWorker = await callRemote(a.url, apiToken, 'ardai_console_snapshot');
  assert.equal(nativeWorker.mode, 'worker');
  assert.equal(nativeWorker.tasks[0].instanceId, a.id);
  await assert.rejects(callRemote(a.url, apiToken, 'ardai_monitor_action', { action: 'retry', task: 'TASK-1', repository: 'wrong/project', confirm: true }), /Projekt stimmt/);
  const post = (action, body) => fetch(hub.url + '/api/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Orchestrator-Token': uiToken }, body: JSON.stringify(body) });
  assert.equal((await post('clean', { task: centralTaskKey(a.id, 'TASK-1') })).status, 400);
  const result = await callRemote(hub.url, apiToken, 'ardai_console_action', { action: 'retry', task: centralTaskKey(a.id, 'TASK-1'), repository, confirm: true });
  assert.match(result, /worker-a/);
  assert.equal(JSON.parse(fs.readFileSync(a.stateFile)).tasks[0].status, 'interrupted');
  assert.equal(JSON.parse(fs.readFileSync(b.stateFile)).tasks[0].status, 'stopped');
  assert.equal((await post('stop', { task: centralTaskKey(a.id, 'TASK-1') })).status, 200);
  assert.equal(JSON.parse(fs.readFileSync(a.stateFile)).tasks[0].status, 'stopped');
  assert.equal((await post('archive', { tasks: [centralTaskKey(a.id, 'TASK-1'), centralTaskKey(b.id, 'TASK-1')] })).status, 200);
  assert.ok(JSON.parse(fs.readFileSync(a.stateFile)).tasks[0].archivedAt);
  assert.ok(JSON.parse(fs.readFileSync(b.stateFile)).tasks[0].archivedAt);
  assert.equal((await post('unarchive', { task: centralTaskKey(b.id, 'TASK-1') })).status, 200);
  assert.equal(JSON.parse(fs.readFileSync(b.stateFile)).tasks[0].archivedAt, undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(hub.stateFile)).tasks, []);
  const localRun = spawnSync(process.execPath, [cli, 'run', '--no-ui'], { cwd: hub.dir, env: { ...env, ARDAI_INSTANCE_ID: 'hub' }, encoding: 'utf8', timeout: 10000 });
  assert.equal(localRun.status, 1);
  assert.match(localRun.stderr, /Zentralmodus/);
  assert.equal(fs.existsSync(path.join(hub.dir, 'runtime', 'run.lock')), false);
  const localImport = spawnSync(process.execPath, [cli, 'import', 'TASK-1'], { cwd: hub.dir, env, encoding: 'utf8', timeout: 10000 });
  assert.equal(localImport.status, 1);
  assert.match(localImport.stderr, /Zentralmodus/);
  const localDraft = spawnSync(process.execPath, [cli, 'draft', 'new', 'Do not spawn'], { cwd: hub.dir, env, encoding: 'utf8', timeout: 10000 });
  assert.equal(localDraft.status, 1);
  assert.match(localDraft.stderr, /Zentralmodus/);
  b.child.kill();
  await until(async () => { html = await fragment(); return html.includes('On worker-b') && html.includes('nicht erreichbar / veraltet') && html.includes('Nicht steuerbar'); }, () => 'Offline worker was not marked stale');
  const offline = await post('retry', { task: centralTaskKey(b.id, 'TASK-1') });
  assert.equal(offline.status, 400);
});
