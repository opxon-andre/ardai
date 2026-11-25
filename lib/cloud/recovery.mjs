import fs from 'node:fs';
import path from 'node:path';

// Übernahme einer Aufgabe von einem anderen Worker (ardai cloud, Schritt 4): "Der Branch ist die Wahrheit".
// 1. Checkpoint: Der Worker sichert den Stand laufender Aufgaben alle paar Minuten unter refs/ardai/wip/<Aufgabe> (auch Ungespeichertes, mit
//    dem Branch-Kopf als Elternteil) und pusht ihn. Der Übernehmende holt ihn und setzt den Arbeitsbaum darauf, wenn er zum Branch passt.
// 2. Handoff: Die Zentrale hält den letzten Handoff-Text samt letztem gepushten Commit. Steckt dieser Commit im Branch, gilt der Text der
//    Zentrale (er kann Einträge enthalten, die nie committet wurden); sonst bleibt der Handoff des Branches.
// Frisch gestartet wird nur, wenn es den Branch nicht gibt (das entscheidet checkoutTaskBranch).
// `git` ist die Git-Hilfe des Orchestrators: git.git(cwd, args, { check: false }) liefert { code, stdout }.

const sha = (v) => /^[0-9a-f]{7,64}$/.test(String(v || ''));

// Stand des Vorgängers übernehmen. Gibt zurück, was geschehen ist (für die Notiz an der Aufgabe).
export function restoreFromCheckpoint({ git, wt, taskId, remote = 'origin' }) {
  const g = (args) => git.git(wt, args, { check: false });
  if (g(['fetch', '-q', remote, `+refs/ardai/wip/${taskId}:refs/ardai/wip-remote/${taskId}`]).code !== 0) return { restored: false, reason: 'kein Checkpoint in der Zentrale-Remote' };
  const wip = g(['rev-parse', '--verify', '--quiet', `refs/ardai/wip-remote/${taskId}^{commit}`]);
  if (wip.code !== 0 || !sha(wip.stdout)) return { restored: false, reason: 'kein Checkpoint' };
  const parent = g(['rev-parse', '--verify', '--quiet', `${wip.stdout}^`]);
  const head = g(['rev-parse', 'HEAD']).stdout;
  if (parent.code !== 0) return { restored: false, reason: 'Checkpoint ohne Elternteil' };
  if (g(['status', '--porcelain']).stdout) return { restored: false, reason: 'Arbeitsbaum nicht sauber' };
  if (parent.stdout !== head) {
    // Der Vorgänger hatte lokal weitere Commits, die nur über den Checkpoint angekommen sind: den Branch dorthin vorspulen.
    if (g(['merge-base', '--is-ancestor', head, parent.stdout]).code !== 0) return { restored: false, reason: 'Branch und Checkpoint sind auseinandergelaufen' };
    if (g(['merge', '--ff-only', '-q', parent.stdout]).code !== 0) return { restored: false, reason: 'Vorspulen auf den Checkpoint scheiterte' };
  }
  // Arbeitsbaum auf den Checkpoint setzen (auch gelöschte Dateien), die Änderungen bleiben unversioniert.
  if (g(['read-tree', '-m', '-u', 'HEAD', wip.stdout]).code !== 0) return { restored: false, reason: 'Checkpoint ließ sich nicht anwenden' };
  g(['reset', '-q']);
  return { restored: true, commit: wip.stdout.slice(0, 8), advanced: parent.stdout !== head };
}

// Handoff der Zentrale in den Arbeitsbaum legen, wenn sein Commit im Branch steckt (oder der Branch noch keinen Handoff hat).
export function applyCenterHandoff({ git, wt, taskId, saved }) {
  if (!saved?.text) return { applied: false, reason: 'kein Handoff in der Zentrale' };
  const file = path.join(wt, '.handoff', `${taskId}.md`);
  const have = fs.existsSync(file);
  const inBranch = sha(saved.commit) && git.git(wt, ['merge-base', '--is-ancestor', saved.commit, 'HEAD'], { check: false }).code === 0;
  if (have && !inBranch) return { applied: false, reason: `Commit ${String(saved.commit || '?').slice(0, 8)} steckt nicht im Branch; der Handoff des Branches bleibt` };
  if (have && fs.readFileSync(file, 'utf8') === saved.text) return { applied: false, reason: 'Handoff unverändert' };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, saved.text, 'utf8');
  return { applied: true, branchHadNone: !have };
}

export const handoffsDir = (runtimeDir) => path.join(runtimeDir, 'cloud-handoffs');
export function saveHandoff(runtimeDir, key, handoff) {
  const dir = handoffsDir(runtimeDir); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(handoff), { mode: 0o600 });
}
export function loadHandoff(runtimeDir, key) { try { return JSON.parse(fs.readFileSync(path.join(handoffsDir(runtimeDir), `${key}.json`), 'utf8')); } catch { return null; } }
export function dropHandoff(runtimeDir, key) { fs.rmSync(path.join(handoffsDir(runtimeDir), `${key}.json`), { force: true }); }
