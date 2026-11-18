import crypto from 'node:crypto';
import { connectAsync } from 'mqtt';
import { baseTopic, message, requireId, fingerprint } from './protocol.mjs';
import { provisionRoutingSecurity, retireRoutingSecurity, routingBusy } from './routing.mjs';

const CHUNK = 80000, MAX_CHUNKS = 4096;
const terminal = (state) => ['completed', 'aborted'].includes(state);
function encode(snapshot) { return Buffer.from(JSON.stringify(snapshot)).toString('base64').match(new RegExp(`.{1,${CHUNK}}`, 'g')) || []; }
function readChunks(store, scope, transferId, total) {
  const chunks = Array.from({ length: total }, (_, index) => store.get(scope, `${transferId}:${index}`));
  if (chunks.some((chunk) => !chunk)) return null;
  return JSON.parse(Buffer.from(chunks.map((chunk) => chunk.data).join(''), 'base64').toString('utf8'));
}
function putChunk(store, scope, payload) {
  const { transferId, index, total, data, hash } = payload;
  requireId(transferId);
  if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || total > MAX_CHUNKS || index < 0 || index >= total
    || typeof data !== 'string' || data.length > CHUNK || !/^[A-Za-z0-9+/=]+$/.test(data) || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Ungültiger Queue-Snapshotteil.');
  const id = `${transferId}:${index}`, previous = store.get(scope, id);
  if (previous && fingerprint(previous) !== fingerprint(payload)) throw new Error('revision_conflict');
  store.put(scope, id, payload);
}
function clearChunks(store, scope, transferId) {
  for (const chunk of store.list(scope).filter((chunk) => chunk.transferId === transferId)) store.delete(scope, `${transferId}:${chunk.index}`);
}
function validateSnapshot(snapshot, projectId, fromEpoch, hash) {
  if (fingerprint(snapshot) !== hash || snapshot.projectId !== projectId || snapshot.fromEpoch !== fromEpoch || !Number.isSafeInteger(snapshot.sequence) || snapshot.sequence < 0 || !Array.isArray(snapshot.tasks) || !Array.isArray(snapshot.dependencies)) throw new Error('Ungültiger vollständiger Queue-Snapshot.');
  const ids = new Set();
  for (const task of snapshot.tasks) {
    requireId(task.taskId); requireId(task.submissionId);
    if (ids.has(task.taskId) || task.projectId !== projectId || task.dispatcherEpoch !== fromEpoch || !['queued', 'completed'].includes(task.state)
      || task.state === 'queued' && (task.executionId || task.ownerWorkerId || task.offer) || task.state === 'completed' && !task.mergeProof?.verified
      || !Number.isSafeInteger(task.revision) || task.revision < 1 || !Array.isArray(task.dependencies) || !['pool', 'worker'].includes(task.target?.kind)) throw new Error('Queue ist nicht vollständig abgeglichen.');
    for (const dependency of task.dependencies) requireId(dependency);
    if (task.target.kind === 'worker') requireId(task.target.workerId);
    ids.add(task.taskId);
  }
  for (const record of snapshot.dependencies) {
    requireId(record.taskId);
    if (record.projectId !== projectId || !Number.isSafeInteger(record.revision) || record.revision < 1 || record.state === 'completed' && !record.mergeProof?.verified) throw new Error('Ungültiger Abhängigkeitsbeleg im Snapshot.');
  }
}

export class DispatcherTransfers {
  constructor(store, link, security, { resetSessions = null } = {}) { this.store = store; this.link = link; this.security = security; this.resetSessions = resetSessions || (() => this.cleanSessions()); }
  publicList() { return this.store.list('dispatcher-transfer').map(({ projectId, transferId, phase, from, to, error }) => ({ projectId, transferId, phase, from, to, error })); }
  begin(projectId, registrationId, transferId = crypto.randomUUID()) {
    requireId(projectId); requireId(registrationId); requireId(transferId);
    const result = this.store.receive(`dispatcher-transfer-request:${transferId}`, fingerprint({ projectId, registrationId }), () => this.start(projectId, registrationId, transferId)).result;
    const current = this.store.get('dispatcher-transfer', projectId);
    return { ...result, ...(current?.transferId === transferId ? { phase: current.phase } : {}) };
  }
  start(projectId, registrationId, transferId) {
    if (routingBusy(this.store, projectId)) throw new Error('Projekt-Routing wird gerade aktualisiert; danach erneut versuchen.');
    requireId(projectId); requireId(registrationId); requireId(transferId);
    const route = this.store.get('project-routing', projectId), target = this.store.get('registration', registrationId), old = this.store.get('dispatcher-transfer', projectId);
    if (old && !terminal(old.phase)) {
      if (old.transferId === transferId && old.to === registrationId) return { transferId, phase: old.phase };
      throw new Error('Dispatcher-Wechsel läuft bereits.');
    }
    if (this.store.get('installation', 'self')?.role !== 'central' || !route || route.securityVersion !== 2 || route.dispatcherRegistrationId === registrationId || target?.state !== 'active' || target.presence?.state !== 'online' || !route.members.some((m) => m.registrationId === registrationId)) throw new Error('Projekt mit aktueller Rollenfassung und zugeordnetem, erreichbarem Ziel-Worker erforderlich.');
    if (route.members.some((m) => this.store.get('registration', m.registrationId)?.state !== 'active' || this.store.get('registration', m.registrationId)?.presence?.state !== 'online' || !this.store.get('registration', m.registrationId)?.capabilities?.includes('dispatcher-transfer-v1'))) throw new Error('Für den kontrollierten Wechsel müssen alle Projekt-Worker erreichbar sein. Bei unklarer Quelle bleibt die alte Zuständigkeit erhalten.');
    const transfer = { projectId, transferId, from: route.dispatcherRegistrationId, to: registrationId, oldRoute: route, phase: 'collecting', barriers: [], routes: [], activated: [] };
    this.store.transaction(() => {
      this.store.put('dispatcher-transfer', projectId, transfer);
      for (const member of route.members) this.send(transfer, member.registrationId, 'dispatcher.barrier', { fromEpoch: route.epoch });
      this.send(transfer, route.dispatcherRegistrationId, 'dispatcher.freeze', { fromEpoch: route.epoch });
    });
    return { transferId, phase: transfer.phase };
  }
  send(transfer, registrationId, type, payload) {
    const self = this.store.get('installation', 'self'), registration = this.store.get('registration', registrationId);
    const outgoing = message(type, { kind: 'central', id: self.installationId }, { kind: 'worker', id: registration.workerId }, 1,
      type === 'project.dispatcher' ? payload : { transferId: transfer.transferId, ...payload }, { projectId: transfer.projectId, registrationId, commandId: transfer.transferId });
    this.store.enqueue(`${baseTopic(self.installationId)}/workers/${registration.workerId}/inbox`, outgoing);
  }
  abort(projectId) {
    const transfer = this.store.get('dispatcher-transfer', projectId);
    if (!transfer || !['collecting', 'staging'].includes(transfer.phase)) throw new Error('Nach Beginn des ACL-Wechsels wird sicher angehalten und derselbe Wechsel fortgesetzt.');
    for (const member of transfer.oldRoute.members) this.send(transfer, member.registrationId, 'dispatcher.abort', {});
    for (const row of this.store.pending().filter((row) => row.message.projectId === projectId && row.message.payload?.transferId === transfer.transferId && row.message.type !== 'dispatcher.abort')) this.store.acknowledge(row.id);
    clearChunks(this.store, 'dispatcher-export-chunk', transfer.transferId);
    this.store.delete('dispatcher-transfer-snapshot', projectId);
    this.store.put('dispatcher-transfer', projectId, { ...transfer, phase: 'aborted' });
  }
  apply(m) {
    if (!m.type.startsWith('dispatcher.')) return null;
    const transfer = this.store.get('dispatcher-transfer', m.projectId);
    if (!transfer || transfer.transferId !== m.payload.transferId || terminal(transfer.phase)) return { outcome: 'stale' };
    const member = transfer.oldRoute.members.find((r) => r.workerId === m.sender.id && r.registrationId === m.registrationId);
    if (m.sender.kind !== 'worker' || !member) throw new Error('ownership_conflict');
    if (m.type === 'dispatcher.barrier.result') transfer.barriers = [...new Set([...transfer.barriers, m.registrationId])];
    else if (m.type === 'dispatcher.freeze.result') {
      if (m.registrationId !== transfer.from) throw new Error('ownership_conflict');
      if (m.payload.error) { this.abort(m.projectId); this.store.put('dispatcher-transfer', m.projectId, { ...this.store.get('dispatcher-transfer', m.projectId), error: String(m.payload.error).slice(0, 240) }); return { outcome: 'applied' }; }
    } else if (m.type === 'dispatcher.freeze.chunk') {
      if (m.registrationId !== transfer.from || transfer.phase !== 'collecting') return { outcome: 'stale' };
      if (transfer.hash && (transfer.hash !== m.payload.hash || transfer.total !== m.payload.total)) throw new Error('revision_conflict');
      putChunk(this.store, 'dispatcher-export-chunk', m.payload);
      transfer.hash = m.payload.hash; transfer.total = m.payload.total;
      const snapshot = readChunks(this.store, 'dispatcher-export-chunk', transfer.transferId, transfer.total);
      if (snapshot) { validateSnapshot(snapshot, m.projectId, transfer.oldRoute.epoch, transfer.hash); this.store.put('dispatcher-transfer-snapshot', m.projectId, snapshot); }
    } else if (m.type === 'dispatcher.install.result') {
      if (m.registrationId !== transfer.to || m.payload.hash !== transfer.hash || transfer.phase !== 'staging') return { outcome: 'stale' };
      transfer.phase = 'fencing';
    } else if (m.type === 'dispatcher.route.result') {
      if (m.payload.hash !== transfer.hash || !['routing', 'activating'].includes(transfer.phase)) return { outcome: 'stale' };
      transfer.routes = [...new Set([...transfer.routes, m.registrationId])];
    } else if (m.type === 'dispatcher.activate.result') {
      if (m.payload.hash !== transfer.hash || transfer.phase !== 'activating') return { outcome: 'stale' };
      transfer.activated = [...new Set([...transfer.activated, m.registrationId])];
    } else return null;
    this.store.put('dispatcher-transfer', m.projectId, transfer); return { outcome: 'applied' };
  }
  async cleanSessions() {
    for (const member of this.current.oldRoute.members) {
      const registration = this.store.get('registration', member.registrationId);
      const client = await connectAsync(this.link.connectUrl, { protocolVersion: 5, clean: true, clientId: registration.registrationId,
        username: registration.registrationId, password: registration.password, ca: this.link.options.ca,
        ...(this.link.options.servername ? { servername: this.link.options.servername } : {}), reconnectPeriod: 0, connectTimeout: 5000,
        properties: { sessionExpiryInterval: 0 } });
      await client.endAsync(true);
    }
  }
  async tick() {
    if (this.running || !this.link.online) return;
    this.running = true;
    try {
      for (let transfer of this.store.list('dispatcher-transfer').filter((t) => !terminal(t.phase) && (t.retryAt || 0) <= Date.now())) {
        this.current = transfer;
        try {
          if (transfer.phase === 'collecting' && transfer.barriers.length === transfer.oldRoute.members.length && this.store.get('dispatcher-transfer-snapshot', transfer.projectId)) {
            const target = this.store.get('registration', transfer.to);
            const route = { ...transfer.oldRoute, dispatcherId: target.workerId, dispatcherRegistrationId: target.registrationId, epoch: transfer.oldRoute.epoch + 1, revision: transfer.oldRoute.revision + 1,
              transfer: { transferId: transfer.transferId, fromEpoch: transfer.oldRoute.epoch, fromDispatcherId: transfer.oldRoute.dispatcherId, hash: transfer.hash } };
            this.store.transaction(() => {
              transfer = { ...transfer, phase: 'staging', nextRoute: route }; this.store.put('dispatcher-transfer', transfer.projectId, transfer);
              for (let index = 0; index < transfer.total; index++) { const chunk = this.store.get('dispatcher-export-chunk', `${transfer.transferId}:${index}`); this.send(transfer, transfer.to, 'dispatcher.install.chunk', { ...chunk, routing: route }); }
            });
          } else if (transfer.phase === 'fencing') {
            await retireRoutingSecurity(this.security, transfer.oldRoute);
            await provisionRoutingSecurity(this.store, this.security, transfer.nextRoute);
            await this.resetSessions();
            this.store.transaction(() => {
              if (fingerprint(this.store.get('project-routing', transfer.projectId)) !== fingerprint(transfer.oldRoute)) throw new Error('revision_conflict');
              this.store.put('project-routing', transfer.projectId, transfer.nextRoute);
              for (const row of this.store.pending().filter((row) => row.message.projectId === transfer.projectId && row.message.dispatcherEpoch === transfer.oldRoute.epoch && ['task.submit', 'task.pause', 'task.reassign', 'task.handoff'].includes(row.message.type))) {
                const outgoing = { ...row.message, messageId: crypto.randomUUID(), recipient: { kind: 'worker', id: transfer.nextRoute.dispatcherId }, registrationId: transfer.to, dispatcherEpoch: transfer.nextRoute.epoch };
                this.store.enqueue(`${baseTopic(this.store.get('installation', 'self').installationId)}/projects/${transfer.projectId}/dispatch/${transfer.nextRoute.dispatcherId}/central`, outgoing);
                this.store.acknowledge(row.id);
                const submission = this.store.get('task-submission', `${transfer.projectId}:${outgoing.taskId}`);
                if (submission?.messageId === row.id) this.store.put('task-submission', `${transfer.projectId}:${outgoing.taskId}`, { ...submission, messageId: outgoing.messageId });
              }
              transfer = { ...transfer, phase: 'routing' }; this.store.put('dispatcher-transfer', transfer.projectId, transfer);
              for (const member of transfer.nextRoute.members) this.send(transfer, member.registrationId, 'project.dispatcher', transfer.nextRoute);
            });
          } else if (transfer.phase === 'routing' && transfer.routes.length === transfer.oldRoute.members.length) {
            this.store.transaction(() => {
              transfer = { ...transfer, phase: 'activating' }; this.store.put('dispatcher-transfer', transfer.projectId, transfer);
              for (const member of [...transfer.nextRoute.members.filter((m) => m.registrationId !== transfer.to), ...transfer.nextRoute.members.filter((m) => m.registrationId === transfer.to)]) this.send(transfer, member.registrationId, 'dispatcher.activate', { hash: transfer.hash, epoch: transfer.nextRoute.epoch });
            });
          } else if (transfer.phase === 'activating' && transfer.activated.length === transfer.oldRoute.members.length) {
            clearChunks(this.store, 'dispatcher-export-chunk', transfer.transferId); this.store.delete('dispatcher-transfer-snapshot', transfer.projectId);
            this.store.put('dispatcher-transfer', transfer.projectId, { ...transfer, phase: 'completed', completedAt: Date.now(), error: null });
          }
        } catch { this.store.put('dispatcher-transfer', transfer.projectId, { ...this.store.get('dispatcher-transfer', transfer.projectId), retryAt: Date.now() + 5000, error: 'Wechsel sicher angehalten; Broker und Worker-Verbindung prüfen.' }); }
      }
    } finally { this.running = false; this.current = null; }
  }
}

function reply(runtime, type, payload, projectId) {
  runtime.send(type, { kind: 'central', id: runtime.link.connection.installationId }, payload, projectId, { topic: `${runtime.link.base}/central/inbox/${runtime.self.workerId}` });
}
export function applyDispatcherControl(runtime, m) {
  if (!m.type.startsWith('dispatcher.')) return null;
  const { store } = runtime, route = runtime.route(m.projectId), transferId = m.payload.transferId;
  requireId(transferId);
  if (m.sender.kind !== 'central' || !route || m.sender.id !== runtime.link.connection.installationId) throw new Error('ownership_conflict');
  if (m.type !== 'dispatcher.abort' && store.get('dispatcher-aborted', transferId)) return { outcome: 'stale' };
  if (m.type === 'dispatcher.barrier') {
    if (route.epoch !== m.payload.fromEpoch) return { outcome: 'stale' };
    const old = store.get('dispatcher-barrier', m.projectId);
    if (old && old.transferId !== transferId) throw new Error('Dispatcher-Wechsel läuft bereits.');
    store.put('dispatcher-barrier', m.projectId, { transferId, fromEpoch: route.epoch });
    reply(runtime, 'dispatcher.barrier.result', { transferId }, m.projectId);
  } else if (m.type === 'dispatcher.freeze') {
    if (route.dispatcherId !== runtime.self.workerId || route.epoch !== m.payload.fromEpoch) throw new Error('ownership_conflict');
    const queue = runtime.queue(m.projectId);
    for (const task of queue.tasks().filter((task) => task.state === 'offered' && task.offer.validUntil <= Date.now())) store.put('queue-task', `${m.projectId}:${task.taskId}`, { ...task, state: 'queued', offer: null, revision: task.revision + 1 });
    if (queue.tasks().some((task) => !['queued', 'completed'].includes(task.state))) { reply(runtime, 'dispatcher.freeze.result', { transferId, error: 'Projektaufträge zuerst gesichert in einen wartenden oder abgeschlossenen Zustand bringen.' }, m.projectId); return { outcome: 'applied' }; }
    const snapshot = { projectId: m.projectId, fromEpoch: route.epoch, sequence: store.get('queue-sequence', m.projectId)?.value || 0,
      tasks: queue.tasks(), dependencies: store.list('dependency-view').filter((record) => record.projectId === m.projectId) };
    const hash = fingerprint(snapshot), chunks = encode(snapshot);
    if (chunks.length > MAX_CHUNKS) throw new Error('Queue-Snapshot überschreitet das Übertragungslimit.');
    store.put('dispatcher-control', m.projectId, { transferId, hash, state: 'frozen', fromEpoch: route.epoch });
    for (let index = 0; index < chunks.length; index++) reply(runtime, 'dispatcher.freeze.chunk', { transferId, hash, index, total: chunks.length, data: chunks[index] }, m.projectId);
  } else if (m.type === 'dispatcher.install.chunk') {
    const next = m.payload.routing, existing = store.get('dispatcher-stage', m.projectId), barrier = store.get('dispatcher-barrier', m.projectId);
    if (next?.dispatcherId !== runtime.self.workerId || next.epoch !== route.epoch + 1 || barrier?.transferId !== transferId || next.transfer?.hash !== m.payload.hash) throw new Error('Ungültige vorbereitete Dispatcher-Zuordnung.');
    if (existing?.transferId === transferId && (existing.hash !== m.payload.hash || existing.total !== m.payload.total)) throw new Error('revision_conflict');
    if (existing?.transferId === transferId && existing.state === 'installed') { reply(runtime, 'dispatcher.install.result', { transferId, hash: existing.hash }, m.projectId); return { outcome: 'duplicate' }; }
    if (runtime.queue(m.projectId).tasks().length) throw new Error('Ziel enthält bereits eine eigene Projektqueue.');
    if (existing && existing.transferId !== transferId || existing && (existing.total !== m.payload.total || existing.hash !== m.payload.hash)) throw new Error('revision_conflict');
    putChunk(store, 'dispatcher-install-chunk', m.payload);
    store.put('dispatcher-stage', m.projectId, { transferId, hash: m.payload.hash, total: m.payload.total, state: 'receiving' });
    const snapshot = readChunks(store, 'dispatcher-install-chunk', transferId, m.payload.total);
    if (snapshot) {
      validateSnapshot(snapshot, m.projectId, route.epoch, m.payload.hash);
      for (const task of snapshot.tasks) store.put('queue-task', `${m.projectId}:${task.taskId}`, { ...task, dispatcherEpoch: next.epoch });
      for (const record of snapshot.dependencies) store.put('dependency-view', `${m.projectId}:${record.taskId}`, record);
      store.put('queue-sequence', m.projectId, { value: snapshot.sequence });
      store.put('dispatcher-stage', m.projectId, { transferId, hash: m.payload.hash, total: m.payload.total, state: 'installed' });
      store.put('dispatcher-control', m.projectId, { transferId, hash: m.payload.hash, state: 'staged' });
      clearChunks(store, 'dispatcher-install-chunk', transferId);
      reply(runtime, 'dispatcher.install.result', { transferId, hash: m.payload.hash }, m.projectId);
    }
  } else if (m.type === 'dispatcher.abort') {
    store.put('dispatcher-aborted', transferId, { projectId: m.projectId });
    if (store.get('dispatcher-barrier', m.projectId)?.transferId === transferId) store.delete('dispatcher-barrier', m.projectId);
    const control = store.get('dispatcher-control', m.projectId);
    if (control?.transferId === transferId && ['staged', 'frozen'].includes(control.state)) {
      if (control.state === 'staged') { for (const task of runtime.queue(m.projectId).tasks()) store.delete('queue-task', `${m.projectId}:${task.taskId}`); store.delete('queue-sequence', m.projectId); }
      store.delete('dispatcher-control', m.projectId);
    }
    clearChunks(store, 'dispatcher-install-chunk', transferId);
    if (store.get('dispatcher-stage', m.projectId)?.transferId === transferId) store.delete('dispatcher-stage', m.projectId);
  } else if (m.type === 'dispatcher.activate') {
    const control = store.get('dispatcher-control', m.projectId);
    if (route.epoch !== m.payload.epoch || route.transfer?.transferId !== transferId || route.transfer.hash !== m.payload.hash) throw new Error('Ungültige Dispatcher-Aktivierung.');
    if (route.dispatcherId === runtime.self.workerId) {
      if (control?.transferId !== transferId || control.hash !== m.payload.hash || !['staged', 'active'].includes(control.state)) throw new Error('Queue-Snapshot ist noch nicht installiert.');
      store.put('dispatcher-control', m.projectId, { ...control, state: 'active' });
      store.delete('dispatcher-stage', m.projectId);
      for (const task of runtime.queue(m.projectId).tasks()) runtime.publishState(task);
    }
    if (store.get('dispatcher-barrier', m.projectId)?.transferId === transferId) store.delete('dispatcher-barrier', m.projectId);
    reply(runtime, 'dispatcher.activate.result', { transferId, hash: m.payload.hash }, m.projectId);
  } else return null;
  return { outcome: 'applied' };
}

export function acceptTransferredRouting(runtime, old, route) {
  const proof = route.transfer, { store } = runtime;
  if (!proof || proof.fromEpoch !== old.epoch || proof.fromDispatcherId !== old.dispatcherId || route.epoch !== old.epoch + 1 || store.get('dispatcher-barrier', route.projectId)?.transferId !== proof.transferId) throw new Error('Dispatcher-Wechsel benötigt einen vollständigen Queue-Abgleich.');
  const control = store.get('dispatcher-control', route.projectId);
  if (old.dispatcherId === runtime.self.workerId) {
    if (control?.state !== 'frozen' || control.hash !== proof.hash || control.transferId !== proof.transferId) throw new Error('Alte Queue ist nicht abgeglichen.');
    for (const task of runtime.queue(route.projectId).tasks()) store.delete('queue-task', `${route.projectId}:${task.taskId}`);
    store.delete('queue-sequence', route.projectId);
    store.put('dispatcher-control', route.projectId, { ...control, state: 'retired' });
  }
  if (route.dispatcherId === runtime.self.workerId && (control?.state !== 'staged' || control.hash !== proof.hash || control.transferId !== proof.transferId)) throw new Error('Zielqueue ist noch nicht bestätigt.');
}
export function finishTransferredRouting(runtime, route) {
  const { store } = runtime, proof = route.transfer;
  for (const row of store.pending().filter((row) => row.message.projectId === route.projectId && row.message.dispatcherEpoch <= proof.fromEpoch)) {
    const old = row.message;
    if (['jira.status', 'conflict.notice', 'conflict.clear', 'handoff.adopt', 'handoff.release'].includes(old.type)) {
      const peer = old.type.startsWith('handoff.'), recipient = peer ? { kind: 'worker', id: route.dispatcherId } : old.recipient;
      const outgoing = { ...old, messageId: crypto.randomUUID(), recipient, dispatcherEpoch: route.epoch };
      store.enqueue(peer ? `${runtime.link.base}/projects/${route.projectId}/dispatch/${route.dispatcherId}/inbox/${runtime.self.workerId}` : row.topic, outgoing);
    } else if (old.type === 'task.accept' || old.type === 'sync.request') { store.put('outbox-blocked', row.id, { messageId: row.id, code: 'dispatcher_epoch_changed' }); continue; }
    store.acknowledge(row.id);
  }
  reply(runtime, 'dispatcher.route.result', { transferId: proof.transferId, hash: proof.hash }, route.projectId);
  runtime.reconcile();
}
