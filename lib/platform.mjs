import fs from 'node:fs';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';

// Agentenprozesse laufen mit niedrigerer Priorität als Orchestrator und Weboberfläche, damit die Oberfläche
// auch dann flüssig bleibt, wenn ein Agent gerade Tests oder einen Build rechnet. Nice-Wert 0–19; 0 = unverändert.
// (Der Wert wirkt gegenüber anderen Prozessen derselben cgroup, also im Container gegenüber ardai selbst; gegenüber
// anderen Containern und dem Host wirkt cpu_shares, siehe CONTAINER.md.) Windows: os.setPriority wählt die Klasse.
export const DEFAULT_AGENT_NICE = 10;

export function agentNice(env = process.env) {
  const raw = String(env.ARDAI_AGENT_NICE ?? '').trim();
  if (!raw) return DEFAULT_AGENT_NICE; // leer (Compose-Platzhalter) = Standard
  if (!/^\d+$/.test(raw) || Number(raw) > 19) throw new Error('ARDAI_AGENT_NICE: expected an integer from 0 to 19 (0 = unchanged)');
  return Number(raw);
}

// Ohne Sonderrechte darf ein Prozess seine Kinder nur abwerten, nie aufwerten: genau das wird hier verlangt.
export function lowerPriority(pid, nice, { setPriority = os.setPriority } = {}) {
  if (!nice || !Number.isSafeInteger(pid) || pid <= 1) return false;
  try { setPriority(pid, nice); return true; } catch { return false; }
}

// AgentRun creates a separate POSIX process group. Never signal our own group or
// accept special kill(2) PIDs such as 0 and -1.
export function killTree(pid, { platform = process.platform, kill = process.kill, run = spawnSync } = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return false;
  if (platform === 'win32') {
    return run('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true }).status === 0;
  }
  try { kill(-pid, 'SIGKILL'); return true; }
  catch (error) {
    if (error.code !== 'ESRCH') return false;
    // Also support an old saved PID that is not a process-group leader.
    try { kill(pid, 'SIGKILL'); return true; } catch { return false; }
  }
}

export function isAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

// Gehört die PID zu einem Node-/ardai-Prozess? Nach einem Neustart des Containers vergibt das System PIDs neu: eine alte Sperrdatei
// zeigt dann auf einen fremden Prozess (z. B. einen kurzlebigen Hilfsbefehl) und würde den Start des Runners verhindern.
// Ohne /proc (Windows, macOS) gilt: lebt der Prozess, gehört er dazu.
export function looksLikeOrchestrator(pid, readCmdline = (p) => fs.readFileSync(`/proc/${p}/cmdline`, 'utf8')) {
  let text;
  try { text = readCmdline(pid); } catch { return true; }
  return /node|ardai|orchestrator|entrypoint/i.test(String(text));
}

export function openBrowser(url, { platform = process.platform, env = process.env, launch = spawn, onError = () => {} } = {}) {
  // A headless server still prints its URL; opening a browser is optional.
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return false;
  const [command, args] = platform === 'win32'
    ? ['cmd.exe', ['/c', 'start', '""', url]]
    : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = launch(command, args, { detached: true, stdio: 'ignore', windowsHide: true, env });
  child.once('error', onError);
  child.once('exit', (code) => { if (code) onError(new Error(`${command}: exit ${code}`)); });
  child.unref();
  return true;
}

const shellQuote = (value) => `'${value.replace(/'/g, `'"'"'`)}'`;
export function cliLaunchers(script, { platform = process.platform, node = process.execPath } = {}) {
  const shellPath = (value) => platform === 'win32' ? value.replace(/\\/g, '/') : value;
  const launchers = { '': `#!/bin/sh\nexec ${shellQuote(shellPath(node))} ${shellQuote(shellPath(script))} "$@"\n` };
  if (platform === 'win32') launchers['.cmd'] = `@echo off\r\n"${node}" "${script}" %*\r\n`;
  return launchers;
}

// Läuft ardai unter WSL, bedeutet ein Windows-Laufwerkspfad (C:\x oder C:/x) in einer Einstellung /mnt/c/x. Sonst würde er
// als relativer Pfad an den Projektordner gehängt (ENOENT .../Projekt/C:\x). Auf anderen Systemen bleibt der Pfad unverändert.
export function isWsl({ platform = process.platform, env = process.env, release = os.release() } = {}) {
  return platform === 'linux' && Boolean(env.WSL_DISTRO_NAME || env.WSL_INTEROP || /microsoft/i.test(release));
}

export function toLocalPath(value, options = {}) {
  const text = String(value ?? '').trim();
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(text);
  if (!m || !isWsl(options)) return text;
  return `/mnt/${m[1].toLowerCase()}/${m[2].replaceAll('\\', '/')}`;
}
