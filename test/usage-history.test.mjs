import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ARCHIVES, RANGES, sampleUsage, resetUsage, usageSeries } from '../lib/usage-history.mjs';
import { ReportStatistics } from '../lib/report-statistics.mjs';

const DAY = 86400_000;
function fixture(t) {
  const root = fs.mkdtempSync(new URL('.usage-history-', import.meta.url));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return path.join(root, 'history.json');
}
const usage = (fresh, cached = 0, output = 0, runs = 1) => ({ fresh, cached, output, runs, final: true });

test('new history excludes old logs, records increments and resets only one family display', (t) => {
  const file = fixture(t), start = 10 * DAY;
  let result = sampleUsage(file, { codex: usage(100, 20, 10), claude: usage(50) }, ['codex', 'claude'], start);
  assert.equal(result.display.codex.total, 0);
  result = sampleUsage(file, { codex: usage(130, 25, 20), claude: usage(70) }, undefined, start + 1000);
  assert.equal(result.display.codex.input, 35);
  assert.equal(result.totals.codex.total, 45);
  resetUsage(file, 'codex', start + 2000);
  result = sampleUsage(file, { codex: usage(130, 25, 20), claude: usage(70) }, undefined, start + 3000);
  assert.deepEqual(['fresh', 'cached', 'input', 'output', 'total'].map((key) => result.display.codex[key]), [0, 0, 0, 0, 0]);
  assert.equal(result.display.codex.since, start + 2000);
  assert.equal(result.display.claude.total, 20);
  assert.equal(result.totals.codex.total, 45);
  result = sampleUsage(file, { codex: usage(137, 29, 22), claude: usage(70) }, undefined, start + 4000);
  assert.equal(result.display.codex.total, 13);
  assert.equal(result.totals.codex.total, 58);
  const graph = usageSeries(file, 'day', start + 5000);
  assert.equal(graph.series.find((s) => s.name === 'codex').points.reduce((sum, p) => sum + p[1], 0), 58);
  assert.equal(graph.series.find((s) => s.name === 'claude').total.total, 20);
  assert.throws(() => resetUsage(file, 'other'), /Unbekannte/);
  assert.throws(() => usageSeries(file, 'other'), /Zeitraum/);
});

test('round-robin archives remain bounded and totals survive more than a year of samples', (t) => {
  const file = fixture(t), start = 10 * DAY;
  sampleUsage(file, { codex: usage(0) }, undefined, start);
  for (let day = 1; day <= 800; day++) sampleUsage(file, { codex: usage(day * 10) }, undefined, start + day * DAY);
  const stored = JSON.parse(fs.readFileSync(file));
  stored.families.codex.archives.forEach((archive, index) => assert.ok(archive.length <= ARCHIVES[index].slots));
  assert.equal(stored.families.codex.total.fresh, 8000);
  for (const range of Object.keys(RANGES)) {
    const graph = usageSeries(file, range, start + 800 * DAY);
    assert.equal(graph.series[0].total.total, 8000);
    assert.ok(graph.series[0].points.length <= ARCHIVES[RANGES[range].archive].slots);
    assert.ok(graph.series[0].points.every((p) => p[0] >= graph.from - graph.step));
  }
  assert.ok(fs.statSync(file).size < 100_000);
});

test('final usage corrects provisional estimates without negative graph values or repeated counting', (t) => {
  const file = fixture(t), start = 10 * DAY;
  sampleUsage(file, { codex: usage(100) }, undefined, start);
  sampleUsage(file, { codex: usage(150) }, undefined, start + 1000);
  let result = sampleUsage(file, { codex: usage(140) }, undefined, start + 3600_000);
  assert.equal(result.totals.codex.total, 40);
  result = sampleUsage(file, { codex: usage(140) }, undefined, start + 3601_000);
  assert.equal(result.totals.codex.total, 40);
  const graph = usageSeries(file, 'day', start + 3602_000);
  assert.ok(graph.series[0].points.every((p) => p[1] >= 0));
  assert.equal(graph.series[0].points.reduce((sum, p) => sum + p[1], 0), 40);
});

test('different repositories and expired archives never share totals or resets', (t) => {
  const first = fixture(t), second = fixture(t), start = 10 * DAY;
  sampleUsage(first, { codex: usage(0) }, undefined, start);
  sampleUsage(second, { codex: usage(0) }, undefined, start);
  sampleUsage(first, { codex: usage(100) }, undefined, start + 1);
  sampleUsage(second, { codex: usage(200) }, undefined, start + 1);
  resetUsage(first, 'codex', start + 2);
  assert.equal(sampleUsage(second, { codex: usage(200) }, undefined, start + 3).display.codex.total, 200);
  const graph = usageSeries(first, 'year', start + 800 * DAY);
  assert.equal(graph.series[0].total.total, 100);
  assert.ok(graph.series[0].points.every((p) => p[1] === 0));
});

test('history writer excludes concurrent writers and recovers a dead process lock', (t) => {
  const file = fixture(t);
  fs.writeFileSync(`${file}.lock`, String(process.pid));
  assert.throws(() => sampleUsage(file, {}), /gerade aktualisiert/);
  fs.writeFileSync(`${file}.lock`, '2147483647');
  assert.doesNotThrow(() => sampleUsage(file, {}));
  assert.equal(fs.existsSync(`${file}.lock`), false);
});

test('statistics worker counts sibling logs together after baseline and retains totals across restart', async (t) => {
  const file = fixture(t), root = path.dirname(file);
  const event = (count) => JSON.stringify({ type: 'turn.completed', usage: { input_tokens: count, output_tokens: 5 } }) + '\n';
  const log = path.join(root, 'DEV-1-codex-1000.jsonl');
  fs.writeFileSync(log, event(100));
  const options = { logDir: root, historyFile: file, agents: { codex: { kind: 'codex' }, codex2: { kind: 'codex' } } };
  let reader = new ReportStatistics(options);
  t.after(async () => { await reader.close(); });
  assert.equal((await reader.fresh()).agentUsage.codex.total, 0);
  fs.appendFileSync(log, event(20));
  fs.writeFileSync(path.join(root, 'DEV-2-codex2-2000.jsonl'), event(30));
  assert.equal((await reader.fresh()).agentUsage.codex.total, 60);
  await reader.close(); reader = new ReportStatistics(options);
  assert.equal((await reader.fresh()).agentUsage.codex.total, 60);
  resetUsage(file, 'codex');
  const result = await reader.fresh();
  assert.equal(result.agentUsage.codex.total, 0);
  assert.equal(result.usageHistory.totals.codex.total, 60);
});
