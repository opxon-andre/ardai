import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import net from 'node:net';
import { createAuth } from '../lib/auth.mjs';
import { startServer } from '../lib/server.mjs';
import { uiEnvironment } from '../lib/environment.mjs';

const password = 'test-only-admin-password';
const certificate = {
  key: fs.readFileSync(new URL('fixtures/auth-tls/key.fixture', import.meta.url)),
  cert: fs.readFileSync(new URL('fixtures/auth-tls/cert.fixture', import.meta.url)),
};

// Browser policy matters here: don't force a Secure/path-scoped cookie onto
// every HTTP request, as an ordinary low-level HTTP test client would do.
class BrowserCookies {
  values = [];
  store(response, address) {
    const url = new URL(address);
    for (const line of response.headers['set-cookie'] || []) {
      const [pair, ...attributes] = line.split(';').map((part) => part.trim());
      const secure = attributes.includes('Secure');
      if (secure && url.protocol !== 'https:') continue;
      this.values.push({ pair, secure, host: url.hostname, path: attributes.find((v) => v.startsWith('Path='))?.slice(5) || '/' });
    }
  }
  header(address) {
    const url = new URL(address);
    return this.values.filter((cookie) => cookie.host === url.hostname && (!cookie.secure || url.protocol === 'https:') && (url.pathname === cookie.path || (url.pathname.startsWith(cookie.path) && (cookie.path.endsWith('/') || url.pathname[cookie.path.length] === '/')))).map((cookie) => cookie.pair).join('; ');
  }
}

for (const mode of ['preserved-host', 'rewritten-host', 'stripped-prefix', 'preserved-prefix']) {
  test(`admin login from an HTTP IP uses HTTPS through an HTTP upstream (${mode})`, async (t) => {
    t.mock.method(os, 'networkInterfaces', () => ({ lan: [{ address: '192.168.178.4', internal: false, family: 'IPv4' }] }));
    const prefix = mode.endsWith('prefix') ? '/ardai' : '';
    const publicUrl = 'https://ardai.example.test' + prefix;
    const env = { ARDAI_ADMIN_PASSWORD: password, ARDAI_PUBLIC_URL: publicUrl, ARDAI_BASE_PATH: mode === 'preserved-prefix' ? prefix : '', ARDAI_UI_HOST: '0.0.0.0', ARDAI_UI_ALLOWED_HOSTS: '' };
    const auth = createAuth({ env, key: 'test-only-session-signing-key' });
    const reservation = net.createServer();
    await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
    const backendPort = reservation.address().port;
    await new Promise((resolve) => reservation.close(resolve));
    const backend = await startServer({ ...uiEnvironment({}, env), port: backendPort, auth, t: (key) => key, page: () => 'AUTHENTICATED', fragment: () => 'FRAGMENT', onAction: () => 'done' });
    t.after(() => new Promise((resolve) => { backend.server.closeAllConnections(); backend.server.close(resolve); }));
    const upstreams = [];
    const proxy = https.createServer(certificate, (req, res) => {
      const upstreamPath = mode === 'stripped-prefix' ? req.url.slice(prefix.length) || '/' : req.url;
      const headers = { ...req.headers };
      // A bare nginx proxy_pass rewrites Host and need not send forwarded headers.
      if (mode !== 'rewritten-host') headers['x-forwarded-proto'] = 'https';
      if (mode === 'rewritten-host') headers.host = '127.0.0.1:' + backend.port;
      upstreams.push('http://127.0.0.1:' + backend.port + upstreamPath);
      const upstream = http.request({ hostname: '127.0.0.1', port: backend.port, path: upstreamPath, method: req.method, headers }, (response) => {
        res.writeHead(response.statusCode, response.headers); response.pipe(res);
      });
      upstream.on('error', () => { res.writeHead(502); res.end(); });
      req.pipe(upstream);
    });
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => { proxy.closeAllConnections(); proxy.close(resolve); }));
    const jar = new BrowserCookies();
    const request = (address, { method = 'GET', body } = {}) => new Promise((resolve, reject) => {
      const url = new URL(address), tls = url.protocol === 'https:';
      const headers = { Host: url.host, Cookie: jar.header(address), ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {}) };
      const req = (tls ? https : http).request({ hostname: '127.0.0.1', port: tls ? proxy.address().port : backend.port, path: url.pathname + url.search, method, headers, ...(tls ? { rejectUnauthorized: false } : {}) }, (res) => {
        let text = ''; res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => { const result = { status: res.statusCode, headers: res.headers, body: text }; jar.store(result, address); resolve(result); });
      });
      req.on('error', reject); req.end(body);
    });
    const ipUrl = `http://192.168.178.4:${backend.port}/login`;
    const page = await request(ipUrl);
    assert.equal(page.status, 200);
    const action = /<form[^>]+action="([^"]+)"/.exec(page.body)?.[1];
    assert.equal(action, publicUrl + '/login', 'credentials must go to the configured HTTPS address');
    assert.equal((await request(publicUrl + '/login')).status, 200, 'public host is allowed without a second allowlist entry');
    const csrf = /name="csrf" value="([^"]+)"/.exec(page.body)?.[1];
    const login = await request(action, { method: 'POST', body: new URLSearchParams({ username: 'admin', password, csrf }).toString() });
    assert.equal(login.status, 302);
    assert.match(login.headers['set-cookie'][0], /; Secure(?:;|$)/);
    const home = new URL(login.headers.location, action).href;
    assert.equal(home, publicUrl + '/');
    assert.equal((await request(home)).body, 'AUTHENTICATED');
    assert.equal((await request(publicUrl + '/fragment')).body, 'FRAGMENT');
    assert.equal(jar.header(ipUrl), '', 'never send the HTTPS session to the HTTP IP');
    assert.equal(jar.header('https://ardai.example.test/outside'), prefix ? '' : jar.header(home), 'respect the cookie path');
    assert.ok(upstreams.length && upstreams.every((url) => url.startsWith('http://127.0.0.1:')));
    const bad = await new Promise((resolve, reject) => { const req = http.get({ hostname: '127.0.0.1', port: backend.port, headers: { Host: 'untrusted.example.test' } }, (res) => { res.resume(); resolve(res.statusCode); }); req.on('error', reject); });
    assert.equal(bad, 403, 'unconfigured foreign hosts remain rejected');
  });
}
