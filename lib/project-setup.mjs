import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { loadProject, readLocalLayer, LOCAL_CONFIG_NAME } from './project.mjs';
import { agentKind } from './activity.mjs';
import { cleanRemote, slugOf } from './cloud/project-bundle.mjs';

// Projekte einrichten und konfigurieren (Einstellungen > Projekte, Import aus der Zentrale).
// Zugangsdaten liegen als Dateien (Modus 0600) neben dem Projektordner unter .ardai-secrets/<projekt>/; die .ardai.env des Projekts
// verweist nur auf sie (siehe PROJECT_ENV_KEYS in environment.mjs: die Projektdatei gilt vor der Umgebung des Containers).
// Abweichungen pro Worker (Branches, Ticketsystem, freigegebene Agents) stehen in .ardai.local.json, nicht in der Projektdatei im Repository.

const ENV_FILE = '.ardai.env';
const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const run = (cmd, args, options) => new Promise((resolve) => execFile(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 600_000, maxBuffer: 4_000_000, ...options }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout || '').trim(), stderr: String(stderr || error?.message || '').trim() })));
const SAFE_VALUE = /^[^\r\n"]*$/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Je Projektordner ein eigener Ordner (der Ordnername ist im selben Elternordner eindeutig).
export const secretsDirFor = (root) => path.join(path.dirname(path.resolve(root)), '.ardai-secrets', slugOf(path.basename(path.resolve(root))));

// Zeilen KEY="Wert" in der .ardai.env setzen oder (Wert null) entfernen; alles andere bleibt unangetastet.
export function upsertEnvFile(file, entries) {
  const lines = readText(file).split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const [key, value] of Object.entries(entries)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error(`Ungültiger Schlüssel ${key}`);
    if (value != null && !SAFE_VALUE.test(String(value))) throw new Error(`Ungültiger Wert für ${key}`);
    const index = lines.findIndex((l) => l.startsWith(`${key}=`));
    const line = value == null ? null : `${key}="${value}"`;
    if (index >= 0) { if (line == null) lines.splice(index, 1); else lines[index] = line; } else if (line != null) lines.push(line);
  }
  if (!fs.existsSync(file) && lines.length) lines.unshift('# Projekt-Zugangsdaten (Verweise auf Dateien, keine Geheimnisse). Angelegt von ardai.');
  fs.writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 });
}

export function excludeFromGit(root, names) {
  const file = path.join(root, '.git', 'info', 'exclude');
  try {
    const have = readText(file).split(/\r?\n/);
    const add = names.filter((n) => !have.includes(n));
    if (add.length) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, `${have.length && have[have.length - 1] !== '' ? '\n' : ''}${add.join('\n')}\n`); }
  } catch { /* Ausschluss ist nur eine Absicherung */ }
}

// Kleiner Helfer, den Git für die HTTPS-Anmeldung aufruft (liest ARDAI_GIT_TOKEN_FILE und ARDAI_GIT_USERNAME aus der Umgebung).
function writeAskpass(dir, askpassScript) {
  const win = process.platform === 'win32';
  const file = path.join(dir, win ? 'git-askpass.cmd' : 'git-askpass.sh');
  fs.writeFileSync(file, win ? `@"${process.execPath}" "${askpassScript}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${askpassScript}" "$@"\n`, { mode: 0o700 });
  return file;
}

// Schreibt die übergebenen Zugangsdaten als Dateien; nicht Angegebenes bleibt, wie es ist. Gibt die Dateien und Umgebungseinträge zurück.
export function writeCredentialFiles(dir, credentials, askpassScript) {
  const files = {}, env = {};
  const put = (key, name, value) => { if (!value) return; fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); const file = path.join(dir, name); fs.writeFileSync(file, `${value}\n`, { mode: 0o600 }); files[key] = file; };
  put('gitToken', 'git_token', credentials.gitToken); put('jiraToken', 'jira_token', credentials.jiraToken); put('jiraEmail', 'jira_email', credentials.jiraEmail);
  if (files.gitToken) {
    Object.assign(env, { ARDAI_GIT_TOKEN_FILE: files.gitToken, ARDAI_GIT_USERNAME: credentials.gitUsername || 'git', GIT_ASKPASS: writeAskpass(dir, askpassScript), GIT_TERMINAL_PROMPT: '0' });
  } else if (credentials.gitUsername) env.ARDAI_GIT_USERNAME = credentials.gitUsername;
  if (files.jiraToken) env.ARDAI_JIRA_TOKEN_FILE = files.jiraToken;
  if (files.jiraEmail) env.ARDAI_JIRA_EMAIL_FILE = files.jiraEmail;
  return { files, env };
}

// .ardai.local.json: nur die erlaubten Felder (siehe readLocalLayer); null löscht ein Feld.
export function writeLocalLayer(root, patch) {
  let current = {}; try { const raw = JSON.parse(readText(path.join(root, LOCAL_CONFIG_NAME))); if (isObject(raw)) current = raw; } catch { /* neu */ }
  const merged = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key];
    else if (['source', 'agents', 'setup'].includes(key) && isObject(value)) {
      merged[key] = { ...(isObject(merged[key]) ? merged[key] : {}) };
      for (const [k, v] of Object.entries(value)) { if (v === null) delete merged[key][k]; else merged[key][k] = key === 'agents' ? { ...(merged[key][k] || {}), ...v } : v; }
      if (!Object.keys(merged[key]).length) delete merged[key];
    } else merged[key] = value;
  }
  const file = path.join(root, LOCAL_CONFIG_NAME);
  if (Object.keys(merged).length) { fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(merged, null, 2)}\n`); fs.renameSync(`${file}.tmp`, file); } else fs.rmSync(file, { force: true });
  excludeFromGit(root, [LOCAL_CONFIG_NAME]);
}

const loadConfig = (root) => loadProject({ cwd: root, env: {} }).config;
const remoteOf = async (root, config, git = run) => cleanRemote((await git('git', ['-C', root, 'remote', 'get-url', config.remote || 'origin'])).stdout || '').url;

// Der teilbare Teil der Projektdefinition, abgeleitet aus der wirksamen Konfiguration (Projektdatei + lokale Ebene).
export async function readOpen(root, { git = run } = {}) {
  const config = loadConfig(root);
  const families = [...new Set(Object.entries(config.agents || {}).filter(([, a]) => a.enabled !== false).map(([name]) => agentKind(name, config.agents)))].sort();
  return {
    remote: await remoteOf(root, config, git), baseBranch: config.baseBranch, integrationBranch: config.integrationBranch,
    tracker: { type: config.source?.type || '', site: config.source?.cloudId || '', baseUrl: config.jiraBaseUrl || '', todoStatus: config.source?.todoStatus || '' },
    families,
  };
}

// Übernimmt eine Projektdefinition der Zentrale lokal: Remote, Branches, Ticketsystem, freigegebene Agent-Familien.
export async function applyOpen(root, open, { git = run } = {}) {
  const config = loadConfig(root);
  const patch = {};
  if (open.baseBranch) patch.baseBranch = open.baseBranch;
  if (open.integrationBranch) patch.integrationBranch = open.integrationBranch;
  const t = open.tracker || {};
  if (t.baseUrl) patch.jiraBaseUrl = t.baseUrl;
  const source = {}; if (t.type) source.type = t.type; if (t.site) source.cloudId = t.site; if (t.todoStatus) source.todoStatus = t.todoStatus;
  if (Object.keys(source).length) patch.source = source;
  if (Array.isArray(open.families) && open.families.length) {
    patch.agents = Object.fromEntries(Object.keys(config.agents || {}).map((name) => [name, { enabled: open.families.includes(agentKind(name, config.agents)) }]));
  }
  if (Object.keys(patch).length) writeLocalLayer(root, patch);
  if (open.remote) {
    const have = await remoteOf(root, config, git).catch(() => '');
    if (have !== open.remote) {
      const name = config.remote || 'origin';
      const r = have ? await git('git', ['-C', root, 'remote', 'set-url', name, open.remote]) : await git('git', ['-C', root, 'remote', 'add', name, open.remote]);
      if (r.code !== 0) throw new Error(`git remote: ${r.stderr}`);
    }
  }
}

// Einstellungen eines registrierten Projekts für die Konfigurationsseite. Zugangsdaten werden nie ausgegeben, nur ob und woher sie kommen.
export async function readProjectSettings(root, { inheritedEnv = null, git = run } = {}) {
  const config = loadConfig(root);
  const envFile = path.join(root, ENV_FILE);
  let own = {}; try { own = process.getBuiltinModule('node:util').parseEnv(readText(envFile)); } catch { /* ungültige Datei */ }
  const state = (fileKey, envKeys) => {
    const fromFile = own[fileKey]; if (fromFile) return { set: fs.existsSync(path.resolve(root, fromFile)), source: 'project' };
    if (inheritedEnv && envKeys.some((k) => inheritedEnv[k])) return { set: true, source: 'environment' };
    return { set: false, source: '' };
  };
  const open = await readOpen(root, { git }).catch(() => null);
  return {
    root, open,
    agents: Object.entries(config.agents || {}).map(([name, a]) => ({ name, family: agentKind(name, config.agents), enabled: a.enabled !== false })),
    local: readLocalLayer(root),
    credentials: {
      gitToken: state('ARDAI_GIT_TOKEN_FILE', ['ARDAI_GIT_TOKEN_FILE']), jiraToken: state('ARDAI_JIRA_TOKEN_FILE', ['ARDAI_JIRA_TOKEN', 'ARDAI_JIRA_TOKEN_FILE']),
      jiraEmail: state('ARDAI_JIRA_EMAIL_FILE', ['ARDAI_JIRA_EMAIL', 'ARDAI_JIRA_EMAIL_FILE']),
      gitUsername: own.ARDAI_GIT_USERNAME || (inheritedEnv?.ARDAI_GIT_USERNAME ?? ''),
    },
  };
}

// Speichert die Konfigurationsseite. credentials: nur gesetzte Felder werden geschrieben (leer = unverändert).
export async function saveProjectSettings(root, { name, remote, baseBranch, integrationBranch, tracker, agents, setup, credentials = {} } = {}, { askpassScript, git = run } = {}) {
  const config = loadConfig(root);
  const open = {};
  if (baseBranch) open.baseBranch = baseBranch;
  if (integrationBranch) open.integrationBranch = integrationBranch;
  if (tracker) open.tracker = tracker;
  if (remote) open.remote = cleanRemote(remote).url;
  const patch = {};
  if (open.baseBranch) patch.baseBranch = open.baseBranch;
  if (open.integrationBranch) patch.integrationBranch = open.integrationBranch;
  if (tracker) {
    patch.jiraBaseUrl = tracker.baseUrl ? tracker.baseUrl : null;
    patch.source = { type: tracker.type || null, cloudId: tracker.site || null, todoStatus: tracker.todoStatus || null };
  }
  if (isObject(agents)) patch.agents = Object.fromEntries(Object.entries(agents).filter(([n]) => config.agents?.[n]).map(([n, enabled]) => [n, { enabled: enabled === true }]));
  if (typeof setup === 'string') {
    const command = setup.trim();
    if (/[\r\n]/.test(command) || command.length > 300) throw new Error('Installationsbefehl: eine Zeile, höchstens 300 Zeichen.');
    patch.setup = { command: command || null };
  }
  for (const key of ['baseBranch', 'integrationBranch']) if (patch[key] && !/^[A-Za-z0-9._/-]+$/.test(patch[key])) throw new Error(`Ungültiger Branchname: ${patch[key]}`);
  if (patch.jiraBaseUrl && !/^https?:[/][/]/.test(patch.jiraBaseUrl)) throw new Error('Jira-Adresse muss mit http:// oder https:// beginnen.');
  if (open.remote) {
    if (!/^(https?:[/][/]|git@|ssh:[/][/])/.test(open.remote)) throw new Error('Git-Remote: https://… erwartet.');
    const have = await remoteOf(root, config, git).catch(() => '');
    if (have !== open.remote) {
      const r = have ? await git('git', ['-C', root, 'remote', 'set-url', config.remote || 'origin', open.remote]) : await git('git', ['-C', root, 'remote', 'add', config.remote || 'origin', open.remote]);
      if (r.code !== 0) throw new Error(`git remote: ${r.stderr}`);
    }
  }
  if (Object.keys(patch).length) writeLocalLayer(root, patch);
  const given = Object.fromEntries(Object.entries(credentials).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => [k, v.trim()]));
  let wrote = [];
  if (Object.keys(given).length) {
    const { files, env } = writeCredentialFiles(secretsDirFor(root), given, askpassScript);
    upsertEnvFile(path.join(root, ENV_FILE), env); excludeFromGit(root, [ENV_FILE]);
    wrote = Object.keys(files);
  }
  return { credentialsWritten: wrote };
}

// Legt ein Projekt neu an: Zugangsdaten ablegen, Repository klonen, .ardai.env anlegen, registrieren.
export async function provisionProject({ name, remote, credentials = {}, settings = null, targetDir, askpassScript, register, git = run, log = () => {} }) {
  const target = path.resolve(targetDir);
  const url = String(remote || '').trim();
  if (!url) throw new Error('Git-Remote angeben.');
  if (!/^(https?:[/][/]|git@|ssh:[/][/])/.test(url) && !path.isAbsolute(url)) throw new Error('Git-Remote: https://… erwartet.');
  if (cleanRemote(url).hadCredentials) throw new Error('Zugangsdaten gehören nicht in die Adresse. Bitte Benutzer und Token getrennt eintragen.');
  if (fs.existsSync(target) && (!fs.statSync(target).isDirectory() || fs.readdirSync(target).length)) throw new Error(`Zielordner ${target} existiert und ist nicht leer.`);
  const secretsDir = secretsDirFor(target);
  const createdTarget = !fs.existsSync(target);
  try {
    const { files, env } = writeCredentialFiles(secretsDir, credentials, askpassScript);
    for (const v of [...Object.values(files), ...Object.values(env)]) if (!SAFE_VALUE.test(v)) throw new Error('Pfad oder Benutzername mit unzulässigen Zeichen.');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const cloneEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    if (files.gitToken) Object.assign(cloneEnv, { GIT_ASKPASS: env.GIT_ASKPASS, ARDAI_GIT_TOKEN_FILE: files.gitToken, ARDAI_GIT_USERNAME: env.ARDAI_GIT_USERNAME });
    log(`Projekt ${name}: klone ${url}`);
    const cloned = await git('git', ['clone', '--', url, target], { env: cloneEnv });
    if (cloned.code !== 0) {
      const scrub = (s) => (credentials.gitToken ? s.split(credentials.gitToken).join('***') : s);
      throw new Error(`git clone fehlgeschlagen: ${scrub(cloned.stderr).split('\n').slice(-2).join(' ')}`);
    }
    if (!fs.existsSync(path.join(target, 'ardai.config.json'))) fs.writeFileSync(path.join(target, 'ardai.config.json'), `${JSON.stringify({ schemaVersion: 2 }, null, 2)}\n`);
    if (Object.keys(env).length) { upsertEnvFile(path.join(target, ENV_FILE), env); excludeFromGit(target, [ENV_FILE]); }
    if (settings) await applyOpen(target, settings, { git });
    const registered = await register(target, name);
    return { root: target, name, registered, imported: { git: Boolean(files.gitToken), jira: Boolean(files.jiraToken) } };
  } catch (error) {
    if (createdTarget) fs.rmSync(target, { recursive: true, force: true });
    fs.rmSync(secretsDir, { recursive: true, force: true });
    throw error;
  }
}
