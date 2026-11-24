#!/usr/bin/env node
// ardai cloud: die Zentrale. Gleiches Image und gleicher Code wie der Worker, anderer Start (ARDAI_ROLE=central, siehe
// docker/entrypoint.mjs). Die Zentrale hat keine Agenten, kein Jira, kein Git und kein Projekt: Sie nimmt die Meldungen der
// Worker an und zeigt sie an. Konfiguration nur über Umgebungsvariablen (Secrets als *_FILE), siehe deploy/central/.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer } from './lib/server.mjs';
import { createAuth } from './lib/auth.mjs';
import { loadEnvironment, uiEnvironment } from './lib/environment.mjs';
import { makeT } from './lib/i18n.mjs';
import { log, installProcessDiagnostics } from './lib/util.mjs';
import { DEFAULT_BRAND } from './lib/brand.mjs';
import { createRegistry } from './lib/cloud/registry.mjs';
import { createProjectStore } from './lib/cloud/project-store.mjs';
import { createQueue } from './lib/cloud/queue.mjs';
import { createCenterApi } from './lib/cloud/center.mjs';
import { buildCenterHtml } from './lib/cloud/ui.mjs';

const loopback = (host) => ['127.0.0.1', 'localhost', '::1'].includes(host);

export async function startCentral({ env = process.env } = {}) {
  loadEnvironment({ cwd: process.cwd(), env });
  installProcessDiagnostics({ name: 'ardai cloud (Zentrale)', describe: () => `Worker ${registry?.list().length ?? 0}` });
  const language = env.ARDAI_LANGUAGE === 'en' ? 'en' : 'de';
  const brand = DEFAULT_BRAND;
  const t = makeT(language, brand);
  const ui = uiEnvironment({}, env);
  const dataDir = path.resolve(env.ARDAI_DATA_DIR || path.join(os.homedir(), '.ardai-cloud'));
  fs.mkdirSync(dataDir, { recursive: true });

  const tokenFile = path.join(dataDir, 'ui-token');
  let token = env.ARDAI_UI_TOKEN || '';
  if (token && !/^[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error('ARDAI_UI_TOKEN: expected at least 20 URL-safe characters');
  if (!token) {
    try { token = fs.readFileSync(tokenFile, 'utf8').trim(); } catch { /* erster Start */ }
    if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) { token = crypto.randomBytes(18).toString('base64url'); fs.writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 }); }
  }

  const auth = createAuth({ env, key: crypto.createHmac('sha256', token).update('ardai-session-v1').digest(), log, brand, language });
  if (!auth && !loopback(ui.host)) throw new Error('Die Zentrale ist von außen erreichbar, aber ohne Anmeldung: ARDAI_OIDC_* (Gruppe ardai-cloud) oder ARDAI_ADMIN_PASSWORD(_FILE) konfigurieren.');
  if (auth) log(`Anmeldung aktiv: ${[auth.config.adminPassword && 'lokaler Admin', auth.oidc && `OIDC (${auth.config.oidc.issuer}, Gruppe ${auth.config.oidc.group})`].filter(Boolean).join(' + ')}`);

  const registry = createRegistry({ file: path.join(dataDir, 'cloud-registry.json') });
  const projects = createProjectStore({ file: path.join(dataDir, 'cloud-projects.json') });
  const queue = createQueue({ file: path.join(dataDir, 'cloud-queue.json') });
  const center = createCenterApi({ registry, projects, queue, log });
  const page = (view) => (tok) => buildCenterHtml({ token: tok, view, brand, language });

  const server = await startServer({
    ...ui, auth, token, t, log,
    page: page('jobs'), fragment: () => '',
    pages: { '/workers': page('workers'), '/projects': page('projects'), '/queue': page('queue') },
    publicRoutes: (ctx) => center.handle(ctx),
    getData: async (action) => { if (action === 'cloud') return center.overview(); if (action === 'cloud-queue') {
        const names = new Map(projects.list().map((p) => [p.id, p.name]));
        return { projects: projects.list({ accepted: true }).map(({ id, name }) => ({ id, name })), entries: queue.list().map((e) => ({ ...e, projectName: names.get(e.project) || '?' })) };
      }
      if (action === 'cloud-projects') { const workers = registry.list(); return { projects: projects.list().map((p) => ({ ...p, workers: workers.map((w) => { const s = (w.status?.projects || []).find((x) => x.id === p.id); return s ? { name: w.name, revision: s.revision, status: s.status, state: w.state } : null; }).filter(Boolean) })) }; } throw new Error('Unbekannte Abfrage.'); },
    onAction: async (action, body) => {
      if (action === 'cloud-pair-code') { const issued = registry.issueCode('ui'); return { message: 'Kopplungscode erzeugt (10 Minuten gültig).', data: issued }; }
      if (action === 'cloud-command') { registry.sendCommand(String(body.id), String(body.type), 'ui'); log.info(`Befehl ${body.type} für Worker ${String(body.id).slice(0, 8)} vorgemerkt`); return 'Befehl vorgemerkt; der Worker holt ihn in wenigen Sekunden ab.'; }
      if (action === 'cloud-project-accept') {
        const accepted = projects.accept(String(body.id), body.password == null ? '' : String(body.password), 'ui');
        for (const w of registry.list()) registry.nudge(w.id, 'sync-projects');
        log.info(`Projekt ${accepted.name} angenommen`);
        return `${accepted.name} angenommen. Worker können es jetzt importieren.`;
      }
      if (action === 'cloud-project-reject') {
        const p = projects.get(String(body.id));
        if (!p || p.status === 'accepted') throw new Error('Nur eingereichte Projekte lassen sich ablehnen.');
        projects.remove(p.id); log.info(`Projekt ${p.name} abgelehnt`);
        return 'Abgelehnt und entfernt.';
      }
      if (action === 'cloud-queue-add') {
        const keys = String(body.keys || '').split(/[\s,;]+/).filter(Boolean);
        const done = queue.add({ projectId: String(body.project || ''), keys, prefer: body.prefer, by: 'ui' });
        log.info(`Warteschlange: ${done.added.length} Ticket(s) eingereiht${done.skipped.length ? `, ${done.skipped.length} schon vorhanden` : ''}`);
        return `${done.added.length} eingereiht${done.skipped.length ? `, schon vorhanden: ${done.skipped.join(', ')}` : ''}.`;
      }
      if (action === 'cloud-queue-handover') { const holder = queue.get(String(body.id))?.claim?.workerId; const e = queue.handOver(String(body.id)); if (holder) registry.nudge(holder, 'sync-projects'); /* der Worker meldet sich sofort und erfährt den Verlust */ log.info(`Ticket ${e.key} übergeben (Reservierung entzogen)`); return 'Reservierung entzogen; das Ticket wartet wieder.'; }
      if (action === 'cloud-queue-requeue') { const e = queue.requeue(String(body.id)); log.info(`Ticket ${e.key} wieder eingereiht`); return 'Wieder eingereiht.'; }
      if (action === 'cloud-queue-remove') { if (!queue.remove(String(body.id))) throw new Error('Eintrag unbekannt.'); return 'Entfernt.'; }
      if (action === 'cloud-project-delete') { queue.removeProject(String(body.id)); if (!projects.remove(String(body.id))) throw new Error('Projekt unbekannt.'); log.info(`Projekt ${String(body.id).slice(0, 8)} gelöscht`); return 'Projekt gelöscht. Worker behalten ihre lokale Kopie.'; }
      if (action === 'cloud-remove') { if (!registry.remove(String(body.id))) throw new Error('Worker unbekannt.'); return 'Worker entfernt.'; }
      throw new Error('Aktion nicht verfügbar.');
    },
  });
  const stop = () => { registry.flush(); projects.flush(); queue.flush(); server.server.close(); };
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stop(); process.exit(0); });
  log(`ardai cloud (Zentrale) läuft auf Port ${server.port}; Daten in ${dataDir}`);
  if (!auth) log(`Ohne Anmeldung: ${server.url}`);
  return { ...server, registry, stop };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startCentral().catch((error) => { console.error(error.message); process.exit(1); });
}
