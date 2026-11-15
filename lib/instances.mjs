import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJson, writeJsonAtomic, sh } from './util.mjs';
import { withFileLock } from './file-lock.mjs';
import { mcpEndpoint } from './state-transfer.mjs';

// Bekannte ardai-Instanzen (lokal, Server, …). Die Liste liegt im Repository (ardai.instances.json) und kommt
// per git auf alle Geräte; sie enthält nur ID, Name und Adresse. Die API-Tokens der Gegenstellen stehen nie in
// Git, sondern pro Gerät in einer eigenen Datei (Modus 0600) und werden von der Oberfläche nie ausgegeben.
//
// Maßgeblich ist der Stand auf dem Remote (Branch ARDAI_INSTANCES_BRANCH, sonst der Basisbranch). Eintragen und
// Entfernen schreiben dorthin einen eigenen Commit, ohne Arbeitsbaum und Index anzufassen. Lokal liegt nur ein
// Zwischenspeicher im Laufzeitverzeichnis; die Arbeitskopie der Datei wird nie verändert.

export const LEGACY_INSTANCES_NAME = 'ardai.instances.json';
export const INSTANCES_NAME = '.ardai/ardai.instances.json';
export const instancesFile = (repoRoot) => path.join(repoRoot, INSTANCES_NAME);
export const peerTokensFile = (env = process.env) => path.resolve(env.ARDAI_PEER_TOKENS_FILE || path.join(os.homedir(), '.ardai', 'peer-tokens.json'));

const slug = (value) => String(value).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

// Die eigene ID: ARDAI_INSTANCE_ID, sonst der Rechnername. Damit erkennt eine Instanz sich in der gemeinsamen Liste.
export const selfId = (env = process.env) => slug(env.ARDAI_INSTANCE_ID || os.hostname()) || 'ardai';

export function baseUrl(url) {
  return mcpEndpoint(url).replace(/\/mcp$/, '');
}

function parseList(data, where) {
  if (data.version !== 1 || !Array.isArray(data.instances)) throw new Error(`${where}: ungültiges Format.`);
  return data.instances;
}

export function loadInstances(file) {
  const legacy = path.join(path.dirname(path.dirname(file)), LEGACY_INSTANCES_NAME);
  const source = !fs.existsSync(file) && file.endsWith(path.join('.ardai', LEGACY_INSTANCES_NAME)) ? legacy : file;
  return parseList(readJson(source, { version: 1, instances: [] }), path.basename(source));
}

// Reine Änderungen an einer Liste (Eintragen/Entfernen) – gleiche Regeln für Datei und Git.
export function withInstance(list, { name, url }) {
  const label = String(name || '').trim();
  if (!label || label.length > 80) throw new Error('Name angeben (höchstens 80 Zeichen).');
  const id = slug(label);
  if (!id) throw new Error('Name enthält keine verwendbaren Zeichen.');
  const address = baseUrl(String(url || '').trim());
  if (list.some((x) => x.id === id)) throw new Error(`Instanz ${id} gibt es schon.`);
  if (list.some((x) => x.url === address)) throw new Error('Diese Adresse ist schon eingetragen.');
  return [...list, { id, name: label, url: address }];
}

export function withoutInstance(list, id) {
  if (!list.some((x) => x.id === id)) throw new Error(`Unbekannte Instanz: ${id}`);
  return list.filter((x) => x.id !== id);
}

const update = (file, change) => withFileLock(file, () => {
  const list = change(loadInstances(file));
  writeJsonAtomic(file, { version: 1, instances: list });
  return list;
}, 'Instanzliste wird gerade aktualisiert. Bitte erneut versuchen.');

export const addInstance = (file, entry) => update(file, (list) => withInstance(list, entry));
export const removeInstance = (file, id) => update(file, (list) => withoutInstance(list, id));

// ---------------------------------------------------------------- Liste im Remote

const serialize = (list) => `${JSON.stringify({ version: 1, instances: list }, null, 2)}\n`;

function remoteList(repoRoot, remote, branch) {
  let shown = sh('git', ['-C', repoRoot, 'show', `${remote}/${branch}:${INSTANCES_NAME}`], { check: false });
  if (shown.code !== 0) shown = sh('git', ['-C', repoRoot, 'show', `${remote}/${branch}:${LEGACY_INSTANCES_NAME}`], { check: false });
  if (shown.code !== 0) return []; // Datei (oder Branch) gibt es dort noch nicht
  return parseList(JSON.parse(shown.stdout), `${remote}/${branch}:${INSTANCES_NAME}`);
}

// Aktuelle Liste: Zwischenspeicher, sonst eine eingecheckte Arbeitskopie. refresh=true holt vorher den Remote
// (dauert einen Moment) und aktualisiert den Zwischenspeicher; schlägt das fehl, bleibt der alte Stand und `error` sagt warum.
export function readInstances({ repoRoot, cacheFile, remote, branch, refresh = false }) {
  let error = null;
  if (refresh) {
    const fetched = sh('git', ['-C', repoRoot, 'fetch', '--prune', remote], { check: false });
    if (fetched.code !== 0) error = `Remote nicht erreichbar: ${(fetched.stderr || fetched.stdout).split('\n')[0]}`;
    else {
      try { writeJsonAtomic(cacheFile, { version: 1, instances: remoteList(repoRoot, remote, branch) }); }
      catch (e) { error = e.message; }
    }
  }
  const cached = readJson(cacheFile, null);
  return { instances: cached ? parseList(cached, path.basename(cacheFile)) : loadInstances(instancesFile(repoRoot)), error };
}

// Schreibt die geänderte Liste als eigenen Commit auf den Remote-Branch (Plumbing: Arbeitsbaum und Index bleiben
// unberührt) und pusht ihn. Bei abgelehntem Push (anderer Commit dazwischen) einmal neu aufsetzen.
export function commitInstances({ repoRoot, cacheFile, remote, branch, change, message, indexDir = os.tmpdir(), env = process.env }) {
  const git = (args, opts = {}) => sh('git', ['-C', repoRoot, ...args], { env, ...opts });
  if (git(['remote', 'get-url', remote], { check: false }).code !== 0) throw new Error(`Kein Git-Remote "${remote}" konfiguriert: die Instanzliste kann nicht gemeinsam genutzt werden.`);
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const fetched = git(['fetch', '--prune', remote], { check: false });
    if (fetched.code !== 0) throw new Error(`Remote nicht erreichbar: ${(fetched.stderr || fetched.stdout).split('\n')[0]}`);
    const parent = `${remote}/${branch}`;
    if (git(['rev-parse', '--verify', '--quiet', `refs/remotes/${parent}`], { check: false }).code !== 0) throw new Error(`Branch ${parent} existiert nicht (ARDAI_INSTANCES_BRANCH prüfen).`);
    const list = change(remoteList(repoRoot, remote, branch));
    const blob = git(['hash-object', '-w', '--stdin'], { input: serialize(list) }).stdout;
    const index = path.join(fs.mkdtempSync(path.join(indexDir, 'ardai-index-')), 'index');
    try {
      const indexEnv = { ...env, GIT_INDEX_FILE: index };
      git(['read-tree', parent], { env: indexEnv });
      git(['update-index', '--force-remove', LEGACY_INSTANCES_NAME], { env: indexEnv });
      git(['update-index', '--add', '--cacheinfo', `100644,${blob},${INSTANCES_NAME}`], { env: indexEnv });
      const tree = git(['write-tree'], { env: indexEnv }).stdout;
      const commit = git(['commit-tree', tree, '-p', parent, '-m', message]).stdout;
      const pushed = git(['push', remote, `${commit}:refs/heads/${branch}`], { check: false });
      if (pushed.code === 0) {
        writeJsonAtomic(cacheFile, { version: 1, instances: list });
        return list;
      }
      lastError = (pushed.stderr || pushed.stdout).split('\n').filter(Boolean).slice(-2).join(' ');
    } finally {
      fs.rmSync(path.dirname(index), { recursive: true, force: true });
    }
  }
  throw new Error(`Push nach ${remote}/${branch} abgelehnt: ${lastError}`);
}

// ---------------------------------------------------------------- Tokens

// Tokens hängen an der Adresse, nicht am Namen: dieselbe Gegenstelle gilt für jedes Projekt.
const tokenKey = (url) => mcpEndpoint(url);
const readTokens = (file) => readJson(file, {});

export function setPeerToken(file, url, token) {
  const value = String(token || '').trim();
  if (value.length < 32) throw new Error('Token zu kurz (mindestens 32 Zeichen, wie ARDAI_API_TOKEN der Gegenstelle).');
  withFileLock(file, () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomic(file, { ...readTokens(file), [tokenKey(url)]: value }, { mode: 0o600 });
  }, 'Token-Datei wird gerade aktualisiert. Bitte erneut versuchen.');
}

export const peerToken = (file, url) => readTokens(file)[tokenKey(url)] || null;
export const hasPeerToken = (file, url) => Boolean(peerToken(file, url));

export function describeInstances(list, { env = process.env } = {}) {
  const self = selfId(env);
  const tokens = peerTokensFile(env);
  return list.map((x) => ({ ...x, self: x.id === self, hasToken: hasPeerToken(tokens, x.url) }));
}
