import { MAX_BODY_CHARS, STATUS_INTERVAL_MS, TASKS_INTERVAL_MS, POLL_WAIT_MS } from './protocol.mjs';

// HTTP-Schnittstelle der Zentrale für Worker (ohne Browser-Anmeldung, eigene Authentifizierung) und die Anzeigedaten der Oberfläche.
//   POST /cloud/v1/pair    { code, workerId, name }   → { token }   (Kopplungscode vom angemeldeten Menschen, einmalig)
//   POST /cloud/v1/report  Bearer-Token, { type: hello|status|tasks|event, … }
// Fehlversuche werden verzögert; es gibt keine Sperre (hinter einem Proxy teilen sich alle die Absenderadresse).

const FAILURE_DELAY_MS = 300;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createCenterApi({ registry, now = Date.now, log = () => {} } = {}) {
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
    if (pathname === '/cloud/v1/report' || pathname === '/cloud/v1/poll') {
      const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1];
      const workerId = registry.authenticate(bearer);
      if (!workerId) { (log.warn || log)(`Meldung mit ungültigem Token abgelehnt (${req.socket?.remoteAddress || '?'})`); await wait(FAILURE_DELAY_MS); json(401, { ok: false, message: 'Token ungültig oder widerrufen.' }); return true; }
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
      try { json(200, registry.report(workerId, body)); }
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
