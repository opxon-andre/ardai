import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { InstallationStore } from './store.mjs';
import { prepareCentral, portNumber } from './broker.mjs';
import { initializeWorker, createInvitation } from './registry.mjs';
import { requireId, FEATURES } from './protocol.mjs';
import { discoverWorkers } from './discovery.mjs';
import { createProject, updateProject, assignProject, bindProject, consentProjectTransfer, adoptProject } from './projects.mjs';
import { createWorkerPackage } from './packages.mjs';
import { importLegacyCandidates } from './migration.mjs';
import { baseTopic, message } from './protocol.mjs';
import { submitTask, pauseWorker, pauseTask } from './management.mjs';

const HELP = `ardai distributed <Aktion> --root <absolutes Installationsverzeichnis>
  init-central --host <DNS/IP> [--public-url https://öffentliche-Adresse] [--mqtt-port 4713] [--port 4710]
  init-worker [--name Worker]
  invite --out <private Einladungsdatei> [--legacy <Kandidaten-UUID>]
  import-legacy --file <ardai.instances.json>
  pair --invitation <Einladungsdatei>
  unpair
  serve [--bind 0.0.0.0] [--port PORT]
  status
  project-create --file <gemeinsame Definition.json>
  project-update --project <UUID> --expected <Version> --file <Definition.json>
  project-assign --project <UUID> --registration <UUID>
  project-bind --project <UUID> --clone <Pfad> --worktrees <Pfad> [--secrets <Datei>] [--agents <Datei>]
  project-list
  dispatcher --project <UUID> --registration <UUID> [--url https://Zentrale]
  dispatcher-transfer --project <UUID> --registration <neuer Dispatcher> [--url https://Zentrale]
  dispatcher-abort --project <UUID> [--url https://Zentrale]
  submit --project <UUID> --file <Auftrag.json>
  pause --state active|paused [--force true|false] [--registration <Worker-Registrierung>]
  worker-config --slots <gleichzeitige Agentenplätze>
  handoff --project <UUID> --task <UUID> --to pool|Worker-UUID [--change-binding true] [--keep-paused true]
  redistribute --project <UUID> --task <UUID> --to pool|Worker-UUID [--change-binding true]
  task-pause --project <UUID> --task <UUID> --state active|paused
  project-export --project <UUID> --out <Datei.json>
  project-consent --project <UUID> --central <UUID> --expected <Version>
  project-adopt --file <exportierte Definition.json> --expected <Version>
  package --kind node|container --out <neuer absoluter Paketpfad> [--layout flat|nested] [--name Worker] [--secrets-map Datei.json]
  discover --ranges <IP,CIDR,...>
  revoke --registration <UUID> --url <https://Zentrale:4710>
Diese Befehle benötigen keinen Projektklon. init-central erzeugt Compose/TLS,
startet aber keine Dienste. Zugänge werden niemals auf stdout ausgegeben.`;
function options(args, allowed) {
  const result = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i]?.replace(/^--/, '');
    if (!args[i]?.startsWith('--') || !allowed.includes(name) || result[name] !== undefined || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Ungültige Option: ' + args[i]);
    result[name] = args[i + 1];
  }
  return result;
}
const ACTION_OPTIONS = {
  'init-central': ['host', 'public-url', 'mqtt-port', 'port'], 'init-worker': ['name'], invite: ['out', 'legacy'], 'import-legacy': ['file'], pair: ['invitation'], unpair: [],
  serve: ['bind', 'port'], status: [], discover: ['ranges'], revoke: ['registration', 'url'],
  'project-create': ['file'], 'project-update': ['project', 'expected', 'file'], 'project-assign': ['project', 'registration'],
  'project-bind': ['project', 'clone', 'worktrees', 'secrets', 'agents'], 'project-list': [], 'project-export': ['project', 'out'],
  'project-consent': ['project', 'central', 'expected'], 'project-adopt': ['file', 'expected'], package: ['kind', 'out', 'name', 'secrets-map', 'layout'],
  'dispatcher-transfer': ['project', 'registration', 'url'], 'dispatcher-abort': ['project', 'url'],
  dispatcher: ['project', 'registration', 'url'], submit: ['project', 'file'],
  pause: ['state', 'force', 'registration'],
  'worker-config': ['slots'],
  handoff: ['project', 'task', 'to', 'change-binding', 'keep-paused', 'url'],
  redistribute: ['project', 'task', 'to', 'change-binding', 'url'], 'task-pause': ['project', 'task', 'state'],
};
export async function requestJson(url, { ca, token, body, method = 'POST', headers = {} }) {
  const address = new URL(url);
  if (address.protocol !== 'https:' || address.username || address.password || address.hash) throw new Error('HTTPS-Adresse ohne eingebettete Zugangsdaten erforderlich.');
  return new Promise((resolve, reject) => {
    const req = https.request(address, { method, ca: ca ? [...tls.rootCertificates, ca] : undefined, rejectUnauthorized: true,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers } }, (res) => {
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; if (raw.length > 64 * 1024) req.destroy(new Error('Antwort zu groß.')); });
      res.on('end', () => {
        if (res.statusCode !== 200) { reject(new Error('Kopplung fehlgeschlagen; Einladung und Broker-Verbindung prüfen.')); return; }
        try { resolve(JSON.parse(raw)); } catch { reject(new Error('Ungültige Antwort.')); }
      });
      res.on('error', reject);
    });
    const timer = setTimeout(() => req.destroy(new Error('Zeitüberschreitung. Derselbe Kopplungsversuch kann wiederholt werden.')), 15_000);
    req.on('close', () => clearTimeout(timer)); req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
export async function pairWorker(store, invitation) {
  const identity = store.get('installation', 'self');
  if (identity?.role !== 'worker') throw new Error('Worker zuerst initialisieren.');
  if (store.get('connection', 'central')) throw new Error('Worker bereits gekoppelt.');
  if (!Array.isArray(invitation.features) || !FEATURES.every((feature) => invitation.features.includes(feature))) throw new Error('Zentrale und Worker benötigen dieselbe aktuelle Protokollfassung; eine frische Einladung der neuen Zentrale verwenden.');
  if (invitation.version !== 1 || invitation.expiresAt < Date.now() || typeof invitation.ca !== 'string') throw new Error('Einladung ungültig oder abgelaufen.');
  const key = crypto.createHash('sha256').update(invitation.token).digest('hex');
  const attempt = store.transaction(() => store.get('pairing', key) || store.put('pairing', key, { workerId: identity.workerId, name: identity.name, pairingRequestId: crypto.randomUUID() }));
  const result = await requestJson(new URL('/api/distributed-pair', invitation.url), { ca: invitation.ca, token: invitation.token, body: attempt });
  if (!Array.isArray(result.features) || !FEATURES.every((feature) => result.features.includes(feature)) || result.version !== 1 || result.workerId !== identity.workerId || result.pairingRequestId !== attempt.pairingRequestId || result.ca !== invitation.ca || result.username !== result.registrationId || result.clientId !== result.registrationId || typeof result.password !== 'string' || result.password.length < 32 || new URL(result.brokerUrl).protocol !== 'mqtts:') throw new Error('Ungültige Kopplungsantwort.');
  requireId(result.registrationId); requireId(result.installationId);
  store.transaction(() => { store.put('connection', 'central', { ...result, publicUrl: invitation.url }); store.delete('pairing', key); });
  return { workerId: identity.workerId, registrationId: result.registrationId, paired: true };
}
export async function runDistributed(args, { output = console.log } = {}) {
  const [action, ...rest] = args;
  if (!action || ['help', '--help'].includes(action)) { output(HELP); return; }
  if (!Object.hasOwn(ACTION_OPTIONS, action)) throw new Error(HELP);
  const o = options(rest, ['root', ...ACTION_OPTIONS[action]]);
  if (action === 'discover') { output(JSON.stringify(await discoverWorkers(o.ranges?.split(',')), null, 2)); return; }
  if (action === 'package') {
    if (o.layout && !['flat', 'nested'].includes(o.layout)) throw new Error('--layout flat|nested erforderlich.');
    output(JSON.stringify(createWorkerPackage({ destination: o.out, kind: o.kind, name: o.name, flatInstallation: o.layout === 'flat', secretFiles: o['secrets-map'] ? JSON.parse(fs.readFileSync(o['secrets-map'], 'utf8')) : {} }), null, 2)); return;
  }
  if (!o.root || !path.isAbsolute(o.root)) throw new Error('--root mit absolutem Installationsverzeichnis erforderlich.');
  const store = new InstallationStore(o.root);
  let serving = false;
  try {
    if (action === 'worker-config') {
      const slots = Number(o.slots);
      if (store.get('installation', 'self')?.role !== 'worker' || !Number.isInteger(slots) || slots < 1 || slots > 1000) throw new Error('Worker und 1–1000 Agentenplätze erforderlich.');
      store.put('worker-settings', 'capacity', { slots }); output('Projektübergreifende Kapazität gespeichert.');
    }
    else if (action === 'import-legacy') output(JSON.stringify(importLegacyCandidates(store, JSON.parse(fs.readFileSync(o.file, 'utf8'))), null, 2));
    else if (action === 'project-create') output(JSON.stringify(createProject(store, JSON.parse(fs.readFileSync(o.file, 'utf8'))), null, 2));
    else if (action === 'project-update') output(JSON.stringify(updateProject(store, o.project, Number(o.expected), JSON.parse(fs.readFileSync(o.file, 'utf8'))), null, 2));
    else if (action === 'project-assign') { assignProject(store, o.project, o.registration); output('Projekt zur Verteilung gespeichert.'); }
    else if (action === 'project-bind') output(JSON.stringify(bindProject(store, o.project, { clone: o.clone, worktrees: o.worktrees, secretsFile: o.secrets || null, agentConfigFile: o.agents || null }), null, 2));
    else if (action === 'project-list') output(JSON.stringify(store.list('project').map((p) => ({ ...p, configuredLocally: Boolean(store.get('project-binding', p.projectId)) })), null, 2));
    else if (action === 'project-export') {
      const project = store.get('project', requireId(o.project));
      if (!project || !o.out) throw new Error('Bekanntes Projekt und --out erforderlich.');
      fs.writeFileSync(o.out, JSON.stringify(project, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      output('Gemeinsame Definition exportiert; keine lokalen Pfade oder Zugänge.');
    } else if (action === 'project-consent') { consentProjectTransfer(store, o.project, o.central, Number(o.expected)); output('Explizite Übernahme für diesen Konfigurationsstand vorbereitet.'); }
    else if (action === 'project-adopt') output(JSON.stringify(adoptProject(store, JSON.parse(fs.readFileSync(o.file, 'utf8')), Number(o.expected)), null, 2));
    else if (action === 'dispatcher') {
      const self = store.get('installation', 'self'), token = store.get('private', 'ui-token')?.value;
      if (self?.role !== 'central' || !token) throw new Error('Laufende Zentrale erforderlich.');
      await requestJson(new URL('/api/distributed-dispatcher', o.url || self.publicUrl), { ca: fs.readFileSync(path.join(store.root, 'tls/ca.crt')), headers: { 'X-Orchestrator-Token': token }, body: { projectId: requireId(o.project), registrationId: requireId(o.registration) } });
      output('Projekt-Dispatcher zugeordnet.');
    } else if (['dispatcher-transfer', 'dispatcher-abort'].includes(action)) {
      const self = store.get('installation', 'self'), token = store.get('private', 'ui-token')?.value;
      if (self?.role !== 'central' || !token) throw new Error('Laufende Zentrale erforderlich.');
      await requestJson(new URL('/api/distributed-' + action, o.url || self.publicUrl), { ca: fs.readFileSync(path.join(store.root, 'tls/ca.crt')), headers: { 'X-Orchestrator-Token': token },
        body: { projectId: requireId(o.project), ...(action === 'dispatcher-transfer' ? { registrationId: requireId(o.registration), requestId: crypto.randomUUID() } : {}) } });
      output(action === 'dispatcher-transfer' ? 'Kontrollierter Dispatcher-Wechsel angefordert.' : 'Vorbereitung des Dispatcher-Wechsels abgebrochen.');
    } else if (action === 'submit') {
      const task = JSON.parse(fs.readFileSync(o.file, 'utf8'));
      output(JSON.stringify(submitTask(store, requireId(o.project), task)));
    } else if (action === 'handoff') {
      const self = store.get('installation', 'self'), token = store.get('private', 'ui-token')?.value;
      if (self?.role !== 'central' || !token || !o.to || ['change-binding', 'keep-paused'].some((key) => o[key] !== undefined && !['true', 'false'].includes(o[key]))) throw new Error('Laufende Zentrale, Ziel und boolesche Übergabeoptionen erforderlich.');
      const target = o.to === 'pool' ? { kind: 'pool' } : { kind: 'worker', workerId: requireId(o.to) };
      await requestJson(new URL('/api/distributed-handoff', o.url || self.publicUrl), { ca: fs.readFileSync(path.join(store.root, 'tls/ca.crt')), headers: { 'X-Orchestrator-Token': token },
        body: { projectId: requireId(o.project), taskId: requireId(o.task), target, changeBinding: o['change-binding'] === 'true', paused: o['keep-paused'] === 'true', requestId: crypto.randomUUID() } });
      output('Gesicherte Übergabe angefordert; Push und Freigabe bleiben erforderlich.');
    } else if (action === 'redistribute') {
      const self = store.get('installation', 'self'), token = store.get('private', 'ui-token')?.value;
      if (self?.role !== 'central' || !token || !o.to) throw new Error('Laufende Zentrale und Ziel erforderlich.');
      const target = o.to === 'pool' ? { kind: 'pool' } : { kind: 'worker', workerId: requireId(o.to) };
      await requestJson(new URL('/api/distributed-redistribute', o.url || self.publicUrl), { ca: fs.readFileSync(path.join(store.root, 'tls/ca.crt')), headers: { 'X-Orchestrator-Token': token },
        body: { projectId: requireId(o.project), taskId: requireId(o.task), target, changeBinding: o['change-binding'] === 'true' } });
      output('Neuverteilung vorgemerkt; Prüfung und Bestätigung bleiben erforderlich.');
    } else if (action === 'task-pause') {
      output(JSON.stringify(pauseTask(store, requireId(o.project), requireId(o.task), o.state)));
    } else if (action === 'pause') {
      if (!['active', 'paused'].includes(o.state) || o.force !== undefined && !['true', 'false'].includes(o.force)) throw new Error('--state active|paused und optional --force true|false erforderlich.');
      output(JSON.stringify(pauseWorker(store, { registrationId: o.registration, desired: o.state, force: o.force === 'true' })));
    }
    else if (action === 'init-central') output(JSON.stringify(await prepareCentral(store, { hostname: o.host, publicUrl: o['public-url'], mqttPort: o['mqtt-port'] ?? 4713, port: o.port ?? 4710 }), null, 2));
    else if (action === 'init-worker') output(JSON.stringify(initializeWorker(store, o.name), null, 2));
    else if (action === 'invite') {
      if (!o.out) throw new Error('--out erforderlich.');
      const invitation = createInvitation(store, undefined, o.legacy || null);
      fs.writeFileSync(o.out, JSON.stringify(invitation, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      output('Einladung gespeichert (zehn Minuten gültig).');
    } else if (action === 'pair') {
      if (!o.invitation) throw new Error('--invitation erforderlich.');
      output(JSON.stringify(await pairWorker(store, JSON.parse(fs.readFileSync(o.invitation, 'utf8'))), null, 2));
    } else if (action === 'unpair') {
      if (store.get('installation', 'self')?.role !== 'worker') throw new Error('Worker erforderlich.');
      if (store.list('dispatcher-barrier').length) throw new Error('Dispatcher-Wechsel zuerst abschließen.');
      if (store.list('execution').some((e) => e.origin !== 'local' && !['completed', 'released'].includes(e.state)) || store.list('queue-task').some((t) => t.state !== 'completed')) throw new Error('Verteilte Aufträge zuerst abgleichen.');
      store.transaction(() => {
        if (store.list('project-transfer').some(p => p.state === 'pending')) throw new Error('Projektübertragung zuerst auf der Zentrale entscheiden lassen.');
        store.delete('connection', 'central');
        for (const row of store.pending()) store.acknowledge(row.id);
      });
      output('Lokale Kopplung entfernt. Zentralen Zugang gegebenenfalls separat widerrufen.');
    } else if (action === 'revoke') {
      const identity = store.get('installation', 'self');
      if (identity?.role !== 'central' || !o.registration) throw new Error('Zentrale und --registration erforderlich.');
      const token = store.get('private', 'ui-token')?.value;
      if (!token) throw new Error('Zentraldienst zuerst starten.');
      await requestJson(new URL('/api/distributed-revoke', o.url || identity.publicUrl), {
        ca: fs.readFileSync(path.join(store.root, 'tls/ca.crt')), headers: { 'X-Orchestrator-Token': token }, body: { registrationId: requireId(o.registration) },
      });
      output('Kopplung widerrufen.');
    } else if (action === 'status') {
      const identity = store.get('installation', 'self');
      output(JSON.stringify({ role: identity?.role, installationId: identity?.installationId, workerId: identity?.workerId,
        paired: Boolean(store.get('connection', 'central')), workers: store.list('registration').map(({ registrationId, workerId, name, state, presence }) => ({ registrationId, workerId, name, state, presence })) }, null, 2));
    } else if (action === 'serve') {
      const { serveInstallation } = await import('./service.mjs');
      const service = await serveInstallation(store, { host: o.bind, port: o.port ? portNumber(o.port) : undefined });
      // The URL intentionally excludes the UI token and respects existing secret references.
      output(`ardai ${store.get('installation', 'self').role}: Port ${service.port}; UI-Zugang aus ${service.tokenFile || 'ARDAI_UI_TOKEN'}.`);
      serving = true;
      let stopping = false;
      await new Promise((resolve) => {
        for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
          if (stopping) return; stopping = true;
          try { await service.close(); } finally { store.close(); resolve(); }
        });
      });
    } else throw new Error(HELP);
  } finally { if (!serving) store.close(); }
}
