// "Start" für eine einzelne Aufgabe: sofort starten oder an die Spitze der Warteschlange setzen, mit verständlichen
// Hinweisen, wenn sie nicht starten kann, und mit dem Abhängigkeitsbaum bei offenen Vorbedingungen. Reine Funktionen.
import { RUNNABLE, depsDone, hardDomain } from './planning.mjs';
import { pathsOverlap } from './util.mjs';

const ACTIVE = (t) => !t.archivedAt;

// Baum der Vorbedingungen. Reihenfolge `order`: Vorbedingungen vor der Aufgabe, die dahinterstehen (Abhängigkeitsreihenfolge).
export function dependencyTree(task, tasks, seen = new Set()) {
  const nodes = [];
  for (const id of task.dependsOn || []) {
    const dep = tasks.find((t) => t.id === id);
    if (!dep) continue; // unbekannt = historisch erledigt, wie im Runner
    if (seen.has(id)) { nodes.push({ id, status: dep.status, repeated: true, children: [] }); continue; }
    seen.add(id);
    nodes.push({ id, status: dep.status, title: dep.title, children: dependencyTree(dep, tasks, seen) });
  }
  return nodes;
}

export function openDependencyOrder(tree) {
  const order = [];
  const walk = (nodes) => {
    for (const n of nodes) {
      walk(n.children);
      if (n.status !== 'done' && !order.includes(n.id)) order.push(n.id);
    }
  };
  walk(tree);
  return order;
}

export function formatTree(tree, indent = '') {
  return tree.map((n) => `${indent}- ${n.id} [${n.status}]${n.repeated ? ' (siehe oben)' : ''}${BLOCKED.has(n.status) ? ' ⚠ blockiert' : ''}\n${formatTree(n.children, `${indent}  `)}`.trimEnd()).join('\n');
}

const BLOCKED = new Set(['failed', 'needs-human', 'stopped']);

// ctx: { questions, agents: { name: { enabled, available, blockedUntil, busy } }, softDomains, cli }
export function planStart(task, tasks, ctx = {}) {
  const cli = ctx.cli || 'ardai';
  const reasons = [];
  const why = (text, hint) => reasons.push(hint ? `${text} → ${hint}` : text);
  if (!task) return { ok: false, reasons: ['Unbekannte Aufgabe.'] };
  if (task.status === 'running') return { ok: false, reasons: [`${task.id} läuft bereits${task.assignedAgent ? ` (${task.assignedAgent})` : ''}.`] };
  if (task.status === 'done') return { ok: false, reasons: [`${task.id} ist bereits fertig.`] };
  if (task.archivedAt) return { ok: false, reasons: [`${task.id} ist archiviert → "${cli} unarchive ${task.id}", danach starten.`] };

  const openQ = (ctx.questions || []).filter((q) => q.taskId === task.id && q.blocking && !q.answer);
  if (openQ.length) why(`Offene blockierende Frage(n): ${openQ.map((q) => q.id).join(', ')}`, `zuerst beantworten (${cli} answer ${openQ[0].id} "<Antwort>" oder in der Oberfläche)`);
  if (task.status === 'stopped') why(`${task.id} wurde gestoppt`, `"${cli} retry ${task.id}" setzt sie fort`);
  if (['failed', 'needs-human'].includes(task.status) && !openQ.length) why(`${task.id} steht auf ${task.status}`, `"${cli} retry ${task.id}"${task.needsForce ? ' --force' : ''} nach Klärung der Ursache`);
  if (task.budgetReview) why('Die Budgetprüfung läuft noch', 'Ergebnis abwarten');
  if (reasons.length) return { ok: false, reasons };

  const tree = dependencyTree(task, tasks);
  const openDeps = openDependencyOrder(tree);
  const blockedDeps = openDeps.filter((id) => BLOCKED.has(tasks.find((t) => t.id === id)?.status));
  return { ok: true, tree, openDeps, blockedDeps, needsDecision: openDeps.length > 0, runnable: RUNNABLE.has(task.status) };
}

// Warum startet die Aufgabe nicht sofort? Liefert Hinweise (kann leer sein = sie startet beim nächsten Takt).
export function startObstacles(task, tasks, ctx = {}) {
  const out = [];
  if (!depsDone(task, tasks)) out.push('Offene Vorbedingungen');
  const running = tasks.filter((t) => t.status === 'running' && t.id !== task.id);
  const mine = hardDomain(task.domain, ctx.softDomains || []);
  for (const r of running) if (pathsOverlap(hardDomain(r.domain, ctx.softDomains || []), mine)) out.push(`Bereichskonflikt mit laufender Aufgabe ${r.id} → nach ${r.id} starten`);
  const agents = Object.entries(ctx.agents || {}).filter(([, a]) => a.enabled !== false);
  const pinned = task.agentPinned && task.preferredAgent ? agents.filter(([n]) => n === task.preferredAgent) : agents;
  const free = pinned.filter(([, a]) => a.available && !a.busy);
  if (!free.length) {
    const blocked = pinned.filter(([, a]) => a.blockedUntil);
    if (blocked.length) out.push(`Agent gesperrt: ${blocked.map(([n, a]) => `${n} bis ${new Date(a.blockedUntil).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`).join(', ')}${task.agentPinned ? '' : ' → anderer Agent kann übernehmen'}`);
    else if (pinned.length) out.push(`Alle passenden Agenten sind belegt (${pinned.map(([n]) => n).join(', ')})`);
    else out.push('Kein aktivierter Agent verfügbar');
  }
  return out;
}

// Rangbonus für die Auswahl: spätere Start-Anforderungen vor früheren, Vorbedingungen vor der Aufgabe selbst.
export function startBoosts(order, seq) {
  return Object.fromEntries(order.map((id, i) => [id, 1000 + seq * 100 + (order.length - i)]));
}
