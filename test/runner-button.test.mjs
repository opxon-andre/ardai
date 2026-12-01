import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReportHtml } from '../lib/report.mjs';
import { ACTIONS } from '../lib/server.mjs';

const page = (runnerAlive) => buildReportHtml({ tasks: [], questions: [], agents: {}, testResults: [] }, { ui: { t: (k) => k, token: 'tok', runnerAlive } });

test('without a runner the page offers to start one, with a runner it does not', () => {
  assert.match(page(false), /data-action="runner-start"/);
  assert.doesNotMatch(page(true), /data-action="runner-start"/);
  assert.ok(ACTIONS.includes('runner-start'));
});
