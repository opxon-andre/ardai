import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync, execFile } from 'node:child_process';

// Windows sperrt Dateien kurzzeitig, während ein anderer Prozess sie liest
// (z. B. die Web-Oberfläche den State). Solche Fehler kurz wiederholen.
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function withRetry(fn) {
  for (let attempt = 0; ; attempt++) {
    try { return fn(); } catch (err) {
      if (!TRANSIENT.has(err.code) || attempt >= 40) throw err;
      pause(15 + attempt * 5); // insgesamt höchstens ~5 s
    }
  }
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(withRetry(() => fs.readFileSync(file, 'utf8')));
  } catch (err) {
    if (err.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw err;
  }
}

// Schreibt erst in eine Temp-Datei und benennt dann um, damit ein Absturz
// mitten im Schreiben nie einen halben State hinterlässt.
export function writeJsonAtomic(file, data, { mode } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', ...(mode === undefined ? {} : { mode }) });
  try {
    withRetry(() => fs.renameSync(tmp, file));
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

export function expandEnv(value) {
  const expanded = value.replace(/%([^%]+)%|\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (match, percent, braces, dollar) => process.env[percent || braces || dollar] ?? match);
  if (expanded === '~') return os.homedir();
  if (/^~[\\/]/.test(expanded)) return path.join(os.homedir(), expanded.slice(2));
  return expanded;
}

export function nowIso() {
  return new Date().toISOString();
}

// Protokoll mit Stufen (debug < info < warn < error). Stufe über ARDAI_LOG_LEVEL (Standard: info). warn und error gehen auf
// stderr, der Rest auf stdout; Docker führt beides im selben Protokoll. log(...) ist info und bleibt für ältere Aufrufer gültig.
export const LOG_LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
let logThreshold = LOG_LEVELS[String(process.env.ARDAI_LOG_LEVEL || '').trim().toLowerCase()] ?? LOG_LEVELS.info;
export function setLogLevel(name) {
  const level = LOG_LEVELS[String(name || '').trim().toLowerCase()];
  if (!level) throw new Error(`Unbekannte Log-Stufe "${name}" (debug, info, warn, error)`);
  logThreshold = level;
}
export const logLevel = () => Object.keys(LOG_LEVELS).find((k) => LOG_LEVELS[k] === logThreshold);
const logPart = (part) => (part instanceof Error ? (part.stack || part.message) : typeof part === 'string' ? part : part === undefined ? 'undefined' : (() => { try { return typeof part === 'object' ? JSON.stringify(part) : String(part); } catch { return String(part); } })());
export function formatLogLine(level, parts, date = new Date()) {
  return `[${date.toLocaleString('de-DE')}] ${level.toUpperCase().padEnd(5)} ${parts.map(logPart).join(' ')}`;
}
function emit(level, parts) {
  if (LOG_LEVELS[level] < logThreshold) return;
  (LOG_LEVELS[level] >= LOG_LEVELS.warn ? console.error : console.log)(formatLogLine(level, parts));
}
export function log(...parts) { emit('info', parts); }
log.debug = (...parts) => emit('debug', parts);
log.info = (...parts) => emit('info', parts);
log.warn = (...parts) => emit('warn', parts);
log.error = (...parts) => emit('error', parts);

// Drossel für sich wiederholende Meldungen: gibt beim ersten Mal 0 zurück, danach -1 (unterdrücken) bis `windowMs` vergangen ist;
// dann die Zahl der unterdrückten Wiederholungen. So füllt ein Fehler, der bei jeder Abfrage auftritt, das Protokoll nicht.
export function createLogGate({ windowMs = 60_000, max = 200, now = Date.now } = {}) {
  const seen = new Map();
  return (key) => {
    const t = now(); const entry = seen.get(key);
    if (!entry || t - entry.at >= windowMs) {
      if (seen.size >= max) seen.clear();
      seen.set(key, { at: t, skipped: 0 });
      return entry ? entry.skipped : 0;
    }
    entry.skipped += 1;
    return -1;
  };
}

// Diagnose für den Prozess: damit sich ein Absturz im Protokoll nachvollziehen lässt (Ursache, Speicherstand, Ende).
// Ein Beenden durch den Container ohne Meldung (z. B. Speichermangel, SIGKILL) erkennt man am Fehlen von "Prozess endet"
// nach dem letzten "Lebenszeichen".
let diagnosticsInstalled = false;
const megabytes = (n) => `${Math.round(n / 1048576)} MB`;
export const memoryNote = () => { const m = process.memoryUsage(); return `RSS ${megabytes(m.rss)}, Heap ${megabytes(m.heapUsed)}/${megabytes(m.heapTotal)}`; };
export function installProcessDiagnostics({ name = 'ardai', version = '', describe = () => '', heartbeatMs = 600_000, target = log } = {}) {
  if (diagnosticsInstalled) return false;
  diagnosticsInstalled = true;
  target.info(`${name} startet: ${version ? `Version ${version}, ` : ''}Node ${process.version}, ${process.platform}/${process.arch}, PID ${process.pid}, Log-Stufe ${logLevel()}, ${memoryNote()}`);
  process.on('uncaughtException', (error) => { target.error('Unbehandelter Fehler, Prozess wird beendet:', error, memoryNote()); process.exit(1); });
  process.on('unhandledRejection', (reason) => { target.error('Unbehandelte Promise-Ablehnung, Prozess wird beendet:', reason instanceof Error ? reason : new Error(String(reason)), memoryNote()); process.exit(1); });
  process.on('warning', (warning) => target.warn(`Node-Warnung ${warning.name}: ${warning.message}`));
  process.on('exit', (code) => target.info(`Prozess endet (Code ${code}), Laufzeit ${Math.round(process.uptime())} s, ${memoryNote()}`));
  if (heartbeatMs > 0) {
    setInterval(() => { let extra = ''; try { extra = describe(); } catch { /* Herzschlag darf nie stören */ } target.info(`Lebenszeichen: Laufzeit ${Math.round(process.uptime() / 60)} min, ${memoryNote()}${extra ? `, ${extra}` : ''}`); }, heartbeatMs).unref();
  }
  return true;
}

export function sh(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, ...opts });
  const out = { code: res.status ?? 1, stdout: (res.stdout || '').trim(), stderr: (res.stderr || '').trim() };
  if (opts.check !== false && out.code !== 0) {
    const err = new Error(`${cmd} ${args.join(' ')} -> ${out.code}\n${out.stderr || out.stdout}`);
    err.result = out;
    throw err;
  }
  return out;
}

export function shAsync(cmd, args, opts = {}) {
  const { check = true, ...options } = opts;
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { encoding: 'utf8', windowsHide: true, ...options }, (error, stdout, stderr) => {
      const out = { code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        stdout: (stdout || '').trim(), stderr: (stderr || error?.message || '').trim() };
      if (check && out.code !== 0) {
        const failure = new Error(`${cmd} ${args.join(' ')} -> ${out.code}\n${out.stderr || out.stdout}`);
        failure.result = out;
        reject(failure);
      } else resolve(out);
    });
  });
}

export function pathsOverlap(a, b) {
  const norm = (p) => p.replace(/\\/g, '/').replace(/\*+$/, '');
  for (const x of a.map(norm)) {
    for (const y of b.map(norm)) {
      if (x === '' || y === '' || x.startsWith(y) || y.startsWith(x)) return true;
    }
  }
  return false;
}
