import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { managedInstallation, applyManagedEnvironment } from '../lib/setup-managed.mjs';
import { configuredSetupProject } from '../lib/setup-detection.mjs';
import { loadProject } from '../lib/project.mjs';

const alive = (pid) => { try { if (!(Number(pid) > 0)) return false; process.kill(Number(pid), 0); return true; } catch { return false; } };
function read(file, fallback = null) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
export function safeToPause(project) {
  if (!project) return true;
  const lock = path.join(project.runtimeDir, 'run.lock');
  if (fs.existsSync(lock) && alive(fs.readFileSync(lock, 'utf8').trim())) return false;
  const state = read(project.stateFile, {});
  if (state.tasks?.some((task) => alive(task.pid))) return false;
  const drafts = path.join(project.runtimeDir, 'drafts');
  if (fs.existsSync(drafts)) for (const file of fs.readdirSync(drafts).filter((name) => name.endsWith('.json'))) if (alive(read(path.join(drafts, file), {})?.job?.pid)) return false;
  return true;
}
export async function runManagedRuntime({ env = process.env, args = ['serve', '--no-open'], intervalMs = 500 } = {}) {
  const control = env.ARDAI_SETUP_CONTROL, statusDir = env.ARDAI_SETUP_STATUS;
  if (!control || !statusDir) throw new Error('Verwalteter Start benötigt die Mounts der neuen Compose-Vorlage.');
  const entrypoint = fileURLToPath(new URL('./entrypoint.mjs', import.meta.url));
  let child, project, currentKey, failedKey, busy = false, stopping = false;
  const status = (value) => {
    fs.mkdirSync(statusDir, { recursive: true });
    const file = path.join(statusDir, 'runtime.json'), temp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, JSON.stringify({ ...value, at: new Date().toISOString() }), { mode: 0o600 }); fs.renameSync(temp, file);
  };
  status({ state: 'waiting' });
  const tick = async () => {
    if (busy || stopping) return;
    busy = true;
    try {
      const request = read(path.join(control, 'request.json'), {});
      if (request.action === 'setup') {
        if (child) {
          if (!safeToPause(project)) { status({ state: 'busy', message: 'Ein Runner oder Agent ist noch aktiv. Bitte im bisherigen ardai regulär beenden.' }); return; }
          const processToStop = child;
          processToStop.kill('SIGTERM');
          await new Promise((resolve) => processToStop.once('exit', resolve));
          child = null; currentKey = null;
        }
        status({ state: 'setup', projectDir: project?.repoRoot, message: 'Einrichtung kann fortgesetzt werden.' }); return;
      }
      let data = managedInstallation(env);
      if (!data && configuredSetupProject(env.ARDAI_PROJECT_DIR, env)) {
        data = { projectDir: env.ARDAI_PROJECT_DIR, env: {}, revision: 'existing' };
      }
      if (data && !child && !configuredSetupProject(data.projectDir, data.revision === 'existing' ? env : applyManagedEnvironment(data, { ...env }))) data = null;
      if (!data) { status({ state: 'waiting', message: 'Noch keine fertige Konfiguration. Einrichtungsdienst auf Port ' + (env.ARDAI_SETUP_PORT || 4712) + ' öffnen.' }); return; }
      const key = data.revision + ':' + (request.nonce || 'boot');
      if (child && currentKey !== key) {
        if (!safeToPause(project)) { status({ state: 'busy', message: 'Vor einem Neustart laufende Aufträge regulär beenden.' }); return; }
        const previous = child; previous.kill('SIGTERM'); await new Promise((resolve) => previous.once('exit', resolve)); child = null;
      }
      if (child || failedKey === key) return;
      const childEnv = { ...env, ARDAI_SETUP_CHILD: '1' };
      if (data.revision !== 'existing') applyManagedEnvironment(data, childEnv);
      project = loadProject({ cwd: data.projectDir, env: childEnv });
      status({ state: 'starting', revision: data.revision, port: Number(childEnv.ARDAI_UI_PORT || project.config.ui.port) });
      currentKey = key;
      child = spawn(process.execPath, [entrypoint, ...args], { cwd: data.projectDir, env: childEnv, stdio: 'inherit', windowsHide: true });
      const started = child;
      started.once('error', () => { failedKey = key; child = null; status({ state: 'error', message: 'ardai konnte nicht gestartet werden. Container-Logs prüfen.' }); });
      started.once('exit', (code) => {
        if (child !== started) return;
        child = null;
        if (read(path.join(control, 'request.json'), {}).action === 'setup' || stopping) return;
        failedKey = key; status({ state: 'error', message: `ardai wurde beendet (Exit ${code}). Container-Logs prüfen und Start im Assistenten erneut anstoßen.` });
      });
      // Health confirms the new service, not merely a successfully spawned process.
      const listenPort = Number(childEnv.ARDAI_UI_PORT || project.config.ui.port);
      const deadline = Date.now() + 30000;
      while (child === started && Date.now() < deadline && !stopping) {
        try {
          const response = await fetch(`http://127.0.0.1:${listenPort}/healthz`, { signal: AbortSignal.timeout(700), redirect: 'error' });
          if (response.ok && (await response.text()).trim() === 'ok') { status({ state: 'ready', revision: data.revision, port: listenPort }); return; }
        } catch { /* startup is still in progress */ }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (child === started) status({ state: 'error', message: 'ardai antwortet noch nicht. Port, Bind-Adresse und Container-Logs prüfen.' });
    } catch (error) { status({ state: 'error', message: error.message }); }
    finally { busy = false; }
  };
  const timer = setInterval(tick, intervalMs);
  const stop = () => { stopping = true; clearInterval(timer); if (child) { child.once('exit', () => process.exit(0)); child.kill('SIGTERM'); } else process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  await tick();
}
