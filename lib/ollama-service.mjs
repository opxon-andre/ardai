// Gemeinsame Grundlage für alle Ollama-Funktionen: Einstellungen je Instanz (settings.json im Laufzeitordner),
// wirksame Konfiguration, Erreichbarkeits- und Modellprüfung und die Modellwahl je Teilaufgabe.
// Ollama ist optional: fehlt es oder das Modell, ist die Teilaufgabe "nicht verfügbar" und der Aufrufer nimmt den bisherigen Weg.
import fs from 'node:fs';
import path from 'node:path';

// Teilaufgaben mit Standardmodell. Neue Aufgaben (Chat, Import, Verdichten, ...) werden hier ergänzt.
export const TASKS = {
  triage: { model: 'llama3.1:8b', timeoutSeconds: 120 },
  polish: { model: 'qwen2.5:1.5b', timeoutSeconds: 60 },
  chat: { model: 'llama3.1:8b', timeoutSeconds: 300 }, // braucht Werkzeugunterstützung (Tool-Calling)
  embed: { model: 'qwen3-embedding:0.6b', timeoutSeconds: 120 }, // Embeddings des Code Review Graph (semantische Codesuche der Agents)
};
export const EMBED_DIMENSION = 1024; // Vektorlänge des Standardmodells; bei anderem Modell mit anderer Länge CRG_OPENAI_DIMENSION in der Umgebung setzen

// Umgebung für den Code Review Graph aus den Ollama-Einstellungen: Embeddings laufen über dieselbe Ollama-Instanz (OpenAI-kompatible
// Schnittstelle unter /v1). Leer, wenn Ollama oder die Aufgabe abgeschaltet ist.
export function embeddingEnv(effective) {
  if (!effective?.enabled || !effective.tasks?.embed?.enabled) return {};
  return { CRG_OPENAI_BASE_URL: `${effective.url}/v1`, CRG_OPENAI_API_KEY: 'ollama', CRG_OPENAI_MODEL: effective.tasks.embed.model, CRG_OPENAI_DIMENSION: String(EMBED_DIMENSION), CRG_ACCEPT_CLOUD_EMBEDDINGS: '1' };
}
export const KEEP_ALIVE_DEFAULT = '2m'; // CPU-Maschine: Modell nach der Anfrage bald wieder entladen

export const settingsFile = (runtimeDir) => path.join(runtimeDir, 'settings.json');

export function readSettings(runtimeDir) {
  try {
    const value = JSON.parse(fs.readFileSync(settingsFile(runtimeDir), 'utf8'));
    return value && typeof value === 'object' ? value : {};
  } catch { return {}; }
}

export function writeSettings(runtimeDir, settings) {
  const file = settingsFile(runtimeDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

const cleanModel = (value) => String(value ?? '').trim().slice(0, 200);
export function normalizeUrl(value) {
  const text = String(value ?? '').trim().replace(/\/+$/, '');
  if (!text) return '';
  let url;
  try { url = new URL(text); } catch { throw new Error('Ungültige Ollama-Adresse (erwartet: http://host:11434).'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Ollama-Adresse muss mit http:// oder https:// beginnen.');
  return `${url.protocol}//${url.host}${url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')}`;
}

// Eingabe der Oberfläche prüfen und auf die erlaubten Felder beschränken.
export function sanitizeSettings(input = {}) {
  const out = {};
  if (typeof input.enabled === 'boolean') out.enabled = input.enabled;
  if (input.url !== undefined) out.url = normalizeUrl(input.url);
  if (input.keepAlive !== undefined) {
    const value = String(input.keepAlive).trim();
    if (value && !/^\d+(?:ms|s|m|h)?$|^-1$/.test(value)) throw new Error('keep_alive: Zahl mit Einheit s, m oder h erwartet (z. B. 2m).');
    if (value) out.keepAlive = value;
  }
  if (input.tasks && typeof input.tasks === 'object') {
    out.tasks = {};
    for (const [name, cfg] of Object.entries(input.tasks)) {
      if (!Object.hasOwn(TASKS, name) || !cfg || typeof cfg !== 'object') continue;
      const entry = {};
      if (typeof cfg.enabled === 'boolean') entry.enabled = cfg.enabled;
      if (cfg.model !== undefined) { const model = cleanModel(cfg.model); if (model) entry.model = model; }
      out.tasks[name] = entry;
    }
  }
  return out;
}

// Rangfolge der Adresse: settings.json (in der Oberfläche geändert) vor ARDAI_OLLAMA_URL (Vorgabe des Deployments) vor config.json.
export function effectiveOllama(config = {}, settings = {}, env = process.env) {
  const base = config.ollama || {};
  const fromEnv = String(env.ARDAI_OLLAMA_URL ?? '').trim();
  const fromSettings = String(settings.url ?? '').trim();
  const url = fromSettings || (fromEnv ? normalizeUrl(fromEnv) : (settings.url !== undefined ? settings.url : String(base.url || '')));
  const enabled = typeof settings.enabled === 'boolean' ? settings.enabled : base.enabled !== false;
  const tasks = {};
  for (const [name, defaults] of Object.entries(TASKS)) {
    // Alte Felder: ollama.triage.* für die Triage, ollama.model/timeoutSeconds für die Kommentar-Glättung; alles andere nur Standardwerte.
    const legacy = name === 'triage' ? base.triage || {} : name === 'polish' ? { model: base.model, timeoutSeconds: base.timeoutSeconds } : {};
    const chosen = settings.tasks?.[name] || {};
    tasks[name] = {
      enabled: typeof chosen.enabled === 'boolean' ? chosen.enabled : (name === 'triage' ? legacy.enabled !== false : true),
      model: chosen.model || legacy.model || defaults.model,
      timeoutSeconds: legacy.timeoutSeconds || defaults.timeoutSeconds,
    };
  }
  return { enabled: Boolean(enabled && url), url, urlLocked: false, urlDefault: fromEnv ? normalizeUrl(fromEnv) : '', keepAlive: settings.keepAlive || base.keepAlive || KEEP_ALIVE_DEFAULT, tasks };
}

const withLatest = (name) => (String(name).includes(':') ? String(name) : `${name}:latest`);
export const modelInstalled = (models, wanted) => (models || []).some((m) => withLatest(m.name) === withLatest(wanted));

// Erreichbarkeit und Modelle; Ergebnis wird kurz zwischengespeichert, damit Seitenaufrufe und Aufgaben Ollama nicht fluten.
export function createProbe({ fetchImpl = globalThis.fetch, now = Date.now, ttlMs = 30_000, timeoutMs = 5000 } = {}) {
  const cache = new Map();
  async function get(url, route) {
    const response = await fetchImpl(`${url}${route}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }
  // Letzter bekannter Stand ohne Netzzugriff (für Seiten, die nicht warten dürfen); veraltet er, wird im Hintergrund aufgefrischt.
  const peek = (url) => {
    const hit = cache.get(url);
    if (!hit || now() - hit.checkedAt >= ttlMs) probe(url).catch(() => {});
    return hit || null;
  };
  async function probe(url, { refresh = false } = {}) {
    if (!url) return { reachable: false, models: [], loaded: [], error: 'keine Adresse', checkedAt: now() };
    const hit = cache.get(url);
    if (hit && !refresh && now() - hit.checkedAt < ttlMs) return hit;
    let result;
    try {
      const tags = await get(url, '/api/tags');
      const models = (tags.models || []).map((m) => ({ name: m.name, sizeGB: Math.round((m.size || 0) / 1e8) / 10, parameters: m.details?.parameter_size || '' }));
      let loaded = [];
      try { loaded = ((await get(url, '/api/ps')).models || []).map((m) => ({ name: m.name, vramGB: Math.round((m.size_vram || 0) / 1e8) / 10 })); } catch { /* optional */ }
      result = { reachable: true, models, loaded, cpuOnly: loaded.length > 0 && loaded.every((m) => !m.vramGB), error: null, checkedAt: now() };
    } catch (error) {
      result = { reachable: false, models: [], loaded: [], error: String(error?.cause?.code || error?.message || error).slice(0, 200), checkedAt: now() };
    }
    cache.set(url, result);
    return result;
  }
  probe.peek = peek;
  return probe;
}

// Modell der Teilaufgabe samt Verfügbarkeit. available=false heißt: Aufrufer nimmt den bisherigen Weg (reason sagt warum).
export function resolveTask(effective, name, probeResult) {
  const task = effective.tasks[name];
  if (!task) return { name, available: false, reason: 'unbekannte Aufgabe' };
  const base = { name, model: task.model, timeoutSeconds: task.timeoutSeconds, keepAlive: effective.keepAlive, url: effective.url };
  if (!effective.enabled) return { ...base, available: false, reason: 'Ollama ist nicht eingerichtet oder abgeschaltet' };
  if (!task.enabled) return { ...base, available: false, reason: 'Aufgabe abgeschaltet' };
  if (!probeResult?.reachable) return { ...base, available: false, reason: `Ollama nicht erreichbar${probeResult?.error ? ` (${probeResult.error})` : ''}` };
  if (!modelInstalled(probeResult.models, task.model)) return { ...base, available: false, reason: `Modell ${task.model} ist nicht installiert` };
  return { ...base, available: true, reason: '' };
}

// Zustand für die Oberfläche.
export async function describeOllama({ config, settings, env = process.env, probe, refresh = false }) {
  const effective = effectiveOllama(config, settings, env);
  const status = await probe(effective.url, { refresh });
  return {
    enabled: effective.enabled, url: effective.url, urlLocked: effective.urlLocked, keepAlive: effective.keepAlive,
    reachable: status.reachable, error: status.error, cpuOnly: Boolean(status.cpuOnly), models: status.models, loaded: status.loaded,
    tasks: Object.keys(TASKS).map((name) => ({ ...resolveTask(effective, name, status), enabled: effective.tasks[name].enabled, defaultModel: TASKS[name].model })),
  };
}
