import { workerAgentHome, effectiveAgentHome } from './agent-auth.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { below } from '../setup-files.mjs';
import { requireId, fingerprint } from './protocol.mjs';
import { bindProject } from './projects.mjs';
import { secretReferences } from './installation.mjs';
import { ProjectExecutor } from './executor.mjs';
import { SharedBudgetGate } from './shared-budget.mjs';
import { ProviderBudget, accountKey } from './provider-budget.mjs';
import { resolveSecretFile } from '../environment.mjs';

const run = promisify(execFile);
const defaults = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../config.json', import.meta.url)), 'utf8'));
const quote = (text) => "'" + text.replaceAll("'", "'\"'\"'") + "'";
function ensureJson(root, relative, value) {
  const file = below(root, relative), contents = JSON.stringify(value, null, 2) + '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try { fs.writeFileSync(file, contents, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (fs.readFileSync(file, 'utf8') !== contents) throw new Error('Vorhandene lokale Konfiguration weicht ab; bestehende Dateien über die lokale Zuordnung auswählen.');
  }
  return file;
}

// This service runs only on the worker that owns the filesystem. The central
// service never executes this setup against paths claimed by another worker.
export class ProjectSetup {
  constructor(store, env, { runGit = run } = {}) { this.store = store; this.env = env; this.runGit = runGit; this.pending = new Map(); }
  requireProject(projectId) {
    requireId(projectId);
    const project = this.store.get('project', projectId);
    if (this.store.get('installation', 'self')?.role !== 'worker' || !project) throw new Error('Lokal bekanntes Projekt auf einem Worker erforderlich.');
    return project;
  }
  bind(projectId, binding) {
    this.requireProject(projectId);
    if (this.pending.has(projectId)) throw new Error('Projekteinrichtung läuft bereits.');
    const current = this.store.get('project-binding', projectId);
    const changed = current && ['clone', 'worktrees', 'secretsFile', 'agentConfigFile'].some((key) => (current[key] || null) !== (binding?.[key] || null));
    if (changed && this.store.list('execution').some((e) => e.projectId === projectId && !['completed', 'superseded', 'released'].includes(e.state))) throw new Error('Lokale Zuordnung erst nach Klärung vorhandener Ausführungen ändern.');
    const result = bindProject(this.store, projectId, binding);
    this.store.put('project-setup', projectId, { projectId, state: 'configured', updatedAt: Date.now() });
    return result;
  }
  prepare(projectId, options = {}) {
    this.requireProject(projectId);
    if (!options || Array.isArray(options) || typeof options !== 'object' || Object.keys(options).some((key) => !['agents', 'useGitSecret', 'useJiraSecrets', 'gitAuthorName', 'gitAuthorEmail', 'cloneRepository'].includes(key))) throw new Error('Ungültige lokale Einrichtung.');
    const signature = JSON.stringify(options), pending = this.pending.get(projectId);
    if (pending) {
      if (pending.signature !== signature) throw new Error('Projekteinrichtung läuft bereits.');
      return pending.promise;
    }
    const promise = this.prepareLocal(projectId, options).finally(() => this.pending.delete(projectId));
    this.pending.set(projectId, { signature, promise });
    return promise;
  }
  async prepareLocal(projectId, options) {
    const project = this.requireProject(projectId);
    const names = options.agents || ['codex'];
    if (!Array.isArray(names) || !names.length || new Set(names).size !== names.length || names.some((name) => !['codex', 'claude'].includes(name))) throw new Error('Codex und/oder Claude auswählen.');
    for (const key of ['useGitSecret', 'useJiraSecrets', 'cloneRepository']) if (options[key] !== undefined && typeof options[key] !== 'boolean') throw new Error('Ungültige Auswahl.');
    for (const key of ['gitAuthorName', 'gitAuthorEmail']) if (typeof options[key] !== 'string' || !options[key].trim() || /[\x00-\x1f<>]/.test(options[key]) || options[key].length > 200) throw new Error('Git-Autorname und E-Mail ohne Steuerzeichen angeben.');
    const refs = secretReferences(this.store.root, this.env);
    if (options.useGitSecret && !refs.git.available || options.useJiraSecrets && (!refs.jiraEmail.available || !refs.jiraToken.available)) throw new Error('Die ausgewählten bestehenden Secret-Dateien sind hier nicht verfügbar.');
    const environment = { GIT_AUTHOR_NAME: options.gitAuthorName.trim(), GIT_COMMITTER_NAME: options.gitAuthorName.trim(), GIT_AUTHOR_EMAIL: options.gitAuthorEmail.trim(), GIT_COMMITTER_EMAIL: options.gitAuthorEmail.trim() };
    if (options.useGitSecret || options.useJiraSecrets) environment.ARDAI_SECRETS_PATH = this.env.ARDAI_SECRETS_PATH;
    if (options.useGitSecret) {
      environment.ARDAI_GIT_TOKEN_FILE = refs.git.reference;
      environment.ARDAI_GIT_USERNAME = this.env.ARDAI_GIT_USERNAME || 'git';
    }
    if (options.useJiraSecrets) { environment.ARDAI_JIRA_EMAIL_FILE = refs.jiraEmail.reference; environment.ARDAI_JIRA_TOKEN_FILE = refs.jiraToken.reference; }
    const clone = below(this.store.root, `workspace/${projectId}/clone`), worktrees = below(this.store.root, `worktrees/${projectId}`);
    const existing = this.store.get('project-binding', projectId);
    if (existing) {
      if (this.store.get('project-setup', projectId)?.signature === fingerprint(options)) return existing;
      throw new Error('Projekt ist bereits zugeordnet. Bestehende lokale Zuordnung verwenden.');
    }
    // Materialize configuration before Git, so a failed/repeated request retains
    // the explicitly selected references and never overwrites existing secrets.
    const secretsFile = ensureJson(this.store.root, `config/${projectId}.environment.json`, environment);
    const agentConfigFile = ensureJson(this.store.root, `agents/${projectId}.json`, { agents: Object.fromEntries(names.map((name) => [name, { ...defaults.agents[name], command: name, enabled: true }])) });
    for (const name of names) fs.mkdirSync(below(this.store.root, `agent-environments/${projectId}/${name}/${name === 'codex' ? '.codex' : '.claude'}`), { recursive: true, mode: 0o700 });
    this.store.put('project-setup', projectId, { projectId, state: 'preparing', updatedAt: Date.now() });
    try {
      if (!fs.existsSync(clone)) {
        if (!options.cloneRepository) throw new Error('Klon fehlt. Klonen ausdrücklich auswählen oder vorhandenen Klon zuordnen.');
        fs.mkdirSync(path.dirname(clone), { recursive: true, mode: 0o700 });
        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ARDAI_|ORCHESTRATOR_|CODEX_|ANTHROPIC_|CLAUDE_)/.test(key)));
        Object.assign(env, environment, { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: fileURLToPath(new URL('../../docker/git-askpass.mjs', import.meta.url)) });
        if (env.ARDAI_GIT_TOKEN_FILE) env.ARDAI_GIT_TOKEN_FILE = resolveSecretFile(env.ARDAI_GIT_TOKEN_FILE, { cwd: this.store.root, env });
        // Jira credentials are never passed to a Git clone process.
        for (const key of Object.keys(env)) if (key.startsWith('ARDAI_JIRA_')) delete env[key];
        const remote = project.definition.repository;
        const host = remote.url.includes('://') ? new URL(remote.url).hostname : remote.url.replace(/^[^@]+@/, '').split(':')[0];
        const credential = env.ARDAI_GIT_TOKEN_FILE ? fs.readFileSync(env.ARDAI_GIT_TOKEN_FILE, 'utf8').trim() : '';
        const budget = new ProviderBudget(this.store, accountKey('git', host, env.ARDAI_GIT_USERNAME || '', credential), 2000, 'git');
        const gate = new SharedBudgetGate(this.store, budget.key, 'git');
        await gate.ensureAsync(1); gate.authorize();
        const permit = budget.begin(); budget.recordExternal();
        try { await this.runGit('git', ['clone', '--origin', remote.remote || 'origin', '--', remote.url, clone], { env, timeout: 120000, maxBuffer: 1024 * 1024 }); budget.finish(permit); }
        catch { budget.finish(permit, { failed: true }); throw new Error('Git-Klon fehlgeschlagen. Netzwerk und ausgewählten Git-Zugang prüfen; vorhandene Dateien wurden nicht gelöscht.'); }
      }
      // Re-check immediately before committing the binding, including remote,
      // canonical paths, overlaps and the current shared definition.
      const binding = this.store.transaction(() => {
        if (this.store.get('project-binding', projectId)) throw new Error('Projekt wurde während der Einrichtung bereits lokal zugeordnet.');
        return bindProject(this.store, projectId, { clone, worktrees, secretsFile, agentConfigFile });
      });
      this.store.put('project-setup', projectId, { projectId, state: 'configured', signature: fingerprint(options), updatedAt: Date.now() });
      return binding;
    } catch (error) {
      this.store.put('project-setup', projectId, { projectId, state: 'needs_attention', updatedAt: Date.now() });
      throw error;
    }
  }
  status() {
    if (this.store.get('installation', 'self')?.role !== 'worker') return null;
    const executor = new ProjectExecutor(this.store);
    return { root: this.store.root, projects: this.store.list('project').map(({ projectId }) => {
      const binding = this.store.get('project-binding', projectId);
      let agents = [], configurationReady = false;
      if (binding) try {
        const c = executor.configuration(projectId); configurationReady = true;
        agents = Object.entries(c.config.agents).filter(([, agent]) => agent.enabled !== false).map(([name, agent]) => ({ name, kind: agent.kind, ready: executor.agentReady(projectId, name, c), scope: ['codex', 'claude'].includes(agent.kind) && effectiveAgentHome(this.store, projectId, name, agent.kind) === workerAgentHome(this.store, agent.kind) ? 'worker' : 'project' }));
      } catch { /* UI receives readiness only, never parsed secret contents. */ }
      const login = (agents.length ? agents.filter((a) => ['codex', 'claude'].includes(a.name)).map((a) => a.name) : ['codex', 'claude']).map((name) => {
        const home = workerAgentHome(this.store, name);
        const variables = [`HOME=${quote(home)}`, `${name === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'}=${quote(path.join(home, name === 'codex' ? '.codex' : '.claude'))}`];
        const args = name === 'codex' ? 'login --device-auth' : 'auth login --claudeai';
        return this.env.ARDAI_CONTAINER === '1'
          ? `docker compose --env-file .env -f compose.yaml run --rm --no-deps ${variables.map((v) => '-e ' + v).join(' ')} --entrypoint ${name} worker ${args}`
          : `env ${variables.join(' ')} ${name} ${args}`;
      });
      return { projectId, binding, configurationReady, agents, state: this.pending.has(projectId) ? 'preparing' : this.store.get('project-setup', projectId)?.state === 'preparing' ? 'interrupted' : this.store.get('project-setup', projectId)?.state || (binding ? 'configured' : 'unconfigured'), login };
    }) };
  }
}
