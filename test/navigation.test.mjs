import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReportHtml } from '../lib/report.mjs';
import { buildHelpHtml } from '../lib/help.mjs';
import { buildRequirementsHtml } from '../lib/requirements-ui.mjs';
import { buildInstancesHtml } from '../lib/instances-ui.mjs';
import { buildSettingsHtml } from '../lib/settings-ui.mjs';
import { buildChatHtml } from '../lib/chat-ui.mjs';
import { buildAgentsHtml } from '../lib/agents-ui.mjs';
import { buildCloudHtml, buildCenterHtml } from '../lib/cloud/ui.mjs';
import { makeT } from '../lib/i18n.mjs';

test('all pages share authenticated navigation with exactly one active page and the same project context', () => {
  const token = 'token&<unsafe>', project = { id: 'one', name: 'Project <one>', root: '/repos/one & two' };
  const options = { token, projectName: project.name, projectRoot: project.root };
  const pages = [
    ['./', buildReportHtml({}, { currentProject: project, projects: [project], ui: { token, t: makeT('de') } })],
    ['requirements', buildRequirementsHtml(options)],
    ['settings', buildSettingsHtml(options)],
    ['chat', buildChatHtml(options)],
    ['agents', buildAgentsHtml(options)],
    ['cloud', buildCloudHtml(options)],
    ['instances', buildInstancesHtml(options)],
    ['help', buildHelpHtml(options)],
  ];
  for (const [activePath, html] of pages) {
    const navs = [...html.matchAll(/<nav class="site-nav"[^>]*>([\s\S]*?)<\/nav>/g)];
    assert.equal(navs.length, 1, activePath);
    const nav = navs[0][1];
    assert.equal((nav.match(/aria-current="page"/g) || []).length, 1);
    for (const path of ['./', 'requirements', 'cloud', 'settings', 'help']) {
      assert.ok(nav.includes(`href="${path}?t=${encodeURIComponent(token)}"`));
    }
    // Unterseiten von "Einstellungen" teilen sich den Hauptreiter und haben einen eigenen Unterpunkt.
    const main = ['instances', 'agents'].includes(activePath) ? 'settings' : activePath;
    assert.ok(nav.includes(`href="${main}?t=${encodeURIComponent(token)}" aria-current="page"`));
    if (main === 'settings') {
      const start = html.indexOf('<nav class="sub-nav"');
      assert.ok(start > 0, activePath);
      const sub = html.slice(start, html.indexOf('</nav>', start));
      assert.ok(sub.includes(`href="${activePath}?t=${encodeURIComponent(token)}" aria-current="page"`));
      assert.ok(sub.includes('href="instances?t='));
    }
    assert.match(html, /Project &lt;one&gt;/);
    assert.match(html, /\/repos\/one &amp; two/);
    const header = html.match(/<header class="page-head">([\s\S]*?)<\/header>/)[1];
    assert.doesNotMatch(header, /href="requirements/);
  }
});
