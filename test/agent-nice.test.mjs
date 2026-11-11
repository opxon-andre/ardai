import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentNice, lowerPriority, DEFAULT_AGENT_NICE } from '../lib/platform.mjs';
import { AgentRun } from '../lib/agents.mjs';

test('agent nice value: default 10, 0 disables, invalid values are rejected', () => {
  assert.equal(DEFAULT_AGENT_NICE, 10);
  assert.equal(agentNice({}), 10);
  assert.equal(agentNice({ ARDAI_AGENT_NICE: '' }), 10, 'empty compose placeholder');
  assert.equal(agentNice({ ARDAI_AGENT_NICE: '0' }), 0);
  assert.equal(agentNice({ ARDAI_AGENT_NICE: '19' }), 19);
  for (const bad of ['20', '-5', 'high', '1.5', '10 ']) {
    if (bad === '10 ') { assert.equal(agentNice({ ARDAI_AGENT_NICE: bad }), 10, 'whitespace is trimmed'); continue; }
    assert.throws(() => agentNice({ ARDAI_AGENT_NICE: bad }), /ARDAI_AGENT_NICE/, bad);
  }
});

test('lowering priority is best effort and never touches invalid or special pids', () => {
  const calls = [];
  const set = (pid, nice) => calls.push([pid, nice]);
  assert.equal(lowerPriority(1234, 10, { setPriority: set }), true);
  assert.deepEqual(calls, [[1234, 10]]);
  for (const [pid, nice] of [[1234, 0], [0, 10], [1, 10], [-1, 10], [NaN, 10]]) assert.equal(lowerPriority(pid, nice, { setPriority: set }), false);
  assert.equal(calls.length, 1, 'nothing else was attempted');
  assert.equal(lowerPriority(4321, 10, { setPriority: () => { throw new Error('EPERM'); } }), false, 'a refusal is not an error');
});

// A stand-in agent that reports its own priority once the orchestrator has lowered it.
function runWith(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nice-'));
  const script = path.join(dir, 'agent.mjs');
  fs.writeFileSync(script, `import os from 'node:os';
const deadline = Date.now() + 2500;
while (os.getPriority() === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
console.log(JSON.stringify({ type: 'priority', value: os.getPriority() }));`);
  const saved = process.env.ARDAI_AGENT_NICE;
  if (env === undefined) delete process.env.ARDAI_AGENT_NICE; else process.env.ARDAI_AGENT_NICE = env;
  const logFile = path.join(dir, 'log.jsonl');
  const run = new AgentRun({ name: 'claude', agentCfg: { kind: 'claude', command: process.execPath, args: [script] }, cwd: dir, prompt: '', logFile, maxRunMinutes: 1 });
  return run.start().then(() => {
    if (saved === undefined) delete process.env.ARDAI_AGENT_NICE; else process.env.ARDAI_AGENT_NICE = saved;
    const value = JSON.parse(fs.readFileSync(logFile, 'utf8').trim().split('\n').at(-1)).value;
    fs.rmSync(dir, { recursive: true, force: true });
    return value;
  });
}

test('a started agent process really runs at the lowered priority (default), and ARDAI_AGENT_NICE=0 leaves it alone', async () => {
  assert.equal(await runWith(undefined), 10, 'default: nice 10 (Windows: below-normal class)');
  assert.equal(await runWith('15') >= 10, true, 'a larger value never ranks higher than the default');
  assert.equal(await runWith('0'), 0, 'disabled');
});
