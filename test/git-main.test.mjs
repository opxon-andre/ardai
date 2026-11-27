import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Git } from '../lib/git.mjs';
import { sh } from '../lib/util.mjs';

const cfg = { remote: 'origin', baseBranch: 'main', integrationBranch: 'integration', worktreeRoot: 'wt' };
const g = (cwd, ...args) => sh('git', ['-C', cwd, '-c', 'commit.gpgsign=false', ...args]).stdout;

function commit(cwd, file, text, message) {
  fs.writeFileSync(path.join(cwd, file), text);
  g(cwd, 'add', '-A');
  g(cwd, 'commit', '-q', '-m', message);
}

// remote.git + a working clone "ardai" (the orchestrator's) + a second clone "human" (the developer's).
function setup({ withRemote = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitmain-'));
  const remote = path.join(root, 'remote.git');
  const ardai = path.join(root, 'ardai');
  const human = path.join(root, 'human');
  const id = (cwd) => { g(cwd, 'config', 'user.email', 't@t'); g(cwd, 'config', 'user.name', 't'); };
  if (withRemote) {
    sh('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    sh('git', ['clone', '-q', remote, ardai]);
  } else {
    sh('git', ['init', '-q', '-b', 'main', ardai]);
  }
  id(ardai);
  commit(ardai, 'a.txt', 'a\n', 'init');
  if (withRemote) g(ardai, 'push', '-q', 'origin', 'main');
  g(ardai, 'branch', 'integration');
  if (withRemote) g(ardai, 'push', '-q', 'origin', 'integration');
  const git = new Git(ardai, { ...cfg, worktreeRoot: path.join(root, 'wt') });
  if (withRemote) { sh('git', ['clone', '-q', remote, human]); id(human); }
  return { root, remote, ardai, human, git, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function taskBranch(env, name, file, text) {
  g(env.ardai, 'branch', name, 'integration');
  const wt = path.join(env.root, `wt-${name}`);
  g(env.ardai, 'worktree', 'add', '-q', wt, name);
  commit(wt, file, text, `work ${name}`);
  g(env.ardai, 'worktree', 'remove', '--force', wt);
}

test('mainAhead ignores commits that only touch the instance list', async () => {
  const e = setup();
  try {
    g(e.human, 'checkout', '-q', 'main');
    commit(e.human, 'ardai.instances.json', '{}\n', 'Instanzliste');
    g(e.human, 'push', '-q', 'origin', 'main');
    await e.git.fetchAsync();
    assert.equal(e.git.mainAhead().count, 0);
    commit(e.human, 'ardai.instances.json', '{"a":1}\n', 'Instanzliste und Code');
    commit(e.human, 'x.txt', 'x\n', 'Echter Fix');
    g(e.human, 'push', '-q', 'origin', 'main');
    await e.git.fetchAsync();
    const ahead = e.git.mainAhead();
    assert.equal(ahead.count, 1);
    assert.deepEqual(ahead.commits.map((c) => c.subject), ['Echter Fix']);
  } finally { e.cleanup(); }
});

test('mainAhead reports commits in main that integration lacks, and merge-main brings them in', async () => {
  const e = setup();
  try {
    assert.equal(e.git.mainAhead().count, 0);
    g(e.human, 'checkout', '-q', 'main');
    commit(e.human, 'hotfix.txt', 'fix\n', 'Hotfix im Login');
    commit(e.human, 'more.txt', 'm\n', 'Zweiter Fix');
    g(e.human, 'push', '-q', 'origin', 'main');
    await e.git.fetchAsync();
    const ahead = e.git.mainAhead();
    assert.equal(ahead.base, 'origin/main');
    assert.equal(ahead.count, 2);
    assert.deepEqual(ahead.commits.map((c) => c.subject), ['Zweiter Fix', 'Hotfix im Login']);

    const result = e.git.mergeMain();
    assert.equal(result.ok, true);
    assert.equal(result.merged, 2);
    assert.equal(e.git.mainAhead().count, 0);
    assert.equal(g(e.ardai, 'rev-parse', 'integration'), g(e.ardai, 'rev-parse', 'origin/integration'), 'merge was pushed');
    assert.equal(e.git.mergeMain().merged, 0, 'second call is a no-op');
  } finally { e.cleanup(); }
});

test('merge-main aborts cleanly on conflicts and names the files', async () => {
  const e = setup();
  try {
    g(e.human, 'checkout', '-q', 'main');
    commit(e.human, 'a.txt', 'von main\n', 'main ändert a');
    g(e.human, 'push', '-q', 'origin', 'main');
    // ardai-side change on integration to the same file
    const wt = e.git.ensureWorktree('integration');
    g(wt, 'switch', 'integration');
    commit(wt, 'a.txt', 'von integration\n', 'integration ändert a');
    g(wt, 'push', '-q', 'origin', 'integration');
    await e.git.fetchAsync();
    const result = e.git.mergeMain();
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'conflict');
    assert.deepEqual(result.files, ['a.txt']);
    assert.equal(g(wt, 'status', '--porcelain'), '', 'no half-finished merge left behind');
    assert.equal(g(wt, 'rev-parse', 'HEAD'), g(wt, 'rev-parse', 'origin/integration'));
  } finally { e.cleanup(); }
});

test('a task merge succeeds and is pushed', () => {
  const e = setup();
  try {
    taskBranch(e, 'task/T-1', 't1.txt', 'x\n');
    const result = e.git.mergeIntoIntegration('task/T-1', 'Merge task/T-1');
    assert.deepEqual(result, { ok: true });
    assert.equal(g(e.ardai, 'rev-parse', 'integration'), g(e.ardai, 'rev-parse', 'origin/integration'));
  } finally { e.cleanup(); }
});

test('a divergent integration is reported instead of merged on a stale base', () => {
  const e = setup();
  try {
    // someone pushes straight to integration
    g(e.human, 'checkout', '-q', 'integration');
    commit(e.human, 'direct.txt', 'd\n', 'direkt auf integration');
    g(e.human, 'push', '-q', 'origin', 'integration');
    // ardai's local integration has its own, unpublished commit
    const wt = e.git.ensureWorktree('integration');
    g(wt, 'switch', 'integration');
    commit(wt, 'local.txt', 'l\n', 'lokal');
    g(e.ardai, 'fetch', '-q', 'origin');
    taskBranch(e, 'task/T-2', 't2.txt', 'y\n');
    const result = e.git.mergeIntoIntegration('task/T-2', 'Merge task/T-2');
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'diverged');
    assert.equal(g(wt, 'log', '-1', '--format=%s'), 'lokal', 'nothing merged on the diverged branch');
  } finally { e.cleanup(); }
});

test('a rejected push undoes the local merge and is reported', () => {
  const e = setup();
  try {
    const hook = path.join(e.remote, 'hooks', 'pre-receive');
    fs.writeFileSync(hook, '#!/bin/sh\necho "abgelehnt" >&2\nexit 1\n', { mode: 0o755 });
    taskBranch(e, 'task/T-3', 't3.txt', 'z\n');
    const before = g(e.ardai, 'rev-parse', 'integration');
    const result = e.git.mergeIntoIntegration('task/T-3', 'Merge task/T-3');
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'push');
    assert.match(result.detail, /abgelehnt/);
    assert.equal(g(e.ardai, 'rev-parse', 'integration'), before, 'the merge only existed locally and was reset');
  } finally { e.cleanup(); }
});

test('repositories without a remote still merge locally', () => {
  const e = setup({ withRemote: false });
  try {
    taskBranch(e, 'task/T-4', 't4.txt', 'w\n');
    assert.deepEqual(e.git.mergeIntoIntegration('task/T-4', 'Merge task/T-4'), { ok: true });
    assert.equal(e.git.mainAhead().count, 0);
  } finally { e.cleanup(); }
});

test('a merged task leaves no .handoff file in integration, the task branch keeps it', () => {
  const e = setup();
  try {
    g(e.ardai, 'branch', 'task/T-9', 'integration');
    const wt = path.join(e.root, 'wt-handoff');
    g(e.ardai, 'worktree', 'add', '-q', wt, 'task/T-9');
    fs.mkdirSync(path.join(wt, '.handoff'));
    commit(wt, '.handoff/T-9.md', '# T-9 Handoff\n', 'handoff');
    commit(wt, 'code.txt', 'x\n', 'code');
    g(e.ardai, 'worktree', 'remove', '--force', wt);
    assert.deepEqual(e.git.mergeIntoIntegration('task/T-9', 'Merge task/T-9'), { ok: true });
    const files = g(e.ardai, 'ls-tree', '-r', '--name-only', 'integration');
    assert.match(files, /code\.txt/);
    assert.doesNotMatch(files, /\.handoff/);
    assert.match(g(e.ardai, 'ls-tree', '-r', '--name-only', 'task/T-9'), /\.handoff\/T-9\.md/);
    assert.equal(g(e.ardai, 'rev-parse', 'integration'), g(e.ardai, 'rev-parse', 'origin/integration'));
  } finally { e.cleanup(); }
});

test('integration branch held by the project checkout: reported as kind prepare instead of an exception', () => {
  const e = setup();
  try {
    taskBranch(e, 'task/T-5', 't5.txt', 'z\n');
    e.git.ensureWorktree('integration');
    g(e.ardai, 'switch', '-q', 'integration');
    const result = e.git.mergeIntoIntegration('task/T-5', 'Merge task/T-5');
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'prepare');
    assert.match(result.detail, /already used by worktree/);
  } finally { e.cleanup(); }
});

test('mainAhead: a merge that another instance already pushed to origin/integration is no longer reported as missing', () => {
  const { ardai, human, git, cleanup } = setup();
  try {
    commit(human, 'b.txt', 'b\n', 'neu in main'); g(human, 'push', '-q', 'origin', 'main');
    g(ardai, 'fetch', '-q', 'origin');
    assert.equal(git.mainAhead().count, 1, 'integration lacks the commit');
    // Andere Instanz merged main in integration und pusht; der lokale Branch integration dieser Instanz bleibt veraltet.
    g(human, 'fetch', '-q', 'origin'); g(human, 'switch', '-q', '-c', 'integration', 'origin/integration'); g(human, 'merge', '-q', '--no-edit', 'origin/main'); g(human, 'push', '-q', 'origin', 'integration');
    g(ardai, 'fetch', '-q', 'origin');
    assert.equal(git.mainAhead().count, 0, 'origin/integration contains it: nothing is missing');
  } finally { cleanup(); }
});
