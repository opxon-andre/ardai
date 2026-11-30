import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Git } from '../lib/git.mjs';
import { runWorktreeSetup, setupFingerprint } from '../lib/worktree-setup.mjs';
import { readLocalLayer } from '../lib/project.mjs';
import { writeLocalLayer } from '../lib/project-setup.mjs';

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-setup-'));
  spawnSync('git', ['init', '-q', dir]);
  return { dir, git: new Git(dir, { remote: 'origin', worktreeRoot: '.' }) };
}
const touch = process.platform === 'win32' ? 'echo x>> ran.txt' : 'echo x >> ran.txt';

test('setup command runs once per command and lock file, not on every start', async () => {
  const { dir, git } = repo();
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"v":1}');
  const first = await runWorktreeSetup({ git, wt: dir, command: touch });
  assert.equal(first.ran, true); assert.equal(first.ok, true);
  assert.equal((await runWorktreeSetup({ git, wt: dir, command: touch })).ran, false, 'unchanged: skipped');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"v":2}');
  assert.equal((await runWorktreeSetup({ git, wt: dir, command: touch })).ran, true, 'lock file changed: runs again');
  assert.equal(fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8').trim().split(/\r?\n/).length, 2);
  assert.notEqual(setupFingerprint(dir, 'a'), setupFingerprint(dir, 'b'));
});

test('a failing setup command is reported, leaves no marker and runs again next time', async () => {
  const { dir, git } = repo();
  const bad = await runWorktreeSetup({ git, wt: dir, command: 'node -e "process.exit(3)"' });
  assert.equal(bad.ran, true); assert.equal(bad.ok, false); assert.ok(bad.error);
  assert.equal((await runWorktreeSetup({ git, wt: dir, command: 'node -e "process.exit(3)"' })).ran, true);
  assert.equal((await runWorktreeSetup({ git, wt: dir, command: '' })).ran, false);
});

test('setup.command lives only in the local project file and is validated', () => {
  const { dir } = repo();
  writeLocalLayer(dir, { setup: { command: 'npm ci' } });
  assert.deepEqual(readLocalLayer(dir).setup, { command: 'npm ci' });
  fs.writeFileSync(path.join(dir, '.ardai.local.json'), JSON.stringify({ setup: { command: 'a\nb' } }));
  assert.equal(readLocalLayer(dir).setup, undefined, 'multi-line commands are ignored');
  writeLocalLayer(dir, { setup: { command: 'npm ci' } }); writeLocalLayer(dir, { setup: { command: null } });
  assert.equal(readLocalLayer(dir).setup, undefined);
});
