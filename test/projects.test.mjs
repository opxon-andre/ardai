import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadProject, projectIdentity } from '../lib/project.mjs';
import { addProject, projectList, removeProject, openProject, projectEnvironment } from '../lib/projects.mjs';
import { writeJsonAtomic } from '../lib/util.mjs';
import { Git } from '../lib/git.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(new URL('.projects-', import.meta.url));
  t.after(async () => {
    for (let attempt = 0; ; attempt++) {
      try { fs.rmSync(root, { recursive: true, force: true }); break; }
      catch (error) { if (attempt > 40) throw error; await new Promise((resolve) => setTimeout(resolve, 100)); }
    }
  });
  function repo(name, config = {}) {
    const dir = path.join(root, name); fs.mkdirSync(dir);
    const result = spawnSync('git', ['init', '-b', 'main', dir], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    writeJsonAtomic(path.join(dir, 'ardai.config.json'), { runtimeDir: 'runtime', agents: { claude: { enabled: false }, codex: { enabled: false } }, ...config });
    return dir;
  }
  return { root, file: path.join(root, 'projects.json'), repo };
}

test('project registry uses stable repository identities and rejects shared runtime/worktree paths', (t) => {
  const f = fixture(t), first = f.repo('first'), second = f.repo('second');
  const a = addProject(first, 'First Jira', f.file), b = addProject(second, 'Second Jira', f.file);
  assert.equal(a.id, projectIdentity(first));
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.worktreeRoot, b.worktreeRoot);
  assert.notEqual(a.runtimeDir, b.runtimeDir);
  const p = loadProject({ cwd: first, env: {} }), q = loadProject({ cwd: second, env: {} });
  assert.notEqual(p.config.phaseTestComposeProject, q.config.phaseTestComposeProject);
  addProject(first, 'Renamed', f.file);
  assert.equal(projectList(f.file).length, 2);
  const bad = f.repo('bad', { worktreeRoot: b.worktreeRoot });
  assert.throws(() => addProject(bad, 'Collision', f.file), /überschneiden/);
  assert.equal(projectList(f.file).length, 2);
  removeProject(b.id, f.file);
  assert.equal(projectList(f.file).length, 1);
  assert.ok(fs.existsSync(second), 'Removing a registration must not delete its repository');
});

test('switching projects strips the old project configuration, Jira credentials and dotenv values', () => {
  const next = projectEnvironment({ PATH: 'path', ARDAI_PROJECTS_FILE: 'registry', ORCHESTRATOR_CONFIG: 'old.json',
    ORCHESTRATOR_AGENT: 'codex', ARDAI_JIRA_TOKEN: 'old-secret', ARDAI_JIRA_TOKEN_FILE: 'old-file',
    ARDAI_UI_TOKEN: 'old-ui', ARDAI_UI_PORT: '1234', ARDAI_RELOAD: '1', ARDAI_SUPERVISED: '1',
    ARDAI_DOTENV_KEYS: 'CUSTOM', CUSTOM: 'old-project', ARDAI_FILE_SECRET_NAMES: 'OTHER_SECRET', OTHER_SECRET: 'secret',
  });
  assert.deepEqual(next, { PATH: 'path', ARDAI_PROJECTS_FILE: 'registry' });
});

test('opening projects starts independent UIs and reuses the matching authenticated endpoint', async (t) => {
  const f = fixture(t);
  const first = f.repo('first', { jiraBaseUrl: 'https://first.invalid' }), second = f.repo('second', { jiraBaseUrl: 'https://second.invalid' });
  const a = addProject(first, 'First', f.file), b = addProject(second, 'Second', f.file);
  const children = [];
  try {
    for (const entry of [a, b]) {
      const url = await openProject(entry.id, { file: f.file });
      const endpoint = JSON.parse(fs.readFileSync(path.join(entry.runtimeDir, 'ui-endpoint.json')));
      if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(entry.runtimeDir, 'ui-endpoint.json')).mode & 0o777, 0o600);
      children.push(endpoint.pid);
      const parsed = new URL(url), headers = { 'X-Orchestrator-Token': parsed.searchParams.get('t') };
      const response = await fetch(new URL('/api/project', parsed), { headers });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).id, entry.id);
      assert.equal(await openProject(entry.id, { file: f.file }), url);
      assert.equal((await fetch(new URL('/api/project', parsed))).status, 403);
      const page = await fetch(parsed).then((r) => r.text());
      assert.match(page, new RegExp(`value="${entry.id}" selected`));
      assert.match(page, /data-project-select/);
      const usage = await fetch(new URL('/api/usage?range=year', parsed), { headers }).then((r) => r.json());
      assert.equal(usage.range, 'year');
      assert.ok(usage.series.every((s) => s.total.total === 0));
      const input = entry.id === a.id ? 100 : 200;
      const logDir = path.join(entry.runtimeDir, 'logs'); fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(path.join(logDir, 'TOKEN-1-codex-1000.jsonl'), JSON.stringify({ type: 'turn.completed', usage: { input_tokens: input, output_tokens: 10 } }) + '\n');
      const measured = await fetch(new URL('/api/usage?range=day', parsed), { headers }).then((r) => r.json());
      assert.equal(measured.series.find((s) => s.name === 'codex').total.total, input + 10);
      const reset = await fetch(new URL('/api/usage-reset', parsed), { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ family: 'codex' }) });
      assert.equal(reset.status, 200);
      assert.equal((await reset.json()).ok, true);
      const history = JSON.parse(fs.readFileSync(path.join(entry.runtimeDir, 'usage-history.json')));
      assert.deepEqual(history.families.codex.total, history.families.codex.baseline);
      const afterReset = await fetch(new URL('/api/usage?range=day', parsed), { headers }).then((r) => r.json());
      assert.equal(afterReset.series.find((s) => s.name === 'codex').total.total, input + 10);
      assert.equal((await fetch(new URL('/api/usage?range=invalid', parsed), { headers })).status, 400);
    }
    assert.notEqual(children[0], children[1]);
  } finally {
    for (const pid of children) { try { process.kill(pid); } catch { /* already exited */ } }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
});

test('an existing worktree from another repository cannot be reused', (t) => {
  const f = fixture(t), first = f.repo('first'), second = f.repo('second');
  for (const root of [first, second]) {
    const commit = spawnSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'initial'], { encoding: 'utf8', windowsHide: true });
    assert.equal(commit.status, 0, commit.stderr);
  }
  const config = { worktreeRoot: path.join(f.root, 'shared'), integrationBranch: 'main' };
  const git = new Git(first, config);
  const own = git.ensureWorktree('codex');
  assert.equal(git.ensureWorktree('codex'), own);
  assert.throws(() => new Git(second, config).ensureWorktree('codex'), /anderen Repository/);
});

test('upgrades preserve an existing repository worktree path while new repositories get separate defaults', (t) => {
  const f = fixture(t), first = f.repo('first'), second = f.repo('second');
  const commit = spawnSync('git', ['-C', first, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'initial'], { encoding: 'utf8', windowsHide: true });
  assert.equal(commit.status, 0, commit.stderr);
  const legacyRoot = path.join(f.root, 'ardai-worktrees');
  new Git(first, { worktreeRoot: legacyRoot, integrationBranch: 'main' }).ensureWorktree('codex');
  const existing = loadProject({ cwd: first, env: {} }), fresh = loadProject({ cwd: second, env: {} });
  assert.equal(new Git(first, existing.config).worktreeRoot, legacyRoot);
  assert.notEqual(new Git(second, fresh.config).worktreeRoot, legacyRoot);
  assert.equal(new Git(first, existing.config).ensureWorktree('codex'), path.join(legacyRoot, 'codex'));
});
