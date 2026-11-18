import crypto from 'node:crypto';

// MCP-Server (Model Context Protocol) für ardai: "Streamable HTTP" im zustandslosen Betrieb, also JSON-RPC 2.0
// per POST auf /mcp mit JSON-Antworten. Es gibt bewusst keinen Server-Push (GET → 405) und keine Sitzungen.
// Authentifizierung: Bearer-Token (statischer Wert oder dynamische Prüfung), getrennt vom Browser-Login.
// Keine Sperre nach Fehlversuchen (hinter einem Proxy teilen sich alle die Absenderadresse, eine Sperre wäre ein
// Aussperr-Angriff): ein langes Zufalls-Token macht Durchprobieren aussichtslos, jeder Fehlversuch wird verzögert.
// Das Protokoll ist klein genug, um es ohne Abhängigkeit zu sprechen: initialize, ping, tools/list, tools/call.

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const FAILURE_DELAY_MS = 200;
const SESSION_GAP_MS = 30 * 60_000;     // nach so langer Pause gilt der nächste Zugriff wieder als neue Anmeldung
const FAIL_LOG_PER_MINUTE = 10;         // Fehlversuche je Absender, danach nur noch eine Sammelmeldung

// Fremde Texte (Header) dürfen das Protokoll nicht verfälschen: nur druckbares ASCII, begrenzte Länge.
const clean = (value, max = 120) => String(value ?? '').replace(/[^\x20-\x7e]/g, '?').slice(0, max);

const ERR = { parse: -32700, request: -32600, method: -32601, params: -32602, internal: -32603 };

const safeEqual = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

// Prüft nur, was die Werkzeug-Schemata verwenden: required, type, enum, items.type, maxLength.
export function validateArgs(schema, args) {
  const problems = [];
  const value = args ?? {};
  if (typeof value !== 'object' || Array.isArray(value)) return ['arguments must be an object'];
  for (const name of schema.required || []) if (value[name] === undefined) problems.push(`missing "${name}"`);
  for (const [name, spec] of Object.entries(schema.properties || {})) {
    const v = value[name];
    if (v === undefined) continue;
    const ok = spec.type === 'array' ? Array.isArray(v) && v.every((x) => !spec.items?.type || typeof x === spec.items.type) : typeof v === spec.type;
    if (!ok) problems.push(`"${name}" must be ${spec.type}${spec.items ? ` of ${spec.items.type}` : ''}`);
    else if (spec.enum && !spec.enum.includes(v)) problems.push(`"${name}" must be one of ${spec.enum.join(', ')}`);
    else if (spec.maxLength && typeof v === 'string' && v.length > spec.maxLength) problems.push(`"${name}" is longer than ${spec.maxLength}`);
  }
  for (const name of Object.keys(value)) if (!schema.properties?.[name]) problems.push(`unknown argument "${name}"`);
  return problems;
}

// tools: [{ name, description, inputSchema, annotations?, run(args) → string | object }]
export function createMcp({ token, authorizeToken, tools, serverInfo = { name: 'ardai', version: '1.0.0' }, allowedOrigins = [], log = () => {}, audit = () => {}, now = Date.now, instructions, maxBody = 8_000_000 } = {}) {
  if (typeof authorizeToken !== 'function' && (!token || token.length < 32)) throw new Error('ARDAI_API_TOKEN: at least 32 characters required');
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });

  // Wer ruft an? Die Verbindungsadresse ist verlässlich; ein Proxy-Header (X-Forwarded-For) ist nur ein Hinweis,
  // weil jeder Client ihn setzen kann, und wird deshalb getrennt und als ungeprüft protokolliert.
  const who = (req) => ({ source: clean(req.socket?.remoteAddress, 64) || '?', forwarded: req.headers['x-forwarded-for'] ? clean(req.headers['x-forwarded-for'], 100) : undefined, client: clean(req.headers['user-agent'], 100) || undefined });
  const lastSeen = new Map();
  const failures = new Map();
  const record = (entry) => { try { audit({ at: new Date(now()).toISOString(), ...entry }); } catch (error) { log(`MCP-Protokoll: ${error.message}`); } };
  function denied(req, reason) {
    const w = who(req);
    const bucket = failures.get(w.source);
    const t = now();
    if (!bucket || t - bucket.since > 60_000) failures.set(w.source, { since: t, count: 1 });
    else bucket.count += 1;
    const count = failures.get(w.source).count;
    if (count <= FAIL_LOG_PER_MINUTE) record({ event: 'denied', reason, ...w });
    else if (count === FAIL_LOG_PER_MINUTE + 1) record({ event: 'denied', reason: 'weitere Fehlversuche dieser Minute werden nicht einzeln protokolliert', ...w });
  }
  function authenticated(req) {
    const w = who(req);
    const t = now();
    if (t - (lastSeen.get(w.source) ?? -Infinity) > SESSION_GAP_MS) record({ event: 'login', ...w });
    lastSeen.set(w.source, t);
    if (lastSeen.size > 1000) for (const [key, at] of lastSeen) if (t - at > SESSION_GAP_MS) lastSeen.delete(key);
    return w;
  }

  async function dispatch(message, who = {}) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return rpcError(message?.id, ERR.request, 'Invalid request');
    const { id, method, params } = message;
    const isNotification = id === undefined;
    try {
      switch (method) {
        case 'initialize': {
          const requested = params?.protocolVersion;
          return rpcResult(id, { protocolVersion: SUPPORTED.includes(requested) ? requested : SUPPORTED[0], capabilities: { tools: { listChanged: false } }, serverInfo, ...(instructions ? { instructions } : {}) });
        }
        case 'ping': return rpcResult(id, {});
        case 'tools/list': return rpcResult(id, { tools: tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations ? { annotations } : {}) })) });
        case 'tools/call': {
          const tool = byName.get(params?.name);
          if (!tool) return rpcError(id, ERR.params, `Unknown tool: ${params?.name}`);
          const problems = validateArgs(tool.inputSchema, params.arguments);
          if (problems.length) return rpcError(id, ERR.params, `Invalid arguments: ${problems.join('; ')}`);
          try {
            const out = await tool.run(params.arguments ?? {});
            record({ event: 'call', tool: tool.name, ok: true, ...who });
            return rpcResult(id, { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }], isError: false });
          } catch (error) {
            // Fehler des Werkzeugs sind Ergebnisse (damit das Modell sie sieht), keine Protokollfehler.
            log(`MCP ${tool.name}: ${error.message}`);
            record({ event: 'call', tool: tool.name, ok: false, ...who });
            return rpcResult(id, { content: [{ type: 'text', text: error.message }], isError: true });
          }
        }
        default:
          if (isNotification || method.startsWith('notifications/')) return null;
          return rpcError(id, ERR.method, `Method not found: ${method}`);
      }
    } catch (error) {
      log(`MCP ${method}: ${error.message}`);
      return rpcError(id, ERR.internal, 'Internal error');
    }
  }

  // ctx: { req, res, send, readBody }  – readBody liefert den geparsten JSON-Text oder wirft.
  async function handle({ req, res, send, readText }) {
    const json = (code, body, headers = {}) => send(code, JSON.stringify(body), 'application/json; charset=utf-8', headers);
    const origin = req.headers.origin;
    // Schutz gegen DNS-Rebinding und fremde Webseiten: Browser senden immer einen Origin, MCP-Clients nicht.
    if (origin && !allowedOrigins.includes(origin)) denied(req, 'Origin nicht erlaubt');
    if (origin && !allowedOrigins.includes(origin)) return json(403, rpcError(null, ERR.request, 'Origin not allowed'));
    if (req.method !== 'POST') return send(405, '', 'text/plain; charset=utf-8', { Allow: 'POST' });
    const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!match || !(typeof authorizeToken === 'function' ? await authorizeToken(match[1]) : safeEqual(match[1], token))) {
      denied(req, match ? 'Token falsch' : 'Token fehlt');
      await new Promise((resolve) => { setTimeout(resolve, FAILURE_DELAY_MS).unref?.(); });
      return json(401, rpcError(null, ERR.request, 'Unauthorized'), { 'WWW-Authenticate': 'Bearer realm="ardai"' });
    }
    const caller = authenticated(req);
    let payload;
    try { payload = JSON.parse(await readText(req, maxBody)); }
    catch (error) { return json(error.message === 'Body too large' ? 413 : 400, rpcError(null, ERR.parse, error.message === 'Body too large' ? 'Body too large' : 'Parse error')); }
    if (Array.isArray(payload)) {
      if (!payload.length) return json(400, rpcError(null, ERR.request, 'Empty batch'));
      const replies = (await Promise.all(payload.map((item) => dispatch(item, caller)))).filter(Boolean);
      return replies.length ? json(200, replies) : send(202, '', 'text/plain; charset=utf-8');
    }
    const reply = await dispatch(payload, caller);
    return reply ? json(200, reply) : send(202, '', 'text/plain; charset=utf-8');
  }

  return { handle, dispatch, tools };
}
