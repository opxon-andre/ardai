import test from 'node:test';
import assert from 'node:assert/strict';
import { createUsageProbe, mergeCapacity, parseClaudeUsage, parseCodexUsage } from '../lib/usage-probe.mjs';

const future = (seconds) => Math.floor(Date.now() / 1000) + seconds;
const claudeBody = { five_hour: { utilization: 20, resets_at: new Date(Date.now() + 3600e3).toISOString() }, seven_day: { utilization: 26, resets_at: new Date(Date.now() + 86400e3).toISOString() } };
const codexBody = { rate_limit: { primary_window: { used_percent: 5, limit_window_seconds: 18000, reset_at: future(3600) }, secondary_window: { used_percent: 72, limit_window_seconds: 604800, reset_at: future(86400) } } };
const agents = () => ({ claude: { kind: 'claude', enabled: true }, codex: { kind: 'codex', enabled: true } });
const auth = { claude: () => ({ token: 'secret-claude', expiresAt: 0 }), codex: () => ({ token: 'secret-codex', account: 'acc', expiresAt: 0 }) };

test('both usage answers become capacity windows in the format of the log values', () => {
  const claude = parseClaudeUsage(claudeBody), codex = parseCodexUsage(codexBody);
  assert.deepEqual(claude.map((w) => [w.label, w.percent]), [['5 Stunden', 20], ['Woche', 26]]);
  assert.deepEqual(codex.map((w) => [w.label, w.percent]), [['5 Stunden', 5], ['Woche', 72]]);
  assert.ok(claude[0].resetsAt > Date.now());
  assert.deepEqual(parseClaudeUsage({}), []);
  assert.deepEqual(parseCodexUsage(null), []);
});

test('probe asks both providers read-only with the CLI token and keeps it out of every result', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push([url, init.headers]); return { ok: true, json: async () => (url.includes('anthropic') ? claudeBody : codexBody) }; };
  const probe = createUsageProbe({ agents, fetchImpl, read: auth });
  await probe.refresh();
  assert.equal(seen.length, 2);
  assert.equal(seen.find(([u]) => u.includes('chatgpt'))[1]['chatgpt-account-id'], 'acc');
  assert.equal(probe.capacity().claude.windows.length, 2);
  assert.ok(!JSON.stringify([probe.capacity(), probe.errors()]).includes('secret'));
});

test('errors, signed-out agents and expired tokens leave the log values in place', async () => {
  const fetchImpl = async (url) => (url.includes('anthropic') ? { ok: false, status: 401 } : { ok: true, json: async () => ({}) });
  const probe = createUsageProbe({ agents, fetchImpl, read: auth, loggedIn: (kind) => (kind === 'codex' ? true : null) });
  await probe.refresh();
  assert.deepEqual(probe.capacity(), {});
  assert.match(probe.errors().claude, /HTTP 401/);
  assert.match(probe.errors().codex, /ohne Fenster/);
  const off = createUsageProbe({ agents, fetchImpl: async () => { throw new Error('nie'); }, read: auth, loggedIn: () => false });
  await off.refresh();
  assert.equal(off.errors().claude, 'nicht angemeldet');
  const expired = createUsageProbe({ agents, fetchImpl: async () => { throw new Error('nie'); }, read: { claude: () => ({ token: 't', expiresAt: 1 }), codex: () => null } });
  await expired.refresh();
  assert.match(expired.errors().claude, /abgelaufen/);
  assert.equal(expired.errors().codex, 'keine Zugangsdaten');
});

test('the newer reading wins per agent', () => {
  const logs = { claude: { at: 100, windows: [{ label: 'Woche', percent: 1 }] }, codex: { at: 500, windows: [{ label: 'Woche', percent: 2 }] } };
  const probed = { claude: { at: 200, windows: [{ label: 'Woche', percent: 9 }] }, codex: { at: 400, windows: [{ label: 'Woche', percent: 8 }] } };
  const merged = mergeCapacity(logs, probed);
  assert.equal(merged.claude.windows[0].percent, 9);
  assert.equal(merged.codex.windows[0].percent, 2);
  assert.deepEqual(mergeCapacity(undefined, { claude: { at: 1, windows: [] } }), {});
});
