import fs from 'node:fs';

// Gegenstelle ansprechen: ein ardai-MCP-Server über "Streamable HTTP" (zustandslos, JSON-RPC per POST).
// Der Aufrufer liefert die Adresse (…/mcp oder die Basisadresse) und das API-Token der Gegenstelle.

export function mcpEndpoint(url) {
  const parsed = new URL(url);
  // http:// ist bewusst erlaubt (lokales Netz): das Token geht dann im Klartext über die Leitung. Über öffentliche
  // Verbindungen sorgt der Betreiber für https (z. B. Proxy mit TLS).
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Adresse der Gegenstelle muss http:// oder https:// sein.');
  parsed.search = '';
  parsed.hash = '';
  parsed.pathname = parsed.pathname.replace(/\/+$/, '').replace(/\/mcp$/, '') + '/mcp';
  return parsed.href;
}

export function remoteToken(env = process.env, tokenFile = null) {
  const token = tokenFile ? fs.readFileSync(tokenFile, 'utf8').trim() : env.ARDAI_REMOTE_TOKEN?.trim();
  if (!token) throw new Error('API-Token der Gegenstelle fehlt: Umgebungsvariable ARDAI_REMOTE_TOKEN setzen oder --token-file angeben.');
  return token;
}

export async function callRemote(url, token, name, args = {}, { fetchImpl = fetch, timeoutMs = 120_000 } = {}) {
  const response = await fetchImpl(mcpEndpoint(url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status === 401) throw new Error('Gegenstelle lehnt das Token ab (401).');
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(`Gegenstelle antwortet mit HTTP ${response.status}.`);
  if (body.error) throw new Error(`Gegenstelle: ${body.error.message}`);
  const text = body.result?.content?.[0]?.text ?? '';
  if (body.result?.isError) throw new Error(text || 'Gegenstelle meldet einen Fehler.');
  try { return JSON.parse(text); } catch { return text; }
}
