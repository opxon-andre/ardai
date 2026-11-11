// Fortlaufende Übernahme ("Auf laufende Aufgaben warten"): die abholende Instanz fragt regelmäßig bei der
// Gegenstelle nach und übernimmt, was dort inzwischen fertig ist, bis dort nichts mehr läuft. Mehrere Prozesse
// (Runner, Web-Oberfläche) rufen denselben Takt auf; ein befristeter Anspruch in der Plandatei sorgt dafür,
// dass immer nur einer einen Schritt ausführt. Dieses Modul enthält nur die Regeln.

export const FOLLOW_POLL_MS = 30_000;
const CLAIM_MS = 150_000; // länger als der längste Schritt, damit ein abgestürzter Prozess niemanden blockiert
const RETRY_MIN_MS = 30_000;
const RETRY_MAX_MS = 15 * 60_000;

const iso = (ms) => new Date(ms).toISOString();

// Liefert den Plan mit gesetztem Anspruch, wenn jetzt ein Schritt fällig ist, sonst null.
export function followClaim(plan, { force = false, now = Date.now() } = {}) {
  if (plan.claimUntil && Date.parse(plan.claimUntil) > now) return null;
  if (!force) {
    if (plan.retryAt && Date.parse(plan.retryAt) > now) return null;
    if (plan.lastStepAt && now - Date.parse(plan.lastStepAt) < FOLLOW_POLL_MS) return null;
  }
  return { ...plan, claimUntil: iso(now + CLAIM_MS), lastStepAt: iso(now) };
}

export function followFail(plan, message, { now = Date.now() } = {}) {
  const tries = (plan.tries || 0) + 1;
  return { ...plan, tries, lastError: String(message).slice(0, 500), retryAt: iso(now + Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (tries - 1))), claimUntil: null };
}
