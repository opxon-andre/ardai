import fs from 'node:fs';
import path from 'node:path';

export function managedInstallation(env = process.env) {
  const control = env.ARDAI_SETUP_CONTROL;
  if (!control) return null;
  const file = path.join(control, 'installation.json');
  if (!fs.existsSync(file)) return null;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.version !== 1 || !path.isAbsolute(data.projectDir) || !data.env || typeof data.env !== 'object') throw new Error('Ungültige verwaltete Installation. Setup erneut öffnen.');
  return data;
}
const MANAGED_KEYS = ['CODEX_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ARDAI_JIRA_EMAIL', 'ARDAI_JIRA_TOKEN', 'ARDAI_UI_TOKEN', 'ARDAI_ADMIN_PASSWORD', 'ARDAI_API_TOKEN', 'ARDAI_GIT_TOKEN_FILE', 'ORCHESTRATOR_CONFIG', 'ARDAI_PUBLIC_URL', 'ARDAI_BASE_PATH', 'ARDAI_UI_ALLOWED_HOSTS', 'ARDAI_UI_HOST', 'ARDAI_UI_PORT', 'ARDAI_INSTANCE_ID', 'ARDAI_SECRETS_PATH', 'ARDAI_DOTENV_KEYS', 'ARDAI_FILE_SECRET_NAMES'];
export function applyManagedEnvironment(data, env = process.env) {
  // A recreated Compose container already carries the saved settings. Respect
  // subsequent manual .env changes; snapshots only bridge the initial handoff
  // and restarts of containers whose environment has not yet been recreated.
  if (data.revision && env.ARDAI_SETUP_REVISION === data.revision) return env;
  for (const key of MANAGED_KEYS) { delete env[key]; delete env[key + '_FILE']; }
  for (const [key, value] of Object.entries(data.env)) {
    if (!/^(?:ARDAI_[A-Z0-9_]+|CODEX_API_KEY_FILE|ANTHROPIC_API_KEY_FILE|CLAUDE_CODE_OAUTH_TOKEN_FILE|GIT_(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL))$/.test(key) || typeof value !== 'string') throw new Error('Ungültige verwaltete Umgebungsvariable.');
    env[key] = value;
  }
  return env;
}
export function loadManagedEnvironment({ env = process.env, cwd = process.cwd(), chdir = (dir) => process.chdir(dir) } = {}) {
  const data = managedInstallation(env);
  if (!data) { if (env.ARDAI_SETUP_CONTROL && env.ARDAI_PROJECT_DIR && cwd === '/') chdir(env.ARDAI_PROJECT_DIR); return; }
  applyManagedEnvironment(data, env);
  if (cwd === '/') chdir(data.projectDir);
}
