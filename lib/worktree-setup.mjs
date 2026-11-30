import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';

// Projektspezifische Einrichtung eines Worktrees (zum Beispiel "npm ci"): läuft nach dem Auschecken der Aufgabe, bevor der Agent
// startet, aber nur wenn sich Befehl oder Lock-Datei seit dem letzten erfolgreichen Lauf geändert haben. Der Befehl steht in der
// lokalen Projektdatei dieses Workers (setup.command) und wird nie über die Zentrale verteilt. Ein Fehlschlag blockiert die
// Aufgabe nicht: der Agent startet trotzdem und sieht den Hinweis.

const LOCK_FILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'requirements.txt', 'poetry.lock', 'uv.lock', 'Pipfile.lock', 'go.sum', 'Cargo.lock', 'composer.lock', 'Gemfile.lock'];

export function setupFingerprint(wt, command) {
  const hash = crypto.createHash('sha256').update(command).update('\0');
  for (const name of LOCK_FILES) { try { hash.update(name).update('\0').update(fs.readFileSync(path.join(wt, name))); } catch { /* nicht vorhanden */ } }
  return hash.digest('hex');
}

// Der Marker liegt im Git-Verzeichnis des Worktrees (nicht im Arbeitsbaum), damit er nie im Commit landet.
function markerFile(git, wt) {
  const dir = git.git(wt, ['rev-parse', '--absolute-git-dir'], { check: false }).stdout;
  return dir ? path.join(dir, 'ardai-setup.json') : null;
}

// Rückgabe: { ran: false, reason } oder { ran: true, ok, seconds, output }.
export async function runWorktreeSetup({ git, wt, command, timeoutMinutes = 20, env = process.env }) {
  const cmd = String(command || '').trim();
  if (!cmd) return { ran: false, reason: 'kein Befehl' };
  const marker = markerFile(git, wt);
  const fingerprint = setupFingerprint(wt, cmd);
  try { if (marker && JSON.parse(fs.readFileSync(marker, 'utf8')).fingerprint === fingerprint) return { ran: false, reason: 'unverändert' }; } catch { /* erster Lauf */ }
  const started = Date.now();
  const result = await new Promise((resolve) => {
    exec(cmd, { cwd: wt, env, timeout: timeoutMinutes * 60_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ ok: !error, output: `${stdout || ''}\n${stderr || ''}`.trim().split(/\r?\n/).slice(-6).join('\n'), error: error ? String(error.killed ? `Zeitlimit von ${timeoutMinutes} min überschritten` : error.message).split('\n')[0] : '' });
    });
  });
  if (result.ok && marker) fs.writeFileSync(marker, JSON.stringify({ fingerprint, at: new Date().toISOString() }));
  return { ran: true, ...result, seconds: Math.round((Date.now() - started) / 1000) };
}
