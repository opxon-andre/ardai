import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeT } from '../lib/i18n.mjs';
import { buildReportHtml, renderReport } from '../lib/report.mjs';

test('report uses all results from the latest run per task and excludes archived results', () => {
  const state = {
    tasks: [{ id: 'PROJ-1', status: 'done', title: 'active' }, { id: 'PROJ-2', status: 'done', title: 'archived', archivedAt: '2026-01-01' }],
    testResults: [
      { taskId: 'PROJ-1', at: '2026-01-01', result: 'fail', criterion: 'obsolete failure', component: 'lib' },
      { taskId: 'PROJ-1', at: '2026-01-02', result: 'pass', criterion: 'current success', component: 'lib', kind: 'check' },
      { taskId: 'PROJ-1', at: '2026-01-02', result: 'skip', criterion: 'current skip', component: 'lib', kind: 'ac' },
      { taskId: 'PROJ-2', at: '2026-01-03', result: 'fail', criterion: 'archived failure', component: 'lib' },
    ],
  };
  const before = structuredClone(state);
  const html = buildReportHtml(state, { fragmentOnly: true, jiraBaseUrl: 'https://jira.example.invalid/' });
  assert.match(html, /current success/);
  assert.match(html, /current skip/);
  assert.match(html, /2 Läufe/);
  assert.match(html, /<b style="color:var\(--ok\)">1<\/b>grün/);
  assert.match(html, /<b style="color:var\(--bad\)">0<\/b>rot/);
  assert.match(html, /<b>1\/1<\/b>Aufgaben fertig/);
  assert.match(html, /href="https:\/\/jira.example.invalid\/browse\/PROJ-1"/);
  assert.match(html, /id="sec-archive"/);
  assert.doesNotMatch(html, /obsolete failure|archived failure/);
  assert.deepEqual(state, before);
});

test('report escapes untrusted task, question, test and activity content', () => {
  const bad = '<img src=x onerror="bad()">&';
  const state = {
    tasks: [{ id: 'local', title: bad, status: 'failed', lastNote: bad }],
    questions: [{ id: 'Q1', taskId: 'local', blocking: true, question: bad, assumption: bad, context: bad }],
    testResults: [{ taskId: 'local', result: 'fail', at: '2026-01-01', criterion: bad, component: bad, note: bad }],
  };
  const html = buildReportHtml(state, { fragmentOnly: true, activity: [
    { agent: 'codex', task: 'local', updatedAt: Date.now(), items: [{ kind: 'error', text: bad }] },
  ] });
  assert.ok(html.split('&lt;img src=x onerror=&quot;bad()&quot;&gt;&amp;').length > 7);
  assert.doesNotMatch(html, /<img|onerror="bad/);
  assert.match(html, /badge fail">Rot/);
  assert.match(html, /<b>1<\/b>offene Fragen/);
});

test('empty report renders a standalone file and fragment without network or UI controls', (t) => {
  const root = fs.mkdtempSync(new URL('.report-', import.meta.url));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, 'nested', 'report.html');
  renderReport({}, out);
  const html = fs.readFileSync(out, 'utf8');
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /Keine aktiven Aufgaben/);
  assert.match(html, /Keine offenen Fragen/);
  assert.match(html, /Keine Testergebnisse zu aktiven Aufgaben/);
  assert.doesNotMatch(html.replace(/<script>[\s\S]*?<\/script>/g, ''), /<script[^>]+src=|<link[^>]+href=|<button|<form/);
  const fragment = buildReportHtml({}, { fragmentOnly: true });
  assert.match(fragment, /<h1>/);
  assert.doesNotMatch(fragment, /<!doctype|<html|<script/);
});

test('report surfaces only unresolved visible questions and retains open archived hints', () => {
  const state = {
    tasks: [{ id: 'archived', archivedAt: '2026-01-01', status: 'done' }],
    questions: [
      { id: 'Q1', taskId: 'archived', blocking: true, question: 'HIDDEN_ARCHIVED' },
      { id: 'Q2', taskId: 'missing', blocking: true, question: 'VISIBLE_BLOCKER' },
      { id: 'Q3', taskId: 'missing', blocking: true, answer: 'yes', question: 'HIDDEN_ANSWERED' },
      { id: 'Q4', taskId: 'archived', question: 'VISIBLE_HINT' },
      { id: 'Q5', taskId: 'archived', agent: 'orchestrator', question: 'HIDDEN_INTERNAL' },
      { id: 'Q6', taskId: 'archived', acknowledgedAt: '2026-01-02', question: 'HIDDEN_ACK' },
    ],
  };
  const html = buildReportHtml(state, { fragmentOnly: true });
  assert.match(html, /VISIBLE_BLOCKER/);
  assert.match(html, /VISIBLE_HINT/);
  assert.doesNotMatch(html, /HIDDEN_/);
  assert.match(html, /<b>1<\/b>offene Fragen/);
  assert.match(html, /<b>1<\/b>Hinweise/);
});


test('task lists show newest additions first without changing scheduler order', () => {
  const state = { tasks: [
    { id: 'OLD', status: 'failed' }, { id: 'ARCHIVE-OLD', status: 'done', archivedAt: '2026-01-03' },
    { id: 'NEW', status: 'ready' }, { id: 'ARCHIVE-NEW', status: 'done', archivedAt: '2026-01-01' },
  ] };
  const before = structuredClone(state);
  for (const fragmentOnly of [true, false]) {
    const html = buildReportHtml(state, { fragmentOnly });
    assert.ok(html.indexOf('<td class="task-ticket">NEW</td>') < html.indexOf('<td class="task-ticket">OLD</td>'));
    assert.ok(html.indexOf('<td class="task-ticket">ARCHIVE-NEW</td>') < html.indexOf('<td class="task-ticket">ARCHIVE-OLD</td>'));
  }
  assert.deepEqual(state, before);
});

test('bulk archive selection is available only for eligible active tasks in the live UI', () => {
  const state = { tasks: ['done', 'stopped', 'failed', 'ready', 'running', 'needs-human', 'interrupted'].map((status) => ({ id: status, status })) };
  state.tasks.push({ id: 'archived', status: 'done', archivedAt: '2026-01-01' });
  const html = buildReportHtml(state, { fragmentOnly: true, ui: { t: makeT('en') } });
  assert.match(html, /data-action="archive-selected" disabled>Archive selected/);
  assert.match(html, /data-archive-all/);
  assert.deepEqual([...html.matchAll(/data-archive-task="([^"]+)"/g)].map((m) => m[1]), ['interrupted', 'needs-human', 'running', 'ready', 'failed', 'stopped', 'done']);
  const staticHtml = buildReportHtml(state, { fragmentOnly: true });
  assert.doesNotMatch(staticHtml, /data-archive-task|data-archive-all|archive-selected/);
  const runningHtml = buildReportHtml({ tasks: [{ id: 'busy', status: 'running' }] }, { fragmentOnly: true, ui: { t: makeT('de') } });
  assert.match(runningHtml, /data-bulk-actions="stop clean"/);
  assert.match(runningHtml, /data-action="retry-selected" disabled/);
  assert.match(html, /id="sec-questions"/);
});

test('live report offers reload and indicates a pending restart', () => {
  const ui = { t: makeT('de'), instance: '123' };
  assert.match(buildReportHtml({}, { fragmentOnly: true, ui }), /data-action="reload">Änderungen neu laden/);
  assert.match(buildReportHtml({}, { fragmentOnly: true, ui: { ...ui, reloadRequested: true } }), /data-action="reload" disabled>Neuladen vorgemerkt/);
  assert.match(buildReportHtml({}, { ui }), /"instance":"123"/);
  assert.doesNotMatch(buildReportHtml({}), /data-action="reload"/);
});

test('siblings share one card, one overage switch and family token statistics in the requested order', () => {
  const agents = { codex: { kind: 'codex' }, codex2: { kind: 'codex' }, claude: { kind: 'claude' }, helper: { kind: 'claude', enabled: false } };
  const state = { agents: { codex: { runningTask: 'DEV-1' }, codex2: { runningTask: 'DEV-2' }, claude: { blockedUntil: '2099-01-01' } },
    tasks: [{ id: 'DEV-1', title: 'First <task>', status: 'running' }, { id: 'DEV-2', title: 'Second', status: 'running' }] };
  const before = structuredClone(state);
  const html = buildReportHtml(state, { agents, fragmentOnly: true, ui: { t: makeT('de') }, overage: { codex: true },
    jiraBaseUrl: 'https://jira.example.invalid',
    activity: [{ agent: 'codex2', task: 'DEV-2', updatedAt: Date.now(), items: [{ text: 'Editing <file>' }] }],
    capacity: { codex: { at: Date.now(), windows: [{ label: '5 Stunden', percent: 42 }] } },
    agentUsage: { codex: { input: 100, output: 20, cached: 40, fresh: 60, final: false } } });
  assert.equal((html.match(/class="agent-card"/g) || []).length, 2);
  assert.equal((html.match(/class="agent-instance"/g) || []).length, 4);
  const codex = html.slice(html.indexOf('<strong>Codex</strong>'), html.indexOf('<strong>Claude</strong>'));
  assert.match(codex, /data-agent="codex"/);
  assert.match(codex, /data-agent="codex2"/);
  assert.match(codex, /DEV-1.*First &lt;task&gt;/);
  assert.match(codex, /DEV-2.*Second/);
  assert.match(codex, /Editing &lt;file&gt;/);
  assert.equal((codex.match(/role="meter"/g) || []).length, 1);
  assert.match(codex, /data-overage="codex" checked/);
  assert.equal((codex.match(/data-overage=/g) || []).length, 1);
  assert.equal((html.match(/data-overage=/g) || []).length, 2);
  assert.match(codex, /<dt>In<\/dt><dd>≈ 100<\/dd>/);
  assert.match(codex, /<dt>Out<\/dt><dd>≈ 20<\/dd>/);
  assert.match(codex, /<dt>Cache<\/dt><dd>≈ 40<\/dd>/);
  assert.match(codex, /<dt>New<\/dt><dd>≈ 60<\/dd>/);
  const positions = ['data-agent="codex2"', 'role="meter"', 'data-overage=', 'Stand der Kapazität:', 'class="agent-consumption"'].map((s) => codex.indexOf(s));
  assert.ok(positions.every((p, i) => p >= 0 && (!i || p > positions[i - 1])));
  assert.match(html, /gesperrt bis/);
  assert.match(html, /deaktiviert/);
  assert.deepEqual(state, before);
  assert.equal((buildReportHtml(state, { agents }).match(/class="agent-card"/g) || []).length, 2);
});

test('graph card sits beside agents and reports separate indexes and unavailable states', () => {
  const graphStats = { enabled: true, checkedAt: Date.now(), graphs: [
    { name: 'codex', status: 'ready', files: 5, nodes: 30, edges: 40, functions: 20, classes: 5, languages: ['js<script>'], branch: 'task/<x>', updatedAt: '2026-10-24T10:00:00', incomplete: true },
    { name: 'codex2', status: 'busy' }, { name: 'claude', status: 'missing' },
  ] };
  const html = buildReportHtml({ agents: { codex: {} } }, { graphStats, fragmentOnly: true });
  const card = html.slice(html.indexOf('class="agent-card graph-card"'), html.indexOf('<h2>Offene Fragen'));
  assert.match(card, /Code Review Graph/);
  assert.match(card, /<details class="graph-index" id="graph-index-codex">\s*<summary>/);
  assert.equal((card.match(/<details class="graph-index"/g) || []).length, 3);
  assert.doesNotMatch(card, /<details[^>]*\sopen(?:[\s=>])/);
  assert.match(card, /Die Statistikabfrage liest den vorhandenen Index/);
  assert.match(card, /<dt>Dateien<\/dt><dd>5<\/dd>/);
  assert.match(card, /<dt>Knoten<\/dt><dd>30<\/dd>/);
  assert.match(card, /<dt>Beziehungen<\/dt><dd>40<\/dd>/);
  assert.match(card, /Indexaufbau unvollständig/);
  assert.match(card, /Index wird gerade aktualisiert/);
  assert.match(card, /Noch kein Index aufgebaut/);
  assert.match(card, /js&lt;script&gt;/);
  assert.match(card, /task\/&lt;x&gt;/);
  assert.doesNotMatch(card, /<script>/);
  assert.doesNotMatch(buildReportHtml({}, { graphStats: { enabled: false, graphs: [] } }), /class="agent-card graph-card"/);
});


test('each agent switch precedes its name and reflects its persisted state', () => {
  const state = { agents: { codex: { enabled: false, runningTask: 'A' }, codex2: { enabled: true } }, tasks: [{ id: 'A', status: 'running' }] };
  const html = buildReportHtml(state, { fragmentOnly: true, agents: { codex: { kind: 'codex', enabled: true }, codex2: { kind: 'codex', enabled: false } }, ui: { t: makeT('de'), token: 'test' } });
  assert.match(html, /data-agent-enabled="codex"[^>]*(?<!checked)><span class="switch"[^>]*><\/span><strong>codex<\/strong>/);
  assert.match(html, /data-agent-enabled="codex2"[^>]* checked><span class="switch"[^>]*><\/span><strong>codex2<\/strong>/);
  assert.match(html, /deaktiviert nach dieser Aufgabe/);
});

test('Size between title and Epic displays the actual Jira value, never the inferred estimate', () => {
  const state = { tasks: [
    { id: 'SIZE-1', title: 'First', status: 'ready', size: 'M', jiraSize: 'XL', epic: 'EPIC-1' },
    { id: 'SIZE-2', title: 'Missing', status: 'ready', size: 'L', epic: 'EPIC-2' },
    { id: 'SIZE-3', title: 'Empty', status: 'ready', size: 'S', jiraSize: '  ', epic: 'EPIC-3' },
    { id: 'SIZE-4', title: 'Escaped', status: 'done', jiraSize: '<XL>', archivedAt: '2026-01-01', epic: 'EPIC-4' },
  ] };
  const html = buildReportHtml(state, { fragmentOnly: true });
  assert.match(html, /<th>Titel<\/th><th>Size<\/th><th>Epic<\/th>/);
  assert.match(html, /<td>XL<\/td><td>EPIC-1<\/td>/);
  assert.match(html, /<td>-<\/td><td>EPIC-2<\/td>/);
  assert.match(html, /<td>-<\/td><td>EPIC-3<\/td>/);
  assert.match(html, /<td>&lt;XL&gt;<\/td><td>EPIC-4<\/td>/);
});

test('central view shows ticket IDs and instance attribution without local worker controls', () => {
  const html = buildReportHtml({ tasks: [
    { id: 'opaque-a', remoteTaskId: 'TASK-1', title: 'A', status: 'stopped', lastAgent: 'codex', instanceName: 'Berlin', instanceId: 'a', remoteAvailable: true, remoteActions: ['retry', 'clean'] },
    { id: 'opaque-b', remoteTaskId: 'TASK-1', title: 'B', status: 'running', assignedAgent: 'claude', instanceName: 'Laptop', instanceId: 'b', remoteAvailable: false, remoteActions: [] },
  ] }, { centralMode: true, centralInstances: [{ id: 'a', name: 'Berlin', online: true, runner: true, running: 0 }, { id: 'b', name: 'Laptop', online: false, running: 1 }],
    fragmentOnly: true, ui: { t: makeT('de'), instance: 'hub' } });
  assert.match(html, /data-central-filter/);
  assert.match(html, /codex<div class="muted">Berlin/);
  assert.match(html, /class="task-ticket">TASK-1/);
  assert.match(html, /data-task="opaque-a" data-display-task="TASK-1"/);
  assert.doesNotMatch(html, /data-action="stop" data-task="opaque-b"/);
  assert.doesNotMatch(html, /id="newjob"|data-action="stop-all"/);
  assert.match(html, /nicht erreichbar \/ veraltet/);
});

test('statistics messages share the capacity heading and never add a paragraph during refresh', () => {
  const states = [
    [{ statisticsLoading: true }, 'Statistik lädt …', 'Verbrauch, Kontingente und Qualität werden im Hintergrund geladen …'],
    [{ error: true }, 'Statistik nicht verfügbar', 'Statistik derzeit nicht verfügbar; erneuter Versuch beim nächsten Aktualisieren.'],
    [{}, '', ''],
  ];
  for (const [options, visible, accessible] of states) {
    const html = buildReportHtml({}, { fragmentOnly: true, ...options });
    const heading = html.match(/<div class="capacity-heading">([\s\S]*?)<\/div>/)?.[1];
    assert.ok(heading);
    assert.match(heading, /^<h2>Agenten und Kapazität<\/h2><span /);
    assert.ok(heading.includes(`aria-label="${accessible}"`));
    assert.ok(heading.includes(`>${visible}</span>`));
    assert.doesNotMatch(html, /<p[^>]*role="status">(?:Verbrauch|Statistik derzeit)/);
  }
});
