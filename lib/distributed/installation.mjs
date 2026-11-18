import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { resolveSecretFile } from '../environment.mjs';
import { validateDefinition } from './projects.mjs';

// Only this installation's .env is read. Never search a project's parent
// directories or load all secret values into the application environment.
export function installationEnvironment(root, inherited = process.env) {
  let configured = {};
  try { configured = parseEnv(fs.readFileSync(path.join(root, '.env'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const env = { ...configured, ...inherited };
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (const [key, value] of Object.entries(env)) if (typeof value === 'string') {
      const next = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name) => env[name] ?? (name === 'HOME' ? os.homedir() : match));
      if (next !== value) { env[key] = next; changed = true; }
    }
    if (!changed) break;
  }
  env.ARDAI_SECRETS_PATH ||= path.join(root, 'secrets');
  return env;
}
const REFERENCES = {
  git: ['ARDAI_GIT_TOKEN_FILE', 'git_token'],
  jiraEmail: ['ARDAI_JIRA_EMAIL_FILE', 'jira_email'],
  jiraToken: ['ARDAI_JIRA_TOKEN_FILE', 'jira_token'],
};
export function secretReferences(root, env) {
  return Object.fromEntries(Object.entries(REFERENCES).map(([name, [variable, fallback]]) => {
    const reference = env[variable] || fallback;
    const file = resolveSecretFile(reference, { cwd: root, env });
    const available = fs.statSync(file, { throwIfNoEntry: false })?.isFile() || false;
    return [name, { available, reference: available ? reference : null }];
  }));
}
export function configuredUiToken(root, env) {
  if (env.ARDAI_UI_TOKEN) return env.ARDAI_UI_TOKEN;
  if (!env.ARDAI_UI_TOKEN_FILE) return null;
  const token = fs.readFileSync(resolveSecretFile(env.ARDAI_UI_TOKEN_FILE, { cwd: root, env }), 'utf8').trim();
  if (token.length < 32) throw new Error('Konfiguriertes UI-Token fehlt oder ist zu kurz.');
  return token;
}
// Examples are operator-provided data. Nothing is selected or created at boot.
export function projectTemplates(root) {
  const directory = path.join(root, 'examples');
  let files;
  try { files = fs.readdirSync(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return files.filter((entry) => entry.isFile() && /^[A-Za-z0-9][A-Za-z0-9_.-]*\.json$/.test(entry.name)).flatMap((entry) => {
    try {
      const raw = fs.readFileSync(path.join(directory, entry.name));
      if (raw.byteLength > 128 * 1024) return [];
      const value = JSON.parse(raw), definition = validateDefinition(value.definition || value);
      return [{ id: entry.name, definition }];
    } catch { return []; }
  });
}
