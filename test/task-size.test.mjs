import test from 'node:test';
import assert from 'node:assert/strict';
import { jiraSizeValue } from '../lib/task-size.mjs';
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
