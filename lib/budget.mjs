// Harte Grenzen gegen Endlosschleifen: Wiederholungen ohne Änderung erkennen und ein Token-Budget je Aufgabe.
// Reine Funktionen ohne Zugriff auf State, Git oder Prozesse, damit sie einzeln testbar bleiben.

export const BUDGET_DEFAULTS = Object.freeze({
  enabled: true,
  window: 8, // Anzahl der zuletzt fertigen Aufgaben gleicher Größe für den gleitenden Durchschnitt
  minSamples: 3, // darunter gilt der Rückfallwert aus `defaults` (ohne passenden Wert: keine Grenze)
  defaults: Object.freeze({ S: 2_000_000, M: 4_000_000, L: 8_000_000 }), // Rückfall-Mittelwerte je Größe (Tokens inkl. Cache), solange zu wenige Vergleichsaufgaben vorliegen; null/0 = keine Grenze
  estimateFactor: 1.5, // Erstschätzung = Mittel der Vergleichsaufgaben × 1,5 (Erfahrung: Mittel allein ist zu knapp)
  hardFactor: 2, // harte Grenze: 200 % der (bereits angehobenen) Erstschätzung
  graceFactor: 2.5, // erhöhtes Budget nach positiver Entscheidung des Gegen-Agenten: 250 % der Erstschätzung
  rebaseFactor: 0.5, // Zusatzbudget nach Entscheidung des Menschen: halbe Erstschätzung
  reviewerModel: 'sonnet',
});

const finishedAtMs = (task) => {
  const at = task.doneAt || [...(task.history || [])].reverse().find((h) => h?.at)?.at;
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : 0;
};

// Schätzung = Mittel der Tokens der letzten `window` fertigen Aufgaben derselben Größe.
// usageOf(task) liefert den Gesamtverbrauch oder null/undefined, wenn er unbekannt ist.
export function estimateTokens(tasks, usageOf, size, options = {}) {
  const { window, minSamples, defaults } = { ...BUDGET_DEFAULTS, ...options };
  const samples = tasks
    .filter((t) => t.status === 'done' && (t.size || null) === (size || null))
    .map((t) => ({ at: finishedAtMs(t), tokens: Number(usageOf(t)) }))
    .filter((s) => Number.isFinite(s.tokens) && s.tokens > 0)
    .sort((a, b) => a.at - b.at)
    .slice(-window);
  if (samples.length < minSamples) {
    const fallback = Number(defaults?.[size]);
    return Number.isFinite(fallback) && fallback > 0
      ? { estimate: Math.round(fallback), samples: samples.length, source: 'default' }
      : { estimate: null, samples: samples.length };
  }
  const mean = samples.reduce((sum, s) => sum + s.tokens, 0) / samples.length;
  return { estimate: Math.round(mean), samples: samples.length, source: 'samples' };
}

export function budgetFor(meanTokens, samples, options = {}) {
  const { estimateFactor, hardFactor, graceFactor } = { ...BUDGET_DEFAULTS, ...options };
  if (!meanTokens) return { estimate: null, samples, setAt: new Date().toISOString() };
  const estimate = Math.round(meanTokens * estimateFactor);
  return {
    estimate,
    mean: Math.round(meanTokens),
    samples,
    hardLimit: Math.round(estimate * hardFactor),
    graceLimit: Math.round(estimate * graceFactor),
    extended: false,
    setAt: new Date().toISOString(),
  };
}

// ok: unter der harten Grenze. review: harte Grenze erreicht, Stand muss geprüft werden.
// exceeded: nach positiver Prüfung auch die äußerste Grenze erreicht, kein weiterer Aufschub.
export function budgetState(budget, used) {
  if (!budget?.estimate || !(used > 0)) return 'ok';
  if (budget.extended) return used >= budget.graceLimit ? 'exceeded' : 'ok';
  return used >= budget.hardLimit ? 'review' : 'ok';
}

// Nach einer Entscheidung des Menschen: rebaseFactor × Schätzung zusätzlich zum bisherigen Verbrauch, dann wieder Prüfung.
export function rebaseBudget(budget, used, options = {}) {
  const { hardFactor, graceFactor, rebaseFactor } = { ...BUDGET_DEFAULTS, ...options };
  const extra = Math.round(budget.estimate * rebaseFactor);
  return {
    ...budget,
    hardLimit: Math.round(used + extra),
    graceLimit: Math.round(used + extra + budget.estimate * (graceFactor - hardFactor)),
    extended: false,
    reviewedAt: null,
    rebasedAt: new Date().toISOString(),
  };
}

// Fingerabdruck eines Fehlschlags: gleiche Meldung auf gleichem Inhalt des Task-Branches (Baum-Hash) heißt: es hat sich nichts geändert.
export function failureFingerprint(reason, tree) {
  const key = String(reason || '').toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 200);
  return `${key}|${tree || ''}`;
}

export function reviewPrompt({ task, used, budget, handoff, diffStat, dependents = [] }) {
  return `Du bist der Wächter eines Orchestrators. Die Aufgabe ${task.id} ("${task.title}") hat ihr Token-Budget erreicht: verbraucht ${used}, Schätzung ${budget.estimate}, harte Grenze ${budget.hardLimit}.
Du entscheidest als unabhängiger Gegen-Agent, ob die Aufgabe mit einem erhöhten Budget von höchstens ${Math.max(0, budget.graceLimit - used)} weiteren Tokens (etwa ${Math.round((budget.graceLimit - used) / budget.estimate * 100)} % der Schätzung) erfolgreich abgeschlossen werden kann. Die Entscheidung liegt bei dir, kein Mensch wird gefragt.
Antworte mit "finishable": true, wenn der Zwischenstand erfolgversprechend ist: Teilziele sind überwiegend erledigt und gepusht, die Fortschritte der letzten Einträge sind echt (keine Wiederholung derselben Fehler), und der Rest passt in das erhöhte Budget. Bei Schleifen ohne Fortschritt, wiederholten gleichen Fehlschlägen, unklarem Stand oder einem Restumfang, der das erhöhte Budget klar übersteigt: false und im "reason" einen Schnittvorschlag.
Bewerte außerdem, ob der Zwischenstand erfolgversprechend ist. Ist er es nicht, weil das Ticket zu groß oder falsch geschnitten ist, nenne in "reason" einen konkreten Schnittvorschlag (Teilaufgaben).
${dependents.length ? `Von dieser Aufgabe hängen ab: ${dependents.join(', ')}. Das spricht für Fortsetzung bzw. Neuschnitt statt Abbruch.` : 'Von dieser Aufgabe hängen keine weiteren Tickets ab.'}
Antworte ausschließlich mit einer JSON-Zeile: {"finishable": true|false, "reason": "ein Satz"}.

## Handoff
${handoff || '(keine Handoff-Datei)'}

## Änderungen gegenüber dem Integrationszweig
${diffStat || '(keine)'}
`;
}

export function parseVerdict(text) {
  const match = /\{[^{}]*"finishable"[^{}]*\}/s.exec(String(text || ''));
  if (!match) return { finishable: false, reason: 'Keine auswertbare Antwort der Prüfung.' };
  try {
    const v = JSON.parse(match[0]);
    return { finishable: v.finishable === true, reason: String(v.reason || '').slice(0, 300) };
  } catch {
    return { finishable: false, reason: 'Keine auswertbare Antwort der Prüfung.' };
  }
}

export const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} Mio.` : `${Math.round(n / 1e3)} Tsd.`);
