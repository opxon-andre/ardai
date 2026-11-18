import crypto from 'node:crypto';
import { message, baseTopic, requireId, fingerprint } from './protocol.mjs';
import { ProviderWait } from './provider-budget.mjs';

export class SharedBudgetWait extends ProviderWait {
  constructor(ms) { super(ms); this.sharedBudget = true; this.message = 'Gemeinsames Anbieterbudget: Freigabe ausstehend.'; }
}

// Durable credit reservations over the existing individual worker inboxes.
// Standalone/offline operation deliberately keeps its local limits and backoff.
export class SharedBudgetGate {
  constructor(store, key, provider) { this.store = store; this.key = key; this.provider = provider; }
  ensure(minimum = 1, now = Date.now()) {
    const connection = this.store.get('connection', 'central'), transport = this.store.get('budget-transport', 'current');
    if (!Number.isInteger(minimum) || minimum < 1 || minimum > 8) throw new Error('Ungültige Budgetgröße.');
    if (!connection) return 'local';
    if (!transport?.online) return 'fallback';
    const record = this.store.get('budget-credit', this.key) || {};
    if (record.registrationId === connection.registrationId && record.remaining >= minimum && record.expiresAt > now) return 'shared';
    if (record.waitUntil > now && record.registrationId === connection.registrationId) throw new SharedBudgetWait(record.waitUntil - now);
    if (record.pendingId && record.registrationId === connection.registrationId) {
      if (now - record.requestedAt >= 5000) return 'fallback';
      throw new SharedBudgetWait(500);
    }
    const self = this.store.get('installation', 'self'), requestId = crypto.randomUUID();
    this.store.transaction(() => {
      this.store.put('budget-credit', this.key, { ...(record.registrationId === connection.registrationId ? record : { remaining: 0, expiresAt: 0, waitUntil: 0, fallbackCalls: record.fallbackCalls || 0 }), key: this.key, provider: this.provider, pendingId: requestId, requestedAt: now, registrationId: connection.registrationId });
      const outgoing = message('budget.request', { kind: 'worker', id: self.workerId }, { kind: 'central', id: connection.installationId }, 1,
        { key: this.key, provider: this.provider, units: Math.max(8, minimum), minimum, requestId }, { registrationId: connection.registrationId, commandId: requestId });
      this.store.enqueue(`${baseTopic(connection.installationId)}/central/inbox/${self.workerId}`, outgoing);
    });
    this.store.sharedBudgetTransport?.flush();
    throw new SharedBudgetWait(500);
  }
  authorize(now = Date.now()) {
    const mode = this.ensure(1, now);
    if (mode === 'shared') this.store.transaction(() => {
      const record = this.store.get('budget-credit', this.key);
      if (!record || record.remaining < 1 || record.expiresAt <= now) throw new SharedBudgetWait(500);
      this.store.put('budget-credit', this.key, { ...record, remaining: record.remaining - 1, lastMode: mode });
    });
    else if (mode === 'fallback') {
      const old = this.store.get('budget-credit', this.key);
      this.store.put('budget-credit', this.key, { ...old, key: this.key, provider: this.provider, fallbackCalls: (old.fallbackCalls || 0) + 1, lastMode: mode });
    }
    return mode;
  }
  async ensureAsync(minimum = 1, shouldContinue = () => true) {
    for (;;) {
      if (!shouldContinue()) return 'cancelled';
      try { return this.ensure(minimum); }
      catch (error) {
        if (!(error instanceof SharedBudgetWait)) throw error;
        await new Promise((resolve) => setTimeout(resolve, Math.min(500, error.retryAfterMs)));
      }
    }
  }
}

export class SharedBudgetProtocol {
  constructor(store, link, limits = { git: 30, jira: 60 }) {
    this.store = store; this.link = link; this.central = store.get('installation', 'self')?.role === 'central';
    this.limits = limits;
    for (const provider of ['git', 'jira']) if (!Number.isInteger(limits[provider]) || limits[provider] < 8 || limits[provider] > 100000) throw new Error('Gemeinsames Anbieterbudget benötigt 8–100000 Einheiten je Minute.');
    store.sharedBudgetTransport = this;
    this.transport(link);
  }
  flush() { Promise.resolve().then(() => this.link.flush?.()).catch(() => {}); }
  transport(link = this.link) {
    this.link = link;
    if (this.central) return;
    const previous = this.store.get('budget-transport', 'current');
    if (previous?.online !== Boolean(link.online)) this.store.put('budget-transport', 'current', { online: Boolean(link.online) });
  }
  apply(m, now = Date.now()) {
    if (this.central && m.type === 'budget.request') {
      const { key, provider, units, minimum, requestId } = m.payload;
      requireId(requestId);
      if (m.sender.kind !== 'worker' || !/^[a-f0-9]{64}$/.test(key) || !['git', 'jira'].includes(provider) || !Number.isInteger(units) || units < 1 || units > 8 || !Number.isInteger(minimum) || minimum < 1 || minimum > units) throw new Error('Ungültige Budgetanfrage.');
      const allocation = this.store.receive(`budget-grant:${m.registrationId}:${requestId}`, fingerprint({ key, provider, units, minimum }), () => {
        const id = `${provider}:${key}`, old = this.store.get('shared-provider-budget', id);
        const current = old && old.resetAt > now ? old : { key, provider, used: 0, resetAt: now + 60000 };
        const available = this.limits[provider] - current.used, remainingMs = current.resetAt - now;
        if (available >= minimum && remainingMs >= 1000) {
          const granted = Math.min(units, available);
          this.store.put('shared-provider-budget', id, { ...current, limit: this.limits[provider], used: current.used + granted });
          return { granted, expiresAt: current.resetAt, retryAt: 0 };
        }
        return { granted: 0, expiresAt: 0, retryAt: current.resetAt };
      }).result;
      const payload = { key, provider, requestId, granted: allocation.expiresAt > now ? allocation.granted : 0,
        ttlMs: Math.min(60000, Math.max(0, allocation.expiresAt - now)), retryAfterMs: Math.min(60000, Math.max(0, allocation.retryAt - now)) };
      const self = this.store.get('installation', 'self');
      const result = message('budget.result', { kind: 'central', id: self.installationId }, m.sender, 1, payload, { registrationId: m.registrationId, commandId: requestId });
      this.store.enqueue(`${baseTopic(self.installationId)}/workers/${m.sender.id}/inbox`, result);
      return { outcome: 'applied' };
    }
    if (!this.central && m.type === 'budget.result') {
      const { key, provider, requestId, granted, ttlMs, retryAfterMs } = m.payload;
      if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Ungültiger Budgetschlüssel.');
      requireId(requestId);
      const old = this.store.get('budget-credit', key), connection = this.store.get('connection', 'central');
      if (m.sender.kind !== 'central' || m.sender.id !== connection?.installationId || m.registrationId !== connection.registrationId
        || !['git','jira'].includes(provider) || !Number.isInteger(granted) || granted < 0 || granted > 8 || !Number.isFinite(ttlMs) || ttlMs < 0 || ttlMs > 60000 || !Number.isFinite(retryAfterMs) || retryAfterMs < 0 || retryAfterMs > 60000) throw new Error('Ungültige Budgetantwort.');
      if (!old || old.provider !== provider || old.pendingId !== requestId || old.registrationId !== connection.registrationId) return { outcome: 'stale' };
      const age = Math.max(0, now - old.requestedAt);
      this.store.put('budget-credit', key, { ...old, pendingId: null, remaining: granted, expiresAt: now + Math.max(0, ttlMs - age), waitUntil: granted ? 0 : now + retryAfterMs, lastMode: granted ? 'shared' : 'waiting' });
      return { outcome: 'applied' };
    }
    return null;
  }
}
