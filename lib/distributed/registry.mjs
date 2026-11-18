import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { requireId, fingerprint, FEATURES } from './protocol.mjs';
import { legacyCandidate } from './migration.mjs';
import { workerAddress } from './worker-address.mjs';

export function initializeWorker(store, name = 'Worker') {
  return store.transaction(() => {
    const existing = store.get('installation', 'self');
    if (existing) {
      if (existing.role !== 'worker') throw new Error('Installation ist keine Worker-Installation.');
      return { workerId: existing.workerId, name: existing.name };
    }
    if (typeof name !== 'string' || !name.trim() || name.length > 120) throw new Error('Worker-Namen angeben (maximal 120 Zeichen).');
    const identity = { role: 'worker', workerId: crypto.randomUUID(), name, port: 4711 };
    store.put('installation', 'self', identity);
    return { workerId: identity.workerId, name };
  });
}
export function createInvitation(store, ttlMs = 10 * 60_000, legacyCandidateId = null) {
  const identity = store.get('installation', 'self');
  if (identity?.role !== 'central') throw new Error('Zentrale erforderlich.');
  if (!Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > 60 * 60_000) throw new Error('Ungültige Einladungsdauer.');
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + ttlMs;
  if (legacyCandidateId) legacyCandidate(store, legacyCandidateId);
  store.put('invitation', fingerprint(token), { expiresAt, legacyCandidateId });
  return { version: 1, features: FEATURES, url: identity.publicUrl, token, expiresAt, ca: fs.readFileSync(path.join(store.root, 'tls/ca.crt'), 'utf8') };
}
export class WorkerRegistry {
  constructor(store, security) { this.store = store; this.security = security; this.inflight = new Map(); }
  async pair(token, request) {
    const { workerId, pairingRequestId, name } = request;
    requireId(workerId); requireId(pairingRequestId);
    if (typeof token !== 'string' || token.length < 32 || typeof name !== 'string' || !name.trim() || name.length > 120) throw new Error('Ungültige Kopplungsanfrage.');
    const key = fingerprint(token);
    // Serialize retries while broker provisioning is asynchronous.
    if (this.inflight.has(key)) {
      await this.inflight.get(key);
      return this.pair(token, request);
    }
    const operation = this.provision(key, request);
    this.inflight.set(key, operation);
    try { return await operation; } finally { this.inflight.delete(key); }
  }
  async provision(key, { workerId, pairingRequestId, name }) {
    const { store } = this;
    const identity = store.get('installation', 'self');
    let registration = store.transaction(() => {
      const invitation = store.get('invitation', key);
      if (!invitation || invitation.expiresAt < Date.now() || invitation.confirmed) throw new Error('Einladung ungültig oder abgelaufen.');
      if (invitation.workerId && (invitation.workerId !== workerId || invitation.pairingRequestId !== pairingRequestId)) throw new Error('Einladung bereits verwendet.');
      if (invitation.registrationId) {
        const existing = store.get('registration', invitation.registrationId);
        if (!existing || ['revoking', 'revoked'].includes(existing.state)) throw new Error('Kopplung widerrufen.');
        return existing;
      }
      if (store.list('registration').some((r) => r.workerId === workerId && r.state !== 'revoked')) throw new Error('Worker bereits gekoppelt; alte Kopplung zuerst entfernen.');
      if (invitation.legacyCandidateId) legacyCandidate(store, invitation.legacyCandidateId);
      const next = { registrationId: crypto.randomUUID(), workerId, pairingRequestId, name, password: crypto.randomBytes(32).toString('base64url'), state: 'provisioning', invitationKey: key, legacyCandidateId: invitation.legacyCandidateId || null, createdAt: new Date().toISOString(), presence: null };
      store.put('registration', next.registrationId, next);
      if (next.legacyCandidateId) {
        const candidate = legacyCandidate(store, next.legacyCandidateId);
        store.put('legacy-candidate', candidate.key, { ...candidate, state: 'pairing', registrationId: next.registrationId });
      }
      store.put('invitation', key, { ...invitation, workerId, pairingRequestId, registrationId: next.registrationId });
      return next;
    });
    if (registration.state === 'provisioning') {
      await this.security.provision(identity.installationId, registration);
      registration = store.transaction(() => {
        const current = store.get('registration', registration.registrationId);
        if (current.state !== 'provisioning') throw new Error('Kopplung zwischenzeitlich widerrufen.');
        return store.put('registration', current.registrationId, { ...current, state: 'registered' });
      });
    }
    return { version: 1, features: FEATURES, installationId: identity.installationId, workerId,
      registrationId: registration.registrationId, pairingRequestId, brokerUrl: identity.brokerUrl,
      username: registration.registrationId, clientId: registration.registrationId, password: registration.password,
      ca: fs.readFileSync(path.join(store.root, 'tls/ca.crt'), 'utf8') };
  }
  async revoke(registrationId) {
    if (this.store.list('project-transfer-incoming').some(r => r.registrationId === registrationId && (r.state === 'pending' || !r.deliveryConfirmed))) throw new Error('Projektübertragung zuerst entscheiden und die Bestätigung des Workers abwarten.');
    if (this.store.list('dispatcher-transfer').some((t) => !['completed', 'aborted'].includes(t.phase) && t.oldRoute.members.some((m) => m.registrationId === registrationId))) throw new Error('Dispatcher-Wechsel zuerst abschließen oder abbrechen.');
    requireId(registrationId);
    let registration = this.store.get('registration', registrationId);
    if (!registration) throw new Error('Unbekannte Registrierung.');
    const provisioning = this.inflight.get(registration.invitationKey);
    if (provisioning) {
      try { await provisioning; } catch { /* Revoke even a partially provisioned account. */ }
      registration = this.store.get('registration', registrationId);
    }
    if (registration.state === 'revoked') return;
    registration = this.store.put('registration', registrationId, { ...registration, state: 'revoking' });
    await this.security.revoke(registrationId);
    // Keep the identity tombstone; never allow old credentials to register again.
    const { password, ...publicState } = registration;
    this.store.put('registration', registrationId, { ...publicState, state: 'revoked', revokedAt: new Date().toISOString(), presence: null });
    for (const row of this.store.pending()) if (row.message.registrationId === registrationId) this.store.put('outbox-blocked', row.id, { messageId: row.id, code: 'registration_revoked' });
  }
  async recoverRevocations() {
    for (const r of this.store.list('registration')) if (r.state === 'revoking') await this.revoke(r.registrationId);
  }
  publicList() {
    return this.store.list('registration').map(({ workerId, registrationId, name, state, presence, availability, capabilities }) => ({ workerId, registrationId, name, state, presence, availability, capabilities }));
  }
  apply(m) {
    const r = this.store.get('registration', m.registrationId);
    if (!r || !['registered', 'active'].includes(r.state) || r.workerId !== m.sender.id) throw new Error('Unberechtigte Registrierung.');
    if (m.type === 'registration.request') {
      if (m.payload.pairingRequestId !== r.pairingRequestId || m.payload.workerId !== r.workerId) throw new Error('Kopplungsanfrage stimmt nicht überein.');
      const invitation = this.store.get('invitation', r.invitationKey);
      this.store.put('invitation', r.invitationKey, { ...invitation, confirmed: true });
      const capabilities = Array.isArray(m.payload.capabilities) ? m.payload.capabilities.filter((value) => typeof value === 'string' && /^[a-z0-9-]{1,64}$/.test(value)).slice(0, 16) : [];
      this.store.put('registration', r.registrationId, { ...r, state: 'active', capabilities });
      if (r.legacyCandidateId) {
        const candidate = this.store.list('legacy-candidate').find((c) => c.candidateId === r.legacyCandidateId);
        if (candidate) this.store.put('legacy-candidate', candidate.key, { ...candidate, state: 'paired', workerId: r.workerId, registrationId: r.registrationId });
      }
      return { outcome: 'applied' };
    }
    if (m.type === 'worker.presence') {
      requireId(m.sessionId);
      if (!['online', 'offline'].includes(m.payload.state) || m.payload.sessionId !== m.sessionId) throw new Error('Ungültige Presence.');
      if (r.presence && m.revision < r.presence.revision) return { outcome: 'stale' };
      if (r.presence && m.revision === r.presence.revision) {
        if (r.presence.state !== m.payload.state || r.presence.sessionId !== m.sessionId) throw new Error('revision_conflict');
        return { outcome: 'duplicate' };
      }
      const presence = { state: m.payload.state, sessionId: m.sessionId, revision: m.revision, observedAt: new Date().toISOString() };
      this.store.put('registration', r.registrationId, { ...r, presence });
      return { outcome: 'applied' };
    }
    if (m.type === 'worker.availability') {
      const p = m.payload;
      if (!Number.isInteger(p.freeSlots) || p.freeSlots < 0 || p.freeSlots > 1000 || typeof p.paused !== 'boolean' || !Array.isArray(p.projects) || !Array.isArray(p.agents) || !Number.isFinite(Date.parse(p.validUntil))) throw new Error('Ungültige Kapazitätsmeldung.');
      requireId(p.availabilityId);
      if (r.availability && m.revision < r.availability.revision) return { outcome: 'stale' };
      const availability = { availabilityId: p.availabilityId, freeSlots: p.paused ? 0 : p.freeSlots, paused: p.paused, projects: p.projects, agents: p.agents, validUntil: p.validUntil, revision: m.revision };
      if (p.webUrl) availability.webUrl = workerAddress(p.webUrl);
      if (r.availability && m.revision === r.availability.revision) {
        if (fingerprint(r.availability) !== fingerprint(availability)) throw new Error('revision_conflict');
        return { outcome: 'duplicate' };
      }
      this.store.put('registration', r.registrationId, { ...r, availability });
      return { outcome: 'applied' };
    }
    throw new Error('Nachrichtentyp noch nicht unterstützt.');
  }
}
