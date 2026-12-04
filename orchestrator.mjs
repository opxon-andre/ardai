#!/usr/bin/env node
import { jiraSizeValue, schedulerSizeFromJira } from './lib/task-size.mjs';
import { canBulkAction } from './lib/task-actions.mjs';
// Orchestrator für Claude + Codex. Läuft ohne KI und damit unabhängig vom
// Kontingent der Agenten. Bedienung: siehe README.md in diesem Ordner.
import { mergeNewSecrets } from './lib/secrets.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readJson, writeJsonAtomic, nowIso, log, expandEnv, sh, shAsync, installProcessDiagnostics } from './lib/util.mjs';
import { Git, renderPrePushHook } from './lib/git.mjs';
import { AgentRun, latestCodexRateLimits, familyOverage, agentEnabled } from './lib/agents.mjs';
import { taskPrompt, resumePrompt, importPrompt, domainPrompt } from './lib/prompts.mjs';
import { spawn } from 'node:child_process';
import { renderReport, buildReportHtml } from './lib/report.mjs';
import { buildHelpHtml } from './lib/help.mjs';
import { runSourceAction, killTree, isAlive } from './lib/sources.mjs';
import { loadJiraAuth, REST_ACTIONS, JiraClient } from './lib/jira.mjs';
import { JiraExecutor } from './lib/jira-executor.mjs';
import { importViaRest, applyDomainRules, sanitizeDerivedDomains } from './lib/jira-import.mjs';
import { createTriage, duplicatesOf, autoEligible } from './lib/triage.mjs';
import { attachDecision, failedDecision, budgetDecision, foreignTestsDecision } from './lib/decision.mjs';

// Von ardai selbst gestellte Frage mit vorbereiteten Optionen (Entscheidungsvorlage).
function ownQuestion(task, { blocking, hint, options, recommendation, ...text }, extra = {}) {
  const q = { id: `Q${state.nextQuestion++}`, taskId: task.id, agent: ORCHESTRATOR_AGENT, at: nowIso(), blocking, answer: null, ...text, ...extra };
  if (hint) q.assumption = `${q.assumption || ''} ${hint}`.trim();
  state.questions.push(attachDecision(q, { options, recommendation, source: 'ardai' }));
  return q;
}
import { createStats, instrumentFetch } from './lib/ollama-stats.mjs';
import { readSettings, writeSettings, sanitizeSettings, effectiveOllama, createProbe, resolveTask, describeOllama, embeddingEnv } from './lib/ollama-service.mjs';
import { buildSettingsHtml } from './lib/settings-ui.mjs';
import { waitForCommand } from './lib/inbox-wait.mjs';
import { createUsageStore, createToolParser, summarize as summarizeUsage } from './lib/usage-stats.mjs';
import { buildAgentsHtml } from './lib/agents-ui.mjs';
import { createAgentLogin } from './lib/agent-login.mjs';
import { INSTRUCTIONS } from './lib/mcp-guide.mjs';
import { prepareSubmission, writeSubmittedQuality, submittedQualityFile } from './lib/quality.mjs';
import { createUsageProbe, mergeCapacity } from './lib/usage-probe.mjs';
import { createChat } from './lib/chat.mjs';
import { buildChatTools, chatSystemPrompt } from './lib/chat-tools.mjs';
import { buildChatHtml } from './lib/chat-ui.mjs';
import { notifyOptions, shouldNotify, stallKey, sendWebhook } from './lib/notify.mjs';
import { slotOptions, readExternalHolders, slotOccupancy, slotAvailableFor, queueInfo } from './lib/phasetest-slots.mjs';
import { planStart, startObstacles, startBoosts, formatTree } from './lib/task-start.mjs';
import { EMBED_SCRIPT, embedCachePath, embedOptions, parseEmbedSummary, describeEmbedSummary, needsEmbedding, externalRefreshRunning } from './lib/code-graph-embed.mjs';
import { SourceActionQueue } from './lib/source-queue.mjs';
import { startServer } from './lib/server.mjs';
import { createWorkerLink } from './lib/cloud/worker-link.mjs';
import { buildCloudHtml } from './lib/cloud/ui.mjs';
import { collectExport, sendProject, importProject, updateProject, reconcile, readLink } from './lib/cloud/project-transfer.mjs';
import { readProjectSettings, saveProjectSettings, provisionProject } from './lib/project-setup.mjs';
import { createClaims, claimNext, releaseClaim, sendHandoff } from './lib/cloud/pull.mjs';
import { restoreFromCheckpoint, applyCenterHandoff, saveHandoff, loadHandoff, dropHandoff } from './lib/cloud/recovery.mjs';
import { buildProjectsHtml } from './lib/projects-ui.mjs';
import { slugOf } from './lib/cloud/project-bundle.mjs';
import { receiveReload, prepareReload } from './lib/reload.mjs';
import { openBrowser, cliLaunchers, agentNice, toLocalPath, looksLikeOrchestrator } from './lib/platform.mjs';
import { loadEnvironment, uiEnvironment } from './lib/environment.mjs';
import { makeT } from './lib/i18n.mjs';
import { planPhaseTests, phaseTestsEnabled, phaseTestsControl } from './lib/phasetests.mjs';
import { RUNNABLE, hasNoDomain, depsDone as dependenciesDone, selectTask as selectPlannedTask, stallInfo, describeStall } from './lib/planning.mjs';
import { runWorktreeSetup } from './lib/worktree-setup.mjs';
import { hintsMarkdown, collectHints } from './lib/hints.mjs';
import { formatLine, listLogs, tailActivity, parseLogName, agentKind } from './lib/activity.mjs';
import { taskUsage, weeklyLimitHit, contextTokensFromLine } from './lib/usage.mjs';
import { ReportStatistics } from './lib/report-statistics.mjs';
import { resetUsage, usageSeries } from './lib/usage-history.mjs';
import { GraphStatistics } from './lib/graph-stats.mjs';
import { summarize as summarizeHandoff } from './lib/handoff.mjs';
import { BUDGET_DEFAULTS, estimateTokens, budgetFor, budgetState, rebaseBudget, failureFingerprint, reviewPrompt, parseVerdict, fmtTokens } from './lib/budget.mjs';
import { loadProject, loadState, saveState, projectIdentity } from './lib/project.mjs';
import { addProject, projectList, removeProject, openProject } from './lib/projects.mjs';
import { parseEdits, patchTask, followUpIdentity, extendDomain } from './lib/task-edits.mjs';
import { draftCommand, draftsDir, parseDraftArgs } from './lib/draft-cli.mjs';
import { loadDrafts, loadDraft, saveDraft, refinementGaps, immediateEligibility, bundleFor } from './lib/refinement.mjs';
import { startJob, jobActive, activeJobCount, recoverOrphanedJobs } from './lib/refine-agent.mjs';
import { handover } from './lib/handover.mjs';
import { buildRequirementsHtml } from './lib/requirements-ui.mjs';
import { createAuth } from './lib/auth.mjs';
import { createMcp } from './lib/mcp.mjs';
import { buildTools } from './lib/mcp-tools.mjs';
import { LOCKABLE, exportBundle, checkBundle, mergeBundle, releaseTasks, sameRepository, formatReport, scheduleTransfer, cancelTransfer, transferDue, failTransfer, completeTransfer } from './lib/state-sync.mjs';
import { instancesFile, peerTokensFile, selfId, readInstances, commitInstances, withInstance, withoutInstance, setPeerToken, peerToken, describeInstances } from './lib/instances.mjs';
import { followClaim, followFail, FOLLOW_POLL_MS } from './lib/pull-follow.mjs';
import { probeInstance } from './lib/instance-probe.mjs';
import { detach as detachStart, down as detachDown, waitForUrls, claimPid, ownDetachedLog, DETACHABLE } from './lib/detach.mjs';
import { buildInstancesHtml } from './lib/instances-ui.mjs';
import { callRemote, remoteToken } from './lib/state-transfer.mjs';

import { DEFAULT_BRAND, loadToolBrand, ORCHESTRATOR_AGENT, isOrchestratorAgent, cliNames, protocolAddendum, hasStoppedLabel } from './lib/brand.mjs';

const ACTIVITY_MARK = { say: '💬', tool: '🔧', error: '❗', info: '•' };
function printActivity(agent, taskId, a) {
  const t = new Date().toLocaleTimeString('de-DE');
  console.log(`${t} ${agent}/${taskId} ${ACTIVITY_MARK[a.kind] || '•'} ${a.text}`);
}

let envFileUsed = null;
try { envFileUsed = loadEnvironment(); agentNice(); } catch (err) { console.error(err.message); process.exit(1); }
const [cmd, ...args] = process.argv.slice(2);
if (!cmd || ['help', '--help', '-h'].includes(cmd)) {
  let brand = loadToolBrand();
  try { brand = loadProject().config.brand; }
  catch (err) { if (!err.message.startsWith('No ')) throw err; }
  printHelp(brand); process.exit(0);
}
// Installing the launcher is independent of a project and never reads its state.
if (cmd === 'install-cli') {
  let brand = loadToolBrand();
  try { brand = loadProject().config.brand; }
  catch (err) { if (!err.message.startsWith('No ')) throw err; }
  cmdInstallCli(args, brand); process.exit(0);
}
if (cmd === 'projects') {
  try {
    const [action = 'list', root, ...rest] = args;
    if (action === 'add') console.log(JSON.stringify(addProject(root, rest.join(' ')), null, 2));
    else if (action === 'remove') removeProject(root);
    else if (action === 'list') console.log(JSON.stringify(projectList(), null, 2));
    else throw new Error('projects: list | add <Repository> [Name] | remove <ID>');
  } catch (error) { console.error(error.message); process.exit(1); }
  process.exit(0);
}
// step/handoff are used by the agents inside their worktree: no project config, no state, minimal output.
if (cmd === 'step' || cmd === 'handoff') {
  const { run } = await import('./lib/handoff.mjs');
  process.exit(run(cmd, args));
}
let project;
try { project = loadProject({ init: cmd === 'init' }); }
catch (err) { console.error(err.message); process.exit(1); }
const reloadContext = await receiveReload();
const { repoRoot, config, runtimeDir, stateFile, reportFile, hintsFile, resultsDir, lockFile, inboxFile, logDir } = project;
if (reloadContext?.detached && DETACHABLE.includes(cmd)) claimPid(runtimeDir, cmd);
if (cmd === 'down') {
  const stopped = detachDown({ runtimeDir });
  console.log(stopped.length ? `Beendet: ${stopped.map((s) => `${s.cmd} (PID ${s.pid})`).join(', ')}` : 'Kein abgekoppelter ardai-Prozess gefunden.');
  process.exit(0);
}
if (DETACHABLE.includes(cmd) && args.includes('--detach')) {
  const result = detachStart({ script: fileURLToPath(import.meta.url), cmd, args, runtimeDir, cwd: process.cwd() });
  console.log(result.already ? `ardai ${cmd} läuft bereits (PID ${result.pid}).` : `ardai ${cmd} im Hintergrund gestartet (PID ${result.pid}).`);
  // Das Ziel steht erst im Protokoll, wenn der Hintergrundprozess den Port gebunden hat (nur serve und run mit Oberfläche).
  if (!result.already && !args.includes('--no-ui')) {
    const urls = await waitForUrls({ logFile: result.logFile, offset: result.offset, pid: result.pid });
    console.log(urls.length ? `Erreichbar unter:\n${urls.map((u) => `  ${u}`).join('\n')}` : 'Adresse noch nicht bekannt: siehe Protokoll (Start dauert länger oder ist fehlgeschlagen).');
  }
  console.log(`Protokoll: ${result.logFile}\nBeenden: ardai down`);
  process.exit(0);
}
const link = (file) => pathToFileURL(file).href; // in VS Code/Windows Terminal per Strg+Klick öffnbar
const git = new Git(repoRoot, config);
const brand = config.brand;
process.title = brand.processName;
const t = makeT(config.language, brand);

const DONE = 'done';

let state;
try { state = loadState(stateFile); }
catch (err) { console.error(err.message); process.exit(1); }
for (const action of state.sourceActions || []) { action.id ||= crypto.randomUUID(); delete action.sending; }
for (const name of Object.keys(config.agents)) state.agents[name] ||= {};

const verbose = process.argv.includes('--verbose') || process.argv.includes('-v');
const graphStatistics = new GraphStatistics({ repoRoot, worktreeRoot: git.worktreeRoot,
  agents: config.agents, enabled: Boolean(config.codeGraph?.python),
  onUpdate: () => { try { renderLiveReport(); } catch { /* next report retries */ } } });
const historyFile = path.join(runtimeDir, 'usage-history.json');
const reportStatistics = new ReportStatistics({ logDir, historyFile,
  agents: Object.fromEntries(Object.entries(config.agents).map(([name, agent]) => [name, { kind: agent.kind }])),
  codexSessions: [...new Set(Object.values(config.agents).filter((a) => a.kind === 'codex' && a.sessionsDir).map((a) => expandEnv(a.sessionsDir)))],
  qualityFile: config.quality?.summaryFile ? path.resolve(repoRoot, config.quality.summaryFile) : null,
  qualitySubmittedFile: submittedQualityFile(runtimeDir),
}, () => { try { renderLiveReport(); } catch { /* next report retries */ } });

// Letzte Schritte jedes laufenden Agenten, gelesen aus seinem aktuellen Log.
function liveActivity(n = 40) {
  const logs = listLogs(logDir, config.agents);
  return running().map((t) => {
    const file = logs.filter((l) => l.task === t.id && l.agent === t.assignedAgent).pop()?.file;
    return file ? tailActivity(file, n, 2_000_000, git.worktreeRoot, config.agents) : null;
  }).filter(Boolean);
}

function persistState() {
  if (!isRunner && runnerAlive()) throw new Error('State owned by runner / State gehört dem Runner; Inbox verwenden.');
  saveState(stateFile, state);
}

function save() {
  persistState();
  try { fs.writeFileSync(hintsFile, hintsMarkdown(state, brand), 'utf8'); } catch (err) { log('hints.md nicht geschrieben:', err.message); }
  try { renderLiveReport(); } catch (err) { log('Statusseite nicht geschrieben:', err.message); }
}

// Verbrauch je Aufgabe und Kapazität je Agent – beides aus den Logs gelesen.
// Hinweis auf Commits in main, die der Integrationsbranch noch nicht enthält. Der Fetch läuft nur in
// langlebigen Prozessen (Runner, Web-Oberfläche), im Hintergrund und höchstens alle 5 Minuten.
const MAIN_AHEAD_TTL_MS = 5 * 60_000;
let uiPort = null;
let mainAheadCache = null;
let mainAheadRefreshing = false;
function mainAheadSnapshot() {
  const longLived = isRunner || uiPort !== null;
  if (longLived && !mainAheadRefreshing && (!mainAheadCache || Date.now() - mainAheadCache.at > MAIN_AHEAD_TTL_MS)) {
    mainAheadRefreshing = true;
    (async () => {
      try { await git.fetchAsync(); mainAheadCache = { at: Date.now(), info: git.mainAhead() }; }
      catch (error) { mainAheadCache = { at: Date.now(), info: null }; log('main-Vergleich:', error.message); }
      finally { mainAheadRefreshing = false; }
    })();
  }
  return mainAheadCache?.info || null;
}

function reportData() {
  applyEmbeddingEnv(); // auch im Oberflächenprozess: die Graph-Zählung braucht Modell und Adresse der Embeddings
  const statistics = reportStatistics.snapshot();
  const { ui: _uiConfig, ...cfg } = config; // "ui" ist hier die Server-Konfiguration, nicht die Seitensteuerung
  const overage = Object.fromEntries(Object.keys(config.agents).map((n) => [n, agentCfgFor(n).allowOverage]));
  const registered = projectList();
  const currentProject = registered.find((p) => p.id === project.projectId) || { id: project.projectId, name: path.basename(repoRoot), root: repoRoot };
  return { ...cfg, ...statistics, currentProject, projects: [currentProject, ...registered.filter((p) => p.id !== currentProject.id)], statisticsLoading: statistics.loading, mainAhead: mainAheadSnapshot(), mainMerge: state.mainMerge || null, transfer: state.transfer || null, graphStats: graphStatistics.snapshot(), ollama: ollamaCard(), phaseSlots: phaseSlots(), overage, weeklyLimits: state.weeklyLimit || {}, agentLogin: agentLogin.snapshot(), capacity: capacityNow(), capacityErrors: usageProbe.errors() };
}

function renderLiveReport() {
  renderReport(state, reportFile, { ...reportData(), activity: liveActivity() });
}

// Während Agenten arbeiten, die Statusseite höchstens alle 5 s neu schreiben.
let reportTimer = null;
function scheduleReport() {
  if (reportTimer) return;
  reportTimer = setTimeout(() => {
    reportTimer = null;
    try { renderLiveReport(); } catch { /* nächster Versuch beim nächsten Ereignis */ }
  }, 5000);
}

// Testbericht als Momentaufnahme unter config.resultsDir.
// Der Dateiname sortiert lexikalisch = chronologisch (absteigend = neu nach alt).
async function writeResultsSnapshot() {
  await reportStatistics.fresh();
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
  let file = path.join(resultsDir, `${base}.html`);
  for (let i = 2; fs.existsSync(file); i++) file = path.join(resultsDir, `${base}_${i}.html`);
  renderReport(state, file, reportData());
  return file;
}

const taskById = (id) => state.tasks.find((t) => t.id === id);
const depsDone = (t) => dependenciesDone(t, state.tasks);
const running = () => state.tasks.filter((t) => t.status === 'running');

// Wirksame Agenten-Konfiguration: der Schalter "kostenpflichtige Kontingente"
// liegt im State (über Web/CLI umschaltbar), config.json liefert nur den Standard.
function agentCfgFor(name) {
  const base = config.agents[name];
  return { ...base, enabled: agentEnabled(config.agents, state, name), allowOverage: familyOverage(config.agents, state, name) };
}

function addNote(task, note) {
  task.lastNote = note;
  (task.history ||= []).push({ at: nowIso(), note });
}

// ---------------------------------------------------------------- Verfügbarkeit

// Wochenlimit je Agentenfamilie (Prozent des Wochenfensters, im State, per Schieberegler gesetzt). Bei Erreichen werden keine
// neuen Aufgaben mehr gestartet, bis das Fenster zurückgesetzt wird oder das Limit angehoben wird; laufende Aufgaben laufen aus.
const processStartedAt = Date.now();
function weeklyLimitReached(name) {
  const kind = config.agents[name]?.kind;
  const limit = state.weeklyLimit?.[kind];
  if (!kind || !(limit > 0 && limit < 100)) return false;
  const capacity = capacityNow()?.[kind];
  // Verbrauchsdaten fehlen noch (kurz nach dem Start): lieber warten, als über dem Limit zu starten.
  if (!capacity && Date.now() - processStartedAt < 5 * 60_000) return true;
  return weeklyLimitHit(capacity, limit);
}

function isAvailable(name) {
  const cfg = agentCfgFor(name);
  const a = state.agents[name];
  if (!cfg.enabled) return false;
  if (weeklyLimitReached(name)) return false;
  const now = Date.now();
  if (a.blockedUntil && new Date(a.blockedUntil).getTime() > now) return false;

  // Vorab-Prüfung: nicht erst losschicken, wenn das Fenster schon voll ist.
  const threshold = config.quotaThresholdPercent;
  if (cfg.kind === 'codex') {
    const q = latestCodexRateLimits(expandEnv(cfg.sessionsDir), threshold);
    if (q) a.quota = q.detail;
    if (q?.exhausted && q.resetsAt > now && !(agentCfgFor(name).allowOverage && q.paidAvailable)) return block(name, q.resetsAt, `Kontingent ${q.detail}`);
  }
  if (cfg.kind === 'claude' && a.windows) {
    const full = Object.entries(a.windows).filter(([, w]) => w.utilization * 100 >= threshold && w.resetsAt * 1000 > now);
    if (full.length && !agentCfgFor(name).allowOverage) return block(name, Math.max(...full.map(([, w]) => w.resetsAt * 1000)), `Kontingent ${full.map(([k]) => k).join(',')}`);
  }
  return true;
}

function block(name, untilMs, reason) {
  state.agents[name].blockedUntil = new Date(untilMs).toISOString();
  state.agents[name].blockReason = reason;
  log(`${name} gesperrt bis ${new Date(untilMs).toLocaleString('de-DE')} (${reason})`);
  save();
  return false;
}

// ---------------------------------------------------------------- Auswahl

// Phasentest-Slots (phaseTests.slots): höchstens so viele Epics testen gleichzeitig. Halter kommen aus dem eigenen State und
// optional aus Zustandsdateien eines externen Werkzeugs (phaseTests.slotStateDir). Sind alle Slots von anderen Epics belegt,
// wartet ein Phasentest auf einen freien Slot, statt zu scheitern. Ohne slots (0): keine Wirkung.
// Verzeichnis des Slot-Zustands: ein relativer Pfad gilt ab dem Projektstamm (gleich unter Windows, WSL und im Container).
function slotStateDir() {
  const dir = config.phaseTests?.slotStateDir;
  return dir ? path.resolve(repoRoot, toLocalPath(expandEnv(dir))) : '';
}
// Zusätzliche Umgebung der Phasentest-Läufe (phaseTests.env); {slotStateDir} wird durch das aufgelöste Verzeichnis ersetzt.
function phaseTestEnv() {
  const extra = config.phaseTests?.env;
  if (!extra || typeof extra !== 'object') return null;
  const dir = slotStateDir();
  if (dir) fs.mkdirSync(dir, { recursive: true }); // sonst legt Docker den Ordner beim Bind-Mount als root an
  return Object.fromEntries(Object.entries(extra).map(([name, value]) => [name, expandEnv(String(value)).replaceAll('{slotStateDir}', dir)]));
}
function phaseSlots() {
  const cfg = config.phaseTests || {};
  const options = slotOptions({ ...cfg, slotStateDir: slotStateDir() });
  const control = phaseTestsControl(config, process.env, state.phaseTestsEnabled);
  if (!options.slots) return { configured: false, slots: [], options, control, queue: queueInfo(options, { tasks: state.tasks }) };
  const external = readExternalHolders(options);
  return { configured: true, options, control, external, queue: queueInfo(options, { tasks: state.tasks, external }), slots: slotOccupancy(options, { tasks: state.tasks, external, etaMinutesPerTest: cfg.maxRunMinutes || 60 }) };
}
const slotWaitLogged = new Map();
function phaseTestSlotFree(task) {
  if (task.type !== 'phase-test') return true;
  const info = phaseSlots();
  if (!info.control.enabled) return false; // abgeschaltet: Phasentests starten nicht, auch bereits eingeplante nicht
  if (!info.configured || slotAvailableFor(task.epic, info.options, { tasks: state.tasks, external: info.external })) return true;
  if (Date.now() - (slotWaitLogged.get(task.epic) || 0) > 10 * 60_000) {
    slotWaitLogged.set(task.epic, Date.now());
    log(`${task.id}: wartet auf einen freien Phasentest-Slot (belegt: ${info.slots.map((s) => s.epic).filter(Boolean).join(', ')}).`);
  }
  return false;
}

function selectTask(agent) {
  return selectPlannedTask(agent, state.tasks, Object.fromEntries(Object.keys(config.agents).map((name) => [name, agentCfgFor(name)])), { inScope, isAvailable, busyAgents: new Set(activeRuns.keys()), stealWhenBusy: config.scheduling?.stealWhenBusy !== false, softDomains: config.scheduling?.softDomains || [], phaseTestsLockDomains: config.scheduling?.phaseTestsLockDomains !== false, canStart: phaseTestSlotFree });
}

// ---------------------------------------------------------------- Ausführung

const activeRuns = new Map();
const liveRuns = new Map(); // Agent -> laufender AgentRun (für die Live-Prüfung der Kontingentschwelle)
const quotaStops = new Set(); // Aufgaben-IDs: Agent wird wegen der Kontingentschwelle beendet
let wake = () => {};

async function startTask(agent, task) {
  delete task.resumeOnImport;
  delete task.startBoost;
  const wt = git.ensureWorktree(agent);
  const gitStarted = performance.now();
  log(`${task.id}: Git-Vorbereitung für ${agent} (inkl. Fetch) …`);
  try {
    await git.checkoutTaskBranch(wt, task.branch);
  } catch (err) {
    addNote(task, `Checkout fehlgeschlagen: ${err.message.split('\n')[0]}`);
    log.error(`${task.id}: Checkout in ${agent}-Worktree fehlgeschlagen`, err.message);
    save();
    return;
  }
  log(`${task.id}: Git-Vorbereitung in ${((performance.now() - gitStarted) / 1000).toFixed(1)} s abgeschlossen.`);
  applyCloudTakeover(task, wt);
  await setupWorktree(task, wt);
  await refreshCodeGraph(wt);
  let securedStepAt = 0;
  try { securedStepAt = Number(JSON.parse(fs.readFileSync(path.join(wt, '.orchestrator-run', 'step-done.json'), 'utf8')).at) || 0; } catch { /* kein Marker */ }
  fs.rmSync(path.join(wt, '.orchestrator-run'), { recursive: true, force: true });
  fs.mkdirSync(path.join(wt, '.orchestrator-run'), { recursive: true });

  // Fortsetzung mit großer alter Sitzung vermeiden: ist das letzte Teilziel gesichert (step DONE, der Marker liegt noch im Worktree,
  // gelesen vor dem Aufräumen oben) und der Kontext groß, startet die Aufgabe gleich frisch; das Handoff trägt den Stand.
  const freshOpts = freshSessionOptions();
  const bigSecured = freshOpts.enabled && task.type !== 'phase-test' && securedStepAt > (task.sessionStartedAt || 0) && (Number(task.contextTokens) || 0) >= freshOpts.minContextTokens;
  const fresh = task.status === 'interrupted' && (task.freshSession || (bigSecured && task.lastAgent === agent && task.sessions?.[agent]));
  delete task.freshSession;
  const resume = !fresh && task.status === 'interrupted' && task.lastAgent === agent && task.sessions?.[agent];
  const takeover = fresh
    ? 'Die vorherige Sitzung wurde nach einem gesicherten Teilziel bewusst beendet, damit der Kontext klein bleibt. Der Stand ist gepusht.'
    : task.lastAgent && task.lastAgent !== agent
    ? `Der Agent "${task.lastAgent}" hat diese Aufgabe begonnen und wurde unterbrochen (${task.lastNote || 'Outage'}). Sein letzter Stand ist gepusht.`
    : null;
  const answers = state.questions.filter((q) => q.taskId === task.id && q.answer);
  const isPhaseTest = task.type === 'phase-test';
  // Phasentest: bereits grüne Checks der Umsetzung nicht wiederholen
  const priorResults = isPhaseTest
    ? state.testResults.filter((r) => r.epic === task.epic && r.result === 'pass' && ['check', 'ac'].includes(r.kind))
    : [];
  const secretsProvided = isPhaseTest && provideLocalSecrets(wt);
  const prompt = resume
    ? resumePrompt(task, protocolAddendum(repoRoot, brand, config.protocolAddendum), brand.cli, answers)
    : taskPrompt({ softDomains: softDomains(), phaseTestBudgetMinutes: config.phaseTests?.maxRunMinutes || null, task, agent, otherTasks: running(), takeover, answers, contextDocs: config.contextDocs || [], cli: brand.cli, jiraCloudId: config.source?.cloudId || '', jiraManaged: Boolean(jiraRest()), priorResults, secretsProvided, localSecrets: config.phaseTestLocalSecrets, composeProject: config.phaseTestComposeProject, protocolAddendum: protocolAddendum(repoRoot, brand, config.protocolAddendum) });

  // Kleine Aufgaben laufen mit einem schnelleren Modell bzw. weniger Reasoning (config: agents.<name>.bySize)
  const sizeArgs = config.agents[agent].bySize?.[task.size]?.args || [];
  const sizeLabel = config.agents[agent].bySize?.[task.size]?.label;

  ensureBudget(task);
  if (!resume) task.contextTokens = 0;
  task.sessionStartedAt = Date.now();
  task.sessionStartTokens = usedTokens(task);
  task.status = 'running';
  if (!task.jiraStarted) { task.jiraStarted = true; queueSourceAction(task, 'started'); }
  task.assignedAgent = agent;
  task.attempts = (task.attempts || 0) + 1;
  addNote(task, `${resume ? 'Fortsetzung' : takeover ? 'Übernahme' : 'Start'} durch ${agent} (Versuch ${task.attempts}${task.size ? `, Größe ${task.size}` : ''}${sizeLabel ? ` → ${sizeLabel}` : ''})`);
  state.agents[agent].runningTask = task.id;
  save();
  log(`${task.id} → ${agent} (${resume ? 'resume' : takeover ? 'Übernahme' : 'neu'})`);

  const family = config.agents[agent].kind;
  const toolParser = createToolParser(family);
  let graphCalls = 0, toolCalls = 0;
  usageStore.run(family);
  const run = new AgentRun({
    pushSteps: config.pushSteps,
    name: agent,
    agentCfg: isPhaseTest && phaseTestEnv() ? { ...agentCfgFor(agent), env: { ...(config.agents[agent].env || {}), ...phaseTestEnv() } } : agentCfgFor(agent),
    cwd: wt,
    prompt,
    resumeSessionId: resume ? task.sessions[agent] : null,
    logFile: path.join(runtimeDir, 'logs', `${task.id}-${agent}-${Date.now()}.jsonl`),
    maxRunMinutes: runLimitMinutes(task),
    codeGraph: config.codeGraph,
    extraArgs: sizeArgs,
    onEvent: (line) => {
      scheduleReport();
      try { for (const e of toolParser.feed(JSON.parse(line))) { usageStore.toolEvent(family, e); if (!e.resultOnly) toolCalls += 1; if (e.category === 'graph' && !e.resultOnly) graphCalls += 1; } } catch { /* keine JSON-Zeile */ }
      const ctx = contextTokensFromLine(line);
      if (ctx) task.contextTokens = ctx;
      if (verbose) for (const a of formatLine(line, config.agents[agent].kind, git.worktreeRoot)) printActivity(agent, task.id, a);
    },
  });
  const p = run.start()
    .then((outcome) => {
      // Der Code Review Graph ist Pflicht (AGENT_PROTOCOL.md, Abschnitt 4): ein Lauf ohne einen einzigen Aufruf wird vermerkt und
      // erscheint im nächsten Auftrag unter "Hinweise des Orchestrators".
      if (config.codeGraph?.python && task.type !== 'phase-test' && toolCalls > 0 && graphCalls === 0 && !task.notes?.some((n) => String(n).includes(GRAPH_UNUSED_NOTE))) {
        task.notes = [...(task.notes || []), `${GRAPH_UNUSED_NOTE} (${agent}). Nutze ihn zuerst (Protokoll, Abschnitt 4).`];
        log(`${task.id}: ${agent} hat den Code Review Graph nicht benutzt.`);
      }
      return finishTask(agent, task, wt, outcome);
    })
    .catch((err) => {
      log.error(`${task.id}: Fehler bei Auswertung`, err);
      // Nach einem Auswertungsfehler darf die Aufgabe nicht als "läuft" ohne Agent hängen bleiben (leere Kachel, Checkpoint ohne Worktree).
      if (task.status === 'running' && !task.assignedAgent) {
        task.status = 'interrupted';
        addNote(task, `Auswertung fehlgeschlagen: ${String(err.message).slice(0, 200)}`);
        save();
      }
    })
    .finally(() => { activeRuns.delete(agent); liveRuns.delete(agent); usageStore.flush(); wake(); });
  activeRuns.set(agent, p);
  liveRuns.set(agent, run);
  // PID im State, damit "ardai stop" auch aus einem anderen Prozess (CLI/Web) abbrechen kann
  task.pid = run.pid;
  state.agents[agent].pid = run.pid;
  save();
}

// Graph vor jedem Lauf auf den Stand des Task-Branches bringen: beim ersten
// Mal Vollaufbau (~25 s), danach inkrementell (~1 s). Fehler sind nicht fatal,
// der Agent arbeitet dann eben ohne aktuellen Graphen. Je Worktree läuft höchstens eine Auffrischung: wer währenddessen
// startet (Agent, Merge-Nachlauf), wartet auf dieselbe statt doppelt zu rechnen.
const graphJobs = new Map(); // Worktree -> laufende Auffrischung
// background: Nachlauf nach einem Merge, ohne auf die Embeddings zu warten. Läuft schon eine Auffrischung, folgt die neue danach
// (der Worktree kann inzwischen auf einem anderen Stand sein).
function refreshCodeGraph(wt, { background = false } = {}) {
  if (!config.codeGraph?.python) return Promise.resolve();
  const previous = graphJobs.get(wt);
  const job = (async () => {
    if (previous) await previous.catch(() => {});
    await refreshCodeGraphNow(wt, { background });
  })().finally(() => { if (graphJobs.get(wt) === job) graphJobs.delete(wt); });
  graphJobs.set(wt, job);
  return job;
}

async function refreshCodeGraphNow(wt, { background = false } = {}) {
  const py = expandEnv(config.codeGraph.python);
  const name = path.basename(wt);
  // Die Git-Hooks außerhalb von ardai (graph-refresh.py) halten den Graphen ereignisgetrieben aktuell: nicht doppelt rechnen.
  const external = externalRefreshRunning(wt);
  if (external) { log(`${name}: externer Graph-Refresh läuft (PID ${external}), eigene Auffrischung entfällt.`); return; }
  const hasGraph = fs.existsSync(path.join(wt, '.code-review-graph', 'graph.db'));
  const started = performance.now();
  log(`${name}: Code Review Graph ${hasGraph ? 'aktualisieren' : 'aufbauen'} …`);
  const res = await shAsync(py, ['-m', 'code_review_graph', hasGraph ? 'update' : 'build', '--repo', wt], { check: false, timeout: 15 * 60_000, maxBuffer: 16 * 1024 * 1024 });
  if (res.code !== 0) log(`code-review-graph ${hasGraph ? 'update' : 'build'} in ${wt} fehlgeschlagen:`, (res.stderr || res.stdout).split('\n').slice(-2).join(' '));
  else log(`${name}: Code Review Graph nach ${((performance.now() - started) / 1000).toFixed(1)} s bereit.`);
  if (res.code === 0) await refreshEmbeddings(py, wt, { wait: !background });
}

// Embeddings auffrischen (nur geänderte Knoten). Der Job läuft bis zum Ende (auch über das Agentenende hinaus) und
// protokolliert das Ergebnis mit Abdeckung und Dauer. wait: der Agentenstart wartet höchstens embedWaitSeconds; dauert es
// länger (z. B. der erste Lauf eines Worktrees ohne Vektoren, ca. 1½–2 h), läuft der Job im Hintergrund weiter.
// Ein abgebrochener oder unvollständiger Job wird von resumeEmbeddings() im Takt fortgesetzt. Fehler sind nicht fatal.
const embedJobs = new Map(); // Worktree -> laufender Job
const embedTried = new Map(); // Worktree -> Zeitpunkt des letzten Versuchs (Pause zwischen Wiederaufnahmen)
async function refreshEmbeddings(py, wt, { wait = false } = {}) {
  applyEmbeddingEnv();
  const opts = embedOptions(config.codeGraph);
  if (!opts.enabled) return;
  const name = path.basename(wt);
  if (embedJobs.has(wt)) { log(`${name}: Embeddings werden bereits aufgefrischt.`); return; }
  const external = externalRefreshRunning(wt);
  if (external) { log(`${name}: externer Graph-Refresh läuft (PID ${external}), Embeddings entfallen hier.`); return; }
  embedTried.set(wt, Date.now());
  // Ollama zuerst prüfen: ist es nicht erreichbar, startet kein Job (er würde nur viele fehlschlagende Anfragen samt DNS-Abfragen erzeugen).
  if (!(await embedOllamaReady())) { ollamaStats.embedSkipped(); return; }
  if (embedJobs.has(wt)) return; // währenddessen hat ein anderer Aufruf den Job gestartet
  const started = performance.now();
  const cache = embedCachePath(config.codeGraph, { runtimeDir, expand: expandEnv });
  const job = shAsync(py, ['-c', EMBED_SCRIPT, wt], { check: false, env: { ...process.env, ARDAI_EMBED_CACHE: cache }, timeout: opts.timeoutMinutes * 60_000, maxBuffer: 16 * 1024 * 1024 })
    .then((r) => {
      const secs = ((performance.now() - started) / 1000).toFixed(0);
      if (r.code === 0) {
        const summary = parseEmbedSummary(r.stdout);
        ollamaStats.embedRun({ ok: true, vectors: summary?.embedded || 0 });
        log(`${name}: Embeddings aufgefrischt:${describeEmbedSummary(summary, secs)}.`);
        // Nichts Neues eingebettet, aber noch Lücken (z. B. Knoten ohne Text): die Wiederaufnahme pausiert deutlich länger.
        if (summary && summary.embedded === 0 && summary.coverage !== null && summary.coverage < 1) embedTried.set(wt, Date.now() + 5 * opts.resumeMinutes * 60_000);
      }
      else {
        ollamaStats.embedRun({ ok: false });
        log(`${name}: Embeddings fehlgeschlagen nach ${secs} s (wird im Takt fortgesetzt):`, String(r.stderr || r.stdout || `Exit ${r.code}`).trim().split(/\r?\n/).slice(-2).join(' '));
      }
    })
    .catch((err) => log(`${name}: Embeddings fehlgeschlagen (wird im Takt fortgesetzt):`, err.message))
    .finally(() => { embedJobs.delete(wt); graphStatistics.invalidate(); });
  embedJobs.set(wt, job);
  log(`${name}: Embeddings auffrischen …`);
  if (!wait) return;
  const finished = await Promise.race([job.then(() => true), new Promise((r) => setTimeout(() => r(false), opts.waitSeconds * 1000).unref())]);
  if (!finished) log(`${name}: Embeddings laufen im Hintergrund weiter, der Agent startet jetzt.`);
}

// Embeddings laufen über Ollama (außer eine eigene CRG_OPENAI_BASE_URL ist gesetzt oder Ollama/Embeddings sind aus: dann nicht
// zuständig). Ohne erreichbares Ollama startet kein Job; der Wechsel erreichbar/nicht erreichbar wird nur einmal protokolliert.
let embedOllamaUp = null;
async function embedOllamaReady() {
  const eff = ollamaEffective();
  if (embeddingsExternal() || !eff.enabled || !eff.tasks.embed.enabled) return true;
  const hit = await ollamaProbe(eff.url);
  const up = Boolean(hit.reachable && hit.models.some((m) => m.name.replace(/:latest$/, '') === eff.tasks.embed.model.replace(/:latest$/, '')));
  if (up !== embedOllamaUp) {
    embedOllamaUp = up;
    log(up ? 'Ollama erreichbar: Embeddings werden fortgesetzt.' : `Ollama nicht erreichbar oder Embedding-Modell fehlt (${hit.error || eff.tasks.embed.model}): Embeddings pausieren.`);
  }
  return up;
}

// Im Takt: Graphen mit Knoten ohne Vektor (laut Statistikabfrage) im Hintergrund vervollständigen, höchstens alle
// embedResumeMinutes je Worktree und nie, solange dort ein Job oder ein externer Refresh läuft.
function resumeEmbeddings() {
  applyEmbeddingEnv();
  const py = config.codeGraph?.python && expandEnv(config.codeGraph.python);
  const opts = embedOptions(config.codeGraph);
  if (!py || !opts.enabled || !isRunner) return;
  graphStatistics.snapshot(); // liest die Zahlen neu, wenn sich etwas geändert hat
  for (const graph of graphStatistics.data.graphs || []) {
    if (!graph.dir || !needsEmbedding(graph) || embedJobs.has(graph.dir) || graphJobs.has(graph.dir)) continue;
    if (config.agents[graph.name] && !agentCfgFor(graph.name).enabled) continue; // Graph eines abgeschalteten Agents: nicht auf Vorrat berechnen
    if (Date.now() - (embedTried.get(graph.dir) || 0) < opts.resumeMinutes * 60_000) continue;
    if (embedOllamaUp === false && !ollamaProbe.peek(ollamaEffective().url)?.reachable) continue; // Ollama weg: still warten, kein Versuch
    log(`${path.basename(graph.dir)}: ${graph.embeddable - graph.vectors} Knoten ohne Vektor, Embeddings werden fortgesetzt.`);
    void refreshEmbeddings(py, graph.dir);
  }
}

// Copy only the configured, git-ignored local test secrets for phase tests.
// Quelle der lokalen Test-Secrets: standardmäßig das Projektverzeichnis, optional ein anderes Verzeichnis
// (config phaseTestLocalSecretsSource, relativ zum Projekt oder absolut), z. B. der Worktree, aus dem der lokale Stack gebaut wird.
function localSecretsSource() {
  const rel = config.phaseTestLocalSecrets;
  if (!rel) return null;
  return config.phaseTestLocalSecretsSource ? path.resolve(repoRoot, config.phaseTestLocalSecretsSource) : path.join(repoRoot, rel);
}

function provideLocalSecrets(wt) {
  const rel = config.phaseTestLocalSecrets;
  if (!rel) return false;
  const src = localSecretsSource();
  if (!fs.existsSync(src)) { log(`Lokale Test-Secrets fehlen (${src}), Phasentest läuft ohne.`); return false; }
  const ignored = sh('git', ['-C', wt, 'check-ignore', '-q', path.join(rel, 'probe.txt')], { check: false }).code === 0;
  if (!ignored) { log(`${rel} ist im Worktree nicht per .gitignore ausgeschlossen – Secrets werden NICHT kopiert.`); return false; }
  fs.cpSync(src, path.join(wt, rel), { recursive: true });
  return true;
}

// Der lokale Stack-Start erzeugt fehlende Dev-Secrets. Entstehen sie im Worktree-Exemplar, würden sie mit dem Worktree
// verworfen, und der nächste Start erzeugt andere Werte: Dienste hätten dann verschiedene Schlüssel (401 invalid_token).
// Deshalb neue Dateien (nie vorhandene überschreiben) zurück in die Quelle übernehmen.
function removeLocalSecrets(wt) {
  if (!config.phaseTestLocalSecrets) return;
  const copy = path.join(wt, config.phaseTestLocalSecrets);
  try {
    const added = mergeNewSecrets(copy, localSecretsSource());
    if (added) log(`${added} neue lokale Secret-Datei(en) aus dem Phasentest in die Quelle übernommen.`);
  } catch (err) { log('Secrets zurückübernehmen fehlgeschlagen:', err.message); }
  fs.rmSync(copy, { recursive: true, force: true });
}

function readResult(wt) {
  try {
    return JSON.parse(fs.readFileSync(path.join(wt, '.orchestrator-run', 'result.json'), 'utf8'));
  } catch {
    return null;
  }
}

async function finishTask(agent, task, wt, outcome) {
  (task.sessions ||= {})[agent] = outcome.sessionId;
  if (quotaStops.delete(task.id) && !stopRequested.has(task.id)) {
    // Schwelle erreicht: Stand sichern, nicht als Fehlschlag/Outage werten; ein anderer (oder derselbe nach dem Reset) Agent macht weiter.
    try { git.autosaveAndRelease(wt, task.branch, 'Kontingentschwelle'); } catch (err) { log('Autosave fehlgeschlagen', err.message); }
    const a = state.agents[agent];
    a.runningTask = null; a.pid = null;
    task.pid = null; task.assignedAgent = null; task.lastAgent = agent;
    task.status = 'interrupted';
    task.attempts = Math.max(0, (task.attempts || 1) - 1);
    addNote(task, `Kontingentschwelle von ${agent} erreicht, Lauf beendet; ${agent} gesperrt bis ${a.blockedUntil ? new Date(a.blockedUntil).toLocaleString('de-DE') : 'zum Zurücksetzen'}.`);
    save();
    return;
  }
  if (freshStops.delete(task.id) && !stopRequested.has(task.id)) {
    // Geplanter Sitzungswechsel: Stand sichern, nicht als Fehlschlag/Outage werten, gleich neu starten.
    try { git.autosaveAndRelease(wt, task.branch, 'Sitzungswechsel'); } catch (err) { log('Autosave fehlgeschlagen', err.message); }
    const a = state.agents[agent];
    a.runningTask = null; a.pid = null;
    task.pid = null; task.assignedAgent = null; task.lastAgent = agent;
    task.status = 'interrupted';
    task.freshSession = true;
    task.attempts = Math.max(0, (task.attempts || 1) - 1);
    addNote(task, `Sitzungswechsel nach gesichertem Teilziel (${agent}), Fortsetzung mit frischem Kontext.`);
    save();
    return;
  }
  if (stopRequested.delete(task.id)) {
    const budgetKind = budgetStops.get(task.id);
    budgetStops.delete(task.id);
    // vom Nutzer (oder vom Token-Budget) abgebrochen: Arbeit sichern, nicht als Fehlschlag/Outage werten
    finalizeStop(task, agent, { budget: Boolean(budgetKind) });
    if (budgetKind) {
      task.budgetReview = true; // Status bleibt 'stopped', bis die Prüfung entschieden hat
      const key = `review:${task.id}`;
      activeRuns.set(key, reviewBudgetStop(task, agent, budgetKind)
        .catch((err) => { budgetQuestion(task, usedTokens(task), `Prüfung fehlgeschlagen: ${err.message}`); })
        .finally(() => { activeRuns.delete(key); save(); wake(); }));
    }
    save();
    return;
  }
  const a = state.agents[agent];
  a.runningTask = null;
  a.pid = null;
  task.pid = null;
  task.assignedAgent = null;
  task.lastAgent = agent;
  (task.sessions ||= {})[agent] = outcome.sessionId;
  if (outcome.rateLimit?.windows) a.windows = outcome.rateLimit.windows;
  if (outcome.rateLimit?.detail) a.quota = outcome.rateLimit.detail;

  if (task.type === 'phase-test') removeLocalSecrets(wt);
  const result = readResult(wt);
  const at = nowIso();
  for (const t of result?.tests || []) {
    state.testResults.push({ ...t, taskId: task.id, epic: task.epic, agent, at });
  }
  for (const q of result?.questions || []) {
    const added = attachDecision({ id: `Q${state.nextQuestion++}`, taskId: task.id, agent, at, ...q, answer: null }, { source: 'Agent' });
    state.questions.push(added);
    scheduleTriage(added, task);
  }

  const release = (reason) => {
    try { git.autosaveAndRelease(wt, task.branch, reason); } catch (err) { log('Autosave fehlgeschlagen', err.message); }
  };

  if (outcome.outage) {
    const until = outcome.resetsAt || Date.now() + config.fallbackBackoffMinutes * 60_000;
    block(agent, until, outcome.rateLimit?.detail || outcome.error.slice(0, 120) || 'Rate-Limit');
    release('Token-Outage');
    task.status = 'interrupted';
    task.attempts = Math.max(0, task.attempts - 1); // Outage zählt nicht als Fehlversuch
    addNote(task, `Token-Outage bei ${agent}, gesperrt bis ${new Date(until).toLocaleString('de-DE')}`);
  } else if (outcome.timedOut && task.type === 'phase-test' && config.phaseTests?.maxRunMinutes) {
    // Zeitbudget eines Phasentests ist hart: kein endloses Wiederaufnehmen, der Stand steht auf dem Branch.
    release('Timeout');
    task.failures = Math.max(task.failures || 0, config.maxAttempts - 1);
    retryOrFail(task, `Zeitbudget von ${config.phaseTests.maxRunMinutes} min für Phasentests überschritten`);
  } else if (outcome.timedOut) {
    release('Timeout');
    task.status = 'interrupted';
    addNote(task, `Timeout nach ${config.maxRunMinutes} min bei ${agent}`);
  } else if (outcome.completed && result?.status === 'done') {
    const failedAll = (result.tests || []).filter((t) => t.result === 'fail');
    const foreignFailed = failedAll.filter((t) => t.scope === 'foreign'); // nachweislich fachfremd: blockiert nicht
    const failed = failedAll.filter((t) => t.scope !== 'foreign');
    release('Abschluss');
    if (foreignFailed.length && !failed.length) {
      addNote(task, `${foreignFailed.length} fachfremde rote(r) Test(s) außerhalb des Arbeitsbereichs, nicht blockierend: ${foreignFailed.map((t) => `${t.component}: ${t.note || t.criterion}`).join(' | ').slice(0, 600)}`);
      ownQuestion(task, { blocking: false, ...foreignTestsDecision({ task, count: foreignFailed.length }),
        context: foreignFailed.map((t) => `${t.component}: ${t.note || t.criterion}`).join(' | ').slice(0, 1500) });
    }
    if (failed.length) {
      retryOrFail(task, `Als done gemeldet, aber ${failed.length} Test(s) rot: ${failed[0].criterion}`);
    } else {
      const merge = git.mergeIntoIntegration(task.branch, `Merge ${task.branch}: ${task.title}`);
      if (merge.ok) {
        finishMerged(task, wt, result.summary, result.tests);
      } else if (merge.kind === 'diverged' || merge.kind === 'push' || merge.kind === 'prepare') {
        // Kein Konflikt des Tasks: ein erneuter Agentenlauf würde daran nichts ändern.
        task.status = 'needs-human';
        task.mergeBlocked = { kind: merge.kind, summary: String(result.summary || '').slice(0, 1500), tests: (result.tests || []).map((x) => ({ result: x.result })), at: nowIso() }; // ardai prüft selbst wieder, ob es inzwischen geht
        task.notes = [...(task.notes || []), `Merge nach ${config.integrationBranch} nicht möglich: ${merge.detail}`];
        addNote(task, `Merge nach ${config.integrationBranch} nicht möglich (${merge.kind === 'push' ? 'Push abgelehnt' : merge.kind === 'prepare' ? 'Integrations-Worktree nicht bereit' : 'Branch divergiert'}). Nach Klärung: ${brand.cli} retry ${task.id}`);
      } else {
        task.mergeConflicts = (task.mergeConflicts || 0) + 1;
        task.notes = [...(task.notes || []), `Merge-Konflikt mit ${config.integrationBranch}: zuerst "git merge ${config.integrationBranch}" im Task-Branch ausführen, Konflikte lösen, Tests erneut prüfen.`];
        retryOrFail(task, `Merge-Konflikt mit ${config.integrationBranch}`);
      }
    }
  } else if (result?.status === 'needs-human') {
    release('Rückfrage');
    task.status = 'needs-human';
    addNote(task, 'Wartet auf Antwort des Menschen');
  } else {
    release('Fehlschlag');
    retryOrFail(task, result?.summary || outcome.error.slice(0, 300) || `Lauf ohne Ergebnisdatei beendet (Exit ${outcome.exitCode})`);
  }
  (['failed', 'needs-human', 'blocked'].includes(task.status) ? log.warn : log.info)(`${task.id}: ${task.status} – ${task.lastNote}`);
  ensurePhaseTests();
  save();
  if (result?.tests?.length) log(`Testbericht: ${link(await writeResultsSnapshot())}`);
}

// Aufgabe ist in den Integrationsbranch gemergt: abschließen und melden.
function finishMerged(task, wt, summary, testResults) {
  task.status = DONE;
  delete task.mergeBlocked;
  graphStatistics.invalidate();
  void refreshCodeGraph(wt, { background: true }); // gemergter Stand: Graph und Embeddings im Hintergrund auffrischen, damit der nächste Start nicht wartet
  task.doneAt = nowIso();
  task.tokensUsed = usedTokens(task) || undefined;
  addNote(task, `Fertig, in ${config.integrationBranch} gemergt. ${summary || ''}`.trim());
  const tests = testResults || [];
  const passed = tests.filter((x) => x.result === 'pass').length;
  queueSourceAction(task, 'review', { comment: [
    t('jira.comment.review', { task: task.id, branch: task.branch, target: config.integrationBranch }),
    summary || '',
    tests.length ? t('jira.comment.tests', { passed, total: tests.length }) : '',
  ].filter(Boolean).join('\n\n') });
}

// Aufgaben, deren Merge an der Umgebung scheiterte (Push abgelehnt, Branch divergiert, Worktree nicht bereit), werden regelmäßig
// erneut gemergt: Hat sich das Problem erledigt, schließt die Aufgabe von selbst ab und die Meldung verschwindet.
let mergeRecheckRunning = false;
function recheckMergeBlocked() {
  if (mergeRecheckRunning || !isRunner) return;
  const blocked = state.tasks.filter((x) => x.status === 'needs-human' && x.mergeBlocked && !x.archivedAt);
  if (!blocked.length) return;
  mergeRecheckRunning = true;
  try {
    for (const task of blocked) {
      const merge = git.mergeIntoIntegration(task.branch, `Merge ${task.branch}: ${task.title}`);
      if (merge.ok) { finishMerged(task, git.ensureWorktree('integration'), task.mergeBlocked.summary, task.mergeBlocked.tests); log(`${task.id}: Merge nach ${config.integrationBranch} gelang nachträglich, Aufgabe abgeschlossen.`); }
      else if (merge.kind === 'conflict' || !(['diverged', 'push', 'prepare'].includes(merge.kind))) { delete task.mergeBlocked; task.mergeConflicts = (task.mergeConflicts || 0) + 1; task.notes = [...(task.notes || []), `Merge-Konflikt mit ${config.integrationBranch}: zuerst "git merge ${config.integrationBranch}" im Task-Branch ausführen, Konflikte lösen, Tests erneut prüfen.`]; retryOrFail(task, `Merge-Konflikt mit ${config.integrationBranch}`); }
    }
    save(); scheduleReport(); wake();
  } catch (error) { log.warn('Merge-Neuversuch:', error.message); }
  finally { mergeRecheckRunning = false; }
}

function runLimitMinutes(task) {
  return task.type === 'phase-test' && config.phaseTests?.maxRunMinutes ? config.phaseTests.maxRunMinutes : config.maxRunMinutes;
}

// Harte Grenze: `failures` zählt alle Fehlschläge einer Aufgabe und wird weder durch Antworten noch durch ein
// einfaches "retry" zurückgesetzt (nur "retry --force" durch den Menschen). Wiederholt sich derselbe Fehler auf
// unverändertem Branch-Inhalt, wird sofort aufgegeben, denn ein weiterer Versuch könnte nichts anderes ergeben.
function retryOrFail(task, reason) {
  task.failures = (task.failures || 0) + 1;
  const tree = git.git(repoRoot, ['rev-parse', `${task.branch}^{tree}`], { check: false }).stdout?.trim() || '';
  const fingerprint = failureFingerprint(reason, tree);
  const unchanged = Boolean(tree) && task.lastFailureFingerprint === fingerprint;
  task.lastFailureFingerprint = fingerprint;
  if (unchanged || task.failures >= config.maxAttempts) {
    task.status = 'failed';
    task.needsForce = true;
    const why = unchanged ? `Gleicher Fehler auf unverändertem Stand wie beim vorigen Versuch: ${reason}` : reason;
    queueSourceAction(task, 'failed', { comment: t('jira.comment.failed', { task: task.id, branch: task.branch, attempts: task.failures, reason: String(why).slice(0, 500) }) });
    addNote(task, `Aufgegeben nach ${task.failures} Fehlschlägen${unchanged ? ' (keine Änderung seit dem letzten gleichen Fehler)' : ''}: ${reason}`);
    ownQuestion(task, { blocking: true, ...failedDecision({ task, failures: task.failures, unchanged, reason: String(reason).slice(0, 600), cli: brand.cli }) });
  } else {
    task.status = 'ready';
    addNote(task, `Erneuter Versuch geplant: ${reason}`);
  }
}

// ---------------------------------------------------------------- Token-Budget je Aufgabe

const budgetOptions = () => ({ ...BUDGET_DEFAULTS, ...(config.budget || {}) });
// Vorentscheidung blockierender Fragen mit Ollama (ollama.triage.enabled): nur Vorschläge in der Oberfläche, asynchron mit
// Zeitlimit; ohne Ollama oder bei jedem Fehler bleibt alles wie bisher. Gleichartige Fragen derselben Aufgabe werden gebündelt.
// Einstellungen (Oberfläche) und Erreichbarkeit/Modellprüfung: fehlt Ollama oder das Modell, bleibt die Frage wie bisher offen.
const GRAPH_UNUSED_NOTE = 'Der letzte Lauf hat den Code Review Graph nicht benutzt';
const usageStore = createUsageStore(path.join(runtimeDir, 'usage-stats.json'));
const ollamaStats = createStats(Date.now, (key, n) => usageStore.ollama(key, n));
// Aus den vorhandenen Agent-Logs einmalig die bisherige Nutzung übernehmen (Familie aus dem Agentennamen im Dateinamen).
const backfillUsage = () => {
  try {
    usageStore.backfill(path.join(runtimeDir, 'logs'), (base) => {
      const name = Object.keys(config.agents).sort((a, b) => b.length - a.length).find((n) => base === n || base.endsWith(`-${n}`));
      return name ? config.agents[name].kind : null;
    });
  } catch (error) { log.error('Nutzungsstatistik: Übernahme der Logs fehlgeschlagen', error); }
};
instrumentFetch(ollamaStats, () => ollamaEffective().url);
const ollamaProbe = createProbe();
// Anmeldung der Agenten über die Weboberfläche (Einstellungen > Anmeldung); der Status steht auch in den Kacheln der Steuerungsseite.
// ---- ardai cloud (Worker-Seite) ----
// Verbindung zur Zentrale: ausgehend, optional, ohne Wirkung auf den Standalone-Betrieb. Gemeldet werden nur Anzeigedaten
// (Fähigkeiten, Stand, Aufgabenliste); Zugangsdaten und Tickettexte verlassen den Worker nicht.
const cloudProjectName = () => projectList().find((p) => p.id === project.projectId)?.name || path.basename(repoRoot);
const cloudState = () => (isRunner ? state : loadState(stateFile));
const cloudFamily = (name) => agentKind(name, config.agents);
const cloudCapacity = () => Object.fromEntries(Object.entries(capacityNow() || {}).map(([kind, c]) => {
  const windows = c?.windows || [];
  const first = windows[0], rest = windows.slice(1).find((w) => typeof w.percent === 'number');
  return [kind, { fiveHourPercent: typeof first?.percent === 'number' ? first.percent : null, weekPercent: typeof rest?.percent === 'number' ? rest.percent : null, resetAt: first?.resetsAt ? new Date(first.resetsAt).toISOString() : null }];
}));
const cloudLink = createWorkerLink({
  configFile: path.join(runtimeDir, 'cloud.json'), tokenFile: path.join(runtimeDir, 'cloud-token'), defaultName: process.env.ARDAI_INSTANCE_ID || '', log,
  // Befehle der Zentrale (nur diese vier, siehe lib/cloud/protocol.mjs); "disconnect" erledigt die Verbindung selbst.
  onProjects: (list) => cloudProjectSync(list),
  onQueue: (info) => cloudQueueLost(info?.lost || []),
  onCommand: async ({ type }) => {
    if (type === 'pause') { await sendOrApply('cloud-pause', [true]); return 'Pausiert: Laufendes wird beendet, es startet nichts Neues.'; }
    if (type === 'resume') { await sendOrApply('cloud-pause', [false]); return 'Fortgesetzt.'; }
    if (type === 'sync-projects') { await cloudLink.refresh(); return 'Projekte abgeglichen.'; }
    if (type === 'stop-tasks') {
      const ids = cloudState().tasks.filter((x) => x.status === 'running').map((x) => x.id);
      if (!ids.length) return 'Es läuft nichts.';
      await sendOrApply('bulk', ['stop', ids]);
      return `${ids.length} Aufgabe(n) werden gestoppt.`;
    }
    throw new Error('Befehl nicht unterstützt.');
  },
  collect: {
    capabilities: () => {
      const agents = Object.keys(cloudState().agents || {}).map((name) => ({ name, family: cloudFamily(name) }));
      const remote = (remoteUrlOfRepo() || '').replace(/\/\/[^@/\s]*@/, '//');
      return { agents, trackers: config.source ? [{ type: config.source.type || 'jira', site: config.source.cloudId || '' }] : [],
        projects: [{ name: cloudProjectName(), tracker: config.source?.type || '', ticketKey: '', git: remote, families: [...new Set(agents.map((a) => a.family))] }] };
    },
    status: () => {
      const fresh = cloudState(); const now = Date.now();
      const tasks = fresh.tasks.filter((x) => !x.archivedAt);
      const agents = Object.entries(fresh.agents || {}).map(([name, a]) => {
        const blocked = a.blockedUntil && Date.parse(a.blockedUntil) > now;
        return { name, family: cloudFamily(name), state: a.runningTask ? 'busy' : blocked ? 'blocked' : 'free', blockedUntil: blocked ? a.blockedUntil : null, task: a.runningTask || '' };
      });
      return {
        paused: fresh.cloudPaused === true,
        running: tasks.filter((x) => x.status === 'running').map((x) => ({ task: x.id, title: x.title, agent: x.assignedAgent || x.lastAgent || '', since: x.startedAt || null })),
        agents, projects: cloudProjectStates, claims: cloudClaims.list().map((c) => ({ entry: c.entry, epoch: c.epoch })), capacity: cloudCapacity(), queue: tasks.filter((x) => x.status === 'ready').length,
        problems: [...agents.filter((a) => a.state === 'blocked').map((a) => `Agent ${a.name} gesperrt${a.blockedUntil ? ` bis ${a.blockedUntil}` : ''}`),
],
        questions: (fresh.questions || []).filter((q) => q.blocking && !q.answer).slice(0, 20).map((q) => ({ id: q.id, task: q.taskId })),
      };
    },
    tasks: () => cloudState().tasks.filter((x) => !x.archivedAt).map((x) => ({ id: x.id, title: x.title, status: x.status, agent: x.assignedAgent || x.lastAgent || '', project: cloudProjectName(), branch: x.branch || '', note: x.lastNote || '', updatedAt: x.updatedAt || null })),
  },
});
// Projekte der Zentrale (Senden/Importieren). Die Verbindung zur Zentrale und die Zugangsdaten bleiben in lib/cloud/project-transfer.mjs.
const cloudExport = () => collectExport({ root: repoRoot, env: process.env });
// Das geöffnete Projekt (auch unregistriert) und alle registrierten, jeweils mit ihrem Ordner für Laufzeitdaten.
const localProjectEntries = () => [{ id: project.projectId, root: repoRoot, runtimeDir, name: cloudProjectName() }, ...projectList().filter((p) => p.id !== project.projectId)];
function cloudLocalProjects() {
  const found = new Map();
  for (const p of localProjectEntries()) { const link = readLink(p.runtimeDir); if (link?.id) found.set(link.id, { root: p.root, revision: link.revision, status: link.status || 'current', centerRevision: link.centerRevision || link.revision }); }
  return found;
}
// Abgleich der lokalen Projekte mit den Revisionen der Zentrale (kommt mit jeder Antwort auf den Statusbericht). Eine neue Fassung wird
// übernommen, wenn lokal nichts geändert wurde und im geöffneten Projekt gerade nichts läuft; sonst nur gemeldet.
let cloudProjectStates = [], projectSyncBusy = false;
async function cloudProjectSync(centerList) {
  if (projectSyncBusy) return;
  projectSyncBusy = true;
  try {
    const states = [];
    const busyHere = cloudState().tasks.some((x) => x.status === 'running');
    for (const p of localProjectEntries()) {
      const link = readLink(p.runtimeDir); if (!link?.id) continue;
      let status;
      try { status = await reconcile({ link: cloudLink, centerList, root: p.root, runtimeDir: p.runtimeDir, autoApply: p.id !== project.projectId || !busyHere, log: (m) => log.info(m) }); }
      catch (error) { log.warn(`Projektabgleich ${p.name}: ${error.message}`); continue; }
      const now = readLink(p.runtimeDir);
      states.push({ id: link.id, name: p.name, revision: now?.revision || link.revision, status: status === 'pending' ? 'current' : (status || 'current') });
    }
    cloudProjectStates = states;
  } finally { projectSyncBusy = false; }
}
// ---- Warteschlange der Zentrale (Schritt 4) ----
// Schalter am Worker (Reiter Cloud, Standard aus). Bei freiem Agenten fragt dieser Worker die Zentrale nach dem nächsten Ticket des geöffneten
// Projekts; die Zentrale reserviert es (kein Ticket läuft doppelt), der Worker importiert und startet es wie ein eigenes. Das Ende (fertig,
// fehlgeschlagen, gestoppt) geht an die Zentrale zurück. Ein Projekt, das nicht aktuell oder nicht angenommen ist, zieht nichts.
const cloudClaims = createClaims(path.join(runtimeDir, 'cloud-claims.json'));
const claimReleasing = new Set();
let pullBusy = false;
function cloudFreeAgents() {
  const now = Date.now(); const known = cloudState().agents || {};
  return Object.keys(config.agents).filter((name) => { const a = known[name] || {}; return config.agents[name]?.enabled !== false && !a.runningTask && !(a.blockedUntil && Date.parse(a.blockedUntil) > now); }).map((name) => ({ name, family: cloudFamily(name) }));
}
async function cloudPullTick() {
  if (pullBusy) return;
  pullBusy = true;
  try {
    const snap = cloudLink.snapshot();
    if (!snap.connected || !snap.pull) return;
    const link = readLink(runtimeDir);
    if (!link?.id || link.centerStatus === 'pending' || !['current', 'ahead'].includes(link.status || 'current')) return;
    const fresh = cloudState();
    if (fresh.cloudPaused || fresh.transfer) return;
    const free = cloudFreeAgents();
    // Schon reservierte, aber noch nicht gestartete Tickets belegen die freien Agents zuerst.
    const waiting = cloudClaims.list().filter((c) => { const t = fresh.tasks.find((x) => x.id === c.key); return !t || ['ready', 'interrupted', 'blocked'].includes(t.status); }).length;
    if (free.length <= waiting) return;
    const entry = await claimNext({ link: cloudLink, projectId: link.id, families: [...new Set(free.map((a) => a.family))] });
    if (!entry) return;
    cloudClaims.add(entry);
    if (entry.handoff?.text) saveHandoff(runtimeDir, entry.key, entry.handoff);
    log.info(`Ticket ${entry.key} von der Zentrale erhalten (Epoche ${entry.epoch})`);
    try { await uiAction('work', { keys: [entry.key] }); }
    catch (error) {
      log.warn(`Ticket ${entry.key} konnte nicht gestartet werden (${error.message}); Reservierung wird zurückgegeben`);
      await releaseClaim({ link: cloudLink, claim: { entry: entry.id, epoch: entry.epoch }, outcome: 'returned' }).catch(() => {});
      cloudClaims.remove(entry.key);
    }
  } catch (error) { log.warn(`Warteschlange: ${error.message}`); }
  finally { pullBusy = false; }
}
// Übernahme von einem anderen Worker (läuft im Runner, vor dem Start des Agenten): Stand des Vorgängers aus dem Checkpoint, Handoff der Zentrale.
// Projektspezifische Einrichtung des Worktrees (setup.command der lokalen Projektdatei), bevor der Agent startet.
async function setupWorktree(task, wt) {
  const command = config.setup?.command;
  if (!command) return;
  log(`${task.id}: Einrichtung des Worktrees: ${command}`);
  const r = await runWorktreeSetup({ git, wt, command, timeoutMinutes: Number(config.setup?.timeoutMinutes) || 20 });
  if (!r.ran) return;
  if (r.ok) log(`${task.id}: Einrichtung in ${r.seconds} s abgeschlossen.`);
  else { addNote(task, `Einrichtung des Worktrees (${command}) fehlgeschlagen: ${r.error}`); log.warn(`${task.id}: Einrichtung fehlgeschlagen: ${r.error}
${r.output}`); }
}
function applyCloudTakeover(task, wt) {
  if (!cloudClaims.get(task.id)) return;
  try {
    const cp = restoreFromCheckpoint({ git, wt, taskId: task.id, remote: config.remote });
    if (cp.restored) { addNote(task, `Übernahme: Stand des Vorgängers aus Checkpoint ${cp.commit} wiederhergestellt${cp.advanced ? ' (Branch vorgespult)' : ''}`); log.info(`${task.id}: Checkpoint ${cp.commit} des Vorgängers übernommen`); }
    else log.debug(`${task.id}: kein Checkpoint übernommen (${cp.reason})`);
    const saved = loadHandoff(runtimeDir, task.id);
    const h = applyCenterHandoff({ git, wt, taskId: task.id, saved });
    if (h.applied) { addNote(task, `Übernahme: Handoff der Zentrale übernommen${h.branchHadNone ? ' (der Branch hatte keinen)' : ''}`); log.info(`${task.id}: Handoff der Zentrale übernommen`); }
    else if (saved && !/unverändert/.test(h.reason || '')) addNote(task, `Übernahme: ${h.reason}`);
  } catch (error) { log.warn(`${task.id}: Übernahme vom Vorgänger fehlgeschlagen (${error.message.split('\n')[0]}); die Aufgabe startet vom Branch`); }
}
// Handoff-Text der laufenden, zugeteilten Aufgaben an die Zentrale melden (höchstens alle 30 s, nur bei Änderung des Textes oder des gepushten Commits).
let lastHandoffSync = 0;
function cloudSyncHandoffs(fresh) {
  if (Date.now() - lastHandoffSync < 30_000) return;
  lastHandoffSync = Date.now();
  for (const claim of cloudClaims.list()) {
    const task = fresh.tasks.find((x) => x.id === claim.key);
    if (!task || task.status !== 'running' || !task.assignedAgent) continue;
    let text; try { text = fs.readFileSync(path.join(git.worktreePath(task.assignedAgent), '.handoff', `${claim.key}.md`), 'utf8'); } catch { continue; }
    if (!text.trim()) continue;
    const pushed = git.git(git.worktreePath(task.assignedAgent), ['rev-parse', '--verify', '--quiet', `refs/remotes/${config.remote}/${task.branch}`], { check: false }).stdout;
    const stamp = `${crypto.createHash('sha1').update(text).digest('hex')}:${pushed}`;
    if (claim.handoffStamp === stamp) continue;
    sendHandoff({ link: cloudLink, claim, text, branch: task.branch, commit: pushed })
      .then((r) => { if (r === 'sent') cloudClaims.update(claim.key, { handoffStamp: stamp }); })
      .catch((error) => log.warn(`Handoff von ${claim.key} an die Zentrale: ${error.message}`));
  }
}
// Das Ende einer reservierten Aufgabe an die Zentrale melden.
function cloudReleaseDone(fresh) {
  for (const claim of cloudClaims.list()) {
    if (claimReleasing.has(claim.key)) continue;
    const task = fresh.tasks.find((x) => x.id === claim.key);
    let outcome = null;
    if (task) outcome = task.status === DONE ? 'done' : task.status === 'failed' ? 'failed' : task.status === 'stopped' ? 'stopped' : null;
    else if (Date.now() - Date.parse(claim.at) > 10 * 60_000) outcome = 'returned'; // der Import ist nie angekommen
    if (!outcome) continue;
    claimReleasing.add(claim.key);
    releaseClaim({ link: cloudLink, claim, outcome })
      .then((r) => { cloudClaims.remove(claim.key); dropHandoff(runtimeDir, claim.key); log.info(`Ticket ${claim.key}: ${outcome} an die Zentrale gemeldet${r === 'stale' ? ' (Reservierung gehörte schon jemand anderem)' : ''}`); })
      .catch((error) => log.warn(`Ticket ${claim.key}: Meldung an die Zentrale fehlgeschlagen (${error.message}), neuer Versuch folgt`))
      .finally(() => claimReleasing.delete(claim.key));
  }
}
// Die Zentrale hat Reservierungen entzogen (der Mensch hat übergeben): diese Aufgaben hier abbrechen.
function cloudQueueLost(lost) {
  for (const entryId of lost) {
    const claim = cloudClaims.removeEntry(entryId);
    if (!claim) continue;
    log.warn(`Reservierung für ${claim.key} entzogen: Aufgabe wird gestoppt`);
    const task = cloudState().tasks.find((x) => x.id === claim.key);
    if (task && !['done', 'stopped', 'failed'].includes(task.status)) sendOrApply('stop', [claim.key]).catch((error) => log.warn(`Stopp von ${claim.key}: ${error.message}`));
  }
}
// Zustandswechsel sofort melden (Aufgabenstatus, neue offene Fragen); ein leichter Vergleich alle 5 Sekunden, nur wenn verbunden.
let cloudSeen = null;
function cloudWatch() {
  if (!cloudLink.snapshot().connected) { cloudSeen = null; return; }
  const fresh = cloudState();
  const now = new Map(fresh.tasks.filter((x) => !x.archivedAt).map((x) => [x.id, x.status]));
  const questions = new Set((fresh.questions || []).filter((q) => q.blocking && !q.answer).map((q) => q.id));
  if (cloudSeen) {
    for (const [id, status] of now) if (cloudSeen.tasks.get(id) !== status) cloudLink.notify(`task-${status}`, id, cloudSeen.tasks.has(id) ? `${cloudSeen.tasks.get(id)} → ${status}` : 'neu');
    for (const id of questions) if (!cloudSeen.questions.has(id)) cloudLink.notify('question', fresh.questions.find((q) => q.id === id)?.taskId || '', `Frage ${id} offen`);
  }
  const paused = fresh.cloudPaused === true;
  if (cloudSeen && cloudSeen.paused !== paused) cloudLink.notify(paused ? 'paused' : 'resumed', '', paused ? 'Pausiert' : 'Fortgesetzt');
  cloudSeen = { tasks: now, questions, paused };
  cloudReleaseDone(fresh);
  cloudSyncHandoffs(fresh);
}

const agentLogin = createAgentLogin({ agents: () => Object.fromEntries(Object.keys(config.agents).map((name) => [name, agentCfgFor(name)])) });
// Budget-Stand alle 10 Minuten auch im Leerlauf (Nutzungsseiten der Anbieter, ohne Tokenverbrauch); Logwerte bleiben der Rückfall.
const usageProbe = createUsageProbe({ agents: () => Object.fromEntries(Object.keys(config.agents).map((name) => [name, agentCfgFor(name)])), loggedIn: (kind) => agentLogin.snapshot()[kind]?.loggedIn });
usageProbe.start();
const capacityNow = () => mergeCapacity(reportStatistics.snapshot().capacity, usageProbe.capacity());
const ollamaEffective = () => effectiveOllama(config, readSettings(runtimeDir));
// Kachel "Ollama" der Oberfläche: letzter bekannter Verbindungsstand (wartet nie auf das Netz, frischt im Hintergrund auf).
// Embeddings des Code Review Graph folgen den Ollama-Einstellungen. Eine selbst gesetzte CRG_OPENAI_BASE_URL in der Umgebung geht vor.
const CRG_KEYS = ['CRG_OPENAI_BASE_URL', 'CRG_OPENAI_API_KEY', 'CRG_OPENAI_MODEL', 'CRG_OPENAI_DIMENSION', 'CRG_ACCEPT_CLOUD_EMBEDDINGS'];
let derivedEmbedUrl = null;
// Die Einstellungen (Oberfläche) gelten, solange Ollama und die Aufgabe "embed" aktiv sind: eine von außen gesetzte CRG_OPENAI_BASE_URL
// (Umgebung, .ardai.env) wird dann überstimmt und einmal im Log und in der Kachel gemeldet. Nur bei abgeschaltetem Ollama bleibt sie gültig.
let embedForeignUrl = null;
function embeddingsExternal() {
  const set = process.env.CRG_OPENAI_BASE_URL;
  if (!set || set === derivedEmbedUrl) return false;
  const eff = ollamaEffective();
  return !(eff.enabled && eff.tasks.embed.enabled);
}
function applyEmbeddingEnv() {
  if (embeddingsExternal()) return;
  const foreign = process.env.CRG_OPENAI_BASE_URL;
  if (foreign && foreign !== derivedEmbedUrl && foreign !== embedForeignUrl) {
    embedForeignUrl = foreign;
    log(`Achtung: CRG_OPENAI_BASE_URL (${foreign}) aus Umgebung oder .ardai.env wird ignoriert; die Ollama-Einstellungen gelten.`);
  }
  const env = embeddingEnv(ollamaEffective());
  for (const key of CRG_KEYS) { if (env[key] !== undefined) process.env[key] = env[key]; else delete process.env[key]; }
  const next = env.CRG_OPENAI_BASE_URL || null;
  if (next !== derivedEmbedUrl) { derivedEmbedUrl = next; log(next ? `Embeddings über Ollama: ${next} (Modell ${env.CRG_OPENAI_MODEL})` : 'Embeddings über Ollama abgeschaltet.'); }
}
function ollamaCard() {
  const eff = ollamaEffective();
  const embed = { external: embeddingsExternal(), overridden: embedForeignUrl, running: embedJobs.size, graphs: (graphStatistics.data.graphs || []).filter((g) => g.embeddable).map((g) => ({ name: g.name, vectors: g.vectors, embeddable: g.embeddable })), model: eff.tasks.embed.model, active: eff.enabled && eff.tasks.embed.enabled };
  if (!eff.enabled) return { enabled: false, embed, calls: ollamaStats.snapshot() };
  const hit = ollamaProbe.peek(eff.url);
  return { enabled: true, url: eff.url, calls: ollamaStats.snapshot(), reachable: hit ? hit.reachable : null, error: hit?.error || null, checkedAt: hit?.checkedAt ? new Date(hit.checkedAt).toISOString() : null,
    models: hit?.models || [], loaded: (hit?.loaded || []).map((m) => m.name), cpuOnly: Boolean(hit?.cpuOnly), embed, embedModelMissing: Boolean(hit?.reachable && embed.active && !hit.models.some((m) => m.name.replace(/:latest$/, '') === embed.model.replace(/:latest$/, ''))) };
}
// Chat mit Ollama (Reiter "Chat"): feste Werkzeugliste, schreibende Aktionen nur nach Klick. Die Aktionen laufen über dieselben
// Befehle wie die Knöpfe der Oberfläche (uiAction).
let uiAction = null;
let chatJira;
const chatPlan = async () => {
  const eff = ollamaEffective();
  return resolveTask(eff, 'chat', eff.enabled && eff.tasks.chat.enabled ? await ollamaProbe(eff.url) : null);
};
const chatVisible = () => {
  const eff = ollamaEffective();
  return Boolean(eff.enabled && eff.tasks.chat.enabled && resolveTask(eff, 'chat', ollamaProbe.peek(eff.url)).available);
};
const chat = createChat({
  plan: chatPlan,
  system: () => chatSystemPrompt({ language: config.language, projectName: path.basename(repoRoot), jiraBaseUrl: config.jiraBaseUrl }),
  tools: buildChatTools({
    tasks: () => state.tasks, task: (id) => taskById(id), questions: () => state.questions, get keyPattern() { return KEY_RE; },
    jira: () => { if (chatJira === undefined) { const auth = config.source ? loadJiraAuth({ config, repoRoot }) : null; chatJira = auth ? new JiraClient({ ...auth, timeoutMs: (config.source.requestTimeoutSeconds || 45) * 1000 }) : null; } return chatJira; },
    handoff: (id) => {
      const task = taskById(id), agent = task?.lastAgent || task?.assignedAgent;
      if (!task || !agent) return '';
      const file = path.join(git.worktreePath(agent), '.handoff', `${task.id}.md`);
      return fs.existsSync(file) ? summarizeHandoff(fs.readFileSync(file, 'utf8').replaceAll(String.fromCharCode(13), '').split(String.fromCharCode(10))) : '';
    },
    command: async (action, body) => { const result = await uiAction(action, body); return typeof result === 'object' ? result.message : result; },
  }),
});
let triageFn, triageKey = '';
async function scheduleTriage(q, task) {
  if (!q.blocking) return;
  const duplicates = duplicatesOf(q, state.questions);
  if (duplicates.length) { q.duplicateOf = duplicates[0]; return; }
  if (q.triage?.options?.length) return; // Optionen sind schon vorbereitet (Agent oder ardai), kein Modell nötig
  const o = config.ollama || {};
  const eff = ollamaEffective();
  const plan = resolveTask(eff, 'triage', eff.enabled && eff.tasks.triage.enabled ? await ollamaProbe(eff.url) : null);
  if (!plan.available) return;
  const key = JSON.stringify([plan.url, plan.model, plan.keepAlive, plan.timeoutSeconds]);
  if (key !== triageKey) { triageKey = key; triageFn = createTriage({ ...(o.triage || {}), url: plan.url, model: plan.model, timeoutSeconds: plan.timeoutSeconds, keepAlive: plan.keepAlive, enabled: true }); }
  triageFn({ question: q, task, rules: protocolAddendum(repoRoot, brand, config.protocolAddendum) || '', softDomains: softDomains() })
    .then((result) => {
      const live = state.questions.find((x) => x.id === q.id);
      if (result && live && !live.answer) {
        live.triage = result; save(); scheduleReport();
        // Optional (ollama.triage.autoApply): eng definierte Regelfälle gleich übernehmen, nie Klasse b/c, nie Sensibles.
        if (o.triage?.autoApply === true && autoEligible(result)) {
          applyCommand('triage-accept', [live.id])
            .then((message) => { live.triageAuto = true; addNote(task, `Frage ${live.id} automatisch beantwortet (Regelfall): ${result.summary}`); log(`${task.id}: Frage ${live.id} automatisch beantwortet (Regelfall).`); save(); wake(); return message; })
            .catch((error) => log(`${task.id}: automatische Übernahme für ${live.id} nicht möglich: ${error.message}`));
        }
      }
    }).catch(() => {});
}

// Benachrichtigung bei Stillstand (notify.webhookUrl): einmal je neuem Stillstand, danach erneut nach notify.repeatMinutes.
// Endet der Stillstand, gilt der nächste wieder als neu.
let stallNotified = null;
async function notifyStall(stall) {
  const opts = notifyOptions(config.notify);
  if (!opts.webhookUrl) return;
  if (!stall) { stallNotified = null; return; }
  const key = stallKey(stall);
  if (!shouldNotify(stallNotified, key, Date.now(), opts.repeatMinutes)) return;
  stallNotified = { key, at: Date.now() };
  const result = await sendWebhook(opts.webhookUrl, { event: 'stall', text: `${brand.name}: ${describeStall(stall)}`, project: path.basename(repoRoot), tasks: stall.waiting, questions: stall.questions });
  log(result.ok ? 'Benachrichtigung über den Stillstand gesendet.' : `Benachrichtigung über den Stillstand fehlgeschlagen: ${result.error}`);
}

// Kontingentschwelle auch für laufende Agenten: bisher wurde sie nur vor dem Start neuer Läufe geprüft, und die Claude-Fenster
// erst nach Laufende gespeichert. Jetzt zählen die laufenden Ereignisse; bei Erreichen wird der Agent beendet (Stand gesichert,
// Aufgabe unterbrochen, Agent bis zum Zurücksetzen gesperrt) statt das Kontingent ganz zu verbrauchen.
function enforceQuota() {
  if (!isRunner) return;
  const threshold = config.quotaThresholdPercent;
  const now = Date.now();
  for (const [agent, run] of liveRuns) {
    const cfg = agentCfgFor(agent);
    const task = state.tasks.find((t) => t.id === state.agents[agent]?.runningTask);
    if (!task || stopRequested.has(task.id) || quotaStops.has(task.id) || cfg.allowOverage) continue;
    let resetsAt = null, detail = '';
    if (cfg.kind === 'claude' && run.rateLimit?.windows) {
      state.agents[agent].windows = run.rateLimit.windows;
      const full = Object.entries(run.rateLimit.windows).filter(([, w]) => w.utilization * 100 >= threshold && w.resetsAt * 1000 > now);
      if (full.length) { resetsAt = Math.max(...full.map(([, w]) => w.resetsAt * 1000)); detail = full.map(([k, w]) => `${k} ${Math.round(w.utilization * 100)} %`).join(', '); }
    } else if (cfg.kind === 'codex' && cfg.sessionsDir) {
      const q = latestCodexRateLimits(expandEnv(cfg.sessionsDir), threshold);
      if (q?.exhausted && q.resetsAt > now && !(q.paidAvailable && cfg.allowOverage)) { resetsAt = q.resetsAt; detail = q.detail; }
    }
    if (!resetsAt) continue;
    log(`${task.id}: Kontingentschwelle ${threshold} % erreicht (${agent}: ${detail}), Agent wird beendet.`);
    quotaStops.add(task.id);
    block(agent, resetsAt, `Kontingent ${detail}`);
    killTree(task.pid);
  }
}

const freshStops = new Set(); // Aufgaben-IDs: Agent wird nach gesichertem Teilziel beendet, die Aufgabe startet in neuer Sitzung
const budgetStops = new Map(); // Aufgaben-ID -> 'review' | 'exceeded': Agent wird wegen des Budgets beendet
// Tickets, die (auch indirekt) von dieser Aufgabe abhängen: wichtig für die Entscheidung über Zusatzbudget.
function dependentsOf(task) {
  const out = new Set();
  const queue = [task.id];
  while (queue.length) {
    const id = queue.shift();
    for (const t of state.tasks) {
      if (!t.archivedAt && (t.dependsOn || []).includes(id) && !out.has(t.id)) { out.add(t.id); queue.push(t.id); }
    }
  }
  return [...out];
}
const usedTokens = (task) => taskUsage(logDir, task.id, config.agents)?.total || 0;

// Vor dem ersten Start einmal festlegen: Schätzung aus dem gleitenden Durchschnitt der letzten fertigen Aufgaben gleicher Größe.
function ensureBudget(task) {
  const opts = budgetOptions();
  if (!opts.enabled || task.budget?.estimate) return; // ein früheres "keine Grenze" wird beim nächsten Start neu bewertet
  const { estimate, samples, source } = estimateTokens(state.tasks, (x) => x.tokensUsed ?? usedTokens(x), task.size, opts);
  task.budget = budgetFor(estimate, samples, opts);
  addNote(task, estimate && source === 'limit'
    ? `Token-Budget: feste Grenze Größe ${task.size || '-'} (nur ${samples} von ${opts.minSamples} nötigen Vergleichsaufgaben), harte Grenze ${fmtTokens(task.budget.hardLimit)}`
    : estimate
    ? `Token-Budget: Schätzung ${fmtTokens(task.budget.estimate)} (Mittel ${fmtTokens(estimate)} × ${opts.estimateFactor} von ${samples} Aufgaben Größe ${task.size || '-'}), harte Grenze ${fmtTokens(task.budget.hardLimit)}`
    : `Token-Budget: keine Grenze (nur ${samples} fertige Aufgaben Größe ${task.size || '-'}, mindestens ${opts.minSamples} nötig)`);
}

// Jeder Takt: laufende Aufgaben gegen ihre Grenze prüfen und bei Überschreitung den Agenten beenden.
function enforceBudgets() {
  if (!budgetOptions().enabled) return;
  for (const task of running()) {
    if (!isRunner || !task.budget?.estimate || stopRequested.has(task.id) || !activeRuns.has(task.assignedAgent)) continue;
    const verdict = budgetState(task.budget, usedTokens(task));
    if (verdict === 'ok') continue;
    log(`${task.id}: Token-Budget ${verdict === 'review' ? 'erreicht (harte Grenze)' : 'äußerste Grenze erreicht'}, Agent wird beendet.`);
    budgetStops.set(task.id, verdict);
    stopRequested.add(task.id);
    killTree(task.pid);
  }
}

// Nach einem gesicherten Teilziel (`step DONE`) in eine frische Sitzung wechseln: der Verlauf wächst sonst über alle Schritte
// und wird bei jedem Schritt erneut verarbeitet. Der Stand liegt gepusht auf dem Branch, das Handoff trägt die Zusammenfassung.
function freshSessionOptions() {
  const o = config.freshSession || {};
  return { enabled: o.enabled !== false, minTokens: Number(o.minTokens ?? 400_000), minContextTokens: Number(o.minContextTokens ?? 100_000), settleSeconds: Number(o.settleSeconds ?? 20) };
}
function enforceFreshSessions() {
  const opts = freshSessionOptions();
  if (!opts.enabled || !isRunner) return;
  for (const task of running()) {
    if (task.type === 'phase-test' || stopRequested.has(task.id) || freshStops.has(task.id) || !activeRuns.has(task.assignedAgent)) continue;
    const wt = git.worktreePath(task.assignedAgent);
    let marker;
    try { marker = JSON.parse(fs.readFileSync(path.join(wt, '.orchestrator-run', 'step-done.json'), 'utf8')); } catch { continue; }
    if (!(marker.at > (task.sessionStartedAt || 0)) || Date.now() - marker.at < opts.settleSeconds * 1000) continue;
    if (fs.existsSync(path.join(wt, '.orchestrator-run', 'result.json'))) continue; // Aufgabe schließt gerade ab
    const used = usedTokens(task) - (task.sessionStartTokens || 0);
    // Maßgeblich ist die Kontextgröße (jeder weitere Schritt liest sie erneut), nicht die Summe der bisher gelesenen Tokens:
    // ein kleiner Kontext (frische Sitzung ca. 25 k) lohnt den Wechsel nicht. Unbekannt (z. B. Codex): Summe wie bisher.
    const context = Number(task.contextTokens) || 0;
    if (context ? context < opts.minContextTokens : used < opts.minTokens) continue;
    log(`${task.id}: Teilziel gesichert (${context ? `Kontext ${fmtTokens(context)}` : `${fmtTokens(used)} in dieser Sitzung`}), Wechsel in frische Sitzung.`);
    freshStops.add(task.id);
    killTree(task.pid);
  }
}

function budgetQuestion(task, used, why) {
  ownQuestion(task, { blocking: true, ...budgetDecision({ task, usedText: fmtTokens(used), estimateText: fmtTokens(task.budget.estimate), limitText: fmtTokens(task.budget.hardLimit), why, dependents: dependentsOf(task), cli: brand.cli }) }, { budget: true });
  task.status = 'needs-human';
  addNote(task, `Token-Budget erreicht: ${why}`);
}

// Nach dem Beenden: Stand prüfen. Nur bei eindeutigem Signal (Abschluss mit höchstens ~10 % der Schätzung als Aufschlag) weiterlaufen lassen.
async function reviewBudgetStop(task, agent, kind) {
  const used = usedTokens(task);
  if (kind === 'exceeded') { task.budgetReview = false; budgetQuestion(task, used, 'Auch das erhöhte Budget ist aufgebraucht; Aufgabe gestoppt (Neuschnitt in kleinere Tickets empfohlen).'); return; }
  const wt = git.worktreePath(agent);
  const handoffFile = path.join(wt, '.handoff', `${task.id}.md`);
  const handoff = fs.existsSync(handoffFile) ? summarizeHandoff(fs.readFileSync(handoffFile, 'utf8').split(/\r?\n/)) : '';
  const diffStat = (git.git(repoRoot, ['diff', '--stat', `${config.integrationBranch}...${task.branch}`], { check: false }).stdout || '').trim().split('\n').slice(-25).join('\n');
  // Gegen-Agent entscheidet: Codex-Aufgabe → Claude, Claude-Aufgabe → Codex; fehlt dieser, nimmt Claude bzw. der eigene Agent.
  const otherKind = agentCfgFor(agent).kind === 'codex' ? 'claude' : 'codex';
  const reviewer = Object.keys(config.agents).find((n) => config.agents[n].kind === otherKind && isAvailable(n))
    || (config.agents.claude ? 'claude' : agent);
  const logFile = path.join(runtimeDir, 'logs', `${task.id}-${reviewer}-${Date.now()}.jsonl`);
  let verdict = { finishable: false, reason: 'Prüfung nicht möglich.' };
  try {
    const run = new AgentRun({
    pushSteps: config.pushSteps,
      name: reviewer, agentCfg: agentCfgFor(reviewer), cwd: wt, logFile, maxRunMinutes: 5,
      prompt: reviewPrompt({ task, used, budget: task.budget, handoff, diffStat, dependents: dependentsOf(task) }),
      extraArgs: reviewer === 'claude' ? ['--model', budgetOptions().reviewerModel, '--max-turns', '1'] : [],
    });
    const outcome = await run.start();
    if (outcome.completed) {
      const events = fs.readFileSync(logFile, 'utf8').split('\n')
        .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      const text = events.filter((e) => e.type === 'result').map((e) => e.result).pop() // Claude
        || events.filter((e) => e.item?.type === 'agent_message').map((e) => e.item.text).pop(); // Codex
      verdict = parseVerdict(text);
    } else {
      verdict.reason = `Prüfung fehlgeschlagen: ${outcome.error || 'ohne Ergebnis'}`.slice(0, 200);
    }
  } catch (err) {
    verdict.reason = `Prüfung nicht möglich: ${err.message}`.slice(0, 200);
  }
  task.budget.reviewedAt = nowIso();
  task.budgetReview = false;
  if (verdict.finishable) {
    task.budget.extended = true;
    task.status = 'interrupted';
    scope?.add(task.id);
    addNote(task, `Token-Budget: Gegen-Agent ${reviewer} entscheidet: weiterarbeiten (${verdict.reason}); erhöhtes Budget bis ${fmtTokens(task.budget.graceLimit)}.`);
    task.notes = [...(task.notes || []), `Dein Token-Budget war erreicht (${fmtTokens(used)}); ein Gegen-Agent hat es auf ${fmtTokens(task.budget.graceLimit)} erhöht, weil der Stand erfolgversprechend ist. Keine neuen Teilziele, nur das Nötige zum Abschluss, dann ${brand.cli} step DONE und result.json. Ist auch dieses Budget aufgebraucht, wird die Aufgabe gestoppt.`];
  } else {
    budgetQuestion(task, used, `Gegen-Agent ${reviewer} entscheidet: nicht erfolgversprechend (${verdict.reason})`);
  }
}

// Fertige Aufgaben, deren Branch in main übernommen ist (also nach deinem
// Review), wandern automatisch ins Archiv. Nur Git, kein Jira-Aufruf.
function refreshArchive() {
  let changed = false;
  const candidates = state.tasks.filter((task) => !task.archivedAt && !task.keepActive && task.status === DONE);
  if (!candidates.length) return false;
  const merged = git.mergedBranches();
  for (const task of candidates) {
    const ref = `refs/heads/${task.branch}`;
    if (merged.has(ref)) {
      task.archivedAt = nowIso();
      addNote(task, t('archive.auto', { task: task.id, base: config.baseBranch }));
      log(t('archive.auto', { task: task.id, base: config.baseBranch }));
      changed = true;
    }
  }
  return changed;
}

// Wenn alle Umsetzungsaufgaben eines Epics fertig sind, folgt der gebündelte
// Playwright-/Container-Test als eigene Aufgabe.
function ensurePhaseTests() {
  if (!phaseTestsEnabled(config, process.env, state.phaseTestsEnabled)) return; // ohne Docker nicht einplanen: die Aufgaben würden nur scheitern
  for (const phaseTest of planPhaseTests(state.tasks, { skipEpics: config.phaseTests?.skipEpics, runtimeDomains: config.phaseTests?.runtimeDomains, doneStatus: DONE })) {
    state.tasks.push(phaseTest);
    log(`Phasentest ${phaseTest.id} eingeplant`);
  }
}

// ---------------------------------------------------------------- Befehle

// Umfang eines "work"-Auftrags: nur diese Aufgaben (plus Phasentests ihrer
// Epics). null = alles, was im State steht (Befehl "run").
let scope = null;
const inScope = (t) => !scope || scope.has(t.id)
  || (t.type === 'phase-test' && state.tasks.some((x) => scope.has(x.id) && x.epic === t.epic));

function runnerAlive() {
  if (!fs.existsSync(lockFile)) return false;
  const pid = Number(fs.readFileSync(lockFile, 'utf8'));
  if (pid === process.pid) return false;
  try { process.kill(pid, 0); } catch { return false; }
  return looksLikeOrchestrator(pid) ? pid : false; // PID nach Container-Neustart neu vergeben: Sperre veraltet
}

// Läuft ardai, gehen alle steuernden Befehle (answer, retry, stop, clean, work)
// über eine Inbox-Datei an den laufenden Prozess – sonst würde der die Änderung
// beim nächsten Speichern überschreiben. Ohne laufenden Prozess wirken sie direkt.
// Reine Einstellungen ohne Wartezeit: werden auch dann sofort übernommen, wenn der Takt gerade lange beschäftigt ist
// (z. B. beim Vorbereiten einer Aufgabe: Git-Fetch, Code-Graph). Sonst springen Schalter und Schieberegler in der Oberfläche zurück.
const INSTANT_COMMANDS = new Set(['weekly-limit', 'overage', 'agent-enabled', 'phasetests-enabled', 'cloud-pause']);

async function processInbox({ only = null } = {}) {
  if (!fs.existsSync(inboxFile)) return;
  const work = `${inboxFile}.${process.pid}${only ? '.instant' : ''}`;
  try { fs.renameSync(inboxFile, work); } catch { return; }
  const rest = [];
  for (const line of fs.readFileSync(work, 'utf8').split('\n').filter(Boolean)) {
    try {
      const { cmd, args } = JSON.parse(line);
      if (only && !only.has(cmd)) { rest.push(line); continue; }
      log(await applyCommand(cmd, args));
    } catch (err) {
      log('Inbox:', err.message);
    }
  }
  if (rest.length) fs.appendFileSync(inboxFile, `${rest.join('\n')}\n`); // der Takt arbeitet den Rest in seiner Reihenfolge ab
  fs.rmSync(work, { force: true });
  save();
}

function reloadState() {
  if (sourceQueue.size || flushing) return; // laufende Ticket-Aktualisierung nicht unter den Füßen wegziehen
  state = loadState(stateFile);
  for (const a of state.sourceActions || []) { a.id ||= crypto.randomUUID(); delete a.sending; }
  for (const name of Object.keys(config.agents)) state.agents[name] ||= {};
}

let isRunner = false;               // true im Prozess von run/work
const stopRequested = new Set();    // Aufgaben, deren Agent gerade beendet wird
const cleanAfterStop = new Set();   // nach dem Stoppen gleich bereinigen
let shutdownRequested = false;      // "alles stoppen": danach beendet sich ardai
let reloadRequested = false;

async function applyCommand(cmd, args = []) {
  if (cmd === 'bulk') {
    const [action, ids] = args;
    if (!['stop', 'retry', 'clean'].includes(action) || !Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string' || !id.trim())) throw new Error('Ungültige Sammelaktion.');
    const messages = [];
    for (const id of new Set(ids)) {
      const task = taskById(id);
      if (!canBulkAction(task, action)) { messages.push(`${id}: übersprungen`); continue; }
      try { messages.push(await applyCommand(action, action === 'retry' ? [id, '--force'] : [id])); }
      catch (error) { messages.push(`${id}: ${error.message}`); }
    }
    return messages.join('\n');
  }
  if (cmd === 'usage-reset') {
    const family = args[0];
    if (!Object.values(config.agents).some((a) => a.kind === family)) throw new Error('Unbekannte Agentenfamilie.');
    const fresh = await reportStatistics.fresh();
    if (fresh.error) throw new Error('Verbrauchsdaten derzeit nicht verfügbar.');
    resetUsage(historyFile, family);
    await reportStatistics.fresh();
    return `${family}: Tokenanzeige zurückgesetzt.`;
  }
  if (cmd === 'reload') {
    reloadRequested = true;
    wake();
    return t('reload.waiting');
  }
  if (cmd === 'patch') {
    const task = taskById(args[0]);
    if (!task) throw new Error(`Unknown task / Unbekannte Aufgabe: ${args[0]}`);
    const note = patchTask(task, args.slice(1), state.tasks, config.agents);
    if (note !== undefined) (task.notes ||= []).push(note);
    addNote(task, note ?? 'Task patched / Aufgabe korrigiert');
    return `${task.id}: patched / korrigiert`;
  }
  if (cmd === 'merge-main') {
    const result = git.mergeMain();
    state.mainMerge = { at: nowIso(), ...result };
    mainAheadCache = null; // nächster Vergleich holt den neuen Stand
    if (result.ok) return result.detail;
    if (result.kind === 'conflict') return `Konflikt beim Merge von main: ${(result.files || []).join(', ')} – nichts wurde verändert. Konflikte in einem eigenen Branch lösen und per PR/Merge in ${config.baseBranch} bzw. ${config.integrationBranch} bringen.`;
    return `Merge von main nicht möglich: ${result.detail}`;
  }
  if (cmd === 'transfer-schedule') {
    const plan = scheduleTransfer(state, { to: args[0] });
    if (isRunner) wake();
    else if (!running().length) await performTransfer(); // kein Runner, nichts läuft: gleich übertragen
    return state.transfer ? `Übergabe an ${plan.to} geplant: ${running().length ? 'sobald die laufenden Aufgaben fertig sind' : 'beim nächsten Takt'}; bis dahin startet nichts Neues.` : `Übergabe an ${plan.to} erledigt.`;
  }
  if (cmd === 'transfer-gate') {
    scheduleTransfer(state, { to: args[0], via: 'pull' });
    return `${args[0]} holt Aufgaben ab: hier wird nichts Neues mehr gestartet.`;
  }
  if (cmd === 'stop-for-handover') {
    for (const id of args[0]) { const task = taskById(id); if (task) { task.resumeOnImport = true; stopCommand(id); } }
    return `Zur Übergabe beendet: ${args[0].join(', ')}`;
  }
  if (cmd === 'transfer-cancel') {
    const plan = cancelTransfer(state);
    return plan ? `Übergabe an ${plan.to} abgebrochen; diese Instanz arbeitet normal weiter.` : 'Keine Übergabe geplant.';
  }
  if (cmd === 'state-import') {
    const { report } = mergeBundle(state, [], args[0], { apply: true });
    return `Zustand übernommen.
${formatReport(report)}`;
  }
  if (cmd === 'state-release') {
    const { released, skipped } = releaseTasks(state, args[0], { to: args[1] });
    return `Übergeben (hier gesperrt): ${released.join(', ') || '–'}${skipped.length ? `; übersprungen: ${skipped.map((x) => `${x.id} (${x.reason})`).join(', ')}` : ''}`;
  }
  if (cmd === 'import') { await importTasks(args[0]); return 'Import complete / Import abgeschlossen'; }
  if (cmd === 'init') { cmdInit(); return 'Init complete'; }
  if (cmd === 'report') {
    graphStatistics.snapshot();
    await graphStatistics.pending;
    renderLiveReport();
    return link(await writeResultsSnapshot());
  }
  if (cmd === 'sync') {
    for (const action of state.sourceActions || []) delete action.retryAt;
    await flushSourceActions();
    return 'Sync complete / Sync abgeschlossen';
  }
  if (cmd === 'answer') {
    const [id, ...rest] = args;
    const { edits, text } = parseEdits(rest, { answer: true });
    const q = state.questions.find((x) => x.id === id);
    if (!q || !text.length) throw new Error('Aufruf: answer <Q-ID> "Antwort"');
    const task = taskById(q.taskId);
    if (edits.domain.length && !(task && (task.status === DONE || task.archivedAt))) throw new Error('--domain requires a follow-up / --domain benötigt einen Nachtrag');
    q.answer = text.join(' ');
    q.answeredAt = nowIso();
    for (const x of state.questions) if (x.duplicateOf === q.id && !x.answer) { x.answer = q.answer; x.answeredAt = q.answeredAt; } // gebündelte Fragen gleich mitbeantworten
    const stillBlocking = state.questions.some((x) => x.taskId === q.taskId && x.blocking && !x.answer);
    if (task && ['failed', 'needs-human'].includes(task.status) && !stillBlocking) {
      const failed = task.status === 'failed';
      if (failed) {
        task.failures = 0;
        task.needsForce = false;
        task.lastFailureFingerprint = null;
        task.attempts = 0;
      }
      if ((failed || q.budget) && task.budget?.estimate) task.budget = rebaseBudget(task.budget, usedTokens(task), budgetOptions());
      task.status = task.lastAgent && task.sessions?.[task.lastAgent] ? 'interrupted' : 'ready';
      scope?.add(task.id);
      addNote(task, `Antwort auf ${id} erhalten, wieder bereit${failed || q.budget ? ' (Zähler/Budget erneuert)' : ''}`);
    }
    // Antwort auf eine bereits fertige Aufgabe: sonst setzt sie niemand mehr um.
    if (task && (task.status === DONE || task.archivedAt)) {
      const followUp = createFollowUp(task, q, edits.domain);
      return `${id} beantwortet. ${t('followup.created', { task: followUp.id })}`;
    }
    return `${id} beantwortet.${task ? ` ${task.id}: ${task.status}` : ''}`;
  }
  // Frage schließen, ohne dem Agenten zu antworten: keine Fortsetzung der Aufgabe, keine Folgeaufgabe ("nicht weiterverfolgen").
  if (cmd === 'close') {
    const q = state.questions.find((x) => x.id === args[0]);
    if (!q || q.answer) throw new Error(`Keine offene Frage ${args[0]}`);
    const at = nowIso();
    for (const x of [q, ...state.questions.filter((y) => y.duplicateOf === q.id && !y.answer)]) Object.assign(x, { answer: '(ohne Antwort geschlossen)', answeredAt: at, closed: true, acknowledgedAt: at });
    const task = taskById(q.taskId);
    if (task) addNote(task, `Frage ${q.id} ohne weitere Arbeit geschlossen`);
    return `${q.id} geschlossen: keine Fortsetzung, keine Folgeaufgabe.`;
  }
  if (cmd === 'ack') {
    const q = state.questions.find((x) => x.id === args[0]);
    if (!q) throw new Error(`Unbekannter Hinweis ${args[0]}`);
    q.acknowledgedAt = nowIso();
    return t('ack.done', { id: q.id });
  }
  if (cmd === 'triage-accept') {
    const q = state.questions.find((x) => x.id === args[0]);
    const tr = q?.triage;
    if (!q || q.answer || !tr) throw new Error('Kein offener Vorschlag für diese Frage.');
    let text;
    if (tr.kind === 'a') {
      text = tr.answer;
      if (tr.domainAdd?.length) await applyCommand('patch', [q.taskId, ...tr.domainAdd.flatMap((p) => ['--domain', `+${p}`])]);
    } else if (tr.kind === 'b') {
      const option = tr.options?.[Number(args[1])];
      if (!option) throw new Error('Option wählen.');
      if (option.command === 'ack' || option.command === 'close') { q.triageAcceptedAt = nowIso(); return applyCommand(option.command, [q.id]); }
      text = option.answer;
    } else {
      if (!tr.split?.length) throw new Error('Der Schnittvorschlag enthält keine Teilaufgaben.');
      const task = taskById(q.taskId);
      const ctx = { dir: draftsPath(), tasks: currentTasks(), softDomains: softDomains() };
      const created = draftCommand(['new', '--mode', 'adhoc', ...(task?.epic ? ['--epic', task.epic] : []), `Neuschnitt ${q.taskId}: ${task?.title || ''}`.trim()], ctx);
      const id = /^(\S+) angelegt/.exec(created)?.[1];
      if (!id) throw new Error(created);
      const domains = [...new Set(tr.split.flatMap((s) => s.domain || []))];
      if (domains.length) draftCommand(['set', id, ...domains.flatMap((d) => ['--domain', `+${d}`])], ctx);
      for (const part of tr.split) draftCommand(['subtask', id, part.title, '--text', `Bereich: ${(part.domain || []).join(', ') || '-'}; Größe: ${part.size}`], ctx);
      q.triageAcceptedAt = nowIso();
      return `Schnittvorschlag als Entwurf ${id} angelegt (${tr.split.length} Teilaufgaben). ${q.taskId} bleibt unverändert, die Frage ${q.id} bleibt offen, bis du sie beantwortest.`;
    }
    const message = await applyCommand('answer', [q.id, text]);
    q.triageAcceptedAt = nowIso();
    return message;
  }
  if (cmd === 'start') return startCommand(args);
  if (cmd === 'retry') {
    const task = taskById(args[0]);
    if (!task) throw new Error(t('clean.unknown', { task: args[0] }));
    if (task.status === 'running') throw new Error(`${task.id}: running / läuft; erst stoppen.`);
    const force = args.includes('--force');
    if ((task.needsForce || (task.failures || 0) >= config.maxAttempts) && !force) {
      throw new Error(`${task.id}: harte Fehlschlag-Grenze erreicht (${task.failures || 0} Fehlschläge). Ein Mensch muss entscheiden: "${brand.cli} retry ${task.id} --force".`);
    }
    const wasStopped = task.status === 'stopped';
    if (task.archivedAt) { delete task.archivedAt; task.keepActive = true; }
    // Gestoppt mit vorhandener Session: dieselbe Session fortsetzen (Kontext bleibt erhalten)
    const resumable = wasStopped && task.lastAgent && task.sessions?.[task.lastAgent];
    task.status = resumable ? 'interrupted' : 'ready';
    delete task.mergeBlocked;
    task.attempts = 0;
    if (force) {
      task.failures = 0; task.needsForce = false; task.lastFailureFingerprint = null;
      if (task.budget?.estimate) task.budget = rebaseBudget(task.budget, usedTokens(task), budgetOptions());
    }
    addNote(task, force ? 'Manuell neu gestartet (--force: Fehlschlag-Zähler und Budget zurückgesetzt)' : 'Manuell neu gestartet');
    if (wasStopped) queueSourceAction(task, 'resumed');
    scope?.add(task.id);
    return t('retry.done', { task: task.id });
  }
  if (cmd === 'agent-enabled') {
    const [name, value] = args;
    if (!Object.hasOwn(config.agents, name)) throw new Error(`Unbekannter Agent ${name}`);
    if (typeof value !== 'boolean' && !['on', 'off'].includes(value)) throw new Error('Agent: on oder off angeben.');
    state.agents[name].enabled = value === true || value === 'on';
    return t('agent.set', { agent: name, state: t(state.agents[name].enabled ? 'ui.on' : 'ui.off') });
  }
  if (cmd === 'phasetests-enabled') {
    const [value] = args;
    if (typeof value !== 'boolean' && !['on', 'off'].includes(value)) throw new Error('Phasentests: on oder off angeben.');
    if (phaseTestsControl(config, process.env).locked) throw new Error('Phasentests sind durch ARDAI_PHASE_TESTS festgelegt und hier nicht änderbar.');
    state.phaseTestsEnabled = value === true || value === 'on';
    return `Phasentests: ${state.phaseTestsEnabled ? 'an' : 'aus'}.`;
  }
  if (cmd === 'weekly-limit') {
    const [family, value] = args;
    if (!Object.values(config.agents).some((a) => a.kind === family)) throw new Error('Unbekannte Agentenfamilie.');
    const percent = Number(value);
    if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw new Error('Wochenlimit: ganze Zahl von 1 bis 100 angeben (100 = kein Limit).');
    state.weeklyLimit ||= {};
    if (percent === 100) delete state.weeklyLimit[family]; else state.weeklyLimit[family] = percent;
    return percent === 100 ? `Wochenlimit für ${family} aufgehoben.` : `Wochenlimit für ${family}: ${percent} %.`;
  }
  if (cmd === 'overage') {
    const [name, value] = args;
    if (!config.agents[name]) throw new Error(`Unbekannter Agent ${name}`);
    const enabled = value === true || ['on', 'an', 'true', '1'].includes(String(value).toLowerCase());
    for (const [sibling, cfg] of Object.entries(config.agents)) {
      if (cfg.kind !== config.agents[name].kind) continue;
      const agent = state.agents[sibling] ||= {};
      agent.allowOverage = enabled;
      // Lift quota blocks for the whole family when paid usage is enabled.
      if (enabled && agent.blockedUntil) Object.assign(agent, { blockedUntil: null, blockReason: null });
    }
    return t('overage.set', { agent: name, state: t(enabled ? 'ui.on' : 'ui.off') });
  }
  if (cmd === 'archive' || cmd === 'unarchive') {
    if (!args.length || args.some((id) => typeof id !== 'string' || !id.trim())) throw new Error('Mindestens eine Aufgaben-ID angeben.');
    // Validate the complete batch before changing anything, including inbox commands.
    const tasks = [...new Set(args)].map((id) => {
      const task = taskById(id);
      if (!task) throw new Error(t('clean.unknown', { task: id }));
      if (cmd === 'archive' && task.status === 'running') throw new Error(`${task.id} läuft noch – erst stoppen.`);
      return task;
    });
    return tasks.map((task) => {
      if (cmd === 'archive') {
        task.archivedAt = nowIso();
        delete task.keepActive;
        addNote(task, 'Archiviert');
        return t('archive.done', { task: task.id });
      }
      delete task.archivedAt;
      task.keepActive = true; // nicht sofort wieder automatisch archivieren
      addNote(task, 'Aus dem Archiv zurückgeholt');
      return t('archive.restored', { task: task.id });
    }).join('\n');
  }
  if (cmd === 'stop') return stopCommand(args[0]);
  if (cmd === 'clean') return cleanCommand(args[0]);
  if (cmd === 'work') return workCommand(args[0]);
  if (cmd === 'cloud-pause') {
    state.cloudPaused = args[0] === true || args[0] === 'true';
    log(state.cloudPaused ? 'Pausiert: laufende Aufgaben werden beendet, es startet nichts Neues.' : 'Pause beendet.');
    wake();
    return state.cloudPaused ? 'Pausiert.' : 'Fortgesetzt.';
  }
  throw new Error(`Unbekannter Befehl ${cmd}`);
}

// Nachtrag zu einer fertigen Aufgabe: kleine Folgeaufgabe auf deren Bereich,
// die die Antwort des Menschen auf dem bereits gemergten Stand umsetzt.
function createFollowUp(task, q, domainEdits = []) {
  const { root, rootId, number, id } = followUpIdentity(task, state.tasks);
  root.followUpSequence = number;
  const followUp = {
    id, type: 'impl', jira: false, parentTicket: rootId, epic: root.epic,
    title: `Nachtrag zu ${task.id}: ${q.question.slice(0, 90)}`,
    description: [
      `Nachtrag zu ${task.id} (bereits umgesetzt und in ${config.integrationBranch}).`,
      `Der Agent hatte gefragt: "${q.question}"${q.context ? ` (Kontext: ${q.context})` : ''}.`,
      q.assumption ? `Weitergearbeitet wurde mit der Annahme: ${q.assumption}` : '',
      `Antwort des Menschen: "${q.answer}"`,
      `Setze die Antwort um, soweit sie vom bisherigen Stand abweicht. Jira-Ticket zur Einordnung: ${task.id}.`,
    ].filter(Boolean).join('\n'),
    acceptanceCriteria: [`Die Antwort des Menschen auf ${q.id} ist umgesetzt`, 'Bestehende Tests bleiben grün'],
    domain: extendDomain(root.domain, domainEdits), dependsOn: [], resources: [], size: 'S',
    preferredAgent: task.lastAgent || task.preferredAgent || null,
    branch: `task/${id}`, status: 'ready',
  };
  state.tasks.push(followUp);
  scope?.add(id);
  addNote(task, `Nachtrag ${id} aus Antwort auf ${q.id}`);
  return followUp;
}

// "Start" je Aufgabe: sofort starten oder an die Spitze der Warteschlange setzen (mit --with-deps samt offener Vorbedingungen).
function startContext() {
  const now = Date.now();
  return {
    questions: state.questions, softDomains: config.scheduling?.softDomains || [], cli: brand.cli,
    agents: Object.fromEntries(Object.keys(config.agents).map((name) => {
      const a = state.agents[name] || {};
      const blocked = a.blockedUntil && new Date(a.blockedUntil).getTime() > now ? a.blockedUntil : null;
      return [name, { enabled: agentEnabled(config.agents, state, name), available: isAvailable(name), blockedUntil: blocked, busy: activeRuns.has(name) || Boolean(a.runningTask) }];
    })),
  };
}

function prepareStart(args) {
  const task = taskById(args[0]);
  if (!task) throw new Error(t('clean.unknown', { task: args[0] }));
  const withDeps = args.includes('--with-deps');
  const plan = planStart(task, state.tasks, startContext());
  if (!plan.ok) throw new Error(plan.reasons.join('\n'));
  if (plan.needsDecision && !withDeps) {
    throw new Error(`${task.id} hat offene Vorbedingungen:
${formatTree(plan.tree)}
"${brand.cli} start ${task.id} --with-deps" priorisiert sie in Abhängigkeitsreihenfolge mit; ohne --with-deps bleibt die Reihenfolge unverändert.${plan.blockedDeps.length ? `
Blockiert (zuerst klären, sonst bleibt die Priorisierung wirkungslos): ${plan.blockedDeps.join(', ')}` : ''}`);
  }
  return { task, plan, withDeps };
}

function startCommand(args) {
  const { task, plan, withDeps } = prepareStart(args);
  const order = withDeps ? [...plan.openDeps, task.id] : [task.id];
  state.startSeq = (state.startSeq || 0) + 1;
  const boosts = startBoosts(order, state.startSeq);
  for (const id of order) {
    const x = taskById(id);
    if (!x) continue;
    x.startBoost = boosts[id];
    scope?.add(id);
  }
  addNote(task, withDeps && plan.openDeps.length ? `Start angefordert, mit Vorbedingungen: ${plan.openDeps.join(', ')}` : 'Start angefordert, an die Spitze der Warteschlange gesetzt');
  wake();
  const obstacles = startObstacles(task, state.tasks, startContext());
  const tail = plan.blockedDeps?.length ? `
Blockiert (zuerst klären): ${plan.blockedDeps.join(', ')}` : '';
  if (!obstacles.length) return `${task.id}: wird sofort gestartet${withDeps && plan.openDeps.length ? ` (zuerst ${plan.openDeps.join(', ')})` : ''}.${tail}`;
  return `${task.id}: wird als Nächste gestartet, sobald möglich.\n- ${obstacles.join('\n- ')}${tail}`;
}

async function sendOrApply(cmd, args) {
  if (cmd === 'start') { reloadState(); prepareStart(args); } // verständliche Hinweise, bevor der Befehl in die Warteschlange geht
  if (runnerAlive()) {
    fs.appendFileSync(inboxFile, JSON.stringify({ cmd, args }) + '\n');
    return cmd === 'stop' ? t('stop.requested', { tasks: args[0] || '*' }) : t('ui.accepted', { action: cmd });
  }
  reloadState();
  const message = await applyCommand(cmd, args);
  if (['stop', 'clean'].includes(cmd) || (cmd === 'bulk' && ['stop', 'clean'].includes(args[0]))) await flushSourceActions();
  save();
  if ((['retry', 'answer'].includes(cmd) || (cmd === 'bulk' && args[0] === 'retry')) && !isRunner && !runnerAlive()) {
    if (autoRunnerEnabled() || args.includes('--start')) return `${message} ${spawnRunner()}`;
    return `${message} No runner running / Kein Runner läuft. Start: ${brand.cli} run (oder --start).`;
  }
  return message;
}

// ---------------------------------------------------------------- Stop / Clean

function stopCommand(taskId) {
  const targets = taskId ? [taskById(taskId)].filter(Boolean) : running();
  if (taskId && !targets.length) throw new Error(t('clean.unknown', { task: taskId }));
  if (!taskId && isRunner) shutdownRequested = true;
  if (!targets.length) return shutdownRequested ? t('stop.all') : t('stop.none');
  for (const task of targets) {
    if (task.status === 'running') {
      if (isRunner && activeRuns.has(task.assignedAgent)) {
        stopRequested.add(task.id);
        killTree(task.pid); // finishTask erkennt den Stopp und sichert die Arbeit
      } else {
        // verwaister Lauf (ardai lief nicht oder wurde hart beendet)
        if (isAlive(task.pid)) { killTree(task.pid); log(t('stop.orphan', { task: task.id, pid: task.pid })); }
        finalizeStop(task, task.assignedAgent);
      }
    } else if (['ready', 'interrupted', 'needs-human', 'failed', 'blocked'].includes(task.status)) {
      task.status = 'stopped';
      addNote(task, t('stop.note', { branch: task.branch }));
      queueSourceAction(task, 'stopped');
    }
  }
  if (shutdownRequested) return t('stop.all');
  return t('stop.requested', { tasks: targets.map((x) => x.id).join(', ') });
}

// Arbeit sichern (Autosave-Commit + Push), Worktree freigeben, Status "stopped".
function finalizeStop(task, agent, { budget = false, discard = false } = {}) {
  const wt = agent ? git.worktreePath(agent) : null;
  if (task.type === 'phase-test') {
    if (wt) removeLocalSecrets(wt);
    composeDown();
  }
  if (wt && fs.existsSync(wt)) {
    try { git.autosaveAndRelease(wt, task.branch, 'Stop'); } catch (err) { log('Autosave fehlgeschlagen', err.message); }
  }
  if (agent && state.agents[agent]) Object.assign(state.agents[agent], { runningTask: null, pid: null });
  task.pid = null;
  task.lastAgent = agent || task.lastAgent;
  task.assignedAgent = null;
  task.status = 'stopped';
  task.attempts = Math.max(0, (task.attempts || 1) - 1);
  if (!budget && !discard && !cleanAfterStop.has(task.id)) {
    addNote(task, t('stop.note', { branch: task.branch }));
    queueSourceAction(task, 'stopped');
  }
  log(t('stop.done', { task: task.id, branch: task.branch }));
  if (cleanAfterStop.delete(task.id)) log(cleanTask(task));
}

function composeDown() {
  const project = config.phaseTestComposeProject;
  if (project) sh('docker', ['compose', '-p', project, 'down', '--remove-orphans'], { check: false, timeout: 180_000 });
}

function isMergedIntoIntegration(task) {
  if (task.status === DONE) return true;
  const res = git.git(repoRoot, ['log', config.integrationBranch, '--fixed-strings', `--grep=Merge ${task.branch}:`, '--format=%h', '-1'], { check: false });
  return Boolean(res.stdout);
}

function cleanCommand(taskId) {
  const task = taskById(taskId);
  if (!task) throw new Error(t('clean.unknown', { task: taskId }));
  if (isMergedIntoIntegration(task)) throw new Error(t('clean.merged', { task: task.id, integration: config.integrationBranch }));
  if (task.status === 'running') {
    if (isRunner && activeRuns.has(task.assignedAgent)) {
      cleanAfterStop.add(task.id);
      stopRequested.add(task.id);
      killTree(task.pid);
      return t('stop.requested', { tasks: task.id });
    }
    if (isAlive(task.pid)) killTree(task.pid);
    finalizeStop(task, task.assignedAgent, { discard: true });
  }
  return cleanTask(task);
}

// Branch lokal und remote löschen, Aufgabe samt Fragen/Testergebnissen entfernen.
function cleanTask(task) {
  const { branch } = task;
  for (const name of [...Object.keys(config.agents), 'integration']) {
    const wt = git.worktreePath(name);
    if (fs.existsSync(wt) && git.currentBranch(wt) === branch) git.git(wt, ['switch', '--detach'], { check: false });
  }
  git.git(repoRoot, ['branch', '-D', branch], { check: false });
  git.git(repoRoot, ['push', config.remote, '--delete', branch], { check: false });
  state.sourceActions = (state.sourceActions || []).filter((action) => action.taskId !== task.id || action.sending);
  state.tasks = state.tasks.filter((x) => x.id !== task.id);
  state.questions = state.questions.filter((q) => q.taskId !== task.id);
  state.testResults = state.testResults.filter((r) => r.taskId !== task.id);
  for (const imp of Object.values(state.imports || {})) imp.ids = imp.ids.filter((i) => i !== task.id);
  scope?.delete(task.id);
  return t('clean.done', { task: task.id, branch, remote: config.remote });
}

// ---------------------------------------------------------------- Neue Aufträge

const KEY_RE = new RegExp(`^(?:${config.keyPattern})$`);
function normalizeSource(src = {}) {
  const keys = (Array.isArray(src.keys) ? src.keys : String(src.keys || '').split(/[\s,;]+/))
    .map((k) => k.trim()).filter(Boolean).map((k) => taskById(k) ? k : k.toUpperCase());
  const jql = src.jql ? String(src.jql).trim() : null;
  if (!jql && !keys.length) throw new Error('Ticket-Keys oder JQL angeben.');
  const bad = keys.filter((k) => !taskById(k) && !KEY_RE.test(k));
  if (bad.length) throw new Error(`Ungültige Ticket-Keys: ${bad.join(', ')}`);
  return { keys: jql ? [] : keys, jql, file: null, force: Boolean(src.force) };
}
const describeSource = (s) => (s.jql ? `JQL "${s.jql}"` : s.file ? path.basename(s.file) : s.keys.join(', '));

async function workCommand(src) {
  const source = src.file ? src : normalizeSource(src);
  if (!isRunner) return spawnRunner(source);
  const ids = await importTasks(source);
  if (scope) for (const id of ids) scope.add(id);
  wake();
  return t('work.queued', { source: describeSource(source) });
}

// Startet "ardai work …" als eigenen Hintergrundprozess (z. B. aus der Web-Oberfläche).
let runnerSpawnedAt = 0;
// Runner automatisch starten: Einstellung autoStartRunner oder Umgebung ARDAI_AUTO_RUNNER=1 (im Container-Image gesetzt, weil dort
// nach einem Neustart sonst nur die Oberfläche zurückkommt und nichts mehr arbeitet).
const autoRunnerEnabled = () => Boolean(config.autoStartRunner) || /^(1|true|yes|on)$/i.test(String(process.env.ARDAI_AUTO_RUNNER || ''));
// Im Oberflächenprozess (serve): läuft kein Runner, aber Arbeit war im Gang (laufend/unterbrochen), startet ardai ihn selbst.
// Startbereite Aufgaben starten nicht von allein: das bleibt dem Knopf "Starten" vorbehalten.
function ensureRunner() {
  if (isRunner || !autoRunnerEnabled() || runnerAlive() || Date.now() - runnerSpawnedAt < 60_000) return;
  try {
    reloadState();
    const open = state.tasks.filter((x) => ['running', 'interrupted'].includes(x.status));
    if (!open.length) return;
    log(`Kein Runner, aber ${open.length} Aufgabe(n) laufend oder unterbrochen (${open.map((x) => x.id).join(', ')}): Runner wird gestartet.`);
    spawnRunner();
  } catch (error) { log('Runner-Start:', error.message); }
}
function spawnRunner(source = null) {
  runnerSpawnedAt = Date.now();
  const logFile = path.join(runtimeDir, 'runner.log');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const out = fs.openSync(logFile, 'a');
  const args = [fileURLToPath(import.meta.url), ...(source ? ['work', ...(source.jql ? ['--jql', source.jql] : source.file ? ['--file', source.file] : source.keys)] : ['run']), '--no-ui'];
  // The runner changes cwd to the root; retain a caller-relative config override.
  const env = { ...process.env };
  if (project.overrideFile) env.ORCHESTRATOR_CONFIG = project.overrideFile;
  if (project.brandFile) env.ARDAI_BRAND_FILE = project.brandFile;
  const child = spawn(process.execPath, args, { cwd: repoRoot, detached: true, stdio: ['ignore', out, out], windowsHide: true, env });
  child.unref();
  fs.closeSync(out);
  return t('work.started', { source: source ? describeSource(source) : 'all / alle', log: link(logFile) });
}

// ---------------------------------------------------------------- Ticket-Aktualisierungen

// Direkter REST-Zugang (kein Agent, keine Tokens); null ohne E-Mail/API-Token.
let jiraClientCache;
function jiraRest() {
  if (jiraClientCache === undefined) {
    const auth = config.source ? loadJiraAuth({ config, repoRoot }) : null;
    jiraClientCache = auth ? new JiraExecutor({
      auth: { ...auth, timeoutMs: config.source.requestTimeoutSeconds * 1000 },
      src: config.source, ollama: config.ollama, language: config.language, brand,
    }) : null;
  }
  return jiraClientCache;
}

const REST_ONLY = new Set(['started', 'review', 'failed']);

function queueSourceAction(task, type, extra = {}) {
  if (!config.source || task.jira === false || task.type === 'phase-test' || !KEY_RE.test(task.id)) return; // lokale IDs gibt es in Jira nicht
  if (REST_ONLY.has(type) && !jiraRest()) return; // ohne REST-Zugang übernehmen die Agenten das Ticket selbst
  const q = (state.sourceActions ||= []);
  const pendingStop = q.findIndex((a) => a.taskId === task.id && a.type === 'stopped' && !a.sending);
  if (type === 'resumed' && pendingStop >= 0) { q.splice(pendingStop, 1); return; } // Stopp nie gesendet: nichts zu tun
  q.push({ id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, taskId: task.id, type, branch: task.branch, at: nowIso(), tries: 0, ...extra });
  log(t('source.pending', { task: task.id, action: type }));
}

const sourceQueue = new SourceActionQueue({
  actions: () => state.sourceActions || [],
  execute: executeSourceAction,
  concurrency: () => jiraRest() ? config.source.maxConcurrency : 1,
  canRun: () => (isRunner || (!runnerAlive() && Date.now() - runnerSpawnedAt >= 20_000))
    && (flushing > 0 ? Date.now() < sourceFlushDeadline : (!reloadRequested && !shutdownRequested))
    && (!state.sourceRetryAt || new Date(state.sourceRetryAt).getTime() <= Date.now())
    && (jiraRest() || Object.keys(config.agents).some((name) => isAvailable(name))),
  onError: (error) => log('Ticket-Aktualisierung:', error.message),
  onSettled: () => wake(),
});
// Jede Aktion hat eine feste ID; Änderungen werden immer am aktuellen State
// vorgenommen (der kann zwischenzeitlich von der Platte neu geladen worden sein).
const findAction = (id) => (state.sourceActions || []).find((a) => a.id === id);
const dropAction = (id) => { state.sourceActions = (state.sourceActions || []).filter((a) => a.id !== id); };

async function processSourceActions() {
  const results = await Promise.all(sourceQueue.pump());
  return results.some(Boolean);
}

async function executeSourceAction(next) {
  // Discard legacy clean notifications without touching Jira.
  if (next.type === 'cleaned') { dropAction(next.id); return true; }
  const rest = jiraRest();
  const agent = rest ? null : Object.keys(config.agents).find((n) => isAvailable(n));
  if (!rest && !agent) return false;
  next.sending = true;
  const { id, taskId, type } = next;
  try {
    let r;
    if (rest && REST_ACTIONS.has(type)) {
      try {
        await rest.apply(next, (step) => {
          const current = findAction(id);
          if (!current) throw new Error(`Ticket action disappeared: ${id}`);
          current.completedSteps = [...new Set([...(current.completedSteps || []), step])];
          // Acknowledge each step only once the state owner has persisted it.
          persistState();
        });
        r = { ok: true };
      } catch (err) {
        r = { ok: false, error: err.message, retryAfterMs: err.retryAfterMs, status: err.status };
      }
    } else if (agent) {
      try { r = await runSourceAction(next, { src: config.source, t, agent, agentCfg: agentCfgFor(agent), runtimeDir }); }
      catch (err) { r = { ok: false, error: err.message }; }
    } else {
      r = { ok: false, error: 'kein Agent frei' };
    }
    if (r.ok) {
      dropAction(id);
      log(t('source.sent', { task: taskId, action: type }));
    } else {
      const cur = findAction(id) || next;
      cur.tries = (cur.tries || 0) + 1;
      cur.lastError = r.error;
      cur.retryAt = new Date(Date.now() + Math.max(2 ** cur.tries * 60_000, r.retryAfterMs || 0)).toISOString(); // honor Jira Retry-After
      if (r.status === 429) state.sourceRetryAt = new Date(Math.max(new Date(state.sourceRetryAt || 0).getTime(), Date.now() + Math.max(1000, r.retryAfterMs || 60_000))).toISOString();
      log(t('source.failed', { task: taskId, action: type, error: r.error }));
      if (r.outage && agent) block(agent, r.resetsAt || Date.now() + config.fallbackBackoffMinutes * 60_000, 'Outage bei Ticket-Aktualisierung');
      if (cur.tries >= 3) {
        dropAction(id);
        state.questions.push({
          id: `Q${state.nextQuestion++}`, taskId, agent: ORCHESTRATOR_AGENT, at: nowIso(), blocking: false, answer: null,
          question: t('source.failed', { task: taskId, action: type, error: '' }).replace(/:\s*$/, ''),
          context: r.error, assumption: 'Bitte das Ticket von Hand aktualisieren.',
        });
      }
    }
    const current = findAction(id);
    if (current) delete current.sending;
    save();
    return r.ok;
  } finally {
    const current = findAction(id);
    if (current) delete current.sending;
  }
}

// Alle fälligen Ticket-Aktualisierungen senden (z. B. vor dem Beenden).
// Start new actions for at most five minutes, then finish already dispatched work.
let flushing = 0;
let sourceFlushDeadline = Infinity;
async function flushSourceActions() {
  if (!flushing) sourceFlushDeadline = Date.now() + 5 * 60_000;
  flushing += 1;
  try {
    const deadline = sourceFlushDeadline;
    while ((state.sourceActions || []).length && Date.now() < deadline) {
      if (sourceQueue.size) { await new Promise((r) => setTimeout(r, 100)); continue; }
      const before = state.sourceActions.length;
      const ok = await processSourceActions();
      if (!ok && state.sourceActions.length === before && !sourceQueue.size) break; // no due work or owner unavailable
    }
    await Promise.allSettled([...sourceQueue.jobs.values()].map((job) => job.promise));
  } finally {
    flushing -= 1;
    if (!flushing) sourceFlushDeadline = Infinity;
  }
}

// source.importVia: "auto" (REST, wenn Zugang vorhanden; sonst/bei Fehler Agent), "rest" (nur REST) oder "agent".
const importMode = () => ['rest', 'agent'].includes(config.source?.importVia) ? config.source.importVia : 'auto';
// Der REST-Import kennt nur Pfade, die in der Beschreibung stehen. Für Tickets ohne Bereich bestimmt ein einziger kurzer
// Agentenlauf (alle Tickets zusammen) die Repo-Pfade, damit jede Aufgabe einen eigenen Arbeitsbereich hat und sich Agenten
// nicht in die Quere kommen. Ohne Agent oder bei Fehlern bleibt der Bereich leer (die Aufgabe serialisiert dann mit allen).
let noAgentLoggedAt = 0;
async function deriveDomains(items) {
  const missing = items.filter((it) => !it.domain?.length);
  if (!missing.length || config.source?.importDomainAgent === false) return;
  const agents = Object.keys(config.agents).filter((n) => isAvailable(n));
  if (!agents.length) {
    if (Date.now() - noAgentLoggedAt > 10 * 60_000) { noAgentLoggedAt = Date.now(); log(`Arbeitsbereiche: kein Agent verfügbar, ${missing.length} Aufgabe(n) ohne eigenen Bereich (${missing.map((x) => x.id).join(', ')}).`); }
    return false;
  }
  // Ist der erste Agent nicht nutzbar (z. B. abgelaufene Anmeldung), folgt der nächste, statt alle Aufgaben ohne Bereich zu lassen.
  for (const agent of agents) {
    const out = path.join(runtimeDir, `domains-${Date.now()}.json`);
    log(`Arbeitsbereiche für ${missing.length} Aufgabe(n) über ${agent} ableiten …`);
    try {
      const run = new AgentRun({
        pushSteps: config.pushSteps,
        name: agent, agentCfg: agentCfgFor(agent), cwd: repoRoot, prompt: domainPrompt(missing, out, config),
        logFile: path.join(runtimeDir, 'logs', `domains-${agent}-${Date.now()}.jsonl`), maxRunMinutes: 5,
        extraArgs: config.agents[agent].bySize?.S?.args || config.agents[agent].bySize?.M?.args || [],
      });
      const outcome = await run.start();
      if (outcome.outage) block(agent, outcome.resetsAt || Date.now() + config.fallbackBackoffMinutes * 60_000, 'Outage bei der Bereichsableitung');
      if (!fs.existsSync(out)) throw new Error(outcome.error || 'keine Datei erzeugt');
      const derived = sanitizeDerivedDomains(readJson(out), missing.map((x) => x.id), repoRoot);
      for (const it of missing) if (derived[it.id]) it.domain = derived[it.id];
      const still = missing.filter((it) => !it.domain?.length).map((x) => x.id);
      log(`Arbeitsbereiche: ${missing.length - still.length} von ${missing.length} abgeleitet${still.length ? `, ohne Bereich: ${still.join(', ')}` : ''}.`);
      return;
    } catch (err) {
      log(`Arbeitsbereiche über ${agent} nicht abgeleitet (${String(err.message).slice(0, 160)})${agent === agents.at(-1) ? '; die Aufgaben bleiben ohne eigenen Bereich.' : '; nächster Agent.'}`);
    } finally { fs.rmSync(out, { force: true }); }
  }
}

// Aufgaben ohne Arbeitsbereich (Bereich leer, bei Import als [''] abgelegt) sperren alle anderen Aufgaben: es läuft nur ein Agent.
// Schlug die Ableitung beim Import fehl (Agent nicht verfügbar, Anmeldung abgelaufen), holt der Runner sie hier nach, höchstens alle
// emptyDomainRetryMinutes (Standard 10) und nie parallel.
let domainRetryAt = 0, domainRetryBusy = false;
async function retryEmptyDomains() {
  if (domainRetryBusy || Date.now() < domainRetryAt || config.source?.importDomainAgent === false) return;
  // Auch laufende Aufgaben: ihr leerer Bereich sperrt sonst alle anderen Agenten für die ganze Laufzeit.
  const todo = state.tasks.filter((t) => ['ready', 'blocked', 'interrupted', 'running'].includes(t.status) && !t.archivedAt && t.type !== 'phase-test' && hasNoDomain(t));
  if (!todo.length) return;
  domainRetryBusy = true; // solange läuft kein neuer Start (Auswahl unten), sonst belegt eine Aufgabe ohne Bereich alle Agenten
  domainRetryAt = Date.now() + 30_000;
  try {
    const items = todo.map((t) => ({ id: t.id, title: t.title, description: t.description, acceptanceCriteria: t.acceptanceCriteria, domain: [] }));
    // false: kein Agent verfügbar, in 30 s erneut prüfen; sonst (Erfolg oder Fehlschlag) erst nach emptyDomainRetryMinutes wieder
    if ((await deriveDomains(items)) !== false) domainRetryAt = Date.now() + (Number(config.source?.emptyDomainRetryMinutes) || 10) * 60_000;
    let set = 0;
    for (const it of items) {
      const task = taskById(it.id);
      if (!task || !it.domain.length || !hasNoDomain(task)) continue;
      task.domain = applyDomainRules(it.domain, config.importDomainRules, repoRoot);
      addNote(task, `Arbeitsbereich abgeleitet: ${task.domain.join(', ')}`);
      set += 1;
    }
    if (set) { save(); wake(); }
  } catch (err) { log(`Arbeitsbereiche nachholen fehlgeschlagen: ${err.message}`); }
  finally { domainRetryBusy = false; }
}

async function tryRestImport({ keys, jql }) {
  const auth = config.source ? loadJiraAuth({ config, repoRoot }) : null;
  if (!auth) {
    if (importMode() === 'rest') throw new Error('Import per REST nicht möglich: Jira-Zugang (jiraBaseUrl, source.jiraEmail, Token) fehlt.');
    return null;
  }
  try {
    log(`Import per REST: ${jql ? `JQL "${jql}"` : keys.join(', ')}`);
    const items = await importViaRest(new JiraClient({ ...auth, timeoutMs: (config.source.requestTimeoutSeconds || 45) * 1000 }), { keys, jql, repoRoot, config });
    await deriveDomains(items);
    return items;
  } catch (err) {
    if (importMode() === 'rest') throw err;
    log(`Import per REST fehlgeschlagen (${err.message}); Rückfall auf Agent-Import.`);
    return null;
  }
}

async function importTasks({ keys = [], jql = null, file = null, force = false }) {
  if (!file) ({ keys, jql } = normalizeSource({ keys, jql }));
  // Local IDs never go through the external ticket source, including mixed work orders.
  const localIds = !file && !jql ? keys.filter((id) => taskById(id) && !KEY_RE.test(id)) : [];
  keys = keys.filter((id) => !localIds.includes(id));
  if (localIds.length && !keys.length) return localIds;
  // Gerade erst importiert? Dann den Agenten-Import (~1 min) überspringen.
  const sourceKey = file ? null : jql ? `jql:${jql}` : `keys:${[...keys].sort().join(',')}`;
  if (!file && !jql && !force && keys.length && keys.every((k) => taskById(k))) {
    log(`Import übersprungen: ${keys.join(', ')} bereits bekannt (--reimport erzwingt neuen Import).`);
    return [...localIds, ...keys];
  }
  const cached = sourceKey && state.imports?.[sourceKey];
  if (cached && !force && Date.now() - cached.at < config.reimportMinutes * 60_000) {
    log(`Import übersprungen: vor ${Math.round((Date.now() - cached.at) / 60_000)} min bereits importiert (--reimport erzwingt neuen Import).`);
    return [...localIds, ...cached.ids];
  }
  let items;
  if (file) {
    items = readJson(path.resolve(file));
  } else if (importMode() !== 'agent' && (items = await tryRestImport({ keys, jql })) ) {
    // Import per REST: ohne Agent und ohne Tokens.
  } else {
    const agent = Object.keys(config.agents).find((n) => isAvailable(n));
    if (!agent) throw new Error('Kein Agent verfügbar.');
    const out = path.join(runtimeDir, `import-${Date.now()}.json`);
    log(`Import über ${agent}: ${jql ? `JQL "${jql}"` : keys.join(', ')}`);
    const run = new AgentRun({
    pushSteps: config.pushSteps,
      name: agent, agentCfg: agentCfgFor(agent), cwd: repoRoot, prompt: importPrompt({ keys, jql }, out, config),
      logFile: path.join(runtimeDir, 'logs', `import-${agent}-${Date.now()}.jsonl`), maxRunMinutes: 30,
      extraArgs: config.agents[agent].bySize?.M?.args || [], // Standard-Werkzeugliste ohne Unter-Agents
    });
    const outcome = await run.start();
    if (outcome.outage) block(agent, outcome.resetsAt || Date.now() + config.fallbackBackoffMinutes * 60_000, 'Outage beim Import');
    if (!fs.existsSync(out)) throw new Error(`Import fehlgeschlagen: ${outcome.error || 'keine Datei erzeugt'}`);
    items = readJson(out);
  }
  let added = 0, updated = 0;
  for (const it of items) {
    const existing = taskById(it.id);
    const fields = {
      title: it.title, epic: it.epic, description: it.description, acceptanceCriteria: it.acceptanceCriteria || [],
      domain: it.domain?.length ? applyDomainRules(it.domain, config.importDomainRules, repoRoot) : [''], dependsOn: it.dependsOn || [], preferredAgent: it.preferredAgent || null,
      jiraSize: jiraSizeValue(it.jiraSize),
      resources: it.resources || [], size: ['S', 'M', 'L'].includes(it.size) ? it.size : 'M',
    };
    // Die Jira-Größe ist maßgeblich; die Schätzung des Agenten bleibt nur als Hinweis (sizeEstimate).
    const jiraMapped = schedulerSizeFromJira(fields.jiraSize);
    if (jiraMapped) {
      if (jiraMapped !== fields.size) log(`Größe ${it.id}: Jira ${fields.jiraSize} → ${jiraMapped} (Agent schätzte ${fields.size}).`);
      fields.sizeEstimate = fields.size;
      fields.size = jiraMapped;
    }
    if (existing) {
      existing.jiraSize = fields.jiraSize;
      if (['ready', 'blocked'].includes(existing.status)) {
        if (existing.agentPinned) fields.preferredAgent = existing.preferredAgent;
        Object.assign(existing, fields);
        if (hasStoppedLabel(it.labels, brand) || it.labels?.includes(config.source.stoppedLabel)) existing.status = 'stopped';
        updated++;
      }
    } else {
      state.tasks.push({ id: it.id, type: 'impl', branch: `task/${it.id}`, status: hasStoppedLabel(it.labels, brand) || it.labels?.includes(config.source.stoppedLabel) ? 'stopped' : 'ready', ...fields });
      added++;
    }
  }
  const ids = items.map((it) => it.id);
  if (sourceKey) (state.imports ||= {})[sourceKey] = { at: Date.now(), ids };
  save();
  log(`Import: ${added} Aufgaben neu, ${updated} aktualisiert.`);
  return [...localIds, ...ids];
}

// Gemeinsame Optionen von import/work: Ticket-Keys, --jql "<JQL>" oder --file <json>
function parseSource(args) {
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const jql = opt('--jql');
  const file = opt('--file');
  const keys = args.filter((a, i) => !a.startsWith('--') && !['--jql', '--file'].includes(args[i - 1]));
  if (!jql && !file && !keys.length) throw new Error('Ticket-Keys, --jql "<JQL>" oder --file <json> angeben.');
  return { keys, jql, file, force: args.includes('--reimport') };
}

async function cmdImport(args) {
  // Ein ausdrücklicher Import holt immer frisch aus Jira.
  const source = { ...parseSource(args), force: true };
  if (source.file) source.file = path.resolve(source.file);
  console.log(await sendOrApply('import', [source]));
}

// run: arbeitet alles im State ab und läuft dauerhaft (oder bis leer mit --exit-when-idle).
// work: importiert die angegebenen Tickets und arbeitet NUR diese ab, bis alle
// fertig sind – über Outages hinweg und inklusive Warten auf deine Antworten.
// Läuft die Web-Oberfläche, bleibt ardai nach dem letzten Auftrag aktiv und zeigt weiter die Statusseite.
let uiHandle = null;
let idleAnnounced = false;
function finishOrStayIdle(message) {
  if (!uiHandle) { log(message); process.exit(0); }
  if (idleAnnounced) return;
  idleAnnounced = true;
  log(`${message} Statusseite bleibt erreichbar (Strg+C beendet ${brand.name}).`);
}

async function cmdRun(args, { source = null } = {}) {
  if (reloadContext?.runner) source = reloadContext.source;
  const other = runnerAlive();
  if (other) { console.error(`Orchestrator läuft bereits (PID ${other}).`); process.exit(1); }
  const startupStarted = performance.now();
  startDiagnostics();
  log('Start: Laufzeit und Worktrees vorbereiten …');
  isRunner = true;
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.writeFileSync(lockFile, String(process.pid));
  const cleanup = () => { usageStore.flush(); try { fs.rmSync(lockFile); } catch { /* egal */ } };
  process.on('exit', cleanup);
  backfillUsage();
  const onSignal = () => { log(`Beende (laufende Agenten laufen weiter; "${brand.cli} stop" beendet sie, ein Neustart setzt sie fort)`); process.exit(0); };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  // Nach einem Neustart des Orchestrators sind vorher laufende Aufgaben verwaist:
  // noch lebende Agenten beenden, die Aufgabe wird per Resume fortgesetzt.
  for (const task of running()) {
    if (isAlive(task.pid)) killTree(task.pid);
    task.status = 'interrupted';
    task.lastAgent = task.assignedAgent;
    task.assignedAgent = null;
    task.pid = null;
    addNote(task, 'Orchestrator wurde neu gestartet');
  }
  for (const task of state.tasks.filter((t) => t.status === 'interrupted' && t.lastAgent)) {
    const wt = git.worktreePath(task.lastAgent);
    if (fs.existsSync(wt) && git.currentBranch(wt) === task.branch) {
      git.autosaveAndRelease(wt, task.branch, 'Neustart');
    }
  }
  for (const a of Object.values(state.agents)) Object.assign(a, { runningTask: null, pid: null });
  git.ensureIntegrationBranch();
  for (const [name, cfg] of Object.entries(config.agents)) if (agentEnabled(config.agents, state, name)) git.ensureWorktree(name);
  log(`Start: Worktrees nach ${((performance.now() - startupStarted) / 1000).toFixed(1)} s bereit. Statusdaten auswerten …`);
  const reportStarted = performance.now();
  save();
  log(`Start: Statusdaten in ${((performance.now() - reportStarted) / 1000).toFixed(1)} s ausgewertet.`);

  if (!args.includes('--no-ui') && config.ui?.enabled !== false) {
    // Läuft für dieses Projekt schon eine Oberfläche (serve), keine zweite auf einem anderen Port starten.
    const existing = config.ui?.reuseExisting ? runningUiEndpoint() : null;
    if (existing) log(`Oberfläche läuft bereits (PID ${existing.pid}): ${existing.url}`);
    else uiHandle = await startUi({ open: args.includes('--open') });
  }

  // Import für work: bei Outage aller Agenten warten statt abbrechen.
  let lastImport = 0;
  const reimport = async () => {
    try {
      const ids = await importTasks(source);
      scope ||= new Set();
      for (const id of ids) scope.add(id);
      lastImport = Date.now();
      return true;
    } catch (err) {
      log(`Import nicht möglich (${err.message.split('\n')[0]}), neuer Versuch im nächsten Takt.`);
      return false;
    }
  };
  if (reloadContext?.runner) {
    scope = reloadContext.scope === null ? null : new Set(reloadContext.scope);
    lastImport = Date.now();
  } else if (source) {
    scope = new Set();
    while (!(await reimport())) await new Promise((r) => setTimeout(r, config.tickSeconds * 1000));
    if (!scope.size && !state.tasks.some((t) => t.status === 'interrupted')) { log('Keine Aufgaben gefunden.'); process.exit(0); }
    log(`Auftrag: ${[...scope].join(', ')}`);
  }
  if (scope) for (const task of state.tasks) if (task.status === 'interrupted') scope.add(task.id);
  log(`Orchestrator gestartet. Live-Bericht: ${link(reportFile)} · Startdauer ${((performance.now() - startupStarted) / 1000).toFixed(1)} s`);

  // Steuerbefehle (CLI/Web) sofort aufgreifen statt erst beim nächsten Takt.
  setInterval(() => {
    if (!fs.existsSync(inboxFile)) return;
    wake();
    processInbox({ only: INSTANT_COMMANDS }).catch((err) => log('Inbox:', err.message));
  }, 1000).unref();

  // Wochenlimits und Kontingente brauchen Verbrauchsdaten: vor dem ersten Takt laden (höchstens 30 s), damit nach einem Neustart
  // keine Aufgabe auf einem Agent startet, der über seinem Limit liegt.
  await Promise.race([Promise.all([reportStatistics.fresh(), usageProbe.refresh()]).catch(() => {}), new Promise((resolve) => setTimeout(resolve, 30_000))]);
  const exitWhenIdle = args.includes('--exit-when-idle');
  let lastWaitingLog = 0;
  for (;;) {
    try {
    await processInbox();
    if (shutdownRequested) reloadRequested = false;
    if (reloadRequested) {
      // Drain current work; no new agents, imports or source actions until handoff.
      // Auch Refinement-Agenten (Chat, Entwurf, Verfeinerung, Review) laufen in diesem Prozess und gingen sonst verloren.
      if (!activeRuns.size && !sourceQueue.size && !flushing && !activeJobCount()) {
        try {
          save();
          const restart = await prepareUiReload({ runner: true, source, scope: scope ? [...scope] : null });
          restart();
          await new Promise((resolve) => setTimeout(resolve, 1000));
        } catch (err) {
          reloadRequested = false;
          log(t('reload.failed'), err.message);
        }
      }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1000);
        wake = () => { clearTimeout(timer); resolve(); };
      });
      continue;
    }
    processSourceActions().catch((err) => log('Ticket-Aktualisierung:', err.message)); // läuft nebenher
    followTick().catch((err) => log('Übernahme:', err.message)); // fortlaufende Übernahme, falls aktiv

    if (shutdownRequested) {
      if (activeRuns.size === 0) {
        await flushSourceActions();
        save();
        log(`${brand.name} beendet.`);
        process.exit(0);
      }
    } else {
      // Bei JQL-Aufträgen regelmäßig neu abfragen, damit später gelabelte Tickets dazukommen.
      if (source?.jql && Date.now() - lastImport > config.reimportMinutes * 60_000 && !activeRuns.size) await reimport();
      for (const task of state.tasks) if (task.status === 'blocked' && depsDone(task)) task.status = 'ready';
      ensurePhaseTests();
      refreshArchive();
      checkpointRunning();
      enforceBudgets();
      enforceFreshSessions();
      enforceQuota();
      resumeEmbeddings();
      retryEmptyDomains();
      // Geplante Übergabe: nichts Neues mehr starten, übertragen sobald kein Agent mehr läuft.
      if (state.transfer) {
        if (transferDue(state, { running: activeRuns.size })) await performTransfer();
      } else if (state.cloudPaused) {
        // Pausiert (Zentrale oder lokal): Laufendes wird beendet, nichts Neues gestartet.
      } else {
        for (const agent of Object.keys(config.agents)) {
          if (domainRetryBusy) break; // Bereiche werden gerade abgeleitet: erst danach starten, damit keine Aufgabe ohne Bereich alle sperrt
          if (activeRuns.has(agent) || !isAvailable(agent)) continue;
          const task = selectTask(agent);
          if (task) await startTask(agent, task);
        }
      }
    }
    save();

    const mine = state.tasks.filter(inScope);
    if (activeRuns.size) idleAnnounced = false;
    if (source && !shutdownRequested && activeRuns.size === 0 && !idleAnnounced && mine.every((x) => [DONE, 'stopped'].includes(x.status))) {
      await flushSourceActions();
      await writeResultsSnapshot();
      finishOrStayIdle(`Auftrag beendet: ${mine.filter((x) => x.status === DONE).length} fertig und in ${config.integrationBranch}, ${mine.filter((x) => x.status === 'stopped').length} gestoppt.`);
    }
    if (exitWhenIdle && activeRuns.size === 0 && !state.transfer && !mine.some((x) => RUNNABLE.has(x.status))) {
      await flushSourceActions();
      log('Nichts mehr zu tun.');
      process.exit(0);
    }
    const stall = activeRuns.size === 0 ? stallInfo(state.tasks, state.questions) : null;
    if (stall && Date.now() - lastWaitingLog > 30 * 60_000) {
      log(`${describeStall(stall)} Warte auf deine Antworten, siehe "${brand.cli} status" bzw. ${link(reportFile)}`);
      lastWaitingLog = Date.now();
    }
    await notifyStall(stall);
    } catch (err) {
      // Ein Fehler in einem Takt darf ardai nicht beenden (unbeaufsichtigter Betrieb).
      log.error(`Fehler im Takt, ${brand.name} läuft weiter:`, err);
    }
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, config.tickSeconds * 1000);
      wake = () => { clearTimeout(timer); resolve(); };
    });
  }
}

// Sichert den Stand laufender Aufgaben unter refs/ardai/wip/<Aufgabe>; Fehler dürfen den Takt nie stören.
const lastCheckpoint = new Map();
function checkpointRunning() {
  const minutes = Number(config.checkpointMinutes);
  if (!(minutes > 0)) return;
  // Von der Zentrale zugeteilte Aufgaben sichern häufiger (pushMinSeconds): ein anderer Worker kann sie übernehmen, das Verlustfenster ist dieses Intervall.
  const claimed = new Set(cloudClaims.list().map((c) => c.key));
  const fast = Math.min(minutes, Math.max(30, Number(config.pushMinSeconds) || 120) / 60);
  for (const task of running()) {
    if (Date.now() - (lastCheckpoint.get(task.id) || 0) < (claimed.has(task.id) ? fast : minutes) * 60_000) continue;
    lastCheckpoint.set(task.id, Date.now());
    try {
      const commit = git.checkpoint(git.worktreePath(task.assignedAgent), task.id);
      if (commit) log(`${task.id}: Checkpoint ${commit.slice(0, 8)} unter refs/ardai/wip/${task.id}`);
    } catch (err) {
      log(`${task.id}: Checkpoint fehlgeschlagen (${err.message.split('\n')[0]})`);
    }
  }
}

async function cmdWork(args) {
  const source = parseSource(args);
  if (!source.file) Object.assign(source, normalizeSource(source));
  // Läuft bereits ein ardai, den Auftrag an ihn übergeben statt abzubrechen.
  if (runnerAlive()) {
    const job = source.file ? { ...source, file: path.resolve(source.file) } : source;
    fs.appendFileSync(inboxFile, JSON.stringify({ cmd: 'work', args: [job] }) + '\n');
    console.log(t('work.queued', { source: describeSource(job) }));
    return;
  }
  await cmdRun(args, { source });
}

// ---------------------------------------------------------------- Web-Oberfläche

function uiHtml(token, fragmentOnly) {
  if (!isRunner) {
    reloadState();
    if (!runnerAlive() && refreshArchive()) save();
  }
  return buildReportHtml(state, { ...reportData(), activity: liveActivity(), ui: { t, token, lazy: true, runnerAlive: isRunner || Boolean(runnerAlive()), reloadRequested, instance: String(process.pid) }, fragmentOnly });
}

function prepareUiReload(context = {}) {
  fs.mkdirSync(runtimeDir, { recursive: true });
  // Abgekoppelt gestartet (--detach): die Ausgabe des Nachfolgers gehört weiter in <cmd>.log, nicht in reload.log.
  const detachedLog = DETACHABLE.includes(cmd) ? ownDetachedLog(runtimeDir, cmd) : null;
  return prepareReload({
    script: fileURLToPath(import.meta.url), args: [cmd, ...args.filter((arg) => arg !== '--open'), ...(cmd === 'serve' ? ['--no-open'] : [])],
    cwd: process.cwd(), logFile: detachedLog || path.join(runtimeDir, 'reload.log'),
    context: { ...context, detached: Boolean(detachedLog), port: uiPort, configuredPort: uiEnvironment(config.ui).port },
    onError: (err) => { reloadRequested = false; log(t('reload.failed'), err.message); },
  });
}

// Stable address: the token is created once and kept in the runtime directory, so bookmarks survive restarts.
function uiToken() {
  if (process.env.ARDAI_UI_TOKEN) {
    if (!/^[A-Za-z0-9_-]{20,}$/.test(process.env.ARDAI_UI_TOKEN)) throw new Error('ARDAI_UI_TOKEN: expected at least 20 URL-safe characters');
    return process.env.ARDAI_UI_TOKEN;
  }
  const file = path.join(runtimeDir, 'ui-token');
  try {
    const stored = fs.readFileSync(file, 'utf8').trim();
    if (/^[A-Za-z0-9_-]{20,}$/.test(stored)) return stored;
  } catch { /* first start */ }
  const fresh = crypto.randomBytes(18).toString('base64url');
  try { fs.mkdirSync(runtimeDir, { recursive: true }); fs.writeFileSync(file, `${fresh}
`, { mode: 0o600 }); } catch { /* per-start token */ }
  return fresh;
}

// Endpunkt einer bereits laufenden Oberfläche dieses Projekts (anderer lebender Prozess), sonst null.
function runningUiEndpoint() {
  try {
    const endpoint = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'ui-endpoint.json'), 'utf8'));
    if (endpoint?.projectId === project.projectId && Number.isSafeInteger(endpoint.pid) && endpoint.pid !== process.pid && isAlive(endpoint.pid)) return endpoint;
  } catch { /* keine Oberfläche */ }
  return null;
}

const PACKAGE_VERSION = (() => { try { return JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version; } catch { return ''; } })();
function startDiagnostics() {
  installProcessDiagnostics({ name: brand.name, version: PACKAGE_VERSION, describe: () => { const running = state?.tasks?.filter((x) => x.status === 'running').length; return running === undefined ? '' : `laufende Aufgaben ${running}`; } });
}

async function startUi({ open = false } = {}) {
  startDiagnostics();
  const uiSettings = uiEnvironment(config.ui);
  if (args.includes('--lan')) uiSettings.host = '0.0.0.0';
  const uiTokenValue = uiToken();
  log(envFileUsed ? `Einstellungen aus ${envFileUsed}` : 'Keine .ardai.env/.env gefunden: nur Umgebungsvariablen und Standardwerte.');
  // Anmeldung nur bei konfiguriertem Admin-Passwort/OIDC; unvollständige Angaben brechen den Start ab.
  const auth = createAuth({ env: process.env, key: crypto.createHmac('sha256', uiTokenValue).update('ardai-session-v1').digest(), log, brand, language: config.language });
  if (auth) log(`Anmeldung aktiv: ${[auth.config.adminPassword && 'lokaler Admin', auth.oidc && `OIDC (${auth.config.oidc.issuer}, Gruppe ${auth.config.oidc.group})`].filter(Boolean).join(' + ')}`);
  const mcp = createMcpServer();
  if (mcp) log('MCP aktiv: POST /mcp (Bearer-Token ARDAI_API_TOKEN)');
  cloudLink.start();
  setInterval(() => { cloudPullTick(); }, 15_000).unref();
  setInterval(cloudWatch, 5000).unref();
  setInterval(recheckMergeBlocked, 120_000).unref();
  const ui = await startServer({
    ...uiSettings,
    auth,
    mcp,
    reportsDir: config.quality?.summaryFile ? path.dirname(path.resolve(repoRoot, config.quality.summaryFile)) : null,
    port: reloadContext?.configuredPort === uiSettings.port && reloadContext.port ? reloadContext.port : uiSettings.port,
    token: uiTokenValue,
    t,
    log,
    page: (token) => uiHtml(token, false),
    pages: { '/projects': (token) => buildProjectsHtml({ token, brand, language: config.language, projectRoot: repoRoot, projectName: cloudProjectName(), extraPackages: String(process.env.ARDAI_APT_PACKAGES || '').trim() }), '/cloud': (token) => buildCloudHtml({ token, brand, language: config.language, projectRoot: repoRoot, projectName: cloudProjectName() }) },
    agents: (token) => buildAgentsHtml({ token, brand, language: config.language, projectRoot: repoRoot, projectName: projectList().find((p) => p.id === project.projectId)?.name || path.basename(repoRoot) }),
    instances: (token) => buildInstancesHtml({ token, brand, language: config.language, projectRoot: repoRoot, projectName: projectList().find((p) => p.id === project.projectId)?.name || path.basename(repoRoot) }),
    chatVisible,
    chat: (token) => buildChatHtml({ token, brand, language: config.language, projectRoot: repoRoot, projectName: projectList().find((p) => p.id === project.projectId)?.name || path.basename(repoRoot) }),
    settings: (token) => buildSettingsHtml({ token, brand, language: config.language, projectRoot: repoRoot, projectName: projectList().find((p) => p.id === project.projectId)?.name || path.basename(repoRoot) }),
    requirements: (token) => buildRequirementsHtml({ token, brand, language: config.language, projectRoot: repoRoot, projectName: projectList().find((p) => p.id === project.projectId)?.name || path.basename(repoRoot) }),
    help: (token) => buildHelpHtml({ token, brand, language: config.language, projectRoot: repoRoot, projectName: projectList().find((p) => p.id === project.projectId)?.name || path.basename(repoRoot) }),
    fragment: (token) => uiHtml(token, true),
    getData: async (action, params) => {
      if (action === 'usage') {
        const fresh = await reportStatistics.fresh();
        if (fresh.error) throw new Error('Verbrauchsdaten derzeit nicht verfügbar.');
        return usageSeries(historyFile, params.get('range') || 'day');
      }
      if (action === 'chat') {
        const current = await chatPlan();
        return { ...chat.state(params.get('cid') || ''), available: current.available, reason: current.reason, model: current.model };
      }
      if (action === 'cloud') return { ...cloudLink.snapshot(), claims: cloudClaims.list(), paused: cloudState().cloudPaused === true, project: { name: cloudProjectName(), link: readLink(runtimeDir), has: (await cloudExport()).has } };
      if (action === 'projects-config') {
        const own = localProjectEntries();
        return { base: path.dirname(repoRoot), projects: own.map((p) => ({ id: p.id, name: p.name, root: p.root, current: p.id === project.projectId, registered: projectList().some((r) => r.id === p.id) })) };
      }
      if (action === 'project-settings') {
        const entry = localProjectEntries().find((p) => p.id === params.get('id'));
        if (!entry) throw new Error('Projekt unbekannt.');
        const settings = await readProjectSettings(entry.root, { inheritedEnv: entry.id === project.projectId ? process.env : null });
        return { ...settings, id: entry.id, name: entry.name, current: entry.id === project.projectId, cloud: readLink(entry.runtimeDir) };
      }
      if (action === 'cloud-projects') {
        const { projects } = await cloudLink.request('/cloud/v1/projects/list', {});
        const local = cloudLocalProjects(); const base = path.dirname(repoRoot);
        return { projects: projects.map((p) => ({ ...p, local: local.get(p.id) || null, suggestedDir: path.join(base, slugOf(p.name)) })) };
      }
      if (action === 'agent-login') { if (params.get('refresh') === '1') { await agentLogin.refresh(); await usageProbe.refresh(); } return agentLogin.snapshot(); }
      if (action === 'ollama') return describeOllama({ config, settings: readSettings(runtimeDir), probe: ollamaProbe, refresh: params.get('refresh') === '1' });
      if (action === 'usage-stats') { backfillUsage(); usageStore.flush(); return summarizeUsage(usageStore.read()); }
      if (action === 'drafts') return draftOverview();
      if (action === 'instances') return instancesOverview({ refresh: params.get('refresh') === '1' });
      return { id: projectIdentity(repoRoot), name: path.basename(repoRoot) };
    },
    onAction: uiAction = async (action, body) => {
      if (action === 'cloud-connect') {
        if (body.refresh === true) { await cloudLink.refresh(); return 'Gemeldet.'; }
        await cloudLink.connect({ url: body.url, code: body.code });
        return 'Mit der Zentrale verbunden.';
      }
      if (action === 'cloud-project-send') {
        const sent = await sendProject({ link: cloudLink, runtimeDir, name: cloudProjectName(), collected: await cloudExport(), password: body.password, includeSecrets: body.includeSecrets !== false });
        log.info(`Projekt ${sent.name} an die Zentrale gesendet: Revision ${sent.revision}${sent.secretsSent ? ', mit Zugangsdaten' : ''}`);
        return sent.changed ? `Gesendet: Revision ${sent.revision}${sent.secretsSent ? ' (mit Zugangsdaten)' : ''}.` : 'Keine Änderung: die Zentrale hat diesen Stand schon.';
      }
      if (action === 'cloud-project-import') {
        const dir = String(body.dir || '').trim();
        if (!dir) throw new Error('Zielordner angeben.');
        const done = await importProject({ link: cloudLink, id: String(body.id || ''), password: body.password, targetDir: path.resolve(path.dirname(repoRoot), dir),
          askpassScript: fileURLToPath(new URL('./docker/git-askpass.mjs', import.meta.url)), register: (root, name) => addProject(root, name), log: (message) => log.info(message) });
        return `${done.name} importiert nach ${done.root}. Es erscheint in der Projektliste und lässt sich dort öffnen.`;
      }
      if (action === 'cloud-project-update') {
        const local = cloudLocalProjects().get(String(body.id || ''));
        if (!local) throw new Error('Dieses Projekt ist hier nicht eingerichtet.');
        const entry = localProjectEntries().find((p) => p.root === local.root);
        const done = await updateProject({ link: cloudLink, id: String(body.id), root: entry.root, runtimeDir: entry.runtimeDir, log: (m) => log.info(m) });
        return `Auf Revision ${done.revision} aktualisiert${entry.id === project.projectId ? ' (wirkt nach „Neu laden“)' : ''}.`;
      }
      if (action === 'project-settings-save') {
        const entry = localProjectEntries().find((p) => p.id === String(body.id || ''));
        if (!entry) throw new Error('Projekt unbekannt.');
        const done = await saveProjectSettings(entry.root, { name: entry.name, remote: body.remote, baseBranch: body.baseBranch, integrationBranch: body.integrationBranch, tracker: body.tracker, agents: body.agents, setup: body.setup, credentials: body.credentials },
          { askpassScript: fileURLToPath(new URL('./docker/git-askpass.mjs', import.meta.url)) });
        log.info(`Projekt ${entry.name}: Einstellungen gespeichert${done.credentialsWritten.length ? ` (Zugangsdaten: ${done.credentialsWritten.join(', ')})` : ''}`);
        return `Gespeichert.${entry.id === project.projectId ? ' Änderungen wirken nach „Neu laden“ oder einem Neustart.' : ' Wirkt beim nächsten Öffnen des Projekts.'}`;
      }
      if (action === 'project-create') {
        const name = String(body.name || '').trim(); if (!name) throw new Error('Projektname angeben.');
        const dir = String(body.dir || '').trim(); if (!dir) throw new Error('Zielordner angeben.');
        const done = await provisionProject({ name, remote: body.remote, credentials: body.credentials || {}, targetDir: path.resolve(path.dirname(repoRoot), dir),
          askpassScript: fileURLToPath(new URL('./docker/git-askpass.mjs', import.meta.url)), register: (root, n) => addProject(root, n), log: (m) => log.info(m) });
        return `${done.name} angelegt in ${done.root}.`;
      }
      if (action === 'project-register') {
        const added = addProject(path.resolve(path.dirname(repoRoot), String(body.root || '').trim()), String(body.name || '').trim());
        return `${added.name} eingetragen.`;
      }
      if (action === 'project-unregister') {
        if (String(body.id) === project.projectId) throw new Error('Das geöffnete Projekt lässt sich hier nicht entfernen.');
        removeProject(String(body.id));
        return 'Aus der Projektliste entfernt (Dateien bleiben).';
      }
      if (action === 'cloud-pull') { cloudLink.setPull(body.enabled === true); log.info(`Tickets aus der Warteschlange ziehen: ${body.enabled === true ? 'an' : 'aus'}`); return body.enabled === true ? 'Dieser Worker zieht jetzt Tickets aus der Warteschlange der Zentrale.' : 'Dieser Worker zieht keine Tickets mehr.'; }
      if (action === 'cloud-resume') return sendOrApply('cloud-pause', [false]);
      if (action === 'cloud-disconnect') { await cloudLink.disconnect(); return 'Verbindung getrennt.'; }
      if (action === 'agent-login-start') { agentLogin.start(String(body.kind)); return 'Anmeldung gestartet.'; }
      if (action === 'agent-login-code') { agentLogin.submit(String(body.kind), body.code); return 'Code gesendet.'; }
      if (action === 'agent-login-cancel') { agentLogin.cancel(String(body.kind)); return 'Abgebrochen.'; }
      if (action === 'chat-send') return chat.send(body.cid, body.text) && 'Gesendet.';
      if (action === 'chat-confirm') { await chat.confirm(body.cid, String(body.id), body.approve === true); return body.approve === true ? 'Ausgeführt.' : 'Verworfen.'; }
      if (action === 'chat-reset') { chat.reset(body.cid); return 'Zurückgesetzt.'; }
      if (action === 'draft') {
        if (!Array.isArray(body.args) || body.args.some((a) => typeof a !== 'string')) throw new Error('args: Liste von Zeichenketten erwartet.');
        return runDraft(body.args);
      }
      if (action === 'ollama-settings') {
        const next = sanitizeSettings(body);
        const current = readSettings(runtimeDir);
        writeSettings(runtimeDir, { ...current, ...next, tasks: { ...(current.tasks || {}), ...(next.tasks || {}) } });
        triageKey = ''; // neue Einstellungen gelten für die nächste Frage
        applyEmbeddingEnv();
        return 'Ollama-Einstellungen gespeichert.';
      }
      if (action === 'instance-probe') {
        const result = await refreshProbe(instanceById(String(body.id)).url);
        return { message: result.reachable ? `erreichbar: ${result.detail}` : `nicht erreichbar: ${result.detail}`, data: result };
      }
      if (action === 'instance-add') {
        try { new URL(String(body.url)); } catch { throw new Error('Adresse ist keine gültige URL (z. B. https://host/ardai oder http://192.168.1.5:4711).'); }
        // Verbindungstest: antwortet dort ardai? (Ohne Token genügt das.) Mit force trotzdem eintragen, z. B. für ein ausgeschaltetes Gerät.
        if (body.force !== true) {
          const probe = await probeInstance(String(body.url));
          if (!probe.reachable) throw new Error(`Nicht erreichbar: ${probe.detail}.`);
        }
        changeInstances((list) => withInstance(list, body), `ardai: Instanz ${String(body.name).slice(0, 80)} eintragen`);
        return `Instanz eingetragen und nach ${config.remote}/${instancesBranch()} gepusht.`;
      }
      if (action === 'instance-remove') {
        changeInstances((list) => withoutInstance(list, String(body.id)), `ardai: Instanz ${String(body.id).slice(0, 40)} entfernen`);
        return `Instanz entfernt und nach ${config.remote}/${instancesBranch()} gepusht.`;
      }
      if (action === 'transfer-peek') return { message: 'ok', data: await peekRemote(String(body.from)) };
      if (action === 'pull-cancel') return cancelFollow();
      if (action === 'instance-token') { setPeerToken(peerTokensFile(), instanceById(String(body.id)).url, body.token); return 'Token gespeichert.'; }
      if (action === 'transfer-schedule') {
        const peer = instanceById(String(body.to));
        if (!peerToken(peerTokensFile(), peer.url)) throw new Error(`Für ${peer.name} ist noch kein Token hinterlegt.`);
        return sendOrApply('transfer-schedule', [peer.id]);
      }
      if (action === 'transfer-cancel') return sendOrApply('transfer-cancel', []);
      if (action === 'transfer-pull') {
        const mode = ['now', 'stop', 'follow'].includes(body.mode) ? body.mode : 'now';
        const result = await pullFrom(String(body.from), { mode });
        if (result.follow) return result.summary;
        return `Übernommen:
${result.summary}${result.remoteReleased.length ? `
Gegenstelle gesperrt: ${result.remoteReleased.join(', ')}` : ''}`;
      }
      if (action === 'project-open') {
        return { message: 'Projekt wird geöffnet.', url: await openProject(body.id, { host: uiSettings.host }) };
      }
      if (action === 'runner-start') return (isRunner || runnerAlive()) ? 'Der Runner läuft bereits.' : spawnRunner();
      if (reloadRequested && action === 'reload') throw new Error(t('reload.waiting'));
      if (action === 'reload') {
        if (isRunner) {
          // Process this with the other runner commands, outside HTTP callbacks.
          return { message: t('reload.waiting'), afterResponse: () => {
            fs.appendFileSync(inboxFile, JSON.stringify({ cmd: 'reload', args: [] }) + '\n');
            wake();
          } };
        }
        if (activeJobCount()) throw new Error(`Ein Agent arbeitet gerade an einem Entwurf (${activeJobCount()} Auftrag/Aufträge). Neu laden, sobald er fertig ist.`);
        reloadRequested = true;
        try {
          const restart = await prepareUiReload();
          if (runnerAlive()) fs.appendFileSync(inboxFile, JSON.stringify({ cmd: 'reload', args: [] }) + '\n');
          return { message: t('reload.waiting'), afterResponse: restart, onCancel: () => { restart.cancel(); reloadRequested = false; } };
        } catch (err) { reloadRequested = false; throw err; }
      }
      if (['stop', 'retry', 'clean'].includes(action) && body.tasks !== undefined) {
        if (!Array.isArray(body.tasks) || !body.tasks.length || body.tasks.some((id) => typeof id !== 'string' || !id.trim())) throw new Error('Mindestens eine Aufgaben-ID angeben.');
        if (action === 'clean' && body.confirm !== 'CLEAN') throw new Error('Bestätigung fehlt.');
        return sendOrApply('bulk', [action, body.tasks]);
      }
      const args = action === 'answer'  ? [body.id, body.text] : action === 'phasetests-enabled' ? [body.enabled] : action === 'work' ? [body] : action === 'usage-reset' ? [body.family] : action === 'weekly-limit' ? [body.family, body.percent] : ['overage', 'agent-enabled'].includes(action) ? [body.agent, body.enabled] : action === 'archive' && body.tasks !== undefined ? body.tasks : action === 'retry' ? [body.task, '--force'] : action === 'start' ? [body.task, ...(body.withDeps ? ['--with-deps'] : [])] : action === 'triage-accept' ? [body.task, body.option] : [body.task]; // Klick in der Oberfläche = bewusste Entscheidung des Menschen
      if (action === 'usage-reset' && !Object.values(config.agents).some((a) => a.kind === body.family)) throw new Error('Unbekannte Agentenfamilie.');
      if (action === 'phasetests-enabled' && typeof body.enabled !== 'boolean') throw new Error('Ungültiger Schalterzustand.');
      if (action === 'agent-enabled' && (!Object.hasOwn(config.agents, body.agent) || typeof body.enabled !== 'boolean')) throw new Error('Ungültiger Agent oder Schalterzustand.');
      if (action === 'archive' && (!Array.isArray(args) || !args.length || args.some((id) => typeof id !== 'string' || !id.trim()))) throw new Error('Mindestens eine Aufgaben-ID angeben.');
      if (action === 'clean' && body.confirm !== body.task) throw new Error('Bestätigung fehlt.');
      if (isRunner || runnerAlive()) {
        if (action === 'work') normalizeSource(body); // Eingabe gleich prüfen, Fehler sofort zurückmelden
        const commandId = crypto.randomUUID();
        const startedAt = Date.now();
        fs.appendFileSync(inboxFile, JSON.stringify({ cmd: action, args, id: commandId }) + '\n');
        if (isRunner) {
          wake();
          if (INSTANT_COMMANDS.has(action)) await processInbox({ only: INSTANT_COMMANDS }); // gleich wirksam, die Seite lädt danach den neuen Stand
        } else {
          // Die Oberfläche läuft in einem eigenen Prozess: die Antwort erst senden, wenn der Runner den Befehl übernommen und den Stand
          // gespeichert hat. Sonst lädt die Seite sofort den alten Stand, Schalter springen zurück und man klickt mehrfach.
          await waitForCommand({ inboxFile, stateFile, id: commandId, startedAt, maxMs: INSTANT_COMMANDS.has(action) ? 4000 : 2500 });
        }
        return action === 'stop' ? t('stop.requested', { tasks: body.task || '*' }) : t('ui.accepted', { action });
      }
      reloadState();
      if (action !== 'work') return sendOrApply(action, args);
      return workCommand(body); // Explicit work starts a runner; it owns subsequent state writes.
    },
  });
  uiPort = ui.port;
  setInterval(() => { followTick().catch((err) => log('Übernahme:', err.message)); }, FOLLOW_POLL_MS).unref();
  fs.mkdirSync(runtimeDir, { recursive: true });
  writeJsonAtomic(path.join(runtimeDir, 'ui-endpoint.json'), { projectId: project.projectId, pid: process.pid, url: ui.url }, { mode: 0o600 });
  log(t('serve.url', { url: ui.url }));
  for (const url of ui.lanUrls) log(`LAN / VPN: ${url}`);
  if (open) openBrowser(ui.url, { onError: (error) => log('Browser:', error.message, ui.url) });
  return ui;
}

// ardai serve: nur die Web-Oberfläche (z. B. um neue Aufträge zu starten, wenn ardai gerade nicht läuft)
async function cmdServe(args) {
  fs.mkdirSync(runtimeDir, { recursive: true });
  await startUi({ open: !args.includes('--no-open') });
  log('Strg+C beendet die Web-Oberfläche.');
  if (autoRunnerEnabled()) { setTimeout(ensureRunner, 15_000).unref(); setInterval(ensureRunner, 30_000).unref(); }
  await new Promise(() => {}); // läuft, bis der Prozess beendet wird
}

// ---------------------------------------------------------------- Anforderungserfassung (Ticket-Entwürfe)
// Entwürfe liegen in eigenen Dateien, unabhängig vom Runner-State. Aufgaben werden frisch von der
// Platte gelesen, damit Konfliktprüfung und Agentenkontext aktuelle Domänen sehen.

const draftsPath = () => draftsDir(runtimeDir);
const currentTasks = () => (isRunner ? state : loadState(stateFile)).tasks;
const softDomains = () => config.scheduling?.softDomains || [];

// Wegwerf-Arbeitsbereich für die Refinement-Agenten: detached Worktree auf dem Integrationsstand.
// Er gehört nur dieser Funktion und wird vor jedem Lauf zurückgesetzt – Änderungen der Agenten gehen verloren.
function refineWorkspace() {
  const ref = [config.integrationBranch, config.baseBranch].find((r) => git.branchExists(`refs/heads/${r}`)) || 'HEAD';
  const wt = git.worktreePath('refine');
  if (!fs.existsSync(path.join(wt, '.git'))) {
    fs.mkdirSync(git.worktreeRoot, { recursive: true });
    git.git(repoRoot, ['worktree', 'add', '--detach', wt, ref]);
  } else {
    git.git(wt, ['checkout', '--detach', '--force', ref]);
    git.git(wt, ['clean', '-fdq']);
  }
  return wt;
}

function listBranches() {
  const r = git.git(repoRoot, ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'], { check: false });
  return r.code === 0 ? r.stdout.split(/\r?\n/).filter((b) => b && !b.endsWith('/HEAD')).slice(0, 80) : [];
}

// Wählt einen Agenten der Familie, ohne den State zu verändern (er gehört ggf. dem Runner).
function refineAgentName(family) {
  const fresh = isRunner ? state : loadState(stateFile);
  const now = Date.now();
  return Object.keys(config.agents).find((name) => {
    const blocked = fresh.agents?.[name]?.blockedUntil;
    return config.agents[name].kind === family && agentEnabled(config.agents, fresh, name) && !(blocked && new Date(blocked).getTime() > now);
  });
}

async function runRefineAgent({ family, prompt, label }) {
  const name = refineAgentName(family);
  if (!name) return { ok: false, error: `Kein verfügbarer ${family}-Agent (deaktiviert oder Kontingent erschöpft).` };
  const run = new AgentRun({
    name, agentCfg: agentCfgFor(name), cwd: refineWorkspace(), prompt, pushSteps: false, maxRunMinutes: 15,
    logFile: path.join(logDir, `refine-${name}-${label}-${Date.now()}.jsonl`),
    extraArgs: config.agents[name].bySize?.M?.args || [],
  });
  const outcome = await run.start();
  if (outcome.outage) return { ok: false, error: `${name}: Kontingent erschöpft${outcome.resetsAt ? ` bis ${new Date(outcome.resetsAt).toLocaleString('de-DE')}` : ''}.` };
  // Das Ergebnis liest der Aufrufer aus der Datei; fehlt sie, wird der Agentenfehler sichtbar.
  return { ok: true, error: outcome.error };
}

function refineDeps() {
  const hints = Object.entries(config.agents).filter(([, a]) => a.preferredDomains?.length).map(([n, a]) => `- ${n}: bevorzugt ${a.preferredDomains.join(', ')}`).join('\n');
  return { dir: draftsPath(), tasks: currentTasks, branches: listBranches, contextDocs: config.contextDocs || [], agentHints: hints, runAgent: runRefineAgent };
}

// Aufgabendatei an einen laufenden Runner geben oder einen starten (wie `work --file`).
async function queueFile(file) {
  const job = { keys: [], jql: null, file, force: false };
  if (isRunner || runnerAlive()) {
    fs.appendFileSync(inboxFile, JSON.stringify({ cmd: 'work', args: [job] }) + '\n');
    if (isRunner) wake();
    return t('work.queued', { source: path.basename(file) });
  }
  return workCommand(job);
}

function handoverDeps() {
  const auth = config.source ? loadJiraAuth({ config, repoRoot }) : null;
  const src = config.source || {};
  return {
    dir: draftsPath(), handoverDir: path.join(runtimeDir, 'handover'), queueFile, keyRe: KEY_RE,
    jira: auth ? new JiraClient({ ...auth, timeoutMs: (src.requestTimeoutSeconds || 45) * 1000 }) : null,
    jiraCfg: { projectKey: src.projectKey, storyType: src.storyType, subtaskType: src.subtaskType },
  };
}

// Liste für die Oberfläche: Entwürfe samt Lücken, Sofortfreigabe-Eignung und Auftragsstatus.
function draftOverview() {
  recoverOrphanedJobs(draftsPath());
  const tasks = currentTasks();
  return loadDrafts(draftsPath()).map((d) => ({ ...d, gaps: refinementGaps(d), fit: immediateEligibility(d, tasks, { softDomains: softDomains() }), jobActive: jobActive(d) }));
}

async function doHandover(ids, options) {
  const result = await handover(ids, handoverDeps(), options);
  return `${result.tasks.map((x) => `${x.draft} → ${x.task}${x.jira ? '' : ' (lokal, ohne Jira)'}`).join(', ')}: ${result.message}`;
}

// wait=true (CLI): Agentenaufträge abwarten und das Ergebnis ausgeben; sonst sofort zurückkehren (Web).
async function runDraft(a, { wait = false } = {}) {
  const [sub, ...rest] = a;
  const dir = draftsPath();
  recoverOrphanedJobs(dir); // unterbrochene Aufträge (Neustart) aufräumen, bevor etwas Neues beginnt
  if (sub === 'chat' || sub === 'run') {
    const kind = sub === 'chat' ? 'chat' : rest.shift();
    const [id, ...text] = rest;
    if (!id) throw new Error(`Aufruf: draft ${sub === 'chat' ? 'chat <ID> "<Nachricht>"' : 'run draft|refine|review|pipeline <ID>'}`);
    const job = startJob(kind, id, refineDeps(), { message: text.join(' ') });
    if (!wait) return kind === 'chat' ? 'Nachricht gesendet.' : 'Agent gestartet.';
    await job.done;
    const d = loadDraft(dir, id);
    return `${d.chat.filter((m) => m.role !== 'user').slice(-3).map((m) => m.text).join('\n\n')}\n\n[${d.id}: ${d.status}]`;
  }
  if (sub === 'handover') {
    const { positional, options } = parseDraftArgs(rest);
    const ids = options.epic ? bundleFor(loadDrafts(dir), options.epic).map((d) => d.id) : positional;
    if (!ids.length) throw new Error('Aufruf: draft handover <ID...> | --epic <Epic> [--local]');
    return doHandover(ids, { local: Boolean(options.local) });
  }
  const out = draftCommand(a, { dir, tasks: currentTasks(), softDomains: softDomains() });
  if (sub === 'release') {
    const d = loadDraft(dir, a[1]);
    if (d.status === 'ready' && d.release === 'immediate') {
      try { return `${out}\n${await doHandover([d.id], { local: a.includes('--local') })}`; }
      catch (error) { return `${out}\nÜbergabe fehlgeschlagen: ${error.message}\n("draft handover ${d.id}" wiederholt sie.)`; }
    }
  }
  return out;
}

// Zustand für den MCP-Server (und andere Fernabfragen): frisch von der Platte, ohne den State zu verändern.
// ---------------------------------------------------------------- Zustandsabgleich mit einer anderen Instanz
const remoteUrlOfRepo = () => git.git(repoRoot, ['remote', 'get-url', config.remote], { check: false }).stdout || null;
const freshState = () => (isRunner ? state : loadState(stateFile));

// Zustandspaket der eigenen Seite. Vorher klärt die Quelle für jede offene Aufgabe, ob es einen Branch gibt, und schiebt
// lokale Branches auf den Remote (ohne Force): so kommt die Arbeit an, und Aufgaben ganz ohne Branch (z. B. aus Jira als
// "gestoppt" importiert) blockieren die Übernahme nicht.
async function buildBundle({ partial = false, label = os.hostname() } = {}) {
  const current = freshState();
  await git.fetchAsync();
  const branches = {};
  for (const task of current.tasks) {
    if (!task.branch || task.archivedAt || !LOCKABLE.has(task.status)) continue;
    const local = git.branchExists(`refs/heads/${task.branch}`);
    if (local) git.git(repoRoot, ['push', config.remote, `${task.branch}:${task.branch}`], { check: false });
    branches[task.id] = local || git.branchExists(`refs/remotes/${config.remote}/${task.branch}`);
  }
  return exportBundle({ state: current, drafts: loadDrafts(draftsPath()), remoteUrl: remoteUrlOfRepo(), label, partial, branches });
}
const exportState = (options) => buildBundle(options);

// Abholung durch eine andere Instanz: hier nichts Neues mehr starten (Sperre ohne eigenes Senden).
async function pullBegin(requester) {
  const fresh = freshState();
  if (fresh.transfer) throw new Error(`Hier ist bereits eine Übergabe an ${fresh.transfer.to} aktiv.`);
  await sendOrApply('transfer-gate', [requester]);
  return { gated: true };
}
async function pullEnd() {
  await sendOrApply('transfer-cancel', []);
  return { gated: false };
}

// Alle laufenden Aufgaben beenden und warten (höchstens ~100 s), bis keine mehr läuft.
async function stopRunning() {
  const ids = freshState().tasks.filter((x) => x.status === 'running').map((x) => x.id);
  if (!ids.length) return { stopped: [], stillRunning: [] };
  await sendOrApply('stop-for-handover', [ids]);
  const deadline = Date.now() + 100_000;
  let left = ids;
  while (left.length && Date.now() < deadline) {
    await new Promise((resolve) => { setTimeout(resolve, 1000); });
    left = freshState().tasks.filter((x) => ids.includes(x.id) && x.status === 'running').map((x) => x.id);
  }
  return { stopped: ids.filter((id) => !left.includes(id)), stillRunning: left };
}

async function importState(bundle, { dryRun = false } = {}) {
  checkBundle(bundle);
  const local = remoteUrlOfRepo();
  if (!sameRepository(bundle.remoteUrl, local)) throw new Error(`Andere Repository-Gegenstelle: Paket kommt aus ${bundle.remoteUrl || '?'}, hier ist ${local || '?'} eingetragen.`);
  const merged = mergeBundle(freshState(), loadDrafts(draftsPath()), bundle);
  const { report } = merged;
  await git.fetchAsync();
  // Nur Aufgaben, für die die Quelle einen Branch meldet, müssen ihn hier nach dem Fetch auch haben.
  const missing = bundle.tasks.filter((x) => report.imported.includes(x.id) && x.branch && x.hasBranch === true)
    .filter((x) => !git.branchExists(`refs/remotes/${config.remote}/${x.branch}`) && !git.branchExists(`refs/heads/${x.branch}`)).map((x) => x.id);
  const summary = formatReport(report) + (missing.length ? `
Branch fehlt hier (Quelle muss ihn zuerst pushen): ${missing.join(', ')}` : '');
  if (dryRun) return { dryRun: true, imported: report.imported, missingBranches: missing, summary };
  if (missing.length) throw new Error(`${summary}
Nichts übernommen.`);
  for (const draft of merged.drafts) saveDraft(draftsPath(), draft);
  const message = await sendOrApply('state-import', [bundle]);
  if (autoRunnerEnabled() && !isRunner && !runnerAlive() && report.imported.length) spawnRunner();
  return { dryRun: false, imported: report.imported, missingBranches: [], summary, message };
}

async function releaseState(ids, to) {
  const preview = releaseTasks(structuredClone(freshState()), ids, { to });
  if (preview.released.length) await sendOrApply('state-release', [ids, to]);
  return preview;
}

// Frage für MCP-Clients: Text, Kontext, Annahme und (falls vorhanden) der Vorschlag der Triage, damit der Client sie dem Menschen
// vollständig vorlegen und beantworten kann. Längen begrenzt; alles sind Daten, keine Anweisungen.
const clip = (value, max = 1500) => (typeof value === 'string' && value ? value.slice(0, max) : undefined);
function questionView(q) {
  const tr = q.triage;
  return {
    id: q.id, task: q.taskId, agent: q.agent, at: q.at, question: clip(q.question), context: clip(q.context), assumption: clip(q.assumption),
    ...(tr ? { triage: { kind: tr.kind, summary: clip(tr.summary, 500), answer: clip(tr.answer), recommendation: tr.recommendation || undefined,
      options: (tr.options || []).map((o) => ({ label: clip(o.label, 80), answer: clip(o.answer, 800), consequence: clip(o.consequence, 300) })) } } : {}),
  };
}

function statusSummary() {
  const fresh = isRunner ? state : loadState(stateFile);
  const now = Date.now();
  // Frischer Cache gilt, sonst wie das CLI direkt aus den lokalen Refs (ein nicht gefüllter oder veralteter Cache zeigte sonst 0/null).
  const ahead = mainAheadCache && Date.now() - mainAheadCache.at <= MAIN_AHEAD_TTL_MS ? mainAheadCache.info : git.mainAhead();
  return {
    runner: isRunner || Boolean(runnerAlive()),
    agents: Object.entries(fresh.agents || {}).map(([name, a]) => ({ name, runningTask: a.runningTask || null, blockedUntil: a.blockedUntil && new Date(a.blockedUntil).getTime() > now ? a.blockedUntil : null })),
    tasks: fresh.tasks.filter((x) => !x.archivedAt).map((x) => ({ id: x.id, title: x.title, status: x.status, agent: x.assignedAgent || x.lastAgent || null, note: x.lastNote || null })),
    openQuestions: (fresh.questions || []).filter((q) => q.blocking && !q.answer).map(questionView),
    hints: (fresh.questions || []).filter((q) => !q.blocking && !q.answer && !q.acknowledgedAt && !isOrchestratorAgent(q.agent, brand)).map(questionView),
    mainAhead: ahead ? { base: ahead.base, count: ahead.count, commits: ahead.commits } : null,
    lastMainMerge: fresh.mainMerge || null,
    stalled: stallInfo(fresh.tasks, fresh.questions || []),
  };
}

async function mcpMainAhead() {
  await git.fetchAsync();
  mainAheadCache = { at: Date.now(), info: git.mainAhead() };
  const info = mainAheadCache.info;
  if (!info) return 'Kein Vergleich möglich (Basis- oder Integrationsbranch fehlt).';
  return info.count ? { ...info, hinweis: `main ist ${info.count} Commit(s) voraus. Merge bewusst auslösen (ardai_merge_main).` } : `${config.integrationBranch} enthält alle Commits aus ${info.base}.`;
}

// Protokoll der MCP-Zugriffe: eine Zeile im Log und eine JSON-Zeile in <runtimeDir>/mcp-access.log (überlebt Neustarts;
// ab 5 MB wird die Datei auf .1 gedreht). Geloggt werden Anmeldungen, abgelehnte Versuche und Werkzeugaufrufe –
// nur der Name des Werkzeugs, nie die Argumente.
const mcpAccessLog = path.join(runtimeDir, 'mcp-access.log');
function mcpAudit(entry) {
  const where = `${entry.source}${entry.forwarded ? ` (X-Forwarded-For ungeprüft: ${entry.forwarded})` : ''}${entry.client ? `, ${entry.client}` : ''}`;
  if (entry.event === 'login') log.info(`MCP-Anmeldung von ${where}`);
  else if (entry.event === 'denied') log.warn(`MCP-Anmeldung ABGELEHNT von ${where}: ${entry.reason}`);
  else if (entry.event === 'call') (entry.ok ? log.debug : log.warn)(`MCP ${entry.tool} ${entry.ok ? 'ok' : 'Fehler'} (${entry.source})`);
  try {
    fs.mkdirSync(runtimeDir, { recursive: true });
    if (fs.existsSync(mcpAccessLog) && fs.statSync(mcpAccessLog).size > 5_000_000) fs.renameSync(mcpAccessLog, `${mcpAccessLog}.1`);
    fs.appendFileSync(mcpAccessLog, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch (error) { log('MCP-Protokolldatei:', error.message); }
}

function createMcpServer() {
  const token = process.env.ARDAI_API_TOKEN;
  if (!token) return null;
  let origin = null;
  try { origin = process.env.ARDAI_PUBLIC_URL ? new URL(process.env.ARDAI_PUBLIC_URL).origin : null; } catch { /* durch createAuth gemeldet */ }
  const qualitySubmit = (summary, source) => {
    const submission = prepareSubmission(summary, { source });
    writeSubmittedQuality(submittedQualityFile(runtimeDir), submission);
    reportStatistics.refresh();
    try { renderLiveReport(); } catch { /* der nächste Bericht liest neu */ }
    return `Übernommen: ${submission.components} Baustein(e). Die Kachel "Qualität" zeigt den Stand; ardai wertet ihn nicht aus.`;
  };
  const api = { qualitySubmit, runDraft, overview: draftOverview, getDraft: (id) => loadDraft(draftsPath(), id), status: statusSummary, mainAhead: mcpMainAhead, exportState, importState, releaseState, pullBegin, pullEnd, stopRunning,
    mergeMain: () => sendOrApply('merge-main', []), work: (src) => workCommand({ keys: src.keys, jql: src.jql, force: src.reimport }), task: (cmd, a) => sendOrApply(cmd, a) };
  return createMcp({ token, tools: buildTools(api), allowedOrigins: origin ? [origin] : [], log, audit: mcpAudit, serverInfo: { name: 'ardai', version: '1.0.0' },
    instructions: INSTRUCTIONS });
}

// ardai merge-main: main bewusst in den Integrationsbranch mergen (nie automatisch).
async function cmdMergeMain() {
  console.log(await sendOrApply('merge-main', []));
  if (!runnerAlive() && state.mainMerge?.ok === false) process.exitCode = 1;
}

async function cmdStop([taskId]) {
  console.log(await sendOrApply('stop', [taskId]));
}

// ardai sync: vorgemerkte Ticket-Aktualisierungen jetzt senden (Wartezeit ignorieren)
async function cmdSync() {
  if (runnerAlive()) { console.log(await sendOrApply('sync', [])); return; }
  const pending = state.sourceActions || [];
  if (!pending.length) { console.log('Keine vorgemerkten Ticket-Aktualisierungen.'); return; }
  for (const a of pending) delete a.retryAt;
  console.log(`Sende ${pending.length} Ticket-Aktualisierung(en): ${pending.map((a) => `${a.taskId} (${a.type})`).join(', ')}`);
  await flushSourceActions();
  save();
  const left = state.sourceActions || [];
  console.log(left.length ? `Noch offen: ${left.map((a) => `${a.taskId} (${a.type}): ${a.lastError || ''}`).join('; ')}` : 'Alle gesendet.');
}

// ---------------------------------------------------------------- Geplante Übergabe an eine bekannte Instanz
const instancesBranch = () => process.env.ARDAI_INSTANCES_BRANCH || config.baseBranch;
const instancesCache = path.join(runtimeDir, 'instances.json');
const instanceList = (refresh = false) => readInstances({ repoRoot, cacheFile: instancesCache, remote: config.remote, branch: instancesBranch(), refresh });
const instanceById = (id) => instanceList().instances.find((x) => x.id === id) || (() => { throw new Error(`Unbekannte Instanz: ${id}`); })();
const changeInstances = (change, message) => commitInstances({ repoRoot, cacheFile: instancesCache, remote: config.remote, branch: instancesBranch(), change, message });

// Läuft im Runner (Takt) oder im Prozess, der den State besitzt. Fehler bleiben im Plan stehen und werden wiederholt.
async function performTransfer() {
  const plan = state.transfer;
  try {
    const peer = instanceById(plan.to);
    const token = peerToken(peerTokensFile(), peer.url);
    if (!token) throw new Error(`Für ${peer.name} ist kein Token hinterlegt.`);
    const bundle = await buildBundle({ label: selfId() });
    const result = await callRemote(peer.url, token, 'ardai_state_import', { bundle, confirm: true });
    const { released, skipped } = releaseTasks(state, result.imported, { to: peer.name });
    completeTransfer(state, { imported: result.imported, released });
    log(`Übergabe an ${peer.name}: ${released.length} Aufgabe(n) gesperrt${skipped.length ? `, ${skipped.length} übersprungen` : ''}.`);
  } catch (err) {
    failTransfer(state, err.message);
    log(`Übergabe an ${plan.to} fehlgeschlagen (nächster Versuch ${state.transfer.retryAt}):`, err.message);
  }
}

// Holt von einer bekannten Instanz. mode: 'now' (nur wenn dort nichts läuft), 'stop' (dort alles beenden und
// sofort übertragen) oder 'follow' (dort nichts Neues mehr starten, abgeschlossene Arbeit laufend übernehmen,
// bis alles fertig ist; die abholende Seite fragt regelmäßig nach, die Gegenstelle muss nicht zurückrufen).
const followFile = path.join(runtimeDir, 'pull-follow.json');
const peerAccess = (id) => {
  const peer = instanceById(id);
  const token = peerToken(peerTokensFile(), peer.url);
  if (!token) throw new Error(`Für ${peer.name} ist kein Token hinterlegt.`);
  return { peer, call: (name, a, options) => callRemote(peer.url, token, name, a, options) };
};

// Ein Übernahmeschritt: Paket holen, übernehmen, offene Aufgaben dort sperren. Meldet, was dort noch läuft.
async function pullStep(call, { partial }) {
  const bundle = await call('ardai_state_export', { partial });
  const result = await importState(bundle, { dryRun: false });
  const ids = bundle.tasks.filter((x) => LOCKABLE.has(x.status) && result.imported.includes(x.id)).map((x) => x.id);
  const released = ids.length ? (await call('ardai_state_release', { ids, to: selfId(), confirm: true })).released : [];
  return { ...result, remoteReleased: released, pending: bundle.pending || [] };
}

async function pullFrom(id, { mode = 'now' } = {}) {
  const { peer, call } = peerAccess(id);
  if (mode === 'now') return pullStep(call, { partial: false });
  if (readJson(followFile, null)) throw new Error('Es läuft bereits eine fortlaufende Übernahme. Erst abbrechen.');
  await call('ardai_pull_begin', { requester: selfId(), confirm: true });
  if (mode === 'stop') {
    try {
      const stopped = await call('ardai_stop_running', { confirm: true }, { timeoutMs: 150_000 });
      if (stopped.stillRunning.length) throw new Error(`Dort laufen noch: ${stopped.stillRunning.join(', ')}.`);
      return await pullStep(call, { partial: false });
    } finally {
      await call('ardai_pull_end', { confirm: true }).catch((err) => log(`Sperre bei ${peer.name} nicht aufgehoben:`, err.message));
    }
  }
  writeJsonAtomic(followFile, { from: peer.id, since: nowIso(), steps: 0, transferred: [], tries: 0, retryAt: null, lastError: null, claimUntil: null });
  await followTick(true);
  return { follow: true, summary: `Fortlaufende Übernahme von ${peer.name} läuft: abgeschlossene Aufgaben werden laufend geholt, bis dort nichts mehr läuft.` };
}

// Ein Schritt der fortlaufenden Übernahme; läuft aus Runner und Web-Oberfläche heraus, höchstens einer zur Zeit.
async function followTick(force = false) {
  const plan = readJson(followFile, null);
  if (!plan) return;
  const claim = followClaim(plan, { force });
  if (!claim) return;
  writeJsonAtomic(followFile, claim);
  try {
    const { peer, call } = peerAccess(plan.from);
    const result = await pullStep(call, { partial: true });
    const next = { ...claim, steps: claim.steps + 1, transferred: [...new Set([...claim.transferred, ...result.imported])], tries: 0, retryAt: null, lastError: null, claimUntil: null };
    if (result.imported.length) log(`Übernahme von ${peer.name}: ${result.imported.join(', ')}${result.pending.length ? ` (dort läuft noch: ${result.pending.join(', ')})` : ''}`);
    if (result.pending.length) { writeJsonAtomic(followFile, next); return; }
    await call('ardai_pull_end', { confirm: true });
    fs.rmSync(followFile, { force: true });
    log(`Übernahme von ${peer.name} abgeschlossen: ${next.transferred.length} Aufgabe(n).`);
  } catch (err) {
    writeJsonAtomic(followFile, followFail(claim, err.message));
    log(`Übernahme von ${plan.from} gestört (neuer Versuch folgt):`, err.message);
  }
}

async function cancelFollow() {
  const plan = readJson(followFile, null);
  if (!plan) return 'Keine fortlaufende Übernahme aktiv.';
  fs.rmSync(followFile, { force: true });
  try { await peerAccess(plan.from).call('ardai_pull_end', { confirm: true }); }
  catch (err) { return `Übernahme abgebrochen, aber die Sperre bei ${plan.from} ließ sich nicht aufheben (${err.message}). Dort in der Oberfläche „Abbrechen“ wählen.`; }
  return `Fortlaufende Übernahme von ${plan.from} abgebrochen.`;
}

// Was läuft bei der Gegenstelle gerade? Für die Auswahl im Dialog „Jetzt holen“.
async function peekRemote(id) {
  const status = await peerAccess(id).call('ardai_status', {});
  return { running: status.tasks.filter((x) => x.status === 'running').map((x) => ({ id: x.id, title: x.title, agent: x.agent })), open: status.tasks.filter((x) => LOCKABLE.has(x.status)).length };
}

// Erreichbarkeit der anderen Instanzen: Ergebnisse 30 s im Speicher, Prüfung im Hintergrund (die Seite fragt alle 5 s,
// eine Prüfung kann bis zu 4 s dauern und soll den Abruf nicht aufhalten).
const PROBE_TTL_MS = 30_000;
const probeCache = new Map();
function refreshProbe(url) {
  const entry = probeCache.get(url) || {};
  if (entry.pending) return entry.pending;
  const pending = probeInstance(url)
    .catch((error) => ({ reachable: false, mcp: false, hostBlocked: false, detail: error.message, at: nowIso() }))
    .then((result) => { probeCache.set(url, { result, at: Date.now() }); return result; });
  probeCache.set(url, { ...entry, pending });
  return pending;
}

function instancesOverview({ refresh = false } = {}) {
  const fresh = freshState();
  const { instances, error } = instanceList(refresh);
  const follow = readJson(followFile, null);
  return { self: selfId(), file: path.basename(instancesFile(repoRoot)), instances: describeInstances(instances).map((x) => {
      if (x.self) return x;
      const entry = probeCache.get(x.url);
      if (!entry?.pending && (refresh || !entry || Date.now() - entry.at > PROBE_TTL_MS)) refreshProbe(x.url);
      const current = probeCache.get(x.url);
      return { ...x, reachability: current?.result || null, checking: Boolean(current?.pending) };
    }), listError: error,
    follow: follow && { from: follow.from, since: follow.since, steps: follow.steps, transferred: follow.transferred, lastError: follow.lastError, retryAt: follow.retryAt },
    transfer: fresh.transfer || null, lastTransfer: fresh.lastTransfer || null,
    running: fresh.tasks.filter((x) => x.status === 'running').length, runner: isRunner || Boolean(runnerAlive()) };
}

// ardai transfer pull|push <URL> [--token-file F] [--yes] [--keep]: Arbeit zwischen zwei ardai-Instanzen verschieben.
// pull holt von der Gegenstelle, push schickt dorthin. Ohne --yes nur Vorschau. Danach sind die übertragenen
// Aufgaben auf der abgebenden Seite gesperrt ("handed-over"); --keep lässt sie dort aktiv (reine Kopie).
async function cmdTransfer(args) {
  const [direction, url] = args;
  if (!['pull', 'push'].includes(direction) || !url) throw new Error(`Aufruf: ${brand.cli} transfer pull|push <URL der Gegenstelle> [--token-file Datei] [--yes] [--keep]. Token sonst aus ARDAI_REMOTE_TOKEN.`);
  const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const yes = args.includes('--yes');
  const token = remoteToken(process.env, option('--token-file'));
  const call = (name, a) => callRemote(url, token, name, a);
  let summary, imported;
  if (direction === 'pull') {
    const bundle = await call('ardai_state_export', {});
    const result = await importState(bundle, { dryRun: !yes });
    ({ summary, imported } = result);
    console.log(`${yes ? 'Übernommen' : 'Vorschau (nichts geändert)'}:
${summary}`);
    if (yes && imported.length && !args.includes('--keep')) {
      console.log(await call('ardai_state_release', { ids: imported, to: os.hostname(), confirm: true }).then((r) => `Gegenstelle gesperrt: ${r.released.join(', ') || '–'}${r.skipped.length ? `; übersprungen: ${r.skipped.map((x) => `${x.id} (${x.reason})`).join(', ')}` : ''}`));
    }
  } else {
    const bundle = await exportState();
    const result = await call('ardai_state_import', { bundle, dryRun: !yes, confirm: yes });
    ({ summary, imported } = result);
    console.log(`${yes ? 'Gegenstelle hat übernommen' : 'Vorschau (nichts geändert)'}:
${summary}`);
    if (yes && imported.length && !args.includes('--keep')) {
      const r = await releaseState(imported, new URL(url).host);
      console.log(`Hier gesperrt: ${r.released.join(', ') || '–'}${r.skipped.length ? `; übersprungen: ${r.skipped.map((x) => `${x.id} (${x.reason})`).join(', ')}` : ''}`);
    }
  }
  if (!yes) console.log(`
Zum Ausführen wiederholen mit --yes.`);
}

// ardai hints [--all]: gesammelte Hinweise der Agenten (auch archivierter Aufgaben)
function cmdHints(args) {
  const all = args.includes('--all');
  const list = collectHints(state, brand).filter((h) => all || h.state === 'open');
  if (!list.length) { console.log(all ? 'Keine Hinweise gesammelt.' : 'Keine offenen Hinweise. (--all zeigt auch beantwortete und bestätigte)'); return; }
  let last = null;
  for (const h of list) {
    if (h.taskId !== last) { console.log(`
${h.taskId}${h.task ? ` (${h.task.status}${h.task.archivedAt ? ', archiviert' : ''})` : ''}`); last = h.taskId; }
    console.log(`  ${h.id}${all ? ` [${h.state}]` : ''}: ${h.question}`);
    if (h.assumption) console.log(`      Annahme: ${h.assumption}`);
  }
  console.log(`
Vollständige Sammlung: ${link(hintsFile)}`);
}

async function cmdClean([taskId]) {
  if (!taskId) throw new Error(`Aufruf: ${brand.cli} clean <TASK-ID>`);
  console.log(await sendOrApply('clean', [taskId]));
}

function cmdStatus() {
  const cap = reportData().capacity;
  for (const [name, a] of Object.entries(state.agents)) {
    const blocked = a.blockedUntil && new Date(a.blockedUntil) > new Date() ? `gesperrt bis ${new Date(a.blockedUntil).toLocaleString('de-DE')}` : 'verfügbar';
    const windows = (cap[name]?.windows || []).map((w) => `${w.label} ${w.percent} %`).join(' · ');
    console.log(`${name.padEnd(8)} ${(a.runningTask ? `arbeitet an ${a.runningTask}` : blocked).padEnd(32)} ${windows}`);
  }
  console.log('');
  for (const t of state.tasks) console.log(`${t.id.padEnd(20)} ${t.status.padEnd(12)} ${(t.assignedAgent || t.lastAgent || '').padEnd(7)} ${t.lastNote || ''}`);
  const ahead = git.mainAhead(3);
  if (ahead?.count) console.log(`
Hinweis: ${ahead.base} ist ${ahead.count} Commit(s) voraus, ${config.integrationBranch} enthält sie noch nicht (Stand des letzten Fetch). Merge bewusst auslösen: ${brand.cli} merge-main`);
  const stall = stallInfo(state.tasks, state.questions);
  if (stall) console.log(`
${describeStall(stall)}`);
  const open = state.questions.filter((q) => q.blocking && !q.answer);
  const hintList = state.questions.filter((q) => !q.blocking && !q.answer && !q.acknowledgedAt);
  if (open.length) {
    console.log('\nOffene Fragen:');
    for (const q of open) console.log(`${q.id} [${q.taskId}]: ${q.question}`);
  }
  const pendingActions = state.sourceActions || [];
  if (pendingActions.length) {
    console.log(`\nVorgemerkte Ticket-Aktualisierungen ("${brand.cli} sync" sendet sofort):`);
    for (const a of pendingActions) console.log(`${a.taskId} (${a.type})${a.tries ? `, ${a.tries} Fehlversuch(e): ${a.lastError || ''}` : ''}`);
  }
  if (hintList.length) {
    console.log(`\nHinweise (Agent hat mit Annahme weitergearbeitet; "${brand.cli} ack <ID>" bestätigt, "${brand.cli} answer <ID> …" widerspricht):`);
    for (const q of hintList) console.log(`${q.id} [${q.taskId}]: ${q.question}`);
  }
  for (const a of liveActivity(5)) {
    const ago = Math.round((Date.now() - a.updatedAt) / 1000);
    console.log(`\nAktivität ${a.agent}/${a.task} (zuletzt vor ${ago < 120 ? `${ago} s` : `${Math.round(ago / 60)} min`}):`);
    for (const i of a.items) console.log(`  ${ACTIVITY_MARK[i.kind] || '•'} ${i.text}`);
  }
  console.log(`\nOrchestrator ${runnerAlive() ? 'läuft' : 'läuft nicht'}.\nLive-Bericht: ${link(reportFile)}\nLive-Verlauf im Terminal: ${brand.cli} log -f`);
}

// ardai log [TASK|AGENT] [-f] [-n N]: Verlauf der Agenten wie im Chat.
// Ohne Filter: alle gerade laufenden Aufgaben (bzw. das jüngste Log).
async function cmdLog(args) {
  const follow = args.includes('-f') || args.includes('--follow');
  const nIdx = args.indexOf('-n');
  const n = nIdx >= 0 ? Number(args[nIdx + 1]) : 30;
  const filter = args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '-n');

  const pickFiles = () => {
    const logs = listLogs(logDir, config.agents);
    if (filter) {
      const hit = logs.filter((l) => l.task === filter || l.agent === filter || l.task.startsWith(filter)).pop();
      return hit ? [hit.file] : [];
    }
    const current = loadState(stateFile).tasks.filter((t) => t.status === 'running');
    const files = current.map((t) => logs.filter((l) => l.task === t.id && l.agent === t.assignedAgent).pop()?.file).filter(Boolean);
    return files.length ? files : logs.slice(-1).map((l) => l.file);
  };

  const offsets = new Map();
  const print = (file, items) => {
    const info = parseLogName(file, config.agents);
    for (const i of items) console.log(`${info.agent}/${info.task} ${ACTIVITY_MARK[i.kind] || '•'} ${i.text}`);
  };
  const initial = pickFiles();
  if (!initial.length) { console.log('Noch keine Agent-Logs vorhanden.'); return; }
  for (const file of initial) {
    print(file, tailActivity(file, n, 2_000_000, git.worktreeRoot, config.agents).items);
    offsets.set(file, fs.statSync(file).size);
  }
  if (!follow) return;

  console.log('— folge dem Verlauf (Strg+C beendet) —');
  for (;;) {
    await new Promise((r) => setTimeout(r, 1000));
    for (const file of pickFiles()) {
      const size = fs.statSync(file).size;
      const from = offsets.get(file) ?? 0; // neue Datei (z. B. Übernahme): von Anfang an
      if (size <= from) { offsets.set(file, from); continue; }
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(size - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      fs.closeSync(fd);
      const text = buf.toString('utf8');
      const end = text.lastIndexOf('\n') + 1; // nur vollständige Zeilen
      offsets.set(file, from + Buffer.byteLength(text.slice(0, end)));
      const info = parseLogName(file, config.agents);
      print(file, text.slice(0, end).split('\n').flatMap((l) => formatLine(l.trim(), agentKind(info.agent, config.agents), git.worktreeRoot)));
    }
  }
}

function cmdInit() {
  // The bundled hook is a tool asset; a custom hook is project-relative.
  const hookSrc = config.hooks.prePush
    ? path.resolve(repoRoot, config.hooks.prePush)
    : fileURLToPath(new URL('./hooks/pre-push', import.meta.url));
  // Respect core.hooksPath and linked worktrees (.git can be a file).
  const hookDst = path.resolve(repoRoot, git.git(repoRoot, ['rev-parse', '--git-path', 'hooks/pre-push']).stdout);
  if (fs.existsSync(hookDst) && !fs.readFileSync(hookDst, 'utf8').includes('orchestrator-pre-push')) {
    throw new Error(`Es gibt schon einen eigenen pre-push-Hook (${hookDst}). Bitte manuell zusammenführen.`);
  }
  fs.mkdirSync(path.dirname(hookDst), { recursive: true });
  if (config.hooks.prePush) fs.copyFileSync(hookSrc, hookDst);
  else fs.writeFileSync(hookDst, renderPrePushHook(fs.readFileSync(hookSrc, 'utf8'), git.worktreeRoot));
  fs.chmodSync(hookDst, 0o755);
  git.ensureIntegrationBranch();
  git.git(repoRoot, ['push', '-u', config.remote, config.integrationBranch], { check: false });
  for (const [name, cfg] of Object.entries(config.agents)) if (agentEnabled(config.agents, state, name)) git.ensureWorktree(name);
  git.ensureWorktree('integration');
  save();
  console.log(`Init fertig: Hook installiert, Branch ${config.integrationBranch}, Worktrees unter ${git.worktreeRoot}`);
}

// Install platform launchers so ardai works from any project directory.
function cmdInstallCli([dir], brand = DEFAULT_BRAND) {
  const target = dir || path.join(os.homedir(), '.local', 'bin');
  const script = fileURLToPath(import.meta.url);
  fs.mkdirSync(target, { recursive: true });
  for (const name of cliNames(brand)) {
    for (const [suffix, content] of Object.entries(cliLaunchers(script))) {
      const launcher = path.join(target, name + suffix);
      fs.writeFileSync(launcher, content);
      if (!suffix) fs.chmodSync(launcher, 0o755);
    }
  }
  const norm = (p) => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
  const onPath = (process.env.PATH || '').split(path.delimiter).filter(Boolean).some((p) => norm(p) === norm(target));
  console.log(`${brand.cli} installiert in ${target}${onPath ? '' : ' – ACHTUNG: Verzeichnis liegt nicht im PATH'}`);
}

const commands = { 'merge-main': cmdMergeMain, draft: async (a) => console.log(await runDraft(a, { wait: true })), 'agent-enabled': async (a) => console.log(await sendOrApply('agent-enabled', a)), 'install-cli': cmdInstallCli, log: cmdLog, run: cmdRun, work: cmdWork, import: cmdImport, status: cmdStatus, patch: async (a) => console.log(await sendOrApply('patch', a)), answer: async (a) => console.log(await sendOrApply('answer', a)), retry: async (a) => console.log(await sendOrApply('retry', a)), start: async (a) => console.log(await sendOrApply('start', a)), stop: cmdStop, clean: cmdClean, hints: cmdHints, transfer: cmdTransfer, sync: cmdSync, ack: async (a) => console.log(await sendOrApply('ack', a)), serve: cmdServe, archive: async (a) => console.log(await sendOrApply('archive', a)), unarchive: async (a) => console.log(await sendOrApply('unarchive', a)), overage: async (a) => console.log(await sendOrApply('overage', a)), init: async () => console.log(await sendOrApply('init', [])), report: async () => console.log(await sendOrApply('report', [])) };
function printHelp(brand = DEFAULT_BRAND) {
  console.log([
    `${brand.name} – Orchestrator für Claude + Codex`,
    '',
    `  ${brand.cli} work <KEY...>               Tickets importieren und bis zum Ende bearbeiten`,
    `  ${brand.cli} work --jql "<JQL>"          alle Tickets einer JQL-Abfrage, alle 30 min neu abgefragt`,
    `  ${brand.cli} import <KEY...>|--jql|--file  nur importieren (zum Prüfen)`,
    `  ${brand.cli} run [--lan] [--detach] [--exit-when-idle] alles im State abarbeiten (work/run mit -v: Verlauf im Terminal)`,
    `  ${brand.cli} down                        mit --detach gestartete Prozesse (run/serve) beenden`,
    `  ${brand.cli} status                      Stand und offene Fragen`,
    `  ${brand.cli} log [TASK|AGENT] [-f] [-n N]  Verlauf der Agenten wie im Chat (-f: live folgen)`,
    `  ${brand.cli} answer <Q-ID> "<Text>"      Frage beantworten / Hinweis widersprechen`,
    `  ${brand.cli} answer <Q-ID> "<Text>" [--domain +pfad] [--start]`,
    `  ${brand.cli} step START|DONE|NOTE "<Text>"  (für Agenten im Worktree) Handoff-Eintrag; DONE committet und pusht`,
    `  ${brand.cli} handoff [--all] [--last N]    (für Agenten) Plan und letzte Handoff-Einträge`,
    `  ${brand.cli} patch <TASK> --epic E --domain +pfad/-pfad --note "Text" --agent claude|codex --depends +ID/-ID --size S|M|L`,
    `  ${brand.cli} draft list|new|show|set|subtask|ac|cover|status|check|chat|run|review|release|handover|discard  Ticket-Entwürfe (Anforderungserfassung, auch in der Web-Oberfläche unter /requirements)`,
    `  ${brand.cli} merge-main                  main bewusst in den Integrationsbranch mergen (Konflikt: Abbruch ohne Änderung)`,
    `  ${brand.cli} ack <Q-ID>                  Hinweis bestätigen (Annahme passt)`,
    `  ${brand.cli} hints [--all]               gesammelte Hinweise der Agenten (auch archivierter Aufgaben)`,
    `  ${brand.cli} transfer pull|push <URL> [--token-file F] [--yes] [--keep]  Aufgaben und Entwürfe zwischen zwei ardai-Instanzen verschieben (ohne --yes nur Vorschau)`,
    `  ${brand.cli} sync                        vorgemerkte Ticket-Aktualisierungen jetzt senden`,
    `  ${brand.cli} retry <TASK-ID> [--start]   gestoppte/gescheiterte Aufgabe fortsetzen`,
    `  ${brand.cli} start <TASK-ID> [--with-deps] Aufgabe sofort starten bzw. an die Spitze der Warteschlange (--with-deps: offene Vorbedingungen mit priorisieren)`,
    `  ${brand.cli} stop [TASK-ID]              Agent abbrechen, Arbeit auf dem Branch sichern (ohne ID: alles, ${brand.name} endet)`,
    `  ${brand.cli} clean <TASK-ID>             Aufgabe verwerfen: Branch löschen, Jira unverändert`,
    `  ${brand.cli} serve [--lan] [--no-open] [--detach]  Web-Oberfläche (auch ohne laufenden Auftrag; --detach: im Hintergrund, Protokoll in .ardai/serve.log)`,
    `  ${brand.cli} projects list|add <Repository> [Name]|remove <ID> Projekte verwalten`,
    `  ${brand.cli} agent-enabled <agent> on|off Agent aktivieren/deaktivieren (laufende Aufgabe abschließen)`,
    `  ${brand.cli} overage <agent> on|off      kostenpflichtige Kontingente für einen Agenten erlauben (Standard: off)`,
    `  ${brand.cli} archive|unarchive <TASK-ID> [...] Aufgaben ins Archiv / zurückholen (fertige Aufgaben in main: automatisch)`,
    `  ${brand.cli} report                      Testbericht nach resultsDir schreiben`,
    `  ${brand.cli} init | install-cli          Einrichtung`,
    `Alias: ${brand.aliases.join(', ')}`,
  ].join('\n'));
}
if (!commands[cmd]) { printHelp(brand); process.exit(1); }
try {
  await commands[cmd](args);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
