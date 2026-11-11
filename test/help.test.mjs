import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHelpHtml } from '../lib/help.mjs';
import { buildReportHtml } from '../lib/report.mjs';
import { makeT } from '../lib/i18n.mjs';
import { startServer } from '../lib/server.mjs';

test('help is a standalone page with project registration, agent and usage guidance', () => {
  const html = buildHelpHtml({ token: 'token', projectName: 'Project <one>' });
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /ardai projects add/);
  assert.match(html, /nicht automatisch/);
  assert.match(html, /laufende Aufgabe/);
  assert.match(html, /Reset setzt alle vier/);
  assert.match(html, /1 Jahr/);
  assert.match(html, /href="\.\/\?t=token"/);
  assert.match(html, /Project &lt;one&gt;/);
  assert.doesNotMatch(html, /<dialog|<script|http-equiv="refresh"/);
});

test('help explains working with several instances (German only for now)', () => {
  const html = buildHelpHtml({ token: 'token' });
  assert.match(html, /href="#instances"/);
  assert.match(html, /Mehrere Instanzen: Arbeit verschieben/);
  for (const needle of ['ARDAI_INSTANCE_ID', 'ardai.instances.json', 'Token setzen', 'Übergeben, sobald möglich', 'Jetzt holen', 'Laufende Aufgaben beenden und sofort übertragen', 'Auf laufende Aufgaben warten', 'http://server.lan:4711', 'ardai transfer pull', 'mcp-access.log', 'Container und Direktbetrieb (Node) zusammen', 'ARDAI_UI_ALLOWED_HOSTS', 'secrets/home/.ardai']) {
    assert.ok(html.includes(needle), needle);
  }
  assert.doesNotMatch(buildHelpHtml({ token: 'token', language: 'en' }), /Mehrere Instanzen/);
});

test('help respects language and branding and the dashboard links to it in a new tab', () => {
  const brand = { name: 'My <app>', cli: 'my-ardai' };
  const html = buildHelpHtml({ token: 'a&b', brand, language: 'en' });
  assert.match(html, /<html lang="en">/);
  assert.match(html, /My &lt;app&gt; – Help/);
  assert.match(html, /my-ardai projects add/);
  assert.match(html, /aria-label="Main navigation"/);
  assert.match(html, /href="\.\/\?t=a%26b"/);
  const page = buildReportHtml({}, { ui: { token: 'secret', t: makeT('de') } });
  assert.match(page, /<header class="page-head">.*<a class="help-button" href="help\?t=secret" target="_blank" rel="noopener" aria-label="Hilfe/s);
  assert.match(page, /<span aria-hidden="true">\?<\/span>/);
});

test('help route requires authentication and preserves access on the return link', async (t) => {
  const ui = await startServer({ port: 47577, t: makeT('de'), page: () => 'dashboard', fragment: () => 'fragment',
    help: (token) => buildHelpHtml({ token }), onAction: () => 'ok' });
  t.after(() => { ui.server.closeAllConnections(); ui.server.close(); });
  assert.equal((await fetch(new URL('/help', ui.url))).status, 403);
  assert.equal((await fetch(new URL('/help?t=wrong', ui.url))).status, 403);
  const response = await fetch(new URL(`/help?t=${ui.token}`, ui.url));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  const html = await response.text();
  const back = html.match(/<a href="(\.\/\?t=[^"]+)"/)[1];
  assert.equal(await fetch(new URL(back, new URL('/help', ui.url))).then((r) => r.text()), 'dashboard');
});
