import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { isAlive } from './platform.mjs';

// ardai serve|run --detach: derselbe Befehl läuft als abgekoppelter Hintergrundprozess weiter, Ausgabe in <runtimeDir>/<cmd>.log,
// PID in <runtimeDir>/<cmd>.pid. "ardai down" beendet beide wieder.
export const DETACHABLE = ['serve', 'run'];

const pidFile = (runtimeDir, cmd) => path.join(runtimeDir, `${cmd}.pid`);

export function readPid(runtimeDir, cmd) {
  try {
    const pid = Number(fs.readFileSync(pidFile(runtimeDir, cmd), 'utf8').trim());
    return Number.isSafeInteger(pid) && isAlive(pid) ? pid : null;
  } catch { return null; }
}

// Nach "Neuladen" ersetzt ein neuer Prozess den abgekoppelten: er übernimmt die PID-Datei, damit "down" ihn findet.
export function claimPid(runtimeDir, cmd) {
  try { fs.writeFileSync(pidFile(runtimeDir, cmd), `${process.pid}
`); } catch { /* nicht fatal */ }
}

// Protokolldatei, wenn dieser Prozess der abgekoppelte <cmd>-Prozess ist (PID-Datei zeigt auf ihn), sonst null.
export function ownDetachedLog(runtimeDir, cmd, pid = process.pid) {
  return readPid(runtimeDir, cmd) === pid ? path.join(runtimeDir, `${cmd}.log`) : null;
}

export function detach({ script, cmd, args, runtimeDir, cwd, env = process.env, spawnImpl = spawn, alive = isAlive }) {
  const running = readPid(runtimeDir, cmd);
  if (running && alive(running)) return { already: true, pid: running, logFile: path.join(runtimeDir, `${cmd}.log`) };
  fs.mkdirSync(runtimeDir, { recursive: true });
  const logFile = path.join(runtimeDir, `${cmd}.log`);
  const offset = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0; // nur Zeilen dieses Starts auswerten
  const out = fs.openSync(logFile, 'a');
  // Im Hintergrund öffnet sich kein Browser; --detach selbst darf das Kind nicht erneut abkoppeln.
  const childArgs = [script, cmd, ...args.filter((arg) => arg !== '--detach' && arg !== '--open'), ...(cmd === 'serve' ? ['--no-open'] : [])];
  try {
    const child = spawnImpl(process.execPath, childArgs, { cwd, detached: true, stdio: ['ignore', out, out], windowsHide: true, env });
    child.unref();
    fs.writeFileSync(pidFile(runtimeDir, cmd), `${child.pid}\n`);
    return { already: false, pid: child.pid, logFile, offset };
  } finally { fs.closeSync(out); }
}

// Adressen aus den neuen Protokollzeilen (ab offset): lokale Adresse und "LAN / VPN"-Adressen der Web-Oberfläche.
export function parseUrls(text) {
  const urls = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/(?:Web UI|Web-Oberfläche|LAN \/ VPN): (https?:\/\/\S+)/);
    if (m) urls.push(m[1]);
  }
  return urls;
}

// Wartet kurz, bis der abgekoppelte Prozess seine Adressen ins Protokoll geschrieben hat. Leer, wenn er keine Oberfläche startet oder abstürzt.
export async function waitForUrls({ logFile, offset = 0, pid, timeoutMs = 20_000, graceMs = 600, alive = isAlive, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const deadline = Date.now() + timeoutMs;
  let firstSeen = 0;
  while (Date.now() < deadline) {
    let urls = [];
    try { urls = parseUrls(fs.readFileSync(logFile, 'utf8').slice(offset)); } catch { /* Datei noch nicht da */ }
    if (urls.length && !firstSeen) firstSeen = Date.now();
    if (firstSeen && Date.now() - firstSeen >= graceMs) return urls;
    if (!urls.length && pid && !alive(pid)) return [];
    await sleep(200);
  }
  try { return parseUrls(fs.readFileSync(logFile, 'utf8').slice(offset)); } catch { return []; }
}

// Beendet die abgekoppelten Prozesse dieses Projekts. Laufende Aufgaben werden dabei unterbrochen und beim nächsten Start fortgesetzt.
export function down({ runtimeDir, kill = (pid) => process.kill(pid) }) {
  const stopped = [];
  for (const cmd of DETACHABLE) {
    const pid = readPid(runtimeDir, cmd);
    if (pid) { try { kill(pid); stopped.push({ cmd, pid }); } catch { /* schon beendet */ } }
    try { fs.rmSync(pidFile(runtimeDir, cmd)); } catch { /* keine Datei */ }
  }
  return stopped;
}
