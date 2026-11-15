import fs from 'node:fs';
import path from 'node:path';
import { initializeLayout, below, readJson, writeJson, writeFile, CONTROL, STATUS } from '../lib/setup-files.mjs';
import { configuredSetupProject } from '../lib/setup-detection.mjs';
import { startSetup } from '../lib/setup-server.mjs';

export async function runSetupService({ force = false, env = process.env } = {}) {
  const root = env.ARDAI_ROOT;
  if (!root) throw new Error('Für den Einrichtungsdienst ARDAI_ROOT setzen und dieses Basisverzeichnis einbinden.');
  const uid = Number(env.ARDAI_UID || 1000), gid = Number(env.ARDAI_GID || 1000);
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(gid) || gid < 0) throw new Error('ARDAI_UID muss ein nicht privilegierter Benutzer sein; UID/GID numerisch angeben.');
  initializeLayout(root, { uid, gid });
  fs.rmSync(below(root, `${STATUS}/setup-ready`), { force: true });
  if (process.getuid?.() === 0) { process.setgroups([]); process.setgid(gid); process.setuid(uid); }
  const installed = readJson(below(root, `${CONTROL}/installation.json`));
  const request = readJson(below(root, `${CONTROL}/request.json`));
  const legacy = env.ARDAI_PROJECT_DIR || path.join(root, 'workspace/project');
  const projectDir = installed?.projectDir || legacy;
  const configured = configuredSetupProject(projectDir, env);
  if (!force && request?.action !== 'setup' && configured) {
    console.log('ardai: Projektkonfiguration vorhanden (' + projectDir + '). Der Einrichtungsassistent wird übersprungen.');
    writeFile(root, `${STATUS}/setup-ready`, 'ready\n', { backup: false });
    const earliestExit = Date.now() + 3000;
    await new Promise((resolve) => {
      const timer = setInterval(() => {
        const runtime = readJson(below(root, `${STATUS}/runtime.json`));
        if (Date.now() >= earliestExit && runtime && ['ready', 'error', 'setup', 'busy'].includes(runtime.state)) { clearInterval(timer); resolve(); }
      }, 500);
    });
    return;
  }
  console.log(!configured ? 'ardai: Keine nutzbare Projektkonfiguration vorhanden. Der Einrichtungsassistent wird gestartet; vorhandene Secrets bleiben erhalten.' : 'ardai: Einrichtungsassistent ausdrücklich angefordert.');
  env.HOME = below(root, 'secrets/home');
  let wizard;
  try { wizard = await startSetup({ root, env, onFinish: () => process.exit(0) }); }
  catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    let existing;
    try { existing = await fetch(`http://127.0.0.1:${env.ARDAI_SETUP_PORT || 4712}/healthz`, { signal: AbortSignal.timeout(1500), redirect: 'error' }).then((response) => response.json()); } catch { /* occupied by another service */ }
    if (existing?.service !== 'ardai-setup') throw new Error('Der Setup-Port ist bereits durch einen anderen Dienst belegt. ARDAI_SETUP_PORT ändern.');
    writeFile(root, `${STATUS}/setup-ready`, 'ready\n', { backup: false });
    console.log('Der Einrichtungsdienst läuft bereits. Setup-Link aus dessen Logs verwenden.');
    return;
  }
  writeJson(root, `${CONTROL}/request.json`, { action: 'setup', at: new Date().toISOString() }, { backup: false });
  writeFile(root, `${STATUS}/setup-ready`, 'ready\n', { backup: false });
  const stop = () => wizard.server.close(() => process.exit(0));
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
