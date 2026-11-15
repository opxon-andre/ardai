import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { migrateProjectLayout } from './project-migration.mjs';
import { dataFile, prepareDataDirectory } from './project-layout.mjs';
import { parseEnv } from 'node:util';
import { mergeComposeEnv, composeValues, parseComposeEnv } from './setup-compose.mjs';
import { applyManagedEnvironment } from './setup-managed.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { below, readJson, writeJson, writeFile, writable, installationPaths, CONTROL, STATUS } from './setup-files.mjs';
import { callRemote } from './state-transfer.mjs';
import { withInstance, setPeerToken, peerToken, commitInstances } from './instances.mjs';
import { normalizeRemote } from './state-sync.mjs';
import { deepMerge, loadProject } from './project.mjs';
import { authConfig } from './auth.mjs';
import { loadEnvironment, normalizeBasePath, uiEnvironment } from './environment.mjs';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('../orchestrator.mjs', import.meta.url));
const secretFields = new Set(['gitToken', 'jiraToken', 'codexKey', 'claudeKey', 'adminPassword']);
const text = (value) => typeof value === 'string' ? value.trim() : '';
function port(value) { const result = Number(value); if (!Number.isInteger(result) || result < 1024 || result > 65535) throw new Error('Port muss zwischen 1024 und 65535 liegen.'); return result; }
function url(value) { const parsed = new URL(value); if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('HTTP(S)-Adresse ohne eingebettete Zugangsdaten angeben.'); return parsed.href.replace(/\/$/, ''); }
export class SetupEngine {
  constructor({ root, env = process.env, run, fetchImpl = fetch, secretTarget = env.ARDAI_SETUP_SECRET_TARGET || path.join(root, 'secrets') }) {
    Object.assign(this, { root, env, fetchImpl, secretTarget });
    this.composeDir = env.ARDAI_SETUP_COMPOSE_DIR || root;
    this.composeEnvName = env.ARDAI_SETUP_ENV_NAME || '.env';
    this.composeEnvFile = below(this.composeDir, this.composeEnvName);
    this.run = run || (async (command, args, options = {}) => {
      const result = await exec(command, args, { timeout: 120000, maxBuffer: 1024 * 1024, windowsHide: true, ...options });
      return result.stdout;
    });
    this.draft = readJson(below(root, `${CONTROL}/draft.json`), {});
    this.checks = []; this.written = false; this.validated = false; this.activated = false;
    const previous = readJson(below(root, `${CONTROL}/installation.json`));
    if (previous?.settings && !Object.keys(this.draft).length) this.draft = previous.settings;
  }
  publicState() {
    const flags = {};
    const relative = this.draft.secretsRelative || 'secrets/setup';
    for (const name of ['git_token', 'jira_token', 'codex_api_key', 'anthropic_api_key', 'admin_password']) {
      flags[name] = fs.existsSync(below(this.root, `${relative}/${name}`, 'secrets'));
    }
    return { root: this.root, draft: this.draft, secretsPresent: flags, checks: this.checks, written: this.written, validated: this.validated,
      runtime: readJson(below(this.root, `${STATUS}/runtime.json`), { state: 'waiting' }), activated: this.activated };
  }
  assertEditable(input = this.draft) {
    if (this.activated) throw new Error('ardai wird bereits gestartet.');
    const runtime = readJson(below(this.root, `${STATUS}/runtime.json`));
    if (runtime && ['ready', 'starting', 'busy'].includes(runtime.state)) throw new Error('Die bisherige Instanz ist noch aktiv. Laufende Aufträge und Runner zuerst regulär beenden; das Setup wartet ohne sie abzubrechen.');
    const projectDir = installationPaths(this.root, { projectRelative: 'workspace/project', worktreesRelative: 'workspace/worktrees', secretsRelative: 'secrets/setup', ...input }).project;
    if (fs.existsSync(dataFile(projectDir, 'migration.lock'))) throw new Error('Die Projektablage wird gerade migriert. Einrichtung erst danach fortsetzen.');
    // PIDs from a different container namespace cannot be checked reliably.
    // Only trust a pause confirmed by our runtime for this exact project.
    if (runtime?.state === 'setup' && runtime.projectDir === projectDir) return;
    let project;
    try { project = loadProject({ cwd: projectDir, env: this.env }); } catch { return; }
    const state = readJson(project.stateFile, {});
    if (fs.existsSync(path.join(project.runtimeDir, 'run.lock')) || state.tasks?.some((task) => task.status === 'running')) throw new Error('Im Projekt ist ein Runner oder eine laufende Aufgabe vermerkt. Die bisherige Instanz zuerst regulär beenden und veraltete Sperren dort prüfen.');
  }
  settings(input) {
    const s = { ...input };
    for (const key of secretFields) delete s[key];
    // Persist only explicitly supported non-secret fields, never arbitrary request objects.
    const result = Object.fromEntries(['projectRelative', 'worktreesRelative', 'secretsRelative', 'repoUrl', 'branch', 'instanceId', 'mode', 'gitName', 'gitEmail', 'gitUsername', 'jiraEnabled', 'jiraUrl', 'jiraEmail', 'cloudId', 'jql', 'uiHost', 'uiPort', 'publicUrl', 'allowedHosts', 'initializeWorker', 'adminEnabled'].map((key) => [key, s[key]]).filter(([, value]) => value !== undefined));
    for (const key of ['branch', 'gitName', 'gitEmail', 'gitUsername', 'cloudId', 'allowedHosts', 'jql']) result[key] = text(s[key]);
    result.projectRelative = s.mode === 'central' ? 'workspace/project' : text(s.projectRelative) || 'workspace/project';
    result.worktreesRelative = s.mode === 'central' ? 'workspace/worktrees' : text(s.worktreesRelative) || 'workspace/worktrees';
    result.secretsRelative = text(s.secretsRelative) || 'secrets/setup';
    installationPaths(this.root, result);
    if (!['worker', 'central'].includes(s.mode)) throw new Error('Zentrale oder Worker auswählen.');
    result.mode = s.mode;
    result.instanceId = text(s.instanceId);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/.test(result.instanceId)) throw new Error('Stabilen Instanznamen mit Buchstaben/Ziffern, - oder _ angeben.');
    result.uiHost = s.uiHost === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0';
    result.uiPort = port(s.uiPort || (s.mode === 'central' ? 4710 : 4711));
    if (result.uiPort === Number(this.env.ARDAI_SETUP_PORT || 4712)) throw new Error('Der ardai-Port muss sich vom Setup-Port unterscheiden.');
    result.agents = Array.isArray(s.agents) ? s.agents.map((agent) => ({ kind: agent.kind, auth: agent.auth })) : [];
    if (result.agents.length > 16 || result.agents.some((agent) => !['claude', 'codex'].includes(agent.kind) || !['api', 'login'].includes(agent.auth))) throw new Error('Nur Claude Code und Codex mit API-Key oder CLI-Login sind unterstützt (maximal 16 Plätze).');
    if (s.mode === 'central' && result.agents.length) throw new Error('Eine Zentrale führt keine Coding-Agenten aus.');
    for (const kind of ['claude', 'codex']) if (new Set(result.agents.filter((a) => a.kind === kind).map((a) => a.auth)).size > 1) throw new Error('Plätze derselben Agentenfamilie teilen dieselbe Anmeldung.');
    result.peers = s.mode === 'central' && Array.isArray(s.peers) ? s.peers.map((peer) => ({ name: text(peer.name), url: url(peer.url) })) : [];
    let peerList = [];
    for (const peer of result.peers) peerList = withInstance(peerList, peer);
    if (peerList.some((peer) => peer.id === result.instanceId) || peerList.length > 32) throw new Error('Gegenstellen benötigen andere Namen als die Zentrale (maximal 32).');
    result.jiraEnabled = s.mode === 'worker' && s.jiraEnabled === true;
    result.adminEnabled = s.adminEnabled === true;
    result.initializeWorker = s.mode === 'worker' && s.initializeWorker === true;
    result.publicUrl = text(s.publicUrl) ? url(s.publicUrl) : '';
    if (result.publicUrl) {
      const publicAddress = new URL(result.publicUrl);
      normalizeBasePath(publicAddress.pathname);
      result.allowedHosts = [...new Set([...text(result.allowedHosts).split(',').map((h) => h.trim()).filter(Boolean), publicAddress.host])].join(',');
    }
    if (result.jiraEnabled) {
      result.jiraUrl = url(s.jiraUrl);
      result.jiraEmail = text(s.jiraEmail);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.jiraEmail)) throw new Error('Für Jira wird die Konto-E-Mail benötigt.');
    }
    return result;
  }
  secret(s, name, supplied, required = false) {
    const relative = `${s.secretsRelative}/${name}`;
    const value = text(supplied);
    if (value) {
      if (/[\r\n\0]/.test(value)) throw new Error('Zugangsdaten müssen einzeilig sein.');
      writeFile(this.root, relative, value + '\n');
    }
    const file = below(this.root, relative, 'secrets');
    if (required && (!fs.existsSync(file) || !fs.readFileSync(file, 'utf8').trim())) throw new Error(`Zugangsdaten fehlen: ${name}.`);
    return file;
  }
  executionEnv(s) {
    return { ...this.env, HOME: installationPaths(this.root, s).home, GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: fileURLToPath(new URL('../docker/git-askpass.mjs', import.meta.url)),
      ARDAI_GIT_TOKEN_FILE: below(this.root, `${s.secretsRelative}/git_token`, 'secrets'), ARDAI_GIT_USERNAME: text(s.gitUsername) || 'git' };
  }
  async project(input) {
    const s = this.settings(input), { project } = installationPaths(this.root, s);
    this.assertEditable(s);
    this.validated = this.written = false;
    const repo = text(input.repoUrl);
    if (!repo || repo.startsWith('-') || /[\r\n\0]/.test(repo)) throw new Error('Git-Repository-URL angeben.');
    if (/^https?:\/\//.test(repo)) url(repo);
    else if (/^ssh:\/\//.test(repo)) { const u = new URL(repo); if (u.password) throw new Error('Kein Passwort in der Git-URL verwenden.'); }
    else if (!/^[\w.-]+@[\w.-]+:[^\s]+$/.test(repo)) below(this.root, repo, 'workspace');
    this.secret(s, 'git_token', input.gitToken);
    fs.mkdirSync(path.dirname(project), { recursive: true, mode: 0o755 });
    const env = this.executionEnv(s);
    if (!fs.existsSync(project) || fs.readdirSync(project).length === 0) {
      const args = ['-c', 'protocol.ext.allow=never', 'clone'];
      if (text(s.branch)) {
        await this.run('git', ['check-ref-format', '--branch', s.branch], { env });
        args.push('--branch', s.branch);
      }
      args.push('--', repo.startsWith('workspace/') ? below(this.root, repo, 'workspace') : repo, project);
      try { await this.run('git', args, { env }); } catch { throw new Error('Git-Klon fehlgeschlagen. Adresse, Zugang und Netzwerk prüfen. Vorhandene Daten wurden nicht gelöscht.'); }
    }
    const actual = text(await this.run('git', ['-C', project, 'rev-parse', '--show-toplevel'], { env }));
    if (fs.realpathSync(actual) !== fs.realpathSync(project)) throw new Error('Das Projekt muss die Wurzel eines eigenen Git-Klons sein. Kein Unterordner des ardai-Repositories.');
    await this.run('git', ['-C', project, 'rev-parse', '--verify', 'HEAD'], { env });
    const remote = text(await this.run('git', ['-C', project, 'remote', 'get-url', 'origin'], { env }));
    const expected = repo.startsWith('workspace/') ? below(this.root, repo, 'workspace') : repo;
    if (normalizeRemote(remote) !== normalizeRemote(expected)) throw new Error('Vorhandener Klon gehört zu einem anderen Git-Remote. Eigenes Unterverzeichnis auswählen.');
    if (!text(s.branch)) { try { s.branch = text(await this.run('git', ['-C', project, 'symbolic-ref', '--short', 'HEAD'], { env })); } catch { throw new Error('Einen bestehenden Basisbranch auswählen.'); } }
    const common = text(await this.run('git', ['-C', project, 'rev-parse', '--git-common-dir'], { env }));
    below(this.root, path.relative(this.root, path.resolve(project, common)));
    writable(project);
    this.draft = { ...s, repoUrl: repo };
    writeJson(this.root, `${CONTROL}/draft.json`, this.draft);
    this.validated = this.written = false;
    return { message: 'Projektklon geprüft. Bestehende Branches wurden nicht gewechselt oder zurückgesetzt.', project };
  }
  async save(input) {
    this.assertEditable();
    this.validated = this.written = false;
    const s = this.settings(input), paths = installationPaths(this.root, s);
    if (!this.draft.repoUrl || s.projectRelative !== this.draft.projectRelative || text(input.repoUrl) !== this.draft.repoUrl) throw new Error('Zuerst den Projektklon prüfen.');
    s.repoUrl = this.draft.repoUrl;
    if (s.peers.length && input.registerPeers !== true) throw new Error('Die Eintragung der Gegenstellen inklusive Git-Commit/Push bestätigen.');
    if (!s.gitName || !s.gitEmail) throw new Error('Git-Name und Git-E-Mail für Commits angeben.');
    for (const value of [s.gitName, s.gitEmail, s.gitUsername, s.allowedHosts, s.cloudId]) if (typeof value === 'string' && /[\r\n\0]/.test(value)) throw new Error('Mehrzeilige Eingaben sind hier nicht erlaubt.');
    const env = this.executionEnv(s);
    const actual = text(await this.run('git', ['-C', paths.project, 'rev-parse', '--show-toplevel'], { env }));
    if (fs.realpathSync(actual) !== fs.realpathSync(paths.project)) throw new Error('Projektklon stimmt nicht überein.');
    fs.mkdirSync(paths.secrets, { recursive: true, mode: 0o700 });
    if (s.mode === 'worker') fs.mkdirSync(paths.worktrees, { recursive: true, mode: 0o755 });
    writable(paths.project); writable(paths.secrets);
    if (s.mode === 'worker') writable(paths.worktrees);
    const secretEnv = {};
    const put = (key, name, supplied, required = false) => {
      const file = this.secret(s, name, supplied, required);
      if (fs.existsSync(file)) secretEnv[key] = path.posix.join(this.secretTarget, path.relative(path.join(this.root, 'secrets'), file).split(path.sep).join('/'));
    };
    put('ARDAI_UI_TOKEN_FILE', 'ui_token', fs.existsSync(below(this.root, `${s.secretsRelative}/ui_token`)) ? '' : crypto.randomBytes(24).toString('hex'), true);
    put('ARDAI_API_TOKEN_FILE', 'api_token', fs.existsSync(below(this.root, `${s.secretsRelative}/api_token`)) ? '' : crypto.randomBytes(32).toString('hex'), true);
    put('ARDAI_GIT_TOKEN_FILE', 'git_token', input.gitToken);
    if (s.adminEnabled) put('ARDAI_ADMIN_PASSWORD_FILE', 'admin_password', input.adminPassword, true);
    const adminFile = below(this.root, `${s.secretsRelative}/admin_password`);
    if (s.adminEnabled && fs.existsSync(adminFile) && fs.readFileSync(adminFile, 'utf8').trim().length < 20) throw new Error('Admin-Passwort muss mindestens 20 Zeichen haben.');
    const agents = { claude: { enabled: false }, codex: { enabled: false }, codex2: { enabled: false } }, counts = {};
    for (const agent of s.agents) {
      const n = counts[agent.kind] = (counts[agent.kind] || 0) + 1, name = agent.kind + (n === 1 ? '' : n);
      agents[name] = { ...(n > 1 ? { extends: agent.kind } : {}), enabled: true };
      if (agent.auth === 'api') put(agent.kind === 'codex' ? 'CODEX_API_KEY_FILE' : 'ANTHROPIC_API_KEY_FILE', agent.kind === 'codex' ? 'codex_api_key' : 'anthropic_api_key', agent.kind === 'codex' ? input.codexKey : input.claudeKey, true);
    }
    if (s.jiraEnabled) {
      put('ARDAI_JIRA_TOKEN_FILE', 'jira_token', input.jiraToken, true);
      put('ARDAI_JIRA_EMAIL_FILE', 'jira_email', s.jiraEmail, true);
    }
    if (fs.existsSync(path.join(paths.project, 'ardai.config.json')) && !fs.existsSync(dataFile(paths.project, 'ardai.config.json'))) migrateProjectLayout({ cwd: paths.project, env: {} });
    prepareDataDirectory(paths.project);
    const file = below(this.root, `${s.projectRelative}/.ardai/ardai.config.json`, 'workspace');
    const existing = readJson(file, { schemaVersion: 2 });
    const config = deepMerge(existing, { schemaVersion: 2, central: { enabled: s.mode === 'central' }, language: 'de',
      ui: { port: s.uiPort }, baseBranch: text(s.branch) || 'main', worktreeRoot: path.relative(paths.project, paths.worktrees),
      jiraBaseUrl: s.jiraEnabled ? s.jiraUrl : '', source: { enabled: s.jiraEnabled, cloudId: text(s.cloudId) }, agents,
      codeGraph: { python: null }, ollama: { enabled: false } });
    // Explicitly turn off old custom slots; only the selected slots may be enabled.
    for (const name of Object.keys(config.agents)) if (!Object.hasOwn(agents, name)) config.agents[name].enabled = false;
    const revision = crypto.randomUUID();
    const runtimeEnv = { ARDAI_SETUP_REVISION: revision, ARDAI_PROJECT_DIR: paths.project, ...secretEnv, ARDAI_UI_HOST: s.uiHost, ARDAI_UI_PORT: String(s.uiPort), ARDAI_INSTANCE_ID: s.instanceId,
      ARDAI_UI_ALLOWED_HOSTS: text(s.allowedHosts), ARDAI_PUBLIC_URL: s.publicUrl, ARDAI_BASE_PATH: s.publicUrl ? normalizeBasePath(new URL(s.publicUrl).pathname) : '', ARDAI_SECRETS_PATH: this.secretTarget,
      ARDAI_GIT_USERNAME: text(s.gitUsername) || 'git', GIT_AUTHOR_NAME: s.gitName, GIT_AUTHOR_EMAIL: s.gitEmail,
      GIT_COMMITTER_NAME: s.gitName, GIT_COMMITTER_EMAIL: s.gitEmail };
    writeJson(this.root, `${s.projectRelative}/.ardai/ardai.config.json`, config);
    const ownEnvRelative = `${s.projectRelative}/.ardai/.ardai.env`, ownEnvFile = below(this.root, ownEnvRelative);
    const ownEnv = fs.existsSync(ownEnvFile) ? parseEnv(fs.readFileSync(ownEnvFile, 'utf8')) : {};
    for (const key of Object.keys(ownEnv)) if (/^(?:ARDAI_(?:UI_|API_|JIRA_|GIT_|ADMIN_|PUBLIC_|BASE_|INSTANCE_|SECRETS_|DOTENV_|FILE_SECRET_|SETUP_)|CODEX_API_KEY|ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN|ORCHESTRATOR_CONFIG)/.test(key)) delete ownEnv[key];
    writeFile(this.root, ownEnvRelative, '# Managed by ardai setup; secret values are stored outside this repository.\n' + Object.entries({ ...ownEnv, ...runtimeEnv }).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n');
    for (const peer of s.peers) {
      const value = text(input.peerTokens?.[peer.name]);
      if (value) setPeerToken(below(this.root, 'secrets/home/.ardai/peer-tokens.json'), peer.url, value);
    }
    this.candidate = { version: 1, revision, projectDir: paths.project, settings: s, env: runtimeEnv };
    writeJson(this.root, `${CONTROL}/candidate.json`, this.candidate);
    writeJson(this.root, `${CONTROL}/draft.json`, s);
    this.draft = s; this.written = true; this.validated = false; this.checks = [];
    return { message: '.ardai/ardai.config.json, .ardai/.ardai.env, Secret-Dateien und Startkonfiguration geschrieben. Die Compose-.env wird nach erfolgreicher Prüfung beim bestätigten Start aktualisiert. Bestehende geänderte Dateien wurden gesichert.', files: [file, ownEnvFile, below(this.root, `${CONTROL}/candidate.json`), paths.secrets] };
  }
  validationEnv() {
    const compose = fs.existsSync(this.composeEnvFile) ? parseComposeEnv(fs.readFileSync(this.composeEnvFile, 'utf8')) : {};
    const env = applyManagedEnvironment(this.candidate, { ...compose, ...this.env });
    env.HOME = installationPaths(this.root, this.draft).home; env.ARDAI_SETUP_CHILD = '1';
    delete env.ARDAI_SETUP_CONTROL;
    for (const [key, value] of Object.entries(this.candidate.env)) if (key.endsWith('_FILE') && value.startsWith(this.secretTarget + '/')) env[key] = path.join(this.root, 'secrets', value.slice(this.secretTarget.length + 1));
    loadEnvironment({ cwd: this.candidate.projectDir, env });
    return env;
  }
  async check() {
    this.assertEditable();
    this.candidate ||= readJson(below(this.root, `${CONTROL}/candidate.json`));
    if (!this.candidate || !this.written) throw new Error('Zuerst die Konfiguration schreiben.');
    const s = this.draft, env = this.validationEnv(), checks = [];
    const check = async (name, fn) => { try { const note = await fn(); checks.push({ name, result: 'pass', note: note || 'OK' }); } catch (error) { checks.push({ name, result: 'fail', note: error.message }); } };
    await check('Compose-.env aktualisierbar', async () => { writable(this.composeDir); if (fs.existsSync(this.composeEnvFile) && !fs.statSync(this.composeEnvFile).isFile()) throw new Error('Die Compose-.env ist keine Datei.'); return 'Die wirksamen Einstellungen werden beim bestätigten Start in ' + this.composeEnvFile + ' geschrieben.'; });
    await check('Dateien und Projektkonfiguration', async () => { const project = loadProject({ cwd: this.candidate.projectDir, env }); uiEnvironment(project.config.ui, env); authConfig(env); for (const value of Object.values(this.candidate.env).filter((v) => v.startsWith(this.secretTarget + '/'))) { const real = path.join(this.root, 'secrets', value.slice(this.secretTarget.length + 1)); if (!fs.statSync(real).isFile()) throw new Error('Secret-Datei fehlt.'); } });
    await check('Git-Repository und Remote-Zugriff', async () => { await this.run('git', ['-C', this.candidate.projectDir, 'ls-remote', '--exit-code', 'origin', 'HEAD'], { env, timeout: 30000 }).catch(() => { throw new Error('Git-Remote nicht lesbar. URL, Anmeldung und Netzwerk prüfen.'); }); });
    await check('Zielport', async () => {
      const { createServer } = await import('node:net');
      await new Promise((resolve, reject) => { const server = createServer(); server.once('error', () => reject(new Error(`Port ${s.uiPort} ist bereits belegt.`))); server.listen(s.uiPort, s.uiHost, () => server.close(resolve)); });
    });
    for (const kind of new Set(s.agents.map((agent) => agent.kind))) {
      const agent = s.agents.find((a) => a.kind === kind);
      await check(`${kind}: CLI und Anmeldung`, async () => {
        await this.run(kind, ['--version'], { env, timeout: 10000 }).catch(() => { throw new Error('CLI im Image nicht verfügbar.'); });
        if (agent.auth === 'login') {
          const authStatus = await this.run(kind, kind === 'codex' ? ['login', 'status'] : ['auth', 'status'], { env, timeout: 15000 }).catch(() => { throw new Error('CLI-Login fehlt. Den angezeigten Login-Befehl im Terminal ausführen und erneut prüfen.'); });
          if (/not logged|logged out|"loggedIn"\s*:\s*false/i.test(authStatus)) throw new Error('CLI ist noch nicht angemeldet. Login durchführen und erneut prüfen.');
          checks.push({ name: `${kind}: Kontingent`, result: 'warn', note: 'Anmeldung lokal geprüft. Kontingent und Modellzugriff werden erst beim ersten Agentenauftrag bestätigt; es wurde keine Modellanfrage gestellt.' });
        } else {
          const response = await this.fetchImpl(kind === 'codex' ? 'https://api.openai.com/v1/models' : 'https://api.anthropic.com/v1/models', { headers: kind === 'codex' ? { Authorization: 'Bearer ' + env.CODEX_API_KEY } : { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' }, redirect: 'error', signal: AbortSignal.timeout(10000) }).catch(() => { throw new Error('API-Prüfung nicht erreichbar. Netzwerk und Proxy prüfen.'); });
          if (!response.ok) throw new Error(`API-Zugang abgelehnt (HTTP ${response.status}). Key und Berechtigungen prüfen.`);
          await response.body?.cancel?.();
        }
      });
    }
    if (s.jiraEnabled) {
      await check('Jira REST-Anmeldung', async () => {
        const response = await this.fetchImpl(s.jiraUrl + '/rest/api/3/myself', { headers: { Authorization: 'Basic ' + Buffer.from(s.jiraEmail + ':' + env.ARDAI_JIRA_TOKEN).toString('base64') }, redirect: 'error', signal: AbortSignal.timeout(10000) }).catch(() => { throw new Error('Jira ist nicht erreichbar. URL und Netzwerk prüfen.'); });
        if (!response.ok) throw new Error(`Jira-Anmeldung abgelehnt (HTTP ${response.status}). Konto-E-Mail und API-Token prüfen.`);
        await response.body?.cancel?.();
      });
      checks.push({ name: 'Jira-Ticketimport über MCP', result: 'warn', note: 'REST-Anmeldung ersetzt nicht den Atlassian-MCP-Zugang der Coding-Agenten. Cloud-ID und MCP-Anmeldung separat konfigurieren; sonst lokale JSON-Aufgaben verwenden. Dieser Zugriff wurde nicht geprüft.' });
    }
    if (s.mode === 'central') {
      const local = text(await this.run('git', ['-C', this.candidate.projectDir, 'remote', 'get-url', 'origin'], { env }));
      for (const peer of s.peers) await check(`Gegenstelle ${peer.name}`, async () => {
        const token = peerToken(below(this.root, 'secrets/home/.ardai/peer-tokens.json'), peer.url);
        if (!token) throw new Error('API-Token der Gegenstelle fehlt.');
        const snapshot = await callRemote(peer.url, token, 'ardai_monitor_snapshot', {}, { fetchImpl: this.fetchImpl, timeoutMs: 10000 }).catch(() => { throw new Error('Gegenstelle nicht erreichbar oder API-Zugang abgelehnt. URL, Token und Version prüfen.'); });
        if (snapshot?.version !== 1 || normalizeRemote(snapshot.repository) !== normalizeRemote(local)) throw new Error('Gegenstelle gehört zu einem anderen Projekt oder benötigt ein Update.');
      });
      if (s.peers.length && !checks.some((c) => c.result === 'fail')) await check('Gemeinsame Instanzregistry', async () => {
        commitInstances({ repoRoot: this.candidate.projectDir, cacheFile: loadProject({ cwd: this.candidate.projectDir, env }).runtimeDir + '/instances.json', remote: 'origin', branch: s.branch || 'main', env,
          change: (list) => s.peers.reduce((current, peer) => current.some((item) => item.name === peer.name && item.url === peer.url) ? current : withInstance(current, peer), list), message: 'ardai: Gegenstellen im Setup einrichten' });
      });
    }
    if (s.initializeWorker && !checks.some((c) => c.result === 'fail')) {
      await check('Worker initialisieren', async () => { await this.run(process.execPath, [script, 'init'], { cwd: this.candidate.projectDir, env, timeout: 120000 }).catch(() => { throw new Error('Worker-Initialisierung fehlgeschlagen. Git-Schreibzugriff, Identität und Branches prüfen. Details stehen im Projektzustand.'); }); });
    }
    this.checks = checks; this.validated = !checks.some((c) => c.result === 'fail');
    this.checkedFingerprint = this.fingerprint();
    writeJson(this.root, `${CONTROL}/checks.json`, { revision: this.candidate.revision, checks, validated: this.validated }, { backup: false });
    return { checks, validated: this.validated };
  }
  retryStart() {
    if (!this.activated || !this.validated || !this.candidate) throw new Error('Zuerst die Einrichtung abschließen.');
    const runtime = readJson(below(this.root, `${STATUS}/runtime.json`));
    if (runtime?.state !== 'error') throw new Error('Start läuft noch oder ardai ist bereits erreichbar.');
    writeJson(this.root, `${CONTROL}/request.json`, { action: 'start', revision: this.candidate.revision, nonce: crypto.randomUUID() }, { backup: false });
    return { message: 'Start erneut angefordert.' };
  }
  fingerprint() {
    const hash = crypto.createHash('sha256');
    for (const relative of [`${this.draft.projectRelative}/.ardai/ardai.config.json`, `${this.draft.projectRelative}/.ardai/.ardai.env`, `${CONTROL}/candidate.json`]) hash.update(fs.readFileSync(below(this.root, relative)));
    for (const [key, value] of Object.entries(this.candidate.env)) if (key.endsWith('_FILE') && value.startsWith(this.secretTarget + '/')) hash.update(fs.readFileSync(below(this.root, 'secrets/' + value.slice(this.secretTarget.length + 1), 'secrets')));
    hash.update(fs.existsSync(this.composeEnvFile) ? fs.readFileSync(this.composeEnvFile) : '<missing-compose-env>');
    return hash.digest('hex');
  }
  activate({ acknowledgeWarnings = false } = {}) {
    this.assertEditable();
    if (!this.validated || !this.candidate) throw new Error('Zuerst alle Prüfungen erfolgreich abschließen.');
    if (this.checks.some((c) => c.result === 'warn') && !acknowledgeWarnings) throw new Error('Die verbleibenden Hinweise müssen ausdrücklich bestätigt werden.');
    const onDisk = readJson(below(this.root, `${CONTROL}/candidate.json`));
    if (this.checkedFingerprint !== this.fingerprint()) throw new Error('Dateien haben sich seit der Prüfung geändert. Erneut prüfen.');
    if (onDisk?.revision !== this.candidate.revision) throw new Error('Konfiguration wurde verändert. Erneut prüfen.');
    const previous = fs.existsSync(this.composeEnvFile) ? fs.readFileSync(this.composeEnvFile, 'utf8') : '';
    const values = composeValues(this.candidate, this.root);
    writeFile(this.composeDir, this.composeEnvName, mergeComposeEnv(previous, values));
    const written = parseComposeEnv(fs.readFileSync(this.composeEnvFile, 'utf8'));
    for (const key of ['ARDAI_PROJECT_DIR', 'ARDAI_UI_HOST', 'ARDAI_UI_PORT', 'ARDAI_SETUP_REVISION']) if (written[key] !== values[key]) throw new Error('Compose-.env konnte nicht korrekt gespeichert werden.');
    writeJson(this.root, `${CONTROL}/installation.json`, this.candidate);
    writeJson(this.root, `${CONTROL}/request.json`, { action: 'start', revision: this.candidate.revision, nonce: crypto.randomUUID() }, { backup: false });
    this.activated = true;
    return { seconds: 15, message: 'Compose-.env aktualisiert. ardai wird gestartet. Die Weiterleitung erfolgt erst nach erfolgreicher Erreichbarkeitsprüfung.' };
  }
}
