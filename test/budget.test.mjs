import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateTokens, budgetFor, budgetState, rebaseBudget, failureFingerprint, parseVerdict, reviewPrompt } from '../lib/budget.mjs';

const done = (id, size, tokens, at) => ({ id, size, status: 'done', tokensUsed: tokens, history: [{ at }] });
const usageOf = (t) => t.tokensUsed;

test('estimate is the moving average of the latest finished tasks of the same size', () => {
  const tasks = [
    done('A', 'L', 1000, '2026-01-01T00:00:00Z'),
    done('B', 'L', 2000, '2026-01-02T00:00:00Z'),
    done('C', 'L', 3000, '2026-01-03T00:00:00Z'),
    done('D', 'L', 6000, '2026-01-04T00:00:00Z'),
    done('S1', 'S', 10, '2026-01-05T00:00:00Z'),
  ];
  assert.deepEqual(estimateTokens(tasks, usageOf, 'L', { window: 8, minSamples: 3 }), { estimate: 3000, samples: 4, source: 'samples' });
  // window of 3 drops the oldest task
  assert.deepEqual(estimateTokens(tasks, usageOf, 'L', { window: 3, minSamples: 3 }), { estimate: 3667, samples: 3, source: 'samples' });
});

test('no estimate (and therefore no limit) below the minimum number of samples', () => {
  const tasks = [done('A', 'M', 100, '2026-01-01T00:00:00Z'), done('B', 'M', 200, '2026-01-02T00:00:00Z')];
  assert.deepEqual(estimateTokens(tasks, usageOf, 'M', { minSamples: 3, limits: {} }), { estimate: null, samples: 2 });
  const budget = budgetFor(null, 2);
  assert.equal(budgetState(budget, 1e12), 'ok');
});

test('unfinished tasks and tasks without usage do not count', () => {
  const tasks = [
    done('A', 'L', 1000, '2026-01-01T00:00:00Z'),
    { id: 'R', size: 'L', status: 'running', tokensUsed: 9e9 },
    done('Z', 'L', 0, '2026-01-02T00:00:00Z'),
    done('B', 'L', 3000, '2026-01-03T00:00:00Z'),
    done('C', 'L', 2000, '2026-01-04T00:00:00Z'),
  ];
  assert.deepEqual(estimateTokens(tasks, usageOf, 'L'), { estimate: 2000, samples: 3, source: 'samples' });
});

test('estimate is raised by 1.5, hard limit is twice the raised estimate, grace slightly above', () => {
  const budget = budgetFor(1000, 5);
  assert.equal(budget.estimate, 1500);
  assert.equal(budget.hardLimit, 3000);
  assert.equal(budget.graceLimit, 3750);
  assert.equal(budgetState(budget, 2999), 'ok');
  assert.equal(budgetState(budget, 3000), 'review');
  const extended = { ...budget, extended: true };
  assert.equal(budgetState(extended, 3749), 'ok');
  assert.equal(budgetState(extended, 3750), 'exceeded');
});

test('after a human decision the budget is rebased: half the estimate on top of the usage', () => {
  const rebased = rebaseBudget({ ...budgetFor(1000, 5), extended: true, reviewedAt: 'x' }, 3000);
  assert.equal(rebased.hardLimit, 3750);
  assert.equal(rebased.graceLimit, 4500);
  assert.equal(rebased.extended, false);
  assert.equal(budgetState(rebased, 3749), 'ok');
  assert.equal(budgetState(rebased, 3750), 'review');
});

test('the same failure on the same branch content has the same fingerprint, digits and spacing are ignored', () => {
  const a = failureFingerprint('Als done gemeldet, aber 1 Test(s) rot:  Gateway-Gesamtsuite 1273 pass', 'tree1');
  const b = failureFingerprint('als done gemeldet, aber 2 test(s) rot: gateway-gesamtsuite 1301 pass', 'tree1');
  assert.equal(a, b);
  assert.notEqual(a, failureFingerprint('als done gemeldet, aber 2 test(s) rot: gateway-gesamtsuite 1301 pass', 'tree2'));
  assert.notEqual(a, failureFingerprint('ein ganz anderer Fehler', 'tree1'));
});

test('verdict parsing only accepts an explicit finishable true', () => {
  assert.deepEqual(parseVerdict('Ergebnis: {"finishable": true, "reason": "nur Schlussprüfung offen"}'), { finishable: true, reason: 'nur Schlussprüfung offen' });
  assert.equal(parseVerdict('{"finishable": "yes"}').finishable, false);
  assert.equal(parseVerdict('kein json').finishable, false);
  assert.equal(parseVerdict(undefined).finishable, false);
});

test('review prompt carries the numbers and the remaining allowance', () => {
  const text = reviewPrompt({ task: { id: 'T-1', title: 'x' }, used: 3000, budget: budgetFor(1000, 3), handoff: 'H', diffStat: 'D', dependents: ['T-2'] });
  assert.match(text, /T-1/);
  assert.match(text, /50 % der Schätzung/);
  assert.match(text, /T-2/);
  assert.match(text, /"finishable"/);
});

test('feste Grenze je Größe: gilt ohne Historie, danach der gleitende Durchschnitt, 0/null/ungültig = keine Grenze', () => {
  const none = [];
  const usageOf = () => 0;
  const hard = (size, options) => { const r = estimateTokens(none, usageOf, size, options); return { source: r.source, hardLimit: Math.round(budgetFor(r.estimate, r.samples).hardLimit / 100) * 100 }; }; // Rundungsrest von wenigen Tokens ignorieren
  assert.deepEqual(hard('S'), { source: 'limit', hardLimit: 1_200_000 });
  assert.deepEqual(hard('M'), { source: 'limit', hardLimit: 3_000_000 });
  assert.deepEqual(hard('L'), { source: 'limit', hardLimit: 5_000_000 });
  assert.deepEqual(hard('L', { limits: { L: 123456 } }), { source: 'limit', hardLimit: 123500 });
  for (const limits of [{ M: 0 }, { M: null }, { M: 'x' }, {}]) assert.deepEqual(estimateTokens(none, usageOf, 'M', { limits }), { estimate: null, samples: 0 });
  // Mit genug Vergleichsaufgaben bestimmt allein der gleitende Durchschnitt die Grenze (kein Deckel durch die feste Grenze).
  const done = (tokens) => ({ status: 'done', size: 'L', doneAt: '2026-01-01', tokens });
  const use = (t) => t.tokens;
  const big = estimateTokens([done(4_000_000), done(4_000_000), done(4_000_000)], use, 'L');
  assert.equal(big.source, 'samples');
  assert.equal(budgetFor(big.estimate, 3).hardLimit, 12_000_000);
  const small = estimateTokens([done(300_000), done(300_000), done(300_000)], use, 'L');
  assert.equal(budgetFor(small.estimate, 3).hardLimit, 900_000);
});

test('restarting with little usage never lowers the budget below the original limit', () => {
  const budget = budgetFor(4_300_000, 8);
  const rebased = rebaseBudget(budget, 5_000);
  assert.equal(rebased.hardLimit, budget.hardLimit, 'hard limit stays at 200 % of the estimate');
  assert.equal(rebased.graceLimit, budget.graceLimit);
  assert.equal(budgetState(rebased, 3_300_000), 'ok');
});
