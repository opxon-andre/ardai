import test from 'node:test';
import assert from 'node:assert/strict';
import { adfToText, extractAcceptanceCriteria, extractDomains, importViaRest } from '../lib/jira-import.mjs';

const para = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
const list = (...items) => ({ type: 'bulletList', content: items.map((t) => ({ type: 'listItem', content: [para(t)] })) });
const issue = (key, fields = {}) => ({ key, fields: { summary: `T ${key}`, labels: [], status: { name: 'To Do', statusCategory: { key: 'new' } }, issuetype: { name: 'Task' }, ...fields } });

test('adfToText und Akzeptanzkriterien', () => {
  const doc = { type: 'doc', content: [para('Ziel'), para('Acceptance Criteria'), list('Erstes', 'Zweites'), para('Hinweis:')] };
  const text = adfToText(doc);
  assert.match(text, /^Ziel\n/);
  assert.deepEqual(extractAcceptanceCriteria(text), ['Erstes', 'Zweites']);
  assert.deepEqual(extractAcceptanceCriteria('nichts'), []);
});

test('extractDomains findet nur vorhandene Repo-Pfade', () => {
  assert.deepEqual(extractDomains('Ändere `lib/budget.mjs` und lib/ sowie https://example.com/a/b und nicht/da/', process.cwd()), ['lib/budget.mjs', 'lib/']);
});

test('REST-Import: Subtasks als Aufgaben, Epic, Größe, Abhängigkeit, erledigte übersprungen', async () => {
  const data = {
    'key in ("EP-1")': [issue('EP-1', { issuetype: { name: 'Epic' } })],
    'parent in ("EP-1")': [issue('F-1', { parent: { key: 'EP-1' } }), issue('F-2', { parent: { key: 'EP-1' }, size: { value: 'XL' }, customfield_9: { value: 'S' }, labels: ['docker'] })],
    'parent in ("F-1","F-2")': [
      issue('S-1', { parent: { key: 'F-1' }, customfield_9: { value: 'S' }, description: { type: 'doc', content: [para('Ändere lib/budget.mjs')] },
        issuelinks: [{ type: { inward: 'is blocked by' }, inwardIssue: { key: 'S-2', fields: { status: { name: 'To Do', statusCategory: { key: 'new' } } } } }] }),
      issue('S-2', { parent: { key: 'F-1' } }),
      issue('S-3', { parent: { key: 'F-1' }, status: { name: 'Done', statusCategory: { key: 'done' } } }),
    ],
    'parent in ("S-1","S-2","S-3")': [],
  };
  const calls = [];
  const client = { async request(method, url, body) {
    calls.push(url);
    if (url === '/rest/api/3/field') return [{ id: 'customfield_9', name: 'Size' }];
    return { issues: data[body.jql] || [] };
  } };
  const items = await importViaRest(client, { keys: ['EP-1'], repoRoot: process.cwd(), config: {} });
  assert.deepEqual(items.map((i) => i.id).sort(), ['F-2', 'S-1', 'S-2']);
  const s1 = items.find((i) => i.id === 'S-1');
  assert.equal(s1.epic, 'EP-1');
  assert.equal(s1.size, 'S');
  assert.equal(s1.jiraSize, 'S');
  assert.deepEqual(s1.dependsOn, ['S-2']);
  assert.deepEqual(s1.domain, ['lib/budget.mjs']);
  const f2 = items.find((i) => i.id === 'F-2');
  assert.deepEqual(f2.resources, ['docker']);
  assert.equal(items.find((i) => i.id === 'S-2').size, 'M');
});

test('REST-Import: unbekannter Key ist ein Fehler', async () => {
  const client = { async request(m, url) { return url === '/rest/api/3/field' ? [] : { issues: [] }; } };
  await assert.rejects(importViaRest(client, { keys: ['X-1'] }), /nicht gefunden: X-1/);
});

test('applyDomainRules ergänzt vorhandene Testverzeichnisse des Moduls', async () => {
  const { applyDomainRules } = await import('../lib/jira-import.mjs');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-'));
  try {
    fs.mkdirSync(path.join(root, 'testing/Backend/Epg'), { recursive: true });
    const rules = [{ match: '^src/Backend/([^/]+)/', add: ['testing/Backend/$1/', 'testing/Backend/$1/'] }];
    assert.deepEqual(applyDomainRules(['src/Backend/Epg/Api/', 'docs/'], rules, root), ['src/Backend/Epg/Api/', 'docs/', 'testing/Backend/Epg/']);
    assert.deepEqual(applyDomainRules(['src/Backend/Zzz/'], rules, root), ['src/Backend/Zzz/'], 'fehlende Pfade werden nicht ergänzt');
    assert.deepEqual(applyDomainRules(['a/'], [{ match: '(' }, null].filter(Boolean), root), ['a/'], 'ungültige Regel wird ignoriert');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Bereichsableitung: nur vorhandene, repo-relative, unkritische Pfade; Prompt nennt Tickets und Ausgabedatei', async () => {
  const { sanitizeDerivedDomains } = await import('../lib/jira-import.mjs');
  const { domainPrompt } = await import('../lib/prompts.mjs');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'derive-'));
  try {
    fs.mkdirSync(path.join(root, 'src/a'), { recursive: true });
    fs.mkdirSync(path.join(root, 'secrets'), { recursive: true });
    const raw = { 'T-1': ['src/a/', './src/a/', 'src/zzz/', '../x', '/abs', 'secrets/'], 'T-2': 'kein array', 'T-3': [] };
    assert.deepEqual(sanitizeDerivedDomains(raw, ['T-1', 'T-2', 'T-3', 'T-4'], root), { 'T-1': ['src/a/'] });
    assert.deepEqual(sanitizeDerivedDomains(null, ['T-1'], root), {});
    assert.deepEqual(sanitizeDerivedDomains([], ['T-1'], root), {});
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  const prompt = domainPrompt([{ id: 'T-1', title: 'Titel', description: 'Beschr', acceptanceCriteria: ['AC1'] }], 'out.json', { exampleDomains: ['src/x/'] });
  assert.match(prompt, /### T-1 – Titel\nBeschr\n- AC1/);
  assert.match(prompt, /out\.json/);
  assert.match(prompt, /src\/x\//);
});

test('Dateinamen im Text werden ohne Agent zu Arbeitsbereichen; mehrdeutige Namen bleiben außen vor', async () => {
  const { resolveFileNames, mapIssues } = await import('../lib/jira-import.mjs');
  const files = ['Backend/Streamer/src/v3Channels.js', 'Frontend/SPA-Frontend/src/api/channelsApi.ts', 'a/index.js', 'b/index.js', 'c/foo.json'];
  assert.deepEqual(resolveFileNames('SPA sendet (channelsApi.ts), v3Channels.js; index.js; foo.json', files).sort(), ['Backend/Streamer/src/', 'Frontend/SPA-Frontend/src/api/', 'c/']);
  assert.deepEqual(resolveFileNames('foo.jsx kennt niemand', files), [], 'Endung wird nicht abgeschnitten');
  assert.deepEqual(resolveFileNames('channelsApi.ts', []), []);
  const adfDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fehler in v3Channels.js' }] }] };
  const issue = { key: 'T-1', fields: { summary: 's', labels: [], status: { name: 'To Do', statusCategory: { key: 'new' } }, issuetype: { name: 'Task' }, description: adfDoc } };
  const [item] = mapIssues({ all: new Map([['T-1', issue]]), children: new Map(), sizeField: null, repoFiles: files, config: {} });
  assert.deepEqual(item.domain, ['Backend/Streamer/src/']);
});
