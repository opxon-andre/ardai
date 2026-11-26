import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanOptions, attachDecision, failedDecision, budgetDecision, foreignTestsDecision } from '../lib/decision.mjs';
import { buildReportHtml } from '../lib/report.mjs';

test('options are cleaned, limited and the recommendation must match a label', () => {
  const q = attachDecision({ id: 'Q1', question: 'Welche Bibliothek?', options: [{ label: 'A', answer: 'Nimm A', consequence: 'schnell' }, { label: 'B' }, { label: '' }, 'C', 'D', 'E'], recommendation: 'B' });
  assert.equal(q.options.length, 4);
  assert.equal(q.options[1].answer, 'B', 'answer defaults to the label');
  assert.equal(q.triage.kind, 'b'); assert.equal(q.triage.recommendation, 'B'); assert.equal(q.triage.model, 'Agent');
  assert.equal(attachDecision({ question: 'x', options: [{ label: 'A' }], recommendation: 'Z' }).triage.recommendation, null);
  assert.equal(attachDecision({ question: 'x' }).triage, undefined, 'no options, no decision block');
  assert.deepEqual(cleanOptions('nonsense'), []);
});

test('questions asked by ardai itself carry self-contained text and options', () => {
  const task = { id: 'T-1', title: 'Titel' };
  const f = failedDecision({ task, failures: 3, unchanged: true, reason: 'Test rot', cli: 'ardai' });
  assert.match(f.question, /T-1/); assert.match(f.context, /Test rot/); assert.equal(f.recommendation, undefined);
  assert.ok(f.options[0].consequence);
  const b = budgetDecision({ task, usedText: '1M', estimateText: '500k', limitText: '800k', why: 'Warum.', dependents: ['T-2'], cli: 'ardai' });
  assert.match(b.context, /T-2/); assert.equal(b.recommendation, 'Mit Zusatzbudget weiter');
  const x = foreignTestsDecision({ task, count: 2 });
  assert.equal(x.options.find((o) => o.label === 'Ignorieren').command, 'ack');
});

test('report shows the prepared options as buttons with consequence', () => {
  const q = attachDecision({ id: 'Q1', taskId: 'T-1', agent: 'claude', blocking: true, answer: null, question: 'Welche Bibliothek?', context: 'Zwei passen.', options: [{ label: 'A', answer: 'Nimm A', consequence: 'schnell' }], recommendation: 'A' });
  const html = buildReportHtml({ tasks: [{ id: 'T-1', title: 'x', status: 'needs-human' }], questions: [q], agents: {}, testResults: [] }, { ui: { t: (k) => k } });
  assert.match(html, /data-action="triage-accept"[^>]*data-option="0"[^>]*>A \(empfohlen\)/);
  assert.match(html, /schnell/); assert.match(html, /Zur Auswahl/);
});
