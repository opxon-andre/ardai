import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';

test('conflict dialog closes locally, remains findable and reopens only for changed evidence', async (t) => {
  const root = fs.mkdtempSync('/tmp/ardai-conflict-ui-'), store = new InstallationStore(root); initializeWorker(store);
  const service = await serveInstallation(store, { port: 0, host: '127.0.0.1', log: () => {} });
  t.after(async () => { await service.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const html = await fetch(service.url).then((r) => r.text());
  class Element {
    constructor() { this.children = []; this.open = false; this.textContent = ''; }
    replaceChildren() { this.children = []; } append(child) { this.children.push(child); } appendChild(child) { this.append(child); }
    showModal() { this.open = true; } close() { this.open = false; this.onclose?.(); }
  }
  const ids = Object.fromEntries(['connection', 'workers', 'projects', 'delivery', 'tasks', 'providers', 'conflicts', 'conflict-dialog', 'conflict-close', 'conflict-text', 'error'].map((id) => [id, new Element()]));
  const storage = new Map(), methods = []; let refresh;
  const notice = { taskId: 'T1', fingerprint: 'a'.repeat(64), code: 'ownership_conflict', evidence: { branch: 'task/T1' } };
  const state = { connected: false, paired: false, workers: [], projects: [], tasks: [], blockedMessages: [], pendingMessages: 0, conflicts: [notice] };
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: (id) => ids[id] || null, createElement: () => new Element() },
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    fetch: async (_url, init) => { methods.push(init.method); return { ok: true, json: async () => state }; },
    setInterval: (fn) => { refresh = fn; },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ids['conflict-dialog'].open, true);
  const calls = methods.length; ids['conflict-close'].onclick();
  assert.equal(ids['conflict-dialog'].open, false); assert.equal(methods.length, calls, 'closing sends no control action');
  await refresh(); assert.equal(ids['conflict-dialog'].open, false, 'unchanged evidence stays dismissed');
  ids.conflicts.children[0].onclick(); assert.equal(ids['conflict-dialog'].open, true, 'ticket hint remains accessible');
  ids['conflict-close'].onclick();
  state.conflicts = [{ ...notice, fingerprint: 'b'.repeat(64), evidence: { branch: 'task/T1', commit: 'c'.repeat(40) } }];
  await refresh(); assert.equal(ids['conflict-dialog'].open, true, 'changed evidence may open a fresh notice');
  assert.ok(methods.every((method) => method === 'GET'));
});
