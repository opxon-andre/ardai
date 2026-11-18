import crypto from 'node:crypto';
import { fingerprint, requireId } from './protocol.mjs';

// Reading a legacy registry never edits Git, tokens or running instances.
export function importLegacyCandidates(store, data) {
  if (store.get('installation', 'self')?.role !== 'central' || data.version !== 1 || !Array.isArray(data.instances)) throw new Error('Zentrale und Instanzliste Version 1 erforderlich.');
  const entries = data.instances.map((entry) => {
    if (!entry || typeof entry.id !== 'string' || !entry.id || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 120) throw new Error('Ungültiger alter Instanzeintrag.');
    const address = new URL(entry.url);
    if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password || address.search || address.hash) throw new Error('Ungültige alte Instanzadresse.');
    return { legacyId: entry.id, name: entry.name, url: address.href };
  });
  return store.transaction(() => entries.map((entry) => {
    const key = fingerprint({ legacyId: entry.legacyId, url: entry.url });
    return store.get('legacy-candidate', key) || store.put('legacy-candidate', key, { ...entry, key, candidateId: crypto.randomUUID(), state: 'pending' });
  }));
}
export function legacyCandidate(store, candidateId) {
  requireId(candidateId);
  const candidate = store.list('legacy-candidate').find((c) => c.candidateId === candidateId);
  if (!candidate || candidate.state !== 'pending' && store.get('registration', candidate.registrationId)?.state !== 'revoked') throw new Error('Unbekannter oder bereits zugeordneter alter Eintrag.');
  return candidate;
}
