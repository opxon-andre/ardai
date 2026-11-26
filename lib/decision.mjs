// Fragen als Entscheidungsvorlage: Jede Frage soll ohne Rückfrage verständlich sein und möglichst nur noch eine Auswahl aus
// vorbereiteten Optionen verlangen. Optionen kommen vom Agenten (Ergebnisdatei) oder von ardai selbst. Sie werden im selben
// Format abgelegt wie die Vorschläge der Triage (q.triage, kind "b"), damit Oberfläche, MCP und "triage-accept" sie gleich behandeln.
//   option: { label, answer, consequence?, command? }   command "ack" = nur bestätigen; "close" = Frage schließen, Aufgabe nicht fortsetzen, keine Folgeaufgabe

const clip = (v, max) => String(v ?? '').trim().slice(0, max);

export function cleanOptions(options) {
  return (Array.isArray(options) ? options : []).map((o) => {
    const label = clip(o?.label ?? (typeof o === 'string' ? o : ''), 80);
    const answer = clip(o?.answer ?? label, 600);
    const consequence = clip(o?.consequence, 300);
    return { label, answer, ...(consequence ? { consequence } : {}), ...(['ack', 'close'].includes(o?.command) ? { command: o.command } : {}) };
  }).filter((o) => o.label).slice(0, 4);
}

// Hängt q.triage an, wenn Optionen vorhanden sind. source: "Agent" | "ardai" (Anzeige "Vorschlag (…)").
export function attachDecision(q, { options, recommendation, source = 'Agent' } = {}) {
  const list = cleanOptions(options ?? q.options);
  if (!list.length) return q;
  const wanted = clip(recommendation ?? q.recommendation, 80);
  const recommended = list.find((o) => o.label === wanted)?.label || null;
  q.options = list;
  q.recommendation = recommended || undefined;
  q.triage = { kind: 'b', summary: clip(q.question, 300), question: clip(q.question, 400), options: list, recommendation: recommended, model: source, at: new Date().toISOString() };
  return q;
}

// Texte der von ardai selbst gestellten Fragen (Situation, was geschah, was eine Antwort bewirkt).
export function failedDecision({ task, failures, unchanged, reason, cli }) {
  return {
    question: `${task.id} „${String(task.title || '').slice(0, 80)}“ ist gescheitert und ruht. Soll ardai es erneut versuchen?`,
    context: `Nach ${failures} Fehlversuchen hat ardai aufgegeben${unchanged ? '; der letzte Versuch endete mit demselben Fehler auf unverändertem Stand, ein weiterer Lauf ohne neuen Hinweis wird vermutlich gleich scheitern' : ''}. Letzte Ursache: ${reason}`,
    assumption: 'Die Aufgabe ruht, andere Aufgaben laufen weiter. Der Stand liegt gesichert auf dem Branch.',
    options: [{ label: 'Erneut versuchen', answer: 'Erneut versuchen.', consequence: 'Fehlerzähler und Budget werden zurückgesetzt, die Aufgabe läuft sofort wieder an.' },
      { label: 'Nicht weiterverfolgen', answer: 'Nicht weiterverfolgen', command: 'close', consequence: 'Die Aufgabe bleibt gescheitert liegen, es startet nichts Neues.' }],
    recommendation: unchanged ? undefined : 'Erneut versuchen',
    hint: `Wenn die Ursache bekannt ist, schreibe sie als Antwort (Freitext): der Agent bekommt sie beim nächsten Versuch. Ohne Antwort bleibt die Aufgabe liegen; Verwerfen: ${cli} clean ${task.id}.`,
  };
}

export function budgetDecision({ task, usedText, estimateText, limitText, why, dependents, cli }) {
  return {
    question: `${task.id} hat sein Token-Budget aufgebraucht (${usedText} verbraucht, geschätzt ${estimateText}, harte Grenze ${limitText}). Weiterarbeiten lassen?`,
    context: `${why} ${dependents.length ? `Abhängige Tickets, die auf diese Aufgabe warten: ${dependents.join(', ')}.` : 'Keine anderen Tickets hängen davon ab.'}`,
    assumption: 'Die Aufgabe ruht, die Arbeit ist auf dem Branch gesichert.',
    options: [{ label: 'Mit Zusatzbudget weiter', answer: 'Weiterarbeiten mit Zusatzbudget.', consequence: 'Die Aufgabe bekommt die Hälfte der Schätzung als Zusatzbudget und läuft weiter.' },
      { label: 'Hier beenden', answer: 'Hier beenden', command: 'close', consequence: 'Die Aufgabe bleibt mit dem gesicherten Stand auf dem Branch liegen, es läuft nichts weiter.' }],
    recommendation: dependents.length ? 'Mit Zusatzbudget weiter' : undefined,
    hint: `Alternativ in kleinere Tickets neu schneiden oder beenden (${cli} stop ${task.id} bzw. ${cli} clean ${task.id}).`,
  };
}

export function foreignTestsDecision({ task, count }) {
  return {
    question: `${task.id} ist fertig. ${count} rote Tests liegen außerhalb des Arbeitsbereichs (nicht durch diese Änderung verursacht). Soll dafür eine Folgeaufgabe angelegt werden?`,
    assumption: 'Die Aufgabe wurde trotzdem abgeschlossen und gemergt.',
    options: [
      { label: 'Folgeaufgabe anlegen', answer: 'Die roten Tests in einer Folgeaufgabe beheben.', consequence: 'Es entsteht ein Nachtrag zu diesem Ticket, der die roten Tests angeht.' },
      { label: 'Ignorieren', answer: 'Ignorieren', command: 'ack', consequence: 'Nichts weiter; der Hinweis verschwindet.' },
    ],
  };
}
