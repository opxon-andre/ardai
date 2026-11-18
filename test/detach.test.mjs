import test from 'node:test';
import assert from 'node:assert/strict';

test('ownDetachedLog: nur der in der PID-Datei eingetragene Prozess schreibt in <cmd>.log, claimPid übergibt die PID', async () => {
  const { ownDetachedLog, claimPid } = await import('../lib/detach.mjs');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'detach-own-'));
  try {
    assert.equal(ownDetachedLog(dir, 'run'), null, 'ohne PID-Datei: reload.log');
    claimPid(dir, 'run');
    assert.equal(ownDetachedLog(dir, 'run'), path.join(dir, 'run.log'));
    assert.equal(ownDetachedLog(dir, 'run', process.pid + 1), null, 'anderer Prozess');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
