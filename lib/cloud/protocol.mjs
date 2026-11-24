// ardai cloud: Nachrichten zwischen Worker und Zentrale (Protokoll v1, JSON über HTTPS, immer vom Worker aus).
// Dieses Modul prüft und bereinigt nur Daten; es greift weder auf Netz noch auf Dateien zu. Alles, was ein Worker sendet, ist
// Anzeigedaten: Die Zentrale führt nichts daraus aus, begrenzt Längen und Mengen und verwirft Unbekanntes.

export const PROTOCOL_VERSION = 1;
export const STATUS_INTERVAL_MS = 60_000;     // Lebenszeichen und aktuelle Arbeit
export const TASKS_INTERVAL_MS = 180_000;     // vollständige Aufgabenliste
export const UNREACHABLE_AFTER_MS = 2.5 * STATUS_INTERVAL_MS; // zwei verpasste Berichte plus Spielraum
export const MAX_BODY_CHARS = 600_000;

const LIMITS = { tasks: 500, running: 50, agents: 20, projects: 50, trackers: 10, problems: 20, events: 50 };
const clip = (value, max = 200) => (typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, max) : '');
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
const iso = (value) => { const t = Date.parse(value); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const list = (value, max) => (Array.isArray(value) ? value.slice(0, max) : []);
const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

export const FAMILY = /^[a-z][a-z0-9-]{0,30}$/;
const family = (value) => (typeof value === 'string' && FAMILY.test(value) ? value : '');

export function cleanCapabilities(raw) {
  const c = obj(raw);
  const agents = list(c.agents, LIMITS.agents).map((a) => ({ name: clip(obj(a).name, 40), family: family(obj(a).family) })).filter((a) => a.name && a.family);
  const families = {};
  for (const a of agents) families[a.family] = (families[a.family] || 0) + 1;
  return {
    agents, families,
    trackers: list(c.trackers, LIMITS.trackers).map((t) => ({ type: clip(obj(t).type, 20), site: clip(obj(t).site, 120) })).filter((t) => t.type),
    projects: list(c.projects, LIMITS.projects).map((p) => ({
      name: clip(obj(p).name, 80), tracker: clip(obj(p).tracker, 120), ticketKey: clip(obj(p).ticketKey, 40), git: clip(obj(p).git, 200),
      families: list(obj(p).families, LIMITS.agents).map(family).filter(Boolean),
    })).filter((p) => p.name),
  };
}

export function cleanStatus(raw) {
  const s = obj(raw);
  return {
    paused: s.paused === true,
    running: list(s.running, LIMITS.running).map((r) => ({ task: clip(obj(r).task, 60), title: clip(obj(r).title, 200), agent: clip(obj(r).agent, 40), since: iso(obj(r).since) })).filter((r) => r.task),
    agents: list(s.agents, LIMITS.agents).map((a) => ({
      name: clip(obj(a).name, 40), family: family(obj(a).family), state: ['free', 'busy', 'blocked'].includes(obj(a).state) ? a.state : 'free',
      blockedUntil: iso(obj(a).blockedUntil), task: clip(obj(a).task, 60),
    })).filter((a) => a.name),
    capacity: Object.fromEntries(Object.entries(obj(s.capacity)).slice(0, 10).filter(([k]) => FAMILY.test(k)).map(([k, v]) => [k, {
      fiveHourPercent: num(obj(v).fiveHourPercent), weekPercent: num(obj(v).weekPercent), resetAt: iso(obj(v).resetAt),
    }])),
    projects: list(s.projects, 30).map((p) => ({ id: clip(obj(p).id, 40), name: clip(obj(p).name, 80), revision: Number.isSafeInteger(obj(p).revision) ? p.revision : 0, status: ['current', 'outdated', 'conflict', 'ahead', 'removed'].includes(obj(p).status) ? p.status : 'current' })).filter((p) => p.id),
    claims: list(s.claims, 50).map((c) => ({ entry: clip(obj(c).entry, 60), epoch: Number.isSafeInteger(obj(c).epoch) ? c.epoch : 0 })).filter((c) => c.entry),
    questions: list(s.questions, 20).map((q) => ({ id: clip(obj(q).id, 20), task: clip(obj(q).task, 60) })).filter((q) => q.id),
    problems: list(s.problems, LIMITS.problems).map((p) => clip(p, 300)).filter(Boolean),
    queue: Number.isSafeInteger(s.queue) && s.queue >= 0 ? s.queue : null,
  };
}

export function cleanTasks(raw) {
  return list(raw, LIMITS.tasks).map((t) => ({
    id: clip(obj(t).id, 60), title: clip(obj(t).title, 200), status: clip(obj(t).status, 30), agent: clip(obj(t).agent, 40),
    project: clip(obj(t).project, 80), branch: clip(obj(t).branch, 200), note: clip(obj(t).note, 300), updatedAt: iso(obj(t).updatedAt),
  })).filter((t) => t.id);
}

export const cleanEvent = (raw) => ({ kind: clip(obj(raw).kind, 40), task: clip(obj(raw).task, 60), text: clip(obj(raw).text, 300) });

// Gesamtzustand eines Worker-Eintrags für die Anzeige.
export function workerState(worker, now = Date.now()) {
  if (worker.blocked) return 'blocked';
  const seen = Date.parse(worker.lastSeenAt || '');
  if (!Number.isFinite(seen) || now - seen > UNREACHABLE_AFTER_MS) return 'unreachable';
  if (worker.status?.problems?.length || (worker.status?.agents || []).length && worker.status.agents.every((a) => a.state === 'blocked')) return 'problem';
  if (worker.status?.questions?.length) return 'attention'; // offene Fragen sind kein Fehler, der Worker wartet nur auf einen Menschen
  if (worker.status?.paused) return 'paused';
  return worker.status?.running?.length ? 'working' : 'idle';
}

export const EVENT_LIMIT = LIMITS.events;

// Befehle der Zentrale an einen Worker (Schritt 2). Der Worker holt sie über eine lange offene Anfrage ab (Long-Poll), die Zentrale
// muss ihn nie erreichen. Mehr als diese vier Befehle nimmt der Worker nicht an, egal was die Zentrale sendet.
export const COMMANDS = ['pause', 'resume', 'stop-tasks', 'disconnect', 'sync-projects'];
export const POLL_WAIT_MS = 25_000;
export const COMMAND_TTL_MS = 10 * 60_000; // ein Befehl, den der Worker nicht rechtzeitig abholt, verfällt (kein spätes Stoppen nach der Rückkehr)
