import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STATUS_INTERVAL_MS, TASKS_INTERVAL_MS, PROTOCOL_VERSION, COMMANDS, POLL_WAIT_MS } from './protocol.mjs';

// Verbindung eines Workers zur Zentrale (ardai cloud). Der Worker verbindet sich immer ausgehend; die Zentrale muss ihn nie erreichen.
// Er meldet Fähigkeiten (beim Verbinden), alle 60 s seinen Stand, alle 180 s die Aufgabenliste und Zustandswechsel sofort.
// Ist die Zentrale nicht erreichbar, arbeitet der Worker unverändert weiter; Fehler stehen nur in der Anzeige.
// Das Token liegt in einer eigenen Datei (Modus 0600) und wird nie ausgegeben oder protokolliert.

export function normalizeCenterUrl(input) {
  const parsed = new URL(String(input || '').trim());
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Adresse der Zentrale muss mit http:// oder https:// beginnen.');
  parsed.search = ''; parsed.hash = '';
  parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  return parsed.href.replace(/\/$/, '');
}

// http:// ist nur für die eigene Maschine (localhost) unbedenklich; sonst läuft das Token im Klartext durch das Netz.
export const isInsecureUrl = (url) => { try { const u = new URL(url); return u.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname); } catch { return false; } };

export function createWorkerLink({ configFile, tokenFile, collect, version = '', defaultName = '', fetchImpl = globalThis.fetch, now = Date.now, log = () => {}, statusMs = STATUS_INTERVAL_MS, tasksMs = TASKS_INTERVAL_MS, timeoutMs = 15_000, pollWaitMs = POLL_WAIT_MS, onCommand = null, onProjects = null, onQueue = null } = {}) {
  const read = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
  const config = read(configFile, {});
  if (!config.workerId) { config.workerId = crypto.randomUUID(); persist(); }
  let token = ''; try { token = fs.readFileSync(tokenFile, 'utf8').trim(); } catch { /* nicht verbunden */ }
  const live = { lastOkAt: null, lastError: '', revoked: false, helloSent: false, centerId: config.centerId || '' };
  let timers = [], queue = [], debounce = null, busy = Promise.resolve();
  let pollGen = 0, pollAbort = null; const acks = [];

  function persist() {
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    const tmp = `${configFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(config)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, configFile);
  }
  const name = () => config.name || defaultName || os.hostname();
  const connected = () => Boolean(config.url && token) && !live.revoked;

  async function post(pathname, body, bearer, limitMs = timeoutMs, abort = null) {
    const response = await fetchImpl(`${config.url}${pathname}`, {
      method: 'POST', redirect: 'error', signal: abort ? AbortSignal.any([AbortSignal.timeout(limitMs), abort]) : AbortSignal.timeout(limitMs),
      headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify(body),
    });
    let json = null; try { json = await response.json(); } catch { /* keine JSON-Antwort */ }
    return { status: response.status, json };
  }

  async function send(message) {
    if (!connected()) return false;
    try {
      const { status, json } = await post('/cloud/v1/report', { protocolVersion: PROTOCOL_VERSION, ...message }, token);
      if (status === 401) { live.revoked = true; live.lastError = 'Die Zentrale hat die Verbindung widerrufen. Neu verbinden.'; return false; }
      if (status !== 200 || !json?.ok) { live.lastError = json?.message || `Antwort ${status}`; return false; }
      live.lastOkAt = new Date(now()).toISOString(); live.lastError = '';
      // Die Antwort auf einen Statusbericht nennt die aktuellen Projektrevisionen der Zentrale (so merkt der Worker eine neue Fassung auch ohne Benachrichtigung).
      if (message.type === 'status' && json.queue && onQueue) Promise.resolve().then(() => onQueue(json.queue)).catch((e) => log(`Warteschlange: ${e.message}`));
      if (message.type === 'status' && Array.isArray(json.projects) && onProjects) Promise.resolve().then(() => onProjects(json.projects)).catch((e) => log(`Projektabgleich: ${e.message}`));
      return true;
    } catch (error) { live.lastError = describeError(error); return false; }
  }

  const sendHello = async () => { live.helloSent = await send({ type: 'hello', name: name(), version, capabilities: collect.capabilities() }); return live.helloSent; };
  const sendStatus = async () => { if (!live.helloSent && !(await sendHello())) return false; return send({ type: 'status', status: collect.status() }); };
  const sendTasks = async () => { if (!live.helloSent && !(await sendHello())) return false; return send({ type: 'tasks', tasks: collect.tasks() }); };
  const describeError = (error) => (error.name === 'TimeoutError' ? 'Zeitüberschreitung' : (error.cause?.code || error.message));

  // Befehle der Zentrale: lange offene Anfrage, die Antwort kommt sofort, sobald ein Befehl vorliegt (sonst nach pollWaitMs leer).
  // Nur die bekannten Befehle werden ausgeführt; das Ergebnis geht mit der nächsten Anfrage zurück.
  async function runCommand(command) {
    let ok = true, message = '';
    try {
      if (!COMMANDS.includes(command?.type)) throw new Error('Unbekannter Befehl.');
      log(`Befehl der Zentrale: ${command.type}`);
      if (command.type === 'disconnect') {
        acks.push({ id: command.id, ok: true, message: 'Worker trennt die Verbindung.' });
        await post('/cloud/v1/poll', { protocolVersion: PROTOCOL_VERSION, acks: acks.splice(0), waitMs: 0 }, token, 10_000).catch(() => {});
        await api.disconnect();
        return;
      }
      message = String((await onCommand?.({ type: command.type })) ?? 'ok');
    } catch (error) { ok = false; message = error.message; log(`Befehl der Zentrale (${command?.type}) fehlgeschlagen: ${error.message}`); }
    acks.push({ id: String(command?.id || ''), ok, message: message.slice(0, 300) });
  }
  async function pollLoop(gen) {
    let failures = 0;
    while (gen === pollGen && connected()) {
      const sending = acks.splice(0);
      try {
        pollAbort = new AbortController();
        const { status, json } = await post('/cloud/v1/poll', { protocolVersion: PROTOCOL_VERSION, acks: sending, waitMs: pollWaitMs }, token, pollWaitMs + 10_000, pollAbort.signal);
        if (gen !== pollGen) return;
        if (status === 401) { live.revoked = true; live.lastError = 'Die Zentrale hat die Verbindung widerrufen. Neu verbinden.'; return; }
        if (status !== 200 || !json?.ok) throw new Error(json?.message || `Antwort ${status}`);
        failures = 0; live.lastOkAt = new Date(now()).toISOString(); live.lastError = '';
        for (const command of Array.isArray(json.commands) ? json.commands.slice(0, 10) : []) { await runCommand(command); if (gen !== pollGen) return; }
      } catch (error) {
        acks.unshift(...sending);
        if (gen !== pollGen) return;
        failures += 1; live.lastError = describeError(error);
        await new Promise((resolve) => { const t = setTimeout(resolve, Math.min(60_000, 1000 * 2 ** Math.min(failures, 6))); t.unref?.(); });
      }
    }
  }
  const serial = (fn) => { busy = busy.then(fn, fn).catch(() => {}); return busy; };

  const api = {
    snapshot() {
      return { configured: Boolean(config.url), connected: connected(), url: config.url || '', name: name(), workerId: config.workerId,
        centerId: live.centerId, lastOkAt: live.lastOkAt, lastError: live.lastError, revoked: live.revoked, insecure: isInsecureUrl(config.url), pull: config.pull === true };
    },

    // Kopplung mit dem Code, den der angemeldete Mensch an der Zentrale erzeugt hat.
    async connect({ url, code }) {
      const base = normalizeCenterUrl(url);
      const previous = { url: config.url, name: config.name };
      config.url = base;
      try {
        const { status, json } = await post('/cloud/v1/pair', { code: String(code || '').trim(), workerId: config.workerId, name: name() });
        if (status !== 200 || !json?.ok || typeof json.token !== 'string') throw new Error(json?.message || `Die Zentrale antwortete mit ${status}.`);
        fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
        fs.writeFileSync(tokenFile, `${json.token}\n`, { mode: 0o600 });
        token = json.token; config.centerId = String(json.centerId || ''); live.centerId = config.centerId;
        persist();
      } catch (error) {
        config.url = previous.url; if (!config.url) delete config.url;
        throw new Error(error.name === 'TimeoutError' ? 'Zentrale nicht erreichbar (Zeitüberschreitung).' : error.cause?.code ? `Zentrale nicht erreichbar (${error.cause.code}).` : error.message);
      }
      live.revoked = false; live.helloSent = false; live.lastError = '';
      await serial(async () => { await sendHello(); await sendStatus(); await sendTasks(); });
      api.start();
      return api.snapshot();
    },

    async disconnect() {
      if (connected()) await send({ type: 'event', kind: 'disconnected', text: 'Vom Worker getrennt.' });
      api.stop();
      token = ''; try { fs.rmSync(tokenFile, { force: true }); } catch { /* bereits weg */ }
      delete config.url; delete config.centerId; delete config.pull; live.centerId = ''; live.helloSent = false; live.revoked = false; live.lastError = '';
      persist();
    },

    // Zustandswechsel sofort melden (kurz gebündelt): Start, Ende, Frage, Fehler, Sperre.
    notify(kind, task = '', text = '') {
      if (!connected()) return;
      queue.push({ kind: String(kind).slice(0, 40), task: String(task).slice(0, 60), text: String(text).slice(0, 300) });
      queue = queue.slice(-20);
      if (debounce) return;
      debounce = setTimeout(() => {
        debounce = null;
        const events = queue; queue = [];
        serial(async () => { for (const e of events) await send({ type: 'event', ...e }); await sendStatus(); await sendTasks(); });
      }, 1000);
      debounce.unref?.();
    },

    // Schalter: Tickets aus der Warteschlange der Zentrale ziehen (Standard aus).
    setPull(enabled) { if (enabled === true) config.pull = true; else delete config.pull; persist(); },

    // Authentifizierte Anfrage an die Zentrale (Projekte, Warteschlange). Fehler tragen die Meldung der Zentrale, bei Konflikten auch den Code.
    async request(pathname, body = {}) {
      if (!connected()) throw new Error('Nicht mit einer Zentrale verbunden.');
      let result;
      try { result = await post(pathname, { protocolVersion: PROTOCOL_VERSION, ...body }, token, 60_000); }
      catch (error) { throw new Error(`Zentrale nicht erreichbar (${describeError(error)}).`); }
      if (result.status === 401) { live.revoked = true; live.lastError = 'Die Zentrale hat die Verbindung widerrufen. Neu verbinden.'; throw new Error(live.lastError); }
      if (result.status !== 200 || !result.json?.ok) { const e = new Error(result.json?.message || `Antwort ${result.status}`); e.code = result.json?.code || ''; throw e; }
      return result.json;
    },

    refresh() { return serial(async () => { await sendHello(); await sendStatus(); await sendTasks(); }); },

    start() {
      api.stop();
      if (!connected()) return;
      timers = [setInterval(() => serial(sendStatus), statusMs), setInterval(() => serial(sendTasks), tasksMs)];
      timers.forEach((t) => t.unref?.());
      serial(async () => { await sendStatus(); });
      pollLoop(++pollGen).catch(() => {});
    },
    stop() { pollGen += 1; pollAbort?.abort(); timers.forEach(clearInterval); timers = []; if (debounce) { clearTimeout(debounce); debounce = null; } },
  };
  return api;
}
