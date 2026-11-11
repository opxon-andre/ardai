import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { draftCommand, parseDraftArgs } from '../lib/draft-cli.mjs';
import { loadDraft } from '../lib/refinement.mjs';

function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-cli-'));
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('argument parser handles repeatable options, flags and rejects unknown ones', () => {
  const { positional, options } = parseDraftArgs(['DRAFT-1', '--domain', '+a/', '--domain', '-b/', '--direct']);
  assert.deepEqual(positional, ['DRAFT-1']);
  assert.deepEqual(options, { domain: ['+a/', '-b/'], direct: true });
  assert.throws(() => parseDraftArgs(['--bogus', 'x']), /Unbekannte Option/);
  assert.throws(() => parseDraftArgs(['--size']), /Wert fehlt/);
});

test('full ad-hoc flow through the command interface', () => withDir((dir) => {
  const run = (...a) => draftCommand(a, { dir, tasks: [] });
  assert.equal(run('list'), 'Keine Entwürfe.');
  assert.match(run('new', '--mode', 'adhoc', '--size', 'S', 'Login-Fehler beheben'), /DRAFT-1 angelegt \(adhoc\)/);
  run('set', 'DRAFT-1', '--story', 'Als Nutzer …', '--complexity', 'low', '--agent', 'claude', '--domain', '+src/login/');
  run('subtask', 'DRAFT-1', 'Null-Prüfung ergänzen');
  assert.match(run('ac', 'DRAFT-1', 'Kein Absturz bei leerem Passwort', '--new', 'Test für leeres Passwort'), /AC1/);
  assert.match(run('check', 'DRAFT-1'), /Verfeinerung vollständig/);
  run('status', 'DRAFT-1', 'drafted');
  run('status', 'DRAFT-1', 'refined');
  run('review', 'DRAFT-1', 'ok');
  assert.match(run('release', 'DRAFT-1'), /freigegeben \(immediate\)/);
  assert.equal(loadDraft(dir, 'DRAFT-1').status, 'ready');
  assert.match(run('show', 'DRAFT-1'), /neuer Test: Test für leeres Passwort/);
  assert.match(run('list'), /DRAFT-1\s+ready\s+adhoc\s+S/);
}));

test('errors do not change the stored draft', () => withDir((dir) => {
  draftCommand(['new', 'Titel'], { dir });
  assert.throws(() => draftCommand(['status', 'DRAFT-1', 'refined'], { dir }), /nicht erlaubt/);
  assert.throws(() => draftCommand(['set', 'DRAFT-1', '--size', 'XL'], { dir }), /size/);
  assert.throws(() => draftCommand(['cover', 'DRAFT-1', 'AC9', '--new', 'x'], { dir }), /Unbekanntes Kriterium/);
  assert.equal(loadDraft(dir, 'DRAFT-1').estimate.size, null);
  assert.throws(() => draftCommand(['show', '../x'], { dir }), /Ungültige/);
}));
