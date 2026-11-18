import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { createProject } from '../lib/distributed/projects.mjs';
import { ProjectSetup } from '../lib/distributed/project-setup.mjs';
import { ProjectExecutor } from '../lib/distributed/executor.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';

const definition = { name: 'Example', repository: { url: 'https://example.org/team/repo.git', baseBranch: 'main', integrationBranch: 'integration' } };
const options = { agents: ['codex', 'claude'], useGitSecret: true, useJiraSecrets: true, gitAuthorName: 'Example User', gitAuthorEmail: 'example@example.org', cloneRepository: true };
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
function fixture(t) {
  const root = fs.mkdtempSync('/tmp/ardai-project-setup-'), store = new InstallationStore(path.join(root, 'installation'));
  initializeWorker(store); const project = createProject(store, definition);
  const secrets = path.join(root, 'existing-secrets'); fs.mkdirSync(secrets);
  for (const [name, value] of Object.entries({ git_token: 'existing-git-token', jira_email: 'user@example.org', jira_token: 'existing-jira-token' })) fs.writeFileSync(path.join(secrets, name), value, { mode: 0o600 });
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, store, project, env: { ARDAI_SECRETS_PATH: secrets, ARDAI_CONTAINER: '1' } };
}
function existingClone(root, projectId) {
  const clone = path.join(root, 'workspace', projectId, 'clone'); fs.mkdirSync(clone, { recursive: true });
  git('init', '-q', clone); git('-C', clone, 'remote', 'add', 'origin', definition.repository.url);
  return clone;
}

test('local wizard clones only on explicit request, reuses selected references, isolates agents and survives retries', async (t) => {
  const { root, store, project, env } = fixture(t), source = path.join(root, 'source');
  git('init', '-q', '-b', 'main', source); fs.writeFileSync(path.join(source, 'README.md'), 'example\n');
  git('-C', source, 'add', '.'); git('-C', source, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'Initial');
  let calls = 0;
  const setup = new ProjectSetup(store, env, { runGit: async (command, args, settings) => {
    calls++; assert.equal(command, 'git'); assert.equal(args.at(-2), definition.repository.url);
    assert.equal(settings.env.ARDAI_GIT_TOKEN_FILE, path.join(env.ARDAI_SECRETS_PATH, 'git_token'));
    assert.equal(settings.env.ARDAI_JIRA_TOKEN_FILE, undefined);
    assert.equal(settings.env.ARDAI_UI_TOKEN, undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    git('clone', '-q', source, args.at(-1));
    git('-C', args.at(-1), 'remote', 'set-url', 'origin', definition.repository.url);
  } });
  const [first, retry] = await Promise.all([setup.prepare(project.projectId, options), setup.prepare(project.projectId, options)]);
  assert.deepEqual(first, retry); assert.equal(calls, 1);
  assert.deepEqual(await setup.prepare(project.projectId, options), first, 'lost success response is repeatable');
  const localEnv = JSON.parse(fs.readFileSync(first.secretsFile));
  assert.equal(localEnv.ARDAI_GIT_TOKEN_FILE, 'git_token');
  assert.equal(localEnv.ARDAI_JIRA_TOKEN_FILE, 'jira_token');
  assert.doesNotMatch(fs.readFileSync(first.secretsFile, 'utf8'), /existing-git-token|existing-jira-token/);
  assert.equal(fs.statSync(first.secretsFile).mode & 0o777, 0o600);
  const snapshot = setup.status().projects[0];
  assert.equal(snapshot.configurationReady, true);
  assert.deepEqual(snapshot.agents.map((a) => a.ready), [false, false]);
  assert.match(snapshot.login[0], /--entrypoint codex worker login --device-auth/);
  assert.ok(fs.existsSync(path.join(store.root, 'agent-environments', project.projectId, 'claude/.claude')));
  fs.writeFileSync(path.join(store.root, 'agent-environments', project.projectId, 'codex/.codex/auth.json'), '{}');
  assert.equal(setup.status().projects[0].agents.find((a) => a.name === 'codex').ready, true);
  assert.equal(calls, 1, 'status refresh never clones or queries providers');
  assert.doesNotMatch(JSON.stringify(setup.status()), /existing-git-token|existing-jira-token/);
  await assert.rejects(setup.prepare(project.projectId, { ...options, gitAuthorName: 'Changed' }), /bereits zugeordnet/);
});

test('missing clone requires explicit consent; failed clone retains files and never commits a binding', async (t) => {
  const { store, project, env } = fixture(t); let calls = 0;
  const setup = new ProjectSetup(store, env, { runGit: async (_command, args) => {
    calls++; fs.mkdirSync(args.at(-1)); fs.writeFileSync(path.join(args.at(-1), 'keep.txt'), 'unpublished work');
    throw new Error('provider error with sensitive details');
  } });
  await assert.rejects(setup.prepare(project.projectId, { ...options, cloneRepository: false }), /ausdrücklich/);
  assert.equal(calls, 0);
  await assert.rejects(setup.prepare(project.projectId, options), /Git-Klon fehlgeschlagen/);
  assert.equal(store.get('project-binding', project.projectId), null);
  assert.equal(fs.readFileSync(path.join(store.root, 'workspace', project.projectId, 'clone/keep.txt'), 'utf8'), 'unpublished work');
  assert.equal(setup.status().projects[0].state, 'needs_attention');
});

test('two wizard projects keep selected secrets, paths and agent authentication separate', async (t) => {
  const { store, project, env } = fixture(t), other = createProject(store, definition);
  const setup = new ProjectSetup(store, env);
  for (const p of [project, other]) existingClone(store.root, p.projectId);
  const a = await setup.prepare(project.projectId, { ...options, cloneRepository: false });
  const b = await setup.prepare(other.projectId, { ...options, cloneRepository: false, useGitSecret: false, useJiraSecrets: false });
  assert.notEqual(a.clone, b.clone); assert.notEqual(a.worktrees, b.worktrees);
  assert.notEqual(a.secretsFile, b.secretsFile); assert.notEqual(a.agentConfigFile, b.agentConfigFile);
  assert.equal(JSON.parse(fs.readFileSync(a.secretsFile)).ARDAI_GIT_TOKEN_FILE, 'git_token');
  assert.equal(JSON.parse(fs.readFileSync(b.secretsFile)).ARDAI_GIT_TOKEN_FILE, undefined);
  const previous = process.env.ANTHROPIC_AUTH_TOKEN;
  try {
    process.env.ANTHROPIC_AUTH_TOKEN = 'host-session-must-stay-local';
    const executor = new ProjectExecutor(store);
    const c = executor.configuration(other.projectId);
    assert.equal(c.env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(executor.agentReady(other.projectId, 'claude', c), false);
  } finally {
    if (previous === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN; else process.env.ANTHROPIC_AUTH_TOKEN = previous;
  }
  fs.writeFileSync(path.join(store.root, 'agent-environments', project.projectId, 'codex/.codex/auth.json'), '{}');
  const projects = setup.status().projects;
  assert.equal(projects.find((p) => p.projectId === project.projectId).agents.find((a) => a.name === 'codex').ready, true);
  assert.equal(projects.find((p) => p.projectId === other.projectId).agents.find((a) => a.name === 'codex').ready, false);
  store.put('execution', 'old-run', { projectId: project.projectId, state: 'handoff_pending' });
  assert.throws(() => setup.bind(project.projectId, { ...a, secretsFile: b.secretsFile }), /Klärung vorhandener Ausführungen/);
  const untouched = store.get('project-binding', project.projectId);
  assert.equal(untouched.secretsFile, a.secretsFile);
});

test('local wizard rejects symlink escapes, missing selected secrets and central filesystem claims', async (t) => {
  const { root, store, project, env } = fixture(t);
  const setup = new ProjectSetup(store, env);
  await assert.rejects(setup.prepare(project.projectId, { ...options, agents: ['shell-command'] }), /Codex/);
  fs.unlinkSync(path.join(env.ARDAI_SECRETS_PATH, 'git_token'));
  await assert.rejects(setup.prepare(project.projectId, options), /nicht verfügbar/);
  fs.symlinkSync(root, path.join(store.root, 'workspace'));
  await assert.rejects(setup.prepare(project.projectId, { ...options, useGitSecret: false }), /Symbolische Links/);
  store.put('installation', 'self', { role: 'central', installationId: 'central' });
  assert.throws(() => setup.prepare(project.projectId, options), /Worker erforderlich/);
  assert.equal(setup.status(), null);
});

test('worker HTTP API binds an existing local clone and does not expose secret contents', async (t) => {
  const { root, store, project, env } = fixture(t), clone = existingClone(store.root, project.projectId);
  const agents = path.join(root, 'agents.json'); fs.writeFileSync(agents, JSON.stringify({ agents: { codex: { kind: 'codex', command: 'codex' } } }));
  const service = await serveInstallation(store, { host: '127.0.0.1', port: 0, env, log: () => {} });
  t.after(async () => { await service.close(); });
  const token = store.get('private', 'ui-token').value;
  const body = JSON.stringify({ projectId: project.projectId, binding: { clone, worktrees: path.join(root, 'worktrees'), agentConfigFile: agents } });
  const url = new URL('/api/distributed-project-bind', service.url);
  assert.equal((await fetch(url, { method: 'POST', body })).status, 403);
  const response = await fetch(url, { method: 'POST', body, headers: { 'X-Orchestrator-Token': token } });
  assert.equal(response.status, 200); assert.equal((await response.json()).ok, true);
  const status = await fetch(new URL('/api/distributed', service.url), { headers: { 'X-Orchestrator-Token': token } }).then((r) => r.json());
  assert.equal(status.localSetup.projects[0].binding.clone, clone);
  assert.doesNotMatch(JSON.stringify(status), /existing-git-token|existing-jira-token/);
});

test('delivered setup form requires explicit selections and refresh preserves edited local paths', async (t) => {
  const { store, project, env } = fixture(t);
  const service = await serveInstallation(store, { host: '127.0.0.1', port: 0, env, log: () => {} });
  t.after(async () => { await service.close(); });
  const html = await fetch(service.url).then((r) => r.text()), status = service.status();
  class Element {
    constructor() { this.value = ''; this.children = []; this.checked = false; }
    append(child) { this.children.push(child); } replaceChildren() { this.children = []; }
    showModal() {} reset() {}
  }
  const ids = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map((m) => [m[1], new Element()]));
  let posted, refresh;
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: (id) => ids[id] || null, createElement: () => new Element() },
    localStorage: { getItem: () => null }, setInterval: (fn) => { refresh = fn; },
    fetch: async (_url, init) => {
      if (init.method === 'POST') posted = JSON.parse(init.body);
      return { ok: true, json: async () => init.method === 'POST' ? { message: 'Gespeichert' } : status };
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ids['setup-project'].value, ''); assert.equal(posted, undefined);
  ids['setup-project'].value = project.projectId; ids['setup-project'].onchange();
  ids['setup-author'].value = options.gitAuthorName; ids['setup-email'].value = options.gitAuthorEmail;
  ids['setup-codex'].checked = true; ids['setup-git'].checked = true;
  await ids['setup-prepare'].onsubmit({ preventDefault() {} });
  assert.equal(posted.projectId, project.projectId);
  assert.equal(posted.options.cloneRepository, false, 'network cloning is not implicitly selected');
  assert.equal(posted.options.useGitSecret, true); assert.equal(posted.options.useJiraSecrets, false);
  assert.deepEqual(posted.options.agents, ['codex']);
  status.localSetup.projects[0].binding = { clone: '/existing/clone', worktrees: '/existing/worktrees' };
  ids['setup-project'].onchange(); assert.equal(ids['setup-bind-clone'].value, '/existing/clone');
  ids['setup-bind-clone'].value = '/edited/path'; await refresh();
  assert.equal(ids['setup-bind-clone'].value, '/edited/path', 'polling does not overwrite a form edit');
  ids['setup-project'].value = ''; ids['setup-project'].onchange();
  assert.equal(ids['setup-bind-clone'].value, '', 'another selection does not inherit the old binding');
});
