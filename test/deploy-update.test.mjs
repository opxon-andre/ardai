import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseEnv } from 'node:util';

test('deployment merge preserves operator settings, secrets and identity while retaining the existing Compose project', t => {
  const root = fs.mkdtempSync('/tmp/ardai-update-config-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const old = 'ARDAI_IMAGE=old:image\nARDAI_WORKER_PORT=4811\nARDAI_API_TOKEN_FILE=my_existing_token\nARDAI_ADMIN_PASSWORD="existing private password"\nARDAI_WORKER_PUBLIC_URL=http://worker.example.org:4811\n';
  fs.writeFileSync(path.join(root, '.env'), old);
  fs.writeFileSync(path.join(root, 'compose.yaml'), 'name: existing-stack\nservices: {}\n');
  fs.writeFileSync(path.join(root, 'installation.sqlite'), 'identity-placeholder');
  fs.mkdirSync(path.join(root, 'secrets')); fs.writeFileSync(path.join(root, 'secrets/my_existing_token'), 'existing token');
  const template = path.join(root, 'template');
  fs.mkdirSync(template);
  for (const name of ['.env.example', 'compose.yaml']) fs.copyFileSync('deploy/worker/' + name, path.join(template, name));
  const backup = execFileSync('python3', ['deploy/update-config.py', '--root', root, '--template', template, '--project', 'existing-stack', '--source', '/path/to/ardai', '--image', 'ardai:new'], { encoding: 'utf8' }).trim();
  const env = parseEnv(fs.readFileSync(path.join(root, '.env'), 'utf8'));
  assert.equal(env.ARDAI_IMAGE, 'ardai:new'); assert.equal(env.ARDAI_SOURCE_DIR, '/path/to/ardai');
  assert.equal(env.ARDAI_WORKER_PORT, '4811'); assert.equal(env.ARDAI_API_TOKEN_FILE, 'my_existing_token');
  assert.equal(env.ARDAI_ADMIN_PASSWORD, 'existing private password'); assert.equal(env.ARDAI_WORKER_PUBLIC_URL, 'http://worker.example.org:4811');
  assert.equal(env.ARDAI_CENTRAL_PUBLIC_URL, '');
  assert.match(fs.readFileSync(path.join(root, 'compose.yaml'), 'utf8'), /^name: existing-stack\n/);
  assert.equal(fs.readFileSync(path.join(root, 'installation.sqlite'), 'utf8'), 'identity-placeholder');
  assert.equal(fs.readFileSync(path.join(root, 'secrets/my_existing_token'), 'utf8'), 'existing token');
  assert.equal(fs.readFileSync(path.join(backup, '.env'), 'utf8'), old);
  assert.equal(fs.statSync(path.join(backup, '.env')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(backup).mode & 0o777, 0o700);
});

for (const fail of ['', 'build', 'preflight']) test(`central updater ${fail ? 'restores the old configuration and source after a ' + fail + ' failure' : 'replaces only the application and retains the broker'}`, t => {
  const dir = fs.mkdtempSync('/tmp/ardai-central-update-test-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'installation'), release = path.join(dir, 'release'), bin = path.join(dir, 'bin'), source = path.join(dir, 'source');
  for (const p of [root, release, bin, source, path.join(root, 'app'), path.join(release, 'defaults')]) fs.mkdirSync(p, { recursive: true });
  const old = 'ARDAI_IMAGE=ardai:previous\nARDAI_OIDC_CLIENT_SECRET_FILE=existing_secret\n';
  fs.writeFileSync(path.join(root, '.env'), old); fs.writeFileSync(path.join(root, 'compose.yaml'), 'name: existing-stack\nservices: {}\n');
  fs.writeFileSync(path.join(root, 'app/old-marker'), 'previous source');
  execFileSync('python3', ['-c', 'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]);c.execute("CREATE TABLE identity(value TEXT)");c.execute("INSERT INTO identity VALUES (?)",("existing",));c.commit();c.close()', path.join(root, 'installation.sqlite')]);
  fs.writeFileSync(path.join(source, 'orchestrator.mjs'), '// new source'); fs.writeFileSync(path.join(source, 'Dockerfile'), 'FROM scratch\n');
  execFileSync('tar', ['-czf', path.join(release, 'app-source.tar.gz'), '-C', source, 'orchestrator.mjs', 'Dockerfile']);
  fs.copyFileSync('deploy/zentrale/update.sh', path.join(release, 'update.sh'));
  fs.copyFileSync('deploy/update-config.py', path.join(release, 'update-config.py'));
  for (const name of ['.env.example', 'compose.yaml']) fs.copyFileSync('deploy/zentrale/' + name, path.join(release, 'defaults', name));
  const writeBin = (name, text) => fs.writeFileSync(path.join(bin, name), text, { mode: 0o755 });
  writeBin('curl', '#!/bin/sh\necho ok\n');
  writeBin('docker', `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$TEST_LOG"
case "$*" in
 *"ps -a -q central"*) echo central-id ;;
 *"ps -q mosquitto"*) echo broker-id ;;
 *"inspect central-id"*)
  case "$*" in
   *com.docker.compose.project*) echo existing-stack ;;
   *.Config.Image*) echo ardai:previous ;;
   *) echo sha256:previous ;;
  esac ;;
 *"build central"*) if [[ "$FAIL_STAGE" == build ]]; then exit 7; fi ;;
 *"run --rm --no-deps central distributed --help"*) if [[ "$FAIL_STAGE" == preflight ]]; then exit 8; fi ;;
 *"config --environment"*) printf '%s\\n' ARDAI_TLS_SERVERNAME=central-host.example.org ARDAI_PUBLIC_URL=https://ardai.example.org ;;
 *"port central 4710"*) echo 0.0.0.0:4710 ;;
esac
`);
  const log = path.join(dir, 'docker.log');
  const result = spawnSync('bash', [path.join(release, 'update.sh')], { encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH, ARDAI_DEPLOY_ROOT: root, TEST_LOG: log, FAIL_STAGE: fail } });
  const calls = fs.readFileSync(log, 'utf8');
  assert.equal(/(?:restart|stop|up .*mosquitto)/.test(calls), false, calls);
  if (fail) {
    assert.notEqual(result.status, 0);
    assert.equal(fs.readFileSync(path.join(root, '.env'), 'utf8'), old);
    assert.equal(fs.readFileSync(path.join(root, 'app/old-marker'), 'utf8'), 'previous source');
    assert.equal(calls.includes('up -d'), false, calls);
  } else {
    assert.equal(result.status, 0, result.stderr);
    assert.ok(calls.includes('up -d --no-deps --no-build central'));
    assert.ok(calls.indexOf('run --rm --no-deps central distributed --help') < calls.indexOf('up -d --no-deps --no-build central'));
    assert.equal(fs.statSync(path.join(root, 'app/orchestrator.mjs')).mode & 0o777, 0o644);
    assert.equal(fs.readFileSync(path.join(root, 'app/orchestrator.mjs'), 'utf8'), '// new source');
    assert.equal(parseEnv(fs.readFileSync(path.join(root, '.env'), 'utf8')).ARDAI_OIDC_CLIENT_SECRET_FILE, 'existing_secret');
    const backups = fs.readdirSync(path.join(root, 'private/deployment-backups'));
    assert.ok(fs.existsSync(path.join(root, 'private/deployment-backups', backups[0], 'installation.sqlite')));
    assert.ok(fs.existsSync(path.join(root, 'private/deployment-backups', backups[0], 'app-before/old-marker')));
  }
});
