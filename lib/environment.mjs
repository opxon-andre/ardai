import fs from 'node:fs';
import path from 'node:path';

import { dataFile } from './project-layout.mjs';

const SECRET_NAMES = ['CODEX_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN',
  'ARDAI_JIRA_EMAIL', 'ARDAI_JIRA_TOKEN', 'ARDAI_UI_TOKEN', 'ARDAI_ADMIN_PASSWORD', 'ARDAI_OIDC_CLIENT_SECRET', 'ARDAI_API_TOKEN'];

// Datei-Secrets: Ein reiner Dateiname (ohne Pfad) liegt im Secrets-Ordner ARDAI_SECRETS_PATH (im Container fest
// /run/secrets, auf dem Host ~/ardai/secrets). Ein Pfad mit Verzeichnis gilt unverändert (relativ zum Aufrufer).
export function resolveSecretFile(value, { cwd = process.cwd(), env = process.env } = {}) {
  const text = String(value).trim();
  const dir = env.ARDAI_SECRETS_PATH;
  if (dir && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(text)) return path.join(path.resolve(cwd, dir), text);
  return path.resolve(cwd, text);
}

// ardai liest seine Einstellungen aus `.ardai/.ardai.env`, nicht aus der `.env` des Projekts: die gehört meist docker compose
// oder der Anwendung selbst, und ihre Werte sollen weder mit ardai kollidieren noch in die Agenten-Umgebung gelangen.
// Gesucht wird ab dem Startordner aufwärts bis zum Projektstamm (erster Ordner mit .git oder ardai.config.json).
// Alte `.ardai.env` im Projektstamm bleibt lesbar. Nur wenn es keine ardai-Env gibt, gilt wie bisher die `.env` im Startordner (Altbestand, Container-Checkout).
export const ENV_FILE_NAME = '.ardai.env';
export function findEnvFile(cwd = process.cwd()) {
  let dir = path.resolve(cwd);
  for (;;) {
    const current = dataFile(dir, ENV_FILE_NAME);
    if (fs.existsSync(current)) return current;
    const own = path.join(dir, ENV_FILE_NAME);
    if (fs.existsSync(own)) return own;
    if (['.git', 'ardai.config.json'].some((marker) => fs.existsSync(path.join(dir, marker))) || fs.existsSync(dataFile(dir, 'ardai.config.json'))) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const legacy = path.join(path.resolve(cwd), '.env');
  return fs.existsSync(legacy) ? legacy : null;
}

// Liefert den Pfad der gelesenen Datei (oder null), damit Langläufer sagen können, woher die Einstellungen kommen.
export function loadEnvironment({ cwd = process.cwd(), env = process.env } = {}) {
  for (const name of (env.ARDAI_DOTENV_KEYS || '').split(',').filter(Boolean)) delete env[name];
  for (const name of (env.ARDAI_FILE_SECRET_NAMES || '').split(',').filter(Boolean)) delete env[name];
  const dotenvKeys = [], secretNames = [];
  const file = findEnvFile(cwd);
  if (file) {
    const values = process.getBuiltinModule('node:util').parseEnv(fs.readFileSync(file, 'utf8'));
    for (const [name, value] of Object.entries(values)) {
      if (name.startsWith('ARDAI_DOTENV_') || name === 'ARDAI_FILE_SECRET_NAMES') continue;
      if (env[name] === undefined) { env[name] = value; dotenvKeys.push(name); }
    }
  }
  // Compose may pass empty placeholders; let Git fall back to ~/.gitconfig.
  for (const name of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
    if (env[name] === '') delete env[name];
  }
  for (const name of SECRET_NAMES) {
    if (!env[`${name}_FILE`]) continue;
    if (env[name]) throw new Error(`Configure either ${name} or ${name}_FILE, not both`);
    const value = fs.readFileSync(resolveSecretFile(env[`${name}_FILE`], { cwd, env }), 'utf8').trim();
    if (!value) throw new Error(`${name}_FILE: empty secret file`);
    env[name] = value;
    secretNames.push(name);
  }
  // Das Git-Token wird nicht von ardai gelesen, sondern vom Askpass-Helfer der Git-Prozesse: ihm den fertigen Pfad geben.
  if (env.ARDAI_GIT_TOKEN_FILE) env.ARDAI_GIT_TOKEN_FILE = resolveSecretFile(env.ARDAI_GIT_TOKEN_FILE, { cwd, env });
  env.ARDAI_DOTENV_KEYS = dotenvKeys.join(',');
  env.ARDAI_FILE_SECRET_NAMES = secretNames.join(',');
  return file;
}

// Pfadpräfix, unter dem ardai hinter einem Reverse-Proxy erreichbar ist (z. B. "/ardai"). Leer = Wurzel.
export function normalizeBasePath(value) {
  const text = String(value ?? '').trim();
  if (!text || text === '/') return '';
  const parts = text.replace(/\/$/, '').split('/');
  if (parts[0] !== '' || parts.length < 2 || parts.slice(1).some((p) => !/^[A-Za-z0-9._~-]+$/.test(p) || p === '.' || p === '..')) {
    throw new Error('ARDAI_BASE_PATH: expected a path like /ardai (letters, digits, . _ ~ -)');
  }
  return parts.join('/');
}

export function uiEnvironment(config = {}, env = process.env) {
  const host = env.ARDAI_UI_HOST || config.host || '127.0.0.1';
  const port = Number(env.ARDAI_UI_PORT || config.port || 4711);
  const allowedHosts = env.ARDAI_UI_ALLOWED_HOSTS
    ? env.ARDAI_UI_ALLOWED_HOSTS.split(',').map((s) => s.trim()).filter(Boolean) : config.allowedHosts || [];
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('ARDAI_UI_PORT / ui.port must be 1–65535');
  if (typeof host !== 'string' || /[\s/]/.test(host)) throw new Error('Invalid UI bind host');
  if (!Array.isArray(allowedHosts) || allowedHosts.some((s) => typeof s !== 'string' || !s || /[\s/*?#@]/.test(s))) throw new Error('Invalid UI allowed hosts');
  const publicUrl = env.ARDAI_PUBLIC_URL || '';
  if (publicUrl) {
    let parsed;
    try { parsed = new URL(publicUrl); } catch { throw new Error('ARDAI_PUBLIC_URL: not a valid URL'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('ARDAI_PUBLIC_URL: expected http(s)://host[/prefix]');
  }
  const basePath = normalizeBasePath(env.ARDAI_BASE_PATH ?? config.basePath);
  return { host, port, allowedHosts, ...(publicUrl ? { publicUrl } : {}), ...(basePath ? { basePath } : {}) };
}
