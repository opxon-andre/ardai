import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { startServer } from '../lib/server.mjs';
import { authConfig, createAuth, signPayload, verifyPayload } from '../lib/auth.mjs';

const TOKEN = 'ui-token-for-tests-0123456789';
const KEY = crypto.createHmac('sha256', TOKEN).update('ardai-session-v1').digest();
const PASSWORD = 'correct horse battery';

const call = (port, path, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ agent: false, host: '127.0.0.1', port, path, method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {}) } }, (res) => {
    let text = '';
    res.on('data', (c) => { text += c; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
  });
  req.on('error', reject);
  req.end(body);
});
const cookiesOf = (res) => [].concat(res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
const csrfOf = (html) => /name="csrf" value="([^"]+)"/.exec(html)?.[1];

// A tiny OpenID provider: discovery, JWKS, token and userinfo endpoints.
async function startIdp(clientId) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
  const idp = { tokenRequests: [], nonce: null, groups: ['ardai_dev'], idTokenGroups: true, signWith: privateKey, validKey: privateKey, claims: {} };
  const sign = (payload, key) => {
    const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const data = `${part({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${part(payload)}`;
    return `${data}.${crypto.sign('sha256', Buffer.from(data), key).toString('base64url')}`;
  };
  const server = http.createServer((req, res) => {
    const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    const base = `http://127.0.0.1:${server.address().port}/realms/test`;
    if (req.url === '/realms/test/.well-known/openid-configuration') return json({ issuer: base, authorization_endpoint: `${base}/auth`, token_endpoint: `${base}/token`, jwks_uri: `${base}/certs`, userinfo_endpoint: `${base}/userinfo` });
    if (req.url === '/realms/test/certs') return json({ keys: [jwk] });
    if (req.url === '/realms/test/userinfo') return json({ sub: 'u1', email: 'anna@example.test', groups: idp.groups });
    if (req.url === '/realms/test/token' && req.method === 'POST') {
      let text = '';
      req.on('data', (c) => { text += c; }).on('end', () => {
        idp.tokenRequests.push(Object.fromEntries(new URLSearchParams(text)));
        const claims = { iss: base, aud: clientId, sub: 'u1', exp: Math.floor(Date.now() / 1000) + 300, iat: Math.floor(Date.now() / 1000), nonce: idp.nonce, name: 'Anna Admin', email: 'anna@example.test', ...(idp.idTokenGroups ? { groups: idp.groups } : {}), ...idp.claims };
        json({ id_token: sign(claims, idp.signWith), access_token: 'at-123', token_type: 'Bearer' });
      });
      return undefined;
    }
    res.writeHead(404); return res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  idp.url = `http://127.0.0.1:${server.address().port}/realms/test`;
  idp.attacker = other.privateKey;
  idp.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return idp;
}

async function setup({ oidc = true, local = !oidc, now } = {}) {
  const idp = oidc ? await startIdp('mitarbeiter-intern') : null;
  const env = {
    ...(local ? { ARDAI_ADMIN_PASSWORD: PASSWORD } : {}),
    ...(oidc ? { ARDAI_OIDC_ISSUER: idp.url, ARDAI_OIDC_CLIENT_ID: 'mitarbeiter-intern', ARDAI_OIDC_CLIENT_SECRET: 's3cret', ARDAI_OIDC_GROUP: 'ardai_dev' } : {}),
    ARDAI_PUBLIC_URL: 'http://127.0.0.1:48712/ardai',
  };
  const logs = [];
  const auth = createAuth({ env, key: KEY, log: (...a) => logs.push(a.join(' ')), now, brand: { name: 'ardai' } });
  const ui = await startServer({ port: 48712, token: TOKEN, auth, t: (k) => k, log() {}, page: () => 'PAGE<!--ardai-logout-->', fragment: () => 'FRAGMENT', help: () => 'HELP',
    getData: async () => [], onAction: async () => 'done' });
  return { ui, idp, auth, logs, port: ui.port, close: async () => { await new Promise((r) => { ui.server.closeAllConnections(); ui.server.close(r); }); await idp?.close(); } };
}

test('configuration: nothing configured means no login; partial or weak configuration fails closed', () => {
  assert.equal(authConfig({}), null);
  assert.throws(() => authConfig({ ARDAI_ADMIN_PASSWORD: 'only-nineteen-chars' }), /at least 20/);
  assert.throws(() => authConfig({ ARDAI_ADMIN_PASSWORD: PASSWORD, ARDAI_OIDC_ISSUER: 'https://auth.example.test/realms/x', ARDAI_OIDC_CLIENT_ID: 'c', ARDAI_OIDC_CLIENT_SECRET: 's', ARDAI_OIDC_GROUP: 'g', ARDAI_PUBLIC_URL: 'https://a.example.test' }), /cannot be combined/, 'with OIDC there is no password login');
  assert.throws(() => authConfig({ ARDAI_OIDC_ISSUER: 'https://auth.example.test/realms/x' }), /OIDC needs ARDAI_OIDC_CLIENT_ID, ARDAI_OIDC_CLIENT_SECRET, ARDAI_OIDC_GROUP, ARDAI_PUBLIC_URL/);
  const base = { ARDAI_OIDC_CLIENT_ID: 'c', ARDAI_OIDC_CLIENT_SECRET: 's', ARDAI_OIDC_GROUP: 'g', ARDAI_PUBLIC_URL: 'https://ardai.example.test/ardai' };
  assert.throws(() => authConfig({ ...base, ARDAI_OIDC_ISSUER: 'http://auth.example.test/realms/x' }), /https required/);
  assert.throws(() => authConfig({ ...base, ARDAI_OIDC_ISSUER: 'https://auth.example.test/realms/x', ARDAI_PUBLIC_URL: 'not a url' }), /ARDAI_PUBLIC_URL/);
  const ok = authConfig({ ...base, ARDAI_OIDC_ISSUER: 'https://auth.example.test/realms/x/', ARDAI_OIDC_GROUP: '/ardai_dev' });
  assert.equal(ok.oidc.issuer, 'https://auth.example.test/realms/x');
  assert.equal(ok.oidc.group, 'ardai_dev');
  assert.equal(ok.cookiePath, '/ardai/');
  assert.equal(ok.secure, true);
});

test('signed payloads reject tampering, truncation and expiry', () => {
  const signed = signPayload(KEY, { kind: 'session', exp: 2000 });
  assert.equal(verifyPayload(KEY, signed, 1000).kind, 'session');
  assert.equal(verifyPayload(KEY, signed, 2001), null, 'expired');
  assert.equal(verifyPayload(crypto.randomBytes(32), signed, 1000), null, 'other key');
  const [body, mac] = signed.split('.');
  const forged = Buffer.from(JSON.stringify({ kind: 'session', exp: 9e15 })).toString('base64url');
  assert.equal(verifyPayload(KEY, `${forged}.${mac}`, 1000), null, 'changed body');
  assert.equal(verifyPayload(KEY, body, 1000), null);
  assert.equal(verifyPayload(KEY, `${signed}.x`, 1000), null);
  assert.equal(verifyPayload(KEY, '', 1000), null);
});

test('without a session: pages redirect to the login page, queries get 401, the token in the URL no longer works', async () => {
  const s = await setup();
  try {
    const page = await call(s.port, '/');
    assert.equal(page.status, 302);
    assert.equal(page.headers.location, 'login');
    assert.equal((await call(s.port, '/requirements')).headers.location, 'login');
    const fragment = await call(s.port, '/fragment');
    assert.equal(fragment.status, 401);
    assert.equal(JSON.parse(fragment.body).login, true);
    assert.equal((await call(s.port, `/?t=${TOKEN}`)).status, 302, 'token in the address is not accepted when login is configured');
    assert.equal((await call(s.port, '/api/drafts', { headers: { 'X-Orchestrator-Token': TOKEN } })).status, 200, 'API clients may still use the header token');
    assert.equal((await call(s.port, '/healthz')).body, 'ok');
    const login = await call(s.port, '/login');
    assert.equal(login.status, 200);
    assert.match(login.body, /href="http:\/\/127\.0\.0\.1:48712\/ardai\/oidc\/start"/);
    assert.doesNotMatch(login.body, /action="login"|type="password"/, 'no password form when OIDC is the sign-in');
    assert.doesNotMatch(login.body, /<script/);
    const post = await call(s.port, '/login', { method: 'POST', body: 'username=admin&password=whatever-whatever-1&csrf=x' });
    assert.equal(post.status, 401, 'the password endpoint does not exist with OIDC');
  } finally { await s.close(); }
});

test('local admin: wrong password fails, correct one starts a session with a scoped cookie and a logout link', async () => {
  const s = await setup({ oidc: false });
  try {
    const form = async (username, password, csrf) => call(s.port, '/login', { method: 'POST', body: new URLSearchParams({ username, password, csrf }).toString() });
    const csrf = csrfOf((await call(s.port, '/login')).body);
    assert.equal((await form('admin', 'wrong password!!', csrf)).status, 401);
    assert.equal((await form('admin', PASSWORD, 'forged')).status, 400, 'forged form token');
    assert.equal((await form('admin', PASSWORD, undefined)).status, 400);
    const ok = await form('admin', PASSWORD, csrf);
    assert.equal(ok.status, 302);
    assert.equal(ok.headers.location, './');
    const cookie = [].concat(ok.headers['set-cookie'])[0];
    assert.match(cookie, /^ardai_session=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(cookie, /Path=\/ardai\//);
    const withCookie = { headers: { Cookie: cookiesOf(ok) } };
    const page = await call(s.port, '/', withCookie);
    assert.equal(page.status, 200);
    assert.match(page.body, /<a class="logout" href="logout">ui\.logout<\/a>/);
    assert.equal((await call(s.port, '/fragment', withCookie)).body.includes('FRAGMENT'), true);
    assert.equal((await call(s.port, '/login', withCookie)).status, 302, 'a signed-in user is sent home');
    const out = await call(s.port, '/logout', withCookie);
    assert.match([].concat(out.headers['set-cookie'])[0], /Max-Age=0/);
    assert.equal(s.logs.some((l) => l.includes(PASSWORD)), false, 'the password never reaches the log');
  } finally { await s.close(); }
});

test('local admin: failed attempts never lock anyone out (an attacker behind the proxy must not be able to)', async () => {
  const s = await setup({ oidc: false });
  try {
    const attempt = async (password) => {
      const csrf = csrfOf((await call(s.port, '/login')).body);
      return call(s.port, '/login', { method: 'POST', body: new URLSearchParams({ username: 'admin', password, csrf }).toString() });
    };
    for (let i = 0; i < 8; i++) assert.equal((await attempt(`wrong password number ${i}`)).status, 401);
    const ok = await attempt(PASSWORD);
    assert.equal(ok.status, 302, 'the right password still works after many failures');
    assert.match(cookiesOf(ok), /^ardai_session=/);
  } finally { await s.close(); }
});

test('a session cookie from another key or after expiry is rejected', async () => {
  let clock = 1_000_000;
  const s = await setup({ oidc: false, now: () => clock });
  try {
    const forged = signPayload(crypto.randomBytes(32), { kind: 'session', sub: 'x', exp: clock + 1e6 });
    assert.equal((await call(s.port, '/', { headers: { Cookie: `ardai_session=${forged}` } })).status, 302);
    const csrf = csrfOf((await call(s.port, '/login')).body);
    const ok = await call(s.port, '/login', { method: 'POST', body: new URLSearchParams({ username: 'admin', password: PASSWORD, csrf }).toString() });
    const cookie = { headers: { Cookie: cookiesOf(ok) } };
    assert.equal((await call(s.port, '/', cookie)).status, 200);
    clock += 13 * 3_600_000; // past the 12 h default
    assert.equal((await call(s.port, '/', cookie)).status, 302);
  } finally { await s.close(); }
});

async function oidcLogin(s, { groups, idTokenGroups = true, claims = {}, signWith, tamperState } = {}) {
  if (groups) s.idp.groups = groups;
  s.idp.idTokenGroups = idTokenGroups;
  s.idp.claims = claims;
  s.idp.signWith = signWith ?? s.idp.validKey;
  const start = await call(s.port, '/oidc/start');
  assert.equal(start.status, 302);
  const authorize = new URL(start.headers.location);
  s.idp.nonce = authorize.searchParams.get('nonce');
  const state = tamperState ?? authorize.searchParams.get('state');
  const callback = await call(s.port, `/oidc/callback?code=abc&state=${encodeURIComponent(state)}`, { headers: { Cookie: cookiesOf(start) } });
  return { start, authorize, callback };
}

test('OIDC: authorization request uses PKCE and the exchange proves the verifier', async () => {
  const s = await setup();
  try {
    const { start, authorize, callback } = await oidcLogin(s);
    assert.equal(authorize.origin + authorize.pathname, `${s.idp.url}/auth`);
    assert.equal(authorize.searchParams.get('client_id'), 'mitarbeiter-intern');
    assert.equal(authorize.searchParams.get('redirect_uri'), 'http://127.0.0.1:48712/ardai/oidc/callback');
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorize.searchParams.get('response_type'), 'code');
    assert.match(authorize.searchParams.get('scope'), /openid/);
    assert.match([].concat(start.headers['set-cookie'])[0], /^ardai_oidc=.*HttpOnly.*SameSite=Lax/);
    const [exchange] = s.idp.tokenRequests;
    assert.equal(exchange.grant_type, 'authorization_code');
    assert.equal(exchange.client_secret, 's3cret');
    assert.equal(crypto.createHash('sha256').update(exchange.code_verifier).digest('base64url'), authorize.searchParams.get('code_challenge'));
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.location, 'http://127.0.0.1:48712/ardai/');
    const session = [].concat(callback.headers['set-cookie']).find((c) => c.startsWith('ardai_session='));
    assert.ok(session);
    assert.equal((await call(s.port, '/', { headers: { Cookie: session.split(';')[0] } })).status, 200);
    assert.ok(s.logs.some((l) => l.includes('anna@example.test') && l.includes('OIDC')));
  } finally { await s.close(); }
});

test('OIDC: access is granted by group membership only (also as /path, or only from userinfo)', async () => {
  const s = await setup();
  try {
    const denied = await oidcLogin(s, { groups: ['other_team'] });
    assert.equal(denied.callback.status, 403);
    assert.match(denied.callback.body, /ardai_dev/);
    assert.equal([].concat(denied.callback.headers['set-cookie'] || []).some((c) => c.startsWith('ardai_session=')), false);

    const none = await oidcLogin(s, { groups: [] });
    assert.equal(none.callback.status, 403);

    const path = await oidcLogin(s, { groups: ['/ardai_dev'] });
    assert.equal(path.callback.status, 302, 'Keycloak full group path');

    const viaUserinfo = await oidcLogin(s, { groups: ['ardai_dev'], idTokenGroups: false });
    assert.equal(viaUserinfo.callback.status, 302, 'groups only in userinfo');
  } finally { await s.close(); }
});

test('OIDC: forged tokens, wrong nonce and wrong state are rejected', async () => {
  const t = await setup();
  try {
    assert.equal((await oidcLogin(t, { signWith: t.idp.attacker })).callback.status, 502, 'signature from a foreign key');
    assert.equal((await oidcLogin(t)).callback.status, 302, 'control: the same flow with the provider key succeeds');
    assert.equal((await oidcLogin(t, { claims: { nonce: 'someone-elses' } })).callback.status, 502, 'nonce');
    assert.equal((await oidcLogin(t, { claims: { aud: 'other-client' } })).callback.status, 502, 'audience');
    assert.equal((await oidcLogin(t, { claims: { iss: 'https://evil.example.test' } })).callback.status, 502, 'issuer');
    assert.equal((await oidcLogin(t, { claims: { exp: Math.floor(Date.now() / 1000) - 3600 } })).callback.status, 502, 'expired');
    assert.equal((await oidcLogin(t, { tamperState: 'attacker-state' })).callback.status, 400, 'state');
    const noCookie = await call(t.port, '/oidc/callback?code=abc&state=x');
    assert.equal(noCookie.status, 400, 'callback without the start cookie');
  } finally { await t.close(); }
});
