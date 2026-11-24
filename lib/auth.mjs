import crypto from 'node:crypto';
import { buildLoginHtml } from './login-ui.mjs';

// Anmeldung für den Betrieb hinter einem Webserver: OpenID Connect (Authorization-Code-Flow mit PKCE, auf Keycloak
// ausgelegt) oder, nur ohne OIDC, ein lokaler Admin (Passwort aus einer Secret-Datei).
// Es gibt bewusst keine Sperre nach Fehlversuchen: hinter einem Proxy sieht ardai für alle dieselbe Absenderadresse,
// eine Sperre würde jedem Angreifer erlauben, alle auszusperren. Gegen Durchprobieren schützen die Stärke des
// Geheimnisses und, bei OIDC, die Brute-Force-Erkennung des Anbieters. Ohne Konfiguration gibt es
// keine Anmeldung und es gilt allein das Zugangs-Token (lokaler Betrieb).
//
// Die Sitzung ist ein signiertes Cookie (HMAC-SHA256, Schlüssel aus dem stabilen UI-Token): sie überlebt
// Neustarts und "Änderungen laden". Widerrufen wird sie durch Ablauf oder durch Wechsel des UI-Tokens.
// Konfiguration ausschließlich über Umgebungsvariablen (Secrets als *_FILE), siehe CONTAINER.md.

const SESSION_COOKIE = 'ardai_session';
const OIDC_COOKIE = 'ardai_oidc';
const OIDC_TTL_MS = 10 * 60_000;
const FORM_TTL_MS = 30 * 60_000;
const DISCOVERY_TTL_MS = 60 * 60_000;
const FAILURE_DELAY_MS = 400;

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));
const b64u = (buffer) => Buffer.from(buffer).toString('base64url');

export function signPayload(key, payload) {
  const body = b64u(JSON.stringify(payload));
  return `${body}.${crypto.createHmac('sha256', key).update(body).digest('base64url')}`;
}

export function verifyPayload(key, text, now = Date.now()) {
  const [body, mac, extra] = String(text || '').split('.');
  if (!body || !mac || extra !== undefined) return null;
  const expected = crypto.createHmac('sha256', key).update(body).digest();
  let given;
  try { given = Buffer.from(mac, 'base64url'); } catch { return null; }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return payload && typeof payload === 'object' && payload.exp > now ? payload : null;
  } catch { return null; }
}

function parseCookies(header) {
  const cookies = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0) cookies[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return cookies;
}

// null = keine Anmeldung konfiguriert. Unvollständige Konfiguration ist ein Fehler (fail closed).
export function authConfig(env = process.env) {
  const adminPassword = env.ARDAI_ADMIN_PASSWORD || '';
  const issuer = (env.ARDAI_OIDC_ISSUER || '').replace(/\/+$/, '');
  if (!adminPassword && !issuer) return null;
  const config = { adminUser: env.ARDAI_ADMIN_USER || 'admin', adminPassword, sessionHours: Number(env.ARDAI_SESSION_HOURS || 12) };
  if (adminPassword && issuer) throw new Error('ARDAI_ADMIN_PASSWORD cannot be combined with ARDAI_OIDC_ISSUER: with OIDC the identity provider is the only sign-in');
  if (adminPassword && adminPassword.length < 20) throw new Error('ARDAI_ADMIN_PASSWORD: at least 20 characters required');
  if (!Number.isFinite(config.sessionHours) || config.sessionHours <= 0 || config.sessionHours > 24 * 30) throw new Error('ARDAI_SESSION_HOURS: expected 1–720');
  const publicUrl = (env.ARDAI_PUBLIC_URL || '').replace(/\/+$/, '');
  if (publicUrl) {
    let parsed;
    try { parsed = new URL(publicUrl); } catch { throw new Error('ARDAI_PUBLIC_URL: not a valid URL'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.search || parsed.hash) throw new Error('ARDAI_PUBLIC_URL: expected http(s)://host[/prefix]');
    config.publicUrl = publicUrl;
    config.cookiePath = `${parsed.pathname.replace(/\/+$/, '')}/`;
    config.secure = parsed.protocol === 'https:';
  } else { config.cookiePath = '/'; config.secure = false; }
  if (issuer) {
    const missing = ['ARDAI_OIDC_CLIENT_ID', 'ARDAI_OIDC_CLIENT_SECRET', 'ARDAI_OIDC_GROUP', 'ARDAI_PUBLIC_URL'].filter((name) => !env[name]);
    if (missing.length) throw new Error(`OIDC needs ${missing.join(', ')}`);
    if (!/^https:\/\//.test(issuer) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(issuer)) throw new Error('ARDAI_OIDC_ISSUER: https required');
    config.oidc = { issuer, clientId: env.ARDAI_OIDC_CLIENT_ID, clientSecret: env.ARDAI_OIDC_CLIENT_SECRET,
      group: env.ARDAI_OIDC_GROUP.replace(/^\//, ''), groupsClaim: env.ARDAI_OIDC_GROUPS_CLAIM || 'groups' };
  }
  return config;
}

// ---------------------------------------------------------------- OIDC

export class OidcClient {
  constructor({ issuer, clientId, clientSecret, group, groupsClaim }, { redirectUri, fetchImpl = globalThis.fetch, now = Date.now }) {
    Object.assign(this, { issuer, clientId, clientSecret, group, groupsClaim, redirectUri, fetchImpl, now });
  }

  async getJson(url, options = {}) {
    const response = await this.fetchImpl(url, { ...options, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`${new URL(url).pathname}: HTTP ${response.status}`);
    return response.json();
  }

  async discovery() {
    if (this.doc && this.now() - this.doc.at < DISCOVERY_TTL_MS) return this.doc.value;
    const value = await this.getJson(`${this.issuer}/.well-known/openid-configuration`);
    if (value.issuer !== this.issuer) throw new Error('OIDC issuer mismatch');
    for (const field of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) if (!value[field]) throw new Error(`OIDC discovery lacks ${field}`);
    this.doc = { at: this.now(), value };
    return value;
  }

  async jwks(force = false) {
    if (!force && this.keys && this.now() - this.keys.at < DISCOVERY_TTL_MS) return this.keys.value;
    const { keys } = await this.getJson((await this.discovery()).jwks_uri);
    this.keys = { at: this.now(), value: keys || [] };
    return this.keys.value;
  }

  async authorizationUrl({ state, nonce, challenge }) {
    const url = new URL((await this.discovery()).authorization_endpoint);
    for (const [key, value] of Object.entries({ response_type: 'code', client_id: this.clientId, redirect_uri: this.redirectUri, scope: 'openid profile email',
      state, nonce, code_challenge: challenge, code_challenge_method: 'S256' })) url.searchParams.set(key, value);
    return url.href;
  }

  async exchange(code, verifier) {
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri, client_id: this.clientId, client_secret: this.clientSecret, code_verifier: verifier });
    return this.getJson((await this.discovery()).token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  }

  async verifyIdToken(token, nonce) {
    const [h, p, s] = String(token || '').split('.');
    if (!h || !p || !s) throw new Error('malformed id_token');
    const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    if (!['RS256', 'ES256'].includes(header.alg)) throw new Error(`unsupported id_token algorithm ${header.alg}`);
    const find = (keys) => keys.find((k) => (header.kid ? k.kid === header.kid : true) && (!k.use || k.use === 'sig') && k.kty === (header.alg === 'RS256' ? 'RSA' : 'EC'));
    let jwk = find(await this.jwks());
    if (!jwk) jwk = find(await this.jwks(true)); // Schlüsselwechsel beim Anbieter
    if (!jwk) throw new Error('no matching signing key');
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const valid = crypto.verify('sha256', Buffer.from(`${h}.${p}`), header.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key, Buffer.from(s, 'base64url'));
    if (!valid) throw new Error('id_token signature invalid');
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    const aud = [].concat(claims.aud || []);
    if (claims.iss !== this.issuer) throw new Error('id_token issuer mismatch');
    if (!aud.includes(this.clientId) || (aud.length > 1 && claims.azp !== this.clientId)) throw new Error('id_token audience mismatch');
    if (!(claims.exp * 1000 > this.now() - 60_000)) throw new Error('id_token expired');
    if (claims.nonce !== nonce) throw new Error('id_token nonce mismatch');
    if (!claims.sub) throw new Error('id_token without subject');
    return claims;
  }

  groupsOf(claims) {
    const raw = claims?.[this.groupsClaim];
    return (Array.isArray(raw) ? raw : raw ? [raw] : []).map((g) => String(g).replace(/^\//, ''));
  }

  // Gruppen stehen je nach Mapper nur im Access-Token oder im Userinfo, nicht im ID-Token.
  async resolveUser(tokens, nonce) {
    const claims = await this.verifyIdToken(tokens.id_token, nonce);
    let groups = this.groupsOf(claims);
    let profile = claims;
    if (!groups.length && tokens.access_token) {
      const endpoint = (await this.discovery()).userinfo_endpoint;
      if (endpoint) {
        const info = await this.getJson(endpoint, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
        if (info.sub === claims.sub) { groups = this.groupsOf(info); profile = { ...claims, ...info }; }
      }
    }
    return { sub: claims.sub, name: profile.name || profile.preferred_username || profile.email || claims.sub, email: profile.email || '', groups, allowed: groups.includes(this.group) };
  }
}

// ---------------------------------------------------------------- Anmeldung

export function createAuth({ env = process.env, key, log = () => {}, fetchImpl, now = Date.now, brand, language = 'de' } = {}) {
  const config = authConfig(env);
  if (!config) return null;
  if (!key) throw new Error('createAuth: signing key required');
  const oidc = config.oidc ? new OidcClient(config.oidc, { redirectUri: `${config.publicUrl}/oidc/callback`, fetchImpl, now }) : null;
  const cookie = (name, value, maxAgeSeconds) => [`${name}=${value}`, `Path=${config.cookiePath}`, 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`, ...(config.secure ? ['Secure'] : [])].join('; ');
  const clear = (name) => cookie(name, '', 0);

  const session = (req) => {
    const payload = verifyPayload(key, parseCookies(req.headers.cookie)[SESSION_COOKIE], now());
    return payload?.kind === 'session' ? payload : null;
  };
  const startSession = (user) => cookie(SESSION_COOKIE, signPayload(key, { kind: 'session', ...user, exp: now() + config.sessionHours * 3_600_000 }), config.sessionHours * 3600);
  const newForm = () => signPayload(key, { kind: 'form', n: crypto.randomBytes(8).toString('hex'), exp: now() + FORM_TTL_MS });

  async function readForm(req) {
    let data = '';
    for await (const chunk of req) { data += chunk; if (data.length > 8192) throw new Error('Body too large'); }
    return new URLSearchParams(data);
  }

  const page = (ctx, code, extra = {}, headers = {}) => ctx.send(code, buildLoginHtml({ brand, language, csrf: newForm(), oidc: Boolean(oidc), local: Boolean(config.adminPassword), ...extra }), 'text/html; charset=utf-8', headers);

  async function localLogin(ctx) {
    const { req } = ctx;
    let form;
    try { form = await readForm(req); } catch { return page(ctx, 400, { error: 'invalid' }); }
    if (!verifyPayload(key, form.get('csrf'), now())) return page(ctx, 400, { error: 'invalid' });
    // Beide Vergleiche immer ausführen: die Antwortzeit verrät nicht, ob schon der Name stimmte.
    const userOk = safeEqual(form.get('username') || '', config.adminUser);
    const passOk = config.adminPassword ? safeEqual(form.get('password') || '', config.adminPassword) : false;
    if (userOk && passOk) {
      (log.info || log)(`Login: ${config.adminUser} (lokal)`);
      return ctx.redirect('./', { 'Set-Cookie': startSession({ sub: `local:${config.adminUser}`, name: config.adminUser, via: 'local' }) });
    }
    (log.warn || log)(`Login fehlgeschlagen (lokal, ${req.socket?.remoteAddress || '?'})`);
    await new Promise((resolve) => setTimeout(resolve, FAILURE_DELAY_MS)); // bremst Durchprobieren, sperrt aber niemanden aus
    return page(ctx, 401, { error: 'credentials' });
  }

  async function oidcStart(ctx) {
    const state = crypto.randomBytes(16).toString('base64url'), nonce = crypto.randomBytes(16).toString('base64url');
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    let location;
    try { location = await oidc.authorizationUrl({ state, nonce, challenge }); }
    catch (error) { (log.error || log)('OIDC nicht erreichbar:', error.message); return page(ctx, 502, { error: 'oidc-unavailable' }); }
    return ctx.redirect(location, { 'Set-Cookie': cookie(OIDC_COOKIE, signPayload(key, { kind: 'oidc', state, nonce, verifier, exp: now() + OIDC_TTL_MS }), OIDC_TTL_MS / 1000) });
  }

  async function oidcCallback(ctx) {
    const { req, url } = ctx;
    const pending = verifyPayload(key, parseCookies(req.headers.cookie)[OIDC_COOKIE], now());
    const done = { 'Set-Cookie': clear(OIDC_COOKIE) };
    if (pending?.kind !== 'oidc' || !url.searchParams.get('state') || !safeEqual(url.searchParams.get('state'), pending.state) || !url.searchParams.get('code')) {
      (log.warn || log)('OIDC: Rückruf ohne gültigen Zustand');
      return page(ctx, 400, { error: 'invalid' }, done);
    }
    try {
      const user = await oidc.resolveUser(await oidc.exchange(url.searchParams.get('code'), pending.verifier), pending.nonce);
      if (!user.allowed) {
        (log.warn || log)(`OIDC: ${user.email || user.sub} nicht in Gruppe ${config.oidc.group}`);
        return page(ctx, 403, { error: 'group', group: config.oidc.group });
      }
      (log.info || log)(`Login: ${user.email || user.sub} (OIDC)`);
      return ctx.redirect(config.publicUrl ? `${config.publicUrl}/` : '../', { 'Set-Cookie': [clear(OIDC_COOKIE), startSession({ sub: user.sub, name: user.name, email: user.email, via: 'oidc' })] });
    } catch (error) {
      (log.error || log)('OIDC-Anmeldung fehlgeschlagen:', error.message);
      return page(ctx, 502, { error: 'oidc-failed' });
    }
  }

  // Öffentliche Routen. Rückgabe true, wenn die Anfrage hier beantwortet wurde.
  async function handle(ctx) {
    const { req, pathname } = ctx;
    if (pathname === '/login' && req.method === 'GET') { if (session(req)) { ctx.redirect('./'); return true; } page(ctx, 200); return true; }
    if (pathname === '/login' && req.method === 'POST' && config.adminPassword) { await localLogin(ctx); return true; }
    if (pathname === '/oidc/start' && req.method === 'GET' && oidc) { await oidcStart(ctx); return true; }
    if (pathname === '/oidc/callback' && req.method === 'GET' && oidc) { await oidcCallback(ctx); return true; }
    if (pathname === '/logout' && ['GET', 'POST'].includes(req.method)) { ctx.redirect('login', { 'Set-Cookie': clear(SESSION_COOKIE) }); return true; }
    return false;
  }

  return { enabled: true, config, session, handle, oidc };
}
