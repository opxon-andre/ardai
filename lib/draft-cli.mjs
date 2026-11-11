import path from 'node:path';
import {
  MODES, createDraft, setEstimate, transition, recordReview, release, refinementGaps, immediateEligibility,
  saveDraft, loadDraft, loadDrafts, nextDraftId,
} from './refinement.mjs';
import { extendDomain } from './task-edits.mjs';
import { jobActive } from './refine-agent.mjs';

// Befehle für Ticket-Entwürfe. CLI (`ardai draft …`) und Web-API (POST /api/draft) rufen dieselbe
// Funktion auf. Entwürfe liegen in eigenen Dateien, daher braucht es weder Runner noch Inbox.

const REPEATABLE = new Set(['domain', 'depends', 'finding']);
const FLAGS = new Set(['direct', 'bundle', 'local']);
const OPTIONS = new Set(['mode', 'epic', 'title', 'story', 'size', 'complexity', 'agent', 'domain', 'depends', 'finding', 'text', 'covered', 'new']);

export function parseDraftArgs(args) {
  const positional = [];
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i]);
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const name = arg.slice(2);
    if (FLAGS.has(name)) { options[name] = true; continue; }
    if (!OPTIONS.has(name)) throw new Error(`Unbekannte Option: ${arg}`);
    const value = args[++i];
    if (value === undefined || String(value).startsWith('--')) throw new Error(`Wert fehlt: ${arg}`);
    if (REPEATABLE.has(name)) (options[name] ||= []).push(String(value));
    else options[name] = String(value);
  }
  return { positional, options };
}

function applyEdits(draft, options) {
  if (options.mode !== undefined) {
    if (!MODES.includes(options.mode)) throw new Error(`mode: ${MODES.join('|')}`);
    draft.mode = options.mode;
  }
  for (const key of ['title', 'story']) if (options[key] !== undefined) draft[key] = options[key];
  if (options.epic !== undefined) draft.epic = options.epic === '-' ? null : options.epic;
  const estimate = {};
  for (const key of ['size', 'complexity', 'agent']) if (options[key] !== undefined) estimate[key] = options[key] === '-' ? null : options[key];
  if (Object.keys(estimate).length) setEstimate(draft, estimate);
  for (const [key, field] of [['domain', 'domain'], ['depends', 'dependsOn']]) {
    if (!options[key]) continue;
    if (options[key].some((v) => !/^[+-].+/.test(v))) throw new Error(`--${key}: +wert oder -wert`);
    draft[field] = extendDomain(draft[field], options[key]);
  }
}

function coverage(options) {
  if (options.covered && options.new) throw new Error('--covered und --new schließen sich aus');
  if (options.covered) return { kind: 'existing', refs: options.covered.split(',').map((s) => s.trim()).filter(Boolean) };
  if (options.new) return { kind: 'new', newTest: options.new };
  return undefined;
}

export function formatDraft(d) {
  const e = d.estimate;
  const lines = [
    `${d.id} [${d.status}] ${d.mode}${d.epic ? ` · ${d.epic}` : ''}${d.release ? ` · Freigabe: ${d.release}` : ''}`,
    d.title || '(ohne Titel)',
    `Schätzung: Größe ${e.size ?? '?'} · Komplexität ${e.complexity ?? '?'} · Agent ${e.agent ?? '?'}`,
    `Domäne: ${d.domain.join(', ') || '?'}${d.dependsOn.length ? ` · hängt ab von: ${d.dependsOn.join(', ')}` : ''}`,
  ];
  if (d.story) lines.push('', d.story);
  if (d.subtasks.length) lines.push('', 'Subtasks:', ...d.subtasks.map((s, i) => `  ${i + 1}. ${s.title}${s.text ? ` – ${s.text}` : ''}`));
  if (d.acceptance.length) {
    lines.push('', 'Akzeptanzkriterien:');
    for (const a of d.acceptance) {
      const c = a.coverage;
      const mark = !c ? 'Testabdeckung offen' : c.kind === 'existing' ? `gedeckt durch ${c.refs.join(', ')}` : `neuer Test: ${c.newTest}`;
      lines.push(`  ${a.id}: ${a.text} [${mark}]`);
    }
  }
  if ((d.chat || []).length) lines.push('', 'Gespräch (letzte Nachrichten):', ...d.chat.slice(-6).map((m) => `  ${m.role === 'user' ? 'Du' : m.role === 'assistant' ? 'Agent' : '·'}: ${m.text.split('\n')[0].slice(0, 160)}`));
  if (d.review.findings.length) lines.push('', `Review (Runde ${d.review.rounds}):`, ...d.review.findings.map((f) => `  - ${f}`));
  return lines.join('\n');
}

// ctx: { dir, tasks, softDomains, now }
export function draftCommand(args, { dir, tasks = [], softDomains = [], now } = {}) {
  const [sub = 'list', ...rest] = args.map(String);
  const { positional, options } = parseDraftArgs(rest);
  const stamp = now ? { now } : {};
  const clock = () => now || new Date().toISOString();
  // Während ein Agent am Entwurf arbeitet, sind Änderungen gesperrt (er schreibt den Entwurf selbst).
  const edit = (id, fn) => {
    const d = loadDraft(dir, id);
    if (jobActive(d, clock)) throw new Error(`${d.id}: ein Agent arbeitet gerade daran`);
    const out = fn(d);
    d.updatedAt = clock();
    saveDraft(dir, d);
    return out ?? `${d.id} aktualisiert.`;
  };
  const need = (n, usage) => { if (positional.length < n) throw new Error(`Aufruf: draft ${usage}`); };

  switch (sub) {
    case 'list': {
      const drafts = loadDrafts(dir);
      if (!drafts.length) return 'Keine Entwürfe.';
      return drafts.map((d) => `${d.id.padEnd(10)} ${d.status.padEnd(10)} ${d.mode.padEnd(6)} ${(d.estimate.size || '?').padEnd(2)} ${(d.epic || '').padEnd(12)} ${d.title}`).join('\n');
    }
    case 'new': {
      const d = createDraft({ id: nextDraftId(dir), mode: options.mode || 'plan', title: positional.join(' '), ...stamp });
      applyEdits(d, { ...options, mode: undefined, title: undefined });
      saveDraft(dir, d);
      return `${d.id} angelegt (${d.mode}).`;
    }
    case 'show': need(1, 'show <ID>'); return formatDraft(loadDraft(dir, positional[0]));
    case 'set': need(1, 'set <ID> [--title … --story … --size … --complexity … --agent … --domain +x --epic …]');
      return edit(positional[0], (d) => { applyEdits(d, options); });
    case 'subtask': need(2, 'subtask <ID> "<Titel>" [--text …]');
      return edit(positional[0], (d) => { d.subtasks.push({ title: positional.slice(1).join(' '), ...(options.text ? { text: options.text } : {}) }); });
    case 'ac': need(2, 'ac <ID> "<Kriterium>" [--covered pfad,pfad | --new "<Test>"]');
      return edit(positional[0], (d) => {
        const id = `AC${d.acceptance.reduce((n, a) => Math.max(n, Number(a.id.slice(2)) || 0), 0) + 1}`;
        const cov = coverage(options);
        d.acceptance.push({ id, text: positional.slice(1).join(' '), ...(cov ? { coverage: cov } : {}) });
        return `${d.id}: ${id} hinzugefügt.`;
      });
    case 'cover': need(2, 'cover <ID> <AC> --covered pfad,pfad | --new "<Test>"');
      return edit(positional[0], (d) => {
        const ac = d.acceptance.find((a) => a.id === positional[1]);
        if (!ac) throw new Error(`Unbekanntes Kriterium: ${positional[1]}`);
        ac.coverage = coverage(options);
        if (!ac.coverage) throw new Error('--covered oder --new angeben');
        return `${d.id}: ${ac.id} Testabdeckung gesetzt.`;
      });
    case 'status': need(2, 'status <ID> <Status>');
      return edit(positional[0], (d) => { transition(d, positional[1], stamp); return `${d.id}: ${d.status}`; });
    case 'check': need(1, 'check <ID>');
      { const d = loadDraft(dir, positional[0]); const gaps = refinementGaps(d); const fit = immediateEligibility(d, tasks, { softDomains });
        return [gaps.length ? `Lücken:\n  - ${gaps.join('\n  - ')}` : 'Verfeinerung vollständig.', fit.ok ? 'Sofortübergabe möglich.' : `Keine Sofortübergabe: ${fit.reasons.join('; ')}`].join('\n'); }
    case 'review': need(2, 'review <ID> ok|rework [--finding …]');
      return edit(positional[0], (d) => { recordReview(d, { verdict: positional[1], findings: options.finding || [] }, stamp); return `${d.id}: ${d.status}`; });
    case 'release': need(1, 'release <ID> [--direct|--bundle]');
      return edit(positional[0], (d) => {
        release(d, tasks, { immediate: options.direct ? true : options.bundle ? false : undefined, softDomains, ...stamp });
        return `${d.id}: freigegeben (${d.release}).`;
      });
    case 'discard': need(1, 'discard <ID>');
      return edit(positional[0], (d) => { transition(d, 'discarded', stamp); return `${d.id} verworfen.`; });
    default:
      throw new Error('draft: list | new | show | set | subtask | ac | cover | status | check | review | release | discard');
  }
}

export const draftsDir = (runtimeDir) => path.join(runtimeDir, 'drafts');
