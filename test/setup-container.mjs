// Explicit integration: node test/setup-container.mjs [local-image]
// Creates only a dedicated Compose project and private temporary fixtures.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fs.mkdtempSync(new URL('.setup-container-', import.meta.url));
const project = `ardai-setup-test-${process.pid}-${Date.now()}`;
const image = process.argv[2] || 'ardai:setup-test';
const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const port = async () => { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; };
const setupPort = await port(), uiPort = await port();
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ARDAI_|ORCHESTRATOR_|CODEX_|CLAUDE_|ANTHROPIC_|GIT_)/.test(key)));
const envFile = path.join(root, 'compose.env');
const useSource = process.argv.includes('--source');
fs.writeFileSync(envFile, `ARDAI_ROOT=${root}\nARDAI_IMAGE=${image}\nARDAI_UID=${process.getuid?.() || 1000}\nARDAI_GID=${process.getgid?.() || 1000}\nARDAI_SETUP_PORT=${setupPort}\nARDAI_COMPOSE_DIR=${root}\nARDAI_SETUP_ENV_NAME=compose.env\n`);
const command = (cmd, args, options = {}) => { const result = spawnSync(cmd, args, { env, encoding: 'utf8', timeout: 120000, ...options }); assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message); return result.stdout.trim(); };
const composeArgs = ['compose', '--env-file', envFile, '-f', path.join(repoRoot, 'compose.example.yaml'), '-p', project];
if (useSource) {
  const volumes = ['lib', 'docker', 'orchestrator.mjs', 'AGENT_PROTOCOL.md'].map((name) => ({ type: 'bind', source: path.join(repoRoot, name), target: '/opt/ardai/' + name, read_only: true, bind: { create_host_path: false } }));
  const override = path.join(root, 'source-override.json');
  fs.writeFileSync(override, JSON.stringify({ services: Object.fromEntries(['ardai', 'ardai-setup', 'setup'].map((name) => [name, { volumes }])) }));
  composeArgs.push('-f', override);
}
const compose = (...args) => command('docker', [...composeArgs, ...args]);
const base = `http://127.0.0.1:${setupPort}`;
async function until(fn, message) { const deadline = Date.now() + 40000; while (Date.now() < deadline) { try { if (await fn()) return; } catch { /* not ready */ } await new Promise((r) => setTimeout(r, 150)); } throw new Error(message + '\n' + compose('logs', '--tail', '35')); }
let started = false;
try {
  const layout = JSON.parse(compose('--profile', 'setup', 'config', '--format', 'json'));
  assert.equal(layout.services['ardai-setup'].volumes.find((v) => v.target === '/run/ardai-compose').source, root, 'setup must never edit the developer Compose env');
  // Reproduce a genuinely fresh installation: only ARDAI_ROOT exists.
  // Container creation must work before the setup process can initialize it.
  for (const relative of ['workspace', 'secrets', '.ardai-setup']) assert.equal(fs.existsSync(path.join(root, relative)), false);
  started = true; compose('create', '--pull', 'never', 'ardai');
  started = true; compose('up', '-d', '--pull', 'never', 'ardai');
  await until(async () => (await fetch(base + '/healthz')).ok, 'Setup did not start');
  const token = fs.readFileSync(path.join(root, '.ardai-setup/private/access-token'), 'utf8');
  const api = async (name, body) => { const r = await fetch(base + '/api/' + name, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); const value = await r.json(); assert.equal(r.status, 200, JSON.stringify(value)); return value; };
  await until(async () => (await api('state')).runtime.state === 'setup', 'Runtime did not enter setup');
  assert.equal(compose('exec', '-T', 'ardai', 'sh', '-c', 'test ! -f /run/ardai-setup/installation.json && echo waiting'), 'waiting');
  for (const relative of ['workspace', 'secrets/home', '.ardai-setup/control', '.ardai-setup/status']) assert.ok(fs.statSync(path.join(root, relative)).isDirectory(), relative);
  command('git', ['init', '--bare', '-b', 'main', path.join(root, 'workspace/upstream.git')]);
  const seed = path.join(root, 'workspace/seed');
  command('git', ['init', '-b', 'main', seed]);
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) command('git', ['-C', seed, 'config', key, value]);
  fs.writeFileSync(path.join(seed, 'app.txt'), 'test'); command('git', ['-C', seed, 'add', '.']); command('git', ['-C', seed, 'commit', '-m', 'fixture']); command('git', ['-C', seed, 'remote', 'add', 'origin', path.join(root, 'workspace/upstream.git')]); command('git', ['-C', seed, 'push', '-u', 'origin', 'main']);
  const settings = { mode: 'central', projectRelative: 'workspace/project', worktreesRelative: 'workspace/worktrees', secretsRelative: 'secrets/setup', repoUrl: 'workspace/upstream.git', instanceId: 'setup-test-hub', branch: 'main', gitName: 'Test', gitEmail: 'test@example.invalid', uiPort, agents: [], jiraEnabled: false };
  await api('project', settings); await api('save', settings);
  const check = await api('check', {}); assert.equal(check.validated, true, JSON.stringify(check));
  assert.equal((await api('start', {})).seconds, 15);
  assert.match(fs.readFileSync(envFile, 'utf8'), /ARDAI_UI_HOST='0.0.0.0'/);
  assert.match(fs.readFileSync(envFile, 'utf8'), new RegExp("ARDAI_UI_PORT='" + uiPort + "'"));
  await until(async () => (await api('state')).runtime.state === 'ready', 'Runtime did not become ready');
  const finish = await api('finish', {});
  const assertNetwork = () => compose('exec', '-T', 'ardai', 'node', '--input-type=module', '-e', "import os from 'node:os';const ip=Object.values(os.networkInterfaces()).flat().find(e=>e&&!e.internal&&e.family==='IPv4')?.address;if(!ip)throw Error('No network interface');const url=new URL(process.argv[1]);url.hostname=ip;const response=await fetch(url);if(!response.ok)throw Error('Network access: '+response.status);", finish.url);
  assertNetwork();
  assert.equal(new URL(finish.url).port, String(uiPort));
  assert.equal((await fetch(finish.url)).status, 200);
  const metadata = path.join(root, '.ardai-setup/control/installation.json');
  assert.equal(JSON.parse(fs.readFileSync(metadata)).settings.mode, 'central');
  compose('exec', '-T', 'ardai', 'node', '-e', "const fs=require('node:fs'); let denied=0;for(const f of ['/run/secrets/forbidden','/run/ardai-setup/forbidden']){try{fs.writeFileSync(f,'x')}catch{denied++}}if(denied!==2)process.exit(1)");
  await until(async () => { try { await fetch(base + '/healthz'); return false; } catch { return true; } }, 'Setup did not shut down');
  compose('restart', 'ardai');
  await until(async () => (await fetch(finish.url)).ok, 'Configured runtime did not restart directly');
  assertNetwork();
  // Recreate with the saved Compose .env, then verify manual changes win over the handoff snapshot.
  const changedPort = await port();
  fs.writeFileSync(envFile, fs.readFileSync(envFile, 'utf8').replace(/^ARDAI_UI_PORT=.*$/m, "ARDAI_UI_PORT='" + changedPort + "'"));
  compose('up', '-d', '--no-deps', '--force-recreate', '--pull', 'never', 'ardai');
  const changedUrl = new URL(finish.url); changedUrl.port = String(changedPort); finish.url = changedUrl.href;
  await until(async () => (await fetch(finish.url)).ok, 'Recreated runtime ignored the Compose env');
  assertNetwork();
  // A live PID in the isolated container represents an active runner lock.
  const lock = path.join(root, 'workspace/project/.ardai/.orchestrator/run.lock');
  compose('exec', '-T', 'ardai', 'node', '-e', "require('node:fs').writeFileSync(process.argv[1],'1')", lock);
  // An explicit profile reopens the wizard without restarting the container or killing agents.
  const runtimeContainer = compose('ps', '-q', 'ardai');
  compose('--profile', 'setup', 'up', '-d', '--pull', 'never', 'setup');
  await until(async () => (await fetch(base + '/healthz')).ok, 'Forced setup did not reopen');
  assert.equal(compose('ps', '-q', 'ardai'), runtimeContainer);
  const statusFile = path.join(root, '.ardai-setup/status/runtime.json');
  await until(() => JSON.parse(fs.readFileSync(statusFile)).state === 'busy', 'Setup did not respect the active runner');
  assert.equal((await fetch(finish.url)).status, 200);
  compose('exec', '-T', 'ardai', 'node', '-e', "require('node:fs').unlinkSync(process.argv[1])", lock);
  await until(() => JSON.parse(fs.readFileSync(statusFile)).state === 'setup', 'Runtime did not pause after the runner ended');
  // Reset with credentials retained: stale hidden setup metadata must not hide the wizard.
  const preservedSecret = fs.readFileSync(path.join(root, 'secrets/setup/ui_token'), 'utf8');
  compose('--profile', 'setup', 'down', '--remove-orphans');
  fs.rmSync(path.join(root, 'workspace'), { recursive: true, force: true });
  compose('up', '-d', '--pull', 'never', 'ardai');
  await until(async () => (await fetch(base + '/healthz')).ok, 'Retained setup metadata hid the wizard after workspace reset');
  assert.ok(compose('logs', '--tail', '20', 'ardai-setup').includes('ardai-Einrichtung:'), 'setup logs contain access links');
  assert.equal(fs.readFileSync(path.join(root, 'secrets/setup/ui_token'), 'utf8'), preservedSecret);
  compose('--profile', 'setup', 'down', '--remove-orphans');
  fs.rmSync(path.join(root, 'workspace'), { recursive: true, force: true });
  fs.rmSync(path.join(root, '.ardai-setup'), { recursive: true, force: true });
  compose('up', '-d', '--pull', 'never', 'ardai');
  await until(async () => (await fetch(base + '/healthz')).ok, 'Preserved secrets prevented automatic setup after a complete reset');
  assert.ok(compose('logs', '--tail', '20', 'ardai-setup').includes('ardai-Einrichtung:'));
  assert.equal(fs.readFileSync(path.join(root, 'secrets/setup/ui_token'), 'utf8'), preservedSecret);
  console.log('Setup container test passed: automatic wizard, isolated writes, real Git clone, validation, service handoff, readonly runtime secrets, explicit setup profile and resets with preserved secrets (with/without stale metadata).');
} finally {
  if (started) spawnSync('docker', [...composeArgs, '--profile', 'setup', 'down', '--remove-orphans'], { env, encoding: 'utf8', timeout: 60000 });
  fs.rmSync(root, { recursive: true, force: true });
}
