import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { createProject, updateProject, assignProject, applyDefinition, bindProject, projectConfiguration, adoptProject, consentProjectTransfer } from '../lib/distributed/projects.mjs';

const definition = (name = 'Example') => ({ name, repository: { url: 'https://example.org/team/project.git', baseBranch: 'main', integrationBranch: 'integration' }, jira: { baseUrl: 'https://example.atlassian.net', projectKey: 'EX' }, settings: { checkpointMinutes: 15 } });
function fixture(t, central = false) {
  const root = fs.mkdtempSync('/tmp/ardai-project-definitions-');
  const store = new InstallationStore(path.join(root, 'installation'));
  if (central) store.put('installation', 'self', { role: 'central', installationId: crypto.randomUUID() });
  else initializeWorker(store);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { store, root };
}
test('project identity is independent of names and local paths; update uses compare-and-swap', (t) => {
  const { store } = fixture(t, true);
  const a = createProject(store, definition()), b = createProject(store, definition());
  assert.notEqual(a.projectId, b.projectId);
  const next = updateProject(store, a.projectId, 1, definition('Renamed'));
  assert.equal(next.projectId, a.projectId); assert.equal(next.revision, 2);
  assert.throws(() => updateProject(store, a.projectId, 1, definition('Stale writer')), /revision_conflict/);
  assert.equal(store.get('project', a.projectId).definition.name, 'Renamed');
});
test('central assignment and outgoing definition commit atomically; inactive credentials receive no project', (t) => {
  const { store } = fixture(t, true), project = createProject(store, definition()), registrationId = crypto.randomUUID();
  assert.throws(() => assignProject(store, project.projectId, registrationId), /Registrierung/);
  assert.deepEqual(store.list('project-assignment'), []); assert.deepEqual(store.pending(), []);
  store.put('registration', registrationId, { workerId: crypto.randomUUID(), registrationId, state: 'active' });
  assignProject(store, project.projectId, registrationId);
  assert.equal(store.pending()[0].message.payload.projectId, project.projectId);
  updateProject(store, project.projectId, 1, definition('v2'));
  assert.equal(store.pending()[1].message.revision, 2);
});
test('worker keeps central definitions offline and rejects competing authorities, old versions and changed equal versions', (t) => {
  const { store } = fixture(t), centralId = crypto.randomUUID(), projectId = crypto.randomUUID();
  const payload = { projectId, authority: { kind: 'central', id: centralId }, revision: 2, definition: definition() };
  const m = { projectId, sender: { kind: 'central', id: centralId }, revision: 2, payload };
  assert.equal(applyDefinition(store, m).outcome, 'applied');
  assert.equal(applyDefinition(store, m).outcome, 'duplicate');
  assert.equal(applyDefinition(store, { ...m, revision: 1, payload: { ...payload, revision: 1 } }).outcome, 'stale');
  assert.throws(() => applyDefinition(store, { ...m, payload: { ...payload, definition: definition('different') } }), /revision_conflict/);
  assert.throws(() => updateProject(store, projectId, 2, definition('local change')), /zuständigen/);
  const another = new InstallationStore(store.root);
  try { assert.deepEqual(another.get('project', projectId), payload); } finally { another.close(); }
});
test('shared definitions reject secrets, local installation settings and credential-bearing remotes', (t) => {
  const { store } = fixture(t);
  assert.throws(() => createProject(store, { ...definition(), secrets: 'file' }), /Projekteinstellungen/);
  assert.throws(() => createProject(store, { ...definition(), settings: { worktreeRoot: '/tmp/shared' } }), /Pfade/);
  assert.throws(() => createProject(store, { ...definition(), settings: { budget: { apiKey: 'private' } } }), /Zugangsdaten/);
  assert.throws(() => createProject(store, { ...definition(), repository: { ...definition().repository, url: 'https://token@example.org/repo' } }), /Zugangsdaten/);
});
test('local-to-central adoption preserves IDs and requires explicit local consent for the exact local revision', (t) => {
  const { store: worker } = fixture(t), { store: central } = fixture(t, true);
  const local = createProject(worker, definition('Local'));
  const adopted = adoptProject(central, local, local.revision);
  const sender = { kind: 'central', id: central.get('installation', 'self').installationId };
  const m = { projectId: local.projectId, sender, revision: adopted.revision, payload: adopted };
  assert.throws(() => applyDefinition(worker, m), /explizite Übernahme/);
  consentProjectTransfer(worker, local.projectId, sender.id, local.revision);
  assert.equal(applyDefinition(worker, m).outcome, 'applied');
  assert.equal(worker.get('project', local.projectId).authority.id, sender.id);
  assert.equal(worker.get('project-transfer', local.projectId), null);
  assert.throws(() => updateProject(worker, local.projectId, adopted.revision, definition('Forbidden')), /zuständigen/);
  const changedLocal = createProject(worker, definition('Changed'));
  const changedAdopted = adoptProject(central, changedLocal, 1);
  consentProjectTransfer(worker, changedLocal.projectId, sender.id, 1);
  updateProject(worker, changedLocal.projectId, 1, definition('Locally modified'));
  assert.throws(() => applyDefinition(worker, { projectId: changedLocal.projectId, sender, revision: 2, payload: changedAdopted }), /explizite Übernahme/);
});
test('two projects have separate paths and detached per-start configuration, with no central connection needed', (t) => {
  const { store, root } = fixture(t);
  const a = createProject(store, definition('A')), b = createProject(store, definition('B'));
  const cloneA = path.join(root, 'a'), cloneB = path.join(root, 'b');
  for (const clone of [cloneA, cloneB]) {
    fs.mkdirSync(clone); execFileSync('git', ['init', '-q', clone]);
    execFileSync('git', ['-C', clone, 'remote', 'add', 'origin', definition().repository.url]);
  }
  bindProject(store, a.projectId, { clone: cloneA, worktrees: path.join(root, 'worktrees-a') });
  assert.throws(() => bindProject(store, b.projectId, { clone: cloneB, worktrees: path.join(root, 'worktrees-a/nested') }), /überschneiden/);
  bindProject(store, b.projectId, { clone: cloneB, worktrees: path.join(root, 'worktrees-b') });
  execFileSync('git', ['-C', cloneB, 'remote', 'set-url', 'origin', 'https://example.org/wrong.git']);
  assert.throws(() => bindProject(store, b.projectId, { clone: cloneB, worktrees: path.join(root, 'worktrees-b') }), /anderen Repository/);
  const runningConfiguration = projectConfiguration(store, a.projectId);
  updateProject(store, a.projectId, 1, { ...definition('A'), settings: { checkpointMinutes: 30 } });
  assert.equal(runningConfiguration.config.checkpointMinutes, 15);
  assert.equal(projectConfiguration(store, a.projectId).config.checkpointMinutes, 30);
  assert.notEqual(runningConfiguration.config.runtimeDir, projectConfiguration(store, b.projectId).config.runtimeDir);
  assert.equal(store.get('connection', 'central'), null);
});
