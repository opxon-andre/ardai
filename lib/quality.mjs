import fs from 'node:fs';
import path from 'node:path';

// Zusammenfassung einer Qualitätsprüfung (Coverage, Befunde, Gate) für die Statusseite.
// Erzeugt wird die Datei vom Projekt (z. B. durch dessen Prüfskript); ardai kennt kein bestimmtes Werkzeug.
//
// Schema 1:
//   { schema: 1, generated_at, revision, overall_gate: "passed"|"failed", report_url,
//     components: [{ name, coverage: { lines_percent, branches_percent, baseline_lines_percent },
//                    findings: { total, new, error, warning, info }, gate: "passed"|"failed", detail_url }] }
// Nur Zahlen und Links; Links sind auf http(s), file und einfache Dateinamen im Ordner der Zusammenfassung begrenzt
// (diese liefert ardai per HTTP unter /reports/<Datei> aus, auch bei Fernzugriff).

const GATES = new Set(['passed', 'failed']);
const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const text = (value, max = 200) => (typeof value === 'string' ? value.slice(0, max) : '');
// Erlaubt: http(s), file und ein einfacher Dateiname (wird von ardai unter /reports/ aus dem Ordner der Zusammenfassung ausgeliefert).
export const safeUrl = (value) => (typeof value === 'string' && /^((https?|file):\/\/|[A-Za-z0-9][A-Za-z0-9._-]*\.(html|json|sarif)$)/i.test(value.trim()) ? value.trim().slice(0, 500) : '');

export function normalizeQualitySummary(raw) {
  if (!raw || typeof raw !== 'object' || raw.schema !== 1 || !Array.isArray(raw.components)) return null;
  const components = raw.components.slice(0, 50).map((c) => ({
    name: text(c?.name, 80),
    coverage: {
      lines: number(c?.coverage?.lines_percent),
      branches: number(c?.coverage?.branches_percent),
      baseline: number(c?.coverage?.baseline_lines_percent),
    },
    findings: {
      total: number(c?.findings?.total),
      new: number(c?.findings?.new),
      error: number(c?.findings?.error),
      warning: number(c?.findings?.warning),
      info: number(c?.findings?.info),
    },
    gate: GATES.has(c?.gate) ? c.gate : null,
    url: safeUrl(c?.detail_url),
  })).filter((c) => c.name);
  if (!components.length) return null;
  return {
    generatedAt: text(raw.generated_at, 40),
    revision: text(raw.revision, 40),
    gate: GATES.has(raw.overall_gate) ? raw.overall_gate : null,
    url: safeUrl(raw.report_url),
    components,
  };
}

// ---- Übermittelter Stand (MCP-Werkzeug ardai_quality_submit) ----
// Ein Client (oder das Prüfskript des Projekts) kann die Zusammenfassung an ardai senden, z. B. wenn die Prüfung auf einem anderen
// Rechner läuft als ardai. ardai zeigt sie nur an: Es startet nichts, wertet nichts aus und leitet nichts daraus ab. Abgelegt wird
// im Laufzeitordner (nicht im Projekt). Beim Lesen gilt der jüngere Stand von Datei und Übermittlung.
const MAX_SUBMISSION_CHARS = 200_000;
export const submittedQualityFile = (runtimeDir) => path.join(runtimeDir, 'quality-submitted.json');
const absoluteOnly = (value) => (typeof value === 'string' && /^https?:\/\//i.test(value.trim()) ? value.trim() : '');

// Prüft eine Übermittlung und gibt den Datensatz zum Ablegen zurück; wirft bei ungültiger Eingabe. Gespeichert wird die
// Eingabe im Schema 1 (beim Lesen erneut geprüft), Verweise auf Dateien des Projekts entfallen: nur http(s)-Adressen.
export function prepareSubmission(raw, { source = '', now = Date.now } = {}) {
  let size = 0;
  try { size = JSON.stringify(raw)?.length ?? 0; } catch { size = Infinity; }
  if (size > MAX_SUBMISSION_CHARS) throw new Error(`Zusammenfassung zu groß (höchstens ${MAX_SUBMISSION_CHARS} Zeichen).`);
  const summary = normalizeQualitySummary(raw);
  if (!summary) throw new Error('Ungültige Zusammenfassung: erwartet { schema: 1, components: [{ name, coverage, findings, gate }] } mit mindestens einem benannten Baustein.');
  const clean = JSON.parse(JSON.stringify(raw));
  clean.report_url = absoluteOnly(clean.report_url);
  for (const component of clean.components) if (component && typeof component === 'object') component.detail_url = absoluteOnly(component.detail_url);
  return { receivedAt: new Date(now()).toISOString(), source: text(String(source || ''), 80), summary: clean, components: summary.components.length };
}

export function writeSubmittedQuality(file, submission) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ receivedAt: submission.receivedAt, source: submission.source, summary: submission.summary })}\n`);
  fs.renameSync(tmp, file);
}

function readSubmittedQuality(file) {
  if (!file) return null;
  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    const summary = normalizeQualitySummary(stored?.summary);
    return summary && Date.parse(stored.receivedAt) ? { summary, receivedAt: stored.receivedAt, source: text(stored.source, 80) } : null;
  } catch { return null; }
}

// Anzeigestand: Datei des Projekts und übermittelter Stand; der jüngere gewinnt (Zeitpunkt der Übermittlung gegen Änderungszeit der Datei).
export function readQuality(file, submittedFile) {
  const fromFile = readQualitySummary(file);
  const submitted = readSubmittedQuality(submittedFile);
  if (!submitted) return fromFile;
  const fileTime = fromFile && !fromFile.empty && !fromFile.error ? (() => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } })() : 0;
  if (fileTime > Date.parse(submitted.receivedAt)) return fromFile;
  return { ...submitted.summary, via: 'mcp', receivedAt: submitted.receivedAt, source: submitted.source };
}

// null: nicht konfiguriert; { empty } wenn die Datei noch fehlt (noch keine Prüfung gelaufen); { error } bei unlesbarer Datei;
// sonst die normalisierte Zusammenfassung.
export function readQualitySummary(file) {
  if (!file) return null;
  if (!fs.existsSync(file)) return { empty: true };
  try {
    const summary = normalizeQualitySummary(JSON.parse(fs.readFileSync(file, 'utf8')));
    return summary || { error: 'unlesbar oder falsches Schema' };
  } catch {
    return { error: 'unlesbar oder falsches Schema' };
  }
}
