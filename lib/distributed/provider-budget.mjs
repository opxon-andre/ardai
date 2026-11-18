import crypto from 'node:crypto';

export class ProviderWait extends Error {
  constructor(retryAfterMs) { super('Anbieterbudget: erneuter Versuch ausstehend.'); this.retryAfterMs = Math.max(1, retryAfterMs); this.providerBudget = true; }
}
export const accountKey = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export class ProviderBudget {
  constructor(store, key, minIntervalMs = 1000, provider = 'unknown') { this.store = store; this.key = key; this.minIntervalMs = minIntervalMs; this.provider = provider; }
  begin(now = Date.now()) {
    return this.store.transaction(() => {
      const old = this.store.get('provider-budget', this.key) || {}, day = new Date(now).toISOString().slice(0, 10);
      const until = Math.max(old.notBefore || 0, old.busyUntil || 0);
      if (until > now) throw new ProviderWait(until - now);
      const token = crypto.randomUUID();
      this.store.put('provider-budget', this.key, { ...old, key: this.key, provider: this.provider, day, calls: old.day === day ? (old.calls || 0) + 1 : 1,
        token, busyUntil: now + 300000, notBefore: now + this.minIntervalMs });
      return token;
    });
  }
  recordExternal(now = Date.now()) {
    this.store.transaction(() => {
      const old = this.store.get('provider-budget', this.key) || {}, day = new Date(now).toISOString().slice(0, 10);
      this.store.put('provider-budget', this.key, { ...old, key: this.key, provider: this.provider, day, notBefore: old.notBefore || 0,
        observedCalls: old.day === day ? (old.observedCalls || 0) + 1 : 1 });
    });
  }
  finish(token, { failed = false, retryAfterMs = 0 } = {}, now = Date.now()) {
    this.store.transaction(() => {
      const old = this.store.get('provider-budget', this.key);
      if (!old || old.token !== token) return;
      const failures = failed ? (old.failures || 0) + 1 : 0;
      this.store.put('provider-budget', this.key, { ...old, token: null, busyUntil: 0, failures,
        notBefore: Math.max(old.notBefore, now + (failed ? Math.max(retryAfterMs, Math.min(60000, 1000 * 2 ** Math.min(failures, 6))) : 0)) });
    });
  }
  async fetch(input, init) {
    let token;
    for (;;) {
      if (init?.signal?.aborted) throw init.signal.reason;
      try { token = this.begin(); break; }
      catch (error) {
        if (!(error instanceof ProviderWait)) throw error;
        await new Promise((resolve) => setTimeout(resolve, Math.min(error.retryAfterMs, 500)));
      }
    }
    let result;
    try {
      result = await fetch(input, init);
      const header = result.headers.get('retry-after');
      const delay = header ? /^\d+(\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now() : 0;
      this.finish(token, { failed: result.status === 429 || result.status >= 500, retryAfterMs: Number.isFinite(delay) ? Math.max(0, delay) : 0 });
      return result;
    } catch (error) { this.finish(token, { failed: true }); throw error; }
  }
}
