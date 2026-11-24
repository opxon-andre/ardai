import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { cleanRemote, encryptSecrets, decryptSecrets, cleanSecrets, checkPassword, slugOf } from './project-bundle.mjs';

// Projekt an die Zentrale senden und von dort in diesen Worker importieren (ardai cloud, Schritt 3).
// Senden: offener Teil (Remote, Branches, Ticketsystem, Abbild der Projektkonfiguration) plus Zugangsdaten (Git, Jira), diese mit
// Passwort verschlüsselt. Importieren: Passwort prüfen, Zugangsdaten als Dateien (Modus 0600) neben dem Projekt ablegen, Repository mit
// diesen Zugangsdaten klonen, .ardai.env anlegen, Projekt registrieren. Zugangsdaten stehen nie in einer Konfigurationsdatei im Repository.

const LINK_FILE = 'cloud-project.json';
const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const readText = (file) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } };
const run = (cmd, args, options) => new Promise((resolve) => execFile(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 600_000, maxBuffer: 4_000_000, ...options }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || error?.message || '') })));

export const linkFile = (runtimeDir) => path.join(runtimeDir, LINK_FILE);
export const readLink = (runtimeDir) => readJson(linkFile(runtimeDir), null);
function writeLink(runtimeDir, link) {
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.writeFileSync(linkFile(runtimeDir), `${JSON.stringify(link)}\n`, { mode: 0o600 });
}

// Was dieser Worker für das aktuelle Projekt senden würde (ohne zu senden).
export function collectExport({ config, projectFile, remote, env = process.env, families = [] }) {
  const open = {
    remote: cleanRemote(remote || '').url, baseBranch: config.baseBranch, integrationBranch: config.integrationBranch,
    tracker: { type: config.source?.type || '', site: config.source?.cloudId || config.jiraBaseUrl || '' },
    families, config: readJson(projectFile, null),
  };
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
  const result = await link.request('/cloud/v1/projects/put', {
    ...(known?.id ? { id: known.id, baseRevision: known.revision } : {}),
    name, open: collected.open, ...(envelope ? { secrets: envelope } : {}),
  });
  writeLink(runtimeDir, { id: result.project.id, revision: result.project.revision, hash: result.project.hash, name: result.project.name, syncedAt: new Date().toISOString() });
  return { ...result.project, changed: result.project.changed, secretsSent: Boolean(envelope) };
}

// Kleiner Helfer, den Git für HTTPS-Anmeldung aufruft (liest ARDAI_GIT_TOKEN_FILE / ARDAI_GIT_USERNAME aus der Umgebung).
function writeAskpass(dir, askpassScript) {
  const win = process.platform === 'win32';
  const file = path.join(dir, win ? 'git-askpass.cmd' : 'git-askpass.sh');
  const body = win ? `@"${process.execPath}" "${askpassScript}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${askpassScript}" "$@"\n`;
  fs.writeFileSync(file, body, { mode: 0o700 });
  return file;
}

const SAFE_ENV_VALUE = /^[^\r\n"]*$/;

// Importiert ein Projekt der Zentrale. Das Passwort wird zuerst geprüft; vor dem Klonen ist nichts verändert.
export async function importProject({ link, id, password, targetDir, askpassScript, register, git = run, log = () => {} }) {
  const got = await link.request('/cloud/v1/projects/get', { id });
  const project = got.project;
  const secrets = project.secrets ? decryptSecrets(project.secrets, password) : null;
  const target = path.resolve(targetDir);
  if (fs.existsSync(target) && (!fs.statSync(target).isDirectory() || fs.readdirSync(target).length)) throw new Error(`Zielordner ${target} existiert und ist nicht leer.`);
  const remote = project.open?.remote || '';
  if (!remote) throw new Error('Das Projekt hat in der Zentrale kein Git-Remote.');
  const secretsDir = path.join(path.dirname(target), '.ardai-secrets', slugOf(project.name));
  const createdTarget = !fs.existsSync(target);
  const files = {};
  try {
    if (secrets && Object.keys(secrets).length) {
      fs.mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
      const put = (key, name, value) => { if (!value) return; const file = path.join(secretsDir, name); fs.writeFileSync(file, `${value}\n`, { mode: 0o600 }); files[key] = file; };
      put('gitToken', 'git_token', secrets.gitToken); put('jiraToken', 'jira_token', secrets.jiraToken); put('jiraEmail', 'jira_email', secrets.jiraEmail);
      if (files.gitToken) files.askpass = writeAskpass(secretsDir, askpassScript);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    if (files.gitToken) Object.assign(env, { GIT_ASKPASS: files.askpass, ARDAI_GIT_TOKEN_FILE: files.gitToken, ARDAI_GIT_USERNAME: secrets.gitUsername || 'git' });
    log(`Import ${project.name}: klone ${remote}`);
    const cloned = await git('git', ['clone', '--', remote, target], { env });
    if (cloned.code !== 0) {
      const scrub = (s) => (secrets?.gitToken ? s.split(secrets.gitToken).join('***') : s);
      throw new Error(`git clone fehlgeschlagen: ${scrub(cloned.stderr).trim().split('\n').slice(-2).join(' ')}`);
    }
    const projectFile = path.join(target, 'ardai.config.json');
    if (!fs.existsSync(projectFile) && project.open?.config) fs.writeFileSync(projectFile, `${JSON.stringify(project.open.config, null, 2)}\n`);
    const lines = [];
    if (files.gitToken) lines.push(`ARDAI_GIT_TOKEN_FILE="${files.gitToken}"`, `ARDAI_GIT_USERNAME="${secrets.gitUsername || 'git'}"`, `GIT_ASKPASS="${files.askpass}"`, 'GIT_TERMINAL_PROMPT=0');
    if (files.jiraToken) lines.push(`ARDAI_JIRA_TOKEN_FILE="${files.jiraToken}"`);
    if (files.jiraEmail) lines.push(`ARDAI_JIRA_EMAIL_FILE="${files.jiraEmail}"`);
    if (lines.length) {
      if ([...Object.values(files), secrets?.gitUsername || ''].some((v) => !SAFE_ENV_VALUE.test(v))) throw new Error('Pfad oder Benutzername mit unzulässigen Zeichen.');
      fs.writeFileSync(path.join(target, '.ardai.env'), `# Von ardai cloud beim Import angelegt (Projekt ${project.name}). Enthält nur Verweise auf Dateien, keine Geheimnisse.\n${lines.join('\n')}\n`, { mode: 0o600 });
      const exclude = path.join(target, '.git', 'info', 'exclude');
      try { fs.mkdirSync(path.dirname(exclude), { recursive: true }); fs.appendFileSync(exclude, '\n.ardai.env\n'); } catch { /* Ausschluss ist nur eine Absicherung */ }
    }
    const registered = await register(target, project.name);
    const runtime = registered?.runtimeDir || path.join(target, readJson(projectFile, {})?.runtimeDir || '.orchestrator');
    writeLink(runtime, { id: project.id, revision: project.revision, hash: project.hash, name: project.name, syncedAt: new Date().toISOString() });
    log(`Import ${project.name}: fertig (${target}); Zugangsdaten ${files.gitToken ? 'Git' : ''}${files.gitToken && files.jiraToken ? ' + ' : ''}${files.jiraToken ? 'Jira' : ''}${secrets ? '' : 'keine'}`);
    return { root: target, name: project.name, revision: project.revision, registered, imported: { git: Boolean(files.gitToken), jira: Boolean(files.jiraToken) } };
  } catch (error) {
    if (createdTarget) fs.rmSync(target, { recursive: true, force: true });
    fs.rmSync(secretsDir, { recursive: true, force: true });
    throw error;
  }
}
