// Anmeldung der Agenten (Claude, Codex) über die Weboberfläche: Status abfragen, Anmeldung starten, Code eingeben, abbrechen.
// ardai startet die Anmeldebefehle der CLIs selbst (im Home des Agenten, also dort, wo auch die Läufe ihre Zugangsdaten suchen)
// und reicht nur die Anmelde-URL und den Gerätecode an die Seite weiter. Zugangsdaten sehen weder ardai noch die Seite:
// sie landen allein in den Dateien der CLI. Der eingegebene Claude-Code wird nur an die CLI durchgereicht und nie protokolliert.
import { spawn } from 'node:child_process';
import { resolveCommand, stringEnv } from './agents.mjs';

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const LOGIN_TIMEOUT_MS = 15 * 60_000; // länger gilt auch der Gerätecode von Codex nicht
const STATUS_TTL_MS = 60_000;
const MAX_OUTPUT = 4000;

// Je Art des Agenten: Statusbefehl, Anmeldebefehl und ob die CLI einen Code von der Eingabe erwartet.
export const LOGIN_KINDS = {
  claude: { status: ['auth', 'status'], login: ['auth', 'login'], takesCode: true },
  codex: { status: ['login', 'status'], login: ['login', '--device-auth'], takesCode: false },
};

// Erste URL und (Codex) Gerätecode aus der Ausgabe der CLI.
export function parseLoginOutput(raw) {
  const text = String(raw || '').replace(ANSI, '');
  const url = text.match(/https:\/\/[^\s"'<>]+/)?.[0] || '';
  const code = text.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4,6}\b/)?.[0] || '';
  return { url, code };
}

// Antwort der Statusbefehle auswerten: Claude liefert JSON, Codex Text ("Logged in using ChatGPT" / "Not logged in").
export function parseStatus(kind, stdout, exitCode) {
  const text = String(stdout || '').replace(ANSI, '').trim();
  if (kind === 'claude') {
    try {
      const value = JSON.parse(text);
      return { loggedIn: value.loggedIn === true, method: String(value.authMethod || ''), plan: String(value.subscriptionType || ''), account: String(value.email || '') };
    } catch { return { loggedIn: false }; }
  }
  const loggedIn = exitCode === 0 && /logged in/i.test(text) && !/not logged in/i.test(text);
  return { loggedIn, method: loggedIn ? text.replace(/^logged in (using|with)\s*/i, '') : '', plan: '', account: '' };
}

export function createAgentLogin({ agents, spawnImpl = spawn, now = Date.now, timeoutMs = LOGIN_TIMEOUT_MS } = {}) {
  const statusCache = new Map(); // Art -> { loggedIn, ..., checkedAt }
  const inflight = new Map();
  const sessions = new Map();    // Art -> laufende Anmeldung

  // Konfiguration der Art: bevorzugt ein eingeschalteter Agent, sonst der erste.
  function configFor(kind) {
    const list = Object.values(agents() || {}).filter((cfg) => cfg?.kind === kind);
    return list.find((cfg) => cfg.enabled !== false) || list[0] || null;
  }
  const kinds = () => Object.keys(LOGIN_KINDS).filter((kind) => configFor(kind));

  function run(kind, args, { input = false } = {}) {
    const cfg = configFor(kind);
    // BROWSER=true: auf dem Server soll kein Browser aufgehen, die URL öffnet der Mensch selbst.
    return spawnImpl(resolveCommand(cfg), args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, BROWSER: 'true', ...stringEnv(cfg.env), NO_COLOR: '1' } });
  }

  function check(kind) {
    if (inflight.has(kind)) return inflight.get(kind);
    const job = new Promise((resolve) => {
      let out = '', done = false, timer = null;
      const finish = (exit) => {
        if (done) return; done = true; clearTimeout(timer);
        const result = { ...parseStatus(kind, out, exit), checkedAt: now() };
        statusCache.set(kind, result); inflight.delete(kind); resolve(result);
      };
      let child;
      try { child = run(kind, LOGIN_KINDS[kind].status); } catch { out = ''; finish(1); return; }
      child.stdin?.end();
      child.stdout?.on('data', (d) => { out += d; });
      child.stderr?.on('data', (d) => { out += d; }); // Codex meldet den Status auf stderr
      child.on('error', () => finish(127)); // Befehl nicht gefunden: gilt als nicht angemeldet
      child.on('close', (code) => finish(code));
      timer = setTimeout(() => { try { child.kill(); } catch { /* beendet */ } finish(124); }, 15_000);
    });
    inflight.set(kind, job);
    return job;
  }

  // Letzter bekannter Stand ohne zu warten (für Seiten); veraltet er, wird im Hintergrund aufgefrischt.
  function peek(kind) {
    const hit = statusCache.get(kind);
    if (!hit || now() - hit.checkedAt >= STATUS_TTL_MS) check(kind).catch(() => {});
    return hit || null;
  }

  const publicSession = (s) => (s ? { state: s.state, url: s.url, code: s.code, takesCode: s.takesCode, message: s.message, startedAt: s.startedAt } : null);

  return {
    kinds,
    status: check,
    // Zustand aller Arten: angemeldet (true/false/null = noch unbekannt) und laufende Anmeldung.
    snapshot() {
      return Object.fromEntries(kinds().map((kind) => {
        const hit = peek(kind);
        return [kind, { loggedIn: hit ? hit.loggedIn : null, method: hit?.method || '', plan: hit?.plan || '', account: hit?.account || '', checkedAt: hit?.checkedAt || 0, session: publicSession(sessions.get(kind)) }];
      }));
    },
    async refresh() { await Promise.all(kinds().map((kind) => check(kind))); return this.snapshot(); },
    start(kind) {
      if (!LOGIN_KINDS[kind] || !configFor(kind)) throw new Error('Unbekannter Agent.');
      const running = sessions.get(kind);
      if (running?.state === 'waiting') return publicSession(running);
      const spec = LOGIN_KINDS[kind];
      const session = { kind, state: 'waiting', url: '', code: '', takesCode: spec.takesCode, message: '', output: '', startedAt: new Date(now()).toISOString(), child: null };
      sessions.set(kind, session);
      let child;
      try { child = run(kind, spec.login); } catch (error) { session.state = 'failed'; session.message = `Start fehlgeschlagen: ${error.message}`.slice(0, 200); return publicSession(session); }
      session.child = child;
      const take = (chunk) => {
        session.output = (session.output + chunk).slice(-MAX_OUTPUT);
        const found = parseLoginOutput(session.output);
        if (found.url) session.url = found.url;
        if (found.code) session.code = found.code;
      };
      child.stdout?.on('data', take); child.stderr?.on('data', take);
      child.on('error', (error) => { if (session.state === 'waiting') { session.state = 'failed'; session.message = `Befehl nicht startbar: ${error.message}`.slice(0, 200); } });
      child.on('close', async (code) => {
        clearTimeout(timer);
        if (session.state !== 'waiting') return;
        statusCache.delete(kind);
        const status = await check(kind);
        session.state = code === 0 && status.loggedIn ? 'done' : 'failed';
        session.message = session.state === 'done' ? '' : (/invalid code/i.test(session.output.replace(ANSI, '')) ? 'Der Code wurde nicht akzeptiert.' : 'Anmeldung nicht abgeschlossen.');
        session.child = null;
      });
      const timer = setTimeout(() => { if (session.state === 'waiting') { session.state = 'failed'; session.message = 'Zeit abgelaufen (15 Minuten).'; try { child.kill(); } catch { /* beendet */ } } }, timeoutMs);
      timer.unref?.();
      return publicSession(session);
    },
    // Nur Claude: Der Code von der Anmeldeseite geht an die Eingabe der CLI. Er wird nicht gespeichert und nicht protokolliert.
    submit(kind, code) {
      const session = sessions.get(kind);
      if (!session || session.state !== 'waiting' || !session.takesCode) throw new Error('Keine Anmeldung wartet auf einen Code.');
      const value = String(code ?? '').trim();
      if (!/^[A-Za-z0-9._~%#:=+/-]{8,512}$/.test(value)) throw new Error('Ungültiger Code (nur der kopierte Text, ohne Leerzeichen).');
      session.child.stdin.write(`${value}\n`);
      return publicSession(session);
    },
    cancel(kind) {
      const session = sessions.get(kind);
      if (session?.state === 'waiting') { session.state = 'failed'; session.message = 'Abgebrochen.'; try { session.child?.kill(); } catch { /* beendet */ } }
      return publicSession(session);
    },
  };
}
