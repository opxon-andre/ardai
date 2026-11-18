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
