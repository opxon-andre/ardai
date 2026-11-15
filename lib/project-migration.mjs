import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadProject } from './project.mjs';
import { dataDir, dataFile, prepareDataDirectory } from './project-layout.mjs';
import { readJson, writeJsonAtomic } from './util.mjs';
import { withFileLock } from './file-lock.mjs';

const alive = (pid) => {
  if (!(Number(pid) > 0)) return false;
  try { process.kill(Number(pid), 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
};
export function migrateProjectLayout({ cwd = process.cwd(), env = process.env, dryRun = false } = {}) {
  const project = loadProject({ cwd, env, allowMigration: true });
  const root = project.repoRoot, target = dataDir(root), original = fs.readFileSync(project.projectFile);
  const originalMode = fs.statSync(project.projectFile).mode & 0o777;
  const modern = path.dirname(project.projectFile) === target;
  const config = JSON.parse(original);
  const runtime = project.runtimeDir;
  if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('.ardai darf kein symbolischer Link sein.');
  // Conservative across PID namespaces: a runner lock/running task is enough to refuse.
  const state = readJson(project.stateFile, {});
  const endpoint = readJson(path.join(runtime, 'ui-endpoint.json'), {});
  const drafts = path.join(runtime, 'drafts');
  const activeDraft = fs.existsSync(drafts) && fs.readdirSync(drafts).filter((f) => f.endsWith('.json')).some((f) => alive(readJson(path.join(drafts, f), {})?.job?.pid));
  if (fs.existsSync(project.lockFile) || state.tasks?.some((t) => t.status === 'running') || alive(endpoint.pid) || activeDraft || ['serve', 'run', 'work'].some((cmd) => fs.existsSync(path.join(runtime, cmd + '.pid')) && alive(fs.readFileSync(path.join(runtime, cmd + '.pid'), 'utf8')))) throw new Error('Projekt ist noch aktiv. Runner, Agenten und Oberfläche regulär beenden; erst danach die Ablage migrieren.');
  if (modern) {
    if (fs.existsSync(path.join(root, path.basename(project.projectFile)))) throw new Error('Alte und neue Projektkonfiguration existieren gleichzeitig. Vor der Migration den Konflikt auflösen.');
    return { already: true, moved: [], directory: target };
  }
  if (env.ORCHESTRATOR_CONFIG) throw new Error('Layout-Migration mit ORCHESTRATOR_CONFIG ist nicht automatisch möglich. Projekt-Overrides zuerst prüfen.');
  const plan = [];
  const add = (source, destination) => {
    if (!fs.lstatSync(source, { throwIfNoEntry: false }) || source === destination) return;
    const relative = path.relative(root, source);
    if (!relative) throw new Error('Das gesamte Projektverzeichnis darf nicht als Laufzeitordner migriert werden.');
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('Externe Datenpfade müssen vor der Migration manuell angepasst werden.');
    let current = root;
    for (const part of relative.split(path.sep)) { current = path.join(current, part); if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Symbolische Links werden nicht automatisch migriert.'); }
    if (fs.lstatSync(destination, { throwIfNoEntry: false })) throw new Error('Migrationsziel existiert bereits: ' + destination);
    if (!plan.some((item) => item.from === source)) plan.push({ from: source, to: destination });
  };
  add(project.projectFile, dataFile(root, path.basename(project.projectFile)));
  for (const name of ['.ardai.env', 'ardai.instances.json', project.config.brand.protocolAddendum, ...project.config.brand.legacyNames.protocolFiles, '.handoff', '.orchestrator-run']) add(path.join(root, name), dataFile(root, name));
  add(runtime, dataFile(root, '.orchestrator'));
  const relativeResults = path.relative(runtime, project.resultsDir);
  const resultsWithinRuntime = relativeResults !== '..' && !relativeResults.startsWith('..' + path.sep) && !path.isAbsolute(relativeResults);
  if (!resultsWithinRuntime) add(project.resultsDir, dataFile(root, 'results'));
  const nextConfig = { ...config, runtimeDir: '.orchestrator', resultsDir: resultsWithinRuntime ? path.join('.orchestrator', relativeResults).split(path.sep).join('/') : 'results' };
  // A configured protocol path is still repo-relative after moving the file.
  if (config.protocolAddendum && plan.some((item) => item.from === path.resolve(root, config.protocolAddendum))) nextConfig.protocolAddendum = path.posix.join('.ardai', path.basename(config.protocolAddendum));
  if (dryRun) return { directory: target, moved: plan, dryRun: true };
  prepareDataDirectory(root);
  return withFileLock(path.join(target, 'migration'), () => {
    const backup = dataFile(root, path.join('.migration-backup', crypto.randomUUID(), path.basename(project.projectFile)));
    fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 }); fs.writeFileSync(backup, original, { mode: 0o600 });
    const moved = [];
    try {
      for (const item of plan) {
        if (fs.lstatSync(item.to, { throwIfNoEntry: false })) throw new Error('Migrationsziel wurde zwischenzeitlich angelegt: ' + item.to);
        fs.mkdirSync(path.dirname(item.to), { recursive: true }); fs.renameSync(item.from, item.to); moved.push(item);
      }
      writeJsonAtomic(dataFile(root, path.basename(project.projectFile)), nextConfig, { mode: originalMode });
      const privateEnv = dataFile(root, '.ardai.env');
      if (fs.existsSync(privateEnv)) fs.chmodSync(privateEnv, 0o600);
      return { directory: target, moved, backup };
    } catch (error) {
      for (const item of moved.reverse()) fs.renameSync(item.to, item.from);
      fs.writeFileSync(project.projectFile, original); fs.chmodSync(project.projectFile, originalMode);
      throw error;
    }
  });
}
