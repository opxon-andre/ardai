import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { USAGE_SCRIPT, USAGE_MODAL } from '../lib/usage-ui.mjs';
import { buildReportHtml } from '../lib/report.mjs';
import { makeT } from '../lib/i18n.mjs';

test('usage modal renders interval series and totals, switches ranges, refreshes and resets a family', async () => {
  const chart = { innerHTML: '', setAttribute() {} }, info = {}, totals = {}, toast = {}, ranges = [];
  const modal = { open: false,
    querySelector: (selector) => ({ '[data-usage-chart]': chart, '[data-usage-info]': info, '[data-usage-totals]': totals })[selector],
    querySelectorAll: () => ranges, showModal() { this.open = true; }, close() { this.open = false; },
  };
  let click, interval;
  const requests = [];
  const data = { label: '1 Tag', step: 300000, startedAt: 1, from: 1, to: 600000,
    series: [{ name: '<script>codex</script>', total: { input: 35, output: 10, cached: 5, fresh: 30, total: 45 }, points: [[0, 20], [300000, 25]] }] };
  vm.runInNewContext(USAGE_SCRIPT, {
    document: { getElementById: (id) => id === 'usage-modal' ? modal : toast, addEventListener: (type, fn) => { click = fn; } },
    window: { ORCHESTRATOR: { token: 'secret' } }, setInterval: (fn) => { interval = fn; },
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, json: async () => options.method ? { ok: true, message: 'Reset angenommen' } : data };
    },
  });
  const button = (attributes) => ({ disabled: false, hasAttribute: (key) => Object.hasOwn(attributes, key), getAttribute: (key) => attributes[key], closest() { return this; }, setAttribute() {} });
  const press = (b) => click({ target: b });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  press(button({ 'data-usage-details': '' }));
  await settle();
  assert.equal(modal.open, true);
  assert.equal(requests[0].url, 'api/usage?range=day');
  assert.equal(requests[0].options.headers['X-Orchestrator-Token'], 'secret');
  assert.match(chart.innerHTML, /<svg/);
  assert.match(chart.innerHTML, /Tokens \/ 5 Minuten/);
  assert.match(chart.innerHTML, /&lt;script&gt;codex&lt;\/script&gt;/);
  assert.doesNotMatch(chart.innerHTML, /<script>/);
  assert.match(totals.innerHTML, /45/);
  assert.match(info.textContent, /Erfassung seit/);
  for (const range of ['week', 'month', 'six-months', 'year']) {
    press(button({ 'data-usage-range': range })); await settle();
    assert.equal(requests.at(-1).url, `api/usage?range=${range}`);
  }
  interval(); await settle();
  assert.equal(requests.at(-1).url, 'api/usage?range=year');
  const reset = button({ 'data-usage-reset': 'codex' });
  press(reset); assert.equal(reset.disabled, true); await settle();
  assert.equal(requests.at(-1).url, 'api/usage-reset');
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), { family: 'codex' });
  assert.equal(reset.disabled, false);
  assert.equal(toast.textContent, 'Reset angenommen');
  press(button({ 'data-usage-close': '' }));
  const count = requests.length; interval(); await settle();
  assert.equal(modal.open, false); assert.equal(requests.length, count);
});

test('live report provides family-specific controls, reset timestamp and a persistent accessible dialog', () => {
  const html = buildReportHtml({}, { currentProject: { id: 'one', name: 'Project <one>', root: '/repo/one' },
    projects: [{ id: 'one', name: 'Project <one>' }, { id: 'two', name: 'Other' }],
    agents: { codex: { kind: 'codex' }, codex2: { kind: 'codex' }, claude: { kind: 'claude' } },
    agentUsage: { codex: { input: 0, output: 0, cached: 0, fresh: 0, final: true, since: Date.now(), reset: true } },
    ui: { token: 'test', t: makeT('de') },
  });
  assert.equal((html.match(/data-usage-reset="codex"/g) || []).length, 1);
  assert.equal((html.match(/data-usage-reset="claude"/g) || []).length, 1);
  assert.match(html, /seit Reset/);
  assert.match(html, /<\/main>\s*<dialog id="usage-modal" aria-labelledby="usage-title">/);
  assert.match(html, /Project &lt;one&gt;/);
  assert.match(html, /value="one" selected/);
  assert.match(USAGE_MODAL, /data-usage-range="six-months"/);
});
