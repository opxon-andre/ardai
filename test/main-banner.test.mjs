import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReportHtml } from '../lib/report.mjs';

const state = { tasks: [], agents: {}, questions: [], testResults: [] };
const ui = { t: (k) => k, token: 'tok', lazy: true, runnerAlive: false, instance: '1' };
const html = (extra) => buildReportHtml(state, { ui, ...extra });

test('banner lists commits that main has and integration lacks, with a confirmed merge button', () => {
  const out = html({ mainAhead: { base: 'origin/main', count: 7, commits: Array.from({ length: 7 }, (_, i) => ({ sha: `abc${i}`, subject: i === 0 ? '<b>Hotfix</b>' : `Fix ${i}` })) } });
  assert.match(out, /liegen 7 Commits/);
  assert.match(out, /data-action="merge-main"[^>]*data-confirm=/);
  assert.match(out, /&lt;b&gt;Hotfix&lt;\/b&gt;/, 'commit subjects are escaped');
  assert.match(out, /… \+2/);
});

test('no banner without news; a failed merge stays visible', () => {
  assert.doesNotMatch(html({ mainAhead: { base: 'origin/main', count: 0, commits: [] } }), /merge-main/);
  assert.doesNotMatch(html({}), /class="notice"/);
  const failed = html({ mainMerge: { ok: false, kind: 'conflict', files: ['a.txt'] } });
  assert.match(failed, /Konflikt in a\.txt/);
  assert.doesNotMatch(failed, /data-action="merge-main"/);
});

test('static reports (no UI) never show the banner', () => {
  assert.doesNotMatch(buildReportHtml(state, { mainAhead: { base: 'origin/main', count: 3, commits: [] } }), /merge-main/);
});
