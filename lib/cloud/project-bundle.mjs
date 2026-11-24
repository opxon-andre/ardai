import crypto from 'node:crypto';

// Projektpaket für die Zentrale (ardai cloud, Schritt 3).
// Zwei Teile: der OFFENE Teil (Name, Remote, Branches, Ticketsystem, Abbild der Projektkonfiguration; ohne Zugangsdaten) kann die
// Zentrale lesen, der GEHEIME Teil (Git- und Jira-Zugang) wird am Worker mit einem Passwort verschlüsselt und bleibt für die
// Zentrale ein Chiffretext. AES-256-GCM, Schlüssel per scrypt aus dem Passwort; das Passwort verlässt den Worker nie.

export const MIN_PASSWORD = 12;
export const MAX_OPEN_BYTES = 300_000;
export const MAX_SECRETS_BYTES = 20_000;
const AAD = Buffer.from('ardai-project-secrets-v1');
const KDF = { N: 2 ** 15, r: 8, p: 1 };
const MAXMEM = 256 * 1024 * 1024;
const SECRET_KEYS = ['gitUsername', 'gitToken', 'jiraEmail', 'jiraToken'];
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const b64 = (buffer) => Buffer.from(buffer).toString('base64');

// Passphrase-Vorschlag: 20 Zeichen aus 32, rund 100 Bit.
export function suggestPassphrase() {
  const bytes = crypto.randomBytes(20);
  const raw = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
  return raw.match(/.{5}/g).join('-');
}

export function checkPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new Error(`Passwort: mindestens ${MIN_PASSWORD} Zeichen.`);
}

export function cleanSecrets(raw) {
  const out = {};
  for (const key of SECRET_KEYS) { const v = typeof raw?.[key] === 'string' ? raw[key].trim() : ''; if (v) out[key] = v.slice(0, 2000); }
  return out;
}

export function encryptSecrets(secrets, password) {
  checkPassword(password);
  const clean = cleanSecrets(secrets);
  if (!Object.keys(clean).length) throw new Error('Keine Zugangsdaten zum Verschlüsseln.');
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32, { ...KDF, maxmem: MAXMEM });
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(AAD);
  const data = Buffer.concat([cipher.update(JSON.stringify(clean), 'utf8'), cipher.final()]);
  return { v: 1, kdf: 'scrypt', ...KDF, salt: b64(salt), iv: b64(iv), tag: b64(cipher.getAuthTag()), data: b64(data) };
}

// Prüft die Hülle, bevor gerechnet wird: die Zentrale liefert sie, ein manipulierter Kostenfaktor soll keinen Worker lahmlegen.
export function decryptSecrets(envelope, password) {
  const bad = () => new Error('Passwort falsch oder Paket beschädigt.');
  checkPassword(password);
  if (!envelope || envelope.v !== 1 || envelope.kdf !== 'scrypt' || envelope.N !== KDF.N || envelope.r !== KDF.r || envelope.p !== KDF.p) throw new Error('Unbekanntes Paketformat.');
  try {
    const salt = Buffer.from(envelope.salt, 'base64'), iv = Buffer.from(envelope.iv, 'base64'), tag = Buffer.from(envelope.tag, 'base64');
    if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) throw bad();
    const key = crypto.scryptSync(password, salt, 32, { ...KDF, maxmem: MAXMEM });
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv); decipher.setAAD(AAD); decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]).toString('utf8');
    return cleanSecrets(JSON.parse(plain));
  } catch { throw bad(); }
}

export const validEnvelope = (e) => Boolean(e && e.v === 1 && e.kdf === 'scrypt' && e.N === KDF.N && e.r === KDF.r && e.p === KDF.p
  && ['salt', 'iv', 'tag', 'data'].every((k) => typeof e[k] === 'string' && /^[A-Za-z0-9+/=]+$/.test(e[k])) && JSON.stringify(e).length <= MAX_SECRETS_BYTES);

// Zugangsdaten gehören nie in die Adresse: ein eingebettetes "user:token@" wird entfernt.
export function cleanRemote(value) {
  const raw = text(value, 400);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return { url: raw.replace(/^[^@\s]*:[^@\s]*@(?=[^:/])/, ''), hadCredentials: false };
  try { const u = new URL(raw); const had = Boolean(u.username || u.password); u.username = ''; u.password = ''; return { url: u.href, hadCredentials: had }; }
  catch { return { url: '', hadCredentials: false }; }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const branch = (v) => { const b = text(v, 100); return /^[A-Za-z0-9._\/-]+$/.test(b) && !b.includes('..') ? b : ''; };

// Offener Teil: nur bekannte Felder. Die Projektdatei selbst gehört ins Repository und reist mit Git; hier steht, was pro Worker abweichen darf.
export function cleanOpen(raw) {
  const o = isObject(raw) ? raw : {};
  const tracker = isObject(o.tracker) ? o.tracker : {};
  const open = {
    remote: cleanRemote(o.remote).url,
    baseBranch: branch(o.baseBranch), integrationBranch: branch(o.integrationBranch),
    tracker: { type: text(tracker.type, 20), site: text(tracker.site, 200), baseUrl: /^https?:[/][/]/.test(text(tracker.baseUrl, 300)) ? text(tracker.baseUrl, 300) : '', todoStatus: text(tracker.todoStatus, 120) },
    families: (Array.isArray(o.families) ? o.families : []).map((f) => text(f, 20).toLowerCase()).filter((f) => /^[a-z][a-z0-9-]*$/.test(f)).slice(0, 10),
  };
  if (JSON.stringify(open).length > MAX_OPEN_BYTES) throw new Error('Projektdaten zu groß.');
  return open;
}

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
export const contentHash = (value) => crypto.createHash('sha256').update(canonical(value)).digest('hex');
export const slugOf = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60) || 'project';
