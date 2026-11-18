// Benachrichtigung bei Stillstand (nichts läuft, der Mensch wird erwartet) über einen frei konfigurierbaren Webhook:
// ein JSON-POST { text, event, ... }. "text" funktioniert direkt mit Slack-/Teams-/Mattermost-/ntfy-kompatiblen
// Endpunkten. Jeder Fehler wird nur gemeldet, ardai läuft unverändert weiter.

export const notifyOptions = (cfg = {}) => ({
  webhookUrl: String(cfg.webhookUrl || '').trim() || null,
  repeatMinutes: Math.max(1, Number(cfg.repeatMinutes ?? 360)),
});

// Neuer Stillstand (anderer Schlüssel) oder derselbe nach repeatMinutes erneut: true. prev = { key, at } | null.
export function shouldNotify(prev, key, now, repeatMinutes) {
  if (!prev || prev.key !== key) return true;
  return now - prev.at >= repeatMinutes * 60_000;
}

// Schlüssel eines Stillstands: gleiche wartende Aufgaben + gleiche Zahl offener Fragen = derselbe Stillstand.
export const stallKey = (stall) => `${[...stall.waiting].sort().join(',')}|${stall.questions}`;

export async function sendWebhook(url, payload, { fetchImpl = globalThis.fetch, timeoutMs = 10_000 } = {}) {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) return { ok: false, error: 'nur http(s)' };
    const response = await fetchImpl(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok ? { ok: true } : { ok: false, error: `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
}
