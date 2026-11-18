import { InstallationUpdates, updateMaintenance } from './updates.mjs';
import { AgentLogins } from './agent-login.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startServer } from '../server.mjs';
import { page } from './page.mjs';
import { buildReportHtml } from '../report.mjs';
import { makeT } from '../i18n.mjs';
import { advertisedAddress, workerAddress } from './worker-address.mjs';
import { createMcp } from '../mcp.mjs';
import { ApiTokens } from './api-tokens.mjs';
import { requestProjectTransfer, decideProjectTransfer } from './project-transfer.mjs';
import { installationConsole } from './console.mjs';
import { writeFile } from '../setup-files.mjs';
import { MqttLink } from './mqtt.mjs';
import { DispatcherTransfers } from './dispatcher-transfer.mjs';
import { DynamicSecurity } from './dynsec.mjs';
import { WorkerRegistry } from './registry.mjs';
import { discoverWorkers } from './discovery.mjs';
import { DistributedRuntime } from './runtime.mjs';
import { configureDispatcher } from './routing.mjs';
import { ProjectExecutor } from './executor.mjs';
import { ProjectSetup } from './project-setup.mjs';
import { submitTask, pauseWorker, pauseTask } from './management.mjs';
import { createAuth } from '../auth.mjs';
import { DEFAULT_BRAND } from '../brand.mjs';
import { resolveSecretFile } from '../environment.mjs';
import { installationEnvironment, configuredUiToken, secretReferences, projectTemplates } from './installation.mjs';
import { createProjectRequest, updateProject, assignProject } from './projects.mjs';

export async function serveInstallation(store, { host = '0.0.0.0', port, env = process.env, log = console.log, adapter = null, slots = null, onDiagnostic = null } = {}) {
  env = installationEnvironment(store.root, env);
  const identity = store.get('installation', 'self');
  if (!identity) throw new Error('Installation zuerst initialisieren.');
  if (store.list('project-routing').some((route) => route.securityVersion !== 2)) throw new Error('Veraltete Projekt-Brokerrechte: Für den neuen Betrieb die leere Installation und frische Kopplung verwenden. Bestehende Daten bleiben unverändert.');
  const central = identity.role === 'central';
  const projectSetup = new ProjectSetup(store, env);
  const updates = new InstallationUpdates(store);
  const agentLogins = central ? null : new AgentLogins(store, { env });
  const sharedBudgetLimits = { git: Number(env.ARDAI_GIT_SHARED_BUDGET_PER_MINUTE || 30), jira: Number(env.ARDAI_JIRA_SHARED_BUDGET_PER_MINUTE || 60) };
  slots ??= store.get('worker-settings', 'capacity')?.slots || 1;
  if (!central && !adapter) adapter = new ProjectExecutor(store);
  let paired = central || Boolean(store.get('connection', 'central'));
  const existingToken = configuredUiToken(store.root, env);
  let token = existingToken || store.get('private', 'ui-token')?.value;
  if (existingToken) store.put('private', 'ui-token', { value: existingToken });
  const tokenFile = existingToken && env.ARDAI_UI_TOKEN_FILE ? resolveSecretFile(env.ARDAI_UI_TOKEN_FILE, { cwd: store.root, env }) : existingToken ? null : path.join(store.root, 'ui-token');
  if (!token) {
    token = crypto.randomBytes(32).toString('base64url');
    store.put('private', 'ui-token', { value: token });
    writeFile(store.root, 'ui-token', token + '\n', { backup: false });
  }
  const apiToken = env.ARDAI_API_TOKEN_FILE
    ? fs.readFileSync(resolveSecretFile(env.ARDAI_API_TOKEN_FILE, { cwd: store.root, env }), 'utf8').trim()
    : env.ARDAI_API_TOKEN;
  const apiTokens = new ApiTokens(store, apiToken);
  const authEnvironment = { ...env, ARDAI_PUBLIC_URL: central ? identity.publicUrl : env.ARDAI_PUBLIC_URL };
  authEnvironment.ARDAI_SECRETS_PATH ||= path.join(store.root, 'secrets');
  for (const name of ['ARDAI_ADMIN_PASSWORD', 'ARDAI_OIDC_CLIENT_SECRET']) if (authEnvironment[name + '_FILE']) {
    if (authEnvironment[name]) throw new Error('Anmeldegeheimnis doppelt konfiguriert.');
    authEnvironment[name] = fs.readFileSync(resolveSecretFile(authEnvironment[name + '_FILE'], { cwd: store.root, env: authEnvironment }), 'utf8').trim();
  }
  const auth = createAuth({ env: authEnvironment, key: crypto.createHmac('sha256', token).update('ardai-session-v1').digest(), log, brand: DEFAULT_BRAND, language: 'de' });
  if (central && identity.requireOidc && !auth?.oidc) throw new Error('Öffentliche Zentrale: OIDC-Anmeldung vor dem Start vollständig konfigurieren.');
  const address = () => advertisedAddress(store, env);
  const allowedWorkerHosts = [];
  const updateAllowedHosts = () => { const url = address().url; allowedWorkerHosts.splice(0); if (url) allowedWorkerHosts.push(new URL(url).host); };
  if (!central) updateAllowedHosts();
  let link, security, registry, runtime;
  const onError = (error) => { onDiagnostic?.(error); log('Verteilte Verbindung: Abgleich oder erneute Verbindung ausstehend.'); };
  const localLink = () => ({ online: false, connection: null, sender: () => ({ kind: 'worker', id: identity.workerId }), context: () => ({}), flush: async () => {} });
  if (paired) {
    link = new MqttLink(store, { onError, connectUrl: env.ARDAI_MQTT_CONNECT_URL, servername: env.ARDAI_MQTT_SERVERNAME });
    if (central) link.options.ca = fs.readFileSync(path.join(store.root, 'tls/ca.crt'));
    link.start();
    runtime = new DistributedRuntime(store, link, { adapter, slots, onError, sharedBudgetLimits, advertisedUrl: () => address().url });
    link.runtime = runtime; runtime.start();
    if (central) {
      security = new DynamicSecurity(link.client);
      registry = new WorkerRegistry(store, security);
      runtime.dispatcherTransfers = new DispatcherTransfers(store, link, security);
      link.registry = registry;
      link.client.on('connect', () => security.ready().then(() => registry.recoverRevocations()).catch(onError));
    }
  }
  if (!central && !runtime) runtime = new DistributedRuntime(store, localLink(), { adapter, slots, onError, sharedBudgetLimits, advertisedUrl: () => address().url }).start();
  // Pairing is an installation transaction, not a reason to restart a worker.
  let refreshing = false;
  const refreshConnection = async () => {
    if (central || refreshing) return;
    refreshing = true;
    try {
      const connection = store.get('connection', 'central');
      if (link && (!connection || connection.registrationId !== link.connection.registrationId)) { await link.close(); link = null; runtime.link = localLink(); }
      paired = Boolean(connection);
      if (paired && !link) {
        link = new MqttLink(store, { onError }).start();
        if (runtime) runtime.link = link;
        else runtime = new DistributedRuntime(store, link, { adapter, slots, onError, sharedBudgetLimits, advertisedUrl: () => address().url }).start();
        link.runtime = runtime;
      }
    } finally { refreshing = false; }
  };
  const connectionTimer = central ? null : setInterval(() => refreshConnection().catch(onError), 1000);
  connectionTimer?.unref();
  let searching = false;
  const taskStatus = () => {
    const tasks = store.list('task-view').filter((t) => !(t.origin === 'local' && t.state === 'released'));
    if (central) return tasks;
    for (const local of store.list('local-task').filter((t) => t.state !== 'released')) {
      const index = tasks.findIndex((t) => t.origin === 'local' && t.projectId === local.projectId && t.taskId === local.taskId);
      const view = { projectId: local.projectId, taskId: local.taskId, state: local.state, paused: Boolean(local.paused), origin: 'local', executionId: local.activeExecutionId };
      if (index < 0) tasks.push(view); else tasks[index] = { ...tasks[index], ...view };
    }
    for (const e of store.list('execution').filter((e) => e.origin !== 'local' && !e.superseded && e.state !== 'released')) {
      if (store.get('worker-task', `${e.projectId}:${e.taskId}`)?.activeExecutionId !== e.executionId) continue;
      tasks.push({ projectId: e.projectId, taskId: e.taskId, executionId: e.executionId, state: e.state, paused: Boolean(e.paused), origin: 'central' });
    }
    return tasks;
  };
  const status = () => ({ role: identity.role, updates: updates.status(), updateMaintenance: store.get('installation-maintenance', 'update'), updateReady: Boolean(store.get('installation-maintenance', 'update')) && !runtime?.active.size && !runtime?.capacity?.busy().some(e => ['starting','running','stopping','handoff_pending','reconciliation_required'].includes(e.state)), apiTokens: apiTokens.list(), projectTransfers: central ? store.list('project-transfer-incoming') : store.list('project-transfer-history'), paired, workerAddress: central ? null : address(), centralUrl: central ? identity.publicUrl : store.get('connection', 'central')?.publicUrl || env.ARDAI_CENTRAL_PUBLIC_URL || null, connected: link?.online || false,
    projects: store.list('project').map((p) => ({ projectId: p.projectId, name: p.definition.name, definition: p.definition, revision: p.revision, authority: p.authority, configuredLocally: Boolean(store.get('project-binding', p.projectId)) })),
    projectTemplates: projectTemplates(store.root),
    localSetup: projectSetup.status(), agentLogins: agentLogins?.status() || null,
    secretReferences: secretReferences(store.root, env),
    pendingMessages: store.pending().length, blockedMessages: store.list('outbox-blocked'),
    tasks: taskStatus(),
    submissions: store.list('task-submission').filter((t) => !store.get('task-view', `${t.projectId}:${t.taskId}`)),
    dispatcherTransfers: runtime?.dispatcherTransfers?.publicList() || [],
    assignments: store.list('project-assignment'), routing: store.list('project-routing'),
    slots: runtime?.capacity?.slots || null,
    conflicts: store.list('conflict'),
    sharedBudgets: central ? store.list('shared-provider-budget') : store.list('budget-credit').map(({ key, provider, remaining, expiresAt, waitUntil, lastMode, fallbackCalls }) => ({ key, provider, remaining, expiresAt, waitUntil, lastMode, fallbackCalls })),
    providerUsage: central ? Object.values(store.list('provider-view').reduce((all, entry) => {
      const key = `${entry.key}:${entry.day}`;
      all[key] ||= { key: entry.key, provider: entry.provider, day: entry.day, calls: 0, workers: [] };
      all[key].calls += entry.calls; all[key].workers.push(entry.workerId); return all;
    }, {})) : store.list('provider-budget').map((r) => ({ key: r.key, provider: r.provider, day: r.day, calls: r.provider === 'git' ? r.observedCalls || 0 : r.calls || 0 })),
    paused: Boolean(store.get('worker-control', 'pause')?.paused),
    readyToStop: Boolean(store.get('worker-control', 'pause')?.paused) && !runtime?.active.size && !runtime?.capacity?.busy().some((e) => ['running', 'starting', 'stopping', 'handoff_pending', 'reconciliation_required'].includes(e.state)),
    workers: central ? registry.publicList().map((w) => ({ ...w, webUrl: w.availability?.webUrl || null, control: store.get('worker-pause', w.workerId), requestedControl: store.get('worker-control-request', w.workerId) })) : [{ workerId: identity.workerId, name: identity.name, webUrl: address().url, state: paired ? 'registered' : 'standalone', presence: { state: link?.online ? 'online' : 'offline' } }] });
  const consoleTools = installationConsole(store, status);
  const dashboard = () => {
    const view = consoleTools[0].run();
    const tasks = view.tasks.map((task) => ({ ...task, instanceName: [task.projectName, task.instanceName].filter(Boolean).join(' · ') }));
    return buildReportHtml({ tasks, questions: [], hints: [], testResults: [], agents: {} }, {
      fragmentOnly: true, embedded: true, ui: { distributed: true, t: makeT('de'), token },
    });
  };
  let ui;
  try {
    const mcp = createMcp({ authorizeToken: value => apiTokens.accepts(value), tools: consoleTools, log });
    ui = await startServer({ port: port ?? identity.port, host, strictPort: true, token, allowedHosts: allowedWorkerHosts,
      mcp,
      ...(central ? { publicUrl: identity.publicUrl, tls: { key: fs.readFileSync(path.join(store.root, 'tls/server.key')), cert: fs.readFileSync(path.join(store.root, 'tls/server.crt')) } } : {}),
      t: makeT('de'), page: (value) => page(value, central, dashboard()), fragment: dashboard, getData: () => ({ ...status(), dashboard: dashboard() }), log, auth,
      discovery: () => ({ service: 'ardai', protocolVersion: 1, role: identity.role, ...(central ? {} : { workerId: identity.workerId }), paired }),
      provision: central ? async (authorization, body) => {
        if (!link.online) throw new Error('Broker nicht verfügbar.');
        const token = /^Bearer ([A-Za-z0-9_-]+)$/.exec(authorization || '')?.[1];
        return registry.pair(token, body);
      } : null,
      onAction: async (action, body) => {
        if (action === 'distributed-update-check' || action === 'distributed-update-install') return { message: action.endsWith('check') ? 'Stable-Prüfung gestartet.' : 'Stable-Update angefordert. Der Host-Dienst übernimmt.', data: await updates.request(action.endsWith('check') ? 'check' : 'install', body.digest) };
        if (action === 'distributed-update-prepare' || action === 'distributed-update-finish') {
          if (action.endsWith('prepare') && agentLogins?.status().some(a => a.session?.state === 'waiting')) throw new Error('Agentenanmeldung zuerst abschließen oder abbrechen.');
          updateMaintenance(store, body.jobId, action.endsWith('finish'));
          if (runtime) runtime.lastAvailability = 0;
          return { message: 'Update-Sperre aktualisiert.' };
        }
        if (action === 'distributed-project-transfer-request') return { message: 'Übertragung angefragt. Auf der Zentrale kann das Projekt jetzt übernommen werden.', data: requestProjectTransfer(store, body.projectId, body.expectedRevision, body.requestId) };
        if (action === 'distributed-project-transfer-decide') return { message: body.accept ? 'Projekt übernommen und dem bisherigen Worker zugewiesen. Für Pool-Aufträge noch die Aufgabenverteilung einrichten.' : 'Projektübertragung abgelehnt.', data: decideProjectTransfer(store, body.requestId, body.accept) };
        if (action === 'distributed-api-token-add') return { message: 'API-Token gespeichert und sofort gültig.', data: apiTokens.add(body.name, body.value) };
        if (action === 'distributed-api-token-revoke') { apiTokens.revoke(body.id); return 'API-Token gelöscht. Neue Anfragen mit diesem Token werden abgewiesen.'; }
        if (action === 'distributed-worker-address') {
          if (central) throw new Error('Adresse am jeweiligen Worker einstellen.');
          const url = body.url ? workerAddress(body.url.trim()) : null;
          if (url) store.put('worker-settings', 'address', { url }); else store.delete('worker-settings', 'address');
          updateAllowedHosts(); runtime.lastAvailability = 0;
          return { message: 'Worker-Adresse gespeichert. Die Zentrale erhält sie mit der nächsten Statusmeldung.' };
        }
        if (action === 'distributed-task-control') return { message: 'Aufgabensteuerung gespeichert.', data: pauseTask(store, body.projectId, body.taskId, body.desired, body.requestId) };
        if (action === 'distributed-submit') return { message: central ? 'Auftrag zur Verteilung gespeichert.' : 'Lokaler Auftrag gespeichert.', data: submitTask(store, body.projectId, body.task) };
        if (action === 'distributed-worker-control') return { message: 'Worker-Steuerung gespeichert. Wirksamkeit wird vom Worker gemeldet.', data: pauseWorker(store, body) };
        if (action === 'distributed-worker-capacity') {
          if (central || !Number.isInteger(body.slots) || body.slots < 1 || body.slots > 1000) throw new Error('Lokale Kapazität zwischen 1 und 1000 erforderlich.');
          store.put('worker-settings', 'capacity', { slots: body.slots });
          return 'Gemeinsame Worker-Kapazität gespeichert.';
        }
        if (action.startsWith('distributed-agent-login-')) {
          if (!agentLogins) throw new Error('Agentenanmeldung am jeweiligen Worker durchführen.');
          if (action === 'distributed-agent-login-start') return { message: 'Anmeldung gestartet.', data: agentLogins.start(body.kind, { method: body.method, apiKey: body.apiKey }) };
          if (action === 'distributed-agent-login-input') return { message: 'Code übermittelt.', data: await agentLogins.input(body.kind, body.sessionId, body.code) };
          if (action === 'distributed-agent-login-cancel') return { message: 'Anmeldung abgebrochen.', data: agentLogins.cancel(body.kind, body.sessionId) };
        }
        if (action === 'distributed-project-prepare') return { message: 'Projekt lokal vorbereitet. Agentenanmeldung prüfen.', data: await projectSetup.prepare(body.projectId, body.options) };
        if (action === 'distributed-project-bind') return { message: 'Lokale Zuordnung gespeichert.', data: projectSetup.bind(body.projectId, body.binding) };
        if (action === 'distributed-project-create') return { message: 'Projekt angelegt.', data: createProjectRequest(store, body.definition, body.requestId) };
        if (action === 'distributed-project-update') return { message: 'Projekt aktualisiert.', data: updateProject(store, body.projectId, body.expectedRevision, body.definition) };
        if (!central) throw new Error('Zentrale erforderlich.');
        if (action === 'distributed-dispatcher-transfer') return { message: 'Kontrollierter Dispatcher-Wechsel angefordert. Das Projekt benötigt ausschließlich wartende oder abgeschlossene Pool-Aufgaben.', data: runtime.dispatcherTransfers.begin(body.projectId, body.registrationId, body.requestId) };
        if (action === 'distributed-dispatcher-abort') { runtime.dispatcherTransfers.abort(body.projectId); return 'Vorbereiteter Dispatcher-Wechsel abgebrochen.'; }
        if (action === 'distributed-project-assign') { assignProject(store, body.projectId, body.registrationId); const route = store.get('project-routing', body.projectId); if (route && link.online) await configureDispatcher(store, security, body.projectId, route.dispatcherRegistrationId); return 'Projektzuweisung zur Übertragung gespeichert.'; }
        if (action === 'distributed-revoke') { await registry.revoke(body.registrationId); return 'Kopplung entfernt.'; }
        if (action === 'distributed-dispatcher') return { message: 'Dispatcher zugeordnet.', data: await configureDispatcher(store, security, body.projectId, body.registrationId) };
        if (action === 'distributed-handoff') return { message: 'Gesicherte Übergabe angefordert. Ausführung bleibt bis zur bestätigten Sicherung gebunden.', data: runtime.requestHandoff(body.projectId, body.taskId, body.target, body) };
        if (action === 'distributed-redistribute') { runtime.requestRedistribution(body.projectId, body.taskId, body.target, body.changeBinding === true); return 'Geprüfte Neuverteilung vorgemerkt.'; }
        if (action === 'distributed-discover') {
          if (searching) throw new Error('Ein Suchlauf läuft bereits.');
          searching = true;
          try { return { message: 'Suche abgeschlossen.', data: await discoverWorkers(body.ranges) }; } finally { searching = false; }
        }
        throw new Error('Unbekannte Aktion.');
      },
    });
  } catch (error) { clearInterval(connectionTimer); updates.close(); agentLogins?.close(); await runtime?.close(); security?.close(); await link?.close({ force: true }); throw error; }
  return { ...ui, tokenFile, get link() { return link; }, registry, status,
    get runtime() { return runtime; },
    close: async () => { clearInterval(connectionTimer); updates.close(); agentLogins?.close(); await new Promise((resolve) => ui.server.close(resolve)); await runtime?.close(); security?.close(); await link?.close(); } };
}
