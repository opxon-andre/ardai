import crypto from 'node:crypto';
import { connect } from 'mqtt';
import { baseTopic, message, decode, fingerprint, MAX_BYTES, FEATURES } from './protocol.mjs';
import { applyDefinition } from './projects.mjs';
import { applyProjectTransfer, failProjectTransfer } from './project-transfer.mjs';

export class MqttLink {
  constructor(store, { registry = null, onError = () => {}, connectUrl, servername } = {}) {
    this.store = store; this.registry = registry; this.onError = onError;
    this.identity = store.get('installation', 'self');
    this.central = this.identity.role === 'central';
    this.connection = this.central ? this.identity : store.get('connection', 'central');
    if (!this.connection) throw new Error('Worker ist noch nicht gekoppelt.');
    const c = this.connection;
    const url = new URL(connectUrl || c.brokerUrl);
    if (url.protocol !== 'mqtts:' || url.username || url.password || url.pathname && url.pathname !== '/') throw new Error('MQTT benötigt eine TLS-Adresse ohne eingebettete Zugangsdaten.');
    this.base = baseTopic(c.installationId);
    this.connectUrl = url.href;
    const credentials = this.central ? c.credentials : c;
    const ca = this.central ? null : c.ca;
    this.options = {
      protocolVersion: 5, clean: false, clientId: credentials.clientId, username: credentials.username, password: credentials.password,
      ca, rejectUnauthorized: true, ...(servername ? { servername } : {}),
      connectTimeout: 5000, reconnectPeriod: 1000, queueQoSZero: false, manualConnect: true,
      properties: { sessionExpiryInterval: 7 * 86400, maximumPacketSize: MAX_BYTES + 8192 },
    };
    this.online = false; this.closed = false;
  }
  nextRevision(scope) {
    return this.store.transaction(() => {
      const n = (this.store.get('counter', scope)?.value || 0) + 1;
      this.store.put('counter', scope, { value: n }); return n;
    });
  }
  context() { return this.central ? {} : { registrationId: this.connection.registrationId }; }
  sender() { return { kind: this.central ? 'central' : 'worker', id: this.central ? this.identity.installationId : this.identity.workerId }; }
  recipient() { return { kind: 'central', id: this.connection.installationId }; }
  prepareSession(options = this.options) {
    if (this.central) return;
    this.sessionId = crypto.randomUUID();
    const onlineRevision = this.nextRevision('presence');
    const offlineRevision = this.nextRevision('presence');
    const context = { ...this.context(), sessionId: this.sessionId };
    this.onlineMessage = message('worker.presence', this.sender(), this.recipient(), onlineRevision, { sessionId: this.sessionId, state: 'online' }, context);
    this.offlineMessage = message('worker.presence', this.sender(), this.recipient(), offlineRevision, { sessionId: this.sessionId, state: 'offline' }, context);
    options.will = { topic: `${this.base}/workers/${this.identity.workerId}/presence`, payload: JSON.stringify(this.offlineMessage), qos: 1, retain: true };
  }
  start() {
    this.prepareSession();
    this.client = connect(this.connectUrl, this.options);
    this.client.on('reconnect', () => this.prepareSession(this.client.options));
    this.client.on('error', () => { this.onError(new Error('MQTT-Verbindung fehlgeschlagen.')); });
    this.client.on('close', () => { this.online = false; if (!this.closed) this.runtime?.disconnected(); this.client.options.reconnectPeriod = Math.min(30_000, this.client.options.reconnectPeriod * 2); });
    this.client.on('connect', () => { this.connected().catch(this.onError); });
    this.client.on('message', (topic, raw) => { this.incoming(topic, raw).catch(this.onError); });
    this.timer = setInterval(() => { if (this.online) this.flush().catch(this.onError); }, 3000);
    this.timer.unref();
    this.client.connect();
    return this;
  }
  async connected() {
    if (this.closed) return;
    this.client.options.reconnectPeriod = 1000;
    const topics = this.central ? [`${this.base}/central/inbox/+`, `${this.base}/workers/+/presence`, `${this.base}/workers/+/availability`, `${this.base}/handoffs/+/+/+`] : [`${this.base}/workers/${this.identity.workerId}/inbox`];
    await this.client.subscribeAsync(topics, { qos: 1 });
    this.online = true;
    await this.runtime?.subscribe();
    if (!this.central) {
      await this.client.publishAsync(`${this.base}/workers/${this.identity.workerId}/presence`, JSON.stringify(this.onlineMessage), { qos: 1, retain: true });
      const request = message('registration.request', this.sender(), this.recipient(), this.nextRevision('registration'), { workerId: this.identity.workerId, pairingRequestId: this.connection.pairingRequestId, capabilities: FEATURES }, this.context());
      this.store.enqueue(`${this.base}/central/inbox/${this.identity.workerId}`, request);
    }
    await this.flush();
    this.runtime?.reconcile();
  }
  validateRoute(topic, m) {
    if (this.runtime?.validateRoute(topic, m)) return;
    if (this.central) {
      const registration = this.store.get('registration', m.registrationId);
      if (m.sender.kind !== 'worker' || !registration || !['registered', 'active'].includes(registration.state) || registration.workerId !== m.sender.id || m.recipient.id !== this.identity.installationId || m.recipient.kind !== 'central') throw new Error('Nicht autorisierte MQTT-Nachricht.');
      const expected = m.type === 'worker.presence' ? `${this.base}/workers/${m.sender.id}/presence` : m.type === 'worker.availability' ? `${this.base}/workers/${m.sender.id}/availability` : m.type === 'handoff.snapshot' ? `${this.base}/handoffs/${m.projectId}/${m.taskId}/${m.sender.id}` : `${this.base}/central/inbox/${m.sender.id}`;
      if (topic !== expected) throw new Error('Topic und Nachricht stimmen nicht überein.');
    } else if (topic !== `${this.base}/workers/${this.identity.workerId}/inbox` || m.sender.kind !== 'central' || m.sender.id !== this.connection.installationId || m.recipient.kind !== 'worker' || m.recipient.id !== this.identity.workerId || m.registrationId !== this.connection.registrationId) throw new Error('Nicht autorisierte MQTT-Nachricht.');
  }
  async incoming(topic, raw) {
    // Dynamic-security responses are handled by their own listener.
    if (!topic.startsWith(this.base + '/')) return;
    const m = decode(raw); this.validateRoute(topic, m);
    if (m.type === 'ack') return this.store.transaction(() => {
      const outgoing = this.store.pending().find((row) => row.id === m.payload.messageId);
      if (!this.central && outgoing?.message.type === 'registration.request' && outgoing.message.recipient.id === m.sender.id && ['applied', 'duplicate'].includes(m.payload.outcome) && m.payload.centralUrl) {
        const url = new URL(m.payload.centralUrl);
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Ungültige Zentraladresse.');
        this.connection = { ...this.connection, publicUrl: url.href };
        this.store.put('connection', 'central', this.connection);
      }
      if (outgoing && outgoing.message.recipient.id === m.sender.id && ['applied', 'duplicate', 'stale'].includes(m.payload.outcome)) this.store.acknowledge(m.payload.messageId);
      if (this.central && outgoing && outgoing.message.recipient.id === m.sender.id && ['applied', 'duplicate', 'stale'].includes(m.payload.outcome)) {
        if (outgoing.message.type === 'project.transfer.result') {
          const request = this.store.get('project-transfer-incoming', outgoing.message.payload.requestId);
          if (request) this.store.put('project-transfer-incoming', request.requestId, { ...request, deliveryConfirmed: true });
        }
        if (outgoing.message.type === 'project.definition' && outgoing.message.payload.transfer) {
          for (const request of this.store.list('project-transfer-incoming').filter(r => r.state === 'accepted' && r.workerId === m.sender.id && r.project.projectId === outgoing.message.projectId)) this.store.put('project-transfer-incoming', request.requestId, { ...request, state: 'completed' });
        }
      }
      if (outgoing && outgoing.message.recipient.id === m.sender.id && m.payload.outcome === 'rejected') this.store.put('outbox-blocked', outgoing.id, { messageId: outgoing.id, code: m.payload.code || 'rejected' });
      if (outgoing?.message.type === 'project.transfer.request' && outgoing.message.recipient.id === m.sender.id && m.payload.outcome === 'rejected') {
        failProjectTransfer(this.store, outgoing.message.projectId, outgoing.message.payload.requestId);
        this.store.acknowledge(outgoing.id);
      }
      if (outgoing?.message.type === 'task.accept' && m.payload.outcome === 'rejected') this.runtime?.reconcile();
      return;
    });
    // Current snapshots use aggregate watermarks, not an ever-growing status inbox.
    if (this.central && ['worker.presence', 'worker.availability'].includes(m.type)) {
      this.store.transaction(() => this.registry.apply(m));
      return;
    }
    if (!this.central && ['worker.availability', 'worker.presence'].includes(m.type)) { this.store.transaction(() => this.runtime.apply(m)); return; }
    let outcome, code;
    try {
      const received = this.store.receive(m.messageId, fingerprint(m), () => {
        if (this.central && ['registration.request', 'worker.presence', 'worker.availability'].includes(m.type)) return this.registry.apply(m);
        if (!this.central && m.type === 'project.definition') return applyDefinition(this.store, m);
        const transfer = applyProjectTransfer(this.store, m);
        if (transfer) return transfer;
        const handled = this.runtime?.apply(m);
        if (handled) return handled;
        throw new Error('Nachrichtentyp noch nicht unterstützt.');
      });
      outcome = received.duplicate ? 'duplicate' : received.result.outcome;
    } catch (error) {
      // Storage failures must retry. Invalid commands/versions need intervention,
      // not a three-second retry loop that could overwrite a competing definition.
      if (error.message === 'dispatcher_frozen') return;
      if (/sqlite|database|disk|busy|locked/i.test(error.message)) throw error;
      outcome = 'rejected'; code = /revision_conflict|messageId-Konflikt/.test(error.message) ? 'revision_conflict' : 'invalid_message';
      this.store.put('protocol-conflict', m.messageId, { messageId: m.messageId, projectId: m.projectId || null, senderId: m.sender.id, code });
    }
    const response = message('ack', this.sender(), m.sender, 1, { messageId: m.messageId, outcome, ...(code ? { code } : {}), ...(this.central && m.type === 'registration.request' && this.identity.publicUrl ? { centralUrl: this.identity.publicUrl } : {}) }, { registrationId: this.central ? m.registrationId : this.connection.registrationId, correlationId: m.messageId,
      ...(m.projectId ? { projectId: m.projectId } : {}), ...(m.dispatcherEpoch ? { dispatcherEpoch: m.dispatcherEpoch } : {}) });
    const target = this.central ? `${this.base}/workers/${m.sender.id}/inbox` : this.runtime?.responseTopic(m) || `${this.base}/central/inbox/${this.identity.workerId}`;
    await this.client.publishAsync(target, JSON.stringify(response), { qos: 1 });
    if (['budget.request', 'budget.result'].includes(m.type) && outcome !== 'rejected') await this.flush();
    if (m.type === 'project.dispatcher' && outcome !== 'rejected') { await this.runtime?.subscribe(); if (!this.central && this.onlineMessage) await this.client.publishAsync(`${this.base}/workers/${this.identity.workerId}/presence`, JSON.stringify(this.onlineMessage), { qos: 1, retain: true }); }
  }
  async flush() {
    if (!this.online || this.flushing) return;
    this.flushing = true;
    try {
      for (const row of this.store.pending()) {
        if (!this.online) break;
        if (this.store.get('outbox-blocked', row.id)) continue;
        const barrier = row.message.projectId && this.store.get('dispatcher-barrier', row.message.projectId);
        if (!this.central && barrier && row.message.dispatcherEpoch <= barrier.fromEpoch && !row.message.type.startsWith('dispatcher.')) continue;
        await this.client.publishAsync(row.topic, JSON.stringify(row.message), { qos: 1 });
      }
    } finally { this.flushing = false; }
  }
  async close({ force = false } = {}) {
    this.closed = true; clearInterval(this.timer);
    if (!this.client) return;
    const connected = this.online;
    if (!force && connected && !this.central) {
      const timer = setTimeout(() => this.client.end(true), 3000);
      try { await this.client.publishAsync(`${this.base}/workers/${this.identity.workerId}/presence`, JSON.stringify(this.offlineMessage), { qos: 1, retain: true }); }
      catch { /* Last Will covers a connection that was lost during shutdown. */ }
      finally { clearTimeout(timer); }
    }
    this.online = false;
    await this.client.endAsync(force || !connected);
  }
}
