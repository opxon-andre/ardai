import fs from 'node:fs';
import path from 'node:path';
import {
  SIZES, COMPLEXITIES, AGENT_FAMILIES, MAX_REVIEW_ROUNDS,
  loadDraft, saveDraft, loadDrafts, transition, setEstimate, refinementGaps, recordReview,
} from './refinement.mjs';

// Agentenseite der Anforderungserfassung: Prompts, Auswertung der Antworten und die Abläufe
// (Chat, Entwurf, Verfeinerung, Review, Pipeline). Der eigentliche Agentenstart ist injiziert
// (deps.runAgent), damit dieses Modul ohne echte Agenten testbar bleibt.
//
// Die Agenten arbeiten in einem eigenen, wegwerfbaren Arbeitsbereich (detached Worktree) und
// liefern ihr Ergebnis als JSON-Datei außerhalb davon. Sie ändern weder Branches noch Jira.

const STALE_JOB_MS = 20 * 60_000;
const CHAT_WINDOW = 30;
const active = new Set();

export const JOB_KINDS = ['chat', 'draft', 'refine', 'review', 'pipeline'];

const list = (items, empty = '- (keine)') => (items.length ? items.join('\n') : empty);
const clip = (text, n = 4000) => String(text ?? '').slice(0, n);

// ---------------------------------------------------------------- Auswertung

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const strings = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : null);

function normalizeCoverage(c) {
  if (!c || typeof c !== 'object') return undefined;
  if (c.kind === 'existing') {
    const refs = strings(c.refs) || [];
    return refs.length ? { kind: 'existing', refs } : undefined;
  }
  if (c.kind === 'new') {
    const newTest = str(c.newTest);
    return newTest ? { kind: 'new', newTest } : undefined;
  }
  return undefined;
}

// Übernimmt das Patch-Objekt eines Agenten in den Entwurf. Ungültiges wird verworfen und gemeldet,
// nie stillschweigend übernommen. Rückgabe: Liste der Warnungen.
export function applyPatch(draft, patch) {
  const warnings = [];
  if (!patch || typeof patch !== 'object') return warnings;
  for (const key of ['title', 'story']) if (str(patch[key])) draft[key] = str(patch[key]);
  if (patch.epic !== undefined) draft.epic = str(patch.epic) || null;
  if (Array.isArray(patch.subtasks)) {
    const subtasks = patch.subtasks.map((s) => (typeof s === 'string' ? { title: str(s) } : { title: str(s?.title), ...(str(s?.text) ? { text: str(s.text) } : {}) })).filter((s) => s.title);
    if (subtasks.length) draft.subtasks = subtasks;
  }
  if (Array.isArray(patch.acceptance)) {
    const used = new Set(patch.acceptance.map((a) => str(a?.id)).filter(Boolean));
    let n = 0;
    const next = () => { while (used.has(`AC${++n}`)); used.add(`AC${n}`); return `AC${n}`; };
    const acceptance = patch.acceptance.map((a) => {
      const text = str(typeof a === 'string' ? a : a?.text);
      if (!text) return null;
      const id = str(a?.id) || next();
      const coverage = normalizeCoverage(a?.coverage);
      if (a?.coverage && !coverage) warnings.push(`Testabdeckung von ${id} unvollständig und verworfen`);
      return { id, text, ...(coverage ? { coverage } : {}) };
    }).filter(Boolean);
    if (acceptance.length) draft.acceptance = acceptance;
  }
  if (patch.estimate && typeof patch.estimate === 'object') {
    const valid = { size: SIZES, complexity: COMPLEXITIES, agent: AGENT_FAMILIES };
    const est = {};
    for (const [k, options] of Object.entries(valid)) {
      const v = patch.estimate[k];
      if (v === undefined || v === null) continue;
      if (options.includes(v)) est[k] = v; else warnings.push(`Schätzung ${k}="${v}" ungültig und verworfen`);
    }
    if (Object.keys(est).length) setEstimate(draft, est);
  }
  for (const [key, field] of [['domain', 'domain'], ['dependsOn', 'dependsOn']]) {
    const v = strings(patch[key]);
    if (v && (v.length || key === 'dependsOn')) draft[field] = [...new Set(v)];
  }
  return warnings;
}

export function readResult(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const trimmed = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { const value = JSON.parse(trimmed); return value && typeof value === 'object' ? value : null; } catch { return null; }
}

// ---------------------------------------------------------------- Prompts

const SIZE_RULES = `Aufwand ("size"): "S" = klein und klar umrissen (eine Komponente, wenige Dateien, keine Design-Entscheidungen); "M" = mehrere Dateien oder zwei Komponenten, überschaubare Abwägungen; "L" = neue Komponente, mehrere Ebenen, Architektur- oder Sicherheitsfragen. Im Zweifel die größere Stufe.
Komplexität ("complexity"): "low" = Muster existiert, wenig Risiko; "medium" = Abwägungen nötig; "high" = unklare Anforderungen, viele Abhängigkeiten oder hohes Fehlerrisiko.
Agent-Familie ("agent"): "claude" oder "codex" – die Familie, die das Ticket umsetzen soll. Begründe die Wahl kurz im Gespräch.`;

const PATCH_FORMAT = `"patch" (alle Felder optional, nur Geändertes oder Ergänzendes angeben; Listen ersetzen die bisherigen komplett):
{ "title": "…", "epic": "…", "story": "Als … möchte ich …, damit …",
  "subtasks": [{ "title": "…", "text": "technische Anforderung" }],
  "acceptance": [{ "id": "AC1", "text": "prüfbares Kriterium", "coverage": { "kind": "existing", "refs": ["test/datei.test.mjs"] } | { "kind": "new", "newTest": "Beschreibung des neuen Tests" } }],
  "estimate": { "size": "S|M|L", "complexity": "low|medium|high", "agent": "claude|codex" },
  "domain": ["repo-relative/pfad/"], "dependsOn": ["TICKET-KEY"] }`;

export function contextBlock({ draft, tasks = [], drafts = [], branches = [], contextDocs = [], agentHints = '' }) {
  const live = tasks.filter((t) => !t.archivedAt && t.status !== 'done');
  const others = drafts.filter((d) => d.id !== draft.id && !['discarded', 'queued'].includes(d.status));
  const { chat, history, job, ...ticket } = draft; // Verlauf gehört nicht in den Kontext
  return [
    `## Aktive Aufgaben im Orchestrator (bereits in Arbeit oder eingeplant)\n${list(live.map((t) => `- ${t.id} [${t.status}] Branch ${t.branch || '-'} · Domäne: ${(t.domain || []).join(', ') || '-'} · ${t.title || ''}`))}`,
    `## Vorhandene Branches\n${list(branches.map((b) => `- ${b}`))}`,
    `## Andere Entwürfe\n${list(others.map((d) => `- ${d.id} [${d.status}, ${d.mode}] Domäne: ${d.domain.join(', ') || '?'} · ${d.title}`))}`,
    contextDocs.length ? `## Projektkontext (bei Bedarf lesen)\n${contextDocs.map((d) => `- \`${d.path}\`${d.note ? ` – ${d.note}` : ''}`).join('\n')}` : '',
    agentHints ? `## Agent-Präferenzen des Projekts\n${agentHints}` : '',
    `## Aktueller Entwurf (${draft.id}, Modus ${draft.mode}, Status ${draft.status})\n${JSON.stringify(ticket, null, 2)}`,
  ].filter(Boolean).join('\n\n');
}

const RULES = (outFile) => `## Regeln
- Du arbeitest in einem Wegwerf-Arbeitsbereich mit dem aktuellen Code. Du liest nur. Ändere, committe oder pushe nichts und fasse Jira nicht an.
- Schreibe dein Ergebnis als JSON-Datei nach:\n${outFile}
- Gib sonst nichts aus. Antworte auf Deutsch, knapp und konkret.`;

export function chatPrompt({ draft, message, ...ctx }, outFile) {
  const transcript = (draft.chat || []).slice(-CHAT_WINDOW).filter((m) => m.role !== 'system')
    .map((m) => `${m.role === 'user' ? 'Mensch' : 'Du'}: ${m.text}`).join('\n');
  return `Du hilfst einem Menschen, Anforderungen für ein Software-Ticket zu klären (${draft.mode === 'adhoc' ? 'Ad-hoc-Anforderung, z. B. Bug oder akuter Änderungswunsch' : 'langfristig geplante Anforderung, wird mit anderen zu einem Epic gebündelt'}). Du hast Zugriff auf den Code. Nutze ihn: Prüfe, was es schon gibt, welche Dateien betroffen sind und ob laufende Aufgaben oder Branches mit dieser Anforderung kollidieren.

${contextBlock({ draft, ...ctx })}

## Bisheriges Gespräch
${transcript || '(Beginn)'}

## Neue Nachricht des Menschen
${clip(message)}

## Deine Aufgabe
Antworte als Gesprächspartner: stelle gezielte Rückfragen (höchstens drei auf einmal), benenne Konflikte mit laufender Arbeit, schlage einen Zuschnitt vor. Trage alles, was inzwischen klar ist, in "patch" ein – auch eine frühe Schätzung, sobald sie möglich ist. Keine Vollständigkeit erzwingen: unklare Felder weglassen.
${SIZE_RULES}

${RULES(outFile)}
Format: { "reply": "Antwort an den Menschen", "patch": { … } }
${PATCH_FORMAT}`;
}

export function draftPrompt({ draft, ...ctx }, outFile) {
  const transcript = (draft.chat || []).slice(-CHAT_WINDOW * 2).filter((m) => m.role !== 'system')
    .map((m) => `${m.role === 'user' ? 'Mensch' : 'Assistent'}: ${m.text}`).join('\n');
  return `Die Diskussion über eine Anforderung ist beendet. Fasse sie in einen Ticket-Entwurf zusammen (Titel, User Story, grobe Subtasks, Domäne, Schätzung).

${contextBlock({ draft, ...ctx })}

## Gespräch
${transcript || '(kein Gespräch)'}

## Deine Aufgabe
Fülle den Entwurf so weit, wie das Gespräch es trägt. Erfinde nichts: Was offen blieb, nennst du in "reply" als offene Frage. Domäne so eng wie möglich (repo-relative Pfad-Präfixe), damit parallele Agenten sich nicht in die Quere kommen.
${SIZE_RULES}

${RULES(outFile)}
Format: { "reply": "kurze Zusammenfassung und offene Punkte", "patch": { … } }
${PATCH_FORMAT}`;
}

export function refinePrompt({ draft, findings = [], testDirs = [], ...ctx }, outFile) {
  return `Verfeinere diesen Ticket-Entwurf zu einem umsetzungsfähigen Ticket.

${contextBlock({ draft, ...ctx })}
${findings.length ? `\n## Befunde des letzten Reviews (müssen behoben werden)\n${list(findings.map((f) => `- ${f}`))}\n` : ''}
## Deine Aufgabe
1. User Story: "Als <Rolle> möchte ich <Ziel>, damit <Nutzen>."
2. Technische Anforderungen als Subtasks: konkret, einzeln umsetzbar, in sinnvoller Reihenfolge.
3. Akzeptanzkriterien: jedes eindeutig prüfbar (Gegeben/Wenn/Dann ist erlaubt).
4. Testabdeckung je Akzeptanzkriterium – prüfe im Code, nicht aus dem Gedächtnis:${testDirs.length ? ` Testverzeichnisse: ${testDirs.join(', ')}.` : ''}
   - Deckt ein bestehender Test das Kriterium wirklich ab (öffne ihn und lies, was er prüft), dann "coverage": { "kind": "existing", "refs": ["Pfad der Testdatei"] }.
   - Sonst "coverage": { "kind": "new", "newTest": "Was der neue Test prüft und wo er liegen soll" }.
5. Domäne eng und realistisch; Überschneidungen mit aktiven Aufgaben und Branches vermeiden oder als "dependsOn" abbilden.
6. Aufwand, Komplexität und Agent-Familie festlegen.
${SIZE_RULES}

${RULES(outFile)}
Format: { "reply": "was du verfeinert hast und was offen bleibt", "patch": { … vollständig … } }
${PATCH_FORMAT}`;
}

export function reviewPrompt({ draft, testDirs = [], ...ctx }, outFile) {
  return `Du bist unabhängiger Reviewer für einen Ticket-Entwurf. Ein anderer Agent hat ihn erstellt. Prüfe kritisch, ob er so an Entwicklungsagents übergeben werden kann, und korrigiere Fehler selbst.

${contextBlock({ draft, ...ctx })}

## Prüfpunkte
- Ist die User Story vollständig und widerspruchsfrei? Passen Subtasks und Akzeptanzkriterien zusammen, fehlt ein Subtask für ein Kriterium?
- Ist jedes Akzeptanzkriterium eindeutig prüfbar?
- Stimmen die Testabdeckungs-Angaben? Öffne jede genannte Testdatei${testDirs.length ? ` (Verzeichnisse: ${testDirs.join(', ')})` : ''} und prüfe, ob sie das Kriterium wirklich abdeckt. Behauptete Abdeckung ohne Beleg ist ein Fehler. Fehlt ein Test, muss "new" mit Beschreibung stehen.
- Sind Domänen realistisch und eng? Überschneiden sie sich mit aktiven Aufgaben oder Branches, ohne dass eine Abhängigkeit eingetragen ist?
- Sind Aufwand (S/M/L), Komplexität und Agent-Familie plausibel? Ist die Anforderung für diese Größe zu umfangreich (dann aufteilen empfehlen)?

## Deine Aufgabe
Korrigiere, was du eindeutig besser weißt, direkt in "patch" (nur Geändertes). Wähle dann das Urteil:
- "ok": nach deinen Korrekturen ist das Ticket umsetzungsfähig.
- "rework": es fehlen Informationen oder eine grundlegende Überarbeitung; nenne in "findings" genau, was.
"findings" listet jeden Befund und jede von dir gemachte Korrektur, je ein Satz.

${RULES(outFile)}
Format: { "verdict": "ok" | "rework", "findings": ["…"], "patch": { … } }
${PATCH_FORMAT}`;
}

// ---------------------------------------------------------------- Ablauf

const say = (draft, role, text, now) => { (draft.chat ||= []).push({ role, text: clip(text, 8000), at: now() }); };
const isFresh = (job, now) => job && Date.parse(now()) - Date.parse(job.startedAt) < STALE_JOB_MS;

// Ein Job gilt nur, solange er frisch ist UND sein Prozess lebt. Wird ardai neu gestartet oder beendet, bleibt die
// Markierung in der Datei stehen; ohne die Prozessprüfung würde die Oberfläche bis zu 20 Minuten "Agent arbeitet"
// zeigen und den Entwurf sperren, obwohl nichts mehr läuft.
const pidAlive = (pid) => {
  if (!pid) return true; // Markierungen ohne pid (ältere Dateien) gelten nach Frische
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};
export function jobActive(draft, now = () => new Date().toISOString()) { return Boolean(isFresh(draft.job, now) && pidAlive(draft.job.pid)); }

// Anzahl der Aufträge, die gerade in DIESEM Prozess laufen (das Neuladen wartet darauf).
export function activeJobCount() { return active.size; }

// Räumt Markierungen unterbrochener Aufträge auf und sagt es im Gespräch, statt still stehenzubleiben.
export function recoverOrphanedJobs(dir, { now = () => new Date().toISOString() } = {}) {
  let recovered = 0;
  for (const draft of loadDrafts(dir)) {
    if (!draft.job || active.has(draft.id) || jobActive(draft, now)) continue;
    mutate(dir, draft.id, (d) => {
      if (!d.job) return;
      say(d, 'system', `Der Agentenauftrag „${d.job.kind}“ wurde unterbrochen (ardai wurde neu gestartet oder der Prozess endete). Bitte erneut starten.`, now);
      delete d.job;
    });
    recovered += 1;
  }
  return recovered;
}

function mutate(dir, id, fn) {
  const d = loadDraft(dir, id);
  const out = fn(d);
  saveDraft(dir, d);
  return out;
}

function context(deps, draft) {
  return { draft, tasks: deps.tasks(), drafts: loadDrafts(deps.dir), branches: deps.branches?.() || [], contextDocs: deps.contextDocs || [], agentHints: deps.agentHints || '', testDirs: deps.testDirs || [] };
}

// Ein Agentenaufruf. Rückgabe: { result } oder { error }.
async function ask(deps, family, buildPrompt, draft, label, extra = {}) {
  const outFile = path.join(deps.dir, '.work', `${draft.id}-${label}-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const ctx = { ...context(deps, draft), ...extra };
  const outcome = await deps.runAgent({ family, prompt: buildPrompt(ctx, outFile), outFile, label });
  if (!outcome.ok) return { error: outcome.error || 'Agentenlauf fehlgeschlagen' };
  const result = readResult(outFile);
  fs.rmSync(outFile, { force: true });
  if (!result) return { error: 'Der Agent hat kein auswertbares Ergebnis geliefert' };
  return { result };
}

async function stepChat(deps, id, message) {
  const draft = loadDraft(deps.dir, id);
  const { result, error } = await ask(deps, 'claude', (c, f) => chatPrompt({ ...c, message }, f), draft, 'chat');
  return mutate(deps.dir, id, (d) => {
    if (error) { say(d, 'system', `Fehler: ${error}`, deps.now); return; }
    const before = CONTENT(d);
    for (const w of applyPatch(d, result.patch)) say(d, 'system', `Hinweis: ${w}`, deps.now);
    say(d, 'assistant', str(result.reply) || '(keine Antwort)', deps.now);
    demoteIfChanged(d, before, deps.now);
  });
}

async function stepDraft(deps, id) {
  const draft = loadDraft(deps.dir, id);
  const { result, error } = await ask(deps, 'claude', draftPrompt, draft, 'draft');
  return mutate(deps.dir, id, (d) => {
    if (error) { say(d, 'system', `Fehler: ${error}`, deps.now); return false; }
    for (const w of applyPatch(d, result.patch)) say(d, 'system', `Hinweis: ${w}`, deps.now);
    say(d, 'assistant', str(result.reply) || 'Entwurf erstellt.', deps.now);
    if (d.status === 'discussing') transition(d, 'drafted', { now: deps.now() });
    return true;
  });
}

async function stepRefine(deps, id) {
  const draft = loadDraft(deps.dir, id);
  const { result, error } = await ask(deps, 'claude', refinePrompt, draft, 'refine', { findings: draft.review.findings });
  return mutate(deps.dir, id, (d) => {
    if (error) { say(d, 'system', `Fehler: ${error}`, deps.now); return false; }
    for (const w of applyPatch(d, result.patch)) say(d, 'system', `Hinweis: ${w}`, deps.now);
    say(d, 'assistant', str(result.reply) || 'Verfeinert.', deps.now);
    const gaps = refinementGaps(d);
    if (gaps.length) { say(d, 'system', `Noch nicht verfeinert: ${gaps.join('; ')}`, deps.now); return false; }
    transition(d, 'refined', { now: deps.now() });
    return true;
  });
}

async function stepReview(deps, id) {
  const draft = loadDraft(deps.dir, id);
  const { result, error } = await ask(deps, 'codex', reviewPrompt, draft, 'review');
  return mutate(deps.dir, id, (d) => {
    if (error) { say(d, 'system', `Review fehlgeschlagen: ${error}`, deps.now); return false; }
    for (const w of applyPatch(d, result.patch)) say(d, 'system', `Hinweis: ${w}`, deps.now);
    const verdict = result.verdict === 'ok' ? 'ok' : 'rework';
    const findings = strings(result.findings) || [];
    // Korrigierte Entwürfe müssen weiterhin vollständig sein; sonst gilt "ok" nicht.
    const gaps = refinementGaps(d);
    const effective = verdict === 'ok' && gaps.length ? 'rework' : verdict;
    if (effective !== verdict) findings.push(`Nach den Korrekturen unvollständig: ${gaps.join('; ')}`);
    recordReview(d, { verdict: effective, findings }, { now: deps.now() });
    say(d, 'system', `Review (Codex): ${effective === 'ok' ? 'umsetzungsfähig' : d.status === 'blocked' ? 'blockiert – braucht deine Entscheidung' : 'Überarbeitung nötig'}${findings.length ? `\n- ${findings.join('\n- ')}` : ''}`, deps.now);
    return effective === 'ok';
  });
}

// Verfeinern → Review → (bei rework erneut) bis reviewed oder blocked.
async function runPipeline(deps, id) {
  let d = loadDraft(deps.dir, id);
  if (d.status === 'blocked') { d = mutate(deps.dir, id, (x) => { x.review.rounds = 0; return x; }); }
  for (let i = 0; i < (MAX_REVIEW_ROUNDS + 1) * 2 + 1; i++) {
    d = loadDraft(deps.dir, id);
    if (d.status === 'refined') {
      await progress(deps, id, 'review', () => stepReview(deps, id));
      // Weiter nur bei rework: reviewed und blocked beenden die Pipeline, ein Fehler lässt refined stehen.
      if (loadDraft(deps.dir, id).status !== 'rework') return;
    } else if (['drafted', 'rework', 'blocked'].includes(d.status)) {
      if (!(await progress(deps, id, 'refine', () => stepRefine(deps, id)))) return;
    } else return;
  }
}

async function progress(deps, id, step, fn) {
  mutate(deps.dir, id, (d) => { if (d.job) d.job.step = step; });
  return fn();
}

// Inhaltliche Änderung an einem verfeinerten/geprüften Ticket entwertet Verfeinerung und Review.
const CONTENT = (d) => JSON.stringify([d.title, d.story, d.subtasks, d.acceptance, d.estimate, d.domain, d.dependsOn, d.epic]);
function demoteIfChanged(d, before, now) {
  if (CONTENT(d) === before || !['refined', 'reviewed', 'ready'].includes(d.status)) return;
  d.status = 'drafted';
  d.release = null;
  d.updatedAt = now();
  d.history.push({ at: now(), status: 'drafted' });
  say(d, 'system', 'Der Entwurf wurde geändert: Verfeinerung und Review müssen erneut laufen.', now);
}

// Startet einen Auftrag im Hintergrund. Rückgabe sofort; Fortschritt steht im Entwurf (job, chat).
export function startJob(kind, id, deps, { message } = {}) {
  if (!JOB_KINDS.includes(kind)) throw new Error(`Unbekannter Auftrag: ${kind}`);
  const now = deps.now || (() => new Date().toISOString());
  deps = { ...deps, now };
  const draft = loadDraft(deps.dir, id);
  if (active.has(id) || jobActive(draft, now)) throw new Error(`${id}: ein Agent arbeitet gerade daran`);
  if (kind === 'chat' && !str(message)) throw new Error('Nachricht fehlt');
  if (['discarded', 'queued'].includes(draft.status)) throw new Error(`${id}: ${draft.status}, keine Bearbeitung mehr möglich`);
  if (kind === 'draft' && draft.status !== 'discussing') throw new Error(`${id}: Entwurf nur aus der Diskussion erstellbar (ist ${draft.status})`);
  if (['refine', 'pipeline'].includes(kind) && !['drafted', 'rework', 'blocked'].includes(draft.status) && !(kind === 'pipeline' && draft.status === 'refined')) {
    throw new Error(`${id}: Verfeinerung braucht Status drafted/rework/blocked (ist ${draft.status})`);
  }
  if (kind === 'review' && draft.status !== 'refined') throw new Error(`${id}: Review braucht Status refined (ist ${draft.status})`);
  mutate(deps.dir, id, (d) => {
    d.job = { kind, step: kind, startedAt: now(), pid: process.pid };
    delete d.lastError;
    if (kind === 'chat') say(d, 'user', clip(message), now);
    else say(d, 'system', { draft: 'Diskussion beendet, Entwurf wird erstellt …', refine: 'Verfeinerung gestartet …', review: 'Review gestartet …', pipeline: 'Verfeinerung und Review gestartet …' }[kind], now);
  });
  active.add(id);
  const work = { chat: () => stepChat(deps, id, message), draft: () => stepDraft(deps, id), refine: () => stepRefine(deps, id), review: () => stepReview(deps, id), pipeline: () => runPipeline(deps, id) }[kind];
  const done = (async () => {
    try { await work(); }
    catch (error) { try { mutate(deps.dir, id, (d) => { d.lastError = error.message; say(d, 'system', `Fehler: ${error.message}`, now); }); } catch { /* Entwurf verschwunden */ } }
    finally {
      active.delete(id);
      try { mutate(deps.dir, id, (d) => { delete d.job; }); } catch { /* Entwurf verschwunden */ }
    }
  })();
  return { started: true, done };
}
