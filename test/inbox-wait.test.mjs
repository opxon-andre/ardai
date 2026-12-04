import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitForCommand } from '../lib/inbox-wait.mjs';

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-inbox-'));
  const inboxFile = path.join(dir, 'inbox'); const stateFile = path.join(dir, 'state.json');
  fs.writeFileSync(stateFile, '{}');
  const past = new Date(Date.now() - 60_000); fs.utimesSync(stateFile, past, past);
  return { inboxFile, stateFile };
};

test('the answer waits until the runner took the command and saved the state', async () => {
  const { inboxFile, stateFile } = setup();
  const startedAt = Date.now();
  fs.writeFileSync(inboxFile, JSON.stringify({ cmd: 'weekly-limit', id: 'abc' }) + '\n');
  setTimeout(() => fs.rmSync(inboxFile), 120);
  setTimeout(() => fs.writeFileSync(stateFile, '{"x":1}'), 250);
  const t0 = Date.now();
  assert.equal(await waitForCommand({ inboxFile, stateFile, id: 'abc', startedAt, maxMs: 3000 }), true);
  assert.ok(Date.now() - t0 >= 240, 'not before the state was saved');
});

test('a busy runner does not block the answer longer than the limit', async () => {
  const { inboxFile, stateFile } = setup();
  fs.writeFileSync(inboxFile, JSON.stringify({ cmd: 'retry', id: 'zzz' }) + '\n');
  const t0 = Date.now();
  assert.equal(await waitForCommand({ inboxFile, stateFile, id: 'zzz', startedAt: Date.now(), maxMs: 300 }), false);
  assert.ok(Date.now() - t0 < 1000);
});

test('other commands in the inbox do not hold the answer', async () => {
  const { inboxFile, stateFile } = setup();
  fs.writeFileSync(inboxFile, JSON.stringify({ cmd: 'x', id: 'other' }) + '\n');
  fs.utimesSync(stateFile, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  assert.equal(await waitForCommand({ inboxFile, stateFile, id: 'mine', startedAt: Date.now(), maxMs: 500 }), true);
});
