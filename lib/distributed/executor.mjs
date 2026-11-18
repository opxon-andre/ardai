import { effectiveAgentHome } from './agent-auth.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentRun } from '../agents.mjs';
import { Git } from '../git.mjs';
import { deepMerge, resolveAgents } from '../project.mjs';
import { taskPrompt } from '../prompts.mjs';
import { JiraClient, loadJiraAuth, transitionTo } from '../jira.mjs';
import { normalizeRemote } from '../state-sync.mjs';
import { projectConfiguration } from './projects.mjs';
import { prepareDataDirectory } from '../project-layout.mjs';
import { killTree } from '../platform.mjs';
import { summarize } from '../handoff.mjs';
import { ProviderBudget, ProviderWait, accountKey } from './provider-budget.mjs';
import { SharedBudgetGate } from './shared-budget.mjs';
import { resolveSecretFile } from '../environment.mjs';
import { selectTask } from '../planning.mjs';

const defaults = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../config.json', import.meta.url)), 'utf8'));
export class ProjectExecutor {
  constructor(store) { this.store = store; this.runs = new Map(); this.checkpoints = new Map(); this.checked = new Map(); }
  configuration(projectId) {
    const local = projectConfiguration(this.store, projectId), definition = this.store.get('project', projectId).definition;
    if (!local.agentConfigFile) throw new Error('Lokale Agentenkonfiguration fehlt.');
    const installation = JSON.parse(fs.readFileSync(local.agentConfigFile, 'utf8'));
    if (!installation.agents || typeof installation.agents !== 'object') throw new Error('agents-Objekt in lokaler Agentenkonfiguration erforderlich.');
    const config = deepMerge(defaults, local.config);
    config.agents = resolveAgents(installation.agents);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ARDAI_|ORCHESTRATOR_|CODEX_|OPENAI_|ANTHROPIC_|CLAUDE_)/.test(key)));
    if (local.secretsFile) {
      const secrets = JSON.parse(fs.readFileSync(local.secretsFile, 'utf8'));
      if (!secrets || Array.isArray(secrets) || typeof secrets !== 'object' || Object.entries(secrets).some(([key, value]) => !/^[A-Z_][A-Z0-9_]*$/.test(key) || typeof value !== 'string')) throw new Error('Lokale Secret-Datei benötigt eine Zuordnung von Umgebungsnamen zu Zeichenketten.');
      Object.assign(env, secrets);
    }
    env.ARDAI_SECRETS_PATH ||= path.join(this.store.root, 'secrets');
    for (const name of ['ARDAI_JIRA_EMAIL', 'ARDAI_JIRA_TOKEN', 'CODEX_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
      if (!env[name + '_FILE']) continue;
      if (env[name]) throw new Error('Zugang doppelt als Wert und Datei konfiguriert.');
      env[name] = fs.readFileSync(resolveSecretFile(env[name + '_FILE'], { cwd: this.store.root, env }), 'utf8').trim();
    }
    env.GIT_TERMINAL_PROMPT = '0';
    const git = new Git(local.clone, config, { env });
    const auth = loadJiraAuth({ config, repoRoot: local.clone, env });
    const gitHost = definition.repository.url.includes('://') ? new URL(definition.repository.url).hostname : definition.repository.url.replace(/^[^@]+@/, '').split(':')[0];
    const gitCredential = env.ARDAI_GIT_TOKEN_FILE ? fs.readFileSync(resolveSecretFile(env.ARDAI_GIT_TOKEN_FILE, { cwd: this.store.root, env }), 'utf8').trim() : '';
    const gitBudget = new ProviderBudget(this.store, accountKey('git', gitHost, env.ARDAI_GIT_USERNAME || '', gitCredential), 2000, 'git');
    const gitGate = new SharedBudgetGate(this.store, gitBudget.key, 'git');
    const gitCommand = git.git.bind(git);
    git.git = (cwd, args, options) => { if (['fetch', 'push'].includes(args[0])) { gitGate.authorize(); gitBudget.recordExternal(); } return gitCommand(cwd, args, options); };
    const jiraBudget = auth ? new ProviderBudget(this.store, accountKey('jira', auth.baseUrl, auth.email), 1000, 'jira') : null;
    const jiraGate = jiraBudget ? new SharedBudgetGate(this.store, jiraBudget.key, 'jira') : null;
    return { local, definition, config, env, git, gitBudget, jiraBudget, gitGate, jiraGate, jira: auth ? new JiraClient({ ...auth, fetchImpl: (input, init) => { jiraGate.authorize(); return jiraBudget.fetch(input, init); } }) : null };
  }
  reservePhase(c, jira = false) {
    let waiting;
    for (const gate of [c.gitGate, ...(jira && c.jiraGate ? [c.jiraGate] : [])]) try { gate.ensure(5); } catch (error) { waiting ||= error; }
    if (waiting) throw waiting;
  }
  async reserveCompletion(c, jira = false, shouldContinue = () => true) {
    await Promise.all([c.gitGate.ensureAsync(5, shouldContinue), ...(jira && c.jiraGate ? [c.jiraGate.ensureAsync(5, shouldContinue)] : [])]);
  }
  projects() {
    return this.store.list('project-binding').filter((binding) => {
      try { const c = this.configuration(binding.projectId); return Object.entries(c.config.agents).some(([name, a]) => a.enabled !== false && this.agentReady(binding.projectId, name, c)); } catch { return false; }
    }).map((binding) => binding.projectId);
  }
  agents() {
    return [...new Set(this.projects().flatMap((projectId) => Object.entries(this.configuration(projectId).config.agents).filter(([, a]) => a.enabled !== false).map(([name]) => name)))];
  }
  agentReady(projectId, name, c) {
    const a = c.config.agents[name], command = path.basename(a.command || '').replace(/\.exe$/i, '');
    if (!['codex', 'claude'].includes(command)) return true;
    const home = effectiveAgentHome(this.store, projectId, name, a.kind);
    if (a.kind === 'codex') return Boolean(c.env.CODEX_API_KEY || a.env?.CODEX_API_KEY || fs.existsSync(path.join(home, '.codex/auth.json')));
    return Boolean(c.env.ANTHROPIC_API_KEY || c.env.ANTHROPIC_AUTH_TOKEN || c.env.CLAUDE_CODE_OAUTH_TOKEN || a.env?.ANTHROPIC_API_KEY || a.env?.ANTHROPIC_AUTH_TOKEN || a.env?.CLAUDE_CODE_OAUTH_TOKEN || fs.existsSync(path.join(home, '.claude/.credentials.json')));
  }
  select(task, busy) {
    let config, c;
    try { c = this.configuration(task.projectId); config = c.config; } catch { return null; }
    const agents = config.agents;
    const eligible = Object.entries(agents).filter(([name, a]) => a.enabled !== false && this.agentReady(task.projectId, name, c) && !busy.some((e) => e.agent === name));
    const preference = typeof task.agentPreference === 'string' ? task.agentPreference : typeof task.input?.preferredAgent === 'string' ? task.input.preferredAgent : null;
    const candidate = { ...task.input, id: task.taskId, status: 'ready', domain: task.input?.domain || [''], dependsOn: [], preferredAgent: preference };
    const running = busy.filter((e) => e.projectId === task.projectId).map((e) => {
      const current = this.store.get('worker-task', `${e.projectId}:${e.taskId}`);
      return { ...current?.input, id: e.taskId, status: 'running', domain: current?.input?.domain || [''], assignedAgent: e.agent };
    });
    const names = [eligible.find(([name]) => name === preference)?.[0], ...eligible.map(([name]) => name)].filter(Boolean);
    return names.find((agent) => selectTask(agent, [candidate, ...running], agents, { inScope: (t) => t.id === candidate.id, isAvailable: (name) => eligible.some(([n]) => n === name), busyAgents: new Set(busy.map((e) => e.agent)), softDomains: config.scheduling?.softDomains || [] })) || null;
  }
  branch(task) {
    const label = task.input?.id || task.source?.issueKey || task.taskId;
    if (typeof label !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(label)) throw new Error('Ungültige Aufgabenkennung für Git-Branch.');
    return task.resume?.branch || `task/${label}`;
  }
  async check(task, execution = null) {
    const c = this.configuration(task.projectId), branch = this.branch(task);
    const cacheKey = `${task.projectId}:${task.taskId}:${this.store.get('project', task.projectId).revision}:${execution?.reconciledOwner || ''}`;
    const cached = this.checked.get(cacheKey);
    if (cached && Date.now() - cached.checkedAt < 2000) return cached;
    c.git.git(c.local.clone, ['check-ref-format', '--branch', branch]);
    c.git.git(c.local.clone, ['var', 'GIT_AUTHOR_IDENT']);
    c.git.git(c.local.clone, ['var', 'GIT_COMMITTER_IDENT']);
    const remote = c.git.git(c.local.clone, ['config', '--get', `remote.${c.config.remote}.url`]).stdout;
    if (normalizeRemote(remote) !== normalizeRemote(c.definition.repository.url)) throw new Error('Repository-Zuordnung wurde lokal geändert.');
    this.reservePhase(c, task.source?.provider === 'jira');
    if (task.source?.provider === 'jira' && c.jiraBudget) {
      const budget = this.store.get('provider-budget', c.jiraBudget.key);
      const until = Math.max(budget?.notBefore || 0, budget?.busyUntil || 0);
      if (until > Date.now()) throw new ProviderWait(budget?.busyUntil > Date.now() ? 1000 : until - Date.now());
    }
    // Required provider access must succeed; the legacy fetch helpers deliberately
    // tolerate outages and are therefore insufficient for this start check.
    const permit = c.gitBudget.begin();
    try { c.git.git(c.local.clone, ['fetch', '--prune', c.config.remote]); c.gitBudget.finish(permit); }
    catch (error) { c.gitBudget.finish(permit, { failed: true }); throw error; }
    const integration = `refs/remotes/${c.config.remote}/${c.config.integrationBranch}`;
    if (!c.git.branchExists(integration)) throw new Error('Veröffentlichter Integration-Branch fehlt.');
    const existing = c.git.branchExists(`refs/heads/${branch}`) || c.git.branchExists(`refs/remotes/${c.config.remote}/${branch}`);
    const known = execution ? this.store.get('execution', execution.executionId) : task.previousExecutionId ? this.store.get('execution', task.previousExecutionId) : null;
    const ownContinuation = known && known.projectId === task.projectId && known.taskId === task.taskId && (known.reconciledOwner === this.store.get('installation', 'self').workerId || known.ownedBranch === branch);
    if (existing && !task.resume?.commit && !ownContinuation) {
      const error = new Error('ownership_conflict');
      const ref = c.git.branchExists(`refs/remotes/${c.config.remote}/${branch}`) ? `refs/remotes/${c.config.remote}/${branch}` : `refs/heads/${branch}`;
      error.evidence = { branch, commit: c.git.git(c.local.clone, ['rev-parse', ref]).stdout }; throw error;
    }
    if (task.resume?.commit) {
      const ref = task.resume.localOnly && ownContinuation ? `refs/heads/${branch}` : `refs/remotes/${c.config.remote}/${branch}`;
      if (!/^[0-9a-f]{40,64}$/.test(task.resume.commit) || !c.git.branchExists(ref)) throw new Error('Unklarer Übergabe-Commit.');
      c.git.git(c.local.clone, ['merge-base', '--is-ancestor', task.resume.commit, ref]);
    }
    if (ownContinuation && c.git.branchExists(`refs/heads/${branch}`) && c.git.branchExists(`refs/remotes/${c.config.remote}/${branch}`)
      && c.git.git(c.local.clone, ['merge-base', '--is-ancestor', `refs/remotes/${c.config.remote}/${branch}`, `refs/heads/${branch}`], { check: false }).code !== 0) throw new Error('ownership_conflict');
    const mergeProof = this.completionEvidence(c, branch, task.integrationBase || known?.integrationBase, true);
    if (task.source?.provider === 'jira') {
      if (!c.jira) throw new Error('Lokaler Jira-Zugang fehlt.');
      const issue = await c.jira.request('GET', `/rest/api/3/issue/${encodeURIComponent(task.source.issueId)}?fields=status,updated,project`);
      if (c.definition.jira?.projectKey && issue?.fields?.project?.key !== c.definition.jira.projectKey) throw new Error('needs_reconciliation');
      const category = issue?.fields?.status?.statusCategory?.key;
      if (category && Number.isFinite(Date.parse(issue.fields?.updated))) this.store.put('jira-issue-cache', `${c.jiraBudget.key}:${task.source.issueId}`, { category, updated: issue.fields.updated, projectKey: issue?.fields?.project?.key, fetchedAt: Date.now() });
      this.onIssueStatus?.(task, category, issue.fields?.updated);
      if (!category || !mergeProof && (category === 'done' || category === 'indeterminate' && !task.resume?.commit && !ownContinuation)) throw new Error('needs_reconciliation');
    }
    const checked = { jira: true, git: true, checkedAt: Date.now(), ...(mergeProof ? { mergeProof } : {}) };
    this.checked.set(cacheKey, checked);
    return checked;
  }
  completionEvidence(c, branch, integrationBase, checkLocal = false) {
    const remote = `refs/remotes/${c.config.remote}/${branch}`, integration = `refs/remotes/${c.config.remote}/${c.config.integrationBranch}`;
    if (!c.git.branchExists(remote) || !c.git.branchExists(integration)) return null;
    const commit = c.git.git(c.local.clone, ['rev-parse', remote]).stdout;
    if (checkLocal && c.git.branchExists(`refs/heads/${branch}`) && c.git.git(c.local.clone, ['rev-parse', `refs/heads/${branch}`]).stdout !== commit) return null;
    if (c.git.git(c.local.clone, ['merge-base', '--is-ancestor', commit, integration], { check: false }).code !== 0) return null;
    if (integrationBase && /^[a-f0-9]{40,64}$/.test(integrationBase)) {
      if (!c.git.branchExists(integrationBase) || c.git.git(c.local.clone, ['merge-base', '--is-ancestor', commit, integrationBase], { check: false }).code === 0) return null;
    } else {
      const merges = c.git.git(c.local.clone, ['log', integration, '--merges', '--format=%P%x09%s']).stdout.split('\n');
      if (!merges.some((line) => { const [parents, title] = line.split('\t'); return parents?.split(' ').slice(1).includes(commit) && title?.startsWith(`Merge ${branch}:`); })) return null;
    }
    return { verified: true, commit, integrationBranch: c.config.integrationBranch, integrationCommit: c.git.git(c.local.clone, ['rev-parse', integration]).stdout };
  }
  async start(task, execution, onStart, shouldStart = () => true) {
    // This object belongs only to this running execution. Updates in SQLite are
    // read on later starts, not applied to a running process or saved per task.
    const c = this.configuration(task.projectId), agent = execution.agent, branch = this.branch(task);
    await this.reserveCompletion(c, task.source?.provider === 'jira', shouldStart);
    if (!shouldStart()) { const error = new Error('worker_paused'); error.code = 'WORKER_PAUSED'; throw error; }
    c.git.ensureIntegrationBranch();
    const wt = c.git.ensureWorktree(agent);
    const currentIntegration = c.git.git(c.local.clone, ['rev-parse', `refs/remotes/${c.config.remote}/${c.config.integrationBranch}`]).stdout;
    const previous = task.previousExecutionId ? this.store.get('execution', task.previousExecutionId) : null;
    const integrationBase = task.integrationBase || execution.integrationBase || previous?.integrationBase || currentIntegration;
    await c.git.checkoutTaskBranch(wt, branch, { fetch: false, baseRef: currentIntegration });
    const persisted = this.store.get('execution', execution.executionId);
    if (persisted) this.store.put('execution', execution.executionId, { ...persisted, ownedBranch: branch, worktree: wt, branch, integrationBase });
    if (task.resume?.commit) c.git.git(wt, ['merge-base', '--is-ancestor', task.resume.commit, 'HEAD']);
    const resultDir = path.join(wt, '.ardai/.orchestrator-run');
    prepareDataDirectory(wt);
    fs.mkdirSync(resultDir, { recursive: true }); fs.rmSync(path.join(resultDir, 'result.json'), { force: true });
    const input = { ...task.input, id: task.input?.id || task.source?.issueKey || task.taskId, branch, jira: task.source?.provider === 'jira', domain: task.input?.domain || [''], acceptanceCriteria: task.input?.acceptanceCriteria || [] };
    if (c.jira && task.source?.provider === 'jira') for (;;) {
      try { await transitionTo(c.jira, task.source.issueId, 'In Progress', { soft: false }); break; }
      catch (error) { if (!error.sharedBudget) throw error; await this.reserveCompletion(c, true); }
      if (!shouldStart()) { const error = new Error('worker_paused'); error.code = 'WORKER_PAUSED'; throw error; }
    }
    if (!shouldStart()) { const error = new Error('worker_paused'); error.code = 'WORKER_PAUSED'; throw error; }
    const home = effectiveAgentHome(this.store, task.projectId, agent, c.config.agents[agent].kind);
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const environment = { ...c.env, HOME: home, CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
    for (const key of Object.keys(environment)) if (key.startsWith('ARDAI_JIRA_')) delete environment[key];
    const cfg = { ...c.config.agents[agent], env: { ...c.config.agents[agent].env, HOME: home, CODEX_HOME: environment.CODEX_HOME, CLAUDE_CONFIG_DIR: environment.CLAUDE_CONFIG_DIR } };
    const run = new AgentRun({ name: agent, agentCfg: cfg, environment, cwd: wt,
      prompt: taskPrompt({ task: input, agent, otherTasks: [], takeover: task.resume ? 'Gesicherte Übergabe: Handoff und Code aus dem angegebenen Commit verwenden.' : null, answers: task.input?.answers || [], jiraManaged: true }),
      logFile: path.join(c.config.runtimeDir, 'logs', `${execution.executionId}.jsonl`), maxRunMinutes: c.config.maxRunMinutes, pushSteps: false });
    this.runs.set(execution.executionId, { run, c, wt, branch, task, integrationBase, lastPublished: task.resume?.commit || null });
    try {
      const outcome = run.start(); onStart(run.pid, { worktree: wt, branch, integrationBase });
      const result = await outcome;
      if (this.runs.get(execution.executionId).superseded) {
        if (c.git.isDirty(wt)) { c.git.git(wt, ['add', '-A']); c.git.git(wt, ['commit', '--no-verify', '-m', 'wip(ardai): lokale Änderungen nach Zuständigkeitswechsel erhalten']); }
        return { note: 'Zuständigkeit gewechselt; Änderungen ausschließlich lokal erhalten.', superseded: true };
      }
      let report;
      try { report = JSON.parse(fs.readFileSync(path.join(resultDir, 'result.json'), 'utf8')); } catch { report = null; }
      let saved, merge, mergeProof;
      for (;;) {
        await this.reserveCompletion(c, task.source?.provider === 'jira', () => !this.runs.get(execution.executionId)?.superseded);
        if (this.runs.get(execution.executionId).superseded) {
          if (c.git.isDirty(wt)) { c.git.git(wt, ['add', '-A']); c.git.git(wt, ['commit', '--no-verify', '-m', 'wip(ardai): Änderungen nach Zuständigkeitswechsel lokal erhalten']); }
          return { superseded: true, note: 'Zuständigkeit während Budgetwartezeit gewechselt; Änderungen lokal erhalten.' };
        }
        try {
          if (!saved && result.completed && report?.status === 'done' && !(report.tests || []).some((r) => r.result === 'fail' && r.scope !== 'foreign') && !c.git.isDirty(wt) && c.git.git(wt, ['rev-parse', 'HEAD']).stdout === integrationBase) c.git.git(wt, ['commit', '--allow-empty', '--no-verify', '-m', `ardai: Abschluss ${branch}`]);
          saved ||= this.publish(execution.executionId, 'Abschluss');
          const handoff = this.snapshot(execution.executionId);
          if (this.runs.get(execution.executionId).localOnly || !result.completed || report?.status !== 'done' || (report.tests || []).some((r) => r.result === 'fail' && r.scope !== 'foreign')) return { note: 'Agent beendet; Abschluss oder Testergebnis benötigt Klärung.', report, handoff, ...saved };
          merge ||= c.git.mergeIntoIntegration(branch, `Merge ${branch}: ${input.title || input.id}`);
          if (!merge.ok) return { note: 'Merge benötigt Klärung.', ...saved };
          if (!mergeProof) {
            c.git.git(c.local.clone, ['fetch', '--prune', c.config.remote]);
            const integration = `refs/remotes/${c.config.remote}/${c.config.integrationBranch}`;
            c.git.git(c.local.clone, ['merge-base', '--is-ancestor', saved.publishedCommit, integration]);
            mergeProof = { verified: true, commit: saved.publishedCommit, integrationCommit: c.git.git(c.local.clone, ['rev-parse', integration]).stdout, integrationBranch: c.config.integrationBranch };
          }
          if (c.jira && task.source?.provider === 'jira') await transitionTo(c.jira, task.source.issueId, 'In Review', { soft: true });
          return { ...saved, report, handoff, mergeProof };
        } catch (error) { if (!error.sharedBudget) throw error; }
      }
    } finally { this.runs.delete(execution.executionId); }
  }
  publish(executionId, reason = 'Übergabe') {
    const context = this.runs.get(executionId);
    if (!context) throw new Error('Lokaler Ausführungsstand fehlt.');
    const { c, wt, branch } = context;
    if (c.git.isDirty(wt)) { c.git.git(wt, ['add', '-A']); c.git.git(wt, ['commit', '--no-verify', '-m', `wip(ardai): ${reason}`]); }
    const head = c.git.git(wt, ['rev-parse', 'HEAD']).stdout;
    if (!context.localOnly && head === context.lastPublished) return { publishedCommit: head, branch, unpublishedChanges: false };
    if (context.localOnly) return { localCommit: head, publishedCommit: context.lastPublished, branch, unpublishedChanges: true };
    c.git.git(wt, ['push', c.config.remote, `HEAD:refs/heads/${branch}`]);
    const publishedCommit = head;
    context.lastPublished = publishedCommit;
    return { publishedCommit, branch, unpublishedChanges: false };
  }
  snapshot(executionId) {
    const context = this.runs.get(executionId); if (!context) return null;
    const { c, wt, branch, task } = context;
    const label = task.input?.id || task.source?.issueKey || task.taskId;
    let lines = [];
    try { lines = fs.readFileSync(path.join(wt, '.ardai/.handoff', label + '.md'), 'utf8').split(/\r?\n/); } catch { /* Empty initial handoff is valid. */ }
    const content = summarize(lines).slice(-64000);
    return { content, branch, integrationBase: context.integrationBase, publishedCommit: context.lastPublished, unpublishedChanges: c.git.isDirty(wt) || c.git.git(wt, ['rev-parse', 'HEAD']).stdout !== context.lastPublished,
      completeness: 'complete', truncated: lines.join('\n').length > 64000, handoffCycle: 1 };
  }
  checkpoint(executionId) {
    const context = this.runs.get(executionId); if (!context || context.superseded) return;
    const { c, wt, branch } = context, head = c.git.git(wt, ['rev-parse', 'HEAD']).stdout;
    if (head === context.lastPublished && !c.git.isDirty(wt)) return;
    c.gitGate.ensure(1);
    const permit = c.gitBudget.begin();
    try { const saved = this.publish(executionId, 'Zwischensicherung'); c.gitBudget.finish(permit); return saved; }
    catch (error) { c.gitBudget.finish(permit, { failed: true }); throw error; }
  }
  checkpointInterval(executionId) { return (this.runs.get(executionId)?.c.config.checkpointMinutes || 15) * 60000; }
  stop(executionId, { localOnly = false } = {}) { const context = this.runs.get(executionId); if (context) { context.localOnly ||= localOnly; killTree(context.run.pid); } }
  supersede(executionId) { const context = this.runs.get(executionId); if (context) { context.superseded = true; this.stop(executionId); } }
  async pollIssueChanges(now = Date.now()) {
    // One status read per pass, only for known task/handoff records. No search,
    // UI-triggered requests or task mutations are performed here.
    const candidates = this.store.list('worker-task').filter((task) => {
      const key = `${task.projectId}:${task.taskId}`, seen = this.store.get('jira-latest', key), poll = this.store.get('jira-poll', key);
      return task.source?.provider === 'jira' && typeof task.source.issueId === 'string' && task.source.issueId
        && (this.store.get('local-handoff', key) || seen?.category === 'done' && now - Date.parse(seen.updated) < 14 * 86400000)
        && now >= (poll?.retryAt || 0) && now - (poll?.checkedAt || 0) >= 5 * 60000;
    }).sort((a, b) => (this.store.get('jira-poll', `${a.projectId}:${a.taskId}`)?.checkedAt || 0) - (this.store.get('jira-poll', `${b.projectId}:${b.taskId}`)?.checkedAt || 0));
    for (const task of candidates) {
      const key = `${task.projectId}:${task.taskId}`;
      let c;
      try { c = this.configuration(task.projectId); } catch { continue; }
      if (!c.jira) continue;
      const cacheKey = `${c.jiraBudget.key}:${task.source.issueId}`, cached = this.store.get('jira-issue-cache', cacheKey), fresh = cached && now - cached.fetchedAt < 5 * 60000 && (!c.definition?.jira?.projectKey || cached.projectKey === c.definition.jira.projectKey);
      const budget = this.store.get('provider-budget', c.jiraBudget.key);
      if (!fresh && Math.max(budget?.notBefore || 0, budget?.busyUntil || 0) > now) continue;
      try {
        const issue = fresh ? null : await c.jira.request('GET', `/rest/api/3/issue/${encodeURIComponent(task.source.issueId)}?fields=status,updated,project`);
        if (!fresh && c.definition?.jira?.projectKey && issue?.fields?.project?.key !== c.definition.jira.projectKey) throw new Error('needs_reconciliation');
        const category = fresh ? cached.category : issue?.fields?.status?.statusCategory?.key, updated = fresh ? cached.updated : issue?.fields?.updated;
        if (!category || !Number.isFinite(Date.parse(updated))) throw new Error('Ungültiger Jira-Status.');
        if (!fresh) this.store.put('jira-issue-cache', cacheKey, { category, updated, projectKey: issue?.fields?.project?.key, fetchedAt: now });
        this.onIssueStatus?.(task, category, updated);
        this.store.put('jira-poll', key, { checkedAt: now, retryAt: 0 });
      } catch (error) {
        this.store.put('jira-poll', key, { checkedAt: now, retryAt: now + Math.max(5 * 60000, error.retryAfterMs || 0) });
      }
      return;
    }
  }
  async verify(task) {
    const c = this.configuration(task.projectId), branch = this.branch(task);
    this.reservePhase(c, task.source?.provider === 'jira');
    const token = c.gitBudget.begin();
    try { c.git.git(c.local.clone, ['fetch', '--prune', c.config.remote]); c.gitBudget.finish(token); }
    catch (error) { c.gitBudget.finish(token, { failed: true }); throw error; }
    const integration = `refs/remotes/${c.config.remote}/${c.config.integrationBranch}`, ref = `refs/remotes/${c.config.remote}/${branch}`;
    if (!c.git.branchExists(integration)) throw new Error('needs_reconciliation');
    const commit = c.git.branchExists(ref) ? c.git.git(c.local.clone, ['rev-parse', ref]).stdout : null;
    const proof = this.completionEvidence(c, branch, task.integrationBase);
    const completed = Boolean(proof);
    if (task.source?.provider === 'jira') {
      if (!c.jira) throw new Error('Lokaler Jira-Zugang fehlt.');
      const issue = await c.jira.request('GET', `/rest/api/3/issue/${encodeURIComponent(task.source.issueId)}?fields=status,updated,project`);
      if (c.definition.jira?.projectKey && issue?.fields?.project?.key !== c.definition.jira.projectKey) throw new Error('needs_reconciliation');
      this.onIssueStatus?.(task, issue?.fields?.status?.statusCategory?.key, issue?.fields?.updated);
      if (!issue?.fields?.status || issue.fields.status.statusCategory?.key === 'done' && !completed) throw new Error('needs_reconciliation');
    }
    return { checks: { jira: true, git: true, ownership: true, completed },
      resume: commit ? { branch, commit, possibleLocalLoss: true } : null,
      mergeProof: proof };
  }
  async retryPublication(task, execution) {
    const checked = await this.check(task, execution);
    if (checked?.mergeProof) return { mergeProof: checked.mergeProof, publishedCommit: checked.mergeProof.commit, branch: this.branch(task) };
    const c = this.configuration(task.projectId);
    let wt = execution.worktree, branch = execution.branch || this.branch(task);
    if (!wt && !execution.pid && !execution.processIdentity) {
      c.git.ensureIntegrationBranch(); wt = c.git.ensureWorktree(execution.agent);
      const base = c.git.git(c.local.clone, ['rev-parse', `refs/remotes/${c.config.remote}/${c.config.integrationBranch}`]).stdout;
      await c.git.checkoutTaskBranch(wt, branch, { fetch: false, baseRef: base });
      execution = { ...execution, worktree: wt, branch, ownedBranch: branch, integrationBase: task.integrationBase || base };
      this.store.put('execution', execution.executionId, execution);
    }
    if (!wt || wt !== c.git.worktreePath(execution.agent) || c.git.currentBranch(wt) !== branch) throw new Error('Lokaler Arbeitsstand benötigt Klärung.');
    this.runs.set(execution.executionId, { c, wt, branch, task, integrationBase: execution.integrationBase, lastPublished: execution.publishedCommit || null });
    try { const saved = this.publish(execution.executionId); return { ...saved, worktree: wt, branch, ownedBranch: branch, integrationBase: execution.integrationBase, handoff: this.snapshot(execution.executionId) }; }
    finally { this.runs.delete(execution.executionId); }
  }
}
