import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildRequirementsHtml } from '../lib/requirements-ui.mjs';

const scripts = (html) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

test('requirements page: inline scripts compile and the token cannot break out of the page', () => {
  const token = 'abc</script><img src=x onerror=alert(1)>';
  const html = buildRequirementsHtml({ token, brand: { name: 'ardai' }, projectName: '<b>proj</b>' });
  for (const code of scripts(html)) assert.doesNotThrow(() => new vm.Script(code));
  assert.equal(scripts(html).length, 2, 'the token must not close the script element early');
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<b>proj<\/b>/);
  assert.match(html, /href="\.\/\?t=abc%3C%2Fscript%3E/);
});

test('requirements page: dynamic content is only inserted as text', () => {
  const html = buildRequirementsHtml({ token: 'tok', brand: { name: 'ardai' } });
  const script = scripts(html)[1];
  assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|document\.write/);
  for (const id of ['list', 'bundles', 'msgs', 'ticket', 'actions', 'props', 'text', 'send', 'idea']) assert.match(html, new RegExp(`id="${id}"`));
});
