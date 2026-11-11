import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startServer } from '../lib/server.mjs';
import { normalizeBasePath, uiEnvironment } from '../lib/environment.mjs';
import { buildReportHtml } from '../lib/report.mjs';
import { buildHelpHtml } from '../lib/help.mjs';
import { buildRequirementsHtml } from '../lib/requirements-ui.mjs';
import { UI_SCRIPT } from '../lib/ui-assets.mjs';
import { USAGE_SCRIPT } from '../lib/usage-ui.mjs';

const get = (port, path, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path, headers }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject);
});

test('base path is validated and only reported when set', () => {
  assert.equal(normalizeBasePath(''), '');
  assert.equal(normalizeBasePath('/'), '');
  assert.equal(normalizeBasePath('/ardai/'), '/ardai');
  assert.equal(normalizeBasePath('/tools/ardai'), '/tools/ardai');
  for (const bad of ['ardai', '/a b', '/../x', '/a//b', '/a?x=1', 'http://x/y']) assert.throws(() => normalizeBasePath(bad), /ARDAI_BASE_PATH/, bad);
  assert.equal('basePath' in uiEnvironment({}, {}), false);
  assert.equal(uiEnvironment({}, { ARDAI_BASE_PATH: '/ardai' }).basePath, '/ardai');
});

test('server answers under the prefix, without it (proxy strips), and redirects the bare prefix', async () => {
  const ui = await startServer({
    port: 48711, basePath: '/ardai', token: 'tok', t: (k) => k, log() {},
    page: () => 'PAGE', fragment: () => 'FRAGMENT', getData: async () => ({ ok: true }), onAction: async () => 'done',
  });
  try {
    for (const prefix of ['/ardai', '']) {
      assert.equal((await get(ui.port, `${prefix}/?t=tok`)).body, 'PAGE', `page with prefix "${prefix}"`);
      assert.equal((await get(ui.port, `${prefix}/fragment?t=tok`)).body, 'FRAGMENT');
      assert.equal((await get(ui.port, `${prefix}/api/drafts`, { 'x-orchestrator-token': 'tok' })).status, 200);
    }
    const redirect = await get(ui.port, '/ardai?t=tok');
    assert.equal(redirect.status, 308);
    assert.equal(redirect.headers.location, '/ardai/?t=tok');
    assert.equal((await get(ui.port, '/ardai/?t=wrong')).status, 403);
    assert.equal((await get(ui.port, '/ardaix/?t=tok')).status, 404, 'a different prefix is not the base path');
  } finally { await new Promise((r) => ui.server.close(r)); }
});

test('no generated page or script uses an absolute path (they must work under any prefix)', () => {
  const state = { tasks: [], agents: {}, questions: [], testResults: [] };
  const ui = { t: (k) => k, token: 'tok', lazy: true, runnerAlive: false, instance: '1' };
  const pages = {
    dashboard: buildReportHtml(state, { ui, currentProject: { id: 'p', name: 'P', root: '/r' }, projects: [{ id: 'p', name: 'P', root: '/r' }], mainAhead: { base: 'origin/main', count: 1, commits: [{ sha: 'a', subject: 'x' }] } }),
    help: buildHelpHtml({ token: 'tok', projectName: 'P' }),
    requirements: buildRequirementsHtml({ token: 'tok', brand: { name: 'ardai' }, projectName: 'P' }),
    uiScript: UI_SCRIPT,
    usageScript: USAGE_SCRIPT,
  };
  for (const [name, text] of Object.entries(pages)) {
    assert.doesNotMatch(text, /(?:href|src|action)="\/(?!\/)/, `${name}: absolute attribute URL`);
    assert.doesNotMatch(text, /fetch\(\s*['"`]\//, `${name}: absolute fetch`);
    assert.doesNotMatch(text, /\bapi\(\s*['"`]\//, `${name}: absolute api call`);
    assert.doesNotMatch(text, /location\.(?:href|assign)\s*=?\(?\s*['"`]\//, `${name}: absolute navigation`);
  }
});
