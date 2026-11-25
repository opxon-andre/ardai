import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { encryptSecrets, decryptSecrets, suggestPassphrase, cleanRemote, cleanOpen, contentHash, checkPassword } from '../lib/cloud/project-bundle.mjs';
import { createProjectStore } from '../lib/cloud/project-store.mjs';
import { createRegistry } from '../lib/cloud/registry.mjs';
import { createCenterApi } from '../lib/cloud/center.mjs';
import { createWorkerLink } from '../lib/cloud/worker-link.mjs';
import { collectExport, sendProject, importProject, readLink, updateProject, reconcile, localHash } from '../lib/cloud/project-transfer.mjs';
import { applyOpen } from '../lib/project-setup.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-proj-'));
const askpass = fileURLToPath(new URL('../docker/git-askpass.mjs', import.meta.url));
const readText = (req, limit = 600_000) => new Promise((resolve, reject) => { let d = ''; req.on('data', (c) => { d += c; if (d.length > limit) reject(new Error('Body too large')); }); req.on('end', () => resolve(d)); });
const SECRETS = { gitUsername: 'git', gitToken: 'tok-ABCDEFGHIJ-1234567890', jiraEmail: 'me@example.invalid', jiraToken: 'jira-SECRET-0987654321' };
const PASSWORD = 'correct horse battery';

async function startCenter() {
  const registry = createRegistry({}); const projects = createProjectStore({});
  const api = createCenterApi({ registry, projects });
  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = 'text/plain') => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
    if (!(await api.handle({ req, res, pathname: new URL(req.url, 'http://x').pathname, send, readText }))) send(404, 'nf');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { registry, projects, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
const pairedLink = async (center, name = 'w1') => {
  const dir = tmp();
  const link = createWorkerLink({ configFile: path.join(dir, 'c.json'), tokenFile: path.join(dir, 't'), defaultName: name, collect: { capabilities: () => ({}), status: () => ({}), tasks: () => [] }, pollWaitMs: 200 });
  await link.connect({ url: center.url, code: center.registry.issueCode().code });
  return link;
};

test('bundle: secrets round trip, wrong password and tampering fail, weak passwords are refused', () => {
  const envelope = encryptSecrets(SECRETS, PASSWORD);
  assert.ok(!JSON.stringify(envelope).includes('tok-ABC') && !JSON.stringify(envelope).includes('jira-SECRET'));
  assert.deepEqual(decryptSecrets(envelope, PASSWORD), SECRETS);
  assert.throws(() => decryptSecrets(envelope, 'wrong password!!'), /Passwort falsch/);
  const tampered = { ...envelope, data: Buffer.from(Buffer.from(envelope.data, 'base64').map((b, i) => (i === 0 ? b ^ 1 : b))).toString('base64') };
  assert.throws(() => decryptSecrets(tampered, PASSWORD), /Passwort falsch oder Paket beschädigt/);
  assert.throws(() => decryptSecrets({ ...envelope, N: 2 ** 28 }, PASSWORD), /Unbekanntes Paketformat/, 'cost factor of a foreign envelope is not trusted');
  assert.throws(() => checkPassword('short'), /mindestens 12/);
  assert.throws(() => encryptSecrets({}, PASSWORD), /Keine Zugangsdaten/);
  assert.notEqual(JSON.stringify(encryptSecrets(SECRETS, PASSWORD)), JSON.stringify(envelope), 'fresh salt and iv each time');
  assert.match(suggestPassphrase(), /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
});

test('bundle: credentials in the remote are stripped, open part keeps only known fields', () => {
  assert.deepEqual(cleanRemote('https://user:tok@example.invalid/a/b.git'), { url: 'https://example.invalid/a/b.git', hadCredentials: true });
  assert.equal(cleanRemote('git@example.invalid:a/b.git').url, 'git@example.invalid:a/b.git');
  const open = cleanOpen({ remote: 'https://x:y@example.invalid/r.git', baseBranch: 'main', integrationBranch: 'bad branch;rm', tracker: { type: 'jira', site: 's', token: 'leak' }, families: ['Claude', 'x y'], extra: 1, config: { a: 1 } });
  assert.deepEqual(open, { remote: 'https://example.invalid/r.git', baseBranch: 'main', integrationBranch: '', tracker: { type: 'jira', site: 's', baseUrl: '', todoStatus: '' }, families: ['claude'] });
  assert.equal(contentHash({ b: 1, a: 2 }), contentHash({ a: 2, b: 1 }));
});

test('store: revisions, stale base is refused, secrets are kept on update, survives restart, remove', () => {
  const dir = tmp(); const file = path.join(dir, 'p.json'); const by = { id: 'w', name: 'wsl' };
  const store = createProjectStore({ file });
  const env1 = encryptSecrets(SECRETS, PASSWORD);
  const a = store.put({ name: 'Alpha', open: { remote: 'https://example.invalid/a.git', baseBranch: 'main' }, secrets: env1, by });
  assert.equal(a.revision, 1); assert.equal(a.changed, true); assert.equal(a.status, 'pending');
  assert.deepEqual(store.list({ accepted: true }), [], 'pending projects are not offered to workers');
  assert.throws(() => store.accept(a.id, 'wrong password!!'), /Passwort falsch/);
  assert.equal(store.get(a.id).status, 'pending');
  assert.equal(store.accept(a.id, PASSWORD, 'andre').status, 'accepted');
  assert.equal(store.list({ accepted: true }).length, 1); assert.equal(store.get(a.id).acceptedBy, 'andre');
  assert.throws(() => store.accept('11111111-1111-4111-8111-111111111111', ''), /unbekannt/);
  assert.throws(() => store.put({ name: 'alpha', open: {}, by }), (e) => e.code === 'exists');
  const same = store.put({ id: a.id, name: 'Alpha', open: { remote: 'https://example.invalid/a.git', baseBranch: 'main' }, baseRevision: 1, by });
  assert.equal(same.changed, false); assert.equal(same.revision, 1);
  const b = store.put({ id: a.id, name: 'Alpha', open: { remote: 'https://example.invalid/a.git', baseBranch: 'develop' }, baseRevision: 1, by: { id: 'w2', name: 'other' } });
  assert.equal(b.revision, 2);
  assert.throws(() => store.put({ id: a.id, name: 'Alpha', open: { baseBranch: 'x' }, baseRevision: 1, by }), (e) => e.code === 'stale' && e.current === 2);
  assert.deepEqual(store.get(a.id).secrets, env1, 'secrets kept when an update sends none');
  assert.equal(store.get(a.id).updatedBy.name, 'other');
  assert.throws(() => store.put({ name: 'x', open: {}, secrets: { v: 1, data: 'plain' }, by }), /nicht verschlüsselt/);
  assert.throws(() => store.put({ id: '11111111-1111-4111-8111-111111111111', name: 'x', open: {}, baseRevision: 1, by }), /unbekannt/);
  store.flush();
  const stored = fs.readFileSync(file, 'utf8');
  assert.ok(!stored.includes('tok-ABC') && !stored.includes('jira-SECRET'));
  const again = createProjectStore({ file });
  assert.equal(again.list()[0].revision, 2); assert.equal(again.list()[0].hasSecrets, true);
  assert.equal(again.remove(a.id), true); assert.equal(again.list().length, 0); assert.equal(again.remove(a.id), false);
});

// Ein kleines Repository, aus dem importiert wird (lokaler Pfad statt Netz).
function makeRepo() {
  const dir = path.join(tmp(), 'origin'); fs.mkdirSync(dir, { recursive: true });
  const git = (...args) => { const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'ardai.config.json'), JSON.stringify({ schemaVersion: 2, baseBranch: 'main', integrationBranch: 'integration' }));
  fs.writeFileSync(path.join(dir, 'README.md'), 'x');
  git('add', '-A'); git('commit', '-q', '-m', 'init');
  return dir;
}

test('send and import through the center: encrypted in transit, files 0600, clone, .ardai.env excluded, link written; wrong password changes nothing', async () => {
  const center = await startCenter();
  const sender = await pairedLink(center, 'sender'); const receiver = await pairedLink(center, 'receiver');
  try {
    const origin = makeRepo();
    const senderRoot = path.join(tmp(), 'sender-project'); spawnSync('git', ['clone', '-q', origin, senderRoot]);
    const runtimeA = path.join(tmp(), '.orchestrator');
    const tokenFile = path.join(tmp(), 'git_token'); fs.writeFileSync(tokenFile, `${SECRETS.gitToken}
`);
    const collected = await collectExport({ root: senderRoot, env: { ARDAI_GIT_TOKEN_FILE: tokenFile, ARDAI_GIT_USERNAME: 'git', ARDAI_JIRA_EMAIL: SECRETS.jiraEmail, ARDAI_JIRA_TOKEN: SECRETS.jiraToken } });
    assert.equal(collected.open.remote, origin); assert.equal(collected.open.integrationBranch, 'integration');
    assert.deepEqual(collected.has, { git: true, jira: true });
    await assert.rejects(sendProject({ link: sender, runtimeDir: runtimeA, name: 'Demo', collected: { ...collected, open: { ...collected.open, remote: '' } }, password: PASSWORD }), /kein Git-Remote/);
    await assert.rejects(sendProject({ link: sender, runtimeDir: runtimeA, name: 'Demo', collected, password: 'kurz' }), /mindestens 12/);
    const sent = await sendProject({ link: sender, runtimeDir: runtimeA, name: 'Demo', collected, password: PASSWORD });
    assert.equal(sent.revision, 1); assert.equal(sent.secretsSent, true);
    assert.equal(readLink(runtimeA).id, sent.id);
    const stored = JSON.stringify(center.projects.get(sent.id));
    assert.ok(!stored.includes(SECRETS.gitToken) && !stored.includes(SECRETS.jiraToken), 'center never sees the credentials in clear text');
    assert.equal(sent.status, 'pending'); assert.equal(readLink(runtimeA).centerStatus, 'pending');
    assert.equal((await sendProject({ link: sender, runtimeDir: runtimeA, name: 'Demo', collected, password: PASSWORD, includeSecrets: false })).changed, false);
    const list = (await receiver.request('/cloud/v1/projects/list', {})).projects;
    assert.equal(list.length, 1); assert.equal(list[0].hasSecrets, true);
    assert.equal(list[0].updatedBy.name, 'sender');

    const base = tmp(); const target = path.join(base, 'demo');
    await assert.rejects(importProject({ link: receiver, id: sent.id, password: PASSWORD, targetDir: path.join(base, 'early'), askpassScript: askpass, register: () => ({}) }), /wartet noch auf die Annahme/);
    assert.throws(() => center.projects.accept(sent.id, 'wrong password!!'), /Passwort falsch/);
    center.projects.accept(sent.id, PASSWORD, 'andre');
    const registered = [];
    const register = (root, name) => { registered.push([root, name]); return { runtimeDir: path.join(root, '.orchestrator') }; };
    const readFileSafe = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
    await assert.rejects(importProject({ link: receiver, id: sent.id, password: 'wrong password!!', targetDir: target, askpassScript: askpass, register }), /Passwort falsch/);
    assert.equal(fs.existsSync(target), false); assert.equal(fs.existsSync(path.join(base, '.ardai-secrets')), false);
    const done = await importProject({ link: receiver, id: sent.id, password: PASSWORD, targetDir: target, askpassScript: askpass, register });
    assert.deepEqual(done.imported, { git: true, jira: true });
    assert.ok(fs.existsSync(path.join(target, 'README.md')), 'repository cloned');
    const secretsDir = path.join(base, '.ardai-secrets', 'demo');
    assert.equal(fs.readFileSync(path.join(secretsDir, 'git_token'), 'utf8').trim(), SECRETS.gitToken);
    assert.equal(fs.readFileSync(path.join(secretsDir, 'jira_token'), 'utf8').trim(), SECRETS.jiraToken);
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(secretsDir, 'git_token')).mode & 0o077, 0, 'secret files are private');
    const env = fs.readFileSync(path.join(target, '.ardai.env'), 'utf8');
    assert.match(env, /ARDAI_GIT_TOKEN_FILE=".*git_token"/); assert.match(env, /ARDAI_JIRA_TOKEN_FILE=".*jira_token"/);
    assert.ok(!env.includes(SECRETS.gitToken) && !env.includes(SECRETS.jiraToken), '.ardai.env holds references only');
    assert.match(fs.readFileSync(path.join(target, '.git', 'info', 'exclude'), 'utf8'), /\.ardai\.env/);
    assert.deepEqual(registered, [[target, 'Demo']]);
    assert.equal(await localHash(target), readLink(path.join(target, '.orchestrator')).hash, 'imported project equals the center definition');
    assert.ok(!readFileSafe(path.join(target, '.ardai.local.json')).includes(SECRETS.gitToken));
    assert.equal(readLink(path.join(target, '.orchestrator')).revision, 1);
    await assert.rejects(importProject({ link: receiver, id: sent.id, password: PASSWORD, targetDir: target, askpassScript: askpass, register }), /nicht leer/);
    center.projects.put({ id: sent.id, name: 'Demo', open: { ...collected.open, remote: path.join(base, 'gibt-es-nicht') }, baseRevision: 1, by: { id: 'x', name: 'x' } });
    const target2 = path.join(base, 'demo2');
    await assert.rejects(importProject({ link: receiver, id: sent.id, password: PASSWORD, targetDir: target2, askpassScript: askpass, register }), /git clone fehlgeschlagen/);
    assert.equal(fs.existsSync(target2), false);
    assert.equal(registered.length, 1);
    await assert.rejects(sendProject({ link: sender, runtimeDir: runtimeA, name: 'Demo', collected, includeSecrets: false }), (e) => e.code === 'stale');
  } finally { sender.stop(); receiver.stop(); await center.close(); }
});

test('center: project routes need a paired worker token and a worker cannot delete', async () => {
  const center = await startCenter();
  try {
    const post = (p, body, headers = {}) => fetch(`${center.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    assert.equal((await post('/cloud/v1/projects/list', {})).status, 401);
    assert.equal((await post('/cloud/v1/projects/put', { name: 'x', open: {} }, { Authorization: 'Bearer ardc_abcdefghijklmnopqrstuvwxyz' })).status, 401);
    const link = await pairedLink(center);
    try {
      await assert.rejects(link.request('/cloud/v1/projects/get', { id: 'nope' }), /unbekannt/);
      await assert.rejects(link.request('/cloud/v1/projects/delete', { id: 'x' }), /Unbekannte Adresse|Antwort 404/);
    } finally { link.stop(); }
  } finally { await center.close(); }
});

test('a new project revision nudges the other workers to sync, not the sender', async () => {
  const center = await startCenter();
  const got = { a: [], b: [] };
  const mk = async (name, list) => {
    const dir = tmp();
    const link = createWorkerLink({ configFile: path.join(dir, 'c.json'), tokenFile: path.join(dir, 't'), defaultName: name, pollWaitMs: 200, onCommand: async ({ type }) => { list.push(type); return 'ok'; },
      collect: { capabilities: () => ({}), status: () => ({}), tasks: () => [] } });
    await link.connect({ url: center.url, code: center.registry.issueCode().code });
    return link;
  };
  const a = await mk('a', got.a), b = await mk('b', got.b);
  try {
    const first = (await a.request('/cloud/v1/projects/put', { name: 'P', open: { remote: 'https://example.invalid/p.git' } })).project;
    await new Promise((r) => setTimeout(r, 400)); assert.deepEqual(got.b, [], 'a pending submission does not nudge anyone');
    center.projects.accept(first.id, '');
    await a.request('/cloud/v1/projects/put', { id: first.id, baseRevision: 1, name: 'P', open: { remote: 'https://example.invalid/p.git', baseBranch: 'dev' } });
    const end = Date.now() + 3000; while (!got.b.length && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(got.b, ['sync-projects']); assert.deepEqual(got.a, []);
    assert.equal(center.registry.list().find((w) => w.name === 'b').lastCommand, undefined, 'a nudge leaves no "last command" behind');
  } finally { a.stop(); b.stop(); await center.close(); }
});

test('a project deleted in the center can be submitted again from the worker', async () => {
  const center = await startCenter(); const sender = await pairedLink(center, 'sender');
  try {
    const origin = makeRepo(); const root = path.join(tmp(), 'p'); spawnSync('git', ['clone', '-q', origin, root]);
    const runtime = path.join(tmp(), '.orchestrator');
    const collected = await collectExport({ root, env: {} });
    const first = await sendProject({ link: sender, runtimeDir: runtime, name: 'Again', collected });
    center.projects.accept(first.id, ''); assert.equal(center.projects.remove(first.id), true);
    const second = await sendProject({ link: sender, runtimeDir: runtime, name: 'Again', collected });
    assert.notEqual(second.id, first.id, 'a fresh submission gets a new id'); assert.equal(second.status, 'pending'); assert.equal(second.revision, 1);
    assert.equal(readLink(runtime).id, second.id); assert.equal(readLink(runtime).centerStatus, 'pending');
  } finally { sender.stop(); await center.close(); }
});
