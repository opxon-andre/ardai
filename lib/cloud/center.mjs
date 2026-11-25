import { MAX_BODY_CHARS, STATUS_INTERVAL_MS, TASKS_INTERVAL_MS, POLL_WAIT_MS } from './protocol.mjs';

// HTTP-Schnittstelle der Zentrale für Worker (ohne Browser-Anmeldung, eigene Authentifizierung) und die Anzeigedaten der Oberfläche.
//   POST /cloud/v1/pair    { code, workerId, name }   → { token }   (Kopplungscode vom angemeldeten Menschen, einmalig)
//   POST /cloud/v1/report  Bearer-Token, { type: hello|status|tasks|event, … }
// Fehlversuche werden verzögert; es gibt keine Sperre (hinter einem Proxy teilen sich alle die Absenderadresse).

const FAILURE_DELAY_MS = 300;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createCenterApi({ registry, projects = null, queue = null, now = Date.now, log = () => {} } = {}) {
  async function handle({ req, res, pathname, send, readText }) {
    if (!pathname.startsWith('/cloud/v1/')) return false;
    const json = (code, body) => send(code, JSON.stringify(body), 'application/json; charset=utf-8');
    if (req.method !== 'POST') { json(405, { ok: false, message: 'POST erwartet.' }); return true; }
    let body;
    try { body = JSON.parse((await readText(req, MAX_BODY_CHARS)) || '{}'); }
    catch (error) { json(error.message === 'Body too large' ? 413 : 400, { ok: false, message: error.message === 'Body too large' ? 'Nachricht zu groß.' : 'Ungültiges JSON.' }); return true; }
    if (!body || typeof body !== 'object' || Array.isArray(body)) { json(400, { ok: false, message: 'Objekt erwartet.' }); return true; }

    if (pathname === '/cloud/v1/pair') {
      try {
        const result = registry.pair({ code: body.code, workerId: body.workerId, name: body.name });
        (log.info || log)(`Worker gekoppelt: ${String(body.name || '').slice(0, 40)} (${req.socket?.remoteAddress || '?'})`);
        json(200, { ok: true, ...result, intervals: { statusMs: STATUS_INTERVAL_MS, tasksMs: TASKS_INTERVAL_MS } });
      } catch (error) { (log.warn || log)(`Kopplung abgelehnt (${req.socket?.remoteAddress || '?'}): ${error.message}`); await wait(FAILURE_DELAY_MS); json(400, { ok: false, message: error.message }); }
      return true;
    }
    if (pathname === '/cloud/v1/report' || pathname === '/cloud/v1/poll' || pathname.startsWith('/cloud/v1/projects/') || pathname.startsWith('/cloud/v1/queue/')) {
      const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1];
      const workerId = registry.authenticate(bearer);
      if (!workerId) { (log.warn || log)(`Meldung mit ungültigem Token abgelehnt (${req.socket?.remoteAddress || '?'})`); await wait(FAILURE_DELAY_MS); json(401, { ok: false, message: 'Token ungültig oder widerrufen.' }); return true; }
      if (pathname.startsWith('/cloud/v1/queue/')) {
        const worker = registry.get(workerId);
        if (!queue || !projects) { json(404, { ok: false, message: 'Die Warteschlange ist hier nicht verfügbar.' }); return true; }
        try {
          if (pathname === '/cloud/v1/queue/claim') {
            // Nur für angenommene Projekte, und nur an Worker, die den aktuellen Stand des Projekts haben.
            const project = projects.get(String(body.projectId || ''));
            if (!project || project.status !== 'accepted') { json(200, { ok: true, entry: null, reason: 'Projekt in der Zentrale nicht angenommen.' }); return true; }
            const known = (worker?.status?.projects || []).find((p) => p.id === project.id);
            if (known && (known.revision < project.revision || ['outdated', 'conflict'].includes(known.status))) { json(200, { ok: true, entry: null, reason: 'Projektstand veraltet.' }); return true; }
            const entry = queue.claim({ workerId, workerName: worker?.name, projectId: project.id, families: body.families });
            if (entry) (log.info || log)(`Ticket ${entry.key} (${project.name}) an ${worker?.name || workerId} vergeben, Epoche ${entry.epoch}`);
            json(200, { ok: true, entry: entry ? { id: entry.id, key: entry.key, epoch: entry.epoch, project: entry.project, prefer: entry.prefer, handoff: entry.handoffText ? { text: entry.handoffText.text, branch: entry.handoffText.branch, commit: entry.handoffText.commit } : null } : null }); return true;
          }
          if (pathname === '/cloud/v1/queue/handoff') {
            queue.setHandoff({ workerId, entryId: String(body.entryId || ''), epoch: body.epoch, text: body.text, branch: body.branch, commit: body.commit });
            json(200, { ok: true }); return true;
          }
          if (pathname === '/cloud/v1/queue/release') {
            const entry = queue.release({ workerId, entryId: String(body.entryId || ''), epoch: body.epoch, outcome: String(body.outcome || '') });
            (log.info || log)(`Ticket ${entry.key}: ${body.outcome} von ${worker?.name || workerId}`);
            json(200, { ok: true, state: entry.state }); return true;
          }
          json(404, { ok: false, message: 'Unbekannte Adresse.' });
        } catch (error) {
          (log.warn || log)(`Warteschlangen-Anfrage von ${worker?.name || workerId} abgelehnt: ${error.message}`);
          json(error.code === 'stale' ? 409 : 400, { ok: false, code: error.code || '', message: error.message });
        }
        return true;
      }
      if (pathname.startsWith('/cloud/v1/projects/')) {
        const worker = registry.get(workerId);
        if (!projects) { json(404, { ok: false, message: 'Projekte sind hier nicht verfügbar.' }); return true; }
        try {
          if (pathname === '/cloud/v1/projects/list') { json(200, { ok: true, projects: projects.list() }); return true; }
          if (pathname === '/cloud/v1/projects/get') {
            const project = projects.get(String(body.id || ''));
            if (!project) { json(404, { ok: false, message: 'Projekt unbekannt.' }); return true; }
            if (project.status !== 'accepted') { json(409, { ok: false, code: 'pending', message: 'Das Projekt wartet noch auf die Annahme in der Zentrale.' }); return true; }
            (log.info || log)(`Projekt ${project.name} (Revision ${project.revision}) an ${worker?.name || workerId} ausgeliefert`);
            json(200, { ok: true, project }); return true;
          }
          if (pathname === '/cloud/v1/projects/put') {
            const result = projects.put({ id: body.id, name: body.name, open: body.open, secrets: body.secrets, baseRevision: body.baseRevision, by: { id: workerId, name: worker?.name } });
            (log.info || log)(`Projekt ${result.name}: Revision ${result.revision}${result.changed ? '' : ' (unverändert)'} von ${worker?.name || workerId}${body.secrets ? ', mit Zugangsdaten' : ''}`);
            if (result.changed && result.status === 'accepted') for (const w of registry.list()) if (w.id !== workerId) registry.nudge(w.id, 'sync-projects');
            json(200, { ok: true, project: result }); return true;
          }
          json(404, { ok: false, message: 'Unbekannte Adresse.' });
        } catch (error) {
          (log.warn || log)(`Projektanfrage von ${worker?.name || workerId} abgelehnt: ${error.message}`);
          json(error.code === 'stale' || error.code === 'exists' ? 409 : error.code === 'unknown' ? 404 : 400, { ok: false, code: error.code || '', message: error.message, ...(error.current ? { current: error.current } : {}) });
        }
        return true;
      }
      if (pathname === '/cloud/v1/poll') {
        const abort = new AbortController();
        res.on('close', () => abort.abort());
        try {
          const result = await registry.poll(workerId, { acks: body.acks, waitMs: Math.min(POLL_WAIT_MS, Math.max(0, Number(body.waitMs) || 0)), signal: abort.signal });
          if (result.commands.length) (log.info || log)(`Befehle an ${registry.get(workerId)?.name || workerId} zugestellt: ${result.commands.map((c) => c.type).join(', ')}`);
          if (!res.writableEnded && !res.destroyed) json(200, result);
        } catch (error) { if (!res.writableEnded && !res.destroyed) json(400, { ok: false, message: error.message }); }
        return true;
      }
      try { const reported = registry.report(workerId, body); const queueInfo = queue && body.type === 'status' ? { queue: queue.renew(workerId, registry.get(workerId)?.status?.claims || []) } : {};
        json(200, { ...reported, ...queueInfo, ...(projects && body.type === 'status' ? { projects: projects.list().map(({ id, revision, status }) => ({ id, revision, status })) } : {}) }); }
      catch (error) { (log.warn || log)(`Meldung von ${workerId} abgelehnt: ${error.message}`); json(400, { ok: false, message: error.message }); }
      return true;
    }
    json(404, { ok: false, message: 'Unbekannte Adresse.' });
    return true;
  }

  // Anzeigedaten: Worker und eine Zeile je Aufgabe über alle Worker. Laufende Aufgaben aus dem 60-Sekunden-Bericht überlagern die
  // Liste (aktueller als die 180-Sekunden-Liste). Zeilen eines unerreichbaren Workers bleiben mit dem letzten Stand stehen.
  function overview() {
    const workers = registry.list();
    const jobs = [];
    for (const w of workers) {
      const running = new Map((w.status?.running || []).map((r) => [r.task, r]));
      const seen = new Set();
      for (const t of w.tasks || []) {
        seen.add(t.id);
        const r = running.get(t.id);
        jobs.push({ ...t, ...(r ? { status: 'running', agent: r.agent || t.agent } : {}), since: r?.since || null, workerId: w.id, worker: w.name, workerState: w.state, dataAt: w.tasksAt || null });
      }
      for (const r of running.values()) if (!seen.has(r.task)) jobs.push({ id: r.task, title: r.title, status: 'running', agent: r.agent, project: '', branch: '', note: '', updatedAt: null, since: r.since, workerId: w.id, worker: w.name, workerState: w.state, dataAt: w.statusAt || null });
    }
    return { centerId: registry.centerId, asOf: new Date(now()).toISOString(), workers, jobs };
  }

  return { handle, overview };
}
