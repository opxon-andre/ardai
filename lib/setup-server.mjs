import http from 'node:http';
import os from 'node:os';
import { isIPv4 } from 'node:net';
import { urlHost } from './network.mjs';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { below, readJson, writeJson, writeFile, CONTROL, STATUS } from './setup-files.mjs';
import { SetupEngine } from './setup-engine.mjs';
import { SETUP_HTML } from './setup-ui.mjs';

function equal(a, b) { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && crypto.timingSafeEqual(x, y); }
export async function startSetup({ root, env = process.env, host = '0.0.0.0', port = Number(env.ARDAI_SETUP_PORT || 4712), engine = new SetupEngine({ root, env }), onFinish = () => {}, log = console.log }) {
  const token = crypto.randomBytes(32).toString('hex');
  let busy = false;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
    try {
      const hostHeader = req.headers.host || '';
      const origin = 'http://' + hostHeader;
      const authority = new URL(origin);
      if (req.headers.origin && req.headers.origin !== origin && req.headers.origin !== 'https://' + hostHeader) return json(403, { error: 'Fremder Ursprung abgelehnt.' });
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && url.pathname === '/healthz') return json(200, { service: 'ardai-setup' });
      const cookie = req.headers.cookie?.split(';').find((entry) => entry.trim().startsWith('ardai_setup='))?.trim().slice('ardai_setup='.length);
      const authorized = equal(req.headers.authorization, 'Bearer ' + token) || equal(cookie, token);
      if (req.method === 'GET' && url.pathname === '/' && equal(url.searchParams.get('t'), token)) {
        res.writeHead(303, { Location: '/', 'Set-Cookie': `ardai_setup=${token}; HttpOnly; SameSite=Strict; Path=/` }); res.end(); return;
      }
      if (!authorized) return json(401, { error: 'Setup-Link mit Token aus den Container-Logs öffnen.' });
      if (req.method === 'GET' && url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(SETUP_HTML); return; }
      if (req.method === 'GET' && url.pathname === '/api/state') return json(200, engine.publicState());
      if (req.method === 'POST' && !(req.headers['content-type'] || '').startsWith('application/json')) return json(415, { error: 'JSON-Anfrage erwartet.' });
      if (req.method !== 'POST') return json(404, { error: 'Nicht gefunden.' });
      let body = '';
      for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 128000) return json(413, { error: 'Anfrage zu groß.' }); }
      let input; try { input = JSON.parse(body || '{}'); } catch { return json(400, { error: 'Ungültiges JSON.' }); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return json(400, { error: 'JSON-Objekt erwartet.' });
      if (busy) return json(409, { error: 'Ein Schritt wird bereits ausgeführt.' });
      busy = true;
      try {
        if (url.pathname === '/api/project') return json(200, await engine.project(input));
        if (url.pathname === '/api/save') return json(200, await engine.save(input));
        if (url.pathname === '/api/check') return json(200, await engine.check());
        if (url.pathname === '/api/retry-start') return json(200, engine.retryStart());
        if (url.pathname === '/api/start') return json(200, engine.activate(input));
        if (url.pathname === '/api/finish') {
          const runtime = readJson(below(root, `${STATUS}/runtime.json`));
          const installation = readJson(below(root, `${CONTROL}/installation.json`));
          if (!engine.activated || runtime?.state !== 'ready' || runtime.revision !== installation?.revision) return json(409, { error: runtime?.message || 'ardai ist noch nicht erreichbar.' });
          const response = await fetch(`http://127.0.0.1:${runtime.port}/healthz`, { signal: AbortSignal.timeout(1500), redirect: 'error' });
          if (!response.ok || (await response.text()).trim() !== 'ok') return json(409, { error: 'Erreichbarkeitsprüfung noch nicht erfolgreich.' });
          const settings = installation.settings;
          const target = settings.publicUrl ? new URL(settings.publicUrl) : new URL(`http://${authority.hostname}:${runtime.port}/`);
          const uiToken = fs.readFileSync(below(root, `${settings.secretsRelative}/ui_token`, 'secrets'), 'utf8').trim();
          target.searchParams.set('t', uiToken);
          res.once('finish', () => { server.close(() => onFinish()); });
          json(200, { url: target.href });
          return;
        }
        return json(404, { error: 'Nicht gefunden.' });
      } finally { busy = false; }
    } catch (error) {
      // Deliberately do not forward CLI stderr or request bodies: these can contain credentials.
      const safe = error.message && !/token=|api[_-]?key=|password=/i.test(error.message) ? error.message : 'Einrichtung fehlgeschlagen. Eingaben und Verbindungen prüfen.';
      return json(400, { error: safe });
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  writeFile(root, '.ardai-setup/private/access-token', token, { backup: false });
  const address = server.address();
  const link = (ip) => `http://${urlHost(ip)}:${address.port}/?t=${token}`;
  if (host === '0.0.0.0') {
    // The listener uses IPv4. Include public, LAN and VPN addresses without
    // guessing which interface the user's browser can reach (or querying a third party).
    const addresses = [...new Set(Object.values(os.networkInterfaces()).flat().filter((entry) => entry && !entry.internal && isIPv4(entry.address)).map((entry) => entry.address))];
    for (const ip of addresses) log('ardai-Einrichtung: ' + link(ip));
    log('ardai-Einrichtung (nur lokal): ' + link('127.0.0.1'));
  } else log('ardai-Einrichtung: ' + link(host));
  return { server, engine, token, port: address.port };
}
