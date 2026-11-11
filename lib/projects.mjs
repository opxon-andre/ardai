import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadProject, projectIdentity } from './project.mjs';
import { readJson, writeJsonAtomic, sh } from './util.mjs';
import { localAddresses } from './network.mjs';
import { loadEnvironment } from './environment.mjs';
import { withFileLock } from './file-lock.mjs';

export const registryFile = (env = process.env) => path.resolve(env.ARDAI_PROJECTS_FILE || path.join(os.homedir(), '.ardai', 'projects.json'));
export function projectList(file = registryFile()) {
  const data = readJson(file, { version: 1, projects: [] });
  if (data.version !== 1 || !Array.isArray(data.projects)) throw new Error('Ungültiges Projektverzeichnis.');
  return data.projects;
}

function overlap(a, b) {
  const rel = path.relative(a, b);
  return !rel || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function descriptor(root, name) {
  const discovered = loadProject({ cwd: root, env: {} });
  const env = {};
  loadEnvironment({ cwd: discovered.repoRoot, env });
  const project = loadProject({ cwd: discovered.repoRoot, env });
  const actualRoot = fs.realpathSync(project.repoRoot);
  const gitRoot = sh('git', ['-C', actualRoot, 'rev-parse', '--show-toplevel']).stdout;
  if (projectIdentity(gitRoot) !== project.projectId) throw new Error('Ein Projekt muss das Hauptverzeichnis eines eigenen Git-Repositories sein.');
  const display = name?.trim() || path.basename(actualRoot);
  if (display.length > 120) throw new Error('Projektname zu lang (maximal 120 Zeichen).');
  return { id: project.projectId, name: display, root: actualRoot, runtimeDir: project.runtimeDir, worktreeRoot: path.resolve(actualRoot, project.config.worktreeRoot) };
}

function assertSeparate(entry, others) {
  for (const other of others) {
    if (entry.id === other.id) continue;
    for (const a of [entry.runtimeDir, entry.worktreeRoot]) {
      for (const b of [other.runtimeDir, other.worktreeRoot]) {
        if (overlap(a, b) || overlap(b, a)) throw new Error(`Projektverzeichnisse überschneiden sich mit ${other.name}. Bitte eigene runtimeDir/worktreeRoot konfigurieren.`);
      }
    }
  }
}

function updateRegistry(file, update) {
  return withFileLock(file, () => {
    const entries = update(projectList(file));
    writeJsonAtomic(file, { version: 1, projects: entries });
  }, 'Projektverzeichnis wird gerade aktualisiert. Bitte erneut versuchen.');
}

export function addProjects(inputs, file = registryFile()) {
  const added = inputs.map(({ root, name }) => {
    if (typeof root !== 'string' || !root.trim()) throw new Error('Repository-Pfad angeben.');
    return descriptor(path.resolve(root), name);
  });
  updateRegistry(file, (entries) => {
    const unique = new Map();
    for (const entry of added) if (!unique.has(entry.id)) unique.set(entry.id, entry);
    const merged = [...entries.filter((p) => !unique.has(p.id)), ...unique.values()];
    for (const entry of added) assertSeparate(entry, merged);
    return merged;
  });
  return added;
}

export function addProject(root, name, file = registryFile()) {
  return addProjects([{ root, name }], file)[0];
}

export function removeProject(id, file = registryFile()) {
  updateRegistry(file, (entries) => {
    if (!entries.some((p) => p.id === id)) throw new Error('Unbekanntes Projekt.');
    return entries.filter((p) => p.id !== id);
  });
}

// Do not carry the previous repository's configuration or Jira credentials into
// another project. loadEnvironment reloads that repository's own .env/secrets.
export function projectEnvironment(env = process.env) {
  const next = { ...env };
  for (const name of (env.ARDAI_DOTENV_KEYS || '').split(',').filter(Boolean)) delete next[name];
  for (const name of (env.ARDAI_FILE_SECRET_NAMES || '').split(',').filter(Boolean)) delete next[name];
  for (const key of Object.keys(next)) {
    if (/^(ORCHESTRATOR_|ARDAI_(JIRA_|UI_|RELOAD|SUPERVISED|DOTENV_|FILE_SECRET_NAMES))/.test(key)) delete next[key];
  }
  return next;
}

async function liveUrl(entry) {
  const endpoint = readJson(path.join(entry.runtimeDir, 'ui-endpoint.json'), null);
  if (!endpoint || endpoint.projectId !== entry.id) return null;
  const url = new URL(endpoint.url);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]', ...localAddresses()].includes(url.hostname) || url.username || url.password) return null;
  try {
    const response = await fetch(new URL('/api/project', url), { headers: { 'X-Orchestrator-Token': url.searchParams.get('t') }, signal: AbortSignal.timeout(1000), redirect: 'error' });
    return response.ok && (await response.json()).id === entry.id ? url.href : null;
  } catch { return null; }
}

const opening = new Map();
export async function openProject(id, { file = registryFile(), env = process.env, host } = {}) {
  if (opening.has(id)) return opening.get(id);
  const operation = (async () => {
    const entries = projectList(file), registered = entries.find((p) => p.id === id);
    if (!registered) throw new Error('Unbekanntes Projekt.');
    const entry = descriptor(registered.root, registered.name);
    assertSeparate(entry, entries);
    const existing = await liveUrl(entry);
    if (existing) return existing;
    fs.mkdirSync(entry.runtimeDir, { recursive: true });
    const output = fs.openSync(path.join(entry.runtimeDir, 'project-ui.log'), 'a');
    let child;
    try {
      child = spawn(process.execPath, [fileURLToPath(new URL('../orchestrator.mjs', import.meta.url)), 'serve', '--no-open'], {
        cwd: entry.root, env: { ...projectEnvironment(env), ARDAI_PROJECTS_FILE: file, ...(host ? { ARDAI_UI_HOST: host } : {}) }, detached: true,
        stdio: ['ignore', output, output], windowsHide: true,
      });
    } finally { fs.closeSync(output); }
    let failed;
    child.on('error', (error) => { failed = error; });
    child.unref();
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (failed || child.exitCode !== null) throw new Error(`Projektoberfläche konnte nicht starten. Siehe ${path.join(entry.runtimeDir, 'project-ui.log')}`);
      const url = await liveUrl(entry);
      if (url) return url;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    child.kill();
    throw new Error('Zeitüberschreitung beim Öffnen des Projekts.');
  })();
  opening.set(id, operation);
  try { return await operation; } finally { opening.delete(id); }
}
