import { pathsOverlap } from './util.mjs';

// Aufgabe ohne eigenen Arbeitsbereich: Bereich leer oder nur leere Einträge (Import legt [''] ab). Sie überschneidet sich mit jeder anderen
// Aufgabe und serialisiert damit alle Agenten.
export const hasNoDomain = (task) => !(task.domain || []).some((d) => String(d).replace(/[\\/*]+/g, '').trim());

export const RUNNABLE = new Set(['ready', 'interrupted']);

// Missing dependencies are historical/externally completed tasks, as in the runner.
export function depsDone(task, tasks) {
  return (task.dependsOn || []).every((id) => {
    const dependency = tasks.find((t) => t.id === id);
    return !dependency || dependency.status === 'done';
  });
}

// Stillstand: nichts läuft, nichts ist startbar (auch nicht über Abhängigkeiten), aber der Mensch wird erwartet
// (offene blockierende Fragen, Aufgaben in needs-human/failed). null, wenn kein Stillstand durch Rückfragen vorliegt.
export function stallInfo(tasks, questions = []) {
  const live = tasks.filter((t) => !t.archivedAt);
  if (live.some((t) => t.status === 'running')) return null;
  if (live.some((t) => RUNNABLE.has(t.status) && depsDone(t, tasks))) return null;
  const open = questions.filter((q) => q.blocking && !q.answer && live.some((t) => t.id === q.taskId));
  const waiting = live.filter((t) => ['needs-human', 'failed'].includes(t.status));
  if (!open.length && !waiting.length) return null;
  const waitingIds = new Set([...waiting.map((t) => t.id), ...open.map((q) => q.taskId)]);
  const held = live.filter((t) => RUNNABLE.has(t.status) && !depsDone(t, tasks)).map((t) => t.id);
  return { questions: open.length, waiting: [...waitingIds], heldByDependencies: held };
}

export const describeStall = (s) => `Stillstand: kein Agent läuft, ${s.questions} offene Frage(n) blockieren ${s.waiting.length} Aufgabe(n) (${s.waiting.join(', ')})${s.heldByDependencies.length ? `, ${s.heldByDependencies.length} weitere hängen per Abhängigkeit daran (${s.heldByDependencies.join(', ')})` : ''}.`;

// Selection has no agent/Jira side effects; availability and scope belong to the runner.
// Soft domains (config scheduling.softDomains) are append-only shared areas (route registries, docs, tests):
// tasks that only overlap there may run in parallel; merge conflicts are resolved by the agents.
export function hardDomain(domain, softDomains = []) {
  const norm = (x) => String(x).replace(/\\/g, '/').replace(/\*+$/, '');
  const soft = softDomains.map(norm).filter(Boolean);
  return (domain || []).filter((d) => !soft.some((s) => norm(d).startsWith(s)));
}

export function selectTask(agent, tasks, agents, { inScope = () => true, isAvailable = () => true, busyAgents = new Set(), stealWhenBusy = true, softDomains = [], phaseTestsLockDomains = true, canStart = () => true } = {}) {
  const busy = tasks.filter((t) => t.status === 'running');
  const busyResources = new Set(busy.flatMap((t) => t.resources || []));
  // Phasentests laufen im eigenen Worktree mit eigenem Compose-Projekt: sie sperren (und werden von) keine Codebereiche
  // (config scheduling.phaseTestsLockDomains = false); die Ressource docker serialisiert sie weiterhin.
  const lockDomain = (task) => (task.type === 'phase-test' && !phaseTestsLockDomains ? [] : hardDomain(task.domain, softDomains));
  const prefs = agents[agent].preferredDomains || [];

  const candidates = tasks.filter((t) => {
    if (!inScope(t) || !RUNNABLE.has(t.status) || !depsDone(t, tasks) || !canStart(t)) return false;
    if (busy.some((b) => pathsOverlap(lockDomain(b), lockDomain(t)))) return false;
    if ((t.resources || []).some((r) => busyResources.has(r))) return false;
    if (t.agentPinned && t.preferredAgent !== agent) return false;
    const owner = t.preferredAgent || (t.status === 'interrupted' ? t.lastAgent : null);
    // A task is only held back for its preferred agent while that agent is idle: an agent that is
    // busy (or stuck) must not block free capacity elsewhere.
    if (owner && owner !== agent && agents[owner]?.enabled && isAvailable(owner) && !(stealWhenBusy && busyAgents.has(owner))) return false;
    return true;
  });

  const score = (t) =>
    (t.startBoost || 0) +
    (t.status === 'interrupted' ? 100 : 0) +
    (t.type === 'phase-test' ? -50 : 0) + // Entwicklung zuerst: Phasentests belegen nur Agenten, die sonst frei wären
    (t.preferredAgent === agent ? 20 : 0) +
    (t.domain.some((d) => prefs.some((p) => d.startsWith(p))) ? 10 : 0);
  return candidates.sort((a, b) => score(b) - score(a))[0] || null;
}
