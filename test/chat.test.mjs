import test from 'node:test';
import assert from 'node:assert/strict';
import { createChat, validateArgs, textToolCall } from '../lib/chat.mjs';
import { buildChatTools } from '../lib/chat-tools.mjs';
import { buildChatHtml } from '../lib/chat-ui.mjs';
import { createProbe } from '../lib/ollama-service.mjs';

const available = async () => ({ available: true, model: 'm', url: 'http://x', keepAlive: '2m', timeoutSeconds: 5 });
const toolCall = (name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] } });
const text = (content) => ({ message: { role: 'assistant', content } });
// Skripteter Ollama: liefert die vorbereiteten Antworten der Reihe nach und merkt sich die Anfragen.
function scripted(replies) {
  const requests = [];
  return { requests, fetchImpl: async (_url, init) => { requests.push(JSON.parse(init.body)); return { ok: true, json: async () => replies.shift() }; } };
}
const settle = async (chat, cid) => { for (let i = 0; i < 50 && chat.state(cid).busy; i += 1) await new Promise((r) => setTimeout(r, 5)); return chat.state(cid); };
const deps = (log = []) => ({
  tasks: () => [{ id: 'T-1', title: 'Eins', status: 'ready' }, { id: 'T-2', title: 'Zwei', status: 'done', archivedAt: 'x' }],
  task: (id) => (id === 'T-1' ? { id, title: 'Eins', status: 'ready', notes: ['n'] } : null),
  questions: () => [{ id: 'Q-1', taskId: 'T-1', question: 'Welche?', blocking: true }],
  handoff: () => '', jira: () => null, keyPattern: /^DEV-\d+$/,
  command: async (action, body) => { log.push([action, body]); return 'ok'; },
});

test('read tools run at once and the model gets the result', async () => {
  const { fetchImpl, requests } = scripted([toolCall('list_tasks', {}), text('Es gibt T-1.')]);
  const chat = createChat({ plan: available, tools: buildChatTools(deps()), system: () => 'sys', fetchImpl });
  chat.send('c', 'Welche Aufgaben?');
  const state = await settle(chat, 'c');
  assert.equal(state.error, '');
  assert.equal(state.messages.at(-1).text, 'Es gibt T-1.');
  const toolMessage = requests[1].messages.find((m) => m.role === 'tool');
  assert.match(toolMessage.content, /T-1/);
  assert.doesNotMatch(toolMessage.content, /T-2/, 'archivierte Aufgaben nicht aufgelistet');
  assert.equal(requests[0].messages[0].role, 'system');
  assert.ok(requests[0].tools.length >= 9);
});

test('write tools wait for a click, run on approval and never on their own', async () => {
  const log = [];
  const { fetchImpl } = scripted([toolCall('answer_question', { id: 'Q-1', text: 'Variante A' }), text('Beantwortet.')]);
  const chat = createChat({ plan: available, tools: buildChatTools(deps(log)), system: () => 'sys', fetchImpl });
  chat.send('c', 'Antworte auf Q-1 mit Variante A');
  let state = await settle(chat, 'c');
  assert.equal(log.length, 0, 'ohne Bestätigung nichts ausgeführt');
  assert.equal(state.pending.length, 1);
  assert.throws(() => chat.send('c', 'weiter'), /bestätigen oder verwerfen/);
  await chat.confirm('c', state.pending[0].id, true);
  state = await settle(chat, 'c');
  assert.deepEqual(log, [['answer', { id: 'Q-1', text: 'Variante A' }]]);
  assert.equal(state.pending.length, 0);
  assert.match(state.messages.map((m) => m.text).join('|'), /ausgeführt/);
  assert.equal(state.messages.at(-1).text, 'Beantwortet.');
  await assert.rejects(() => chat.confirm('c', 'unbekannt', true), /Unbekannte/);
});

test('discarded actions are not executed; bad tool names and arguments are reported to the model', async () => {
  const log = [];
  const calls = [{ function: { name: 'rm_rf', arguments: {} } }, { function: { name: 'get_task', arguments: {} } }, { function: { name: 'prioritize_task', arguments: { id: 'T-1' } } }];
  const { fetchImpl, requests } = scripted([{ message: { role: 'assistant', content: '', tool_calls: calls } }, text('ok')]);
  const chat = createChat({ plan: available, tools: buildChatTools(deps(log)), system: () => 'sys', fetchImpl });
  chat.send('c', 'x');
  let state = await settle(chat, 'c');
  assert.equal(state.pending.length, 1);
  await chat.confirm('c', state.pending[0].id, false);
  state = await settle(chat, 'c');
  assert.equal(log.length, 0);
  const toolMessages = requests[1].messages.filter((m) => m.role === 'tool').map((m) => m.content);
  assert.match(toolMessages[0], /Unbekanntes Werkzeug/);
  assert.match(toolMessages[1], /Pflichtfeld fehlt: id/);
  assert.match(toolMessages[2], /verworfen/);
});

test('unavailable model, HTTP errors and endless tool loops end with a message instead of hanging', async () => {
  const off = createChat({ plan: async () => ({ available: false, reason: 'Modell fehlt' }), tools: [], system: () => '', fetchImpl: async () => { throw new Error('nie'); } });
  off.send('c', 'hi');
  assert.equal((await settle(off, 'c')).error, 'Modell fehlt');
  const bad = createChat({ plan: available, tools: [], system: () => '', fetchImpl: async () => ({ ok: false, status: 500 }) });
  bad.send('c', 'hi');
  assert.match((await settle(bad, 'c')).error, /HTTP 500/);
  const loop = createChat({ plan: available, tools: buildChatTools(deps()), system: () => '', maxRounds: 2, fetchImpl: async () => ({ ok: true, json: async () => toolCall('list_tasks', {}) }) });
  loop.send('c', 'hi');
  assert.match((await settle(loop, 'c')).messages.at(-1).text, /zu viele Werkzeugaufrufe/);
});

test('validateArgs checks types and required fields; Jira tools need an account and a valid key', async () => {
  assert.match(validateArgs({ required: ['a'] }, {}), /a/);
  assert.match(validateArgs({ properties: { n: { type: 'integer' } } }, { n: 'x' }), /integer/);
  assert.equal(validateArgs({ properties: { k: { type: 'array', items: { type: 'string' } } } }, { k: ['a'] }), null);
  const tools = Object.fromEntries(buildChatTools(deps()).map((t) => [t.name, t]));
  await assert.rejects(() => tools.jira_get_issue.run({ key: 'DEV-1' }), /Kein Jira-Zugang/);
  await assert.rejects(() => tools.jira_comment.run({ key: 'x; DROP', text: 't' }), /Kein Jira-Zugang|Ungültiger/);
  assert.ok(tools.jira_comment.write && tools.jira_transition.write && tools.answer_question.write && tools.import_tickets.write && tools.prioritize_task.write);
  assert.ok(!tools.jira_get_issue.write && !tools.list_tasks.write);
});

test('page is escaped and probe.peek answers without waiting', async () => {
  const html = buildChatHtml({ token: '</script>', brand: { name: 'a<b' }, language: 'en' });
  assert.match(html, /aria-current="page">Chat</);
  assert.doesNotMatch(html, /<\/script>"/);
  let calls = 0;
  const probe = createProbe({ fetchImpl: async () => { calls += 1; return { ok: true, json: async () => ({ models: [] }) }; } });
  assert.equal(probe.peek('http://x'), null, 'noch nichts bekannt');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(probe.peek('http://x').reachable, true);
  assert.ok(calls >= 1);
});

test('a tool call written as JSON text is recognised and empty optional arguments are dropped', async () => {
  const names = ['list_tasks'];
  assert.deepEqual(textToolCall('Ich rufe das Werkzeug auf. {"name": "list_tasks", "parameters": {"status": ""}}', names), { function: { name: 'list_tasks', arguments: { status: '' } } });
  assert.equal(textToolCall('{"name": "unbekannt"}', names), null);
  assert.equal(textToolCall('kein json', names), null);
  const { fetchImpl, requests } = scripted([text('Los. {"name": "list_tasks", "parameters": {"status": ""}}'), text('Fertig.')]);
  const chat = createChat({ plan: available, tools: buildChatTools(deps()), system: () => 'sys', fetchImpl });
  chat.send('c', 'Aufgaben?');
  const state = await settle(chat, 'c');
  assert.match(requests[1].messages.find((m) => m.role === 'tool').content, /T-1/, 'Filter "" wurde ignoriert');
  assert.equal(state.messages.at(-1).text, 'Fertig.');
  assert.ok(!state.messages.some((m) => m.role === 'assistant' && m.text.includes('"name"')), 'JSON-Text wird nicht als Antwort angezeigt');
});
