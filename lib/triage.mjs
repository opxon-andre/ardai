// Vorentscheidung blockierender Situationen mit einem lokalen Sprachmodell (Ollama). Nur VORSCHLÄGE: nichts wird ohne
// Zutun des Menschen angewendet. Jeder Fehler, Timeout oder unbrauchbare Antwort ergibt null, dann bleibt das heutige
// Verhalten (die Frage wartet unverändert). Eine Anfrage nach der anderen, damit eine CPU-Maschine nicht überrollt wird.

export const TRIAGE_DEFAULTS = { enabled: false, model: 'llama3.1:8b', timeoutSeconds: 120, maxChars: 4000 };

// Nie als Regelfall vorschlagen oder übernehmen: sensible Bereiche.
const FORBIDDEN = /secret|passwor|credential|token|keycloak|deploy|\.env|\.pem|\.key\b|docker-compose|terraform|k8s|helm/i;

const norm = (p) => String(p).replaceAll('\\', '/').replace(/^\.\//, '');

// Ein Bereich ist als Regelfall zulässig, wenn er (a) in den gemeinsamen Bereichen liegt oder (b) ein Test-/Doku-Verzeichnis
// des eigenen Moduls ist (gemeinsamer Pfadanfang mit dem bestehenden Arbeitsbereich) und nichts Sensibles enthält.
export function safeDomainAdditions(candidates, task, softDomains = []) {
  const soft = softDomains.map(norm).filter(Boolean);
  const own = (task.domain || []).map(norm).filter(Boolean);
  const testOrDoc = /(^|\/)(tests?|testing|__tests__|spec|docs?)(\/|$)|\.(test|spec)\.[a-z]+$|\.md$/i;
  return [...new Set((candidates || []).map(norm))].filter((p) => {
    if (!p || p.startsWith('/') || p.includes('..') || FORBIDDEN.test(p)) return false;
    if (soft.some((s) => p.startsWith(s))) return true;
    const module = (d) => d.split('/').filter(Boolean).slice(-1)[0];
    return testOrDoc.test(p) && own.some((d) => p.includes(module(d)) || d.includes(p.split('/').filter(Boolean).slice(-1)[0] || '\u0000'));
  });
}

export function triagePrompt({ question, task, rules = '', softDomains = [] }) {
  return `Du bereitest die Entscheidung über eine Rückfrage eines Coding-Agenten vor. Antworte NUR mit einem JSON-Objekt.
Klassifiziere:
"a" = nach den Projektregeln eindeutig lösbar (z. B. Bereichserweiterung um Tests/Doku des eigenen Moduls oder um freigegebene gemeinsame Bereiche).
"b" = braucht eine fachliche Entscheidung eines Menschen.
"c" = die Aufgabe ist falsch geschnitten oder zu groß und sollte neu geschnitten werden.
Felder: {"kind":"a|b|c","summary":"ein Satz","answer":"Antwort an den Agenten (bei a)","domainAdd":["Repo-Pfade (bei a)"],"question":"konkrete Entscheidungsfrage (bei b)","options":[{"label":"kurz","answer":"Antworttext"}] (2-4, bei b),"recommendation":"label der empfohlenen Option (bei b)","split":[{"title":"","domain":[""],"size":"S|M|L"}] (bei c)}.
Erfinde keine Pfade. Niemals vorschlagen: Secrets, Deployment, Keycloak, fremde Module.

## Aufgabe
${task.id} – ${task.title}
Arbeitsbereich: ${(task.domain || []).join(', ') || '-'}
Gemeinsame Bereiche: ${softDomains.join(', ') || '-'}

## Frage des Agenten
${question.question || ''}
${question.context ? `Kontext: ${question.context}\n` : ''}${question.assumption ? `Annahme des Agenten: ${question.assumption}\n` : ''}
## Projektregeln
${String(rules).slice(0, 2500) || '(keine)'}
`;
}

export function parseTriage(text, { task, softDomains = [] } = {}) {
  const m = /\{[\s\S]*\}/.exec(String(text || ''));
  if (!m) return null;
  let v;
  try { v = JSON.parse(m[0]); } catch { return null; }
  const kind = String(v.kind || '').toLowerCase();
  if (!['a', 'b', 'c'].includes(kind)) return null;
  const out = { kind, summary: String(v.summary || '').slice(0, 300) };
  if (kind === 'a') {
    out.answer = String(v.answer || '').slice(0, 800);
    out.domainAdd = safeDomainAdditions(v.domainAdd, task || {}, softDomains);
    // Wurde etwas Unzulässiges vorgeschlagen, ist es kein Regelfall.
    if (Array.isArray(v.domainAdd) && out.domainAdd.length !== new Set(v.domainAdd.map(norm)).size) return { kind: 'b', summary: out.summary || 'Vorschlag enthielt unzulässige Bereiche; Entscheidung nötig.', question: out.summary, options: [], recommendation: null, downgraded: true };
    if (!out.answer) return null;
  } else if (kind === 'b') {
    out.question = String(v.question || out.summary).slice(0, 400);
    out.options = (Array.isArray(v.options) ? v.options : []).slice(0, 4).map((o) => ({ label: String(o.label || '').slice(0, 80), answer: String(o.answer || o.label || '').slice(0, 600) })).filter((o) => o.label);
    out.recommendation = out.options.find((o) => o.label === v.recommendation)?.label || null;
  } else {
    out.split = (Array.isArray(v.split) ? v.split : []).slice(0, 6).map((s) => ({ title: String(s.title || '').slice(0, 120), domain: (Array.isArray(s.domain) ? s.domain : []).map(norm).filter((p) => p && !FORBIDDEN.test(p)), size: ['S', 'M', 'L'].includes(s.size) ? s.size : 'M' })).filter((s) => s.title);
  }
  return out;
}

// Automatische Übernahme (ollama.triage.autoApply) nur für den eng definierten Regelfall: Klasse a mit mindestens einer
// zulässigen Bereichsergänzung (Tests/Doku des eigenen Moduls oder gemeinsame Bereiche), ohne Sensibles in der Antwort.
// Alles andere (reine Textantworten, Klasse b/c) bleibt Sache des Menschen.
export const autoEligible = (triage) => Boolean(triage && triage.kind === 'a' && !triage.downgraded
  && triage.domainAdd?.length > 0 && triage.answer && !FORBIDDEN.test(`${triage.answer} ${triage.domainAdd.join(' ')}`));

// Gleichartige offene Fragen derselben Aufgabe (gleicher normalisierter Text) zu einer Entscheidung bündeln.
export const questionKey = (q) => `${q.taskId}|${String(q.question || '').toLowerCase().replace(/[^a-zäöüß0-9]+/g, ' ').trim().slice(0, 160)}`;
export function duplicatesOf(question, questions) {
  const key = questionKey(question);
  return questions.filter((x) => x.id !== question.id && !x.answer && x.blocking && questionKey(x) === key).map((x) => x.id);
}

export function createTriage(options = {}, { fetchImpl = globalThis.fetch } = {}) {
  const cfg = { ...TRIAGE_DEFAULTS, ...options };
  if (!cfg.enabled || !cfg.model || !cfg.url) return null;
  const endpoint = `${String(cfg.url).replace(/\/+$/, '')}/api/chat`;
  let busy = Promise.resolve();
  return (input) => {
    const run = busy.then(async () => {
      try {
        const response = await fetchImpl(endpoint, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: cfg.model, stream: false, format: 'json', ...(cfg.keepAlive ? { keep_alive: cfg.keepAlive } : {}), options: { temperature: 0.1 }, messages: [{ role: 'user', content: triagePrompt(input) }] }),
          signal: AbortSignal.timeout(cfg.timeoutSeconds * 1000),
        });
        if (!response.ok) return null;
        const text = String((await response.json())?.message?.content || '');
        if (!text || text.length > cfg.maxChars * 4) return null;
        const parsed = parseTriage(text, input);
        return parsed ? { ...parsed, model: cfg.model, at: new Date().toISOString() } : null;
      } catch { return null; }
    });
    busy = run.catch(() => null);
    return run;
  };
}
