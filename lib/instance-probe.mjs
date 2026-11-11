import { mcpEndpoint } from './state-transfer.mjs';

// Verbindungstest zu einer anderen ardai-Instanz. Geprüft wird nur, ob dort ardai antwortet – ohne Token. Ein Server, der
// zwar antwortet, aber noch kein Token von uns kennt, gilt als erreichbar. Zwei Anfragen laufen parallel:
//   GET  <Adresse>/healthz  → ardai antwortet "ok" (oder lehnt den Host-Namen ab: dann steht das ausdrücklich da)
//   POST <Adresse>/mcp      → 401 mit Bearer-Realm "ardai" heißt: der MCP-Zugang ist eingeschaltet

const REASONS = {
  ECONNREFUSED: 'Verbindung abgelehnt (läuft ardai dort, stimmt der Port?)',
  ENOTFOUND: 'Name nicht auflösbar',
  EAI_AGAIN: 'Name nicht auflösbar',
  EHOSTUNREACH: 'Rechner nicht erreichbar',
  ENETUNREACH: 'Netz nicht erreichbar',
  ECONNRESET: 'Verbindung vom Gegenüber abgebrochen',
  ETIMEDOUT: 'keine Antwort (Zeitüberschreitung)',
  UND_ERR_CONNECT_TIMEOUT: 'keine Antwort (Zeitüberschreitung)',
};

function reason(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'keine Antwort (Zeitüberschreitung)';
  const code = error?.cause?.code || error?.code;
  if (REASONS[code]) return REASONS[code];
  if (/CERT|SSL|TLS/i.test(String(code))) return `Zertifikat/TLS-Fehler (${code})`;
  return String(error?.cause?.message || error?.message || 'unbekannter Fehler').slice(0, 160);
}

export async function probeInstance(url, { fetchImpl = fetch, timeoutMs = 4000 } = {}) {
  const base = mcpEndpoint(url).replace(/\/mcp$/, '');
  const request = async (suffix, init = {}) => {
    try {
      const response = await fetchImpl(base + suffix, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      return { status: response.status, text: (await response.text().catch(() => '')).slice(0, 200), auth: response.headers.get('www-authenticate') || '' };
    } catch (error) { return { error }; }
  };
  const [health, mcp] = await Promise.all([
    request('/healthz'),
    request('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) }),
  ]);
  const at = new Date().toISOString();
  const mcpOn = mcp.status === 401 && /ardai/i.test(mcp.auth);
  const hostBlocked = [health, mcp].some((r) => r.status === 403 && /Forbidden host/i.test(r.text));
  const answers = health.status === 200 && health.text.trim() === 'ok';

  if (answers || mcpOn || hostBlocked) {
    const notes = [];
    if (hostBlocked) notes.push('ardai antwortet, lehnt aber diesen Host-Namen ab (dort ARDAI_UI_ALLOWED_HOSTS ergänzen)');
    else if (!mcpOn) notes.push('MCP-Zugang dort nicht eingeschaltet (ARDAI_API_TOKEN_FILE)');
    return { reachable: true, mcp: mcpOn, hostBlocked, detail: notes.join('; ') || 'ardai antwortet', at };
  }
  if (health.error && mcp.error) return { reachable: false, mcp: false, hostBlocked: false, detail: reason(health.error), at };
  const other = health.status ?? mcp.status;
  return { reachable: false, mcp: false, hostBlocked: false, detail: other ? `Antwort stammt nicht von ardai (HTTP ${other})` : reason(health.error || mcp.error), at };
}
