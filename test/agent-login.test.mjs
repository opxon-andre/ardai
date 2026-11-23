import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createAgentLogin, parseLoginOutput, parseStatus } from '../lib/agent-login.mjs';
import { buildAgentsHtml } from '../lib/agents-ui.mjs';
import { buildReportHtml } from '../lib/report.mjs';
import { makeT } from '../lib/i18n.mjs';

// Gespielter Prozess: sammelt die Eingabe, liefert Ausgabe, wird per finish() beendet.
function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  child.written = [];
  child.stdin = { write: (d) => child.written.push(String(d)), end() {} };
  child.kill = () => { child.killed = true; };
  child.finish = (code) => child.emit('close', code);
  return child;
}
const agents = () => ({ claude: { kind: 'claude', command: 'claude', enabled: true }, codex: { kind: 'codex', command: 'codex', enabled: true } });
const tick = () => new Promise((r) => setTimeout(r, 5));

test('status output of both CLIs is parsed; anything unclear counts as not signed in', () => {
  assert.deepEqual(parseStatus('claude', JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro', email: 'a@b.c' }), 0), { loggedIn: true, method: 'claude.ai', plan: 'pro', account: 'a@b.c' });
  assert.equal(parseStatus('claude', JSON.stringify({ loggedIn: false }), 1).loggedIn, false);
  assert.equal(parseStatus('claude', 'kein json', 0).loggedIn, false);
  assert.equal(parseStatus('codex', 'Logged in using ChatGPT\n', 0).loggedIn, true);
  assert.equal(parseStatus('codex', 'Not logged in', 1).loggedIn, false);
  assert.equal(parseStatus('codex', 'Not logged in', 0).loggedIn, false);
  const text = '\u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\u001b[94mYEWW-Q6ZA1\u001b[0m';
  assert.deepEqual(parseLoginOutput(text), { url: 'https://auth.openai.com/codex/device', code: 'YEWW-Q6ZA1' });
});

test('Claude sign-in: URL is passed on, the code goes to stdin, success is confirmed by the status command', async () => {
  const calls = [];
  let loggedIn = false;
  const spawnImpl = (cmd, args) => {
    const child = fakeChild(); calls.push([cmd, args.join(' '), child]);
    if (args[0] === 'auth' && args[1] === 'status') setImmediate(() => { child.stdout.emit('data', JSON.stringify({ loggedIn, authMethod: 'claude.ai' })); child.finish(0); });
    return child;
  };
  const login = createAgentLogin({ agents, spawnImpl });
  assert.equal((await login.status('claude')).loggedIn, false);
  const started = login.start('claude');
  assert.equal(started.state, 'waiting');
  const child = calls.find((c) => c[1] === 'auth login')[2];
  child.stdout.emit('data', 'Opening browser…\nIf the browser did not open, visit: https://claude.com/cai/oauth/authorize?code=true&state=x\nPaste code here > ');
  assert.equal(login.snapshot().claude.session.url, 'https://claude.com/cai/oauth/authorize?code=true&state=x');
  assert.throws(() => login.submit('claude', 'kurz'), /Ungültiger Code/);
  assert.throws(() => login.submit('claude', 'abc def ghi jkl'), /Ungültiger Code/);
  login.submit('claude', 'AbCdEf12345#xyz-789');
  assert.deepEqual(child.written, ['AbCdEf12345#xyz-789\n']);
  loggedIn = true;
  child.finish(0);
  await tick(); await tick();
  const snap = login.snapshot().claude;
  assert.equal(snap.session.state, 'done');
  assert.equal(snap.loggedIn, true);
  assert.ok(!JSON.stringify(snap).includes('AbCdEf12345'), 'der Code erscheint nirgends im Zustand');
});

test('Codex sign-in shows the device code, needs no input, and a failed or cancelled run is reported', async () => {
  const children = [];
  const spawnImpl = (cmd, args) => { const child = fakeChild(); children.push([args.join(' '), child]); return child; };
  const login = createAgentLogin({ agents, spawnImpl });
  login.start('codex');
  const child = children.find(([a]) => a === 'login --device-auth')[1];
  child.stdout.emit('data', 'Open https://auth.openai.com/codex/device\nCode YEWW-Q6ZA1 (expires in 15 minutes)');
  const session = login.snapshot().codex.session;
  assert.equal(session.code, 'YEWW-Q6ZA1');
  assert.equal(session.takesCode, false);
  assert.throws(() => login.submit('codex', 'YEWW-Q6ZA1'), /Keine Anmeldung/);
  assert.equal(login.start('codex').state, 'waiting', 'zweiter Start startet keinen zweiten Prozess');
  assert.equal(children.filter(([a]) => a === 'login --device-auth').length, 1);
  assert.equal(login.cancel('codex').state, 'failed');
  assert.equal(child.killed, true);
  assert.throws(() => login.start('gemini'), /Unbekannter Agent/);
});

test('a missing command counts as not signed in and a timeout ends the sign-in', async () => {
  const spawnImpl = () => { const child = fakeChild(); setImmediate(() => child.emit('error', new Error('ENOENT'))); return child; };
  const login = createAgentLogin({ agents, spawnImpl, timeoutMs: 10 });
  assert.equal((await login.status('claude')).loggedIn, false);
  login.start('codex');
  await tick(); await tick();
  assert.equal(login.snapshot().codex.session.state, 'failed');
});

test('page and tile: hint "Zum Login" only for a signed-out agent; page escapes its data', () => {
  const html = buildAgentsHtml({ token: '</script>', brand: { name: 'a<b' }, language: 'en' });
  assert.match(html, /aria-current="page">Sign-in</);
  assert.doesNotMatch(html, /<\/script>"/);
  const ui = { token: 'tok&1', t: makeT('de') };
  const config = { agents: { claude: { kind: 'claude', enabled: true }, codex: { kind: 'codex', enabled: true } } };
  const render = (agentLogin) => buildReportHtml({ agents: {}, tasks: [] }, { agents: config.agents, agentLogin, ui, currentProject: { id: 'p', name: 'p', root: '/p' }, projects: [] });
  const out = render({ claude: { loggedIn: false }, codex: { loggedIn: true } });
  assert.equal((out.match(/Zum Login/g) || []).length, 1);
  assert.match(out, /href="agents\?t=tok%261"/);
  assert.doesNotMatch(render({ claude: { loggedIn: null } }), /Zum Login/, 'unbekannt zeigt keinen Hinweis');
});

test('Codex reports its status on stderr; that output counts', async () => {
  const spawnImpl = () => { const child = fakeChild(); setImmediate(() => { child.stderr.emit('data', 'Logged in using ChatGPT\n'); child.finish(0); }); return child; };
  const login = createAgentLogin({ agents, spawnImpl });
  assert.equal((await login.status('codex')).loggedIn, true);
});
