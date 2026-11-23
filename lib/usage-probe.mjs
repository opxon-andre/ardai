// Budget-Stand (5-Stunden- und Wochenfenster) auch ohne laufende Aufgabe: ardai fragt lesend die Nutzungsseiten ab, die auch die
// Apps von Claude und Codex benutzen. Das kostet keine Tokens. Die Schnittstellen sind nicht dokumentiert und können sich ändern:
// Jeder Fehler (nicht angemeldet, Token abgelaufen, Format geändert, Netz) bedeutet nur "kein neuer Wert", dann gelten die Werte
// aus den Logs. Das Anmelde-Token wird nur gelesen (nie erneuert, nie gespeichert, nie protokolliert) und nur an den Anbieter gesendet.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { capacityWindow } from './usage.mjs';
import { stringEnv } from './agents.mjs';

export const PROBE_INTERVAL_MS = 10 * 60_000;
const CLAUDE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CODEX_URL = 'https://chatgpt.com/backend-api/wham/usage';

const homeOf = (env) => env.HOME || env.USERPROFILE || os.homedir();
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

// Zugangsdaten der CLI im Home des Agenten (CLAUDE_CONFIG_DIR / CODEX_HOME gelten vor dem Home-Ordner).
export function readClaudeAuth(env) {
  const dir = env.CLAUDE_CONFIG_DIR || path.join(homeOf(env), '.claude');
  const oauth = readJson(path.join(dir, '.credentials.json'))?.claudeAiOauth;
  return oauth?.accessToken ? { token: String(oauth.accessToken), expiresAt: Number(oauth.expiresAt) || 0 } : null;
}
export function readCodexAuth(env) {
  const dir = env.CODEX_HOME || path.join(homeOf(env), '.codex');
  const tokens = readJson(path.join(dir, 'auth.json'))?.tokens;
  return tokens?.access_token ? { token: String(tokens.access_token), account: String(tokens.account_id || ''), expiresAt: 0 } : null;
}

// Antworten in das Format von capacity(): [{ label, percent, resetsAt, ... }]
export function parseClaudeUsage(json) {
  const part = (label, w) => (w && typeof w.utilization === 'number' ? capacityWindow(label, w.utilization / 100, w.resets_at ? Date.parse(w.resets_at) / 1000 : null) : null);
  return [part('5 Stunden', json?.five_hour), part('Woche', json?.seven_day)].filter(Boolean);
}
export function parseCodexUsage(json) {
  const rl = json?.rate_limit;
  const label = (w) => (w.limit_window_seconds <= 18000 ? '5 Stunden' : w.limit_window_seconds >= 604800 ? 'Woche' : `${Math.round(w.limit_window_seconds / 3600)} Stunden`);
  return [rl?.primary_window, rl?.secondary_window].filter((w) => w && typeof w.used_percent === 'number')
    .map((w) => capacityWindow(label(w), w.used_percent / 100, w.reset_at || null)).filter(Boolean);
}

// Logwerte und Abfrage zusammenführen: je Agent gilt der jüngere Stand.
export function mergeCapacity(fromLogs = {}, probed = {}) {
  const out = { ...fromLogs };
  for (const [kind, cap] of Object.entries(probed)) if (cap?.windows?.length && (!fromLogs[kind] || cap.at >= (fromLogs[kind].at || 0))) out[kind] = cap;
  return out;
}

export function createUsageProbe({ agents, loggedIn = () => true, fetchImpl = globalThis.fetch, now = Date.now, intervalMs = PROBE_INTERVAL_MS, read = { claude: readClaudeAuth, codex: readCodexAuth }, timeoutMs = 15_000 } = {}) {
  const results = {}; // Art -> { at, windows, error }
  let timer = null, running = null;

  const configFor = (kind) => { const list = Object.values(agents() || {}).filter((cfg) => cfg?.kind === kind); return list.find((cfg) => cfg.enabled !== false) || list[0] || null; };

  async function probeKind(kind) {
    const cfg = configFor(kind);
    if (!cfg) return;
    if (loggedIn(kind) === false) { results[kind] = { error: 'nicht angemeldet' }; return; }
    const auth = read[kind]({ ...process.env, ...stringEnv(cfg.env) });
    if (!auth) { results[kind] = { error: 'keine Zugangsdaten' }; return; }
    if (auth.expiresAt && auth.expiresAt < now()) { results[kind] = { ...results[kind], error: 'Anmeldung abgelaufen (wird beim nächsten Lauf erneuert)' }; return; }
    try {
      const claude = kind === 'claude';
      const response = await fetchImpl(claude ? CLAUDE_URL : CODEX_URL, {
        headers: claude ? { Authorization: `Bearer ${auth.token}`, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'ardai' }
          : { Authorization: `Bearer ${auth.token}`, ...(auth.account ? { 'chatgpt-account-id': auth.account } : {}), 'User-Agent': 'ardai' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      const windows = claude ? parseClaudeUsage(body) : parseCodexUsage(body);
      if (!windows.length) throw new Error('Antwort ohne Fenster');
      results[kind] = { at: now(), windows };
    } catch (error) {
      results[kind] = { ...results[kind], error: String(error?.message || error).slice(0, 120) };
    }
  }

  // Nie zwei Abfragen gleichzeitig; Fehler eines Agenten stören den anderen nicht.
  function refresh() {
    if (!running) running = Promise.all(['claude', 'codex'].map((kind) => probeKind(kind).catch(() => {}))).finally(() => { running = null; });
    return running;
  }

  return {
    refresh,
    // Nur erfolgreiche Werte (mit Zeitstempel) für mergeCapacity.
    capacity() { return Object.fromEntries(Object.entries(results).filter(([, r]) => r.windows).map(([kind, r]) => [kind, { at: r.at, windows: r.windows, probed: true }])); },
    errors() { return Object.fromEntries(Object.entries(results).filter(([, r]) => r.error).map(([kind, r]) => [kind, r.error])); },
    start() { if (timer) return; setTimeout(() => refresh(), 3000).unref?.(); timer = setInterval(() => refresh(), intervalMs); timer.unref?.(); },
    stop() { clearInterval(timer); timer = null; },
  };
}
