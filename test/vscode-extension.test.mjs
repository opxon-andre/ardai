import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { RpcClient, endpoint } = require('../vscode-extension/src/client.cjs');
const { Model, detail } = require('../vscode-extension/src/model.cjs');
const { createExtension } = require('../vscode-extension/src/extension.cjs');
const task = (id = 'a-key', instance = 'a') => ({ id, remoteTaskId: 'TASK-1', title: 'Long title', status: 'stopped', instanceId: instance, instanceName: instance,
  remoteAvailable: true, remoteActions: ['retry', 'clean', 'archive'], lastNote: 'Full note\n'.repeat(12) });
const snapshot = () => ({ version: 1, repository: 'example/project', at: '2026-11-14T12:00:00Z', mode: 'central', self: 'hub',
  instances: [{ id: 'a', name: 'A', online: true }, { id: 'b', name: 'B', online: true }], tasks: [task(), task('b-key', 'b')], usage: {} });
function context() {
  const values = new Map(), secrets = new Map();
  return { subscriptions: [], values, secretValues: secrets,
    globalState: { get: (k, fallback) => values.has(k) ? values.get(k) : fallback, update: async (k, v) => { if (v === undefined) values.delete(k); else values.set(k, v); } },
    workspaceState: { get: (_, fallback) => fallback, update: async () => {} },
    secrets: { get: async (k) => secrets.get(k), store: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } } };
}

test('connection credentials stay out of settings and snapshots survive offline refreshes without actions', async () => {
  const ctx = context(); let offline = false, now = 100;
  const model = new Model(ctx, { now: () => now, clientFactory: () => ({ call: async () => { if (offline) throw new Error('offline'); return snapshot(); } }) });
  await model.connect('https://server.invalid/ardai', 'private-token');
  assert.equal(JSON.stringify([...ctx.values]).includes('private-token'), false);
  assert.equal([...ctx.secretValues.values()][0], 'private-token');
  assert.deepEqual(model.actions(model.task('b-key')), ['retry', 'clean', 'archive']);
  now += 31000; assert.deepEqual(model.actions(model.task('b-key')), []);
  offline = true; assert.equal(await model.refresh(), false);
  assert.equal(model.snapshot.tasks.length, 2);
  assert.deepEqual(model.actions(model.task('a-key')), []);
  await assert.rejects(model.perform('retry', 'a-key'), /offline/);
  await model.disconnect(); assert.equal(ctx.secretValues.size, 0);
});

test('ticket actions use opaque instance keys and refresh eligibility; write timeouts are never retried', async () => {
  const calls = []; let moved = false;
  const model = new Model(context(), { clientFactory: () => ({ call: async (name, args) => {
    calls.push({ name, args });
    if (name === 'ardai_console_snapshot') { const next = snapshot(); if (moved) next.tasks[1].remoteActions = []; return next; }
    throw new Error('timeout');
  } }) });
  await model.connect('https://server.invalid', 'token');
  await assert.rejects(model.perform('retry', 'b-key'), /timeout/);
  const writes = calls.filter((call) => call.name === 'ardai_console_action');
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].args, { action: 'retry', task: 'b-key', repository: 'example/project', confirm: true });
  moved = true;
  await assert.rejects(model.perform('retry', 'b-key'), /nicht mehr möglich/);
  assert.equal(calls.filter((call) => call.name === 'ardai_console_action').length, 1);
});

test('a server repointed to another project is not silently adopted', async () => {
  let changed = false;
  const model = new Model(context(), { clientFactory: () => ({ call: async () => ({ ...snapshot(), repository: changed ? 'other/project' : 'example/project' }) }) });
  await model.connect('https://server.invalid', 'token'); changed = true;
  assert.equal(await model.refresh(), false);
  assert.equal(model.connection.repository, 'example/project');
  assert.equal(model.online, false);
  assert.match(model.error, /Projekt/);
});

test('connection changes during a secret lookup never send the old token to the new endpoint', async () => {
  const ctx = context(), clients = [];
  const model = new Model(ctx, { clientFactory: (url, token) => { clients.push({ url, token }); return { call: async () => snapshot() }; } });
  await model.connect('https://a.invalid', 'token-a');
  let release; const gate = new Promise((resolve) => { release = resolve; });
  ctx.secrets.get = async () => { await gate; return 'token-a'; };
  const pending = model.client();
  model.connection = { url: 'https://b.invalid/mcp', repository: 'example/project' };
  release(); await pending;
  assert.deepEqual(clients.at(-1), { url: 'https://a.invalid/mcp', token: 'token-a' });
});

test('task details contain full text and separate elapsed duration from agent time', () => {
  const next = snapshot(); next.usage['a-key'] = { startMs: 0, endMs: 4800000, agentMs: 1800000, total: 25 };
  const text = detail(next.tasks[0], next, true);
  assert.match(text, /1 h 20 min/); assert.match(text, /0 h 30 min/);
  assert.equal(text.includes(next.tasks[0].lastNote), true);
});

function vscodeMock() {
  class Emitter { event() {} fire() {} dispose() {} }
  class Item { constructor(label, state = 0) { Object.assign(this, { label, collapsibleState: state }); } }
  const commands = new Map(), providers = new Map(), messages = [], inputs = [], warnings = [];
  const vscode = {
    EventEmitter: Emitter, TreeItem: Item, ThemeIcon: class { constructor(id) { this.id = id; } }, TreeItemCollapsibleState: { None: 0, Expanded: 2 }, StatusBarAlignment: { Left: 1 },
    commands: { registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; } },
    Uri: { from: (parts) => ({ ...parts, toString() { return JSON.stringify(parts); } }) },
    workspace: { getConfiguration: () => ({ get: (_, fallback) => fallback }), registerTextDocumentContentProvider: (_, provider) => { providers.set('details', provider); return { dispose() {} }; },
      openTextDocument: async (uri) => ({ uri }), onDidChangeConfiguration: () => ({ dispose() {} }) },
    window: {
      createStatusBarItem: () => ({ show() {}, dispose() {} }),
      createTreeView: (id, opts) => { providers.set(id, opts.treeDataProvider); return { dispose() {} }; },
      showInputBox: async () => inputs.shift(), showQuickPick: async (items) => items[0],
      showWarningMessage: async (...args) => { messages.push(args); return warnings.shift(); },
      showInformationMessage: async (...args) => { messages.push(args); }, showErrorMessage: async (message) => { messages.push(message); },
      showTextDocument: async (doc) => { providers.set('opened', doc); },
    },
  };
  return { vscode, commands, providers, inputs, warnings, messages };
}

test('native tree views distinguish instances, open read-only documents and cancel dangerous operations', async () => {
  const ctx = context(), mock = vscodeMock(), calls = [];
  const app = createExtension(mock.vscode, ctx, { setInterval: () => 0, clientFactory: () => ({ call: async (name, args) => {
    calls.push({ name, args }); if (name === 'ardai_console_snapshot') return snapshot(); return { message: 'accepted', id: 'new' };
  } }) });
  await app.model.connect('https://server.invalid', 'token');
  const roots = app.tasksProvider.getChildren(); assert.equal(roots.length, 2);
  const a = app.tasksProvider.getChildren(roots[0])[0], b = app.tasksProvider.getChildren(roots[1])[0];
  assert.notEqual(a.id, b.id);
  assert.match(b.contextValue, /retry/);
  await mock.commands.get('ardai.task.details')(b);
  const doc = mock.providers.get('opened');
  assert.match(app.contentProvider.provideTextDocumentContent(doc.uri), /Instanz: b/);
  mock.inputs.push('wrong-ticket'); await mock.commands.get('ardai.task.clean')(b);
  assert.equal(calls.some((call) => call.name === 'ardai_console_action'), false);
  await mock.commands.get('ardai.instance.remove')({ instance: snapshot().instances[1] });
  assert.equal(calls.some((call) => call.name === 'ardai_instance_remove'), false);
  mock.warnings.push('Entfernen'); await mock.commands.get('ardai.instance.remove')({ instance: snapshot().instances[1] });
  assert.deepEqual(calls.find((call) => call.name === 'ardai_instance_remove').args, { id: 'b', repository: 'example/project', confirm: true });
  mock.inputs.push('New Worker', 'https://new.invalid'); mock.warnings.push('Anlegen');
  await mock.commands.get('ardai.instance.add')();
  assert.deepEqual(calls.find((call) => call.name === 'ardai_instance_add').args, { name: 'New Worker', url: 'https://new.invalid', repository: 'example/project', confirm: true });
  mock.inputs.push('peer-token-01234567890123456789012345');
  await mock.commands.get('ardai.instance.token')({ instance: snapshot().instances[0] });
  assert.equal(calls.find((call) => call.name === 'ardai_instance_token').args.id, 'a');
  const before = calls.filter((call) => call.name === 'ardai_console_action').length;
  const oldConnection = app.model.connection;
  mock.vscode.window.showWarningMessage = async () => { app.model.connection = { ...oldConnection, url: 'https://changed.invalid/mcp' }; return 'Fortsetzen'; };
  await mock.commands.get('ardai.task.retry')(b);
  assert.equal(calls.filter((call) => call.name === 'ardai_console_action').length, before);
  assert.ok(mock.messages.some((message) => typeof message === 'string' && message.includes('Verbindung geändert')));
  app.model.connection = oldConnection;
  const manifest = JSON.parse(fs.readFileSync(new URL('../vscode-extension/package.json', import.meta.url)));
  for (const command of manifest.contributes.commands) assert.ok(mock.commands.has(command.command), command.command);
  app.dispose();
});

test('RPC transport authenticates, preserves proxy prefixes, refuses redirects and redacts tokens', async (t) => {
  const requests = [], token = 'private-transport-token';
  const server = http.createServer((req, res) => {
    let data = ''; req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => {
      const rpc = JSON.parse(data); requests.push({ url: req.url, auth: req.headers.authorization, rpc });
      if (rpc.params.name === 'hang') return;
      if (rpc.params.name === 'redirect') { res.writeHead(302, { Location: 'http://other.invalid/mcp' }); res.end(); return; }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: rpc.params.name === 'failure' ? token : JSON.stringify({ ok: true }) }], isError: rpc.params.name === 'failure' } }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const client = new RpcClient(`http://127.0.0.1:${server.address().port}/ardai/`, token);
  assert.deepEqual(await client.call('snapshot'), { ok: true });
  assert.equal(requests[0].url, '/ardai/mcp'); assert.equal(requests[0].auth, 'Bearer ' + token);
  await assert.rejects(client.call('redirect'), /302/);
  await assert.rejects(client.call('failure'), (error) => !error.message.includes(token) && error.message.includes('Token entfernt'));
  const impatient = new RpcClient(client.url, token, { timeoutMs: 50 });
  await assert.rejects(impatient.call('hang'), /nicht automatisch wiederholt/);
  assert.equal(requests.length, 4);
  for (const value of ['file:///tmp/x', 'https://user:password@host/', 'https://host/?t=token']) assert.throws(() => endpoint(value));
});

test('distributed native commands submit with project identity, pause workers and avoid the legacy Git registry', async () => {
  const ctx = context(), mock = vscodeMock(), calls = [], opened = [];
  mock.vscode.env = { openExternal: async (uri) => opened.push(uri) };
  mock.vscode.Uri.parse = (url) => url;
  const data = { ...snapshot(), backend: 'distributed', repository: 'installation:one', projects: [{ projectId: 'project-one', name: 'One' }] };
  data.tasks[0].remoteActions = ['pause'];
  const app = createExtension(mock.vscode, ctx, { setInterval: () => 0, clientFactory: () => ({ call: async (name, args) => {
    calls.push({ name, args }); return name === 'ardai_console_snapshot' ? data : { message: 'saved' };
  } }) });
  await app.model.connect('https://server.invalid/ardai', 'token');
  await mock.commands.get('ardai.refresh')();
  assert.equal(calls.some((c) => c.name === 'ardai_instances_list'), false);
  mock.inputs.push('Small task', 'Acceptance criteria'); mock.warnings.push('Einreichen');
  await mock.commands.get('ardai.task.submit')();
  const submission = calls.find((c) => c.name === 'ardai_installation_submit').args;
  assert.equal(submission.projectId, 'project-one'); assert.equal(submission.title, 'Small task');
  assert.match(submission.taskId, /^[0-9a-f-]{36}$/); assert.notEqual(submission.taskId, submission.submissionId);
  assert.equal(submission.repository, 'installation:one'); assert.equal(submission.confirm, true);
  mock.warnings.push('Pausieren'); await mock.commands.get('ardai.worker.paused')();
  assert.equal(calls.find((c) => c.name === 'ardai_installation_worker_control').args.workerId, 'a');
  const root = app.tasksProvider.getChildren()[0], item = app.tasksProvider.getChildren(root)[0];
  mock.warnings.push('Pausieren'); await mock.commands.get('ardai.task.pause')(item);
  assert.equal(calls.find((c) => c.name === 'ardai_console_action').args.action, 'pause');
  await mock.commands.get('ardai.instance.add')();
  assert.equal(calls.some((c) => c.name === 'ardai_instance_add'), false);
  await mock.commands.get('ardai.openWeb')(); assert.deepEqual(opened, ['https://server.invalid/ardai/']);
  data.projects = []; const before = calls.filter((c) => c.name === 'ardai_installation_submit').length;
  await mock.commands.get('ardai.task.submit')();
  assert.equal(calls.filter((c) => c.name === 'ardai_installation_submit').length, before);
  assert.ok(mock.messages.some((m) => typeof m === 'string' && m.includes('Erstes Projekt')));
  app.dispose();
});

test('VSIX builder includes only the native extension and its entry point', () => {
  const { spawnSync } = require('node:child_process');
  const result = spawnSync('python3', ['vscode-extension/scripts/package.py'], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const verify = spawnSync('python3', ['-c', `
import json
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET
current=json.loads(Path('vscode-extension/package.json').read_text())
with ZipFile(Path('vscode-extension/dist') / ('ardai-control-'+current['version']+'.vsix')) as z:
 assert z.testzip() is None
 package = json.loads(z.read('extension/package.json'))
 assert package['main'].replace('./', 'extension/') in z.namelist()
 assert 'extension/media/ardai.svg' in z.namelist()
 assert 'extension/src/mcp-bridge.cjs' in z.namelist()
 assert 'extension/src/workspace-mcp.cjs' in z.namelist()
 assert len(package['contributes']['views']['ardai']) == 2
 assert not any('token' in n.lower() or '.env' in n for n in z.namelist())
 for n in z.namelist():
  if n.endswith('.cjs'): assert 'createWebview' not in z.read(n).decode()
 ET.fromstring(z.read('extension.vsixmanifest'))
 ET.fromstring(z.read('[Content_Types].xml'))
`], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });
  assert.equal(verify.status, 0, verify.stderr);
});


test('workspace MCP command reuses the connected instance token and optional project without editing agent logins', async () => {
 const ctx=context(),mock=vscodeMock(),configured=[];
 mock.vscode.workspace.isTrusted=true;mock.vscode.workspace.workspaceFolders=[{name:'Other project',uri:{scheme:'file',fsPath:'/some/other-project'}}];
 mock.vscode.window.showQuickPick=async items=>items.find(i=>i.projectId==='project-one')||items[0];
 const data={...snapshot(),backend:'distributed',repository:'installation:one',projects:[{name:'One',projectId:'project-one'}]};
 const app=createExtension(mock.vscode,ctx,{setInterval:()=>0,tokenChanged:()=>{},tokenRemoved:()=>{},clientFactory:()=>({call:async()=>data}),configureWorkspaceMcp:options=>{configured.push(options);return {id:'configured'}}});
 const token='workspace-instance-token-32-characters';await app.model.connect('https://central.invalid',token);
 await mock.commands.get('ardai.mcp.configureWorkspace')();
 assert.equal(configured.length,1);assert.equal(configured[0].token,token);assert.equal(configured[0].url,'https://central.invalid/mcp');assert.equal(configured[0].workspace,'/some/other-project');assert.equal(configured[0].projectId,'project-one');
 mock.vscode.workspace.isTrusted=false;await mock.commands.get('ardai.mcp.configureWorkspace')();assert.equal(configured.length,1);assert.ok(mock.messages.some(m=>typeof m==='string'&&m.includes('vertrauenswürdig')));
 app.dispose();
});
