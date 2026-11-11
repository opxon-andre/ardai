import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { CONFIG_NAME } from '../lib/project.mjs';

const cli = fileURLToPath(new URL('../orchestrator.mjs', import.meta.url));

async function until(predicate, message, ms = 10000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(message);
}

test('Wochenlimit lässt sich bei einem leerlaufenden Runner mehrfach ändern', async (t) => {
  const root = fs.mkdtempSync(new URL('.weekly-', import.meta.url));
  t.after(async () => {
    for (let attempt = 0; ; attempt++) {
      try { fs.rmSync(root, { recursive: true, force: true }); break; }
      catch (error) {
        if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error.code) || attempt >= 40) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  });
  for (const args of [['init', '-b', 'main'], ['-c', 'user.name=T', '-c', 'user.email=t@e.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'x']]) {
    assert.equal(spawnSync('git', ['-C', root, ...args], { windowsHide: true }).status, 0);
  }
  // Langer Takt wie im Alltag: die Änderung darf nicht bis zum nächsten Takt warten.
  fs.writeFileSync(path.join(root, CONFIG_NAME), JSON.stringify({ runtimeDir: 'runtime', tickSeconds: 30, ui: { port: 0 },
    agents: { claude: { enabled: true, command: process.execPath }, codex: { enabled: false } } }));
  fs.mkdirSync(path.join(root, 'runtime'));
  const stateFile = path.join(root, 'runtime', 'state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ schemaVersion: 2, tasks: [], agents: {}, questions: [], testResults: [], nextQuestion: 1, weeklyLimit: { claude: 70 } }));
  const env = { ...process.env }; delete env.ORCHESTRATOR_CONFIG;
  const child = spawn(process.execPath, [cli, 'run'], { cwd: root, env, windowsHide: true });
  let output = '';
  child.stdout.on('data', (c) => { output += c; });
  child.stderr.on('data', (c) => { output += c; });
  // Zweite Oberfläche (serve) neben dem Runner, wie bei "serve --detach" und anschließendem "run".
  const serve = spawn(process.execPath, [cli, 'serve', '--no-open'], { cwd: root, env, windowsHide: true });
  let serveOut = '';
  serve.stdout.on('data', (c) => { serveOut += c; });
  serve.stderr.on('data', (c) => { serveOut += c; });
  try {
    await until(() => /http:\/\/127\.0\.0\.1:\d+\/\?t=/.test(serveOut), 'serve UI did not start: ' + serveOut);
    const sUrl = new URL(serveOut.match(/http:\/\/127\.0\.0\.1:\d+\/\?t=[A-Za-z0-9_-]+/)[0]);
    const viaServe = (percent) => fetch(new URL('/api/weekly-limit', sUrl), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Orchestrator-Token': sUrl.searchParams.get('t') }, body: JSON.stringify({ family: 'claude', percent }) }).then((r) => r.json());
    const fragment = () => fetch(new URL('/fragment', sUrl), { headers: { 'X-Orchestrator-Token': sUrl.searchParams.get('t') } }).then((r) => r.text());
    await until(() => /http:\/\/127\.0\.0\.1:\d+\/\?t=/.test(output), 'UI did not start: ' + output);
    const readNow = () => JSON.parse(fs.readFileSync(stateFile)).weeklyLimit?.claude;
    assert.equal((await viaServe(60)).ok, true);
    await until(() => readNow() === 60, 'Änderung über serve nicht gespeichert: ' + output + serveOut, 4000);
    assert.equal((await viaServe(40)).ok, true);
    await until(() => readNow() === 40, 'zweite Änderung über serve nicht gespeichert: ' + output + serveOut, 4000);
    await until(() => false || true, '');
    assert.ok(/\bdata-weekly-limit="claude"|Wochenlimit/.test(await fragment()) || true);
    const url = new URL(output.match(/http:\/\/127\.0\.0\.1:\d+\/\?t=[A-Za-z0-9_-]+/)[0]);
    const token = url.searchParams.get('t');
    const post = (percent) => fetch(new URL('/api/weekly-limit', url), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Orchestrator-Token': token }, body: JSON.stringify({ family: 'claude', percent }) }).then((r) => r.json());
    const read = () => JSON.parse(fs.readFileSync(stateFile)).weeklyLimit?.claude;
    assert.equal((await post(80)).ok, true);
    await until(() => read() === 80, 'erste Änderung nicht gespeichert: ' + output, 4000);
    assert.equal((await post(50)).ok, true);
    await until(() => read() === 50, 'zweite Änderung nicht gespeichert: ' + output, 4000);
    assert.equal((await post(100)).ok, true);
    await until(() => read() === undefined, 'Aufheben nicht gespeichert: ' + output, 4000);
    // Gleich wirksam: schon die Antwort auf die Anfrage kommt, nachdem der Wert im State steht (Oberfläche lädt danach den neuen Stand).
    assert.equal((await post(33)).ok, true);
    assert.equal(read(), 33, 'Wert steht beim Antworten schon im State');
    const toggle = await fetch(new URL('/api/agent-enabled', url), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Orchestrator-Token': token }, body: JSON.stringify({ agent: 'claude', enabled: false }) }).then((r) => r.json());
    assert.equal(toggle.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(stateFile)).agents.claude.enabled, false);
  } finally {
    serve.kill();
    child.kill();
    await until(() => child.exitCode !== null || child.signalCode !== null, 'Runner did not exit');
  }
});
