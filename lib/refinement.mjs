import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJsonAtomic, nowIso, pathsOverlap } from './util.mjs';
import { hardDomain, depsDone } from './planning.mjs';

// Ticket-Entwürfe für die Anforderungserfassung (Refinement). Ein Entwurf ist eine lokale JSON-Datei und
// wird erst bei der Übergabe zu einem Jira-Ticket bzw. einer Aufgabe. Dieses Modul enthält nur Daten und
// Regeln: keine Agent-Aufrufe, kein Jira. Chat, Verfeinerung und Review rufen es auf.

export const MODES = ['plan', 'adhoc'];
export const SIZES = ['S', 'M', 'L'];
export const COMPLEXITIES = ['low', 'medium', 'high'];
export const AGENT_FAMILIES = ['claude', 'codex'];

// discussing → drafted → refined → reviewed → ready → queued
// Das Review schickt einen Entwurf nach rework (zurück in die Verfeinerung); nach zu vielen Runden
// wartet er als blocked auf eine menschliche Entscheidung.
export const TRANSITIONS = {
  discussing: ['drafted', 'discarded'],
  drafted: ['refined', 'discussing', 'discarded'],
  refined: ['reviewed', 'rework', 'drafted', 'discarded'],
  rework: ['refined', 'blocked', 'discarded'],
  blocked: ['refined', 'discarded'],
  reviewed: ['ready', 'rework', 'discarded'],
  ready: ['queued', 'reviewed', 'discarded'],
  queued: [],
  discarded: [],
};

export const MAX_REVIEW_ROUNDS = 2;

export function createDraft({ id, mode = 'plan', title = '', epic = null, now = nowIso() }) {
  if (!MODES.includes(mode)) throw new Error(`mode: ${MODES.join('|')}`);
  if (!id) throw new Error('id fehlt');
  return {
    id, mode, status: 'discussing', title, epic, story: '', subtasks: [], acceptance: [],
    // Früh schätzen und später verfeinern: jedes Feld darf zunächst null sein.
    estimate: { size: null, complexity: null, agent: null },
    domain: [], dependsOn: [],
    review: { rounds: 0, findings: [] },
    release: null, // 'immediate' | 'bundle' – gesetzt bei Freigabe
    createdAt: now, updatedAt: now,
    history: [{ at: now, status: 'discussing' }],
  };
}

export function setEstimate(draft, patch) {
  const next = { ...draft.estimate };
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in next)) throw new Error(`Unbekanntes Schätzfeld: ${key}`);
    next[key] = value ?? null;
  }
  if (next.size !== null && !SIZES.includes(next.size)) throw new Error(`size: ${SIZES.join('|')}`);
  if (next.complexity !== null && !COMPLEXITIES.includes(next.complexity)) throw new Error(`complexity: ${COMPLEXITIES.join('|')}`);
  if (next.agent !== null && !AGENT_FAMILIES.includes(next.agent)) throw new Error(`agent: ${AGENT_FAMILIES.join('|')}`);
  draft.estimate = next;
  return draft;
}

// Was fehlt, bevor der Entwurf als verfeinert gelten darf? Leere Liste = vollständig.
export function refinementGaps(draft) {
  const gaps = [];
  if (!draft.title.trim()) gaps.push('Titel fehlt');
  if (!draft.story.trim()) gaps.push('User Story fehlt');
  if (!draft.subtasks.length) gaps.push('Keine technischen Subtasks');
  if (!draft.acceptance.length) gaps.push('Keine Akzeptanzkriterien');
  for (const ac of draft.acceptance) {
    const cov = ac.coverage;
    if (!cov?.kind) gaps.push(`Testabdeckung ungeklärt: ${ac.id}`);
    else if (cov.kind === 'existing' && !cov.refs?.length) gaps.push(`Bestehender Test ohne Fundstelle: ${ac.id}`);
    else if (cov.kind === 'new' && !String(cov.newTest || '').trim()) gaps.push(`Neuer Test nicht beschrieben: ${ac.id}`);
  }
  const { size, complexity, agent } = draft.estimate;
  if (!size) gaps.push('Aufwand (size) fehlt');
  if (!complexity) gaps.push('Komplexität fehlt');
  if (!agent) gaps.push('Agent-Familie fehlt');
  if (!draft.domain.length) gaps.push('Domäne fehlt');
  return gaps;
}

export function transition(draft, to, { now = nowIso() } = {}) {
  if (!TRANSITIONS[draft.status]?.includes(to)) throw new Error(`${draft.id}: ${draft.status} → ${to} nicht erlaubt`);
  if (to === 'refined') {
    const gaps = refinementGaps(draft);
    if (gaps.length) throw new Error(`${draft.id}: nicht verfeinert – ${gaps.join('; ')}`);
  }
  draft.status = to;
  draft.updatedAt = now;
  draft.history.push({ at: now, status: to });
  return draft;
}

// Ergebnis des Codex-Reviews. 'ok' → reviewed; 'rework' → zurück zur Verfeinerung, ab maxRounds blocked.
export function recordReview(draft, { verdict, findings = [] }, { maxRounds = MAX_REVIEW_ROUNDS, now = nowIso() } = {}) {
  if (!['ok', 'rework'].includes(verdict)) throw new Error('verdict: ok|rework');
  if (draft.status !== 'refined') throw new Error(`${draft.id}: Review nur für refined (ist ${draft.status})`);
  draft.review.findings = findings;
  if (verdict === 'ok') return transition(draft, 'reviewed', { now });
  draft.review.rounds += 1;
  transition(draft, 'rework', { now });
  if (draft.review.rounds > maxRounds) transition(draft, 'blocked', { now });
  return draft;
}

// Darf der Entwurf ohne Bündelfreigabe sofort an die Entwicklungsagents? Nur S-Tickets, die weder
// mit laufenden/bereiten Aufgaben um harte Domänen konkurrieren noch auf Unfertiges warten.
// `tasks` sind die Aufgaben aus dem State.
export function immediateEligibility(draft, tasks, { softDomains = [] } = {}) {
  const reasons = [];
  if (draft.status !== 'reviewed') reasons.push(`Status ${draft.status}, nicht reviewed`);
  if (draft.estimate.size !== 'S') reasons.push(`Größe ${draft.estimate.size ?? '?'}, nicht S`);
  const mine = hardDomain(draft.domain, softDomains);
  const active = tasks.filter((t) => ['running', 'ready', 'interrupted', 'waiting'].includes(t.status));
  const clash = active.filter((t) => pathsOverlap(mine, hardDomain(t.domain || [], softDomains)));
  if (clash.length) reasons.push(`Domänenüberschneidung mit ${clash.map((t) => t.id).join(', ')}`);
  if (!depsDone({ dependsOn: draft.dependsOn }, tasks)) reasons.push('Abhängigkeiten nicht erledigt');
  return { ok: reasons.length === 0, reasons };
}

// Freigabe. immediate=true erzwingt keine Übergabe, verlangt aber Eignung; ohne Angabe gilt:
// Ad-hoc und geeignetes S-Ticket → sofort, sonst Bündel (Plan-Modus mit Epic bleibt im Bündel).
export function release(draft, tasks, { immediate, softDomains = [], now = nowIso() } = {}) {
  const fit = immediateEligibility(draft, tasks, { softDomains });
  const planned = draft.mode === 'plan' && draft.epic;
  const wantImmediate = immediate ?? (!planned && fit.ok);
  if (draft.status === 'reviewed') {
    if (wantImmediate && !fit.ok) throw new Error(`${draft.id}: Sofortübergabe nicht möglich – ${fit.reasons.join('; ')}`);
    transition(draft, 'ready', { now });
  } else if (draft.status !== 'ready') throw new Error(`${draft.id}: Freigabe nur für reviewed (ist ${draft.status})`);
  draft.release = wantImmediate ? 'immediate' : 'bundle';
  return draft;
}

// Einträge eines Epics, die als Bündel gemeinsam übergeben werden können.
export function bundleFor(drafts, epic) {
  return drafts.filter((d) => d.epic === epic && d.status === 'ready' && d.release === 'bundle');
}

// Ablage: <runtimeDir>/drafts/<id>.json
const draftFile = (dir, id) => {
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error('Ungültige Entwurfs-ID');
  return path.join(dir, `${id}.json`);
};

export function saveDraft(dir, draft) { writeJsonAtomic(draftFile(dir, draft.id), draft); return draft; }
export function loadDraft(dir, id) { return readJson(draftFile(dir, id)); }
export function loadDrafts(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  return names.filter((n) => n.endsWith('.json')).map((n) => { try { return readJson(path.join(dir, n)); } catch { return null; } })
    .filter((d) => d && typeof d === 'object' && typeof d.id === 'string') // beschädigte oder fremde Dateien nicht die ganze Oberfläche lahmlegen lassen
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}
export function nextDraftId(dir) {
  const used = loadDrafts(dir).map((d) => Number(/^DRAFT-(\d+)$/.exec(d.id)?.[1] || 0));
  return `DRAFT-${Math.max(0, ...used) + 1}`;
}
