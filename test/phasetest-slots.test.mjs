import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { slotOptions, readExternalHolders, ownHolders, slotOccupancy, slotAvailableFor } from '../lib/phasetest-slots.mjs';
import { selectTask } from '../lib/planning.mjs';
import { buildReportHtml } from '../lib/report.mjs';

const pt = (id, epic, status) => ({ id, type: 'phase-test', epic, status });

test('Slots: ohne Konfiguration (slots 0) weder Anzeige noch Warten', () => {
  const o = slotOptions({});
  assert.equal(o.slots, 0);
  assert.equal(slotAvailableFor('E', o, { tasks: [pt('1', 'A', 'running'), pt('2', 'B', 'running')] }), true);
  assert.deepEqual(slotOccupancy(o, {}), []);
  assert.equal(slotOptions({ slots: '3', slotStateFile: '' }).stateFile, 'stack.json');
});

test('Slots: Halter aus dem eigenen State (laufende/unterbrochene Phasentests), je Epic einmal', () => {
  const tasks = [pt('1', 'A', 'running'), pt('2', 'a', 'interrupted'), pt('3', 'B', 'ready'), pt('4', 'C', 'done'), { id: 'X', type: 'impl', epic: 'D', status: 'running' }];
  assert.deepEqual(ownHolders(tasks).map((h) => h.epic), ['A']);
  const occ = slotOccupancy(slotOptions({ slots: 2 }), { tasks, etaMinutesPerTest: 30 });
  assert.equal(occ.length, 2);
  assert.equal(occ[0].free, false);
  assert.equal(occ[0].taskId, '1');
  assert.equal(occ[0].remaining, 2);
  assert.equal(occ[1].free, true);
});

test('Slots: externe Zustandsdateien, nur lebende Besitzer, Sekunden und Millisekunden, eigene Feldnamen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slots-'));
  try {
    const write = (name, state, file = 'stack.json') => {
      fs.mkdirSync(path.join(dir, name), { recursive: true });
      fs.writeFileSync(path.join(dir, name, file), typeof state === 'string' ? state : JSON.stringify(state));
    };
    write('e1', { ownerPid: 11, started: 1_700_000_000 });
    write('e2', { ownerPid: 22, started: 1_700_000_100_000 });
    write('e3', 'kaputt');
    write('e4', { pid: 44, since: 1_700_000_200 }, 'lock.json');
    fs.mkdirSync(path.join(dir, 'leer'));
    const alive = (pid) => pid !== 22;
    const holders = readExternalHolders(slotOptions({ slots: 3, slotStateDir: dir }), { alive });
    assert.deepEqual(holders.map((h) => [h.epic, h.since]), [['e1', 1_700_000_000_000]]);
    const custom = readExternalHolders(slotOptions({ slots: 3, slotStateDir: dir, slotStateFile: 'lock.json', slotPidField: 'pid', slotStartedField: 'since' }), { alive });
    assert.deepEqual(custom.map((h) => h.epic), ['e4']);
    const occ = slotOccupancy(slotOptions({ slots: 2 }), { tasks: [pt('1', 'E1', 'running')], external: holders, etaMinutesPerTest: 10 });
    assert.equal(occ[0].epic, 'E1');
    assert.equal(occ[0].since, 1_700_000_000_000, 'Startzeit aus der externen Datei ergänzt');
    assert.equal(occ[1].free, true, 'derselbe Epic zählt nur einmal');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual(readExternalHolders(slotOptions({ slots: 1 })), []);
  assert.deepEqual(readExternalHolders(slotOptions({ slots: 1, slotStateDir: path.join(os.tmpdir(), 'gibt-es-nicht-slots') })), []);
});

test('Slots: Phasentest wartet nur, wenn alle Slots von anderen Epics belegt sind', () => {
  const o = slotOptions({ slots: 2 });
  const tasks = [pt('1', 'A', 'running'), pt('2', 'B', 'running')];
  assert.equal(slotAvailableFor('C', o, { tasks }), false);
  assert.equal(slotAvailableFor('a', o, { tasks }), true, 'der Epic hält schon einen Slot');
  assert.equal(slotAvailableFor('C', o, { tasks: [tasks[0]] }), true);
  assert.equal(slotAvailableFor('C', o, { tasks: [tasks[0]], external: [{ epic: 'X' }] }), false, 'externe Halter zählen mit');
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

test('Slots: Bericht zeigt die Tabelle nur mit Konfiguration', () => {
  const state = { tasks: [], agents: {}, testResults: [], questions: [] };
  const info = { configured: true, slots: [{ index: 1, free: false, epic: 'dev-807', since: 1_700_000_000_000, taskId: 'PT-1', remaining: 1, until: 1_700_003_600_000 }, { index: 2, free: true }, { index: 3, free: true }] };
  const html = buildReportHtml(state, { phaseSlots: info });
  assert.match(html, /Phasentest-Slots/);
  assert.match(html, /2 von 3 frei/);
  assert.match(html, /DEV-807/);
  assert.doesNotMatch(buildReportHtml(state, { phaseSlots: { configured: false, slots: [] } }), /Phasentest-Slots/);
  assert.doesNotMatch(buildReportHtml(state, {}), /Phasentest-Slots/);
});

test('Warteschlange: nicht gestartete Phasentests, davon die ohne freien Slot', async () => {
  const { queueInfo } = await import('../lib/phasetest-slots.mjs');
  const o = slotOptions({ slots: 1 });
  const tasks = [pt('1', 'A', 'running'), pt('2', 'A', 'ready'), pt('3', 'B', 'ready'), pt('4', 'B', 'ready'), pt('5', 'C', 'blocked'), pt('6', 'D', 'done'), { id: 'X', type: 'impl', epic: 'E', status: 'ready' }];
  assert.deepEqual(queueInfo(o, { tasks }), { queued: 4, waitingForSlot: 2 }, 'A hält den Slot, B wartet, blockierte warten nicht auf den Slot');
  assert.deepEqual(queueInfo(slotOptions({ slots: 3 }), { tasks }), { queued: 4, waitingForSlot: 0 });
});

test('Bericht: Kacheln untereinander, Warteschlange sichtbar, Hinweistexte entfernt', () => {
  const state = { tasks: [], agents: {}, testResults: [], questions: [] };
  const html = buildReportHtml(state, {
    graphStats: { enabled: true, graphs: [{ name: 'claude', status: 'ready', files: 1, nodes: 2, edges: 1, functions: 1, classes: 0, languages: [], updatedAt: null, branch: null, incomplete: false, vectors: 0, embeddable: 0 }] },
    phaseSlots: { configured: true, queue: { queued: 5, waitingForSlot: 2 }, slots: [{ index: 1, free: true }] },
  }, );
  assert.match(html, /class="stack-cards">[\s\S]*Code Review Graph[\s\S]*Phasentest-Slots/);
  assert.match(html, /In der Warteschlange: 5 Phasentest\(s\) \(davon 2 warten auf einen freien Slot\)/);
  for (const gone of ['Indexstand = letzte Indexaktualisierung', 'Sind alle Slots belegt, wartet', 'Gilt für alle Geschwisteragenten']) assert.doesNotMatch(html, new RegExp(gone));
  const onlySlots = buildReportHtml(state, { phaseSlots: { configured: true, slots: [{ index: 1, free: true }] } });
  assert.doesNotMatch(onlySlots, /class="stack-cards"/);
  assert.match(onlySlots, /In der Warteschlange: 0 Phasentest/);
});

test('Phasentests: Schalter aus Umgebung, Oberfläche (State) und Config in dieser Rangfolge', async () => {
  const { phaseTestsControl, phaseTestsEnabled } = await import('../lib/phasetests.mjs');
  assert.deepEqual(phaseTestsControl({}, {}), { enabled: true, locked: false });
  assert.deepEqual(phaseTestsControl({ phaseTests: { enabled: false } }, {}), { enabled: false, locked: false });
  assert.deepEqual(phaseTestsControl({ phaseTests: { enabled: false } }, {}, true), { enabled: true, locked: false }, 'Schalter der Oberfläche vor der Config');
  assert.deepEqual(phaseTestsControl({}, { ARDAI_PHASE_TESTS: 'off' }, true), { enabled: false, locked: true }, 'Umgebung sperrt den Schalter');
  assert.equal(phaseTestsEnabled({}, { ARDAI_PHASE_TESTS: 'on' }, false), true);
  assert.throws(() => phaseTestsControl({}, { ARDAI_PHASE_TESTS: 'vielleicht' }), /on or off/);
});

test('Phasentests nehmen nur freie Agenten: Entwicklung hat Vorrang, ohne Entwicklungsaufgaben läuft der Phasentest', () => {
  const agents = { codex: { enabled: true, preferredDomains: [] } };
  const tasks = [
    { id: 'PT', type: 'phase-test', epic: 'E1', status: 'ready', domain: ['x/'], dependsOn: [] },
    { id: 'A', type: 'impl', epic: 'E2', status: 'ready', domain: ['y/'], dependsOn: [] },
  ];
  assert.equal(selectTask('codex', tasks, agents)?.id, 'A', 'Entwicklung zuerst');
  assert.equal(selectTask('codex', [tasks[0]], agents)?.id, 'PT', 'ohne Entwicklung belegt der Phasentest den freien Agenten');
});

test('Bericht: Schalter in der Kachel; abgeschaltet sind Slot-Liste und Warteschlange eingeklappt; Umgebung sperrt den Schalter', () => {
  const state = { tasks: [], agents: {}, testResults: [], questions: [] };
  const slots = [{ index: 1, free: true }, { index: 2, free: true }];
  const ui = { t: (k) => k, token: 't' };
  const on = buildReportHtml(state, { ui, phaseSlots: { configured: true, control: { enabled: true, locked: false }, queue: { queued: 2, waitingForSlot: 0 }, slots } });
  assert.match(on, /data-phasetests-enabled checked/);
  assert.match(on, /In der Warteschlange: 2 Phasentest/);
  const off = buildReportHtml(state, { ui, phaseSlots: { configured: true, control: { enabled: false, locked: false }, queue: { queued: 2, waitingForSlot: 0 }, slots } });
  assert.doesNotMatch(off, /data-phasetests-enabled checked/);
  assert.match(off, /Phasentests sind abgeschaltet/);
  assert.doesNotMatch(off, /In der Warteschlange/);
  assert.doesNotMatch(off, /<table>[^]*Voraussichtlich/);
  const locked = buildReportHtml(state, { ui, phaseSlots: { configured: false, slots: [], control: { enabled: false, locked: true } } });
  assert.match(locked, /disabled/);
  assert.match(locked, /ARDAI_PHASE_TESTS/);
  assert.doesNotMatch(buildReportHtml(state, { phaseSlots: { configured: true, control: { enabled: true, locked: false }, slots } }), /data-phasetests-enabled/, 'ohne Oberfläche kein Schalter');
});
