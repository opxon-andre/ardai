import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadProject, readLocalLayer } from '../lib/project.mjs';
import { loadEnvironment } from '../lib/environment.mjs';
import { upsertEnvFile, writeLocalLayer, readOpen, applyOpen, readProjectSettings, saveProjectSettings, provisionProject, secretsDirFor } from '../lib/project-setup.mjs';
import { reconcile, readLink, writeLink, localHash } from '../lib/cloud/project-transfer.mjs';

const askpass = fileURLToPath(new URL('../docker/git-askpass.mjs', import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ardai-setup-'));
function makeProject(extraConfig = {}) {
  const base = tmp(); const root = path.join(base, 'proj'); fs.mkdirSync(root);
  const git = (...a) => { const r = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'ardai.config.json'), JSON.stringify({ schemaVersion: 2, ...extraConfig }));
  git('add', '-A'); git('commit', '-q', '-m', 'i'); git('remote', 'add', 'origin', 'https://example.invalid/team/app.git');
  return { base, root, git };
}

test('local layer: only whitelisted fields count, a cloned file cannot inject commands', () => {
  const { root } = makeProject();
  const before = loadProject({ cwd: root, env: {} }).config;
  assert.ok(Object.keys(before.agents).length > 0);
  const agent = Object.keys(before.agents)[0];
  fs.writeFileSync(path.join(root, '.ardai.local.json'), JSON.stringify({
    baseBranch: 'dev', integrationBranch: '../evil', jiraBaseUrl: 'javascript:alert(1)', source: { cloudId: 'site-9', command: 'x' },
    agents: { [agent]: { enabled: false, command: 'rm -rf /' } }, hooks: { prePush: 'evil' }, worktreeRoot: '/etc',
  }));
  assert.deepEqual(readLocalLayer(root), { baseBranch: 'dev', source: { cloudId: 'site-9' }, agents: { [agent]: { enabled: false } } });
  const config = loadProject({ cwd: root, env: {} }).config;
  assert.equal(config.baseBranch, 'dev'); assert.equal(config.integrationBranch, before.integrationBranch);
  assert.equal(config.agents[agent].enabled, false); assert.equal(config.agents[agent].command, before.agents[agent].command);
  assert.equal(config.source.cloudId, 'site-9'); assert.deepEqual(config.hooks, before.hooks); assert.equal(config.worktreeRoot, before.worktreeRoot);
  const override = path.join(root, 'o.json'); fs.writeFileSync(override, JSON.stringify({ schemaVersion: 2, baseBranch: 'forced' }));
  assert.equal(loadProject({ cwd: root, env: { ORCHESTRATOR_CONFIG: override } }).config.baseBranch, 'forced', 'override file still wins');
});

test('environment: a project\'s credential keys beat the process environment, other keys do not', () => {
  const { root } = makeProject();
  fs.writeFileSync(path.join(root, '.ardai.env'), 'ARDAI_GIT_TOKEN_FILE="/p/own_token"\nARDAI_GIT_USERNAME="me"\nARDAI_UI_PORT=1\n');
  const env = { ARDAI_GIT_TOKEN_FILE: '/run/secrets/compose_token', ARDAI_GIT_USERNAME: 'git', ARDAI_UI_PORT: '9999' };
  loadEnvironment({ cwd: root, env });
  assert.match(env.ARDAI_GIT_TOKEN_FILE, /own_token$/); assert.equal(env.ARDAI_GIT_USERNAME, 'me');
  assert.equal(env.ARDAI_UI_PORT, '9999', 'non-credential settings keep the usual precedence');
});

test('upsertEnvFile keeps foreign lines, replaces and removes keys, refuses unsafe values', () => {
  const file = path.join(tmp(), '.ardai.env');
  fs.writeFileSync(file, '# mine\nARDAI_UI_PORT=4711\nARDAI_GIT_USERNAME="old"\n');
  upsertEnvFile(file, { ARDAI_GIT_USERNAME: 'new', ARDAI_JIRA_TOKEN_FILE: '/x/jira', ARDAI_UI_PORT: null });
  assert.equal(fs.readFileSync(file, 'utf8'), '# mine\nARDAI_GIT_USERNAME="new"\nARDAI_JIRA_TOKEN_FILE="/x/jira"\n');
  assert.throws(() => upsertEnvFile(file, { ARDAI_GIT_USERNAME: 'a"b' }), /Ungültiger Wert/);
  assert.throws(() => upsertEnvFile(file, { 'bad key': 'x' }), /Ungültiger Schlüssel/);
});

test('settings page backend: save writes private files and references only, blanks keep old values, nothing leaks into the reading side', async () => {
  const { root, git } = makeProject();
  const result = await saveProjectSettings(root, {
    remote: 'https://git.example.invalid/team/other.git', baseBranch: 'develop', integrationBranch: 'int',
    tracker: { type: 'jira', site: 'site-1', baseUrl: 'https://example.atlassian.invalid', todoStatus: 'Open' },
    credentials: { gitUsername: 'bot', gitToken: 'tok-SECRET-111111', jiraEmail: 'a@example.invalid', jiraToken: 'jira-SECRET-222222' },
  }, { askpassScript: askpass });
  assert.deepEqual(result.credentialsWritten.sort(), ['gitToken', 'jiraEmail', 'jiraToken']);
  assert.equal(git('remote', 'get-url', 'origin'), 'https://git.example.invalid/team/other.git');
  const dir = secretsDirFor(root);
  assert.equal(fs.readFileSync(path.join(dir, 'git_token'), 'utf8').trim(), 'tok-SECRET-111111');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'git_token')).mode & 0o077, 0);
  const env = fs.readFileSync(path.join(root, '.ardai.env'), 'utf8');
  assert.ok(!env.includes('SECRET') && /ARDAI_GIT_TOKEN_FILE=".*git_token"/.test(env) && /ARDAI_GIT_USERNAME="bot"/.test(env) && /GIT_ASKPASS=/.test(env) && /ARDAI_JIRA_TOKEN_FILE=/.test(env));
  assert.match(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8'), /\.ardai\.env[\s\S]*\.ardai\.local\.json|\.ardai\.local\.json[\s\S]*\.ardai\.env/);
  // zweiter Speichern ohne neue Zugangsdaten ändert die Dateien nicht
  const again = await saveProjectSettings(root, { baseBranch: 'develop', credentials: { gitToken: '', jiraToken: '  ' } }, { askpassScript: askpass });
  assert.deepEqual(again.credentialsWritten, []);
  assert.equal(fs.readFileSync(path.join(dir, 'git_token'), 'utf8').trim(), 'tok-SECRET-111111');
  const settings = await readProjectSettings(root, { inheritedEnv: { ARDAI_JIRA_EMAIL: 'x' } });
  assert.equal(settings.open.integrationBranch, 'int'); assert.equal(settings.open.tracker.site, 'site-1'); assert.equal(settings.open.remote, 'https://git.example.invalid/team/other.git');
  assert.deepEqual(settings.credentials.gitToken, { set: true, source: 'project' });
  assert.ok(!JSON.stringify(settings).includes('SECRET'), 'page data never carries credentials');
  await assert.rejects(saveProjectSettings(root, { baseBranch: 'bad branch;x' }), /Ungültiger Branchname/);
  await assert.rejects(saveProjectSettings(root, { tracker: { baseUrl: 'ftp://x' } }), /http/);
});

test('inherited credentials are reported as coming from the environment', async () => {
  const { root } = makeProject();
  const s = await readProjectSettings(root, { inheritedEnv: { ARDAI_GIT_TOKEN_FILE: 'git_token', ARDAI_GIT_USERNAME: 'git' } });
  assert.deepEqual(s.credentials.gitToken, { set: true, source: 'environment' }); assert.equal(s.credentials.gitUsername, 'git');
  assert.deepEqual(s.credentials.jiraToken, { set: false, source: '' });
});

test('applyOpen: remote, branches, tracker and the agent matrix come from the center definition', async () => {
  const { root, git } = makeProject();
  const config = loadProject({ cwd: root, env: {} }).config;
  const families = [...new Set(Object.keys(config.agents).map((n) => config.agents[n].kind || (/^claude\d*$/.test(n) ? 'claude' : 'codex')))];
  assert.ok(families.includes('claude'));
  await applyOpen(root, { remote: 'https://git.example.invalid/x.git', baseBranch: 'main', integrationBranch: 'integ', tracker: { type: 'jira', site: 'S', baseUrl: 'https://j.example.invalid', todoStatus: 'To Do' }, families: ['claude'] });
  assert.equal(git('remote', 'get-url', 'origin'), 'https://git.example.invalid/x.git');
  const open = await readOpen(root);
  assert.equal(open.integrationBranch, 'integ'); assert.deepEqual(open.families, ['claude']); assert.equal(open.tracker.baseUrl, 'https://j.example.invalid');
  const effective = loadProject({ cwd: root, env: {} }).config.agents;
  for (const [name, agent] of Object.entries(effective)) if (/^claude/.test(name)) assert.notEqual(agent.enabled, false, name);
  assert.ok(Object.entries(effective).some(([n, a]) => !/^claude/.test(n) && a.enabled === false), 'agents of other families are disabled');
  writeLocalLayer(root, { baseBranch: null, integrationBranch: null });
  assert.equal((await readOpen(root)).integrationBranch, loadProject({ cwd: root, env: {} }).config.integrationBranch);
});

test('provisionProject refuses credentials inside the address and a non-empty target', async () => {
  const base = tmp(); const noRegister = () => { throw new Error('darf nicht aufgerufen werden'); };
  await assert.rejects(provisionProject({ name: 'x', remote: 'https://u:tok@example.invalid/a.git', targetDir: path.join(base, 'x'), askpassScript: askpass, register: noRegister }), /Zugangsdaten gehören nicht in die Adresse/);
  fs.mkdirSync(path.join(base, 'full')); fs.writeFileSync(path.join(base, 'full', 'f'), '1');
  await assert.rejects(provisionProject({ name: 'x', remote: 'https://example.invalid/a.git', targetDir: path.join(base, 'full'), askpassScript: askpass, register: noRegister }), /nicht leer/);
  await assert.rejects(provisionProject({ name: 'x', remote: '', targetDir: path.join(base, 'n'), askpassScript: askpass, register: noRegister }), /Git-Remote angeben/);
  assert.equal(fs.existsSync(path.join(base, '.ardai-secrets')), false);
});

test('reconcile: current, ahead, outdated (applied on request), conflict, removed', async () => {
  const { root } = makeProject();
  const runtime = path.join(root, '.orchestrator');
  const id = '22222222-2222-4222-8222-222222222222';
  const hash0 = await localHash(root);
  writeLink(runtime, { id, revision: 1, hash: hash0, name: 'P', status: 'current' });
  const centerOpen = { remote: 'https://git.example.invalid/c.git', baseBranch: 'main', integrationBranch: 'center-int', tracker: { type: '', site: '', baseUrl: '', todoStatus: '' }, families: [] };
  const link = { request: async () => ({ project: { id, name: 'P', revision: 2, hash: 'h2', open: centerOpen } }) };
  const list = (revision) => [{ id, revision }];
  assert.equal(await reconcile({ link, centerList: list(1), root, runtimeDir: runtime }), 'current');
  assert.equal(await reconcile({ link, centerList: list(2), root, runtimeDir: runtime }), 'outdated');
  assert.equal(readLink(runtime).status, 'outdated'); assert.equal(readLink(runtime).centerRevision, 2);
  assert.equal(await reconcile({ link, centerList: [], root, runtimeDir: runtime }), 'removed');
  writeLink(runtime, { id, revision: 1, hash: hash0, name: 'P', status: 'current' });
  assert.equal(await reconcile({ link, centerList: list(2), root, runtimeDir: runtime, autoApply: true }), 'current');
  assert.equal(readLink(runtime).revision, 2); assert.equal((await readOpen(root)).integrationBranch, 'center-int', 'applied locally');
  // lokal geändert
  writeLocalLayer(root, { baseBranch: 'mine' });
  assert.equal(await reconcile({ link, centerList: list(2), root, runtimeDir: runtime }), 'ahead');
  assert.equal(await reconcile({ link, centerList: list(3), root, runtimeDir: runtime, autoApply: true }), 'conflict', 'a locally changed project is never overwritten automatically');
  assert.equal((await readOpen(root)).baseBranch, 'mine');
});

test('reconcile: a project that waits for acceptance is not compared and not marked removed', async () => {
  const { root } = makeProject();
  const runtime = path.join(root, '.orchestrator'); const id = '33333333-3333-4333-8333-333333333333';
  writeLink(runtime, { id, revision: 1, hash: await localHash(root), name: 'P', status: 'current', centerStatus: 'pending' });
  assert.equal(await reconcile({ link: {}, centerList: [{ id, revision: 1, status: 'pending' }], root, runtimeDir: runtime }), 'pending');
  assert.equal(readLink(runtime).centerStatus, 'pending');
  assert.equal(await reconcile({ link: {}, centerList: [{ id, revision: 1, status: 'accepted' }], root, runtimeDir: runtime }), 'current');
  assert.equal(readLink(runtime).centerStatus, 'accepted');
});
