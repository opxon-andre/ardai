import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { weeklyLimitHit, weekProgress, WEEK_MS } from '../lib/usage.mjs';
import { buildReportHtml } from '../lib/report.mjs';
import { detach, down, readPid, parseUrls, waitForUrls } from '../lib/detach.mjs';

test('detach: Adressen aus dem Protokoll, nur neue Zeilen', async () => {
  const text = '[1] Web-Oberfläche: http://127.0.0.1:4711/?t=abc\n[1] LAN / VPN: http://192.168.1.5:4711/?t=abc\n[1] Sonstiges http://x\n';
  assert.deepEqual(parseUrls(text), ['http://127.0.0.1:4711/?t=abc', 'http://192.168.1.5:4711/?t=abc']);
  assert.deepEqual(parseUrls('[1] Web UI: http://127.0.0.1:1/'), ['http://127.0.0.1:1/']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-'));
  try {
    const logFile = path.join(dir, 'serve.log');
    fs.writeFileSync(logFile, 'Web UI: http://old:1/\n');
    const offset = fs.statSync(logFile).size;
    fs.appendFileSync(logFile, 'Web UI: http://127.0.0.1:2/\nLAN / VPN: http://10.0.0.2:2/\n');
    assert.deepEqual(await waitForUrls({ logFile, offset, pid: 1, graceMs: 0, sleep: async () => {} }), ['http://127.0.0.1:2/', 'http://10.0.0.2:2/']);
    assert.deepEqual(await waitForUrls({ logFile: path.join(dir, 'none.log'), pid: 99, alive: () => false, sleep: async () => {} }), [], 'Prozess beendet: kein Warten bis zum Timeout');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const NOW = Date.parse('2026-11-11T12:00:00Z');
const cap = (percent, resetsAt, extra = {}) => ({ windows: [{ label: '5 Stunden', percent: 10, resetsAt: NOW + 3600e3 }, { label: 'Woche', percent, resetsAt, ...extra }] });

test('weeklyLimitHit: nur bei laufendem Fenster und erreichtem Limit', () => {
  const resets = NOW + 2 * 86400e3;
  assert.equal(weeklyLimitHit(cap(80, resets), 80, NOW), true);
  assert.equal(weeklyLimitHit(cap(79, resets), 80, NOW), false);
  assert.equal(weeklyLimitHit(cap(99, resets), 100, NOW), false, '100 % = kein Limit');
  assert.equal(weeklyLimitHit(cap(99, resets), null, NOW), false);
  assert.equal(weeklyLimitHit(cap(0, null, { reset: true }), 10, NOW), false, 'zurückgesetztes Fenster zählt nicht');
  assert.equal(weeklyLimitHit(undefined, 50, NOW), false);
});

test('weekProgress: Anteil der Woche seit Reset minus 7 Tage', () => {
  assert.equal(weekProgress(cap(10, NOW + WEEK_MS / 2), NOW), 50);
  assert.equal(weekProgress(cap(10, NOW + WEEK_MS), NOW), 0);
  assert.equal(weekProgress(cap(10, NOW + 1000), NOW), 100);
  assert.equal(weekProgress(cap(0, null, { reset: true }), NOW), null);
});

const html = (capacity, weeklyLimits, ui = { t: (k) => k, token: 'x' }) => buildReportHtml({ tasks: [], agents: { claude: {} } }, {
  agents: { claude: { kind: 'claude' } }, capacity: { claude: capacity }, weeklyLimits, ui,
});

test('Statusseite: gelbe Zeitlinie über dem Balken, grüner Schieberegler, Hinweis bei erreichtem Limit', () => {
  const out = html(cap(85, Date.now() + 86400e3), { claude: 80 });
  assert.match(out, /class="week-time"/);
  assert.match(out, /type="range" class="week-limit"[^>]*value="80"[^>]*data-weekly-limit="claude"/);
  assert.match(out, /Limit erreicht/);
  assert.ok(out.indexOf('class="week-time"') < out.lastIndexOf('class="meter '), 'Zeitlinie liegt vor (über) dem Verbrauchsbalken');
  assert.equal((out.match(/data-weekly-limit=/g) || []).length, 1, 'nur das Wochenfenster hat einen Regler');
});

test('Statusseite: ohne Limit kein Hinweis, Regler auf 100 %, ohne UI kein Regler', () => {
  const open = html(cap(85, Date.now() + 86400e3), {});
  assert.doesNotMatch(open, /Limit erreicht/);
  assert.match(open, /class="week-limit"[^>]*value="100"/);
  assert.doesNotMatch(html(cap(85, Date.now() + 86400e3), { claude: 80 }, null), /week-limit"/);
});

test('detach: startet abgekoppelt, schreibt PID, verhindert Doppelstart, down beendet', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'detach-'));
  try {
    const calls = [];
    const spawnImpl = (exe, argv, options) => { calls.push({ argv, options }); return { pid: 4242, unref() {} }; };
    const first = detach({ script: 'o.mjs', cmd: 'serve', args: ['--lan', '--detach', '--open'], runtimeDir: dir, cwd: dir, spawnImpl });
    assert.deepEqual([first.already, first.pid], [false, 4242]);
    assert.deepEqual(calls[0].argv, ['o.mjs', 'serve', '--lan', '--no-open']);
    assert.equal(calls[0].options.detached, true);
    assert.equal(fs.readFileSync(path.join(dir, 'serve.pid'), 'utf8').trim(), '4242');

    // PID gehört zu keinem lebenden Prozess: readPid sieht sie nicht, ein zweiter Start ist erlaubt
    assert.equal(readPid(dir, 'serve'), null);
    fs.writeFileSync(path.join(dir, 'run.pid'), `${process.pid}\n`);
    const again = detach({ script: 'o.mjs', cmd: 'run', args: ['--detach'], runtimeDir: dir, cwd: dir, spawnImpl });
    assert.equal(again.already, true);
    assert.equal(calls.length, 1);

    const killed = [];
    assert.deepEqual(down({ runtimeDir: dir, kill: (pid) => killed.push(pid) }), [{ cmd: 'run', pid: process.pid }]);
    assert.deepEqual(killed, [process.pid]);
    assert.equal(fs.existsSync(path.join(dir, 'run.pid')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
