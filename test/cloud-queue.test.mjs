import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createQueue } from '../lib/cloud/queue.mjs';
import { createProjectStore } from '../lib/cloud/project-store.mjs';
import { createRegistry } from '../lib/cloud/registry.mjs';
import { createCenterApi } from '../lib/cloud/center.mjs';
import { createWorkerLink } from '../lib/cloud/worker-link.mjs';
import { createClaims, claimNext, releaseClaim } from '../lib/cloud/pull.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-queue-'));
const readText = (req, limit = 600_000) => new Promise((resolve, reject) => { let d = ''; req.on('data', (c) => { d += c; if (d.length > limit) reject(new Error('Body too large')); }); req.on('end', () => resolve(d)); });
const P = 'proj-1';

test('queue: order, dedupe, validation, family preference, limit per worker', () => {
  const q = createQueue({});
  assert.throws(() => q.add({ projectId: P, keys: [] }), /Keine Ticket-Schlüssel/);
  assert.throws(() => q.add({ projectId: P, keys: ['A-1', 'bad key!'] }), /Ungültiger Ticket-Schlüssel/);
  assert.throws(() => q.add({ projectId: P, keys: ['A-1'], prefer: 'No Family' }), /Ungültige Agent-Familie/);
  const r = q.add({ projectId: P, keys: ['A-1', 'A-2', 'A-1'] });
  assert.equal(r.added.length, 2);
  assert.deepEqual(q.add({ projectId: P, keys: ['A-2'] }).skipped, ['A-2'], 'a waiting ticket is not queued twice');
  q.add({ projectId: P, keys: ['C-1'], prefer: 'codex' });
  q.add({ projectId: 'other', keys: ['X-1'] });
  assert.deepEqual(q.list().map((e) => e.key), ['A-1', 'A-2', 'C-1', 'X-1']);
  assert.equal(q.claim({ workerId: 'w1', projectId: P, families: [] }), null, 'no free family, no ticket');
  const first = q.claim({ workerId: 'w1', workerName: 'one', projectId: P, families: ['claude'] });
  assert.equal(first.key, 'A-1'); assert.equal(first.epoch, 1); assert.equal(first.state, 'claimed');
  assert.equal(q.claim({ workerId: 'w2', projectId: P, families: ['claude'] }).key, 'A-2', 'first come, first served, no ticket twice');
  assert.equal(q.claim({ workerId: 'w2', projectId: P, families: ['claude'] }), null, 'C-1 needs codex, X-1 is another project');
  assert.equal(q.claim({ workerId: 'w3', projectId: P, families: ['claude', 'codex'] }).key, 'C-1');
  const q2 = createQueue({});
  q2.add({ projectId: P, keys: Array.from({ length: 12 }, (_, i) => `T-${i + 1}`) });
  for (let i = 0; i < 10; i++) assert.ok(q2.claim({ workerId: 'w', projectId: P, families: ['claude'] }));
  assert.equal(q2.claim({ workerId: 'w', projectId: P, families: ['claude'] }), null, 'a worker holds at most 10 reservations');
});

test('queue: epochs fence stale workers, only the human reassigns, finished tickets are not requeued by themselves', () => {
  const q = createQueue({});
  q.add({ projectId: P, keys: ['A-1', 'A-2', 'A-3'] });
  const a = q.claim({ workerId: 'w1', projectId: P, families: ['claude'] });
  assert.deepEqual(q.renew('w1', [{ entry: a.id, epoch: 1 }]), { lost: [] });
  assert.deepEqual(q.renew('w2', [{ entry: a.id, epoch: 1 }]).lost, [a.id], 'another worker never holds it');
  assert.deepEqual(q.renew('w1', [{ entry: a.id, epoch: 7 }]).lost, [a.id], 'wrong epoch');
  const handed = q.handOver(a.id);
  assert.equal(handed.state, 'queued'); assert.equal(handed.epoch, 2);
  assert.deepEqual(q.renew('w1', [{ entry: a.id, epoch: 1 }]).lost, [a.id], 'the old worker learns it lost the ticket');
  assert.throws(() => q.release({ workerId: 'w1', entryId: a.id, epoch: 1, outcome: 'done' }), (e) => e.code === 'stale');
  const b = q.claim({ workerId: 'w2', projectId: P, families: ['claude'] });
  assert.equal(b.key, 'A-1'); assert.equal(b.epoch, 3);
  assert.throws(() => q.release({ workerId: 'w2', entryId: b.id, epoch: 3, outcome: 'nonsense' }), /Unbekanntes Ergebnis/);
  assert.equal(q.release({ workerId: 'w2', entryId: b.id, epoch: 3, outcome: 'done' }).state, 'done');
  assert.throws(() => q.release({ workerId: 'w2', entryId: b.id, epoch: 3, outcome: 'done' }), (e) => e.code === 'stale', 'no second report');
  const c = q.claim({ workerId: 'w2', projectId: P, families: ['claude'] });
  assert.equal(q.release({ workerId: 'w2', entryId: c.id, epoch: c.epoch, outcome: 'stopped' }).state, 'stopped');
  assert.equal(q.claim({ workerId: 'w3', projectId: P, families: ['claude'] }).key, 'A-3', 'a stopped ticket is not handed out again by itself');
  assert.equal(q.requeue(c.id).state, 'queued');
  assert.throws(() => q.requeue(c.id), /Nur fehlgeschlagene oder gestoppte/);
  assert.throws(() => q.remove(q.list().find((e) => e.state === 'claimed').id), /reserviert/);
  assert.equal(q.remove(b.id), true); assert.equal(q.remove(b.id), false);
  const d = q.claim({ workerId: 'w9', projectId: P, families: ['claude'] });
  assert.equal(q.release({ workerId: 'w9', entryId: d.id, epoch: d.epoch, outcome: 'returned' }).epoch, d.epoch + 1, 'returning bumps the epoch');
});

test('queue survives a restart', () => {
  const file = path.join(tmp(), 'q.json');
  const q = createQueue({ file });
  q.add({ projectId: P, keys: ['A-1', 'A-2'] }); const a = q.claim({ workerId: 'w1', workerName: 'one', projectId: P, families: ['claude'] });
  q.flush();
  const again = createQueue({ file });
  assert.deepEqual(again.list().map((e) => [e.key, e.state, e.epoch]), [['A-1', 'claimed', 1], ['A-2', 'queued', 0]]);
  assert.equal(again.claim({ workerId: 'w2', projectId: P, families: ['claude'] }).key, 'A-2');
  assert.deepEqual(again.renew('w1', [{ entry: a.id, epoch: 1 }]), { lost: [] });
});

async function startCenter() {
  const registry = createRegistry({}), projects = createProjectStore({}), queue = createQueue({});
  const api = createCenterApi({ registry, projects, queue });
  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = 'text/plain') => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
    if (!(await api.handle({ req, res, pathname: new URL(req.url, 'http://x').pathname, send, readText }))) send(404, 'nf');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { registry, projects, queue, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
async function pairedLink(center, name, extra = {}) {
  const dir = tmp();
  const link = createWorkerLink({ configFile: path.join(dir, 'c.json'), tokenFile: path.join(dir, 't'), defaultName: name, pollWaitMs: 200, ...extra });
  await link.connect({ url: center.url, code: center.registry.issueCode().code });
  return { link, dir };
}

test('center: claim only for accepted, current projects; no double assignment; hand over tells the old worker; release with a stale epoch is refused', async () => {
  const center = await startCenter();
  const lost = { a: [] }; const state = { claims: [] };
  const collectA = { capabilities: () => ({}), status: () => ({ claims: state.claims, projects: [{ id: project.id, name: 'P', revision: project.revision, status: 'current' }] }), tasks: () => [] };
  var project = center.projects.put({ name: 'P', open: { remote: 'https://example.invalid/p.git' }, by: { id: 'x', name: 'x' } });
  const A = await pairedLink(center, 'a', { collect: collectA, onQueue: (q) => lost.a.push(...q.lost) });
  const B = await pairedLink(center, 'b', { collect: { capabilities: () => ({}), status: () => ({}), tasks: () => [] } });
  try {
    center.queue.add({ projectId: project.id, keys: ['DEV-1', 'DEV-2'] });
    assert.equal((await A.link.request('/cloud/v1/queue/claim', { projectId: project.id, families: ['claude'] })).entry, null, 'pending project hands out nothing');
    center.projects.accept(project.id, '');
    const got = (await A.link.request('/cloud/v1/queue/claim', { projectId: project.id, families: ['claude'] })).entry;
    assert.equal(got.key, 'DEV-1'); assert.equal(got.epoch, 1);
    const second = (await B.link.request('/cloud/v1/queue/claim', { projectId: project.id, families: ['claude'] })).entry;
    assert.equal(second.key, 'DEV-2', 'the other worker never gets the same ticket');
    assert.equal((await B.link.request('/cloud/v1/queue/claim', { projectId: project.id, families: ['claude'] })).entry, null);
    await assert.rejects(B.link.request('/cloud/v1/queue/release', { entryId: got.id, epoch: got.epoch, outcome: 'done' }), (e) => e.code === 'stale');
    // Veralteter Worker bekommt nichts: A meldet eine ältere Revision
    center.queue.add({ projectId: project.id, keys: ['DEV-3'] });
    center.projects.put({ id: project.id, name: 'P', open: { remote: 'https://example.invalid/p.git', baseBranch: 'dev' }, baseRevision: 1, by: { id: 'x', name: 'x' } });
    await A.link.refresh();
    const stale = await A.link.request('/cloud/v1/queue/claim', { projectId: project.id, families: ['claude'] });
    assert.equal(stale.entry, null); assert.match(stale.reason, /veraltet/);
    // Übergabe durch den Menschen: A hält den Eintrag in seiner Meldung, erfährt den Verlust
    state.claims = [{ entry: got.id, epoch: got.epoch }];
    center.queue.handOver(got.id);
    await A.link.refresh();
    const end = Date.now() + 2000; while (!lost.a.length && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(lost.a, [got.id]);
    await assert.rejects(A.link.request('/cloud/v1/queue/release', { entryId: got.id, epoch: got.epoch, outcome: 'done' }), (e) => e.code === 'stale');
    // Zugriff ohne Token
    assert.equal((await fetch(`${center.url}/cloud/v1/queue/claim`, { method: 'POST', body: '{}' })).status, 401);
  } finally { A.link.stop(); B.link.stop(); await center.close(); }
});

test('queue: handoff belongs to the reservation, is handed to the next worker, is dropped when the ticket is done', () => {
  const q = createQueue({});
  q.add({ projectId: P, keys: ['A-1'] });
  const a = q.claim({ workerId: 'w1', workerName: 'one', projectId: P, families: ['claude'] });
  assert.equal(a.handoffText, null);
  assert.throws(() => q.setHandoff({ workerId: 'w2', entryId: a.id, epoch: 1, text: 'x' }), (e) => e.code === 'stale');
  assert.throws(() => q.setHandoff({ workerId: 'w1', entryId: a.id, epoch: 1, text: '   ' }), /Handoff leer/);
  const big = `${'alt\n'.repeat(10000)}NEU`;
  const set = q.setHandoff({ workerId: 'w1', entryId: a.id, epoch: 1, text: big, branch: 'task/A-1', commit: 'abc1234' });
  assert.equal(set.handoff.commit, 'abc1234'); assert.ok(set.handoff.bytes <= 24_000);
  q.handOver(a.id);
  const b = q.claim({ workerId: 'w2', workerName: 'two', projectId: P, families: ['claude'] });
  assert.ok(b.handoffText.text.endsWith('NEU'), 'the newest entries survive truncation'); assert.equal(b.handoffText.branch, 'task/A-1'); assert.equal(b.handoffText.commit, 'abc1234');
  assert.equal(q.list()[0].handoff.by, 'one'); assert.equal(JSON.stringify(q.list()).includes('alt'), false, 'the list view carries no handoff text');
  assert.equal(q.release({ workerId: 'w2', entryId: b.id, epoch: b.epoch, outcome: 'done' }).handoff, null);
});

test('worker side: claims file, stale release counts as done, other errors are raised', async () => {
  const claims = createClaims(path.join(tmp(), 'cloud-claims.json'));
  claims.add({ id: 'e1', epoch: 2, project: P, key: 'DEV-1' });
  assert.deepEqual(claims.list().map((c) => [c.key, c.entry, c.epoch]), [['DEV-1', 'e1', 2]]);
  assert.equal(claims.removeEntry('e1').key, 'DEV-1'); assert.deepEqual(claims.list(), []); assert.equal(claims.removeEntry('e1'), null);
  const link = { request: async (p) => { if (p.endsWith('/claim')) return { entry: { id: 'e9', key: 'DEV-9', epoch: 1 } }; const e = new Error('x'); e.code = globalThis.__code; throw e; } };
  assert.equal((await claimNext({ link, projectId: P, families: ['claude'] })).key, 'DEV-9');
  globalThis.__code = 'stale'; assert.equal(await releaseClaim({ link, claim: { entry: 'e9', epoch: 1 }, outcome: 'done' }), 'stale');
  globalThis.__code = ''; await assert.rejects(releaseClaim({ link, claim: { entry: 'e9', epoch: 1 }, outcome: 'done' }), /x/);
});
