import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compact, summarize, step, show } from '../lib/handoff.mjs';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'orchestrator.mjs');
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

function fixture(branch = 'task/T-1') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-test-'));
  const remote = path.join(base, 'remote.git');
  const work = path.join(base, 'work');
  git(base, 'init', '--bare', '-q', '-b', 'main', remote);
  git(base, 'clone', '-q', remote, work);
  git(work, 'config', 'user.email', 'test@example.org');
  git(work, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(work, 'a.txt'), 'a');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'init');
  git(work, 'push', '-q', 'origin', 'HEAD:main');
  git(work, 'checkout', '-q', '-b', branch);
  return { base, remote, work, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

test('step DONE appends the entry, commits everything and pushes in one call', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  fs.writeFileSync(path.join(f.work, 'feature.txt'), 'x');
  const result = step('DONE', 'Funktion fertig, Tests grün', { cwd: f.work, agent: 'codex' });
  assert.equal(result.committed, true);
  assert.equal(result.pushed, true);
  const log = fs.readFileSync(path.join(f.work, '.handoff', 'T-1.md'), 'utf8');
  assert.match(log, /\[codex\] DONE\s+Funktion fertig, Tests grün/);
  assert.equal(git(f.work, 'log', '-1', '--format=%s'), 'T-1: Funktion fertig, Tests grün');
  assert.equal(git(f.remote, 'rev-parse', 'task/T-1'), git(f.work, 'rev-parse', 'HEAD'));
});

test('ARDAI_PUSH_STEPS=0 makes step DONE commit locally without pushing', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const before = process.env.ARDAI_PUSH_STEPS;
  process.env.ARDAI_PUSH_STEPS = '0';
  t.after(() => { if (before === undefined) delete process.env.ARDAI_PUSH_STEPS; else process.env.ARDAI_PUSH_STEPS = before; });
  fs.writeFileSync(path.join(f.work, 'feature.txt'), 'x');
  const result = step('DONE', 'Teil lokal', { cwd: f.work, agent: 'codex' });
  assert.equal(result.committed, true);
  assert.equal(result.pushed, false);
  assert.equal(git(f.work, 'log', '-1', '--format=%s'), 'T-1: Teil lokal');
  assert.equal(git(f.remote, 'branch', '--list', 'task/T-1'), '');
});

test('step NOTE and START only write the entry, nothing is committed', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const before = git(f.work, 'rev-parse', 'HEAD');
  const result = step('NOTE', 'Annahme: Default 50', { cwd: f.work });
  step('START', 'Teilziel 2', { cwd: f.work });
  assert.equal(result.committed, false);
  assert.equal(git(f.work, 'rev-parse', 'HEAD'), before);
  const open = show({ cwd: f.work });
  assert.match(open, /OFFEN/);
  assert.match(open, /Teilziel 2/);
});

test('step refuses main and non-task branches', (t) => {
  const f = fixture('main2');
  t.after(f.cleanup);
  assert.throws(() => step('NOTE', 'x', { cwd: f.work }), /kein Task-Branch/);
});

test('a failing push is reported but the commit and the entry are kept', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  git(f.work, 'remote', 'set-url', 'origin', path.join(f.base, 'does-not-exist.git'));
  fs.writeFileSync(path.join(f.work, 'b.txt'), 'b');
  assert.throws(() => step('DONE', 'Teil', { cwd: f.work }), /push fehlgeschlagen/);
  assert.equal(git(f.work, 'log', '-1', '--format=%s'), 'T-1: Teil');
});

test('compact folds old entries into one line and keeps the recent ones', () => {
  const lines = ['# T', '', '## Plan', 'p', '## Log'];
  for (let i = 0; i < 100; i++) lines.push(`- 2026-10-17T10:${String(i % 60).padStart(2, '0')}Z [codex] DONE  Schritt ${i}`);
  const out = compact(lines, { keep: 40, above: 80 });
  const entries = out.filter((l) => /^- 2026/.test(l));
  assert.equal(entries.length, 40);
  assert.ok(out.some((l) => l.startsWith('- (verdichtet) 60')));
  assert.match(entries[entries.length - 1], /Schritt 99/);
  assert.equal(compact(lines.slice(0, 20)).length, 20, 'small files stay untouched');
});

test('summarize shows plan, recent entries and open START entries', () => {
  const lines = ['# T', '', '## Plan', '1. a', '2. b', '', '## Log',
    '- 2026-10-17T10:00Z [codex] START  A', '- 2026-10-17T10:05Z [codex] DONE   A', '- 2026-10-17T10:06Z [codex] START  B'];
  const text = summarize(lines, 2);
  assert.match(text, /## Plan/);
  assert.match(text, /Letzte 2 von 3/);
  assert.match(text, /OFFEN[^]*START  B/);
});

test('CLI: step and handoff run from the worktree without a project configuration', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  fs.writeFileSync(path.join(f.work, 'c.txt'), 'c');
  const done = spawnSync('node', [cli, 'step', 'DONE', 'CLI', 'Test'], { cwd: f.work, encoding: 'utf8', env: { ...process.env, ORCHESTRATOR_AGENT: 'claude' } });
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /DONE T-1 \S+ gepusht/);
  const shown = spawnSync('node', [cli, 'handoff'], { cwd: f.work, encoding: 'utf8' });
  assert.equal(shown.status, 0);
  assert.match(shown.stdout, /\[claude\] DONE\s+CLI Test/);
  assert.equal(spawnSync('node', [cli, 'step', 'DONE'], { cwd: f.work, encoding: 'utf8' }).status, 1, 'text is required');
});

test('checkpoint stores the working state under refs/ardai/wip without touching branch or index', async () => {
  const { Git } = await import('../lib/git.mjs');
  const { work, remote } = fixture();
  fs.writeFileSync(path.join(work, 'new.txt'), 'neu');
  fs.writeFileSync(path.join(work, 'a.txt'), 'geändert');
  git(work, 'add', 'a.txt'); // staged change of the agent must stay staged
  const head = git(work, 'rev-parse', 'HEAD');
  const g = new Git(work, { remote: 'origin', worktreeRoot: '..' });
  const commit = g.checkpoint(work, 'T-1');
  assert.ok(commit);
  assert.equal(git(work, 'rev-parse', 'HEAD'), head);
  assert.equal(git(work, 'rev-parse', 'refs/ardai/wip/T-1'), commit);
  assert.equal(git(work, 'show', `${commit}:new.txt`), 'neu');
  assert.equal(git(work, 'rev-parse', `${commit}^`), head);
  assert.equal(git(work, 'status', '--porcelain'), 'M  a.txt\n?? new.txt');
  assert.equal(git(remote, 'rev-parse', 'refs/ardai/wip/T-1'), commit);
  assert.equal(g.checkpoint(work, 'T-1'), null); // unchanged → no new commit
  fs.writeFileSync(path.join(work, 'new.txt'), 'neuer');
  assert.notEqual(g.checkpoint(work, 'T-1'), commit);
});

test('step DONE leaves a marker for the orchestrator; NOTE does not', (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const marker = path.join(f.work, '.orchestrator-run', 'step-done.json');
  step('NOTE', 'nur Notiz', { cwd: f.work });
  assert.equal(fs.existsSync(marker), false);
  fs.writeFileSync(path.join(f.work, 'a.txt'), 'x');
  step('DONE', 'Teilziel A', { cwd: f.work, agent: 'codex' });
  const data = JSON.parse(fs.readFileSync(marker, 'utf8'));
  assert.equal(data.message, 'Teilziel A');
  assert.ok(Date.now() - data.at < 60_000);
});

test('Kontextgröße aus einer Claude-Zeile: input + Cache gelesen + Cache geschrieben; andere Zeilen liefern null', async () => {
  const { contextTokensFromLine } = await import('../lib/usage.mjs');
  const line = JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 2, cache_read_input_tokens: 60000, cache_creation_input_tokens: 1500, output_tokens: 40 } } });
  assert.equal(contextTokensFromLine(line), 61502);
  assert.equal(contextTokensFromLine(JSON.stringify({ type: 'user', message: { usage: { input_tokens: 5 } } })), null);
  assert.equal(contextTokensFromLine(JSON.stringify({ type: 'assistant', message: { content: [] } })), null);
  assert.equal(contextTokensFromLine('kein json "usage" "assistant"'), null);
  assert.equal(contextTokensFromLine(undefined), null);
});
