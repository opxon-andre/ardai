import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { killTree } from '../platform.mjs';
import { workerAgentHome, credentialFile, loginEnvironment } from './agent-auth.mjs';

const hosts = { codex: ['auth.openai.com', 'chatgpt.com'], claude: ['claude.com', 'claude.ai', 'console.anthropic.com', 'platform.claude.com'] };
const clean = text => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '');

// Keep only the provider's authorization link and device code. Raw CLI output
// and entered authorization codes must never reach status, SQLite or logs.
export function loginPrompt(kind, output) {
  const text = clean(output);
  let url = null;
  for (const candidate of text.match(/https:\/\/[^\s<>\x00-\x1f]+/g) || []) {
    try {
      const parsed = new URL(candidate.replace(/[),.;]+$/, ''));
      if (hosts[kind]?.includes(parsed.hostname) && !parsed.username && !parsed.password && !parsed.port && !parsed.hash && /^(?:\/codex\/device|\/device|\/(?:cai\/)?oauth\/authorize)\/?$/.test(parsed.pathname) && ![...parsed.searchParams].some(([k, v]) => /token|secret|^code$/i.test(k) && !(k === 'code' && v === 'true') && !(k === 'id_token_add_organizations' && ['true', 'false'].includes(v)))) url = parsed.href;
    } catch { /* Partial chunk; the next chunk completes it. */ }
  }
  return { url, deviceCode: kind === 'codex' ? text.match(/\b[A-Z0-9]{4,5}-[A-Z0-9]{4,5}\b/)?.[0] || null : null,
    needsCode: kind === 'claude' && /paste (?:the )?code|authorization code|enter.*code/i.test(text) };
}

export class AgentLogins {
  constructor(store, { env = process.env, launch = spawn, command = kind => kind, timeoutMs = 10 * 60_000 } = {}) {
    this.store = store; this.env = env; this.launch = launch; this.command = command; this.timeoutMs = timeoutMs; this.sessions = new Map(); this.closed = false;
    if (store.get('installation', 'self')?.role === 'worker') for (const kind of ['codex', 'claude']) this.prepare(kind);
  }
  prepare(kind) {
    const home = workerAgentHome(this.store, kind);
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    fs.mkdirSync(kind === 'codex' ? loginEnvironment(home).CODEX_HOME : loginEnvironment(home).CLAUDE_CONFIG_DIR, { recursive: true, mode: 0o700 });
    return home;
  }
  check(kind) {
    if (this.store.get('installation', 'self')?.role !== 'worker') throw new Error('Agentenanmeldung ist nur am jeweiligen Worker möglich.');
    return workerAgentHome(this.store, kind);
  }
  status() {
    return ['codex', 'claude'].map(kind => {
      const s = this.sessions.get(kind), ready = fs.existsSync(credentialFile(workerAgentHome(this.store, kind), kind));
      return { kind, scope: 'worker', ready, session: s ? { id: s.id, method: s.method, state: s.state, url: s.url, deviceCode: s.deviceCode, needsCode: s.needsCode, expiresAt: s.expiresAt, message: s.message } : null };
    });
  }
  start(kind, { method = 'device', apiKey } = {}) {
    const home = this.check(kind);
    if (this.closed) throw new Error('Worker wird beendet.');
    if (!['device', 'browser', 'api-key'].includes(method) || ['api-key', 'browser'].includes(method) && kind !== 'codex') throw new Error('Diese Anmeldemethode ist nicht verfügbar.');
    if (method === 'api-key' && (typeof apiKey !== 'string' || !/^[\x21-\x7e]{16,4096}$/.test(apiKey.trim()))) throw new Error('Einen gültigen OpenAI API-Key ohne Leerzeichen eingeben.');
    const old = this.sessions.get(kind);
    if (old?.state === 'waiting') { if (method === 'api-key' || method !== old.method) throw new Error('Laufende Anmeldung zuerst abschließen oder abbrechen.'); return this.status(); }
    this.prepare(kind);
    const s = { id: crypto.randomUUID(), method, state: 'waiting', url: null, deviceCode: null, needsCode: false, expiresAt: Date.now() + this.timeoutMs, message: 'Anmeldung wird vorbereitet …', buffer: '' };
    this.sessions.set(kind, s);
    const finish = (state, message) => {
      if (s.state !== 'waiting') return;
      s.state = state; s.message = message; s.buffer = ''; s.url = null; s.deviceCode = null; s.needsCode = false; const callbackRequest = s.callbackRequest; s.callbackRequest = null; if (state !== 'complete') callbackRequest?.destroy(); clearTimeout(s.timer);
    };
    s.finish = finish;
    try {
      const command = this.command(kind), executable = typeof command === 'string' ? command : command[0], prefix = typeof command === 'string' ? [] : command.slice(1);
      const child = this.launch(executable, [...prefix, ...(kind === 'codex' ? ['login', ...(method === 'browser' ? [] : [method === 'api-key' ? '--with-api-key' : '--device-auth'])] : ['auth', 'login', '--claudeai'])], {
        cwd: home, env: loginEnvironment(home, this.env), detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      });
      s.child = child;
      const read = data => {
        if (s.state !== 'waiting' || method === 'api-key') return;
        s.buffer = (s.buffer + data.toString('utf8')).slice(-32768);
        if (kind === 'codex' && /enable device code sign-in|device.*(?:disabled|not enabled)/i.test(clean(s.buffer))) s.failure = 'Gerätecode-Anmeldung ist im ChatGPT-Konto deaktiviert. In den ChatGPT-Sicherheitseinstellungen aktivieren oder hier einen OpenAI API-Key verwenden.';
        const prompt = loginPrompt(kind, s.buffer);
        if (prompt.url) s.url = prompt.url;
        if (prompt.deviceCode && method === 'device') s.deviceCode = prompt.deviceCode;
        s.needsCode ||= prompt.needsCode || kind === 'codex' && method === 'browser' && Boolean(s.url);
        if (s.url) s.message = kind === 'codex' ? method === 'browser' ? 'Anmeldeseite öffnen und mit ChatGPT anmelden. Falls der Rücksprung nicht erreichbar ist, dessen vollständige Adresse unten einfügen.' : 'Anmeldeseite öffnen und den angezeigten Gerätecode eingeben.' : 'Anmeldeseite öffnen. Den dort angezeigten Code anschließend hier einfügen.';
      };
      child.stdout.on('data', read); child.stderr.on('data', read);
      child.stdin.on('error', () => {});
      child.once('error', () => finish('failed', 'Agent konnte nicht gestartet werden. Ist seine CLI auf diesem Worker installiert?'));
      child.once('close', code => {
        const ready = code === 0 && fs.existsSync(credentialFile(home, kind));
        if (ready) try { fs.chmodSync(credentialFile(home, kind), 0o600); } catch { finish('failed', 'Zugangsdatei konnte nicht geschützt werden. Dateiberechtigungen auf diesem Worker prüfen.'); return; }
        finish(ready ? 'complete' : 'failed', ready ? method === 'api-key' ? 'API-Key auf diesem Worker gespeichert. Der API-Zugriff wird beim Ausführen einer Aufgabe geprüft.' : 'Angemeldet. Der Agent kann für die Projekte dieses Workers arbeiten.' : s.failure || 'Anmeldung fehlgeschlagen. Erneut versuchen; alternativ die erweiterten Anmeldebefehle verwenden.');
      });
      if (method === 'api-key') { child.stdin.end(apiKey.trim() + '\n'); apiKey = undefined; }
      s.timer = setTimeout(() => { finish('expired', 'Anmeldung abgelaufen. Erneut anmelden.'); if (child.pid) killTree(child.pid); }, this.timeoutMs);
      s.timer.unref();
    } catch { finish('failed', 'Agent konnte nicht gestartet werden. CLI-Installation prüfen.'); }
    return this.status();
  }
  input(kind, id, code) {
    this.check(kind);
    const s = this.sessions.get(kind);
    if (kind === 'codex' && s?.method === 'browser') return this.callback(s, id, code);
    if (kind !== 'claude' || !s || s.id !== id || s.state !== 'waiting' || !s.needsCode || !s.url) throw new Error('Keine passende laufende Claude-Anmeldung.');
    if (typeof code !== 'string' || !/^[A-Za-z0-9_#.=~+\/-]{1,4096}$/.test(code.trim())) throw new Error('Den Code von der Claude-Anmeldeseite einfügen.');
    s.buffer = ''; s.child.stdin.write(code.trim() + '\n');
    s.message = 'Code übermittelt. Anmeldung wird geprüft …';
    return this.status();
  }
  callback(s, id, address) {
    if (s.id !== id || s.state !== 'waiting' || !s.url) throw new Error('Keine passende laufende Browser-Anmeldung.');
    let url;
    try { url = new URL(typeof address === 'string' && address.length <= 8192 ? address.trim() : ''); } catch { throw new Error('Vollständige Rücksprung-Adresse aus der Browser-Adresszeile einfügen.'); }
    if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.port !== '1455' || url.pathname !== '/auth/callback' || url.username || url.password || url.hash
      || url.searchParams.getAll('state').length !== 1 || url.searchParams.getAll('code').length !== 1 || !url.searchParams.get('code') || url.searchParams.get('state') !== new URL(s.url).searchParams.get('state')) throw new Error('Diese Rücksprung-Adresse gehört nicht zur laufenden Anmeldung.');
    if (s.submitting) throw new Error('Anmeldung wird bereits geprüft.');
    s.submitting = true; s.buffer = ''; s.message = 'Browser-Anmeldung wird auf diesem Worker abgeschlossen …';
    const query = new URLSearchParams({ code: url.searchParams.get('code'), state: url.searchParams.get('state') });
    return new Promise((resolve, reject) => {
      const fail = message => { s.submitting = false; reject(new Error(message)); };
      const get = (requestPath, completion = false) => {
        // Only two fixed loopback routes; never forward success-page tokens or HTML.
        const req = http.get({ hostname: '127.0.0.1', port: 1455, agent: false, path: requestPath, timeout: 30000 }, res => {
          res.resume(); res.once('end', () => {
            if (res.statusCode < 200 || res.statusCode >= 400 || completion && res.statusCode !== 200) return fail('Browser-Anmeldung wurde nicht bestätigt. Erneut anmelden.');
            if (!completion && res.statusCode >= 300 && res.headers.location) {
              let location;
              try { location = new URL(res.headers.location, 'http://127.0.0.1:1455'); } catch { return fail('Ungültige Antwort des lokalen Codex-Anmeldediensts.'); }
              if (location.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && location.port === '1455' && location.pathname === '/success' && !location.username && !location.password && !location.hash) return get('/success', true);
              // Hosted success pages require no additional request. The CLI's
              // exit code and credential file remain the source of readiness.
            }
            s.submitting = false; resolve(this.status());
          });
          res.once('error', () => fail('Browser-Anmeldung konnte nicht abgeschlossen werden.'));
        });
        s.callbackRequest = req;
        req.once('timeout', () => req.destroy());
        req.once('error', () => fail('Lokaler Codex-Anmeldedienst nicht erreichbar. Anmeldung erneut starten.'));
      };
      get('/auth/callback?' + query);
    });
  }

  cancel(kind, id) {
    this.check(kind);
    const s = this.sessions.get(kind);
    if (!s || s.id !== id || s.state !== 'waiting') throw new Error('Anmeldung ist nicht mehr aktuell.');
    s.finish('cancelled', 'Anmeldung abgebrochen.');
    if (s.child?.pid && s.child.exitCode === null) killTree(s.child.pid);
    return this.status();
  }
  close() {
    this.closed = true;
    for (const [kind, s] of this.sessions) if (s.state === 'waiting') this.cancel(kind, s.id);
  }
}
