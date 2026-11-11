import test from 'node:test';
import assert from 'node:assert/strict';
import { probeInstance } from '../lib/instance-probe.mjs';
import { startServer } from '../lib/server.mjs';
import { createMcp } from '../lib/mcp.mjs';

const answer = (status, text = '', headers = {}) => ({ status, text: async () => text, headers: new Headers(headers) });
// routes: { '/healthz': response | Error, '/mcp': response | Error }
const fake = (routes) => async (url) => {
  const hit = routes[new URL(url).pathname.replace(/^.*(?=\/(?:healthz|mcp)$)/, '')];
  if (hit instanceof Error) throw hit;
  return hit ?? answer(404);
};
const failure = (code) => Object.assign(new TypeError('fetch failed'), { cause: { code } });

test('probe: ardai answering counts as reachable even without a token, MCP state is reported separately', async () => {
  const ok = await probeInstance('https://h.example/ardai', { fetchImpl: fake({ '/healthz': answer(200, 'ok'), '/mcp': answer(401, '', { 'www-authenticate': 'Bearer realm="ardai"' }) }) });
  assert.deepEqual([ok.reachable, ok.mcp, ok.hostBlocked], [true, true, false]);
  const noMcp = await probeInstance('https://h.example', { fetchImpl: fake({ '/healthz': answer(200, 'ok'), '/mcp': answer(404) }) });
  assert.equal(noMcp.reachable, true);
  assert.equal(noMcp.mcp, false);
  assert.match(noMcp.detail, /ARDAI_API_TOKEN_FILE/);
});

test('probe: wrong host name is called out, foreign servers and network failures are not reachable', async () => {
  const blocked = await probeInstance('http://10.0.0.5:4711', { fetchImpl: fake({ '/healthz': answer(403, 'Forbidden host'), '/mcp': answer(403, 'Forbidden host') }) });
  assert.equal(blocked.reachable, true);
  assert.equal(blocked.hostBlocked, true);
  assert.match(blocked.detail, /ARDAI_UI_ALLOWED_HOSTS/);
  const foreign = await probeInstance('https://h.example', { fetchImpl: fake({ '/healthz': answer(200, '<html>welcome</html>'), '/mcp': answer(404) }) });
  assert.equal(foreign.reachable, false);
  assert.match(foreign.detail, /nicht von ardai/);
  for (const [code, text] of [['ECONNREFUSED', /abgelehnt/], ['ENOTFOUND', /Name nicht/], ['ETIMEDOUT', /Zeitüberschreitung/]]) {
    const down = await probeInstance('https://h.example', { fetchImpl: fake({ '/healthz': failure(code), '/mcp': failure(code) }) });
    assert.equal(down.reachable, false);
    assert.match(down.detail, text);
  }
  const timeout = await probeInstance('https://h.example', { fetchImpl: fake({ '/healthz': Object.assign(new Error('t'), { name: 'TimeoutError' }), '/mcp': Object.assign(new Error('t'), { name: 'TimeoutError' }) }) });
  assert.match(timeout.detail, /Zeitüberschreitung/);
});

test('probe against a real ardai server, with and without the MCP endpoint', async () => {
  const withMcp = createMcp({ token: 'x'.repeat(40), tools: [], log() {} });
  const a = await startServer({ port: 48851, token: 'ui-token-for-tests-0123456789', t: (k) => k, log() {}, page: () => '', fragment: () => '', onAction: async () => 'ok', mcp: withMcp });
  const b = await startServer({ port: 48861, token: 'ui-token-for-tests-0123456789', t: (k) => k, log() {}, page: () => '', fragment: () => '', onAction: async () => 'ok' });
  try {
    const on = await probeInstance(`http://127.0.0.1:${a.port}`);
    assert.deepEqual([on.reachable, on.mcp], [true, true]);
    const off = await probeInstance(`http://127.0.0.1:${b.port}`);
    assert.deepEqual([off.reachable, off.mcp], [true, false]);
    const gone = await probeInstance('http://127.0.0.1:1', { timeoutMs: 1500 });
    assert.equal(gone.reachable, false);
  } finally {
    for (const ui of [a, b]) { ui.server.closeAllConnections(); await new Promise((resolve) => { ui.server.close(resolve); }); }
  }
});
