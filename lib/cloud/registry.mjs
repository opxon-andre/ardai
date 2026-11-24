import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cleanCapabilities, cleanStatus, cleanTasks, cleanEvent, EVENT_LIMIT, workerState, COMMANDS, COMMAND_TTL_MS } from './protocol.mjs';

// Verzeichnis der verbundenen Worker in der Zentrale. Gespeichert wird in einer Datei (atomar geschrieben, höchstens alle paar
// Sekunden): Registrierung, Fähigkeiten und der zuletzt gemeldete Stand, damit die Anzeige nach einem Neustart der Zentrale nicht
// leer ist. Tokens werden nie im Klartext gespeichert (nur SHA-256), Kopplungscodes nur im Speicher.

const PAIR_TTL_MS = 10 * 60_000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const WRITE_GAP_MS = 3000;
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function createRegistry({ file = null, now = Date.now } = {}) {
  let data = { version: 1, centerId: crypto.randomUUID(), workers: {} };
  try { const stored = JSON.parse(fs.readFileSync(file, 'utf8')); if (stored?.version === 1 && stored.workers) data = stored; } catch { /* erster Start */ }
  const codes = new Map(); // Kopplungscode -> { expires, by }
  let lastWrite = 0, timer = null;

  const flush = () => {
    clearTimeout(timer); timer = null;
    if (!file) return;
    lastWrite = now();
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(data)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch { /* der nächste Versuch schreibt erneut */ }
  };
  const save = () => {
    if (!file || timer) return;
    const wait = Math.max(0, WRITE_GAP_MS - (now() - lastWrite));
    if (!wait) return flush();
    timer = setTimeout(flush, wait); timer.unref?.();
  };
  const prune = () => { for (const [code, entry] of codes) if (entry.expires <= now()) codes.delete(code); };
  // Befehle an Worker: nur im Speicher (ein Neustart der Zentrale verwirft sie bewusst); höchstens ein Befehl je Art offen.
  const pending = new Map(); // workerId -> [{ id, type, at }]
  const waiters = new Map(); // workerId -> Funktion, die die wartende Anfrage beendet
  const iso = () => new Date(now()).toISOString();
  const addEvent = (worker, kind, text) => { (worker.events ||= []).unshift({ at: iso(), kind, task: '', text: String(text).slice(0, 300) }); worker.events.length = Math.min(worker.events.length, EVENT_LIMIT); };
  const dropExpired = (workerId) => {
    const list = pending.get(workerId); if (!list) return [];
    const live = list.filter((c) => now() - c.at < COMMAND_TTL_MS);
    for (const c of list) if (!live.includes(c) && data.workers[workerId]?.lastCommand?.id === c.id) Object.assign(data.workers[workerId].lastCommand, { ok: false, message: 'Nicht abgeholt, verfallen.' });
    if (live.length) pending.set(workerId, live); else pending.delete(workerId);
    return live;
  };

  return {
    get centerId() { return data.centerId; },
    flush,

    // Neuer Kopplungscode (einmalig, 10 Minuten). Der angemeldete Mensch gibt ihn am Worker ein.
    issueCode(by = '') {
      prune();
      const bytes = crypto.randomBytes(8);
      const raw = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
      const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
      codes.set(code, { expires: now() + PAIR_TTL_MS, by: String(by).slice(0, 80) });
      return { code, expiresAt: new Date(now() + PAIR_TTL_MS).toISOString() };
    },

    // Löst einen Code ein: legt den Worker an (oder koppelt ihn neu) und gibt das Token einmalig zurück.
    pair({ code, workerId, name }) {
      prune();
      const key = String(code || '').trim().toUpperCase();
      const entry = codes.get(key);
      if (!entry) throw new Error('Kopplungscode ungültig oder abgelaufen.');
      if (!UUID.test(String(workerId || ''))) throw new Error('workerId ungültig.');
      codes.delete(key);
      const token = `ardc_${crypto.randomBytes(32).toString('base64url')}`;
      const existing = data.workers[workerId];
      data.workers[workerId] = {
        ...(existing || { status: null, tasks: [], events: [], capabilities: null }),
        id: workerId, name: String(name || '').slice(0, 80) || 'worker', tokenHash: sha(token),
        registeredAt: existing?.registeredAt || new Date(now()).toISOString(), pairedBy: entry.by, lastSeenAt: new Date(now()).toISOString(),
      };
      save();
      return { token, centerId: data.centerId };
    },

    // Worker zum Bearer-Token; null bei unbekanntem Token. Konstante Laufzeit je Vergleich.
    authenticate(token) {
      if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
      const hash = Buffer.from(sha(token));
      for (const worker of Object.values(data.workers)) {
        const known = Buffer.from(worker.tokenHash);
        if (known.length === hash.length && crypto.timingSafeEqual(known, hash)) return worker.id;
      }
      return null;
    },

    // Bericht eines Worker: hello, status, tasks oder event. Gibt die Antwort für den Worker zurück.
    report(workerId, message) {
      const worker = data.workers[workerId];
      if (!worker) throw new Error('Unbekannter Worker.');
      const at = new Date(now()).toISOString();
      worker.lastSeenAt = at;
      const type = message?.type;
      if (type === 'hello') {
        worker.capabilities = cleanCapabilities(message.capabilities);
        if (typeof message.name === 'string' && message.name.trim()) worker.name = message.name.trim().slice(0, 80);
        worker.version = String(message.version || '').slice(0, 40);
        worker.helloAt = at;
      } else if (type === 'status') { worker.status = cleanStatus(message.status); worker.statusAt = at; }
      else if (type === 'tasks') { worker.tasks = cleanTasks(message.tasks); worker.tasksAt = at; }
      else if (type === 'event') { (worker.events ||= []).unshift({ at, ...cleanEvent(message) }); worker.events.length = Math.min(worker.events.length, EVENT_LIMIT); }
      else throw new Error('Unbekannter Nachrichtentyp.');
      save();
      return { ok: true, serverTime: at, centerId: data.centerId, blocked: worker.blocked === true };
    },

    remove(workerId) { const had = Object.hasOwn(data.workers, workerId); if (had) { delete data.workers[workerId]; save(); } pending.delete(workerId); waiters.get(workerId)?.(); return had; },

    // Befehl für einen Worker vormerken; er wird beim nächsten (oder gerade laufenden) Abruf zugestellt.
    sendCommand(workerId, type, by = '') {
      const worker = data.workers[workerId];
      if (!worker) throw new Error('Worker unbekannt.');
      if (!COMMANDS.includes(type)) throw new Error('Befehl unbekannt.');
      const list = dropExpired(workerId);
      const same = list.find((c) => c.type === type);
      if (same) return same.id;
      if (list.length >= 10) throw new Error('Zu viele offene Befehle für diesen Worker.');
      const command = { id: crypto.randomUUID(), type, at: now() };
      pending.set(workerId, [...list, command]);
      worker.lastCommand = { id: command.id, type, sentAt: iso(), by: String(by).slice(0, 80), ackAt: null, ok: null, message: '' };
      addEvent(worker, 'command-sent', type);
      save();
      waiters.get(workerId)?.();
      return command.id;
    },

    // Stiller Anstoß (z. B. "Projekte abgleichen"): wie ein Befehl zugestellt, aber ohne "Letzter Befehl" oder Ereignis.
    nudge(workerId, type) {
      if (!data.workers[workerId] || !COMMANDS.includes(type)) return false;
      const list = dropExpired(workerId);
      if (!list.some((c) => c.type === type)) pending.set(workerId, [...list, { id: crypto.randomUUID(), type, at: now() }]);
      waiters.get(workerId)?.();
      return true;
    },

    // Abruf eines Workers (Long-Poll): nimmt Quittungen entgegen und liefert offene Befehle; ist keiner offen, wartet er bis zu
    // waitMs auf einen neuen. Jeder Abruf zählt als Lebenszeichen.
    async poll(workerId, { acks = [], waitMs = 0, signal } = {}) {
      const worker = data.workers[workerId];
      if (!worker) throw new Error('Unbekannter Worker.');
      worker.lastSeenAt = iso();
      let changed = false;
      for (const ack of (Array.isArray(acks) ? acks : []).slice(0, 10)) {
        const last = worker.lastCommand;
        if (!last || ack?.id !== last.id) continue;
        Object.assign(last, { ackAt: iso(), ok: ack.ok === true, message: String(ack.message || '').slice(0, 300) });
        addEvent(worker, 'command', `${last.type}: ${last.ok ? 'ok' : 'Fehler'}${last.message ? ` – ${last.message}` : ''}`);
        changed = true;
      }
      if (changed) save();
      let list = dropExpired(workerId);
      if (!list.length && waitMs > 0 && !signal?.aborted) {
        await new Promise((resolve) => {
          waiters.get(workerId)?.();
          let timer = null;
          const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); if (waiters.get(workerId) === done) waiters.delete(workerId); resolve(); };
          timer = setTimeout(done, waitMs); timer.unref?.();
          signal?.addEventListener('abort', done, { once: true });
          waiters.set(workerId, done);
        });
        if (data.workers[workerId]) data.workers[workerId].lastSeenAt = iso();
        list = dropExpired(workerId);
      }
      pending.delete(workerId);
      return { ok: true, commands: list.map(({ id, type }) => ({ id, type })), blocked: worker.blocked === true, serverTime: iso() };
    },
    setBlocked(workerId, blocked) { const w = data.workers[workerId]; if (!w) return false; w.blocked = blocked === true; save(); return true; },

    // Anzeigedaten ohne Token-Hash.
    list() {
      const t = now();
      return Object.values(data.workers).map(({ tokenHash, ...worker }) => ({ ...worker, pendingCommands: dropExpired(worker.id).length, state: workerState(worker, t) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    get(workerId) { const w = data.workers[workerId]; if (!w) return null; const { tokenHash, ...rest } = w; return { ...rest, pendingCommands: dropExpired(workerId).length, state: workerState(w, now()) }; },
  };
}
