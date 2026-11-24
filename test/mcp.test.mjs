import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startServer } from '../lib/server.mjs';
import { createMcp, validateArgs } from '../lib/mcp.mjs';
import { buildTools } from '../lib/mcp-tools.mjs';
import { createAuth } from '../lib/auth.mjs';

const API_TOKEN = 'mcp-api-token-for-tests-0123456789';
const UI_TOKEN = 'ui-token-for-tests-0123456789';

const post = (port, body, { headers = {}, raw } = {}) => new Promise((resolve, reject) => {
  const payload = raw ?? JSON.stringify(body);
  const req = http.request({ agent: false, host: '127.0.0.1', port, path: '/mcp', method: raw === 'GET' ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw === 'GET' ? '' : payload), ...headers } }, (res) => {
    let text = '';
    res.on('data', (c) => { text += c; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: text ? safeParse(text) : null, text }));
  });
  req.on('error', reject);
  req.end(raw === 'GET' ? undefined : payload);
});
const safeParse = (t) => { try { return JSON.parse(t); } catch { return null; } };
const bearer = (token = API_TOKEN) => ({ Authorization: `Bearer ${token}` });
const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params });

function fakeApi() {
  const calls = [];
  const rec = (name, result = `ok:${name}`) => async (...args) => { calls.push([name, ...args]); return typeof result === 'function' ? result(...args) : result; };
  return { calls, api: {
    runDraft: rec('runDraft'), overview: async () => [{ id: 'DRAFT-1', title: 'T', status: 'reviewed', mode: 'adhoc', epic: null, estimate: { size: 'S' }, domain: ['a/'], gaps: [], fit: { ok: true }, jobActive: false, chat: ['SECRET-CHAT'] }],
    getDraft: async () => ({ domain: ['old/', 'keep/'] }), status: rec('status', { runner: true }), mainAhead: rec('mainAhead'), mergeMain: rec('mergeMain'), work: rec('work'), task: rec('task'), qualitySubmit: rec('qualitySubmit'),
  } };
}

async function setup(extra = {}) {
  const { calls, api } = fakeApi();
  const mcp = createMcp({ token: API_TOKEN, tools: buildTools(api), allowedOrigins: ['https://ardai.example.test'], log() {}, ...extra });
  const ui = await startServer({ port: 48713, token: UI_TOKEN, mcp, auth: extra.auth, t: (k) => k, log() {}, page: () => 'PAGE', fragment: () => '', onAction: async () => 'ok', getData: async () => [] });
  return { calls, port: ui.port, close: () => new Promise((r) => { ui.server.closeAllConnections(); ui.server.close(r); }) };
}
const callTool = (s, name, args) => post(s.port, rpc('tools/call', { name, arguments: args }), { headers: bearer() });

test('schema validation covers required, type, enum, item type, length and unknown arguments', () => {
  const schema = { type: 'object', required: ['a'], properties: { a: { type: 'string', maxLength: 3 }, b: { type: 'string', enum: ['x', 'y'] }, c: { type: 'array', items: { type: 'string' } }, d: { type: 'boolean' } } };
  assert.deepEqual(validateArgs(schema, { a: 'ab', b: 'x', c: ['q'], d: true }), []);
  assert.match(validateArgs(schema, {}).join(), /missing "a"/);
  assert.match(validateArgs(schema, { a: 5 }).join(), /"a" must be string/);
  assert.match(validateArgs(schema, { a: 'abcd' }).join(), /longer than 3/);
  assert.match(validateArgs(schema, { a: 'a', b: 'z' }).join(), /one of x, y/);
  assert.match(validateArgs(schema, { a: 'a', c: [1] }).join(), /array of string/);
  assert.match(validateArgs(schema, { a: 'a', d: 'yes' }).join(), /boolean/);
  assert.match(validateArgs(schema, { a: 'a', extra: 1 }).join(), /unknown argument "extra"/);
  assert.deepEqual(validateArgs(schema, [1]), ['arguments must be an object']);
});

test('a short API token is refused at start-up', () => {
  assert.throws(() => createMcp({ token: 'x'.repeat(31), tools: [] }), /at least 32/);
});

test('authentication: only the API token works, not the UI token, a session or a foreign origin', async () => {
  const s = await setup();
  try {
    const none = await post(s.port, rpc('ping'));
    assert.equal(none.status, 401);
    assert.match(none.headers['www-authenticate'], /^Bearer/);
    assert.equal((await post(s.port, rpc('ping'), { headers: bearer('wrong-token-wrong-token-1234') })).status, 401);
    assert.equal((await post(s.port, rpc('ping'), { headers: bearer(UI_TOKEN) })).status, 401, 'the UI token is not an API token');
    assert.equal((await post(s.port, rpc('ping'), { headers: { 'X-Orchestrator-Token': UI_TOKEN } })).status, 401);
    assert.equal((await post(s.port, rpc('ping'), { headers: { ...bearer(), Origin: 'https://evil.example.test' } })).status, 403, 'browsers cannot call it from other sites');
    assert.equal((await post(s.port, rpc('ping'), { headers: { ...bearer(), Origin: 'https://ardai.example.test' } })).status, 200);
    assert.equal((await post(s.port, rpc('ping'), { headers: bearer() })).status, 200);
    assert.equal((await post(s.port, null, { raw: 'GET' })).status, 405);
  } finally { await s.close(); }
});

test('failed attempts never lock the endpoint: the valid token keeps working', async () => {
  const s = await setup();
  try {
    for (let i = 0; i < 12; i++) assert.equal((await post(s.port, rpc('ping'), { headers: bearer('x'.repeat(40)) })).status, 401);
    assert.equal((await post(s.port, rpc('ping'), { headers: bearer() })).status, 200, 'no lock-out by an attacker sharing the proxy address');
  } finally { await s.close(); }
});

test('with login configured the MCP endpoint is still reachable by token and sessions do not apply to it', async () => {
  const key = Buffer.alloc(32, 7);
  const auth = createAuth({ env: { ARDAI_ADMIN_PASSWORD: 'correct horse battery' }, key, brand: { name: 'ardai' } });
  const s = await setup({ auth });
  try {
    assert.equal((await post(s.port, rpc('ping'), { headers: bearer() })).status, 200);
    assert.equal((await post(s.port, rpc('ping'))).status, 401, 'no redirect to the login page for API clients');
  } finally { await s.close(); }
});

test('protocol: initialize negotiates the version, notifications get 202, unknown methods fail cleanly', async () => {
  const s = await setup();
  try {
    const init = await post(s.port, rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } }), { headers: bearer() });
    assert.equal(init.json.result.protocolVersion, '2025-03-26');
    assert.deepEqual(Object.keys(init.json.result.capabilities), ['tools']);
    assert.equal(init.json.result.serverInfo.name, 'ardai');
    assert.equal((await post(s.port, rpc('initialize', { protocolVersion: '1999-01-01' }), { headers: bearer() })).json.result.protocolVersion, '2025-06-18');
    const note = await post(s.port, { jsonrpc: '2.0', method: 'notifications/initialized' }, { headers: bearer() });
    assert.equal(note.status, 202);
    assert.equal(note.text, '');
    const unknown = await post(s.port, rpc('resources/list'), { headers: bearer() });
    assert.equal(unknown.json.error.code, -32601);
    assert.equal((await post(s.port, { id: 1, method: 'ping' }, { headers: bearer() })).json.error.code, -32600, 'not JSON-RPC 2.0');
    const bad = await post(s.port, null, { raw: '{nope', headers: bearer() });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error.code, -32700);
    const batch = await post(s.port, [rpc('ping', undefined, 1), { jsonrpc: '2.0', method: 'notifications/initialized' }, rpc('ping', undefined, 2)], { headers: bearer() });
    assert.deepEqual(batch.json.map((r) => r.id), [1, 2]);
    assert.equal((await post(s.port, null, { raw: 'x'.repeat(8_100_000), headers: bearer() })).status, 413);
  } finally { await s.close(); }
});

test('tools/list exposes valid, uniquely named tools with schemas and safety annotations', async () => {
  const s = await setup();
  try {
    const { tools } = (await post(s.port, rpc('tools/list'), { headers: bearer() })).json.result;
    const names = tools.map((t) => t.name);
    assert.equal(new Set(names).size, names.length);
    for (const name of ['ardai_status', 'ardai_drafts_list', 'ardai_draft_show', 'ardai_draft_chat', 'ardai_draft_run', 'ardai_draft_release', 'ardai_draft_handover', 'ardai_main_ahead', 'ardai_merge_main', 'ardai_task_stop']) assert.ok(names.includes(name), name);
    for (const t of tools) {
      assert.match(t.name, /^[a-z][a-z0-9_]*$/);
      assert.equal(t.inputSchema.type, 'object');
      assert.ok(t.description.length > 20);
    }
    const by = (n) => tools.find((t) => t.name === n);
    assert.equal(by('ardai_status').annotations.readOnlyHint, true);
    for (const n of ['ardai_merge_main', 'ardai_draft_handover', 'ardai_draft_discard', 'ardai_task_stop', 'ardai_draft_release']) {
      assert.equal(by(n).annotations.destructiveHint, true, n);
      assert.ok(by(n).inputSchema.required.includes('confirm'), `${n} requires confirm`);
      assert.match(by(n).description, /ausdrücklich bestätigt/);
    }
  } finally { await s.close(); }
});

test('tools: arguments are validated, tool failures are results, outward actions need confirm', async () => {
  const s = await setup();
  try {
    assert.equal((await callTool(s, 'ardai_nope', {})).json.error.code, -32602);
    assert.match((await callTool(s, 'ardai_draft_show', {})).json.error.message, /missing "id"/);
    assert.match((await callTool(s, 'ardai_draft_show', { id: 'DRAFT-1', x: 1 })).json.error.message, /unknown argument/);

    const status = await callTool(s, 'ardai_status', {});
    assert.equal(status.json.result.isError, false);
    assert.match(status.json.result.content[0].text, /"runner": true/);

    const list = (await callTool(s, 'ardai_drafts_list', {})).json.result.content[0].text;
    assert.match(list, /DRAFT-1/);
    assert.doesNotMatch(list, /SECRET-CHAT/, 'the chat transcript is not part of the list');

    s.calls.length = 0;
    for (const [name, args] of [['ardai_merge_main', { confirm: false }], ['ardai_draft_handover', { ids: ['DRAFT-1'], confirm: false }], ['ardai_draft_discard', { id: 'DRAFT-1', confirm: false }], ['ardai_task_stop', { task: 'ABC-1', confirm: false }], ['ardai_work', { keys: ['ABC-1'], confirm: false }], ['ardai_draft_release', { id: 'DRAFT-1', confirm: false }]]) {
      const out = (await callTool(s, name, args)).json.result;
      assert.equal(out.isError, true, name);
      assert.match(out.content[0].text, /Bestätigung fehlt/);
    }
    assert.equal(s.calls.length, 0, 'nothing was executed without confirmation');
  } finally { await s.close(); }
});

test('tools map onto the draft commands with the expected arguments', async () => {
  const s = await setup();
  try {
    const last = () => s.calls.at(-1);
    await callTool(s, 'ardai_draft_new', { title: 'Login', mode: 'adhoc', epic: 'EPIC-1' });
    assert.deepEqual(last(), ['runDraft', ['new', '--mode', 'adhoc', '--epic', 'EPIC-1', 'Login'], { wait: false }]);
    await callTool(s, 'ardai_draft_set', { id: 'DRAFT-1', size: 'M', domain: ['keep/', 'new/'] });
    assert.deepEqual(last()[1], ['set', 'DRAFT-1', '--size', 'M', '--domain', '-old/', '--domain', '+new/']);
    assert.match((await callTool(s, 'ardai_draft_set', { id: 'DRAFT-1' })).json.result.content[0].text, /Keine Änderung/);
    await callTool(s, 'ardai_draft_add_criterion', { id: 'DRAFT-1', text: 'Geht', coveredBy: ['a.test.mjs', 'b.test.mjs'] });
    assert.deepEqual(last()[1], ['ac', 'DRAFT-1', 'Geht', '--covered', 'a.test.mjs,b.test.mjs']);
    assert.equal((await callTool(s, 'ardai_draft_add_criterion', { id: 'DRAFT-1', text: 'x', coveredBy: ['a'], newTest: 'b' })).json.result.isError, true);
    await callTool(s, 'ardai_draft_chat', { id: 'DRAFT-1', message: 'Hallo' });
    assert.deepEqual(last(), ['runDraft', ['chat', 'DRAFT-1', 'Hallo'], { wait: false }]);
    await callTool(s, 'ardai_draft_chat', { id: 'DRAFT-1', message: 'Hallo', wait: true });
    assert.deepEqual(last()[2], { wait: true });
    await callTool(s, 'ardai_draft_run', { id: 'DRAFT-1', step: 'pipeline' });
    assert.deepEqual(last()[1], ['run', 'pipeline', 'DRAFT-1']);
    assert.equal((await callTool(s, 'ardai_draft_run', { id: 'DRAFT-1', step: 'format-disk' })).json.error.code, -32602, 'enum is enforced');
    await callTool(s, 'ardai_draft_release', { id: 'DRAFT-1', how: 'direct', confirm: true });
    assert.deepEqual(last()[1], ['release', 'DRAFT-1', '--direct']);
    await callTool(s, 'ardai_draft_handover', { epic: 'EPIC-1', local: true, confirm: true });
    assert.deepEqual(last()[1], ['handover', '--epic', 'EPIC-1', '--local']);
    await callTool(s, 'ardai_merge_main', { confirm: true });
    assert.deepEqual(last(), ['mergeMain']);
    await callTool(s, 'ardai_work', { keys: ['ABC-1', 'ABC-2'], confirm: true });
    assert.deepEqual(last(), ['work', { keys: ['ABC-1', 'ABC-2'], jql: null, reimport: false }]);
    await callTool(s, 'ardai_work', { jql: 'project = ABC', reimport: true, confirm: true });
    assert.deepEqual(last(), ['work', { keys: [], jql: 'project = ABC', reimport: true }]);
    assert.match((await callTool(s, 'ardai_work', { confirm: true })).json.result.content[0].text, /Ticket-Keys oder jql/);
    await callTool(s, 'ardai_task_retry', { task: 'ABC-1' });
    assert.deepEqual(last(), ['task', 'retry', ['ABC-1', '--force']]);
    await callTool(s, 'ardai_task_stop', { task: 'ABC-1', confirm: true });
    assert.deepEqual(last(), ['task', 'stop', ['ABC-1']]);
    // Fragen beantworten: nur mit Bestätigung, Text unverändert, nie als Option ("--") und nicht leer.
    const before = s.calls.length;
    assert.match((await callTool(s, 'ardai_question_answer', { id: 'Q1', answer: 'Ja', confirm: false })).json.result.content[0].text, /Bestätigung fehlt/);
    assert.equal(s.calls.length, before);
    assert.match((await callTool(s, 'ardai_question_answer', { id: 'Q1', answer: '--domain +x', confirm: true })).json.result.content[0].text, /nicht mit/);
    assert.match((await callTool(s, 'ardai_question_answer', { id: 'Q1', answer: '  ', confirm: true })).json.result.content[0].text, /Antwort fehlt/);
    assert.equal(s.calls.length, before);
    await callTool(s, 'ardai_question_answer', { id: 'Q1', answer: 'Ja, bitte so umsetzen', confirm: true });
    assert.deepEqual(last(), ['task', 'answer', ['Q1', 'Ja, bitte so umsetzen']]);
    await callTool(s, 'ardai_hint_ack', { id: 'Q2' });
    assert.deepEqual(last(), ['task', 'ack', ['Q2']]);
  } finally { await s.close(); }
});

test('audit log: logins once per session, every tool call by name, rejected attempts with reason, no secrets, no log injection', async () => {
  const events = [];
  let clock = 1_000_000;
  const s = await setup({ audit: (e) => events.push(e), now: () => clock });
  try {
    await post(s.port, rpc('ping'), { headers: bearer() });
    await post(s.port, rpc('ping'), { headers: bearer() });
    assert.deepEqual(events.map((e) => e.event), ['login'], 'second request of the same session is not a new login');
    assert.match(events[0].source, /127\.0\.0\.1|::1|::ffff:127\.0\.0\.1/);
    await callTool(s, 'ardai_status', {});
    await callTool(s, 'ardai_main_ahead', { surprise: 1 });
    const calls = events.filter((e) => e.event === 'call');
    assert.deepEqual(calls.map((e) => [e.tool, e.ok]), [['ardai_status', true]], 'only executed tool calls; invalid arguments never reach the tool');
    clock += 31 * 60_000;
    await post(s.port, rpc('ping'), { headers: bearer() });
    assert.equal(events.filter((e) => e.event === 'login').length, 2, 'new login after a long pause');

    events.length = 0;
    await post(s.port, rpc('ping'), { headers: bearer('wrong-token-wrong-token-wrong-token') });
    await post(s.port, rpc('ping'));
    await post(s.port, rpc('ping'), { headers: { ...bearer(), Origin: 'https://evil.example', 'User-Agent': 'agent\tFAKE-LINE-é' } });
    assert.deepEqual(events.map((e) => [e.event, e.reason]), [['denied', 'Token falsch'], ['denied', 'Token fehlt'], ['denied', 'Origin nicht erlaubt']]);
    assert.ok(events.every((e) => e.at && e.source));
    assert.ok(!JSON.stringify(events).includes('wrong-token'), 'the presented token is never logged');
    assert.match(events[2].client, /^agent\?FAKE-LINE-\?+$/, 'tabs and non-ASCII are neutralised so a header cannot forge log lines');

    events.length = 0;
    clock += 2 * 60_000; // new minute: the counter starts afresh
    for (let i = 0; i < 15; i++) await post(s.port, rpc('ping'), { headers: bearer('wrong-token-wrong-token-wrong-token') });
    assert.equal(events.length, 11, 'ten individual lines plus one summary per minute');
    assert.match(events.at(-1).reason, /nicht einzeln/);
    assert.equal(s.calls.length, 1, 'the status tool ran exactly once');
  } finally { await s.close(); }
});

test('X-Forwarded-For is recorded separately as unverified', async () => {
  const events = [];
  const s = await setup({ audit: (e) => events.push(e) });
  try {
    await post(s.port, rpc('ping'), { headers: { ...bearer(), 'X-Forwarded-For': '203.0.113.7' } });
    assert.equal(events[0].forwarded, '203.0.113.7');
    assert.notEqual(events[0].source, '203.0.113.7');
  } finally { await s.close(); }
});

test('a new client learns what ardai does: instructions on connect and ardai_guide, both consistent with the real tools', async () => {
  const { INSTRUCTIONS, guideTopics } = await import('../lib/mcp-guide.mjs');
  const s = await setup({ instructions: INSTRUCTIONS });
  try {
    const init = (await post(s.port, rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } }), { headers: bearer() })).json.result;
    assert.match(init.instructions, /ardai_status/);
    assert.match(init.instructions, /confirm=true/);
    const { tools } = (await post(s.port, rpc('tools/list'), { headers: bearer() })).json.result;
    const names = new Set(tools.map((t) => t.name));
    const whole = (await callTool(s, 'ardai_guide', {})).json.result.content[0].text;
    // Anleitung und Kurztext dürfen nur Werkzeuge nennen, die es gibt (sonst veraltet sie unbemerkt).
    for (const mentioned of new Set(`${whole}\n${INSTRUCTIONS}`.match(/ardai_[a-z_]+/g))) assert.ok(names.has(mentioned), `Anleitung nennt unbekanntes Werkzeug ${mentioned}`);
    for (const topic of guideTopics()) assert.ok((await callTool(s, 'ardai_guide', { topic })).json.result.content[0].text.length > 100, topic);
    assert.equal((await callTool(s, 'ardai_guide', { topic: 'nope' })).json.error.code, -32602, 'unbekanntes Thema wird vom Schema abgelehnt');
  } finally { await s.close(); }
});

test('ardai_quality_submit forwards the summary without confirm, needs one, and is documented for clients', async () => {
  const s = await setup();
  try {
    const summary = { schema: 1, components: [{ name: 'gateway', gate: 'passed' }] };
    const ok = await callTool(s, 'ardai_quality_submit', { summary, source: 'analyze.ps1' });
    assert.equal(ok.json.result.isError, false);
    assert.deepEqual(s.calls.find((c) => c[0] === 'qualitySubmit').slice(1), [summary, 'analyze.ps1']);
    assert.match((await callTool(s, 'ardai_quality_submit', {})).json.error.message, /missing "summary"/);
    assert.match((await callTool(s, 'ardai_quality_submit', { summary: 'x' })).json.error.message, /must be object/);
    const { tools } = (await post(s.port, rpc('tools/list'), { headers: bearer() })).json.result;
    assert.equal(tools.find((t) => t.name === 'ardai_quality_submit').annotations.destructiveHint, false);
    const text = (await callTool(s, 'ardai_guide', { topic: 'quality' })).json.result.content[0].text;
    assert.match(text, /ardai_quality_submit/);
    assert.match(text, /nicht aus/);
  } finally { await s.close(); }
});
