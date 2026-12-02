import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { localAddresses, urlHost } from './network.mjs';
import { createLogGate } from './util.mjs';

// Local web UI for ardai. Security:
// - binds to 127.0.0.1 by default; remote binding requires explicit configuration
// - Host header must match the bind address, loopback or an explicit allowlist
// - every request needs the random token (stable across restarts when the caller passes a stored one) (?t= for the page, header
//   X-Orchestrator-Token for API/fragment), so other websites open in the browser
//   cannot trigger actions on localhost.

export const ACTIONS = ['stop', 'clean', 'retry', 'start', 'triage-accept', 'answer', 'close', 'work', 'runner-start', 'agent-enabled', 'phasetests-enabled', 'usage-reset', 'weekly-limit', 'project-open', 'overage', 'archive', 'unarchive', 'ack', 'reload', 'draft', 'merge-main', 'instance-add', 'instance-remove', 'instance-token', 'transfer-schedule', 'transfer-cancel', 'transfer-pull', 'transfer-peek', 'pull-cancel', 'instance-probe', 'ollama-settings', 'chat-send', 'chat-confirm', 'chat-reset', 'agent-login-start', 'agent-login-code', 'agent-login-cancel', 'cloud-connect', 'cloud-disconnect', 'cloud-pair-code', 'cloud-remove', 'cloud-command', 'cloud-resume', 'cloud-queue-add', 'cloud-queue-handover', 'cloud-queue-requeue', 'cloud-queue-remove', 'cloud-pull', 'cloud-project-delete', 'cloud-project-accept', 'cloud-project-reject', 'cloud-project-send', 'cloud-project-import', 'cloud-project-update', 'project-settings-save', 'project-create', 'project-register', 'project-unregister'];

export async function startServer({ port, host: bindHost = '127.0.0.1', allowedHosts = [], reportsDir = null, t, page, fragment, help, requirements, instances, agents, settings, chat, chatVisible, pages = {}, publicRoutes = null, basePath = '', auth = null, mcp = null, onAction, getData, log, token = crypto.randomBytes(18).toString('base64url') }) {
  let actualPort = port;
  const wildcard = ['0.0.0.0', '::'].includes(bindHost);
  const lanHosts = wildcard ? localAddresses().filter((ip) => bindHost === '::' || !ip.includes(':')) : [];

  const errorGate = createLogGate(); const deniedGate = createLogGate();
  const logDenied = (message) => { const skipped = deniedGate(message.replace(/d+.d+.d+.d+|[0-9a-f:]{6,}/g, '?')); if (skipped >= 0) (log?.warn || log)?.(`${message}${skipped ? ` (${skipped} weitere unterdrückt)` : ''}`); };

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    res.on('finish', () => log?.debug?.(`${req.method} ${String(req.url).split('?')[0]} → ${res.statusCode} (${Date.now() - started} ms)`));
    const send = (code, body, type = 'text/html; charset=utf-8', headers = {}) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', ...headers });
      res.end(body);
    };
    const redirect = (location, headers = {}) => { res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...headers }); res.end(); };
    const json = (code, obj) => send(code, JSON.stringify(obj), 'application/json; charset=utf-8');
    try {
      const host = req.headers.host || '';
      const address = bindHost.includes(':') ? `[${bindHost}]` : bindHost;
      const authorities = new Set([`127.0.0.1:${actualPort}`, `localhost:${actualPort}`, `[::1]:${actualPort}`]);
      for (const ip of lanHosts) authorities.add(`${urlHost(ip)}:${actualPort}`);
      if (!['0.0.0.0', '::'].includes(bindHost)) authorities.add(`${address}:${actualPort}`);
      for (const name of allowedHosts) { authorities.add(name); authorities.add(`${name}:${actualPort}`); }
      if (!authorities.has(host)) { logDenied(`Host abgelehnt: ${host.slice(0, 80)} (${req.socket.remoteAddress}); ARDAI_UI_ALLOWED_HOSTS prüfen`); return send(403, 'Forbidden host'); }
      const url = new URL(req.url, `http://${host}`);
      // Hinter einem Proxy entweder mit entferntem Präfix (Standard) oder mit Präfix: beides wird angenommen.
      // Die Seiten verwenden relative Adressen und funktionieren deshalb unter jedem Präfix.
      let pathname = url.pathname;
      if (basePath && pathname === basePath) { res.writeHead(308, { Location: `${basePath}/${url.search}`, 'Cache-Control': 'no-store' }); return res.end(); }
      if (basePath && pathname.startsWith(`${basePath}/`)) pathname = pathname.slice(basePath.length);
      if (pathname === '/healthz') return send(200, 'ok', 'text/plain; charset=utf-8'); // Container-Healthcheck, ohne Anmeldung
      // MCP hat eigene Authentifizierung (Bearer-Token): weder Sitzung noch UI-Token gelten hier.
      if (mcp && pathname === '/mcp') return await mcp.handle({ req, res, send, readText });
      // Schnittstelle der Zentrale für Worker: eigene Authentifizierung (Kopplungscode bzw. Bearer-Token), keine Sitzung.
      if (publicRoutes && await publicRoutes({ req, res, url, pathname, send, readText })) return;
      if (auth && await auth.handle({ req, res, url, pathname, send, redirect })) return;
      // Mit Anmeldung genügt eine Sitzung für Seiten und Abfragen; Aktionen brauchen zusätzlich das Token im Header
      // (steht nur in Seiten, die ein angemeldeter Nutzer erhält). Das Token in der Adresse gilt dann nicht mehr:
      // es würde in Proxy-Logs und Verlauf landen.
      const session = auth ? auth.session(req) : null;
      const authed = Boolean(session) || req.headers['x-orchestrator-token'] === token || (!auth && url.searchParams.get('t') === token);
      if (!authed) {
        if (req.headers['x-orchestrator-token'] || url.searchParams.get('t')) logDenied(`Zugriff mit ungültigem Token auf ${req.method} ${pathname} von ${req.socket.remoteAddress}`);
        else log?.debug?.(`Zugriff ohne Anmeldung auf ${req.method} ${pathname} von ${req.socket.remoteAddress}`);
        if (!auth) return send(403, `<p>${t('ui.forbidden')}</p>`);
        if (req.method === 'GET' && !/^\/(?:api|fragment|reports)(?:\/|$)/.test(pathname)) return redirect('login');
        return json(401, { ok: false, login: true, message: t('ui.forbidden') });
      }
      // Reiter "Chat" nur, wenn Ollama bereitsteht (letzter bekannter Stand, wartet nie auf das Netz).
      const chatOn = Boolean(chatVisible && (() => { try { return chatVisible(); } catch { return false; } })());
      const shell = (html) => String(html)
        .replace('<!--ardai-chat-->', chatOn ? `<a href="chat?t=${encodeURIComponent(token)}">Chat</a>` : '')
        .replace('<!--ardai-logout-->', session ? `<a class="logout" href="logout">${t('ui.logout')}</a>` : '');

      if (req.method === 'GET' && pathname === '/') return send(200, shell(await page(token)));
      if (req.method === 'GET' && pathname === '/help' && help) return send(200, shell(await help(token)));
      if (req.method === 'GET' && pathname === '/chat' && chat) return send(200, shell(await chat(token)));
      if (req.method === 'GET' && pathname === '/settings' && settings) return send(200, shell(await settings(token)));
      if (req.method === 'GET' && pathname === '/agents' && agents) return send(200, shell(await agents(token)));
      if (req.method === 'GET' && pathname === '/instances' && instances) return send(200, shell(await instances(token)));
      if (req.method === 'GET' && Object.hasOwn(pages, pathname)) return send(200, shell(await pages[pathname](token)));
      if (req.method === 'GET' && pathname === '/requirements' && requirements) return send(200, shell(await requirements(token)));
      if (req.method === 'GET' && pathname === '/fragment') return send(200, shell(await fragment(token)));
      if (req.method === 'GET' && getData && ['/api/usage', '/api/project', '/api/drafts', '/api/instances', '/api/ollama', '/api/usage-stats', '/api/chat', '/api/agent-login', '/api/cloud', '/api/cloud-projects', '/api/cloud-queue', '/api/projects-config', '/api/project-settings'].includes(pathname)) {
        try { return json(200, await getData(pathname.slice(5), url.searchParams)); }
        catch (error) { return json(400, { ok: false, message: error.message }); }
      }
      const report = pathname.match(/^\/reports\/([A-Za-z0-9._-]+\.(?:html|json|sarif))$/);
      if (req.method === 'GET' && report && reportsDir) {
        // Nur Dateien direkt im Berichtsordner; das Token ist oben bereits geprüft.
        const file = path.join(reportsDir, report[1]);
        let body;
        try { body = fs.readFileSync(file); } catch { return send(404, 'Not found'); }
        const types = { '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.sarif': 'application/json; charset=utf-8' };
        res.writeHead(200, { 'Content-Type': types[path.extname(file)], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" });
        return res.end(body);
      }
      const m = pathname.match(/^\/api\/([a-z-]+)$/);
      if (req.method === 'POST' && m && ACTIONS.includes(m[1])) {
        if (req.headers['x-orchestrator-token'] !== token) { logDenied(`Aktion ${m[1]} ohne gültiges Token abgelehnt (${req.socket.remoteAddress})`); return json(403, { ok: false, message: t('ui.forbidden') }); }
        const body = await readBody(req);
        log?.info?.(`Aktion ${m[1]}${session ? ` von ${session.email || session.name || session.sub}` : ''}`);
        try {
          const result = await onAction(m[1], body);
          const message = typeof result === 'object' ? result.message : result;
          if (typeof result?.afterResponse === 'function') res.once('finish', result.afterResponse);
          if (typeof result?.onCancel === 'function') res.once('close', () => { if (!res.writableFinished) result.onCancel(); });
          return json(200, { ok: true, message, ...(result?.url ? { url: result.url } : {}), ...(result?.data === undefined ? {} : { data: result.data }) });
        } catch (err) {
          log?.warn?.(`Aktion ${m[1]} fehlgeschlagen: ${err.message}`);
          return json(400, { ok: false, message: err.message });
        }
      }
      return send(404, 'Not found');
    } catch (err) {
      // Derselbe Fehler bei jeder Abfrage (z. B. die Oberfläche fragt im Takt) erscheint nur einmal pro Minute, dann mit Zähler.
      const skipped = errorGate(`${req.method} ${String(req.url).split('?')[0]} ${err.message}`);
      if (skipped >= 0) (log?.error || log)?.(`UI-Fehler bei ${req.method} ${String(req.url).split('?')[0]}${skipped ? ` (${skipped} gleiche Fehler unterdrückt)` : ''}:`, err);
      return send(500, 'Internal error');
    }
  });

  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(actualPort, bindHost, () => { server.off('error', reject); resolve(); });
      });
      break;
    } catch (err) {
      if (err.code !== 'EADDRINUSE' || attempt === 9) throw err;
      log?.(t('serve.busy', { port: actualPort, next: actualPort + 1 }));
      actualPort += 1;
    }
  }
  const publicHost = ['0.0.0.0', '::'].includes(bindHost) ? '127.0.0.1' : bindHost.includes(':') ? `[${bindHost}]` : bindHost;
  return { server, token, port: actualPort, url: `http://${publicHost}:${actualPort}/?t=${token}`,
    lanUrls: lanHosts.map((host) => `http://${urlHost(host)}:${actualPort}/?t=${token}`) };
}

function readText(req, limit = 256_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    let over = false;
    // Zu große Bodies werden verworfen, nicht abgebrochen: so kommt die Antwort (413) beim Client an.
    req.on('data', (c) => { if (over) return; data += c; if (data.length > limit) { over = true; data = ''; reject(new Error('Body too large')); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 64_000) { reject(new Error('Body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}
