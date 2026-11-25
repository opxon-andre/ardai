import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Git } from '../lib/git.mjs';
import { restoreFromCheckpoint, applyCenterHandoff, saveHandoff, loadHandoff, dropHandoff } from '../lib/cloud/recovery.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-rec-'));
const run = (cwd, ...a) => { const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, `${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };

// Zwei Worker teilen sich ein Remote: A arbeitet, sein Checkpoint geht ans Remote, B übernimmt.
function setup() {
  const base = tmp(); const remote = path.join(base, 'origin.git');
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  const seed = path.join(base, 'seed'); spawnSync('git', ['clone', '-q', remote, seed]);
  fs.writeFileSync(path.join(seed, 'a.txt'), 'basis\n'); run(seed, 'add', '-A'); run(seed, 'commit', '-q', '-m', 'basis'); run(seed, 'push', '-q', 'origin', 'HEAD:main');
  const clone = (name) => { const dir = path.join(base, name); spawnSync('git', ['clone', '-q', remote, dir]); return dir; };
  return { base, remote, clone };
}

test('takeover: uncommitted work and unpushed commits of the previous worker come back from the checkpoint', () => {
  const { clone } = setup();
  const A = clone('A'); const cfg = { remote: 'origin', worktreeRoot: '.', pushCheckpoints: true };
  const gitA = new Git(A, cfg);
  run(A, 'switch', '-q', '-c', 'task/T-1'); fs.writeFileSync(path.join(A, 'b.txt'), 'gepusht\n'); run(A, 'add', '-A'); run(A, 'commit', '-q', '-m', 'C1'); run(A, 'push', '-q', '-u', 'origin', 'task/T-1');
  fs.writeFileSync(path.join(A, 'c.txt'), 'nur lokal committet\n'); run(A, 'add', '-A'); run(A, 'commit', '-q', '-m', 'C2 lokal');
  fs.writeFileSync(path.join(A, 'd.txt'), 'nicht committet\n'); fs.rmSync(path.join(A, 'a.txt'));
  assert.ok(gitA.checkpoint(A, 'T-1'), 'checkpoint created and pushed');
  const B = clone('B'); const gitB = new Git(B, { ...cfg });
  run(B, 'fetch', '-q', 'origin'); run(B, 'switch', '-q', '-c', 'task/T-1', '--track', 'origin/task/T-1');
  assert.equal(fs.existsSync(path.join(B, 'c.txt')), false);
  const r = restoreFromCheckpoint({ git: gitB, wt: B, taskId: 'T-1' });
  assert.equal(r.restored, true); assert.equal(r.advanced, true);
  const text = (f) => fs.readFileSync(path.join(B, f), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(text('c.txt'), 'nur lokal committet\n');
  assert.equal(text('d.txt'), 'nicht committet\n');
  assert.equal(fs.existsSync(path.join(B, 'a.txt')), false, 'a deleted file stays deleted');
  assert.match(run(B, 'status', '--porcelain'), /d\.txt/, 'the restored changes are left uncommitted');
  assert.equal(run(B, 'log', '-1', '--format=%s'), 'C2 lokal');
});

test('takeover: no checkpoint, dirty tree or diverged branch change nothing', () => {
  const { clone } = setup();
  const B = clone('B'); const gitB = new Git(B, { remote: 'origin', worktreeRoot: '.' });
  run(B, 'switch', '-q', '-c', 'task/T-2');
  assert.equal(restoreFromCheckpoint({ git: gitB, wt: B, taskId: 'T-2' }).restored, false);
  const A = clone('A'); const gitA = new Git(A, { remote: 'origin', worktreeRoot: '.', pushCheckpoints: true });
  run(A, 'switch', '-q', '-c', 'task/T-3'); fs.writeFileSync(path.join(A, 'x.txt'), 'x'); gitA.checkpoint(A, 'T-3');
  run(B, 'switch', '-q', '-c', 'task/T-3'); fs.writeFileSync(path.join(B, 'y.txt'), 'y'); run(B, 'add', '-A'); run(B, 'commit', '-q', '-m', 'eigener Commit');
  const diverged = restoreFromCheckpoint({ git: gitB, wt: B, taskId: 'T-3' });
  assert.equal(diverged.restored, false); assert.match(diverged.reason, /auseinandergelaufen/);
  run(B, 'switch', '-q', 'task/T-2');
  fs.writeFileSync(path.join(B, 'schmutz.txt'), 'z');
  const dirty = restoreFromCheckpoint({ git: gitB, wt: B, taskId: 'T-3' });
  assert.equal(dirty.restored, false);
});

test('center handoff replaces the branch handoff only when its commit is part of the branch', () => {
  const { clone } = setup();
  const B = clone('B'); const gitB = new Git(B, { remote: 'origin', worktreeRoot: '.' });
  run(B, 'switch', '-q', '-c', 'task/T-1');
  const head = run(B, 'rev-parse', 'HEAD');
  const file = path.join(B, '.handoff', 'T-1.md');
  assert.equal(applyCenterHandoff({ git: gitB, wt: B, taskId: 'T-1', saved: null }).applied, false);
  let r = applyCenterHandoff({ git: gitB, wt: B, taskId: 'T-1', saved: { text: '# T-1\n- neu\n', commit: head } });
  assert.equal(r.applied, true); assert.equal(r.branchHadNone, true); assert.equal(fs.readFileSync(file, 'utf8'), '# T-1\n- neu\n');
  r = applyCenterHandoff({ git: gitB, wt: B, taskId: 'T-1', saved: { text: '# T-1\n- neuer\n', commit: head } });
  assert.equal(r.applied, true); assert.equal(fs.readFileSync(file, 'utf8'), '# T-1\n- neuer\n');
  assert.equal(applyCenterHandoff({ git: gitB, wt: B, taskId: 'T-1', saved: { text: '# T-1\n- neuer\n', commit: head } }).applied, false, 'unchanged');
  r = applyCenterHandoff({ git: gitB, wt: B, taskId: 'T-1', saved: { text: 'fremd', commit: 'deadbeefdeadbeef' } });
  assert.equal(r.applied, false); assert.match(r.reason, /steckt nicht im Branch/); assert.equal(fs.readFileSync(file, 'utf8'), '# T-1\n- neuer\n');
});

test('handoff copies for takeover are stored per ticket and dropped again', () => {
  const dir = tmp();
  assert.equal(loadHandoff(dir, 'T-1'), null);
  saveHandoff(dir, 'T-1', { text: 'x', commit: 'abc1234', branch: 'task/T-1' });
  assert.equal(loadHandoff(dir, 'T-1').text, 'x');
  dropHandoff(dir, 'T-1'); assert.equal(loadHandoff(dir, 'T-1'), null);
});
