import test from 'node:test';
import assert from 'node:assert/strict';
import { planStart, startObstacles, startBoosts, dependencyTree, openDependencyOrder, formatTree } from '../lib/task-start.mjs';
import { selectTask } from '../lib/planning.mjs';

const task = (id, status, extra = {}) => ({ id, status, title: id, domain: [`src/${id}/`], dependsOn: [], ...extra });

test('Start: Hinweise mit Lösungsvorschlag, wenn die Aufgabe nicht starten kann', () => {
  const tasks = [task('A', 'stopped'), task('B', 'failed'), task('C', 'ready'), task('D', 'running', { assignedAgent: 'codex' }), task('E', 'done'), task('F', 'ready', { archivedAt: 'x' })];
  const ctx = { questions: [{ id: 'Q1', taskId: 'C', blocking: true, answer: null }], cli: 'ardai' };
  assert.match(planStart(tasks[0], tasks, ctx).reasons[0], /retry A/);
  assert.match(planStart(tasks[1], tasks, ctx).reasons[0], /retry B/);
  assert.match(planStart(tasks[2], tasks, ctx).reasons[0], /Q1.*beantworten/);
  assert.match(planStart(tasks[3], tasks, ctx).reasons[0], /läuft bereits/);
  assert.match(planStart(tasks[4], tasks, ctx).reasons[0], /bereits fertig/);
  assert.match(planStart(tasks[5], tasks, ctx).reasons[0], /unarchive F/);
});

test('Start: Abhängigkeitsbaum, Reihenfolge und blockierte Vorbedingungen', () => {
  const tasks = [task('A', 'done'), task('B', 'failed', { dependsOn: ['A'] }), task('C', 'ready', { dependsOn: ['B'] }), task('D', 'ready', { dependsOn: ['C', 'B'] })];
  const plan = planStart(tasks[3], tasks, { questions: [] });
  assert.equal(plan.ok, true);
  assert.equal(plan.needsDecision, true);
  assert.deepEqual(plan.openDeps, ['B', 'C']);
  assert.deepEqual(plan.blockedDeps, ['B']);
  const text = formatTree(dependencyTree(tasks[3], tasks));
  assert.match(text, /- C \[ready\]\n {2}- B \[failed\] ⚠ blockiert/);
  assert.match(text, /- B \[failed\] \(siehe oben\)|- B \[failed\] ⚠ blockiert/);
  assert.equal(planStart(tasks[0] && task('X', 'ready'), tasks, { questions: [] }).needsDecision, false);
  assert.deepEqual(openDependencyOrder(dependencyTree(tasks[3], tasks)), ['B', 'C']);
});

test('Start: Hindernisse nennen Bereichskonflikt und gesperrten Agenten', () => {
  const tasks = [task('A', 'running', { domain: ['src/x/'] }), task('B', 'ready', { domain: ['src/x/y/'] })];
  const agents = { codex: { enabled: true, available: false, blockedUntil: '2026-11-18T20:00:00Z', busy: false }, claude: { enabled: true, available: true, busy: true } };
  const out = startObstacles(tasks[1], tasks, { agents });
  assert.ok(out.some((l) => /Bereichskonflikt mit laufender Aufgabe A/.test(l)));
  assert.ok(out.some((l) => /Agent gesperrt: codex/.test(l)));
  assert.deepEqual(startObstacles(task('C', 'ready'), [task('C', 'ready')], { agents: { codex: { enabled: true, available: true, busy: false } } }), []);
});

test('Start-Bonus: Vorbedingungen vor der Aufgabe, spätere Anforderung vor früherer, Auswahl folgt dem Bonus', () => {
  const b1 = startBoosts(['B', 'C', 'D'], 1);
  assert.ok(b1.B > b1.C && b1.C > b1.D);
  const b2 = startBoosts(['Z'], 2);
  assert.ok(b2.Z > b1.B);
  const tasks = [task('P', 'ready', { preferredAgent: 'codex' }), task('Q', 'ready', { startBoost: b2.Z })];
  const agents = { codex: { enabled: true, preferredDomains: [] } };
  assert.equal(selectTask('codex', tasks, agents)?.id, 'Q');
});
