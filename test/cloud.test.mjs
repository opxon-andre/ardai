import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../lib/cloud/registry.mjs';
import { createCenterApi } from '../lib/cloud/center.mjs';
import { createWorkerLink, normalizeCenterUrl } from '../lib/cloud/worker-link.mjs';
import { cleanStatus, cleanTasks, cleanCapabilities, workerState, UNREACHABLE_AFTER_MS } from '../lib/cloud/protocol.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-cloud-'));
const readText = (req, limit = 256_000) => new Promise((resolve, reject) => { let d = ''; req.on('data', (c) => { d += c; if (d.length > limit) reject(new Error('Body too large')); }); req.on('end', () => resolve(d)); });

async function startCenter(registry) {
  const api = createCenterApi({ registry });
  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = 'text/plain') => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
    if (!(await api.handle({ req, res, pathname: new URL(req.url, 'http://x').pathname, send, readText }))) send(404, 'nf');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { api, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

const collect = {
  capabilities: () => ({ agents: [{ name: 'claude', family: 'claude' }, { name: 'codex', family: 'codex' }], projects: [{ name: 'StreamWyse', tracker: 'jira', ticketKey: 'DEV', git: 'https://example.invalid/x.git' }] }),
  status: () => ({ running: [{ task: 'DEV-1', title: 'Login', agent: 'claude', since: '2026-11-24T10:00:00Z' }], agents: [{ name: 'claude', family: 'claude', state: 'busy' }] }),
  tasks: () => [{ id: 'DEV-1', title: 'Login', status: 'running', agent: 'claude', project: 'StreamWyse', branch: 'task/dev-1' }, { id: 'DEV-2', title: 'Logout', status: 'ready' }],
};

test('protocol: unknown and oversized input is cleaned, not trusted', () => {
  const s = cleanStatus({ running: Array.from({ length: 80 }, (_, i) => ({ task: `T${i}`, title: 'x'.repeat(999) })), agents: [{ name: 'a', family: 'Bad Family!' }], problems: ['p'], capacity: { claude: { fiveHourPercent: 'abc', weekPercent: 12 }, 'BAD KEY': {} } });
  assert.equal(s.running.length, 50);
  assert.equal(s.running[0].title.length, 200);
  assert.equal(s.agents[0].family, '');
  assert.equal(s.capacity.claude.fiveHourPercent, null);
  assert.equal(s.capacity.claude.weekPercent, 12);
  assert.equal(Object.keys(s.capacity).length, 1);
  assert.deepEqual(cleanTasks('nope'), []);
  assert.equal(cleanTasks([{ id: '' }, { id: 'A', status: 'ready' }]).length, 1);
  assert.deepEqual(cleanCapabilities({ agents: [{ name: 'c', family: 'claude' }, { name: 'd', family: 'claude' }] }).families, { claude: 2 });
});

test('workerState: idle, working, problem, unreachable, blocked', () => {
  const t = Date.now();
  const w = (extra) => ({ lastSeenAt: new Date(t).toISOString(), status: { running: [], agents: [], problems: [] }, ...extra });
  assert.equal(workerState(w({}), t), 'idle');
  assert.equal(workerState(w({ status: { running: [{ task: 'A' }], agents: [], problems: [] } }), t), 'working');
  assert.equal(workerState(w({ status: { running: [], agents: [{ state: 'blocked' }], problems: [] } }), t), 'problem');
  assert.equal(workerState(w({}), t + UNREACHABLE_AFTER_MS + 1), 'unreachable');
  assert.equal(workerState(w({ blocked: true }), t), 'blocked');
  assert.equal(workerState({ status: null }, t), 'unreachable');
});

test('registry: pairing code is single-use, token only stored hashed, revoke works', () => {
  const dir = tmp(); const file = path.join(dir, 'cloud.json');
  const registry = createRegistry({ file });
  const { code } = registry.issueCode('andre');
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const id = '11111111-1111-4111-8111-111111111111';
  assert.throws(() => registry.pair({ code: 'AAAA-AAAA', workerId: id, name: 'w' }), /ungültig/);
  const { token } = registry.pair({ code: code.toLowerCase(), workerId: id, name: 'wsl' });
  assert.throws(() => registry.pair({ code, workerId: id, name: 'wsl' }), /ungültig/, 'code is single-use');
  assert.equal(registry.authenticate(token), id);
  assert.equal(registry.authenticate(`${token}x`), null);
  assert.equal(registry.authenticate(''), null);
  registry.flush();
  const stored = fs.readFileSync(file, 'utf8');
  assert.ok(!stored.includes(token), 'token is not stored in clear text');
  assert.ok(!JSON.stringify(registry.list()).includes('tokenHash'));
  assert.equal(createRegistry({ file }).authenticate(token), id, 'survives restart');
  registry.remove(id);
  assert.equal(registry.authenticate(token), null);
  assert.throws(() => registry.pair({ code: registry.issueCode().code, workerId: 'nope', name: 'x' }), /workerId/);
});

test('worker link and center: pair, report, overview, events, revoke', async () => {
  const registry = createRegistry({}); const center = await startCenter(registry);
  const dir = tmp();
  const link = createWorkerLink({ configFile: path.join(dir, 'c.json'), tokenFile: path.join(dir, 'token'), collect, defaultName: 'wsl-worker', statusMs: 60_000, tasksMs: 60_000 });
  try {
    assert.equal(link.snapshot().connected, false);
    await assert.rejects(link.connect({ url: center.url, code: 'ZZZZ-ZZZZ' }), /ungültig/);
    assert.equal(link.snapshot().configured, false, 'failed pairing leaves no half state');
    const { code } = registry.issueCode('me');
    const snap = await link.connect({ url: `${center.url}/`, code });
    assert.equal(snap.connected, true);
    assert.ok(fs.statSync(path.join(dir, 'token')).size > 20);
    const o = center.api.overview();
    assert.equal(o.workers.length, 1);
    assert.equal(o.workers[0].name, 'wsl-worker');
    assert.equal(o.workers[0].state, 'working');
    assert.deepEqual(o.workers[0].capabilities.families, { claude: 1, codex: 1 });
    assert.equal(o.jobs.length, 2);
    const running = o.jobs.find((j) => j.id === 'DEV-1');
    assert.equal(running.status, 'running'); assert.equal(running.worker, 'wsl-worker'); assert.equal(running.project, 'StreamWyse');
    link.notify('question', 'DEV-2', 'Frage offen');
    await new Promise((r) => setTimeout(r, 1300));
    assert.equal(registry.list()[0].events[0].kind, 'question');
    registry.remove(registry.list()[0].id);
    await link.refresh();
    assert.equal(link.snapshot().revoked, true);
    assert.match(link.snapshot().lastError, /widerrufen/);
  } finally { link.stop(); await center.close(); }
});

test('worker keeps working when the center is gone; disconnect forgets token and address but keeps the id', async () => {
  const dir = tmp(); const registry = createRegistry({}); const center = await startCenter(registry);
  const link = createWorkerLink({ configFile: path.join(dir, 'c.json'), tokenFile: path.join(dir, 't'), collect, timeoutMs: 500 });
  await link.connect({ url: center.url, code: registry.issueCode().code });
  await center.close();
  await link.refresh();
  assert.equal(link.snapshot().connected, true);
  assert.ok(link.snapshot().lastError, 'error is shown');
  const id = link.snapshot().workerId;
  await link.disconnect();
  assert.equal(link.snapshot().configured, false);
  assert.equal(link.snapshot().workerId, id);
  assert.equal(fs.existsSync(path.join(dir, 't')), false);
  assert.equal(createWorkerLink({ configFile: path.join(dir, 'c.json'), tokenFile: path.join(dir, 't'), collect }).snapshot().workerId, id, 'id survives restart');
});

test('center api rejects bad requests', async () => {
  const registry = createRegistry({}); const center = await startCenter(registry);
  try {
    const post = (p, body, headers = {}) => fetch(`${center.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    assert.equal((await post('/cloud/v1/report', { type: 'status' })).status, 401);
    assert.equal((await post('/cloud/v1/report', { type: 'status' }, { Authorization: 'Bearer ardc_abcdefghijklmnopqrstuvwxyz' })).status, 401);
    assert.equal((await post('/cloud/v1/pair', '{oops')).status, 400);
    assert.equal((await post('/cloud/v1/pair', [1])).status, 400);
    assert.equal((await post('/cloud/v1/other', {})).status, 404);
    assert.equal((await fetch(`${center.url}/cloud/v1/report`)).status, 405);
    assert.equal((await post('/cloud/v1/pair', 'x'.repeat(700_000))).status, 413);
  } finally { await center.close(); }
  assert.throws(() => normalizeCenterUrl('ftp://x'), /http/);
  assert.equal(normalizeCenterUrl('https://ardai.example/base/?a=1#x'), 'https://ardai.example/base');
});

test('center and worker pages render safely and the center needs no worker navigation', async () => {
  const { buildCenterHtml, buildCloudHtml } = await import('../lib/cloud/ui.mjs');
  const token = 'tok&<x>';
  for (const view of ['jobs', 'workers', 'projects']) {
    const html = buildCenterHtml({ token, view });
    assert.match(html, /ardai cloud/);
    assert.doesNotMatch(html, /href="requirements/);
    assert.equal((html.match(/aria-current="page"/g) || []).length, 1);
    assert.ok(!html.includes('tok&<x>'), 'token is escaped');
    assert.match(html, /"token":"tok&.+x>/, 'token encoded in config');
    assert.ok(html.includes('tok%26%3Cx%3E'), 'token encoded in links');
  }
  assert.match(buildCenterHtml({ token, view: 'workers' }), /id="pair"/);
  assert.match(buildCloudHtml({ token }), /deploy\/central/);
});

test('commands: long poll delivers at once, worker runs only known commands and acknowledges, disconnect works, stale commands expire', async () => {
  let t = 1_000_000; const registry = createRegistry({ now: () => t }); const center = await startCenter(registry);
  const dir = tmp(); const ran = [];
  const link = createWorkerLink({ configFile: path.join(dir, 'c.json'), tokenFile: path.join(dir, 'token'), collect, pollWaitMs: 400, timeoutMs: 2000,
    onCommand: async ({ type }) => { ran.push(type); if (type === 'stop-tasks') throw new Error('nichts zu stoppen'); return `${type} erledigt`; } });
  const waitFor = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 20)); } return fn(); };
  try {
    await link.connect({ url: center.url, code: registry.issueCode().code });
    const id = registry.list()[0].id;
    assert.throws(() => registry.sendCommand(id, 'rm-rf'), /unbekannt/);
    assert.throws(() => registry.sendCommand('nope', 'pause'), /unbekannt/);
    const started = Date.now();
    registry.sendCommand(id, 'pause', 'andre');
    assert.equal(registry.sendCommand(id, 'pause'), registry.get(id).lastCommand.id, 'same command is not queued twice');
    assert.ok(await waitFor(() => registry.get(id).lastCommand.ackAt), 'acknowledged');
    assert.ok(Date.now() - started < 1500, 'delivered without waiting for the next interval');
    assert.deepEqual(ran, ['pause']);
    assert.equal(registry.get(id).lastCommand.ok, true);
    assert.match(registry.get(id).events[0].text, /pause: ok – pause erledigt/);
    registry.sendCommand(id, 'stop-tasks');
    assert.ok(await waitFor(() => registry.get(id).lastCommand.ackAt && registry.get(id).lastCommand.type === 'stop-tasks'));
    assert.equal(registry.get(id).lastCommand.ok, false);
    assert.match(registry.get(id).lastCommand.message, /nichts zu stoppen/);
    registry.sendCommand(id, 'disconnect');
    assert.ok(await waitFor(() => link.snapshot().configured === false), 'worker disconnected itself');
    assert.equal(fs.existsSync(path.join(dir, 'token')), false);
    assert.equal(registry.get(id).lastCommand.ok, true);
    // verfallen: ein Befehl, den niemand abholt, wird nicht mehr zugestellt
    registry.sendCommand(id, 'stop-tasks'); t += 11 * 60_000;
    assert.equal(registry.get(id).pendingCommands, 0);
    assert.match(registry.get(id).lastCommand.message, /verfallen/);
    assert.deepEqual((await registry.poll(id, {})).commands, []);
  } finally { link.stop(); await center.close(); }
});

test('worker state shows paused', () => {
  const w = { lastSeenAt: new Date().toISOString(), status: { paused: true, running: [{ task: 'A' }], agents: [], problems: [] } };
  assert.equal(workerState(w), 'paused');
});

test('plain http to a foreign host is flagged as insecure, localhost is not', async () => {
  const { isInsecureUrl } = await import('../lib/cloud/worker-link.mjs');
  assert.equal(isInsecureUrl('http://ardai.example.com'), true);
  assert.equal(isInsecureUrl('http://192.168.1.5:4711'), true);
  assert.equal(isInsecureUrl('http://127.0.0.1:4711'), false);
  assert.equal(isInsecureUrl('http://localhost:4711'), false);
  assert.equal(isInsecureUrl('https://ardai.example.com'), false);
});

test('open questions make the worker "attention", not "problem"; real problems still win', () => {
  const w = (status) => ({ lastSeenAt: new Date().toISOString(), status: { running: [], agents: [], problems: [], questions: [], ...status } });
  assert.equal(workerState(w({ questions: [{ id: 'Q1', task: 'DEV-1' }] })), 'attention');
  assert.equal(workerState(w({ questions: [{ id: 'Q1' }], problems: ['Agent claude gesperrt'] })), 'problem');
  assert.equal(workerState(w({ questions: [{ id: 'Q1' }], paused: true })), 'attention');
  assert.deepEqual(cleanStatus({ questions: [{ id: 'Q1', task: 'DEV-1' }, { id: '' }] }).questions, [{ id: 'Q1', task: 'DEV-1' }]);
});
