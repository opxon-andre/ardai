import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { formatLogLine, createLogGate, setLogLevel, logLevel, log } from '../lib/util.mjs';

const utilUrl = new URL('../lib/util.mjs', import.meta.url).href;

test('log line carries the level and prints errors with their stack', () => {
  const line = formatLogLine('warn', ['Aktion', { a: 1 }, new Error('kaputt')]);
  assert.match(line, /^\[.+\] WARN  Aktion \{"a":1\} Error: kaputt\n\s+at /);
  assert.match(formatLogLine('error', ['x']), / ERROR x$/);
});

test('level threshold filters and unknown levels are rejected', () => {
  const out = []; const orig = { l: console.log, e: console.error };
  console.log = (m) => out.push(m); console.error = (m) => out.push(m);
  const before = logLevel();
  try {
    setLogLevel('warn'); log.debug('d'); log.info('i'); log('i2'); log.warn('w'); log.error('e');
    setLogLevel('debug'); log.debug('d2');
  } finally { console.log = orig.l; console.error = orig.e; setLogLevel(before); }
  assert.deepEqual(out.map((l) => l.match(/ (DEBUG|INFO|WARN|ERROR) +(\S+)$/).slice(1).join(':')), ['WARN:w', 'ERROR:e', 'DEBUG:d2']);
  assert.throws(() => setLogLevel('laut'), /Unbekannte Log-Stufe/);
});

test('log gate lets a repeated message through once per window and reports the suppressed count', () => {
  let t = 0; const gate = createLogGate({ windowMs: 1000, now: () => t });
  assert.equal(gate('a'), 0);
  assert.equal(gate('a'), -1); assert.equal(gate('a'), -1);
  assert.equal(gate('b'), 0);
  t = 1500;
  assert.equal(gate('a'), 2);
  assert.equal(gate('a'), -1);
});

test('a crash leaves start line, error with stack and exit line in the log', () => {
  const code = `import { installProcessDiagnostics } from ${JSON.stringify(utilUrl)}; installProcessDiagnostics({ name: 'T', version: '9.9', heartbeatMs: 0 }); setTimeout(() => { throw new Error('boom'); }, 10);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, ARDAI_LOG_LEVEL: 'info' } });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /INFO  T startet: Version 9\.9, Node v\d+/);
  assert.match(r.stderr, /ERROR Unbehandelter Fehler, Prozess wird beendet: Error: boom\n\s+at /);
  assert.match(r.stdout, /INFO  Prozess endet \(Code 1\)/);
});

test('repeated UI errors are logged once with stack, not hundreds of times', async () => {
  const { startServer } = await import('../lib/server.mjs');
  const lines = []; const mk = (level) => (...p) => lines.push([level, p.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ')]);
  const logger = Object.assign(mk('info'), { warn: mk('warn'), error: mk('error'), debug: mk('debug'), info: mk('info') });
  const ui = await startServer({ port: 48731, t: (k) => k, page: () => { throw new Error('Cannot read x'); }, fragment: () => '', log: logger, token: 'a'.repeat(24) });
  try {
    for (let i = 0; i < 5; i++) assert.equal((await fetch(`${ui.url}`)).status, 500);
    assert.equal((await fetch(`http://127.0.0.1:48731/?t=wrong`)).status, 403);
  } finally { ui.server.close(); }
  const errors = lines.filter(([l]) => l === 'error');
  assert.equal(errors.length, 1);
  assert.match(errors[0][1], /UI-Fehler bei GET \/: Error: Cannot read x\n\s+at /);
  assert.ok(lines.some(([l, m]) => l === 'warn' && /ungültigem Token/.test(m)));
  assert.ok(!lines.some(([, m]) => m.includes('wrong')), 'token is never logged');
});
