import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parseEnv } from 'node:util';
import { copyApplication } from '../lib/distributed/packages.mjs';

test('actual image starts as UID 1000 after building from a source tree restricted by umask 077', {
  skip: process.env.ARDAI_TEST_IMAGE_PERMISSIONS !== '1', timeout: 300000,
}, () => {
  const root = fs.mkdtempSync('/tmp/ardai-permissions-test-'), image = 'ardai:permissions-test-' + crypto.randomBytes(5).toString('hex');
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 240000, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    copyApplication(root);
    const restrict = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) restrict(file);
        fs.chmodSync(file, entry.isDirectory() ? 0o700 : 0o600);
      }
    };
    restrict(root);
    const versions = parseEnv(fs.readFileSync(new URL('../deploy/worker/.env.example', import.meta.url), 'utf8'));
    const args = ['build', '-t', image];
    for (const name of ['NODE_IMAGE', 'DOCKER_CLI_IMAGE', 'CODEX_VERSION', 'CLAUDE_CODE_VERSION']) args.push('--build-arg', name + '=' + versions[name]);
    docker(...args, root);
    const help = docker('run', '--rm', '--network', 'none', '--user', '1000:1000', image, 'distributed', '--help');
    assert.match(help, /ardai distributed/);
    const bundle = docker('run', '--rm', '--network', 'none', '--user', '1000:1000', image, 'distributed', 'package', '--kind', 'container', '--layout', 'flat', '--out', '/tmp/permissions-package');
    assert.match(bundle, /workerId/);
  } finally {
    try { docker('image', 'rm', image); } catch { /* A failed build may not have produced an image. */ }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
