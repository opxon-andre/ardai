import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import vm from 'node:vm';
import { spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { below, initializeLayout, readJson, writeJson, CONTROL, STATUS } from '../lib/setup-files.mjs';
import { mergeComposeEnv, parseComposeEnv } from '../lib/setup-compose.mjs';
import { parseEnv } from 'node:util';
import { configuredSetupProject } from '../lib/setup-detection.mjs';
import { SetupEngine } from '../lib/setup-engine.mjs';
import { startSetup } from '../lib/setup-server.mjs';
import { SETUP_HTML } from '../lib/setup-ui.mjs';
import { applyManagedEnvironment, loadManagedEnvironment } from '../lib/setup-managed.mjs';
import { safeToPause } from '../docker/runtime.mjs';
const exec = promisify(execFile);
const commands = [];
async function freePort() { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const port = s.address().port; await new Promise((r) => s.close(r)); return port; }
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-setup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  initializeLayout(root);
  const git = (...args) => { const r = spawnSync('git', args, { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  const source = below(root, 'workspace/upstream.git');
  git('init', '--bare', '-b', 'main', source);
  const seed = below(root, 'workspace/seed');
  git('init', '-b', 'main', seed); git('-C', seed, 'config', 'user.name', 'Test'); git('-C', seed, 'config', 'user.email', 'test@example.invalid'); git('-C', seed, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(seed, 'app.txt'), 'test'); git('-C', seed, 'add', '.'); git('-C', seed, 'commit', '-m', 'test'); git('-C', seed, 'remote', 'add', 'origin', source); git('-C', seed, 'push', '-u', 'origin', 'main');
  const env = { ...process.env }; delete env.ORCHESTRATOR_CONFIG; delete env.ARDAI_DOTENV_KEYS; delete env.ARDAI_FILE_SECRET_NAMES;
  const run = async (command, args, options) => { commands.push([command, ...args]); if (['codex', 'claude'].includes(command)) return args.includes('status') ? '{"loggedIn":true}' : 'test CLI'; return (await exec(command, args, options)).stdout; };
  const settings = { mode: 'worker', projectRelative: 'workspace/project', worktreesRelative: 'workspace/worktrees', secretsRelative: 'secrets/setup', repoUrl: 'workspace/upstream.git', branch: 'main', instanceId: 'test-worker', gitName: 'Test', gitEmail: 'test@example.invalid', gitUsername: 'git', uiPort: await freePort(), uiHost: '127.0.0.1', agents: [], jiraEnabled: false };
  const engine = new SetupEngine({ root, env, run, fetchImpl: async () => new Response('{}', { status: 200 }) });
  return { root, engine, settings, env, run };
}

test('Compose env update preserves unrelated configuration, comments and multiline values and replaces duplicate managed keys', () => {
  const original = "# Custom deployment\nCUSTOM='keep $literal'\nCERT=\"first\nsecond\"\nARDAI_UI_PORT=1234\nARDAI_UI_PORT=2345\nCODEX_API_KEY='old\nsecret'\n";
  const updated = mergeComposeEnv(original, { ARDAI_UI_PORT: '4710', CODEX_API_KEY: '', GIT_AUTHOR_NAME: "O'Brien $team" });
  assert.match(updated, /# Custom deployment/);
  assert.match(updated, /CUSTOM='keep \$literal'/);
  assert.match(updated, /CERT="first\nsecond"/);
  assert.equal(updated.match(/^ARDAI_UI_PORT=/gm).length, 1);
  assert.equal(parseComposeEnv(updated).ARDAI_UI_PORT, '4710');
  assert.equal(parseComposeEnv(updated).GIT_AUTHOR_NAME, "O'Brien $team");
  assert.doesNotMatch(updated, /old|secret'/);
  assert.match(updated, /GIT_AUTHOR_NAME='O\\'Brien \$team'/);
});

test('setup detection requires the actual project config and ignores retained secrets, snapshots and parent configs', async (t) => {
  const { root, engine, settings } = await fixture(t);
  await engine.project(settings); await engine.save(settings);
  const project = below(root, 'workspace/project');
  assert.equal(configuredSetupProject(project, {}), true);
  fs.mkdirSync(path.join(project, 'nested'));
  assert.equal(configuredSetupProject(path.join(project, 'nested'), {}), false, 'parent marker is not this project');
  writeJson(root, `${CONTROL}/installation.json`, engine.candidate);
  fs.rmSync(project, { recursive: true, force: true });
  assert.equal(configuredSetupProject(project, {}), false);
  fs.mkdirSync(project);
  assert.equal(configuredSetupProject(project, {}), false, 'empty recreated project is not configured');
  assert.ok(fs.existsSync(below(root, 'secrets/setup/ui_token')));
  assert.ok(fs.existsSync(below(root, `${CONTROL}/installation.json`)));
});

test('setup paths stay below their roots and reject symlinks, traversal and overlapping worktrees', async (t) => {
  const { root, engine, settings } = await fixture(t);
  for (const input of ['../outside', '/tmp/outside', 'workspace/../../secrets', 'workspace/./project', 'workspace\\project']) assert.throws(() => below(root, input));
  fs.symlinkSync(os.tmpdir(), below(root, 'workspace/link'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => below(root, 'workspace/link/file'), /Links/);
  assert.throws(() => engine.settings({ ...settings, worktreesRelative: 'workspace/project/nested' }), /getrennte/);
  assert.throws(() => engine.settings({ ...settings, secretsRelative: 'workspace/secrets' }), /secrets/);
  assert.throws(() => engine.settings({ ...settings, mode: 'central', agents: [{ kind: 'codex', auth: 'login' }] }), /keine Coding/);
});

test('setup writes actual config and secret files but does not publish installation until validated and activated', async (t) => {
  const { root, engine, settings } = await fixture(t);
  await engine.project(settings);
  const secret = 'fake-private-openai-key';
  const composeEnv = below(root, '.env');
  fs.writeFileSync(composeEnv, 'ARDAI_ROOT=existing-compose-value\n');
  const saved = await engine.save({ ...settings, agents: [{ kind: 'codex', auth: 'api' }], codexKey: secret });
  assert.ok(saved.files.includes(below(root, 'workspace/project/.ardai/.ardai.env')));
  assert.equal(fs.readFileSync(composeEnv, 'utf8'), 'ARDAI_ROOT=existing-compose-value\n');
  const config = readJson(below(root, 'workspace/project/.ardai/ardai.config.json'));
  assert.equal(config.agents.codex.enabled, true); assert.equal(config.agents.codex2.enabled, false);
  assert.equal(config.source.enabled, false);
  for (const name of ['ardai.config.json', '.ardai.env', '.gitignore', '.orchestrator']) assert.equal(fs.existsSync(below(root, 'workspace/project/' + name)), false, 'no new ardai files at clone root: ' + name);
  const control = JSON.stringify(engine.publicState()) + fs.readFileSync(below(root, `${CONTROL}/candidate.json`), 'utf8') + fs.readFileSync(below(root, 'workspace/project/.ardai/.ardai.env'), 'utf8');
  assert.equal(control.includes(secret), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(below(root, 'secrets/setup/codex_api_key')).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(below(root, `${CONTROL}/installation.json`)), false);
  assert.throws(() => engine.activate(), /Prüfungen/);
  const result = await engine.check(); assert.equal(result.validated, true, JSON.stringify(result));
  fs.appendFileSync(below(root, 'secrets/setup/codex_api_key'), 'changed');
  assert.throws(() => engine.activate(), /geändert/);
  await engine.check();
  engine.activate();
  const effective = parseEnv(fs.readFileSync(composeEnv, 'utf8'));
  assert.equal(effective.ARDAI_ROOT, root);
  assert.equal(effective.ARDAI_UI_PORT, String(settings.uiPort));
  assert.equal(effective.ARDAI_SETUP_REVISION, engine.candidate.revision);
  assert.equal(effective.CODEX_API_KEY, '');
  assert.equal(effective.CODEX_API_KEY_FILE, below(root, 'secrets/setup/codex_api_key'));
  assert.equal(fs.readFileSync(composeEnv, 'utf8').includes(secret), false);
  assert.equal(readJson(below(root, `${CONTROL}/request.json`)).action, 'start');
  assert.equal(readJson(below(root, `${CONTROL}/installation.json`)).env.ARDAI_UI_PORT, String(settings.uiPort));
});

test('failed Jira/API checks block activation and edited files require revalidation', async (t) => {
  const { root, engine, settings } = await fixture(t);
  await engine.project(settings);
  await engine.save({ ...settings, jiraEnabled: true, jiraUrl: 'https://jira.invalid', jiraEmail: 'user@example.invalid', jiraToken: 'private-jira-token' });
  engine.fetchImpl = async () => new Response('{}', { status: 401 });
  assert.equal((await engine.check()).validated, false);
  assert.throws(() => engine.activate({ acknowledgeWarnings: true }), /Prüfungen/);
  engine.fetchImpl = async () => new Response('{}', { status: 200 });
  assert.equal((await engine.check()).validated, true);
  assert.throws(() => engine.activate(), /Hinweise/);
  fs.appendFileSync(below(root, 'workspace/project/.ardai/.ardai.env'), '\n# edit\n');
  assert.throws(() => engine.activate({ acknowledgeWarnings: true }), /geändert/);
});

test('central mode skips coding and Jira checks, uses port 4710 by default and creates no worker initialization', async (t) => {
  const { root, engine, settings } = await fixture(t);
  const central = { ...settings, mode: 'central', uiPort: undefined, agents: [], jiraEnabled: true, initializeWorker: true };
  const s = engine.settings(central);
  assert.equal(engine.settings({ ...central, uiHost: undefined }).uiHost, '0.0.0.0');
  assert.equal(engine.settings({ ...central, uiHost: '127.0.0.1' }).uiHost, '127.0.0.1');
  assert.equal(s.uiPort, 4710); assert.equal(s.jiraEnabled, false); assert.equal(s.initializeWorker, false);
  assert.equal(engine.settings({ ...central, publicUrl: 'https://ardai.example.test', allowedHosts: '' }).allowedHosts, 'ardai.example.test');
  assert.equal(engine.settings({ ...central, publicUrl: 'https://ardai.example.test', allowedHosts: '192.168.178.4' }).allowedHosts, '192.168.178.4,ardai.example.test');
  const defaults = engine.settings({ ...central, projectRelative: 'workspace/custom', worktreesRelative: 'workspace/custom-worktrees' });
  assert.equal(defaults.projectRelative, 'workspace/project'); assert.equal(defaults.worktreesRelative, 'workspace/worktrees');
  // Use a random free port in integration to avoid existing local services.
  central.uiPort = settings.uiPort;
  await engine.project(central); await engine.save(central);
  assert.equal(fs.existsSync(below(root, 'workspace/worktrees')), false, 'central setup does not create agent worktrees');
  const before = commands.length;
  const result = await engine.check();
  assert.equal(result.validated, true, JSON.stringify(result));
  assert.equal(commands.slice(before).some(([command]) => ['codex', 'claude', process.execPath].includes(command)), false);
});

test('repeated setup backs up files privately, respects active runtimes and keeps agent aliases explicit', async (t) => {
  const { root, engine, settings } = await fixture(t);
  await engine.project(settings); await engine.save(settings);
  await engine.save({ ...settings, agents: [{ kind: 'claude', auth: 'login' }, { kind: 'codex', auth: 'login' }, { kind: 'codex', auth: 'login' }] });
  const cfg = readJson(below(root, 'workspace/project/.ardai/ardai.config.json'));
  assert.deepEqual(Object.keys(cfg.agents).filter((name) => cfg.agents[name].enabled).sort(), ['claude', 'codex', 'codex2']);
  assert.ok(fs.readdirSync(below(root, '.ardai-setup/private/backups')).length);
  assert.equal(fs.existsSync(below(root, `${CONTROL}/backups`)), false);
  await assert.rejects(engine.save({ ...settings, repoUrl: 'workspace/another.git' }), /Projektklon/);
  writeJson(root, `${STATUS}/runtime.json`, { state: 'busy' }, { backup: false });
  await assert.rejects(engine.save(settings), /noch aktiv/);
});


test('setup refuses a separately running legacy project until its own runtime confirms a safe pause', async (t) => {
  const { root, engine, settings } = await fixture(t);
  await engine.project(settings); await engine.save(settings);
  const runtimeDir = below(root, 'workspace/project/.ardai/.orchestrator');
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.writeFileSync(path.join(runtimeDir, 'run.lock'), '99999999');
  await assert.rejects(engine.save(settings), /Runner/);
  writeJson(root, `${STATUS}/runtime.json`, { state: 'setup', projectDir: below(root, 'workspace/another') }, { backup: false });
  await assert.rejects(engine.save(settings), /Runner/);
  writeJson(root, `${STATUS}/runtime.json`, { state: 'setup', projectDir: below(root, 'workspace/project') }, { backup: false });
  await engine.save(settings);
});

test('setup migrates a dormant legacy clone before writing the new configuration without losing tasks', async (t) => {
  const { root, engine, settings } = await fixture(t);
  await engine.project(settings);
  fs.writeFileSync(below(root, 'workspace/project/ardai.config.json'), JSON.stringify({ schemaVersion: 2 }));
  fs.mkdirSync(below(root, 'workspace/project/.orchestrator'));
  fs.writeFileSync(below(root, 'workspace/project/.orchestrator/state.json'), JSON.stringify({ schemaVersion: 2, tasks: [{ id: 'OLD-1', status: 'interrupted' }] }));
  await engine.save(settings);
  assert.equal(fs.existsSync(below(root, 'workspace/project/ardai.config.json')), false);
  assert.equal(readJson(below(root, 'workspace/project/.ardai/.orchestrator/state.json')).tasks[0].id, 'OLD-1');
  assert.ok(fs.existsSync(below(root, 'workspace/project/.ardai/ardai.config.json')));
});

test('managed environment uses selected file secrets and changes default cwd without touching worktree cwd', async () => {
  const env = { CODEX_API_KEY: 'old', ANTHROPIC_API_KEY_FILE: 'oldfile', ARDAI_UI_PORT: '9999' };
  applyManagedEnvironment({ env: { ARDAI_UI_PORT: '4710', CODEX_API_KEY_FILE: '/run/secrets/key' } }, env);
  assert.equal(env.CODEX_API_KEY, undefined); assert.equal(env.ANTHROPIC_API_KEY_FILE, undefined); assert.equal(env.ARDAI_UI_PORT, '4710');
  const current = { ARDAI_SETUP_REVISION: 'saved-revision', ARDAI_UI_PORT: '4810' };
  applyManagedEnvironment({ revision: 'saved-revision', env: { ARDAI_UI_PORT: '4710' } }, current);
  assert.equal(current.ARDAI_UI_PORT, '4810', 'manual Compose changes override the old handoff snapshot');
  let cwd;
  loadManagedEnvironment({ env: { ARDAI_SETUP_CONTROL: '/nonexistent-control', ARDAI_PROJECT_DIR: '/project' }, cwd: '/', chdir: (dir) => { cwd = dir; } });
  assert.equal(cwd, '/project');
});

test('runtime refuses to pause a live runner', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-pause-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'state.json'); fs.writeFileSync(stateFile, JSON.stringify({ tasks: [] }));
  fs.writeFileSync(path.join(dir, 'run.lock'), String(process.pid));
  assert.equal(safeToPause({ runtimeDir: dir, stateFile }), false);
  fs.rmSync(path.join(dir, 'run.lock')); assert.equal(safeToPause({ runtimeDir: dir, stateFile }), true);
});

test('setup HTTP listens on all interfaces, accepts arbitrary hosts, requires a token and checks Origin', async (t) => {
  const { root, engine } = await fixture(t);
  const wizard = await startSetup({ root, engine, env: { ARDAI_SETUP_HOST: '127.0.0.1', ARDAI_SETUP_ALLOWED_HOSTS: 'old.invalid' }, port: 0, log() {} });
  assert.equal(wizard.server.address().address, '0.0.0.0');
  t.after(() => { wizard.server.closeAllConnections(); wizard.server.close(); });
  const base = `http://127.0.0.1:${wizard.port}`;
  assert.equal((await fetch(base + '/api/state')).status, 401);
  const headers = { Authorization: 'Bearer ' + wizard.token, 'Content-Type': 'application/json' };
  assert.equal((await fetch(base + '/api/state', { headers: { ...headers, Origin: 'https://attacker.invalid' } })).status, 403);
  const requestHost = (host, authorized = true) => new Promise((resolve, reject) => {
    const req = http.get(base + '/api/state', { headers: { ...(authorized ? headers : {}), Host: host } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
  });
  for (const host of ['192.168.178.50:' + wizard.port, 'my-server:' + wizard.port, 'setup.example.com']) assert.equal(await requestHost(host), 200);
  assert.equal(await requestHost('my-server:' + wizard.port, false), 401);
  const state = await (await fetch(base + '/api/state', { headers })).json();
  assert.equal(JSON.stringify(state).includes(wizard.token), false);
  assert.equal(fs.existsSync(below(root, `${CONTROL}/access-token`)), false);
  assert.equal(fs.readFileSync(below(root, '.ardai-setup/private/access-token'), 'utf8'), wizard.token);
  const response = await fetch(base + '/?t=' + wizard.token, { redirect: 'manual' });
  assert.equal(response.status, 303); assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
});

test('setup UI script parses and displays separate install/project steps and a real 15-second countdown', () => {
  new vm.Script(SETUP_HTML.match(/<script>([\s\S]*)<\/script>/)[1]);
  assert.match(SETUP_HTML, /1 · Installation/); assert.match(SETUP_HTML, /2 · Projekt/);
  assert.match(SETUP_HTML, /var left=15/); assert.match(SETUP_HTML, /window.location.replace/);
  assert.doesNotMatch(SETUP_HTML, /localStorage|sessionStorage/);
});
