import fs from 'node:fs';
import path from 'node:path';

export function workerAgentHome(store, kind) {
  if (!['codex', 'claude'].includes(kind)) throw new Error('Unbekannter Agent.');
  return path.join(store.root, 'agent-environments', '_worker', kind);
}
export function credentialFile(home, kind) {
  return path.join(home, kind === 'codex' ? '.codex/auth.json' : '.claude/.credentials.json');
}
export function effectiveAgentHome(store, projectId, name, kind) {
  const projectHome = path.join(store.root, 'agent-environments', projectId, name);
  // Existing project credentials always take precedence. Custom agents retain
  // their project environment; a shared login is opt-in through its existence.
  if (!['codex', 'claude'].includes(kind) || fs.existsSync(credentialFile(projectHome, kind))) return projectHome;
  const shared = workerAgentHome(store, kind);
  return fs.existsSync(credentialFile(shared, kind)) ? shared : projectHome;
}
export function loginEnvironment(home, source = process.env) {
  const env = Object.fromEntries(Object.entries(source).filter(([key]) => !/^(ARDAI_|ORCHESTRATOR_|CODEX_|OPENAI_|ANTHROPIC_|CLAUDE_)/.test(key)));
  return { ...env, HOME: home, CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), BROWSER: process.platform === 'win32' ? 'echo' : '/bin/true', NO_COLOR: '1' };
}
