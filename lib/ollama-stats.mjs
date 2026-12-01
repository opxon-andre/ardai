// Zähler für Ollama-Aufrufe seit dem Start (Anzeige in der Kachel "Ollama"): macht sichtbar, wer wie viele Anfragen stellt.
// Gezählt wird, was ardai selbst über fetch sendet (Statusprüfung, Triage/Glättung/Chat). Die Embeddings des Code Review Graph laufen
// in einem eigenen Python-Prozess; dort zählt ardai Läufe und eingebettete Vektoren aus der Zusammenfassung des Jobs.

export function createStats(now = Date.now) {
  const data = { since: now(), status: { ok: 0, failed: 0 }, generate: { ok: 0, failed: 0 }, embedRuns: 0, embedFailed: 0, embedSkipped: 0, embedVectors: 0 };
  const classify = (pathname) => (/^\/api\/(tags|ps)$/.test(pathname) ? 'status' : /^\/(api|v1)\//.test(pathname) ? 'generate' : null);
  return {
    data,
    // Zählt eine Anfrage an die Ollama-Adresse. outcome: 'ok' | 'failed'
    request(pathname, outcome) { const kind = classify(pathname); if (kind) data[kind][outcome === 'ok' ? 'ok' : 'failed'] += 1; },
    embedRun({ ok, vectors = 0 } = {}) { data.embedRuns += 1; if (ok) data.embedVectors += vectors; else data.embedFailed += 1; },
    embedSkipped() { data.embedSkipped += 1; },
    snapshot() { return JSON.parse(JSON.stringify({ ...data, since: new Date(data.since).toISOString() })); },
  };
}

// Ersetzt fetch durch eine zählende Hülle. Nur Anfragen an die (zur Aufrufzeit) wirksame Ollama-Adresse werden gezählt.
export function instrumentFetch(stats, getUrl, target = globalThis) {
  const original = target.fetch;
  if (typeof original !== 'function' || original.__ollamaCounted) return;
  const wrapped = async function fetchCounted(input, init) {
    let pathname = null;
    try {
      const base = new URL(String(getUrl() || ''));
      const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
      if (url.origin === base.origin) pathname = url.pathname;
    } catch { /* keine gültige Adresse: nicht zählen */ }
    if (pathname === null) return original.call(target, input, init);
    try {
      const response = await original.call(target, input, init);
      stats.request(pathname, response.ok ? 'ok' : 'failed');
      return response;
    } catch (error) { stats.request(pathname, 'failed'); throw error; }
  };
  wrapped.__ollamaCounted = true;
  target.fetch = wrapped;
}
