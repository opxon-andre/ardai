import crypto from 'node:crypto';
import { requireId } from './protocol.mjs';

const digest = value => crypto.createHash('sha256').update(value).digest('hex');
function validate(value) {
  if (typeof value !== 'string' || value.length < 32 || value.length > 4096 || !/^[\x21-\x7e]+$/.test(value)) throw new Error('API-Token mit 32–4096 Zeichen ohne Leer- oder Steuerzeichen angeben.');
}

export class ApiTokens {
  constructor(store, legacyToken = null) {
    this.store = store;
    if (legacyToken) {
      validate(legacyToken);
      const hash = digest(legacyToken);
      // This marker prevents a deleted environment/file token from returning
      // during the next restart. The source secret itself remains unchanged.
      if (!store.get('api-token-import', hash)) store.transaction(() => {
        const existing = store.get('api-token-hash', hash) || store.list('api-token').find(entry => entry.hash === hash);
        const entry = existing || this.add('Vorhandener Datei-/Umgebungs-Token', legacyToken);
        store.put('api-token-import', hash, { tokenId: entry.id });
      });
    }
  }
  list() {
    return this.store.list('api-token').filter(t => !t.revokedAt).map(({ id, name, createdAt, lastUsedAt }) => ({ id, name, createdAt, lastUsedAt }));
  }
  add(name, value) {
    validate(value);
    if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[\x00-\x1f]/.test(name)) throw new Error('Eine Bezeichnung mit 1–80 Zeichen angeben.');
    return this.store.transaction(() => {
      const hash = digest(value);
      if (this.store.get('api-token-hash', hash)) throw new Error('Dieser API-Token ist bereits eingetragen.');
      const entry = { id: crypto.randomUUID(), name: name.trim(), hash, createdAt: new Date().toISOString(), lastUsedAt: null };
      this.store.put('api-token', entry.id, entry);
      this.store.put('api-token-hash', hash, { id: entry.id });
      return { id: entry.id, name: entry.name, createdAt: entry.createdAt, lastUsedAt: null };
    });
  }
  revoke(id) {
    requireId(id);
    this.store.transaction(() => {
      const entry = this.store.get('api-token', id);
      if (!entry) throw new Error('Unbekannter API-Token.');
      if (!entry.revokedAt) {
        this.store.delete('api-token-hash', entry.hash);
        this.store.put('api-token', id, { ...entry, revokedAt: new Date().toISOString() });
      }
    });
  }
  accepts(value) {
    if (typeof value !== 'string' || value.length < 32 || value.length > 4096) return false;
    const match = this.store.get('api-token-hash', digest(value));
    const entry = match && this.store.get('api-token', match.id);
    if (!entry || entry.revokedAt) return false;
    if (!entry.lastUsedAt || Date.now() - Date.parse(entry.lastUsedAt) >= 60000) this.store.put('api-token', entry.id, { ...entry, lastUsedAt: new Date().toISOString() });
    return true;
  }
}
