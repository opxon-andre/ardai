import fs from 'node:fs';
import path from 'node:path';
import { encryptSecrets, decryptSecrets, cleanSecrets, checkPassword, cleanOpen, contentHash } from './project-bundle.mjs';
import { readOpen, applyOpen, provisionProject } from '../project-setup.mjs';

// Projekt an die Zentrale senden, von dort importieren und aktuell halten (ardai cloud, Schritt 3).
// Senden: offener Teil (Remote, Branches, Ticketsystem, freigegebene Agent-Familien, abgeleitet aus der wirksamen Konfiguration) plus
// Zugangsdaten (Git, Jira), diese mit Passwort verschlüsselt. Importieren und Aktualisieren übernehmen den offenen Teil lokal
// (siehe project-setup.mjs); Zugangsdaten werden nie automatisch aktualisiert.
// Pro Projekt merkt sich <runtimeDir>/cloud-project.json: Projekt-ID der Zentrale, Revision und Hash des zuletzt abgeglichenen Stands.

const LINK_FILE = 'cloud-project.json';
const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const readText = (file) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } };

export const linkFile = (runtimeDir) => path.join(runtimeDir, LINK_FILE);
export const readLink = (runtimeDir) => readJson(linkFile(runtimeDir), null);
export function writeLink(runtimeDir, link) {
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.writeFileSync(linkFile(runtimeDir), `${JSON.stringify(link)}\n`, { mode: 0o600 });
}
// Hash des lokalen Stands in derselben Form, in der die Zentrale ihn bildet.
export const localHash = async (root, git) => contentHash(cleanOpen(await readOpen(root, git ? { git } : {})));

// Was dieser Worker für ein Projekt senden würde (ohne zu senden).
export async function collectExport({ root, env = process.env }) {
  const open = await readOpen(root);
  const secrets = cleanSecrets({
    gitUsername: env.ARDAI_GIT_TOKEN_FILE ? (env.ARDAI_GIT_USERNAME || 'git') : '', gitToken: env.ARDAI_GIT_TOKEN_FILE ? readText(env.ARDAI_GIT_TOKEN_FILE) : '',
    jiraEmail: env.ARDAI_JIRA_EMAIL, jiraToken: env.ARDAI_JIRA_TOKEN,
  });
  return { open, secrets, has: { git: Boolean(secrets.gitToken), jira: Boolean(secrets.jiraToken) } };
}

export async function sendProject({ link, runtimeDir, name, collected, password, includeSecrets = true }) {
  if (!collected.open.remote) throw new Error('Dieses Projekt hat kein Git-Remote (origin). Ohne Remote kann ein anderer Worker es nicht auschecken.');
  const known = readLink(runtimeDir);
  let envelope;
  if (includeSecrets && Object.keys(collected.secrets).length) { checkPassword(password); envelope = encryptSecrets(collected.secrets, password); }
  const body = { name, open: collected.open, ...(envelope ? { secrets: envelope } : {}) };
  let result;
  try { result = await link.request('/cloud/v1/projects/put', { ...(known?.id ? { id: known.id, baseRevision: known.revision } : {}), ...body }); }
  catch (error) {
    // In der Zentrale gelöscht: der Worker darf dasselbe Projekt neu einreichen (neue ID, wartet wieder auf Annahme).
    if (error.code !== 'unknown' || !known?.id) throw error;
    result = await link.request('/cloud/v1/projects/put', body);
  }
  const p = result.project;
  writeLink(runtimeDir, { id: p.id, revision: p.revision, hash: p.hash, name: p.name, syncedAt: new Date().toISOString(), status: 'current', centerStatus: p.status });
  return { ...p, secretsSent: Boolean(envelope) };
}

// Importiert ein Projekt der Zentrale. Das Passwort wird zuerst geprüft; vor dem Klonen ist nichts verändert.
export async function importProject({ link, id, password, targetDir, askpassScript, register, git, log = () => {} }) {
  const { project } = await link.request('/cloud/v1/projects/get', { id });
  const credentials = project.secrets ? decryptSecrets(project.secrets, password) : {};
  const done = await provisionProject({ name: project.name, remote: project.open.remote, credentials, settings: project.open, targetDir, askpassScript, register, ...(git ? { git } : {}), log });
  const runtime = done.registered?.runtimeDir || path.join(done.root, '.orchestrator');
  writeLink(runtime, { id: project.id, revision: project.revision, hash: project.hash, name: project.name, syncedAt: new Date().toISOString(), status: 'current' });
  log(`Import ${project.name}: fertig (${done.root}), Revision ${project.revision}`);
  return { ...done, revision: project.revision };
}

// Übernimmt die aktuelle Fassung der Zentrale in ein lokales Projekt (ohne Zugangsdaten). Überschreibt lokale Änderungen des offenen Teils.
export async function updateProject({ link, id, root, runtimeDir, git, log = () => {} }) {
  const { project } = await link.request('/cloud/v1/projects/get', { id });
  await applyOpen(root, project.open, git ? { git } : {});
  writeLink(runtimeDir, { id: project.id, revision: project.revision, hash: project.hash, name: project.name, syncedAt: new Date().toISOString(), status: 'current' });
  log(`Projekt ${project.name}: auf Revision ${project.revision} aktualisiert`);
  return { revision: project.revision, name: project.name };
}

// Gleicht ein lokales Projekt mit der Revisionsliste der Zentrale ab. Gibt den Zustand zurück:
//   current   gleiche Revision
//   outdated  Zentrale ist neuer, lokal nichts geändert (wird übernommen, wenn autoApply)
//   conflict  Zentrale ist neuer und lokal wurde geändert (der Mensch entscheidet)
//   ahead     lokal geändert, Zentrale unverändert (kann gesendet werden)
export async function reconcile({ link, centerList, root, runtimeDir, autoApply = false, git, log = () => {} }) {
  const known = readLink(runtimeDir);
  if (!known?.id) return null;
  const center = centerList.find((p) => p.id === known.id);
  if (!center) { writeLink(runtimeDir, { ...known, status: 'removed' }); return 'removed'; }
  // Noch nicht angenommen: nichts abzugleichen, nur den Stand der Annahme merken.
  if (center.status === 'pending') { if (known.centerStatus !== 'pending') writeLink(runtimeDir, { ...known, centerStatus: 'pending' }); return 'pending'; }
  if (known.centerStatus && known.centerStatus !== 'accepted') { known.centerStatus = 'accepted'; writeLink(runtimeDir, known); }
  const changedLocally = (await localHash(root, git)) !== known.hash;
  let status;
  if (center.revision > known.revision) {
    if (!changedLocally && autoApply) { await updateProject({ link, id: known.id, root, runtimeDir, git, log }); return 'current'; }
    status = changedLocally ? 'conflict' : 'outdated';
  } else status = changedLocally ? 'ahead' : 'current';
  if (status !== known.status || center.revision !== known.centerRevision) writeLink(runtimeDir, { ...known, status, centerRevision: center.revision });
  return status;
}
