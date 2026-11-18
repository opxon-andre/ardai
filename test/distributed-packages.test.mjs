import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createWorkerPackage } from '../lib/distributed/packages.mjs';
import { InstallationStore } from '../lib/distributed/store.mjs';

test('individual worker packages copy only explicitly selected credentials and include usable source/Compose instructions', (t) => {
  const root = fs.mkdtempSync('/tmp/ardai-packages-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const selected = path.join(root, 'selected'), unselected = path.join(root, 'unselected');
  fs.writeFileSync(selected, 'selected-secret'); fs.writeFileSync(unselected, 'do-not-copy');
  const node = createWorkerPackage({ destination: path.join(root, 'node'), kind: 'node', secretFiles: { jira_token: selected } });
  const container = createWorkerPackage({ destination: path.join(root, 'container'), kind: 'container' });
  assert.notEqual(node.workerId, container.workerId);
  assert.equal(fs.readFileSync(path.join(node.destination, 'installation/secrets/jira_token'), 'utf8'), 'selected-secret');
  assert.equal(fs.statSync(path.join(node.destination, 'installation/secrets/jira_token')).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(node.destination, 'app/package-lock.json')), true);
  assert.equal(fs.existsSync(path.join(node.destination, 'app/.env')), false);
  assert.equal(fs.existsSync(path.join(node.destination, 'app/secrets')), false);
  const compose = JSON.parse(fs.readFileSync(path.join(container.destination, 'compose.yaml')));
  assert.deepEqual(compose.services.worker.command.slice(0, 2), ['distributed', 'serve']);
  assert.deepEqual(compose.services.worker.ports, ['4711:4711']);
  assert.equal(fs.existsSync(path.join(container.destination, 'installation/secrets')), false);
  const store = new InstallationStore(path.join(container.destination, 'installation'));
  try { assert.equal(store.get('connection', 'central'), null); } finally { store.close(); }
  assert.throws(() => createWorkerPackage({ destination: node.destination, kind: 'node' }), /existiert/);
  fs.symlinkSync(selected, path.join(root, 'link'));
  assert.throws(() => createWorkerPackage({ destination: path.join(root, 'bad'), kind: 'node', secretFiles: { token: path.join(root, 'link') } }), /Ungültig/);
});
