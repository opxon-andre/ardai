// Phasentest-Slots: höchstens N Epics testen gleichzeitig in einer gemeinsamen, begrenzten Testumgebung (z. B. N Stacks auf
// einer lokalen Kante). Projektneutral: ardai zählt die Halter aus dem eigenen State (Epics mit laufenden Phasentests) und
// optional zusätzlich aus Zustandsdateien eines externen Werkzeugs (ein Unterverzeichnis je Halter mit einer JSON-Datei,
// die Besitzer-PID und Startzeit enthält). Ohne `slots` gibt es weder Anzeige noch Warten.
import fs from 'node:fs';
import path from 'node:path';
import { isAlive } from './platform.mjs';

export const slotOptions = (cfg = {}) => ({
  slots: Math.max(0, Math.floor(Number(cfg.slots) || 0)),
  stateDir: String(cfg.slotStateDir || '').trim() || null,
  stateFile: String(cfg.slotStateFile || 'stack.json').trim() || 'stack.json',
  pidField: String(cfg.slotPidField || 'ownerPid'),
  startedField: String(cfg.slotStartedField || 'started'),
});

// Zeitangabe als Sekunden oder Millisekunden seit 1970 -> Millisekunden.
const toMs = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
};

// Halter laut externen Zustandsdateien: <stateDir>/<halter>/<stateFile>. Nur lebende Besitzerprozesse zählen.
export function readExternalHolders(options, { alive = isAlive } = {}) {
  if (!options.stateDir) return [];
  let entries = [];
  try { entries = fs.readdirSync(options.stateDir, { withFileTypes: true }); } catch { return []; }
  const holders = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const state = JSON.parse(fs.readFileSync(path.join(options.stateDir, entry.name, options.stateFile), 'utf8'));
      const pid = Number(state?.[options.pidField]);
      if (!Number.isSafeInteger(pid) || pid <= 0 || !alive(pid)) continue;
      holders.push({ epic: entry.name, since: toMs(state?.[options.startedField]), ownerPid: pid, source: 'extern' });
    } catch { /* keine Zustandsdatei oder unlesbar */ }
  }
  return holders;
}

const sameEpic = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const isPhaseTest = (t) => t.type === 'phase-test' && !t.archivedAt;

// Halter aus dem eigenen State: Epics, deren Phasentests laufen oder unterbrochen sind (der Stack lebt über alle Phasentests).
export function ownHolders(tasks) {
  const holders = [];
  for (const t of tasks.filter(isPhaseTest)) {
    if (!['running', 'interrupted'].includes(t.status) || holders.some((h) => sameEpic(h.epic, t.epic))) continue;
    holders.push({ epic: t.epic, since: t.sessionStartedAt || null, taskId: t.status === 'running' ? t.id : null, source: 'ardai' });
  }
  return holders;
}

// Tabelle: `slots` Zeilen, belegt von den Haltern (eigener State zuerst, externe ergänzen und fügen Startzeit hinzu).
// `until` ist nur eine Schätzung: Beginn + offene Phasentests des Epics × etaMinutesPerTest.
export function slotOccupancy(options, { tasks = [], external = [], etaMinutesPerTest = 60 } = {}) {
  const holders = [];
  for (const h of [...ownHolders(tasks), ...external]) {
    const known = holders.find((x) => sameEpic(x.epic, h.epic));
    if (known) { known.since ??= h.since; known.ownerPid ??= h.ownerPid; known.taskId ??= h.taskId; } else holders.push({ ...h });
  }
  return Array.from({ length: options.slots }, (_, i) => {
    const holder = holders[i];
    if (!holder) return { index: i + 1, free: true };
    const remaining = tasks.filter((t) => isPhaseTest(t) && sameEpic(t.epic, holder.epic) && t.status !== 'done').length;
    return {
      index: i + 1, free: false, epic: holder.epic, taskId: holder.taskId || null, since: holder.since || null, ownerPid: holder.ownerPid || null,
      remaining, until: holder.since && remaining ? holder.since + remaining * etaMinutesPerTest * 60_000 : null,
    };
  });
}

// Warteschlange der Phasentests: noch nicht gestartet (bereit, unterbrochen oder blockiert). waitingForSlot = davon bereit/unterbrochen,
// aber ohne freien Slot für ihren Epic.
export function queueInfo(options, { tasks = [], external = [] } = {}) {
  const queued = tasks.filter((t) => isPhaseTest(t) && ['ready', 'interrupted', 'blocked'].includes(t.status));
  const waiting = queued.filter((t) => t.status !== 'blocked' && !slotAvailableFor(t.epic, options, { tasks, external }));
  return { queued: queued.length, waitingForSlot: waiting.length };
}

// Darf ein Phasentest dieses Epics jetzt starten? Ja, wenn der Epic schon einen Slot hält (sein Stack läuft über alle
// Phasentests weiter) oder weniger Epics halten als Slots existieren. Ohne `slots` (0): immer.
export function slotAvailableFor(epic, options, { tasks = [], external = [] } = {}) {
  if (!options.slots) return true;
  const holders = new Set([...ownHolders(tasks), ...external].map((h) => String(h.epic).toLowerCase()));
  return holders.has(String(epic || '').toLowerCase()) || holders.size < options.slots;
}
