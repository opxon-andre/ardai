import test from 'node:test';
import assert from 'node:assert/strict';
import { toLocalPath, isWsl } from '../lib/platform.mjs';
import { resolveSecretFile } from '../lib/environment.mjs';
import { resolveTokenFile } from '../lib/jira.mjs';

const WSL = { platform: 'linux', env: { WSL_DISTRO_NAME: 'Ubuntu' }, release: '5.15.0' };
const LINUX = { platform: 'linux', env: {}, release: '6.1.0-generic' };

test('WSL wird erkannt (Umgebung oder Kernelname), sonst nicht', () => {
  assert.equal(isWsl(WSL), true);
  assert.equal(isWsl({ platform: 'linux', env: {}, release: '5.15.167.4-microsoft-standard-WSL2' }), true);
  assert.equal(isWsl(LINUX), false);
  assert.equal(isWsl({ platform: 'win32', env: { WSL_DISTRO_NAME: 'x' }, release: 'microsoft' }), false);
});

test('Windows-Laufwerkspfade werden unter WSL zu /mnt/<laufwerk>/…, alles andere bleibt', () => {
  assert.equal(toLocalPath('C:\\github_repos\\StreamWyse_Workspace\\ardai.admin_password', WSL), '/mnt/c/github_repos/StreamWyse_Workspace/ardai.admin_password');
  assert.equal(toLocalPath('D:/x/y', WSL), '/mnt/d/x/y');
  assert.equal(toLocalPath('  c:\\a  ', WSL), '/mnt/c/a');
  for (const unchanged of ['/home/andre/x', 'rel/pfad', 'secret.txt', '~/token', '//server/share']) assert.equal(toLocalPath(unchanged, WSL), unchanged);
  assert.equal(toLocalPath('C:\\a\\b', LINUX), 'C:\\a\\b', 'ohne WSL unverändert');
  assert.equal(toLocalPath('C:\\a\\b', { platform: 'win32', env: {}, release: '' }), 'C:\\a\\b', 'unter Windows unverändert');
  assert.equal(toLocalPath(undefined, WSL), '');
});

test('Secret- und Token-Dateien mit Windows-Pfad werden unter WSL nicht mehr an den Projektordner gehängt', (t) => {
  // isWsl() liest die echte Umgebung: hier den WSL-Fall über die Umgebungsvariable herstellen.
  const before = process.env.WSL_DISTRO_NAME;
  t.after(() => { if (before === undefined) delete process.env.WSL_DISTRO_NAME; else process.env.WSL_DISTRO_NAME = before; });
  if (process.platform !== 'linux') return; // auf Windows/macOS gilt die Übersetzung nie
  process.env.WSL_DISTRO_NAME = 'Ubuntu';
  assert.equal(resolveSecretFile('C:\\p\\ardai.admin_password', { cwd: '/home/u/proj', env: {} }), '/mnt/c/p/ardai.admin_password');
  assert.equal(resolveTokenFile('C:\\p\\tok', '/home/u/proj', '/home/u'), '/mnt/c/p/tok');
  assert.equal(resolveSecretFile('rel/secret', { cwd: '/home/u/proj', env: {} }), '/home/u/proj/rel/secret');
});
