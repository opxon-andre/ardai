import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadProject, findProjectRoot } from '../lib/project.mjs';
import { loadEnvironment } from '../lib/environment.mjs';
import { protocolAddendum } from '../lib/brand.mjs';
import { instancesFile, loadInstances } from '../lib/instances.mjs';
import { migrateProjectLayout } from '../lib/project-migration.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-layout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => { const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' }); assert.equal(result.status, 0, result.stderr); return result.stdout.trim(); };
  git('init', '-b', 'main');
  return { root, git };
}
function write(root, name, contents) {
  const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof contents === 'string' ? contents : JSON.stringify(contents));
}

test('new projects discover all metadata below .ardai, including from subdirectories', (t) => {
  const { root, git } = fixture(t);
  const p = loadProject({ cwd: root, env: {}, init: true });
  assert.equal(p.projectFile, path.join(root, '.ardai/ardai.config.json'));
  assert.equal(p.runtimeDir, path.join(root, '.ardai/.orchestrator'));
  assert.equal(p.resultsDir, path.join(root, '.ardai/.orchestrator/results'));
  for (const cwd of [root, path.join(root, '.ardai'), path.join(root, '.ardai/.orchestrator/logs'), path.join(root, 'src/deep')]) assert.equal(findProjectRoot(cwd), root);
  write(root, '.ardai/.ardai.env', 'ARDAI_INSTANCE_ID=new-layout\n');
  write(root, '.ardai.env', 'ARDAI_INSTANCE_ID=old-layout\n');
  const env = {};
  assert.equal(loadEnvironment({ cwd: path.join(root, 'src'), env }), path.join(root, '.ardai/.ardai.env'));
  assert.equal(env.ARDAI_INSTANCE_ID, 'new-layout');
  write(root, '.ardai/ardai.protocol.md', 'project protocol');
  assert.equal(protocolAddendum(root), 'project protocol');
  write(root, '.ardai/ardai.instances.json', { version: 1, instances: [] });
  assert.equal(instancesFile(root), path.join(root, '.ardai/ardai.instances.json'));
  assert.deepEqual(loadInstances(instancesFile(root)), []);
  for (const name of ['.ardai/.ardai.env', '.ardai/.orchestrator/state.json', '.ardai/.orchestrator-run/result.json']) assert.equal(git('check-ignore', name), name);
  assert.equal(fs.existsSync(path.join(root, 'ardai.config.json')), false);
});

test('layout migration moves state, env, protocol, registry and handoffs without touching application files', (t) => {
  const { root } = fixture(t);
  write(root, 'ardai.config.json', { schemaVersion: 2, runtimeDir: 'runtime', resultsDir: 'reports', worktreeRoot: '../worktrees' });
  write(root, '.ardai.env', 'ARDAI_INSTANCE_ID=preserved\n');
  write(root, 'ardai.protocol.md', 'protocol');
  write(root, 'ardai.instances.json', { version: 1, instances: [] });
  write(root, '.handoff/T-1.md', 'handoff history');
  write(root, 'runtime/state.json', { schemaVersion: 2, tasks: [{ id: 'T-1', status: 'interrupted' }] });
  write(root, 'reports/report.html', 'report');
  write(root, 'app.txt', 'application');
  const preview = migrateProjectLayout({ cwd: root, env: {}, dryRun: true });
  assert.ok(preview.moved.length >= 6);
  assert.equal(fs.existsSync(path.join(root, '.ardai')), false, 'dry run does not create metadata');
  const result = migrateProjectLayout({ cwd: root, env: {} });
  assert.ok(fs.existsSync(result.backup));
  const p = loadProject({ cwd: root, env: {} });
  assert.equal(p.repoRoot, root);
  assert.equal(JSON.parse(fs.readFileSync(p.stateFile)).tasks[0].id, 'T-1');
  assert.equal(fs.readFileSync(path.join(root, '.ardai/.ardai.env'), 'utf8'), 'ARDAI_INSTANCE_ID=preserved\n');
  assert.equal(fs.readFileSync(path.join(p.resultsDir, 'report.html'), 'utf8'), 'report');
  assert.equal(fs.readFileSync(path.join(root, '.ardai/.handoff/T-1.md'), 'utf8'), 'handoff history');
  assert.equal(fs.readFileSync(path.join(root, 'app.txt'), 'utf8'), 'application');
  for (const name of ['ardai.config.json', '.ardai.env', '.handoff', 'runtime', 'reports', 'ardai.instances.json', 'ardai.protocol.md']) assert.equal(fs.existsSync(path.join(root, name)), false, name);
  assert.equal(migrateProjectLayout({ cwd: root, env: {} }).already, true);
});

test('layout migration refuses active projects and conflicting destination directories', (t) => {
  const { root } = fixture(t);
  write(root, 'ardai.config.json', { schemaVersion: 2 });
  write(root, '.orchestrator/run.lock', String(process.pid));
  assert.throws(() => migrateProjectLayout({ cwd: root, env: {} }), /noch aktiv/);
  assert.equal(fs.existsSync(path.join(root, '.ardai')), false);
  fs.rmSync(path.join(root, '.orchestrator/run.lock'));
  fs.mkdirSync(path.join(root, '.ardai/.orchestrator'), { recursive: true });
  assert.throws(() => migrateProjectLayout({ cwd: root, env: {} }), /existiert bereits/);
  assert.ok(fs.existsSync(path.join(root, 'ardai.config.json')));
});

test('layout migration rolls back already moved files if a later move fails', (t) => {
  const { root } = fixture(t);
  const original = '{ "schemaVersion": 2 }\n';
  write(root, 'ardai.config.json', original);
  write(root, '.ardai.env', 'ARDAI_INSTANCE_ID=before\n');
  write(root, '.orchestrator/state.json', { tasks: [] });
  const rename = fs.renameSync;
  let injected = false;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (!injected && to === path.join(root, '.ardai/.orchestrator')) { injected = true; throw new Error('simulated disk failure'); }
    return rename(from, to);
  });
  assert.throws(() => migrateProjectLayout({ cwd: root, env: {} }), /simulated disk failure/);
  assert.equal(fs.readFileSync(path.join(root, 'ardai.config.json'), 'utf8'), original);
  assert.equal(fs.readFileSync(path.join(root, '.ardai.env'), 'utf8'), 'ARDAI_INSTANCE_ID=before\n');
  assert.ok(fs.existsSync(path.join(root, '.orchestrator/state.json')));
  assert.equal(fs.existsSync(path.join(root, '.ardai/ardai.config.json')), false);
});

test('migration never moves the entire repository and a migration lock prevents a parallel start', (t) => {
  const { root } = fixture(t);
  write(root, 'ardai.config.json', { schemaVersion: 2, runtimeDir: '.' });
  assert.throws(() => migrateProjectLayout({ cwd: root, env: {} }), /gesamte Projektverzeichnis/);
  assert.ok(fs.existsSync(path.join(root, 'ardai.config.json')));
  write(root, '.ardai/migration.lock', String(process.pid));
  assert.throws(() => loadProject({ cwd: root, env: {} }), /gerade migriert/);
});
