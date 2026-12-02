import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createToolParser, createUsageStore, summarize, dayKey, searchModeOf } from '../lib/usage-stats.mjs';
import { createStats } from '../lib/ollama-stats.mjs';
import { AgentRun, GRAPH_ENV_KEYS } from '../lib/agents.mjs';
import { buildSettingsHtml } from '../lib/settings-ui.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-usage-'));

test('search mode is read from the tool answer', () => {
  assert.equal(searchModeOf('{"status":"ok","search_mode":"hybrid"}'), 'hybrid');
  assert.equal(searchModeOf({ content: [{ text: '{\\"search_mode\\":\\"fts\\"}' }] }), 'fts');
  assert.equal(searchModeOf('1 validation error for call'), 'error');
});

test('claude events: graph tools, other tools and the search mode of the answer', () => {
  const p = createToolParser('claude');
  const use = (id, name) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } });
  assert.deepEqual(p.feed(use('1', 'Bash')), [{ category: 'shell', tool: 'Bash' }]);
  assert.deepEqual(p.feed(use('2', 'Edit')), [{ category: 'edit', tool: 'Edit' }]);
  assert.deepEqual(p.feed(use('3', 'mcp__atlassian__getJiraIssue')), [{ category: 'mcp', tool: 'mcp__atlassian__getJiraIssue' }]);
  assert.deepEqual(p.feed(use('4', 'mcp__code-review-graph__semantic_search_nodes_tool')), [{ category: 'graph', tool: 'semantic_search_nodes_tool' }]);
  const answer = p.feed({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: '4', content: '{"search_mode":"hybrid"}' }] } });
  assert.deepEqual(answer, [{ category: 'graph', tool: 'semantic_search_nodes_tool', mode: 'hybrid', resultOnly: true }]);
  assert.deepEqual(p.feed({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: '1', content: 'x' }] } }), []);
});

test('codex events: shell, file change, graph call with search mode', () => {
  const p = createToolParser('codex');
  const done = (item) => ({ type: 'item.completed', item });
  assert.deepEqual(p.feed(done({ type: 'command_execution' })), [{ category: 'shell', tool: 'command' }]);
  assert.deepEqual(p.feed({ type: 'item.started', item: { type: 'command_execution' } }), []);
  assert.deepEqual(p.feed(done({ type: 'file_change' })), [{ category: 'edit', tool: 'file_change' }]);
  assert.deepEqual(p.feed(done({ type: 'mcp_tool_call', server: 'code-review-graph', tool: 'semantic_search_nodes_tool', result: { content: [{ text: '{"search_mode":"fts"}' }] } })), [{ category: 'graph', tool: 'semantic_search_nodes_tool', mode: 'fts' }]);
  assert.deepEqual(p.feed(done({ type: 'mcp_tool_call', server: 'x', tool: 'y' })), [{ category: 'mcp', tool: 'x__y' }]);
});

test('store adds counters, summarises 1 day, 1 week and 1 month per family and keeps Ollama counters', () => {
  const file = path.join(tmp(), 'usage-stats.json');
  const day = 86_400_000;
  const base = new Date(2026, 11, 15, 12).getTime();
  let at = base;
  const store = createUsageStore(file, { now: () => at, flushMs: 1e9 });
  store.run('codex'); store.toolEvent('codex', { category: 'graph', tool: 'detect_changes_tool' }); store.toolEvent('codex', { category: 'graph', tool: 'semantic_search_nodes_tool', mode: 'hybrid' });
  store.toolEvent('codex', { category: 'shell', tool: 'command' }); store.ollama('embedVectors', 100); store.ollama('status.ok');
  at = base - 3 * day; store.run('claude'); store.toolEvent('claude', { category: 'shell', tool: 'Bash' });
  at = base - 20 * day; store.toolEvent('codex', { category: 'graph', tool: 'query_graph_tool' });
  at = base - 60 * day; store.toolEvent('codex', { category: 'graph', tool: 'query_graph_tool' });
  store.flush();
  const s = summarize(store.read(), { now: () => base });
  assert.equal(s.ranges.day.agents.codex.graph.calls, 2);
  assert.equal(s.ranges.day.agents.claude, undefined);
  assert.equal(s.ranges.week.agents.claude.tools.shell, 1);
  assert.equal(s.ranges.week.agents.codex.graph.calls, 2);
  assert.equal(s.ranges.month.agents.codex.graph.calls, 3, 'the call 60 days ago is outside the month');
  assert.equal(s.ranges.month.agents.codex.graph.search.hybrid, 1);
  assert.equal(s.ranges.day.ollama.embedVectors, 100);
  assert.equal(s.ranges.day.ollama['status.ok'], 1);
  // zweiter Schreiber addiert, statt zu überschreiben
  const other = createUsageStore(file, { now: () => base, flushMs: 1e9 });
  other.ollama('embedVectors', 50); other.flush();
  assert.equal(summarize(store.read(), { now: () => base }).ranges.day.ollama.embedVectors, 150);
});

test('first start takes over the existing agent logs once', () => {
  const dir = tmp(); const logs = path.join(dir, 'logs'); fs.mkdirSync(logs);
  const t = new Date(2026, 11, 14, 9).getTime();
  fs.writeFileSync(path.join(logs, `DEV-1-codex2-${t}.jsonl`), [
    JSON.stringify({ type: 'item.completed', item: { type: 'command_execution' } }),
    'keine json zeile',
    JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', server: 'code-review-graph', tool: 'semantic_search_nodes_tool', result: '{"search_mode":"fts"}' } }),
  ].join('\n'));
  fs.writeFileSync(path.join(logs, `DEV-2-unknown-${t}.jsonl`), '{}');
  const store = createUsageStore(path.join(dir, 'usage-stats.json'), { flushMs: 1e9 });
  const familyOf = (base) => (base.endsWith('-codex2') ? 'codex' : null);
  assert.equal(store.backfill(logs, familyOf), 1);
  assert.equal(store.backfill(logs, familyOf), 0, 'only once');
  const d = store.read().days[dayKey(t)].agents.codex;
  assert.equal(d.runs, 1); assert.equal(d.tools.shell, 1); assert.equal(d.graph.calls, 1); assert.equal(d.graph.search.fts, 1);
  assert.ok(store.read().backfilled);
});

test('Ollama counters reach the sink', () => {
  const seen = [];
  const stats = createStats(Date.now, (k, n) => seen.push([k, n]));
  stats.request('/api/tags', 'ok'); stats.request('/v1/embeddings', 'failed'); stats.embedRun({ ok: true, vectors: 7 }); stats.embedRun({ ok: false }); stats.embedSkipped();
  assert.deepEqual(seen, [['status.ok', 1], ['generate.failed', 1], ['embedRuns', 1], ['embedVectors', 7], ['embedRuns', 1], ['embedFailed', 1], ['embedSkipped', 1]]);
});

test('the graph server of an agent gets the embedding variables (otherwise the search falls back to full text)', () => {
  const env = { CRG_OPENAI_BASE_URL: 'http://127.0.0.1:11434/v1', CRG_OPENAI_MODEL: 'm', CRG_OPENAI_API_KEY: 'ollama', UNRELATED: 'x' };
  const make = (kind) => new AgentRun({ name: kind, agentCfg: { kind, env }, cwd: '/w', codeGraph: { python: '/opt/py' } });
  const claude = JSON.parse(make('claude').graphArgs()[1]).mcpServers['code-review-graph'];
  assert.equal(claude.env.CRG_OPENAI_BASE_URL, 'http://127.0.0.1:11434/v1');
  assert.equal(claude.env.UNRELATED, undefined);
  const codex = make('codex').graphArgs();
  const line = codex.find((a) => a.startsWith('mcp_servers.code-review-graph.env_vars='));
  assert.match(line, /"CRG_OPENAI_BASE_URL"/);
  assert.ok(!codex.join(' ').includes('11434'), 'values do not appear in the Codex command line');
  const none = new AgentRun({ name: 'x', agentCfg: { kind: 'claude', env: {} }, cwd: '/w', codeGraph: { python: '/opt/py' } });
  const saved = Object.fromEntries(GRAPH_ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of GRAPH_ENV_KEYS) delete process.env[k];
  try { assert.equal(JSON.parse(none.graphArgs()[1]).mcpServers['code-review-graph'].env, undefined); }
  finally { for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v; }
});

test('settings page has the usage statistics card', () => {
  const html = buildSettingsHtml({ token: 't', brand: { name: 'ardai' }, language: 'de' });
  assert.match(html, /<div id="usage">/);
  assert.match(html, /Nutzungsstatistik/);
  assert.match(html, /api\/usage-stats/);
});

test('protocol makes the graph mandatory and tells Claude how to load the deferred tools', async () => {
  const { taskPrompt } = await import('../lib/prompts.mjs');
  const prompt = taskPrompt({ task: { id: 'T-1', title: 't', branch: 'b', domain: [], acceptanceCriteria: [] }, agent: 'claude', otherTasks: [] });
  assert.match(prompt, /verpflichtend/);
  assert.match(prompt, /select:mcp__code-review-graph__get_minimal_context_tool/);
  assert.match(prompt, /detect_changes_tool/);
});
