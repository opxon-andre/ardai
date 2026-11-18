import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readStacks, slotOccupancy, slotAvailableFor, dataRootFrom } from '../lib/phasetest-slots.mjs';
import { selectTask } from '../lib/planning.mjs';
import { buildReportHtml } from '../lib/report.mjs';

function root(stacks) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slots-'));
  for (const [epic, state] of Object.entries(stacks)) {
    fs.mkdirSync(path.join(dir, epic));
    fs.writeFileSync(path.join(dir, epic, 'stack.json'), typeof state === 'string' ? state : JSON.stringify(state));
  }
  fs.mkdirSync(path.join(dir, 'ohne-zustand'));
  return dir;
}
const PORTS = [20443, 21443, 22443];

test('Slots: Belegung aus stack.json, nur lebende Besitzer zählen, Schätzung aus offenen Phasentests', () => {
  const dir = root({
    'dev-801': { ports: { https: 20443, db: 25000 }, ownerPid: 11, started: 1_700_000_000 },
    'dev-802': { ports: { https: 21443 }, ownerPid: 22, started: 1_700_000_100 },
    'dev-803': 'kaputt',
  });
  try {
    const stacks = readStacks(dir, { alive: (pid) => pid === 11 });
    assert.deepEqual(stacks.map((s) => s.epic).sort(), ['dev-801', 'dev-802']);
    const tasks = [
      { id: 'PT-1', type: 'phase-test', epic: 'DEV-801', status: 'running' },
      { id: 'PT-2', type: 'phase-test', epic: 'DEV-801', status: 'ready' },
      { id: 'PT-0', type: 'phase-test', epic: 'DEV-801', status: 'done' },
    ];
    const occ = slotOccupancy(stacks, PORTS, { tasks, etaMinutesPerTest: 30 });
    assert.equal(occ[0].free, false);
    assert.equal(occ[0].epic, 'dev-801');
    assert.equal(occ[0].taskId, 'PT-1');
    assert.equal(occ[0].remaining, 2);
    assert.equal(occ[0].since, 1_700_000_000_000);
    assert.equal(occ[0].until, 1_700_000_000_000 + 2 * 30 * 60_000);
    assert.equal(occ[1].free, true, 'Besitzer tot: Slot gilt als frei');
    assert.equal(occ[2].free, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual(readStacks(null), []);
  assert.deepEqual(readStacks(path.join(os.tmpdir(), 'gibt-es-nicht-slots')), []);
});

test('Slots: Phasentest wartet nur, wenn alle Slots von anderen Epics belegt sind', () => {
  const full = PORTS.map((port, i) => ({ port, free: false, epic: `dev-80${i}` }));
  assert.equal(slotAvailableFor('DEV-900', full), false);
  assert.equal(slotAvailableFor('DEV-801', full), true, 'der Epic hält schon einen Slot');
  assert.equal(slotAvailableFor('DEV-900', [...full.slice(0, 2), { port: 22443, free: true }]), true);
  assert.equal(slotAvailableFor('DEV-900', []), true, 'ohne Slots kein Warten');
});

test('Slots: die Auswahl überspringt einen wartenden Phasentest und nimmt andere Aufgaben', () => {
  const agents = { codex: { enabled: true, preferredDomains: [] } };
  const tasks = [
    { id: 'PT', type: 'phase-test', epic: 'DEV-900', status: 'ready', domain: ['x/'], dependsOn: [] },
    { id: 'A', type: 'impl', epic: 'DEV-901', status: 'ready', domain: ['y/'], dependsOn: [] },
  ];
  assert.equal(selectTask('codex', tasks, agents, { canStart: (t) => t.type !== 'phase-test' })?.id, 'A');
  assert.equal(selectTask('codex', [tasks[0]], agents, { canStart: (t) => t.type !== 'phase-test' }), null);
  assert.equal(selectTask('codex', [tasks[0]], agents)?.id, 'PT', 'ohne Bedingung startet er wie bisher');
});

test('Slots: Datenwurzel aus Konfiguration oder Umgebung; Bericht zeigt die Tabelle nur mit Konfiguration', () => {
  assert.equal(dataRootFrom({}, {}), null);
  assert.equal(dataRootFrom({}, { SW_PHASETEST_DATA_ROOT: ' /d ' }), '/d');
  assert.equal(dataRootFrom({ stackDataRoot: '/c' }, { SW_PHASETEST_DATA_ROOT: '/d' }), '/c');
  const state = { tasks: [], agents: {}, testResults: [], questions: [] };
  const info = { configured: true, slots: [{ port: 20443, free: false, epic: 'dev-807', since: 1_700_000_000_000, taskId: 'PT-1', remaining: 1, until: 1_700_003_600_000 }, { port: 21443, free: true }, { port: 22443, free: true }] };
  const html = buildReportHtml(state, { phaseSlots: info });
  assert.match(html, /Phasentest-Slots/);
  assert.match(html, /2 von 3 frei/);
  assert.match(html, /DEV-807/);
  assert.doesNotMatch(buildReportHtml(state, { phaseSlots: { configured: false, slots: [] } }), /Phasentest-Slots/);
  assert.doesNotMatch(buildReportHtml(state, {}), /Phasentest-Slots/);
});
