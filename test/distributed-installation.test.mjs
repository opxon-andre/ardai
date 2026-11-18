import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';
import { installationEnvironment, secretReferences } from '../lib/distributed/installation.mjs';

test('empty installation offers optional examples and creates its first project through the authenticated UI API', async (t) => {
  const root = fs.mkdtempSync('/tmp/ardai-empty-installation-');
  const store = new InstallationStore(root); initializeWorker(store);
  const definition = { name: 'Optional example', repository: { url: 'https://example.org/sample.git', baseBranch: 'main', integrationBranch: 'integration' } };
  fs.mkdirSync(path.join(root, 'examples'));
  fs.writeFileSync(path.join(root, 'examples/sample.json'), JSON.stringify(definition));
  fs.mkdirSync(path.join(root, 'secrets'));
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(root, 'secrets/ui_token'), token);
  fs.writeFileSync(path.join(root, '.env'), 'ARDAI_UI_TOKEN_FILE=ui_token\n');
  const service = await serveInstallation(store, { host: '127.0.0.1', port: 0, env: {}, log: () => {} });
  t.after(async () => { await service.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const headers = { 'X-Orchestrator-Token': token, 'Content-Type': 'application/json' };
  const status = await fetch(new URL('/api/distributed', service.url), { headers }).then((r) => r.json());
  assert.deepEqual(status.projects, []);
  assert.equal(status.projectTemplates[0].definition.name, definition.name);
  assert.equal(service.tokenFile, path.join(root, 'secrets/ui_token'));
  assert.equal(fs.readFileSync(service.tokenFile, 'utf8'), token, 'existing secret is unchanged');
  const html = await fetch(service.url, { headers }).then((r) => r.text());
  assert.match(html, /id="project-form"/);
  assert.doesNotMatch(html, /\bDEV\b/i);
  // Exercise the delivered form, including HTTP LAN browsers where
  // crypto.randomUUID is unavailable. Selecting a template must not save it.
  class Element {
    constructor() { this.children = []; this.value = ''; this.open = false; }
    replaceChildren() { this.children = []; } append(child) { this.children.push(child); }
    reset() {} showModal() { this.open = true; } close() { this.open = false; this.onclose?.(); }
  }
  const ids = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map((m) => [m[1], new Element()]));
  let posted;
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: (id) => ids[id] || null, createElement: () => new Element() },
    localStorage: { getItem: () => null, setItem: () => {} },
    crypto: { getRandomValues: (bytes) => crypto.webcrypto.getRandomValues(bytes) },
    setInterval: () => {},
    fetch: async (_url, init) => {
      if (init.method === 'POST') posted = JSON.parse(init.body);
      return { ok: true, json: async () => init.method === 'POST' ? { ok: true, message: 'Projekt angelegt.' } : status };
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ids['project-template'].value, '', 'no template selected at boot');
  assert.equal(posted, undefined);
  ids['project-template'].value = 'sample.json'; ids['project-template'].onchange();
  assert.equal(ids['project-name'].value, definition.name);
  assert.equal(posted, undefined, 'selecting an example does not create a project');
  await ids['project-form'].onsubmit({ preventDefault() {} });
  assert.match(posted.requestId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(posted.definition, definition);
  const body = { requestId: crypto.randomUUID(), definition: { ...definition, name: 'My first project' } };
  const create = (value, auth = headers) => fetch(new URL('/api/distributed-project-create', service.url), { method: 'POST', headers: auth, body: JSON.stringify(value) });
  assert.equal((await create(body, { 'Content-Type': 'application/json' })).status, 403);
  const first = await (await create(body)).json();
  assert.equal(first.ok, true);
  const retry = await (await create(body)).json();
  assert.equal(retry.data.projectId, first.data.projectId);
  assert.equal(store.list('project').length, 1, 'retry does not duplicate a project');
  assert.equal(store.list('project')[0].definition.name, 'My first project');
  assert.equal((await create({ ...body, definition })).status, 400, 'changed retry cannot overwrite the original');
});

test('installation .env retains legacy secret references and does not expose their contents', (t) => {
  const root = fs.mkdtempSync('/tmp/ardai-existing-secrets-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'secrets'));
  fs.writeFileSync(path.join(root, 'secrets/git_token'), 'private-existing-value');
  fs.writeFileSync(path.join(root, '.env'), 'ARDAI_SECRETS_PATH=${INSTALL_ROOT}/secrets\nARDAI_GIT_TOKEN_FILE=git_token # valid old reference\n');
  const env = installationEnvironment(root, { INSTALL_ROOT: root });
  assert.deepEqual(secretReferences(root, env).git, { available: true, reference: 'git_token' });
  assert.equal(env.ARDAI_GIT_TOKEN, undefined);
  assert.doesNotMatch(JSON.stringify(secretReferences(root, env)), /private-existing-value/);
});
