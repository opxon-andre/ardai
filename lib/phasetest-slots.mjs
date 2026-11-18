// Belegung der Phasentest-Slots (lokale Kante, feste Ports wie 20443/21443/22443) aus den Zustandsdateien von
// tools/e2e/phasetest_stack.py: <SW_PHASETEST_DATA_ROOT>/<epic>/stack.json mit { ports, ownerPid, started (Sekunden) }.
// Reine Lese-Funktionen. Ohne Datenwurzel oder ohne konfigurierte Slots gibt es keine Anzeige und kein Warten.
import fs from 'node:fs';
import path from 'node:path';
import { isAlive } from './platform.mjs';

export const DEFAULT_SLOT_PORTS = [20443, 21443, 22443];
export const STATE_FILE = 'stack.json';

export function dataRootFrom(config = {}, env = process.env) {
  const value = String(config.stackDataRoot || env.SW_PHASETEST_DATA_ROOT || '').trim();
  return value || null;
}

// Alle Stacks mit Zustandsdatei. started: Millisekunden. alive: lebt der Besitzerprozess noch?
export function readStacks(dataRoot, { alive = isAlive } = {}) {
  if (!dataRoot) return [];
  let entries = [];
  try { entries = fs.readdirSync(dataRoot, { withFileTypes: true }); } catch { return []; }
  const stacks = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const state = JSON.parse(fs.readFileSync(path.join(dataRoot, entry.name, STATE_FILE), 'utf8'));
      const ports = state?.ports && typeof state.ports === 'object' ? state.ports : {};
      const pid = Number(state?.ownerPid);
      stacks.push({
        epic: entry.name, ports, portValues: Object.values(ports).map(Number).filter(Number.isFinite),
        slot: Number.isFinite(Number(state?.slot)) ? Number(state.slot) : null,
        ownerPid: Number.isSafeInteger(pid) && pid > 0 ? pid : null,
        started: Number.isFinite(Number(state?.started)) ? Number(state.started) * 1000 : null,
        alive: Number.isSafeInteger(pid) && pid > 0 ? Boolean(alive(pid)) : false,
      });
    } catch { /* kein Stack oder unlesbar */ }
  }
  return stacks;
}

// Slot-Tabelle: je Slot-Port frei oder belegt (nur von einem lebenden Besitzer). `until` = Beginn + geschätzte Restdauer
// (verbleibende Phasentests des Epics × etaMinutesPerTest), nur eine Schätzung.
export function slotOccupancy(stacks, slotPorts = DEFAULT_SLOT_PORTS, { tasks = [], etaMinutesPerTest = 60 } = {}) {
  return slotPorts.map((port) => {
    const stack = stacks.find((s) => s.alive && (s.slot === port || s.portValues.includes(port)));
    if (!stack) return { port, free: true };
    const remaining = tasks.filter((t) => t.type === 'phase-test' && String(t.epic || '').toLowerCase() === stack.epic.toLowerCase() && t.status !== 'done' && !t.archivedAt).length;
    const running = tasks.find((t) => t.type === 'phase-test' && t.status === 'running' && String(t.epic || '').toLowerCase() === stack.epic.toLowerCase());
    return {
      port, free: false, epic: stack.epic, ownerPid: stack.ownerPid, since: stack.started,
      taskId: running?.id || null, remaining,
      until: stack.started && remaining ? stack.started + Math.max(1, remaining) * etaMinutesPerTest * 60_000 : null,
    };
  });
}

// Darf ein Phasentest dieses Epics jetzt starten? Ja, wenn der Epic schon einen Slot hält (sein Stack läuft über alle
// Phasentests weiter) oder mindestens ein Slot frei ist. Ohne Slots: immer.
export function slotAvailableFor(epic, occupancy) {
  if (!occupancy.length) return true;
  if (occupancy.some((s) => !s.free && String(s.epic).toLowerCase() === String(epic || '').toLowerCase())) return true;
  return occupancy.some((s) => s.free);
}
