import test from 'node:test';
import assert from 'node:assert/strict';
import { jiraSizeValue, schedulerSizeFromJira } from '../lib/task-size.mjs';
import { importPrompt } from '../lib/prompts.mjs';

test('Jira Size preserves field values and handles missing or empty fields', () => {
  for (const value of [undefined, null, '', '  ', {}, [], { value: '' }]) assert.equal(jiraSizeValue(value), null);
  assert.equal(jiraSizeValue(' XL '), 'XL');
  assert.equal(jiraSizeValue({ value: 'M' }), 'M');
  assert.equal(jiraSizeValue({ name: 'Large' }), 'Large');
  assert.equal(jiraSizeValue(0), '0');
});

test('Jira import explicitly requests the Size field independently of its estimate', () => {
  const prompt = importPrompt({ keys: ['TASK-1'] }, 'out.json');
  assert.match(prompt, /"jiraSize": Originalwert des Jira-Felds/);
  assert.match(prompt, /Fehlt das Feld oder ist es leer: null/);
  assert.match(prompt, /Nicht schätzen/);
});

test('Jira Size maps to the scheduler size and ignores unmappable values', () => {
  for (const [v, e] of [['S', 'S'], ['xs', 'S'], [{ value: 'M' }, 'M'], ['Medium', 'M'], ['L', 'L'], ['XL', 'L'], [{ name: 'Large' }, 'L'], ['Groß', 'L']]) assert.equal(schedulerSizeFromJira(v), e);
  for (const v of [null, '', '5', 3, 'foo']) assert.equal(schedulerSizeFromJira(v), null);
});

test('Task prompt lists shared areas separately from the work area', async () => {
  const { taskPrompt } = await import('../lib/prompts.mjs');
  const task = { id: 'T-1', title: 'x', branch: 'task/T-1', domain: ['src/a/'], acceptanceCriteria: [] };
  const withShared = taskPrompt({ task, agent: 'codex', otherTasks: [], answers: [], softDomains: ['docs/', 'tests/'] });
  assert.match(withShared, /Gemeinsame Bereiche[^\n]*:\n- docs\/\n- tests\//);
  assert.ok(withShared.indexOf('Dein Arbeitsbereich') < withShared.indexOf('Gemeinsame Bereiche'));
  assert.doesNotMatch(taskPrompt({ task, agent: 'codex', otherTasks: [], answers: [] }), /Gemeinsame Bereiche/);
});
