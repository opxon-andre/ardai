import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { message, baseTopic, requireId, fingerprint } from './protocol.mjs';
import { normalizeRemote } from '../state-sync.mjs';

const SHARED = new Set(['name', 'repository', 'jira', 'settings']);
const SETTINGS = new Set(['language', 'tickSeconds', 'checkpointMinutes', 'pushCheckpoints', 'pushSteps', 'maxRunMinutes', 'maxAttempts', 'budget', 'phaseTests', 'scheduling', 'agentRules']);
function object(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function noSecrets(value) {
  if (!object(value) && !Array.isArray(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (/^(?:__proto__|constructor|prototype|password|token|apiKey|secret|credentials|.*_FILE)$/i.test(key)) throw new Error('Zugangsdaten und lokale Secret-Verweise gehören nicht in die Projektdefinition.');
    noSecrets(child);
  }
}
export function validateDefinition(definition) {
  if (!object(definition) || Object.keys(definition).some((k) => !SHARED.has(k))) throw new Error('Ungültige gemeinsame Projekteinstellungen.');
  const { name, repository, jira, settings } = definition;
  if (typeof name !== 'string' || !name.trim() || name.length > 120 || !object(repository)) throw new Error('Projektname und Repository erforderlich.');
  if (Object.keys(repository).some((k) => !['url', 'remote', 'integrationBranch', 'baseBranch'].includes(k))) throw new Error('Ungültige Repository-Einstellungen.');
  if (typeof repository.url !== 'string' || !repository.url || /[\s\x00-\x1f]/.test(repository.url)) throw new Error('Repository-Adresse erforderlich.');
  if (/^[a-z]+:\/\//i.test(repository.url)) {
    const url = new URL(repository.url);
    if (!['https:', 'ssh:'].includes(url.protocol) || url.password || url.protocol === 'https:' && url.username || url.search || url.hash) throw new Error('Repository-Adresse darf keine Zugangsdaten enthalten.');
  } else if (!/^[\w.-]+@[\w.-]+:[\w./-]+$/.test(repository.url)) throw new Error('HTTPS- oder SSH-Repository erforderlich.');
  for (const branch of ['integrationBranch', 'baseBranch']) {
    if (typeof repository[branch] !== 'string' || !repository[branch] || repository[branch].startsWith('-')) throw new Error('Integration- und Basisbranch erforderlich.');
    const ref = repository[branch];
    if (ref === '@' || /[\x00-\x20\x7f~^:?*\[\]\\]/.test(ref) || ref.includes('..') || ref.includes('@{') || ref.endsWith('.') || ref.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.lock'))) throw new Error('Ungültiger Git-Branch.');
  }
  if (repository.remote !== undefined && !/^[a-zA-Z0-9][\w.-]*$/.test(repository.remote)) throw new Error('Ungültiger Git-Remote-Name.');
  if (jira !== undefined) {
    if (!object(jira) || Object.keys(jira).some((k) => !['baseUrl', 'cloudId', 'projectKey'].includes(k))) throw new Error('Ungültiger Jira-Bezug.');
    const url = new URL(jira.baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || typeof jira.projectKey !== 'string' || !jira.projectKey) throw new Error('Ungültiger Jira-Bezug.');
  }
  if (settings !== undefined && (!object(settings) || Object.keys(settings).some((k) => !SETTINGS.has(k)))) throw new Error('Lokale Pfade/Agenteninstallation dürfen nicht zentral verteilt werden.');
  for (const key of ['tickSeconds', 'checkpointMinutes', 'maxRunMinutes', 'maxAttempts']) if (settings?.[key] !== undefined && (!Number.isFinite(settings[key]) || settings[key] <= 0)) throw new Error('Ungültige zeitliche Einstellung oder Versuchszahl.');
  noSecrets(definition);
  if (Buffer.byteLength(JSON.stringify(definition)) > 128 * 1024) throw new Error('Projektdefinition zu groß.');
  return structuredClone(definition);
}
export function createProject(store, definition) {
  definition = validateDefinition(definition);
  const self = store.get('installation', 'self');
  if (!self) throw new Error('Installation zuerst initialisieren.');
  const projectId = crypto.randomUUID();
  return store.put('project', projectId, { projectId, authority: { kind: self.role === 'central' ? 'central' : 'local', id: self.installationId || self.workerId }, revision: 1, definition });
}
export function createProjectRequest(store, definition, requestId) {
  requireId(requestId);
  const validated = validateDefinition(definition);
  return store.receive(`project-create:${requestId}`, fingerprint(validated), () => createProject(store, validated)).result;
}
export function consentProjectTransfer(store, projectId, centralId, expectedRevision) {
  requireId(projectId); requireId(centralId);
  const self = store.get('installation', 'self'), project = store.get('project', projectId);
  if (self?.role !== 'worker' || project?.authority.kind !== 'local' || project.authority.id !== self.workerId || project.revision !== expectedRevision) throw new Error('revision_conflict');
  store.put('project-transfer', projectId, { projectId, centralId, expectedRevision, previousAuthority: project.authority });
}
export function adoptProject(store, exported, expectedRevision) {
  const self = store.get('installation', 'self');
  requireId(exported.projectId); requireId(exported.authority?.id);
  const definition = validateDefinition(exported.definition);
  if (self?.role !== 'central' || exported.authority.kind !== 'local' || exported.revision !== expectedRevision || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new Error('Ungültige explizite Projektübernahme.');
  return store.transaction(() => {
    if (store.get('project', exported.projectId)) throw new Error('revision_conflict');
    const next = { projectId: exported.projectId, authority: { kind: 'central', id: self.installationId }, revision: expectedRevision + 1, definition,
      transfer: { previousAuthority: exported.authority, previousRevision: expectedRevision } };
    return store.put('project', next.projectId, next);
  });
}
export function updateProject(store, projectId, expectedRevision, definition) {
  requireId(projectId); definition = validateDefinition(definition);
  return store.transaction(() => {
    const current = store.get('project', projectId), self = store.get('installation', 'self');
    if (!current) throw new Error('Unbekanntes Projekt.');
    if (current.authority.id !== (self.installationId || self.workerId)) throw new Error('Gemeinsame Einstellungen werden ausschließlich von der zuständigen Stelle geändert.');
    if (store.get('project-transfer', projectId)?.state === 'pending') throw new Error('Projektübertragung zuerst auf der Zentrale annehmen oder ablehnen.');
    if (current.revision !== expectedRevision) throw new Error('revision_conflict');
    const next = { ...current, definition, revision: current.revision + 1 };
    store.put('project', projectId, next);
    for (const assignment of store.list('project-assignment').filter((a) => a.projectId === projectId)) enqueueDefinition(store, next, assignment.registrationId);
    return next;
  });
}
function enqueueDefinition(store, project, registrationId) {
  const self = store.get('installation', 'self'), registration = store.get('registration', registrationId);
  if (!registration || !['active', 'registered'].includes(registration.state)) throw new Error('Aktive Registrierung erforderlich.');
  const m = message('project.definition', { kind: 'central', id: self.installationId }, { kind: 'worker', id: registration.workerId }, project.revision, project, { registrationId, projectId: project.projectId });
  store.enqueue(`${baseTopic(self.installationId)}/workers/${registration.workerId}/inbox`, m);
}
export function assignProject(store, projectId, registrationId) {
  const transfer = store.get('dispatcher-transfer', projectId);
  if (transfer && !['completed', 'aborted'].includes(transfer.phase)) throw new Error('Dispatcher-Wechsel zuerst abschließen.');
  requireId(projectId); requireId(registrationId);
  return store.transaction(() => {
    const project = store.get('project', projectId), self = store.get('installation', 'self');
    if (self?.role !== 'central' || project?.authority.id !== self.installationId) throw new Error('Zentral verwaltetes Projekt erforderlich.');
    store.put('project-assignment', `${projectId}:${registrationId}`, { projectId, registrationId });
    enqueueDefinition(store, project, registrationId);
  });
}
// Called inside the inbound MQTT transaction; no I/O or filesystem changes here.
export function applyDefinition(store, m) {
  if (store.get('installation', 'self')?.role !== 'worker' || m.sender.kind !== 'central') throw new Error('Unberechtigte Projektdefinition.');
  const p = m.payload;
  requireId(p.projectId);
  const definition = validateDefinition(p.definition);
  if (p.projectId !== m.projectId || p.authority?.kind !== 'central' || p.authority.id !== m.sender.id || p.revision !== m.revision) throw new Error('Unberechtigte Projektdefinition.');
  const current = store.get('project', p.projectId);
  if (current) {
    if (current.authority.kind !== 'central' || current.authority.id !== m.sender.id) {
      const consent = store.get('project-transfer', p.projectId);
      if (current.authority.kind !== 'local' || !consent || consent.centralId !== m.sender.id || consent.expectedRevision !== current.revision || p.transfer?.previousRevision !== current.revision || fingerprint(p.transfer?.previousAuthority) !== fingerprint(current.authority)) throw new Error('Projektzuständigkeit erfordert explizite Übernahme.');
      if (p.revision <= current.revision) throw new Error('revision_conflict');
      store.delete('project-transfer', p.projectId);
      if (consent.requestId) {
        const history = store.get('project-transfer-history', consent.requestId);
        if (history) store.put('project-transfer-history', consent.requestId, { ...history, state: 'completed' });
      }
    }
    if (p.revision < current.revision) return { outcome: 'stale' };
    if (p.revision === current.revision) {
      if (fingerprint(definition) !== fingerprint(current.definition)) throw new Error('revision_conflict');
      return { outcome: 'duplicate' };
    }
  }
  store.put('project', p.projectId, { projectId: p.projectId, authority: p.authority, revision: p.revision, definition });
  return { outcome: 'applied' };
}
function overlaps(a, b) { const rel = path.relative(a, b); return !rel || rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel); }
export function bindProject(store, projectId, { clone, worktrees, secretsFile = null, agentConfigFile = null }) {
  requireId(projectId);
  if (store.get('installation', 'self')?.role !== 'worker' || !store.get('project', projectId)) throw new Error('Lokal bekannte Projektdefinition auf einem Worker erforderlich.');
  if (![clone, worktrees].every((p) => typeof p === 'string' && path.isAbsolute(p))) throw new Error('Absolute lokale Klon- und Worktree-Pfade angeben.');
  const realClone = fs.realpathSync(clone);
  const gitRoot = execFileSync('git', ['-C', realClone, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  if (fs.realpathSync(gitRoot) !== realClone) throw new Error('Klon muss eine Git-Projektwurzel sein.');
  const repository = store.get('project', projectId).definition.repository;
  let remoteUrl;
  try { remoteUrl = execFileSync('git', ['-C', realClone, 'remote', 'get-url', repository.remote || 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { throw new Error('Konfiguriertes Git-Remote fehlt im lokalen Klon.'); }
  if (normalizeRemote(remoteUrl) !== normalizeRemote(repository.url)) throw new Error('Lokaler Klon gehört zu einem anderen Repository.');
  // Resolve existing ancestors too, so symlinks cannot disguise overlapping paths.
  let parent = path.resolve(worktrees), suffix = [];
  while (!fs.existsSync(parent)) { suffix.unshift(path.basename(parent)); parent = path.dirname(parent); }
  const realWorktrees = path.join(fs.realpathSync(parent), ...suffix);
  const paths = [realClone, realWorktrees];
  if (overlaps(realClone, realWorktrees) || overlaps(realWorktrees, realClone)) throw new Error('Klon und Worktrees müssen getrennt liegen.');
  for (const binding of store.list('project-binding').filter((b) => b.projectId !== projectId)) {
    for (const a of paths) for (const b of [binding.clone, binding.worktrees]) if (overlaps(a, b) || overlaps(b, a)) throw new Error('Projektverzeichnisse überschneiden sich.');
  }
  for (const file of [secretsFile, agentConfigFile].filter(Boolean)) {
    if (!path.isAbsolute(file) || !fs.statSync(file).isFile()) throw new Error('Vorhandene absolute lokale Konfigurations-/Secret-Datei erforderlich.');
    if (overlaps(realClone, fs.realpathSync(file))) throw new Error('Installationszugänge müssen außerhalb des Klons liegen.');
  }
  const binding = { projectId, clone: realClone, worktrees: realWorktrees, secretsFile, agentConfigFile };
  return store.put('project-binding', projectId, binding);
}
// Each call returns a detached in-memory configuration. A running execution
// keeps its object while a new start/reload can load the newest local definition.
export function projectConfiguration(store, projectId) {
  const project = store.get('project', projectId), binding = store.get('project-binding', projectId);
  if (!project || !binding) throw new Error('Projekt ist lokal noch nicht eingerichtet.');
  const d = project.definition;
  return { projectId, clone: binding.clone, secretsFile: binding.secretsFile, agentConfigFile: binding.agentConfigFile,
    config: { schemaVersion: 2, checkpointMinutes: 15, pushSteps: false, pushCheckpoints: true, ...structuredClone(d.settings || {}), remote: d.repository.remote || 'origin', integrationBranch: d.repository.integrationBranch, baseBranch: d.repository.baseBranch,
      ...(d.jira ? { jiraBaseUrl: d.jira.baseUrl, source: { type: 'jira', cloudId: d.jira.cloudId || '' } } : {}),
      worktreeRoot: binding.worktrees, runtimeDir: path.join(binding.clone, '.ardai/.orchestrator'), resultsDir: path.join(binding.clone, '.ardai/.orchestrator/results') } };
}
