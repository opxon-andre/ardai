import { nowIso } from './util.mjs';

// Zustandsabgleich zwischen zwei ardai-Instanzen (z. B. lokal und Remote-Server). Kein dauerhafter Sync:
// Aufgaben und Entwürfe wandern bewusst von einer Seite zur anderen. Den Code tragen die Git-Branches
// (sie liegen auf dem Remote); übertragen wird nur das Verzeichnis der Arbeit (Aufgaben, Fragen, Entwürfe).
// Dieses Modul enthält nur Daten und Regeln, keine Netz- oder Dateizugriffe.

export const BUNDLE_FORMAT = 'ardai-state';
export const BUNDLE_VERSION = 1;
export const HANDED_OVER = 'handed-over';

// Reihenfolge der Fortschrittsstufen: die weiter fortgeschrittene Seite gewinnt, die andere bleibt unberührt.
const RANK = { [HANDED_OVER]: 0, ready: 1, blocked: 1, stopped: 2, 'needs-human': 2, interrupted: 2, failed: 2, running: 2, done: 3 };
const rank = (task) => (task.archivedAt ? 3 : RANK[task.status] ?? 1);

// Diese Aufgaben werden an der Quelle gesperrt; fertige braucht niemand mehr zu sperren.
export const LOCKABLE = new Set(['ready', 'blocked', 'stopped', 'needs-human', 'interrupted', 'failed']);

// Nur dieser Rechner kennt sie: Agent-Sitzungen zum Wiederaufnehmen und die aktuelle Agentenbelegung.
const MACHINE_LOCAL = ['sessions', 'assignedAgent'];

const clone = (value) => JSON.parse(JSON.stringify(value));

// partial: laufende Aufgaben bleiben draußen und werden in `pending` gemeldet (fortlaufende Übernahme).
// branches: { <Aufgabe>: true|false } – ob die Quelle für die Aufgabe einen Branch hat (und damit Arbeit, die ankommen muss).
export function exportBundle({ state, drafts = [], remoteUrl = null, label = null, partial = false, branches = {}, now = nowIso() }) {
  const running = state.tasks.filter((task) => task.status === 'running');
  if (running.length && !partial) throw new Error(`Es laufen noch Aufgaben (${running.map((task) => task.id).join(', ')}). Erst stoppen, damit ihre Arbeit auf dem Branch gesichert ist.`);
  const tasks = state.tasks.filter((task) => task.status !== HANDED_OVER && task.status !== 'running').map((task) => {
    const copy = clone(task);
    for (const key of MACHINE_LOCAL) delete copy[key];
    if (Object.hasOwn(branches, task.id)) copy.hasBranch = Boolean(branches[task.id]);
    return copy;
  });
  const ids = new Set(tasks.map((task) => task.id));
  return {
    format: BUNDLE_FORMAT, version: BUNDLE_VERSION, exportedAt: now, source: label, remoteUrl,
    tasks, pending: running.map((task) => task.id),
    questions: clone((state.questions || []).filter((q) => ids.has(q.taskId))),
    drafts: clone(drafts.filter((d) => d.status !== 'discarded' && !d.handedOverAt)),
  };
}

export function checkBundle(bundle) {
  if (!bundle || bundle.format !== BUNDLE_FORMAT) throw new Error('Kein ardai-Zustandspaket.');
  if (bundle.version !== BUNDLE_VERSION) throw new Error(`Zustandspaket Version ${bundle.version} wird nicht unterstützt (erwartet ${BUNDLE_VERSION}).`);
  if (!Array.isArray(bundle.tasks) || !Array.isArray(bundle.questions) || !Array.isArray(bundle.drafts)) throw new Error('Zustandspaket unvollständig.');
  for (const task of bundle.tasks) if (!task || typeof task.id !== 'string' || !task.id) throw new Error('Zustandspaket enthält eine Aufgabe ohne ID.');
  for (const draft of bundle.drafts) if (!draft || !/^[A-Za-z0-9._-]+$/.test(String(draft.id))) throw new Error('Zustandspaket enthält einen Entwurf mit ungültiger ID.');
  return bundle;
}

// Gleiches Repository auf beiden Seiten? Der Projekt-Hash hängt vom Pfad ab und taugt nicht; die Remote-URL schon.
export const normalizeRemote = (url) => String(url || '').trim().toLowerCase().replace(/^(?:https?:\/\/|ssh:\/\/|git@)/, '').replace(/^[^@/]+@/, '').replace(':', '/').replace(/\.git$/, '').replace(/\/+$/, '');
export function sameRepository(a, b) {
  return Boolean(a && b) && normalizeRemote(a) === normalizeRemote(b);
}

// Vorschau und Anwendung in einem: mit apply=false bleibt state unverändert.
// Ergebnis: { added, updated, kept, conflicts, drafts: { added, updated, kept, conflicts }, imported: [Aufgaben-IDs] }
export function mergeBundle(state, localDrafts, bundle, { apply = false, now = nowIso() } = {}) {
  checkBundle(bundle);
  const target = apply ? state : clone(state);
  const report = { added: [], updated: [], kept: [], conflicts: [], drafts: { added: [], updated: [], kept: [], conflicts: [] }, imported: [] };
  const byId = new Map(target.tasks.map((task) => [task.id, task]));

  for (const incoming of bundle.tasks) {
    if (incoming.status === HANDED_OVER) continue; // lebt anderswo
    const fresh = clone(incoming);
    for (const key of MACHINE_LOCAL) delete fresh[key];
    if (fresh.status === 'running') fresh.status = 'interrupted';
    // Für die Übergabe gestoppt: auf der Zielseite fortsetzbar statt "gestoppt".
    if (fresh.resumeOnImport) { if (['stopped', 'interrupted'].includes(fresh.status)) fresh.status = 'interrupted'; delete fresh.resumeOnImport; }
    const local = byId.get(fresh.id);
    if (!local) {
      target.tasks.push(fresh);
      byId.set(fresh.id, fresh);
      report.added.push(fresh.id);
      report.imported.push(fresh.id);
    } else if (rank(fresh) > rank(local)) {
      // Lokale Maschinenfelder bleiben; alles Fachliche kommt von der weiter fortgeschrittenen Seite.
      const machine = Object.fromEntries(MACHINE_LOCAL.filter((key) => local[key] !== undefined).map((key) => [key, local[key]]));
      for (const key of Object.keys(local)) delete local[key];
      Object.assign(local, fresh, machine);
      delete local.handedOver;
      report.updated.push(fresh.id);
      report.imported.push(fresh.id);
    } else if (rank(fresh) === rank(local) && fresh.status !== local.status) {
      report.conflicts.push({ id: fresh.id, local: local.status, incoming: fresh.status });
    } else {
      report.kept.push(fresh.id);
      // Gleicher Stand auf beiden Seiten gilt als übernommen: die Quelle darf sperren.
      if (rank(fresh) === rank(local) && fresh.status === local.status) report.imported.push(fresh.id);
    }
  }

  // Fragen übernehmen nur für Aufgaben, die gerade angekommen oder aktualisiert sind. Die Nummern gehören
  // jeder Seite für sich, deshalb bekommen übernommene Fragen frische Nummern.
  const took = new Set([...report.added, ...report.updated]);
  target.questions ||= [];
  target.nextQuestion ||= 1;
  for (const id of took) target.questions = target.questions.filter((q) => q.taskId !== id);
  for (const q of bundle.questions.filter((x) => took.has(x.taskId))) target.questions.push({ ...clone(q), id: `Q${target.nextQuestion++}` });

  const draftById = new Map(localDrafts.map((d) => [d.id, d]));
  const writeDrafts = [];
  for (const incoming of bundle.drafts) {
    const local = draftById.get(incoming.id);
    if (!local) { report.drafts.added.push(incoming.id); writeDrafts.push(clone(incoming)); }
    else if (local.createdAt !== incoming.createdAt) report.drafts.conflicts.push({ id: incoming.id, reason: 'gleiche ID, aber verschiedene Entwürfe' });
    else if ((incoming.updatedAt || '') > (local.updatedAt || '')) { report.drafts.updated.push(incoming.id); writeDrafts.push(clone(incoming)); }
    else report.drafts.kept.push(incoming.id);
  }
  return { report, drafts: writeDrafts, state: target, at: now };
}

// Gibt Aufgaben an die andere Seite ab: sie bleiben als Platzhalter stehen und werden hier nicht mehr gestartet.
export function releaseTasks(state, ids, { to = null, now = nowIso() } = {}) {
  const released = [];
  const skipped = [];
  for (const id of ids) {
    const task = state.tasks.find((x) => x.id === id);
    if (!task) { skipped.push({ id, reason: 'unbekannt' }); continue; }
    if (task.status === 'running') { skipped.push({ id, reason: 'läuft noch' }); continue; }
    if (task.status === HANDED_OVER) { skipped.push({ id, reason: 'bereits übergeben' }); continue; }
    if (task.archivedAt || !LOCKABLE.has(task.status)) { skipped.push({ id, reason: `Status ${task.status} braucht keine Sperre` }); continue; }
    task.handedOver = { at: now, to, previousStatus: task.status };
    task.status = HANDED_OVER;
    delete task.assignedAgent;
    released.push(id);
  }
  return { released, skipped };
}

export function formatReport(report) {
  const part = (label, list) => (list.length ? `${label}: ${list.join(', ')}` : null);
  const lines = [
    part('Aufgaben neu', report.added), part('Aufgaben aktualisiert', report.updated), part('Aufgaben unverändert', report.kept),
    ...report.conflicts.map((c) => `Konflikt ${c.id}: hier ${c.local}, dort ${c.incoming} – hier bleibt es (Status gleich weit fortgeschritten)`),
    part('Entwürfe neu', report.drafts.added), part('Entwürfe aktualisiert', report.drafts.updated),
    ...report.drafts.conflicts.map((c) => `Konflikt Entwurf ${c.id}: ${c.reason} – nicht übernommen`),
  ].filter(Boolean);
  return lines.length ? lines.join('\n') : 'Nichts zu übertragen.';
}

// ---------------------------------------------------------------- Geplante Übergabe ("Feierabend")
// state.transfer = { to, since, tries, retryAt, lastError }. Solange er gesetzt ist, startet die Instanz nichts
// Neues; sobald kein Agent mehr läuft, wird übertragen. Fehlschläge wiederholen mit wachsendem Abstand.
const RETRY_MIN_MS = 30_000;
const RETRY_MAX_MS = 15 * 60_000;

// via 'pull': die Gegenseite holt ab (Sperre ohne eigenes Senden); sonst sendet diese Instanz selbst.
export function scheduleTransfer(state, { to, via = 'push', now = nowIso() }) {
  if (state.transfer) throw new Error(`Eine Übergabe an ${state.transfer.to} ist bereits geplant. Erst abbrechen.`);
  state.transfer = { to, via, since: now, tries: 0, retryAt: null, lastError: null };
  return state.transfer;
}

export function cancelTransfer(state) {
  const plan = state.transfer || null;
  state.transfer = null;
  return plan;
}

export function transferDue(state, { running, now = Date.now() }) {
  const plan = state.transfer;
  return Boolean(plan) && plan.via !== 'pull' && running === 0 && (!plan.retryAt || Date.parse(plan.retryAt) <= now);
}

export function failTransfer(state, message, { now = Date.now() } = {}) {
  const plan = state.transfer;
  if (!plan) return null;
  plan.tries += 1;
  plan.lastError = String(message).slice(0, 500);
  plan.retryAt = new Date(now + Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (plan.tries - 1))).toISOString();
  return plan;
}

export function completeTransfer(state, { imported, released, now = nowIso() }) {
  const plan = state.transfer;
  state.lastTransfer = { at: now, to: plan?.to ?? null, imported, released };
  state.transfer = null;
  return state.lastTransfer;
}
