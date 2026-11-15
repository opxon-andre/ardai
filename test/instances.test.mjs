import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { addInstance, removeInstance, loadInstances, setPeerToken, peerToken, hasPeerToken, selfId, describeInstances, instancesFile, readInstances, commitInstances, withInstance, withoutInstance } from '../lib/instances.mjs';
import { followClaim, followFail } from '../lib/pull-follow.mjs';
import { sh } from '../lib/util.mjs';
import { scheduleTransfer, cancelTransfer, transferDue, failTransfer, completeTransfer } from '../lib/state-sync.mjs';
import { buildInstancesHtml } from '../lib/instances-ui.mjs';
import { startServer, ACTIONS } from '../lib/server.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-inst-'));
const TOKEN = 'a'.repeat(40);

test('instance list: add, reject duplicates and unsafe addresses, remove', () => {
  const dir = tmp();
  const file = path.join(dir, 'ardai.instances.json');
  addInstance(file, { name: 'Server Hetzner', url: 'https://ardai.example/ardai/mcp' });
  assert.deepEqual(loadInstances(file), [{ id: 'server-hetzner', name: 'Server Hetzner', url: 'https://ardai.example/ardai' }]);
  assert.throws(() => addInstance(file, { name: 'Server Hetzner', url: 'https://other.example' }), /gibt es schon/);
  assert.throws(() => addInstance(file, { name: 'Zweiter', url: 'https://ardai.example/ardai' }), /schon eingetragen/);
  addInstance(file, { name: 'Lokal', url: 'http://192.168.1.20:4711' });
  assert.equal(loadInstances(file).at(-1).url, 'http://192.168.1.20:4711');
  assert.throws(() => addInstance(file, { name: 'Dateizugriff', url: 'file:///etc/passwd' }), /http/);
  removeInstance(file, 'lokal');
  assert.throws(() => addInstance(file, { name: '   ', url: 'https://x.example' }), /Name/);
  assert.throws(() => removeInstance(file, 'nope'), /Unbekannte/);
  removeInstance(file, 'server-hetzner');
  assert.deepEqual(loadInstances(file), []);
  assert.deepEqual(loadInstances(path.join(dir, 'missing.json')), []);
});

test('peer tokens are stored per address outside the list and never listed', () => {
  const dir = tmp();
  const tokens = path.join(dir, 'home', 'peer-tokens.json');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  addInstance(instancesFile(repo), { name: 'Server', url: 'https://ardai.example/ardai' });
  assert.throws(() => setPeerToken(tokens, 'https://ardai.example/ardai', 'short'), /zu kurz/);
  assert.equal(hasPeerToken(tokens, 'https://ardai.example/ardai'), false);
  setPeerToken(tokens, 'https://ardai.example/ardai', ` ${TOKEN} `);
  assert.equal(peerToken(tokens, 'https://ardai.example/ardai/mcp'), TOKEN);
  const env = { ARDAI_PEER_TOKENS_FILE: tokens, ARDAI_INSTANCE_ID: 'Lokal PC' };
  const described = describeInstances(loadInstances(instancesFile(repo)), { env });
  assert.equal(described[0].hasToken, true);
  assert.ok(!JSON.stringify(described).includes(TOKEN));
  assert.ok(!fs.readFileSync(instancesFile(repo), 'utf8').includes(TOKEN));
  assert.equal(selfId(env), 'lokal-pc');
  if (process.platform !== 'win32') assert.equal(fs.statSync(tokens).mode & 0o077, 0);
});

test('planned handover: blocks until idle, retries with growing delay, completes or cancels', () => {
  const state = { tasks: [] };
  assert.equal(transferDue(state, { running: 0 }), false);
  scheduleTransfer(state, { to: 'server', now: 'T0' });
  assert.throws(() => scheduleTransfer(state, { to: 'other' }), /bereits geplant/);
  assert.equal(transferDue(state, { running: 1 }), false, 'agents still running');
  assert.equal(transferDue(state, { running: 0 }), true);
  failTransfer(state, 'down', { now: 1_000_000 });
  assert.equal(state.transfer.tries, 1);
  assert.equal(transferDue(state, { running: 0, now: 1_000_000 + 29_000 }), false);
  assert.equal(transferDue(state, { running: 0, now: 1_000_000 + 31_000 }), true);
  const first = Date.parse(state.transfer.retryAt) - 1_000_000;
  failTransfer(state, 'down', { now: 1_000_000 });
  assert.ok(Date.parse(state.transfer.retryAt) - 1_000_000 > first);
  for (let i = 0; i < 20; i++) failTransfer(state, 'down', { now: 0 });
  assert.equal(Date.parse(state.transfer.retryAt), 15 * 60_000, 'capped');
  assert.equal(cancelTransfer(state).to, 'server');
  assert.equal(state.transfer, null);
  scheduleTransfer(state, { to: 'server' });
  completeTransfer(state, { imported: ['A-1'], released: ['A-1'], now: 'T9' });
  assert.equal(state.transfer, null);
  assert.deepEqual(state.lastTransfer, { at: 'T9', to: 'server', imported: ['A-1'], released: ['A-1'] });
});

test('instances page renders safely and the server routes it with token-protected actions', async () => {
  const html = buildInstancesHtml({ token: 'tok</script>', brand: { name: 'ardai' }, projectName: 'P <x>', projectRoot: '/r' });
  assert.ok(!html.includes('tok</script>'));
  assert.match(html, /aria-current="page"/);
  for (const action of ['instance-add', 'instance-remove', 'instance-token', 'transfer-schedule', 'transfer-cancel', 'transfer-pull', 'transfer-peek', 'pull-cancel']) assert.ok(ACTIONS.includes(action), action);
  const calls = [];
  const ui = await startServer({ port: 48731, token: 'ui-token-for-tests-0123456789', t: (k) => k, log() {}, page: () => 'PAGE', fragment: () => '',
    instances: () => 'INSTANCES', onAction: async (a, b) => { calls.push([a, b]); return 'ok'; }, getData: async (name) => ({ name }) });
  const request = (method, url, headers = {}, body) => new Promise((resolve, reject) => {
    const req = http.request({ agent: false, host: '127.0.0.1', port: ui.port, path: url, method, headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; }).on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
  try {
    assert.equal((await request('GET', '/instances')).status, 403, 'token required');
    assert.equal((await request('GET', '/instances?t=ui-token-for-tests-0123456789')).text, 'INSTANCES');
    assert.deepEqual(JSON.parse((await request('GET', '/api/instances', { 'X-Orchestrator-Token': 'ui-token-for-tests-0123456789' })).text), { name: 'instances' });
    assert.equal((await request('POST', '/api/transfer-schedule', {}, JSON.stringify({ to: 'x' }))).status, 403);
    assert.equal((await request('POST', '/api/transfer-schedule', { 'X-Orchestrator-Token': 'ui-token-for-tests-0123456789' }, JSON.stringify({ to: 'x' }))).status, 200);
    assert.deepEqual(calls, [['transfer-schedule', { to: 'x' }]]);
  } finally {
    ui.server.closeAllConnections();
    await new Promise((resolve) => { ui.server.close(resolve); });
  }
});

function gitSetup() {
  const dir = tmp();
  const remote = path.join(dir, 'remote.git');
  const git = (cwd, ...args) => sh('git', ['-C', cwd, ...args]);
  sh('git', ['init', '--bare', '-b', 'main', remote]);
  const clone = (name) => {
    const repo = path.join(dir, name);
    sh('git', ['clone', remote, repo]);
    git(repo, 'config', 'user.email', 't@example.test');
    git(repo, 'config', 'user.name', 'T');
    return repo;
  };
  const first = clone('first');
  fs.writeFileSync(path.join(first, 'README.md'), 'x');
  git(first, 'add', '.');
  git(first, 'commit', '-m', 'init');
  git(first, 'push', '-u', 'origin', 'HEAD:main');
  return { dir, git, first, second: clone('second') };
}

test('instances are committed to the remote without touching working tree or index, and other clones see them after refresh', () => {
  const { dir, git, first, second } = gitSetup();
  const opts = (repo) => ({ repoRoot: repo, cacheFile: path.join(dir, `${path.basename(repo)}-cache.json`), remote: 'origin', branch: 'main' });
  // Unrelated local edits must survive untouched.
  fs.writeFileSync(path.join(first, 'README.md'), 'changed');
  fs.writeFileSync(path.join(first, 'staged.txt'), 's');
  git(first, 'add', 'staged.txt');
  const list = commitInstances({ ...opts(first), change: (l) => withInstance(l, { name: 'Server', url: 'https://ardai.example' }), message: 'ardai: Instanz Server eintragen' });
  assert.deepEqual(list.map((x) => x.id), ['server']);
  assert.equal(fs.readFileSync(path.join(first, 'README.md'), 'utf8'), 'changed');
  assert.match(git(first, 'status', '--porcelain').stdout, /A  staged\.txt/);
  assert.ok(!fs.existsSync(path.join(first, 'ardai.instances.json')), 'working copy not written');
  // The second clone only learns of it when it refreshes.
  assert.deepEqual(readInstances(opts(second)).instances, []);
  const refreshed = readInstances({ ...opts(second), refresh: true });
  assert.equal(refreshed.error, null);
  assert.deepEqual(refreshed.instances.map((x) => x.url), ['https://ardai.example']);
  assert.deepEqual(readInstances(opts(second)).instances.map((x) => x.id), ['server'], 'cached afterwards');
  // A second writer starting from a stale view still adds on top of the remote state.
  commitInstances({ ...opts(second), change: (l) => withInstance(l, { name: 'Laptop', url: 'https://laptop.example' }), message: 'add laptop' });
  commitInstances({ ...opts(first), change: (l) => withoutInstance(l, 'server'), message: 'remove server' });
  assert.deepEqual(readInstances({ ...opts(second), refresh: true }).instances.map((x) => x.id), ['laptop']);
  assert.throws(() => commitInstances({ ...opts(first), change: (l) => withInstance(l, { name: 'Laptop', url: 'https://x.example' }), message: 'dup' }), /gibt es schon/);
  assert.throws(() => commitInstances({ ...opts(first), remote: 'nowhere', change: (l) => l, message: 'm' }), /Kein Git-Remote/);
});

test('a refresh that cannot reach the remote keeps the cached list and reports why', () => {
  const { dir, first } = gitSetup();
  const cacheFile = path.join(dir, 'cache.json');
  fs.writeFileSync(cacheFile, JSON.stringify({ version: 1, instances: [{ id: 'a', name: 'A', url: 'https://a.example' }] }));
  sh('git', ['-C', first, 'remote', 'set-url', 'origin', path.join(dir, 'missing.git')]);
  const result = readInstances({ repoRoot: first, cacheFile, remote: 'origin', branch: 'main', refresh: true });
  assert.deepEqual(result.instances.map((x) => x.id), ['a']);
  assert.match(result.error, /nicht erreichbar/);
});

test('continuous pull: one claimant at a time, polite polling, growing retry delay', () => {
  const plan = { from: 'server', steps: 0, transferred: [], tries: 0, retryAt: null, claimUntil: null };
  const t0 = 1_000_000;
  const claimed = followClaim(plan, { now: t0 });
  assert.ok(claimed.claimUntil);
  assert.equal(followClaim(claimed, { now: t0 + 10_000 }), null, 'another process holds the claim');
  assert.ok(followClaim(claimed, { now: t0 + 200_000 }), 'claim of a crashed process expires');
  const done = { ...claimed, claimUntil: null };
  assert.equal(followClaim(done, { now: t0 + 5_000 }), null, 'not before the poll interval');
  assert.ok(followClaim(done, { now: t0 + 31_000 }));
  assert.ok(followClaim(done, { now: t0 + 1_000, force: true }));
  const failed = followFail(claimed, 'down', { now: t0 });
  assert.equal(failed.tries, 1);
  assert.equal(failed.claimUntil, null);
  assert.equal(followClaim(failed, { now: t0 + 10_000 }), null);
  assert.ok(followClaim(failed, { now: t0 + 31_000 }));
  assert.ok(Date.parse(followFail(failed, 'down', { now: t0 }).retryAt) > Date.parse(failed.retryAt));
});

test('the page script is syntactically valid JavaScript (a bad escape in the template would break the whole page)', async () => {
  const vm = await import('node:vm');
  const html = buildInstancesHtml({ token: 'tok', brand: { name: 'ardai' } });
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 2);
  for (const source of scripts) assert.doesNotThrow(() => new vm.Script(source));
  assert.match(html, /instance-probe/);
  assert.match(html, /instance-add/);
});

test('updating a legacy remote registry preserves entries and moves only the registry path', (t) => {
  const { dir, git, first } = gitSetup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(first, 'ardai.instances.json'), JSON.stringify({ version: 1, instances: [{ id: 'old', name: 'Old', url: 'https://old.example' }] }));
  git(first, 'add', 'ardai.instances.json'); git(first, 'commit', '-m', 'legacy registry'); git(first, 'push', 'origin', 'main');
  commitInstances({ repoRoot: first, cacheFile: path.join(dir, 'cache.json'), remote: 'origin', branch: 'main', change: (list) => withInstance(list, { name: 'New', url: 'https://new.example' }), message: 'add new' });
  const current = JSON.parse(git(first, 'show', 'origin/main:.ardai/ardai.instances.json').stdout);
  assert.deepEqual(current.instances.map((entry) => entry.id), ['old', 'new']);
  assert.equal(sh('git', ['-C', first, 'cat-file', '-e', 'origin/main:ardai.instances.json'], { check: false }).code !== 0, true);
  assert.ok(fs.existsSync(path.join(first, 'ardai.instances.json')), 'working copy remains unchanged until the user updates it');
});
