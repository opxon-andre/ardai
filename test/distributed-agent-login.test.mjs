import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { AgentLogins, loginPrompt } from '../lib/distributed/agent-login.mjs';
import { effectiveAgentHome, workerAgentHome, credentialFile, loginEnvironment } from '../lib/distributed/agent-auth.mjs';
import { ProjectExecutor } from '../lib/distributed/executor.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';
import { page } from '../lib/distributed/page.mjs';

function fixture(t, options = {}) {
  const root = fs.mkdtempSync('/tmp/ardai-agent-login-'), store = new InstallationStore(path.join(root, 'installation'));
  initializeWorker(store);
  const cli = path.join(root, 'fake-agent.mjs');
  fs.writeFileSync(cli, `import fs from 'node:fs';import path from 'node:path';import http from 'node:http';
const kind=process.argv[2];
if(!fs.existsSync(kind==='codex'?process.env.CODEX_HOME:process.env.CLAUDE_CONFIG_DIR))process.exit(11);
if(process.env.OPENAI_API_KEY||process.env.ANTHROPIC_API_KEY||process.env.ARDAI_UI_TOKEN)process.exit(9);
const browserMode=kind==='codex'&&process.argv.slice(3).join(' ')==='login';
const apiKeyMode=kind==='codex'&&process.argv.slice(3).join(' ')==='login --with-api-key';
if(kind==='codex'&&!browserMode&&!apiKeyMode&&process.argv.slice(3).join(' ')!=='login --device-auth')process.exit(10);
if(kind==='claude'&&process.argv.slice(3).join(' ')!=='auth login --claudeai')process.exit(10);
const url=browserMode?'https://auth.openai.com/oauth/authorize?response_type=code&id_token_add_organizations=true&codex_cli_simplified_flow=true&state=private-browser-state&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback':kind==='codex'?'https://auth.openai.com/codex/device':'https://claude.com/cai/oauth/authorize?code=true&state=private-state&code_challenge=challenge';
if(!browserMode)console.log('INTERNAL_SECRET_NEVER_RETURN '+url+'\\n'+(kind==='codex'?'ABCD-EFGH':'Paste code here if prompted > '));
const file=path.join(process.env.HOME,kind==='codex'?'.codex/auth.json':'.claude/.credentials.json');
const finish=()=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({secret:'CREDENTIAL_SECRET_NEVER_RETURN'}));process.exit(0)};
if(browserMode){const server=http.createServer((req,res)=>{const url=new URL(req.url,'http://127.0.0.1:1455');if(url.pathname==='/success'){if(url.search){res.writeHead(400);res.end();return;}res.end('private HTML must not be returned');server.close(()=>process.exit(0));return;}if(url.pathname!=='/auth/callback'||url.searchParams.get('state')!=='private-browser-state'||url.searchParams.get('code')!=='private-oauth-code'){res.writeHead(400);res.end();return;}fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({auth_mode:'chatgpt',tokens:{access_token:'private-new-token'}}));res.writeHead(302,{Location:'http://127.0.0.1:1455/success?access_token=private-redirect-token'});res.end();});server.listen(1455,'127.0.0.1',()=>console.log(url));}else if(apiKeyMode){let value='';process.stdin.on('data',data=>value+=data);process.stdin.on('end',()=>{const key=value.trim();console.log(key);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({OPENAI_API_KEY:key}),{mode:0o644});process.exit(0)});}else if(kind==='codex')setTimeout(finish,300);else process.stdin.once('data',data=>{if(data.toString().trim()==='manual#code')finish();else process.exit(1)});
setInterval(()=>{},1000);
`);
  const manager = new AgentLogins(store, { env: { ...process.env, OPENAI_API_KEY: 'host-key', ANTHROPIC_API_KEY: 'host-key', ARDAI_UI_TOKEN: 'host-secret' }, command: kind => [process.execPath, cli, kind], ...options });
  t.after(() => { manager.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { store, manager, root };
}
async function until(predicate) {
  const end = Date.now() + 5000;
  while (!predicate()) { if (Date.now() > end) throw new Error('Login timed out'); await new Promise(r => setTimeout(r, 15)); }
}

test('headless device login completes, persists across restarts and supplies both projects without copying credentials', async t => {
  const { store, manager } = fixture(t);
  manager.start('codex'); const first = manager.status()[0].session.id;
  manager.start('codex'); assert.equal(manager.status()[0].session.id, first);
  await until(() => manager.status()[0].session.deviceCode);
  assert.equal(manager.status()[0].session.deviceCode, 'ABCD-EFGH');
  assert.equal(manager.status()[0].session.url, 'https://auth.openai.com/codex/device');
  await until(() => manager.status()[0].session.state !== 'waiting');
  assert.equal(manager.status()[0].session.state, 'complete'); assert.equal(manager.status()[0].ready, true);
  const restarted = new AgentLogins(store); assert.equal(restarted.status()[0].ready, true); restarted.close();
  for (const project of ['one', 'two']) {
    assert.equal(effectiveAgentHome(store, project, 'custom-codex-name', 'codex'), workerAgentHome(store, 'codex'));
    const executor = new ProjectExecutor(store);
    assert.equal(executor.agentReady(project, 'codex', { config: { agents: { codex: { command: 'codex', kind: 'codex' } } }, env: {} }), true);
  }
  const projectHome = path.join(store.root, 'agent-environments', 'one', 'codex');
  fs.mkdirSync(path.dirname(credentialFile(projectHome, 'codex')), { recursive: true }); fs.writeFileSync(credentialFile(projectHome, 'codex'), '{}');
  assert.equal(effectiveAgentHome(store, 'one', 'codex', 'codex'), projectHome, 'project override remains intact');
  assert.equal(effectiveAgentHome(store, 'two', 'codex', 'codex'), workerAgentHome(store, 'codex'));
  assert.doesNotMatch(JSON.stringify(manager.status()), /CREDENTIAL_SECRET|INTERNAL_SECRET|private-state/);
  assert.deepEqual(store.list('agent-login'), [], 'transient OAuth data never stored in SQLite');
});

test('Claude accepts only the current login code, stores worker-local credentials and clears temporary secrets', async t => {
  const { store, manager } = fixture(t);
  manager.start('claude'); await until(() => manager.status()[1].session.needsCode);
  const s = manager.status()[1].session;
  assert.match(s.url, /^https:\/\/claude.com\/cai\/oauth\/authorize/);
  assert.throws(() => manager.input('claude', 'stale', 'manual#code'), /Keine passende/);
  assert.throws(() => manager.input('claude', s.id, 'a\nb'), /Code/);
  manager.input('claude', s.id, 'manual#code');
  await until(() => manager.status()[1].session.state !== 'waiting');
  assert.equal(manager.status()[1].session.state, 'complete');
  assert.equal(manager.status()[1].session.url, null); assert.equal(manager.status()[1].session.needsCode, false);
  assert.ok(fs.existsSync(credentialFile(workerAgentHome(store, 'claude'), 'claude')));
  assert.doesNotMatch(JSON.stringify(manager.status()), /manual#code|CREDENTIAL_SECRET|INTERNAL_SECRET/);
});

test('cancellation, expiry and failed launches leave no usable login and service shutdown kills login children', async t => {
  const { manager } = fixture(t, { timeoutMs: 450 });
  manager.start('claude'); await until(() => manager.status()[1].session.url);
  const s = manager.status()[1].session; manager.cancel('claude', s.id);
  assert.equal(manager.status()[1].session.state, 'cancelled'); assert.equal(manager.status()[1].session.url, null);
  manager.start('claude'); await until(() => manager.status()[1].session.state === 'expired');
  assert.equal(manager.status()[1].ready, false);
  manager.start('claude'); manager.close(); assert.equal(manager.status()[1].session.state, 'cancelled');
  assert.throws(() => manager.start('claude'), /beendet/);
  const failing = fixture(t, { command: () => '/nonexistent/ardai-agent' }).manager;
  failing.start('codex'); await until(() => failing.status()[0].session.state === 'failed');
});

test('prompt extraction rejects arbitrary URLs, tokens, host impersonation and terminal control sequences', () => {
  for (const url of ['http://claude.ai/oauth/authorize', 'https://claude.ai.evil.test/auth', 'https://user:pass@claude.ai/auth', 'https://claude.ai/auth?access_token=secret', 'https://claude.ai:8443/auth', 'https://claude.com/cai/oauth/authorize?code=secret', 'https://claude.ai/docs/help']) assert.equal(loginPrompt('claude', url).url, null);
  assert.equal(loginPrompt('codex', '\x1b[31mABCD-EFGH\x1b[0m').deviceCode, 'ABCD-EFGH');
  const env = loginEnvironment('/tmp/own-login', { PATH: '/bin', OPENAI_API_KEY: 'global', CODEX_HOME: '/global', CLAUDE_CONFIG_DIR: '/global', ANTHROPIC_API_KEY: 'global', ARDAI_API_TOKEN: 'global' });
  assert.equal(env.OPENAI_API_KEY, undefined); assert.equal(env.ANTHROPIC_API_KEY, undefined); assert.equal(env.ARDAI_API_TOKEN, undefined); assert.equal(env.CODEX_HOME, '/tmp/own-login/.codex');
});

test('worker HTTP actions require UI authorization, validate agent names and render UI without a project', async t => {
  const { store } = fixture(t), app = await serveInstallation(store, { host: '127.0.0.1', port: 0, env: {}, log: () => {} });
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`, token = store.get('private', 'ui-token').value;
  for (const action of ['start', 'input', 'cancel']) {
    const url = `${base}/api/distributed-agent-login-${action}`;
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 403);
    const response = await fetch(url, { method: 'POST', headers: { 'X-Orchestrator-Token': token }, body: JSON.stringify({ kind: '../arbitrary' }) });
    assert.equal(response.status, 400);
  }
  const data = await (await fetch(`${base}/api/distributed`, { headers: { 'X-Orchestrator-Token': token } })).json();
  assert.deepEqual(data.projects, []); assert.equal(data.agentLogins.length, 2);
  const html = page('test', false); assert.match(html, /Agenten auf diesem Worker anmelden/); assert.match(html, /Erweitert: Anmeldung über die Kommandozeile/);
  for (const script of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) new vm.Script(script[1]);
  assert.doesNotMatch(page('test', true), /<section id="agent-login-management"/);
});

test('API-key login sends a key only through stdin, persists privately and exposes no secret in status or SQLite', async t => {
  const { store, manager } = fixture(t), key = 'test-worker-api-key-not-real';
  manager.start('codex', { method: 'api-key', apiKey: key });
  await until(() => manager.status()[0].session.state !== 'waiting');
  const status = manager.status()[0];
  assert.equal(status.session.state, 'complete'); assert.equal(status.ready, true);
  assert.match(status.session.message, /API-Zugriff.*Aufgabe geprüft/);
  const file = credentialFile(workerAgentHome(store, 'codex'), 'codex');
  assert.equal(JSON.parse(fs.readFileSync(file)).OPENAI_API_KEY, key);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(JSON.stringify(manager.status()), /test-worker-api-key/);
  assert.equal(manager.sessions.get('codex').buffer, '');
  assert.equal(store.db.prepare('SELECT data FROM records WHERE data LIKE ?').all('%'+key+'%').length, 0);
  assert.equal(effectiveAgentHome(store, 'another-project', 'codex', 'codex'), workerAgentHome(store, 'codex'));
});

test('API-key mode validates input and cannot silently replace a running browser login', async t => {
  const { manager } = fixture(t);
  for (const apiKey of ['', 'short', 'has spaces in the key', 'new\nline-in-the-api-key', null]) assert.throws(() => manager.start('codex', { method: 'api-key', apiKey }), /API-Key/);
  assert.throws(() => manager.start('claude', { method: 'api-key', apiKey:'test-worker-api-key-not-real' }), /Anmeldemethode/);
  manager.start('claude');
  manager.start('codex');
  assert.throws(() => manager.start('codex', { method: 'api-key', apiKey:'test-worker-api-key-not-real' }), /Laufende Anmeldung/);
});

test('disabled device login provides the actionable account-setting error without forwarding raw CLI output', async t => {
  const { manager } = fixture(t, { command: () => [process.execPath, '-e', 'console.error("Enable device code sign-in for Codex, Excel, PowerPoint, and Word in ChatGPT Security Settings");process.exit(1)', '--'] });
  manager.start('codex');await until(() => manager.status()[0].session.state !== 'waiting');
  assert.equal(manager.status()[0].session.state, 'failed');
  assert.match(manager.status()[0].session.message, /Gerätecode-Anmeldung.*deaktiviert/);
  assert.match(manager.status()[0].session.message, /API-Key/);
});


test('normal browser login completes through a validated loopback callback without device auth or exposed ports', async t => {
  const { store, manager } = fixture(t);
  manager.start('codex', { method: 'browser' });
  await until(() => manager.status()[0].session.url);
  const session = manager.status()[0].session;
  assert.equal(session.method, 'browser');assert.equal(session.needsCode, true);
  assert.match(session.url, /auth.openai.com\/oauth\/authorize/);
  for (const url of [
    'http://evil.test:1455/auth/callback?code=private-oauth-code&state=private-browser-state',
    'http://127.0.0.1:4711/auth/callback?code=private-oauth-code&state=private-browser-state',
    'http://127.0.0.1:1455/other?code=private-oauth-code&state=private-browser-state',
    'http://127.0.0.1:1455/auth/callback?code=private-oauth-code&state=wrong',
    'http://127.0.0.1:1455/auth/callback?code=private-oauth-code&state=private-browser-state&state=other',
  ]) assert.throws(() => manager.input('codex', session.id, url), /Rücksprung-Adresse/);
  assert.throws(() => manager.input('codex', 'stale', 'http://127.0.0.1:1455/auth/callback?code=a&state=b'), /laufende Browser/);
  await manager.input('codex', session.id, 'http://localhost:1455/auth/callback?code=private-oauth-code&state=private-browser-state');
  await until(() => manager.status()[0].session.state !== 'waiting');
  assert.equal(manager.status()[0].session.state, 'complete');
  const file = credentialFile(workerAgentHome(store, 'codex'), 'codex');
  assert.equal(JSON.parse(fs.readFileSync(file)).auth_mode, 'chatgpt');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(JSON.stringify(manager.status()), /private-oauth-code|private-new-token|private-browser-state|private-redirect-token|private HTML/);
  assert.equal(manager.sessions.get('codex').callbackRequest, null);
  assert.equal(store.db.prepare('SELECT data FROM records WHERE data LIKE ?').all('%private-oauth-code%').length, 0);
});

test('cancelling a browser login preserves the existing worker login', async t => {
  const { store, manager } = fixture(t), file = credentialFile(workerAgentHome(store, 'codex'), 'codex');
  fs.writeFileSync(file, JSON.stringify({auth_mode:'chatgpt',tokens:{access_token:'original-test-token'}}), {mode:0o600});
  manager.start('codex', {method:'browser'});await until(()=>manager.status()[0].session.url);
  manager.cancel('codex', manager.status()[0].session.id);
  assert.equal(manager.status()[0].ready, true);
  assert.equal(JSON.parse(fs.readFileSync(file)).tokens.access_token, 'original-test-token');
});


test('native Codex browser authorization flags are accepted while actual token parameters are excluded', () => {
  const base = 'https://auth.openai.com/oauth/authorize?response_type=code&client_id=public-client&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&code_challenge=challenge&code_challenge_method=S256&state=state&scope=openid%20profile&id_token_add_organizations=true&codex_cli_simplified_flow=true&originator=codex_cli_rs';
  assert.ok(loginPrompt('codex', base).url);
  assert.equal(loginPrompt('codex', base + '&access_token=secret').url, null);
  assert.equal(loginPrompt('codex', base.replace('id_token_add_organizations=true','id_token_add_organizations=secret')).url, null);
});
