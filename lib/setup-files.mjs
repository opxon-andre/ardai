import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const CONTROL = '.ardai-setup/control';
export const STATUS = '.ardai-setup/status';
export function below(root, relative, scope = '') {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || /[\\\x00-\x1f:]/.test(relative)) throw new Error('Nur relative Unterverzeichnisse des Installationsverzeichnisses verwenden.');
  const parts = relative.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) throw new Error('Leere Pfadteile, . und .. sind nicht erlaubt.');
  if (scope && relative !== scope && !relative.startsWith(scope + '/')) throw new Error(`Der Pfad muss unter ${scope}/ liegen.`);
  const base = path.resolve(root);
  let current = path.parse(base).root;
  for (const part of [...base.slice(current.length).split(path.sep).filter(Boolean), ...parts]) {
    current = path.join(current, part);
    try { if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Symbolische Links sind im Setup-Pfad nicht erlaubt.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return path.join(base, relative);
}
export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error('Ungültige Einrichtungsdatei: ' + path.basename(file)); }
}
export function writeFile(root, relative, contents, { backup = true, mode = 0o600 } = {}) {
  const file = below(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (fs.existsSync(file) && backup) {
    const saved = below(root, `.ardai-setup/private/backups/${Date.now()}-${crypto.randomBytes(4).toString('hex')}/${relative}`);
    fs.mkdirSync(path.dirname(saved), { recursive: true, mode: 0o700 });
    fs.copyFileSync(file, saved); fs.chmodSync(saved, 0o600);
  }
  const temp = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  try { fs.writeFileSync(temp, contents, { flag: 'wx', mode }); fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, { force: true }); }
  return file;
}
export const writeJson = (root, relative, value, options) => writeFile(root, relative, JSON.stringify(value, null, 2) + '\n', options);
export function initializeLayout(root, { uid = process.getuid?.(), gid = process.getgid?.() } = {}) {
  if (!path.isAbsolute(root) || !fs.existsSync(root)) throw new Error('ARDAI_ROOT muss als vorhandenes absolutes Installationsverzeichnis eingebunden sein.');
  for (const relative of ['workspace', 'secrets', 'secrets/home', '.ardai-setup', '.ardai-setup/private', CONTROL, STATUS]) {
    const dir = below(root, relative);
    const existed = fs.existsSync(dir);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.getuid?.() === 0 && (!existed || fs.statSync(dir).uid === 0)) fs.chownSync(dir, uid, gid);
    if (!existed || (process.getuid?.() === 0 && fs.statSync(dir).uid === uid)) fs.chmodSync(dir, relative === 'workspace' ? 0o755 : 0o700);
  }
}
export function writable(dir) {
  const file = path.join(dir, '.ardai-write-check-' + crypto.randomBytes(8).toString('hex'));
  try { fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 }); } finally { fs.rmSync(file, { force: true }); }
}
export function installationPaths(root, settings) {
  const project = below(root, settings.projectRelative, 'workspace');
  const worktrees = below(root, settings.worktreesRelative, 'workspace');
  const secrets = below(root, settings.secretsRelative, 'secrets');
  if (project === below(root, 'workspace') || worktrees === project || project.startsWith(worktrees + path.sep) || worktrees.startsWith(project + path.sep)) throw new Error('Projekt und Worktrees müssen getrennte Unterverzeichnisse im Workspace sein.');
  return { project, worktrees, secrets, home: below(root, 'secrets/home') };
}
