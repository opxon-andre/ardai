import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadEnvironment, resolveSecretFile } from '../lib/environment.mjs';

const repo = (name) => fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-files-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const secrets = path.join(root, 'secrets');
  fs.mkdirSync(secrets);
  return { root, secrets };
}

test('a bare file name is looked up in the secrets directory, anything with a directory is used as given', (t) => {
  const { root, secrets } = fixture(t);
  const env = { ARDAI_SECRETS_PATH: secrets };
  assert.equal(resolveSecretFile('jira_token', { cwd: root, env }), path.join(secrets, 'jira_token'));
  assert.equal(resolveSecretFile(' jira_token \n', { cwd: root, env }), path.join(secrets, 'jira_token'), 'whitespace is ignored');
  assert.equal(resolveSecretFile('token.txt', { cwd: root, env }), path.join(secrets, 'token.txt'));
  const absolute = path.join(root, 'elsewhere', 'key');
  assert.equal(resolveSecretFile(absolute, { cwd: root, env }), absolute, 'a full path overrides');
  assert.equal(resolveSecretFile('sub/token', { cwd: root, env }), path.join(root, 'sub', 'token'), 'a relative path with a directory is relative to the caller');
  for (const notBare of ['./token', '../token', '.hidden', '..', '~/token']) {
    assert.equal(resolveSecretFile(notBare, { cwd: root, env }), path.resolve(root, notBare), `${notBare} is not a bare name`);
  }
  // Without a secrets directory (direct runs) nothing changes: relative to the caller, as before.
  assert.equal(resolveSecretFile('jira_token', { cwd: root, env: {} }), path.join(root, 'jira_token'));
});

test('loadEnvironment reads secrets by bare name and hands the Git token path on as an absolute path', (t) => {
  const { root, secrets } = fixture(t);
  fs.writeFileSync(path.join(secrets, 'jira_token'), 'jira-secret\n');
  fs.writeFileSync(path.join(secrets, 'git_token'), 'git-secret\n');
  const other = path.join(root, 'other-place');
  fs.writeFileSync(other, 'override-secret\n');
  const env = { ARDAI_SECRETS_PATH: secrets, ARDAI_JIRA_TOKEN_FILE: 'jira_token', ARDAI_GIT_TOKEN_FILE: 'git_token', ARDAI_UI_TOKEN_FILE: other };
  loadEnvironment({ cwd: root, env });
  assert.equal(env.ARDAI_JIRA_TOKEN, 'jira-secret', 'bare name');
  assert.equal(env.ARDAI_UI_TOKEN, 'override-secret', 'full path overrides');
  assert.equal(env.ARDAI_GIT_TOKEN_FILE, path.join(secrets, 'git_token'), 'the askpass helper gets a ready path');
  assert.equal(fs.readFileSync(env.ARDAI_GIT_TOKEN_FILE, 'utf8').trim(), 'git-secret');
});

test('errors name the file that was actually looked for', (t) => {
  const { root, secrets } = fixture(t);
  assert.throws(() => loadEnvironment({ cwd: root, env: { ARDAI_SECRETS_PATH: secrets, ARDAI_JIRA_TOKEN_FILE: 'missing_token' } }),
    (error) => error.message.includes(path.join(secrets, 'missing_token')));
  fs.writeFileSync(path.join(secrets, 'empty'), '\n');
  assert.throws(() => loadEnvironment({ cwd: root, env: { ARDAI_SECRETS_PATH: secrets, ARDAI_JIRA_TOKEN_FILE: 'empty' } }), /empty secret file/);
  assert.throws(() => loadEnvironment({ cwd: root, env: { ARDAI_SECRETS_PATH: secrets, ARDAI_JIRA_TOKEN: 'x', ARDAI_JIRA_TOKEN_FILE: 'empty' } }), /either .* or .*_FILE/);
});

test('the Git askpass helper resolves bare names itself (it also runs without ardai, e.g. for the first clone)', (t) => {
  const { secrets } = fixture(t);
  fs.writeFileSync(path.join(secrets, 'git_token'), 'git-secret\n');
  const askpass = new URL('../docker/git-askpass.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const run = (prompt, env) => spawnSync(process.execPath, [askpass, prompt], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  const bare = run("Password for 'https://github.com': ", { ARDAI_SECRETS_PATH: secrets, ARDAI_GIT_TOKEN_FILE: 'git_token' });
  assert.equal(bare.stdout.trim(), 'git-secret');
  assert.equal(run("Password for 'https://github.com': ", { ARDAI_GIT_TOKEN_FILE: path.join(secrets, 'git_token') }).stdout.trim(), 'git-secret', 'a full path works too');
  assert.equal(run("Username for 'https://github.com': ", { ARDAI_GIT_USERNAME: 'opxon-andre' }).stdout.trim(), 'opxon-andre');
  assert.equal(run("Username for 'https://github.com': ", {}).stdout.trim(), 'git');
  assert.equal(run("Password for 'https://github.com': ", {}).status, 1, 'no token file configured');
});

test('compose and the example configuration agree on the secrets directory and use bare names', () => {
  const compose = repo('compose.example.yaml');
  assert.match(compose, /ARDAI_SECRETS_PATH: \/run\/secrets/);
  assert.match(compose, /target: \/run\/secrets/);
  assert.match(compose, /ARDAI_UI_TOKEN_FILE: \$\{ARDAI_UI_TOKEN_FILE:-ui_token\}/);
  const example = repo('.env.example');
  const values = [...example.matchAll(/^#?\s*([A-Z_]+_FILE)=(\S+)/gm)].filter(([, name]) => !['COMPOSE_FILE', 'ARDAI_BRAND_FILE'].includes(name));
  assert.ok(values.length >= 8, 'the secret variables are documented');
  for (const [, name, value] of values) assert.match(value, /^[a-z][a-z0-9_.-]*$/, `${name} should be a bare file name in the example`);
});
