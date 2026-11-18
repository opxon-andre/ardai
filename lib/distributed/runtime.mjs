import crypto from 'node:crypto';
import { baseTopic, message, requireId, fingerprint } from './protocol.mjs';
import { ProjectQueue, WorkerCapacity } from './queue.mjs';
import { originalProcessAlive, processIdentity } from './process-identity.mjs';
import { applyDispatcherControl, acceptTransferredRouting, finishTransferredRouting } from './dispatcher-transfer.mjs';
import { commandTopic } from './routing.mjs';
import { SharedBudgetProtocol } from './shared-budget.mjs';
import { HandoffStore } from './handoffs.mjs';

export function submitLocal(store, projectId, task) {
  requireId(projectId); requireId(task.taskId); requireId(task.submissionId);
  if (!store.get('project', projectId) || !Array.isArray(task.dependencies)) throw new Error('Lokal bekanntes Projekt und Abhängigkeiten erforderlich.');
  return store.transaction(() => {
    const key = `${projectId}:${task.taskId}`, hash = fingerprint(task), old = store.get('local-task', key);
    if (old) { if (old.submissionHash !== hash) throw new Error('submission_conflict'); return old; }
    const sequence = (store.get('counter', 'local-sequence')?.value || 0) + 1;
    store.put('counter', 'local-sequence', { value: sequence });
    return store.put('local-task', key, { ...task, projectId, origin: 'local', state: 'queued', submissionHash: hash, queueSequence: sequence });
  });
}

export class DistributedRuntime {
  constructor(store, link, { adapter = null, slots = 1, onError = () => {}, sharedBudgetLimits, advertisedUrl = () => null } = {}) {
    this.advertisedUrl = advertisedUrl;
    this.store = store; this.link = link; this.adapter = adapter; this.onError = onError;
    this.self = store.get('installation', 'self'); this.central = this.self.role === 'central';
    this.capacity = this.central ? null : new WorkerCapacity(store, slots);
    this.active = new Map(); this.available = new Map();
    this.handoffs = this.central ? new HandoffStore(store) : null;
    if (adapter && !this.central) adapter.onIssueStatus = (task, category, updated) => {
      if (!category || !Number.isFinite(Date.parse(updated))) return;
      const key = `${task.projectId}:${task.taskId}`;
      const previous = this.store.get('jira-latest', key), cycle = this.store.get('handoff-cycle', key)?.cycle || 1;
      if (previous && Date.parse(previous.updated) >= Date.parse(updated)) return;
      this.store.put('jira-latest', key, { projectId: task.projectId, taskId: task.taskId, category, updated });
      if (category === 'done') {
        this.store.delete('local-handoff', key); this.store.put('handoff-cycle', key, { cycle, deleted: true });
      } else if (previous?.category === 'done' && !this.link.connection) this.store.put('handoff-cycle', key, { cycle: cycle + 1, deleted: false });
      if (this.link.connection?.installationId) this.send('jira.status', { kind: 'central', id: this.link.connection.installationId }, { category, updated }, task.projectId,
        { taskId: task.taskId, topic: `${this.link.base}/central/inbox/${this.self.workerId}` });
    };
    this.sharedBudgets = new SharedBudgetProtocol(store, link, sharedBudgetLimits);
    this.capacity?.recover();
  }
  routes() { return this.store.list('project-routing'); }
  route(projectId) { return projectId ? this.store.get('project-routing', projectId) : null; }
  queue(projectId) { const route = this.route(projectId); return new ProjectQueue(this.store, projectId, route.epoch); }
  topics() {
    if (this.central) return [`${this.link.base}/projects/+/state`];
    return [...this.routes().map((r) => commandTopic(this.link.base, r.projectId, this.self.workerId, r.dispatcherId)), ...this.routes().filter((r) => r.dispatcherId === this.self.workerId).flatMap((r) => [
      `${this.link.base}/projects/${r.projectId}/dispatch/${r.dispatcherId}/central`,
      ...r.members.flatMap((m) => [`${this.link.base}/projects/${r.projectId}/dispatch/${r.dispatcherId}/inbox/${m.workerId}`, `${this.link.base}/workers/${m.workerId}/availability`, `${this.link.base}/workers/${m.workerId}/presence`]),
    ])];
  }
  async subscribe() {
    const topics = this.topics(); if (topics.length && this.link.online) await this.link.client.subscribeAsync(topics, { qos: 1 });
  }
  validateRoute(topic, m) {
    const route = this.route(m.projectId);
    if (this.central && route && topic === `${this.link.base}/projects/${m.projectId}/state`) {
      if (m.sender.kind !== 'worker' || m.sender.id !== route.dispatcherId || m.registrationId !== route.dispatcherRegistrationId || m.dispatcherEpoch !== route.epoch || m.recipient.id !== this.self.installationId) throw new Error('ownership_conflict');
      return true;
    }
    if (this.central) return false;
    if (['worker.availability', 'worker.presence'].includes(m.type)) {
      const member = this.routes().filter((r) => r.dispatcherId === this.self.workerId).flatMap((r) => r.members).find((member) => member.workerId === m.sender.id && member.registrationId === m.registrationId);
      if (member && topic === `${this.link.base}/workers/${member.workerId}/${m.type === 'worker.presence' ? 'presence' : 'availability'}`) return true;
      return false;
    }
    if (!route || m.dispatcherEpoch !== route.epoch) return false;
    const dbase = `${this.link.base}/projects/${m.projectId}/dispatch/${route.dispatcherId}`;
    if (route.dispatcherId === this.self.workerId && topic === `${dbase}/central`) {
      if (m.sender.kind !== 'central' || m.sender.id !== this.link.connection.installationId || m.recipient.id !== this.self.workerId || m.registrationId !== this.link.connection.registrationId) throw new Error('ownership_conflict');
      return true;
    }
    if (route.dispatcherId === this.self.workerId && topic === `${dbase}/inbox/${m.sender.id}`) {
      if (m.sender.kind !== 'worker' || !route.members.some((member) => member.workerId === m.sender.id && member.registrationId === m.registrationId) || m.recipient.id !== this.self.workerId) throw new Error('ownership_conflict');
      return true;
    }
    if (topic === commandTopic(this.link.base, m.projectId, this.self.workerId, route.dispatcherId) && m.sender.kind === 'worker') {
      if (m.sender.id !== route.dispatcherId || m.registrationId !== route.dispatcherRegistrationId || m.recipient.id !== this.self.workerId) throw new Error('ownership_conflict');
      return true;
    }
    return false;
  }
  responseTopic(m) {
    if (m.sender.kind === 'central') return `${this.link.base}/central/inbox/${this.self.workerId}`;
    const route = this.route(m.projectId);
    return route?.dispatcherId === this.self.workerId ? commandTopic(this.link.base, m.projectId, m.sender.id, route.dispatcherId)
      : `${this.link.base}/projects/${m.projectId}/dispatch/${route.dispatcherId}/inbox/${this.self.workerId}`;
  }
  send(type, recipient, payload, projectId, { topic, revision = 1, ...context } = {}) {
    const route = this.route(projectId);
    if (recipient.kind === 'worker' && !this.central && route?.dispatcherId === this.self.workerId && topic === `${this.link.base}/workers/${recipient.id}/inbox`) topic = commandTopic(this.link.base, projectId, recipient.id, route.dispatcherId);
    const m = message(type, this.link.sender(), recipient, revision, payload, {
      ...this.link.context(), projectId, ...(route ? { dispatcherEpoch: route.epoch } : {}), ...context,
    });
    this.store.enqueue(topic, m); return m;
  }
  toDispatcher(type, task, payload, context = {}) {
    const route = this.route(task.projectId);
    return this.send(type, { kind: 'worker', id: route.dispatcherId }, payload, task.projectId, { ...context,
      topic: `${this.link.base}/projects/${task.projectId}/dispatch/${route.dispatcherId}/inbox/${this.self.workerId}` });
  }
  publishState(task) {
    const fields = ['projectId', 'taskId', 'source', 'target', 'queueClass', 'queueSequence', 'state', 'revision', 'executionId', 'ownerWorkerId', 'completedAt', 'transferIntent', 'integrationBase'];
    const record = { ...Object.fromEntries(fields.map((key) => [key, task[key]])), input: { id: task.input?.id, ...(task.input?.title ? { title: task.input.title } : {}) }, paused: Boolean(task.paused) };
    this.send('sync.snapshot', { kind: 'central', id: this.link.connection.installationId }, { scope: 'queue-task', records: [record], complete: false, cursor: task.revision }, task.projectId,
      { topic: `${this.link.base}/projects/${task.projectId}/state`, revision: task.revision, taskId: task.taskId });
    if (task.state === 'completed' && task.mergeProof?.verified) for (const member of this.route(task.projectId).members) this.send('dependency.status', { kind: 'worker', id: member.workerId }, { state: 'completed', mergeProof: task.mergeProof, origin: 'central' }, task.projectId,
      { taskId: task.taskId, executionId: task.executionId, revision: task.revision, topic: `${this.link.base}/workers/${member.workerId}/inbox` });
  }
  apply(m) {
    const budget = this.sharedBudgets.apply(m); if (budget) return budget;
    const transfer = this.central ? this.dispatcherTransfers?.apply(m) : applyDispatcherControl(this, m); if (transfer) return transfer;
    if (!this.central && m.projectId) {
      const control = this.store.get('dispatcher-control', m.projectId), barrier = this.store.get('dispatcher-barrier', m.projectId);
      if (barrier && ['task.offer', 'task.commit'].includes(m.type) || control && ['frozen', 'staged', 'retired'].includes(control.state) && ['task.submit', 'task.accept', 'task.pause', 'task.reassign', 'task.handoff', 'execution.status', 'dependency.status', 'handoff.release', 'handoff.adopt'].includes(m.type)) throw new Error('dispatcher_frozen');
    }
    if (this.central && m.type === 'jira.status') {
      const key = `${m.projectId}:${m.taskId}`, old = this.store.get('jira-latest', key), updated = Date.parse(m.payload.updated);
      if (!Number.isFinite(updated)) throw new Error('Ungültiger Jira-Änderungsstand.');
      if (old && updated <= Date.parse(old.updated)) return { outcome: 'stale' };
      this.store.put('jira-latest', key, { category: m.payload.category, updated: m.payload.updated });
      let desired, cycle;
      if (m.payload.category === 'done') { this.handoffs.done(m.projectId, m.taskId); desired = 'deleted'; cycle = this.store.get('handoff-deleted', key).cycle; }
      else if (old?.category === 'done') { cycle = this.handoffs.reopen(m.projectId, m.taskId); desired = 'open'; }
      if (desired) {
        const members = this.route(m.projectId)?.members || [{ workerId: m.sender.id, registrationId: m.registrationId }];
        for (const member of members) {
          const outgoing = message('handoff.control', this.link.sender(), { kind: 'worker', id: member.workerId }, 1, { desired, cycle }, { projectId: m.projectId, taskId: m.taskId, registrationId: member.registrationId, commandId: crypto.randomUUID() });
          this.store.enqueue(`${this.link.base}/workers/${member.workerId}/inbox`, outgoing);
        }
      }
      return { outcome: 'applied' };
    }
    if (!this.central && m.type === 'handoff.control') {
      if (m.sender.kind !== 'central' || !Number.isSafeInteger(m.payload.cycle) || m.payload.cycle < 1) throw new Error('Ungültiger Handoff-Zyklus.');
      const key = `${m.projectId}:${m.taskId}`, old = this.store.get('handoff-cycle', key);
      if (old && old.cycle > m.payload.cycle) return { outcome: 'stale' };
      this.store.put('handoff-cycle', key, { cycle: m.payload.cycle, deleted: m.payload.desired === 'deleted' });
      if (m.payload.desired === 'deleted') this.store.delete('local-handoff', key);
      return { outcome: 'applied' };
    }
    if (this.central && m.type === 'provider.usage') {
      const old = this.store.get('provider-revision', m.sender.id);
      if (old && m.revision <= old.revision) return { outcome: 'stale' };
      for (const entry of m.payload.records || []) {
        if (!/^[a-f0-9]{64}$/.test(entry.key) || !['git', 'jira'].includes(entry.provider) || !Number.isSafeInteger(entry.calls) || entry.calls < 0) throw new Error('Ungültige Anbieterstatistik.');
        this.store.put('provider-view', `${entry.key}:${m.sender.id}`, { key: entry.key, provider: entry.provider, calls: entry.calls, day: entry.day, workerId: m.sender.id, reportedAt: m.sentAt });
      }
      this.store.put('provider-revision', m.sender.id, { revision: m.revision });
      return { outcome: 'applied' };
    }
    if (this.central && m.type === 'conflict.clear') {
      const key = `${m.projectId}:${m.taskId}:${m.sender.id}`;
      if (!/^[a-f0-9]{64}$/.test(m.payload.fingerprint)) throw new Error('Ungültiger Konfliktabgleich.');
      this.store.put('conflict-cleared', key, { fingerprint: m.payload.fingerprint });
      if (this.store.get('conflict', key)?.fingerprint === m.payload.fingerprint) this.store.delete('conflict', key);
      return { outcome: 'applied' };
    }
    if (this.central && m.type === 'conflict.notice') {
      const key = `${m.projectId}:${m.taskId}:${m.sender.id}`;
      if (!/^[a-f0-9]{64}$/.test(m.payload.fingerprint)) throw new Error('Ungültiger Konflikthinweis.');
      if (this.store.get('conflict-cleared', key)?.fingerprint === m.payload.fingerprint) return { outcome: 'stale' };
      this.store.put('conflict', key, { projectId: m.projectId, taskId: m.taskId, workerId: m.sender.id, code: String(m.payload.code).slice(0, 80),
        fingerprint: m.payload.fingerprint, evidence: { branch: String(m.payload.evidence?.branch || '').slice(0, 160), commit: /^[a-f0-9]{40,64}$/.test(m.payload.evidence?.commit) ? m.payload.evidence.commit : null } });
      return { outcome: 'applied' };
    }
    if (!this.central && m.type === 'task.verify') {
      if (m.sender.kind !== 'central') throw new Error('ownership_conflict');
      this.store.put('provider-verification', m.commandId, { commandId: m.commandId, task: m.payload.task, state: 'pending' });
      return { outcome: 'applied' };
    }
    if (this.central && m.type === 'task.verify.result') {
      const request = this.store.get('verification', m.payload.requestId);
      if (!request || request.workerId !== m.sender.id) throw new Error('ownership_conflict');
      const task = this.store.get('task-view', request.key);
      const source = this.store.list('registration').find((r) => r.workerId === task?.ownerWorkerId);
      if (!task || task.revision !== request.revision || task.executionId !== request.executionId || source?.presence?.state !== 'offline') {
        this.store.put('verification', m.payload.requestId, { ...request, state: 'obsolete' }); return { outcome: 'stale' };
      }
      if (m.payload.error) { this.store.put('verification', m.payload.requestId, { ...request, state: 'retry', retryAt: Date.now() + Math.max(60000, m.payload.retryAfterMs || 0) }); return { outcome: 'applied' }; }
      const route = this.route(task.projectId), result = m.payload.result;
      const handoff = this.handoffs.store.get('handoff', `${task.projectId}:${task.taskId}`);
      const payload = { expectedRevision: task.revision, target: request.target || task.target, manualBindingChange: Boolean(request.manualBindingChange), lostExecutionId: task.executionId, checks: result.checks, paused: Boolean(request.paused),
        handoff: handoff && result.resume ? { ...result.resume, handoffAvailable: true } : null, resume: result.resume, mergeProof: result.mergeProof };
      const outgoing = message('task.reassign', this.link.sender(), { kind: 'worker', id: route.dispatcherId }, 1, payload, { projectId: task.projectId, taskId: task.taskId, registrationId: route.dispatcherRegistrationId, dispatcherEpoch: route.epoch, commandId: crypto.randomUUID() });
      this.store.enqueue(`${this.link.base}/projects/${task.projectId}/dispatch/${route.dispatcherId}/central`, outgoing);
      this.store.put('verification', m.payload.requestId, { ...request, state: 'dispatched' });
      this.store.delete('redistribution-request', request.key);
      return { outcome: 'applied' };
    }
    if (this.central && m.type === 'handoff.snapshot') return this.handoffs.apply(m);
    if (!this.central && m.type === 'worker.pause') {
      if (m.sender.kind !== 'central' || !['active', 'paused'].includes(m.payload.desired)) throw new Error('Ungültiger Pausenbefehl.');
      const previous = this.store.get('worker-control-remote', m.registrationId);
      if (previous && m.revision <= previous.revision) return { outcome: 'stale' };
      this.store.put('worker-control-remote', m.registrationId, { revision: m.revision });
      this.capacity.pause(m.payload.desired === 'paused', m.payload.force);
      this.store.put('worker-control', 'pause', { ...this.store.get('worker-control', 'pause'), commandId: m.commandId });
      return { outcome: 'applied' };
    }
    if (this.central && m.type === 'worker.pause.result') {
      const previous = this.store.get('worker-pause-revision', m.sender.id);
      if (previous && m.revision <= previous.revision) return { outcome: 'stale' };
      this.store.put('worker-pause-revision', m.sender.id, { revision: m.revision });
      this.store.put('worker-pause', m.sender.id, { ...m.payload, ...(m.commandId ? { commandId: m.commandId } : {}) }); return { outcome: 'applied' };
    }
    if (m.type === 'project.dispatcher') {
      const r = m.payload;
      requireId(r.projectId); requireId(r.dispatcherId); requireId(r.dispatcherRegistrationId);
      if (this.central || r.securityVersion !== 2 || m.sender.kind !== 'central' || r.projectId !== m.projectId || !this.store.get('project', r.projectId) || !Number.isSafeInteger(r.epoch) || r.epoch < 1 || !Array.isArray(r.members)) throw new Error('Ungültige Dispatcher-Zuordnung.');
      for (const member of r.members) { requireId(member.workerId); requireId(member.registrationId); }
      const old = this.route(r.projectId);
      if (old && (old.epoch > r.epoch || old.epoch === r.epoch && (old.revision || 1) > (r.revision || 1))) return { outcome: 'stale' };
      if (old && old.epoch === r.epoch && (old.revision || 1) === (r.revision || 1) && fingerprint(old) !== fingerprint(r)) throw new Error('revision_conflict');
      if (old && old.dispatcherId !== r.dispatcherId) acceptTransferredRouting(this, old, r);
      this.store.put('project-routing', r.projectId, r);
      if (old && old.dispatcherId !== r.dispatcherId) finishTransferredRouting(this, r);
      for (const e of this.store.list('execution').filter((e) => e.projectId === r.projectId && e.origin === 'local')) this.reportLocal(e, this.store.get('worker-task', `${e.projectId}:${e.taskId}`));
      if (r.dispatcherId === this.self.workerId) for (const task of this.queue(r.projectId).tasks().filter((t) => t.state === 'completed')) this.publishState(task);
      return { outcome: 'applied' };
    }
    if (m.type === 'worker.availability' && !this.central) {
      const old = this.store.get('remote-availability', m.sender.id);
      if (!old || m.revision > old.revision) this.store.put('remote-availability', m.sender.id, { ...m.payload, workerId: m.sender.id, revision: m.revision });
      return { outcome: 'applied' };
    }
    if (m.type === 'worker.presence' && !this.central) {
      const old = this.store.get('remote-presence', m.sender.id);
      if (!old || m.revision > old.revision) this.store.put('remote-presence', m.sender.id, { state: m.payload.state, sessionId: m.sessionId, revision: m.revision });
      return { outcome: 'applied' };
    }
    if (m.type === 'sync.snapshot' && this.central && m.payload.scope === 'queue-task') {
      const route = this.route(m.projectId);
      if (!route || m.sender.id !== route.dispatcherId || m.registrationId !== route.dispatcherRegistrationId || m.dispatcherEpoch !== route.epoch || !Array.isArray(m.payload.records)) throw new Error('ownership_conflict');
      for (const record of m.payload.records) {
        if (record.projectId !== m.projectId) throw new Error('Projektkonflikt.');
        const key = `${record.projectId}:${record.taskId}`, old = this.store.get('task-view', key);
        if (!old || record.revision > old.revision) {
          if (old?.executionId && old.executionId !== record.executionId) this.store.put('closed-execution', old.executionId, { projectId: record.projectId, taskId: record.taskId });
          this.store.put('task-view', key, record);
          this.handoffs.promote(record);
          if (record.state === 'completed') this.handoffs.completed(record.projectId, record.taskId, record.completedAt);
        }
      }
      return { outcome: 'applied' };
    }
    if (m.type === 'execution.status' && this.central && m.payload.origin === 'local') {
      const key = `local:${m.sender.id}:${m.taskId}`, old = this.store.get('task-view', key);
      if (!old || m.revision > old.revision) {
        if (old?.executionId && old.executionId !== m.executionId) this.store.put('closed-execution', old.executionId, { projectId: m.projectId, taskId: m.taskId });
        const record = { projectId: m.projectId, taskId: m.taskId, executionId: m.executionId, ownerWorkerId: m.sender.id, state: m.payload.state, source: m.payload.source, origin: 'local', revision: m.revision };
        this.store.put('task-view', key, record); this.handoffs.promote(record);
      }
      return { outcome: 'applied' };
    }
    const route = this.route(m.projectId);
    if (!route) return null;
    if (!this.central && m.type === 'dependency.status') {
      const fromDispatcher = m.sender.kind === 'worker' && m.sender.id === route.dispatcherId;
      const localPeer = route.dispatcherId === this.self.workerId && m.payload.origin === 'local' && route.members.some((member) => member.workerId === m.sender.id && member.registrationId === m.registrationId);
      if (!fromDispatcher && !localPeer || m.payload.state === 'completed' && !m.payload.mergeProof?.verified) throw new Error('Ungültiger Abhängigkeitsbeleg.');
      if (localPeer && this.queue(m.projectId).get(m.taskId)) return { outcome: 'stale' };
      const key = `${m.projectId}:${m.taskId}`, old = this.store.get('dependency-view', key);
      if (old && old.ownerWorkerId !== m.sender.id && !fromDispatcher) throw new Error('ownership_conflict');
      if (old && (old.state === 'completed' && m.payload.state !== 'completed' || old.ownerWorkerId === m.sender.id && m.revision <= old.revision)) return { outcome: 'stale' };
      this.store.put('dependency-view', key, { projectId: m.projectId, taskId: m.taskId, state: m.payload.state, mergeProof: m.payload.mergeProof,
        ownerWorkerId: m.sender.id, revision: m.revision }); return { outcome: 'applied' };
    }

    if (!this.central && route.dispatcherId === this.self.workerId) {
      if (m.type === 'task.handoff') {
        const task = this.queue(m.projectId).get(m.taskId), target = m.payload.target;
        if (m.sender.kind !== 'central' || !task || !task.executionId || task.executionId !== m.executionId || !['assigned', 'active', 'handoff_pending', 'stopped'].includes(task.state)) throw new Error('Keine übergebbare aktuelle Ausführung.');
        if (!['pool', 'worker'].includes(target?.kind) || target.kind === 'worker' && !route.members.some((r) => r.workerId === target.workerId)) throw new Error('Ungültiges Übergabeziel.');
        if (task.target.kind === 'worker' && fingerprint(task.target) !== fingerprint(target) && !m.payload.changeBinding) throw new Error('Feste Bindung benötigt ausdrückliche Änderung.');
        if (task.transferIntent) throw new Error('Eine Übergabe ist bereits vorgemerkt.');
        const next = { ...task, transferIntent: { commandId: m.commandId, target, paused: m.payload.paused === true, changeBinding: m.payload.changeBinding === true }, revision: task.revision + 1 };
        this.store.put('queue-task', `${m.projectId}:${m.taskId}`, next);
        this.send('execution.handoff', { kind: 'worker', id: task.ownerWorkerId }, { commandId: m.commandId }, m.projectId,
          { taskId: task.taskId, executionId: task.executionId, commandId: m.commandId, revision: m.revision, topic: `${this.link.base}/workers/${task.ownerWorkerId}/inbox` });
        this.publishState(next); return { outcome: 'applied' };
      }
      if (m.type === 'task.pause' && m.sender.kind === 'central') {
        const task = this.queue(m.projectId).get(m.taskId);
        if (!task || !['active', 'paused'].includes(m.payload.desired)) throw new Error('Ungültige Aufgabenpause.');
        const key = `${m.projectId}:${m.taskId}`, old = this.store.get('task-pause-revision', key);
        if (old && m.revision <= old.revision) return { outcome: 'stale' };
        this.store.put('task-pause-revision', key, { revision: m.revision });
        const next = { ...task, paused: m.payload.desired === 'paused', revision: task.revision + 1 };
        this.store.put('queue-task', `${m.projectId}:${m.taskId}`, next);
        if (task.ownerWorkerId) this.send('task.pause', { kind: 'worker', id: task.ownerWorkerId }, m.payload, m.projectId,
          { taskId: task.taskId, executionId: task.executionId, commandId: m.commandId, revision: m.revision, topic: `${this.link.base}/workers/${task.ownerWorkerId}/inbox` });
        this.publishState(next); return { outcome: 'applied' };
      }
      if (m.type === 'task.result' && m.payload.action === 'offer_declined') {
        const outcome = this.queue(m.projectId).decline(m.taskId, m.sender.id, m.payload.offerId, m.payload.code, m.payload.retryAfterMs);
        this.publishState(this.queue(m.projectId).get(m.taskId)); return outcome;
      }
      if (m.type === 'task.reassign') {
        if (m.sender.kind !== 'central') throw new Error('ownership_conflict');
        const previous = this.queue(m.projectId).get(m.taskId);
        if (m.payload.queuedOnly) {
          if (!previous || previous.executionId || !['queued', 'offered'].includes(previous.state) || previous.revision !== m.payload.expectedRevision) throw new Error('revision_conflict');
          if (previous.target.kind === 'worker' && !m.payload.manualBindingChange) throw new Error('Feste Bindung benötigt ausdrückliche Änderung.');
          this.store.put('queue-task', `${m.projectId}:${m.taskId}`, { ...previous, target: m.payload.target, state: 'queued', offer: null, revision: previous.revision + 1 });
        } else if (m.payload.checks?.completed && m.payload.mergeProof?.verified && previous?.executionId === m.payload.lostExecutionId && previous.revision === m.payload.expectedRevision) {
          this.store.put('queue-task', `${m.projectId}:${m.taskId}`, { ...previous, state: 'completed', revision: previous.revision + 1, mergeProof: m.payload.mergeProof, completedAt: Date.now() });
        } else {
          const task = this.queue(m.projectId).reassign(m.taskId, m.payload);
          if (!task.resume && m.payload.resume) this.store.put('queue-task', `${m.projectId}:${m.taskId}`, { ...task, resume: m.payload.resume });
        }
        this.publishState(this.queue(m.projectId).get(m.taskId)); return { outcome: 'applied' };
      }
      if (m.type === 'sync.request') {
        const current = this.queue(m.projectId).get(m.taskId);
        const record = current?.ownerWorkerId === m.sender.id ? current : current ? { projectId: current.projectId, taskId: current.taskId, executionId: current.executionId, ownerWorkerId: current.ownerWorkerId, state: current.state } : null;
        this.send('sync.snapshot', m.sender, { scope: 'execution', requestedExecutionId: m.executionId, records: record ? [record] : [], complete: true }, m.projectId,
          { taskId: m.taskId, executionId: m.executionId, topic: `${this.link.base}/workers/${m.sender.id}/inbox` });
        return { outcome: 'applied' };
      }
      if (m.type === 'handoff.adopt') {
        const input = m.payload.task;
        if (m.sender.kind !== 'worker' || !route.members.some((r) => r.workerId === m.sender.id && r.registrationId === m.registrationId)
          || input?.taskId !== m.taskId || input.previousExecutionId !== m.executionId || input.queueClass !== 'handoff'
          || input.target?.kind !== 'pool' || !input.resume?.pushConfirmed || !/^[0-9a-f]{40,64}$/.test(input.resume.commit) || !input.resume.branch) throw new Error('Ungültige lokale Übergabe.');
        const task = this.queue(m.projectId).submit(input);
        this.publishState(task);
        this.send('task.result', m.sender, { outcome: 'accepted', action: 'released', executionId: m.executionId }, m.projectId,
          { taskId: m.taskId, executionId: m.executionId, topic: `${this.link.base}/workers/${m.sender.id}/inbox` });
        return { outcome: 'applied' };
      }
      if (m.type === 'task.submit') {
        if (m.sender.kind !== 'central') throw new Error('Nur zentral eingereichte Aufgaben gelangen in diese Queue.');
        const task = this.queue(m.projectId).submit(m.payload); this.publishState(task);
        this.send('task.queued', m.sender, { submissionId: task.submissionId, queueSequence: task.queueSequence, taskRevision: task.revision }, m.projectId,
          { taskId: task.taskId, revision: task.revision, topic: `${this.link.base}/central/inbox/${this.self.workerId}` });
        return { outcome: 'applied' };
      }
      if (m.type === 'task.accept') {
        if (m.sender.kind !== 'worker') throw new Error('ownership_conflict');
        const offered = this.queue(m.projectId).get(m.taskId);
        if (m.payload.localState !== 'prepared' || m.payload.checks?.jira !== true || m.payload.checks?.git !== true || !Number.isFinite(m.payload.checks?.checkedAt) || offered?.state === 'offered' && m.payload.availabilityId !== offered.offer.availabilityId) throw new Error('Ungültige Übernahmeprüfung.');
        const task = this.queue(m.projectId).accept({ ...m.payload, workerId: m.sender.id, dispatcherEpoch: m.dispatcherEpoch });
        this.send('task.commit', m.sender, { ...task, offerId: task.acceptedOfferId, taskRevision: task.revision }, m.projectId, { taskId: task.taskId, executionId: task.executionId, topic: `${this.link.base}/workers/${m.sender.id}/inbox` });
        this.publishState(task); return { outcome: 'applied' };
      }
      if (m.type === 'execution.status') {
        if (m.sender.kind !== 'worker') throw new Error('ownership_conflict');
        const result = this.queue(m.projectId).status({ ...m.payload, taskId: m.taskId, executionId: m.executionId, workerId: m.sender.id, revision: m.revision });
        if (result.outcome === 'applied') this.publishState(this.queue(m.projectId).get(m.taskId));
        return result;
      }
      if (m.type === 'handoff.release') {
        const task = this.queue(m.projectId).release(m.taskId, { executionId: m.executionId, workerId: m.sender.id, branch: m.payload.branch, commit: m.payload.publishedCommit, pushConfirmed: m.payload.pushConfirmed, paused: m.payload.paused, integrationBase: m.payload.integrationBase });
        this.publishState(task);
        this.send('task.result', m.sender, { outcome: 'accepted', action: 'released', executionId: m.executionId }, m.projectId, { taskId: m.taskId, executionId: m.executionId, topic: `${this.link.base}/workers/${m.sender.id}/inbox` });
        return { outcome: 'applied' };
      }
    }
    if (!this.central && m.type === 'execution.handoff') {
      const e = this.store.get('execution', m.executionId);
      if (m.sender.kind !== 'worker' || m.sender.id !== route.dispatcherId || !e || e.projectId !== m.projectId || e.taskId !== m.taskId || e.origin === 'local') throw new Error('ownership_conflict');
      if (e.superseded || ['completed', 'released'].includes(e.state)) return { outcome: 'stale' };
      this.store.put('execution', e.executionId, { ...e, transferRequested: m.commandId,
        ...(!this.active.has(e.executionId) && !originalProcessAlive(e) ? { state: 'handoff_pending' } : {}) });
      return { outcome: 'applied' };
    }
    if (!this.central && m.type === 'task.offer') {
      if (m.sender.kind !== 'worker' || m.sender.id !== route.dispatcherId) throw new Error('ownership_conflict');
      if (m.payload.projectId !== m.projectId || m.payload.taskId !== m.taskId || m.payload.offer?.workerId !== this.self.workerId) throw new Error('Ungültiges Angebot.');
      this.store.put('worker-offer', m.payload.offer.offerId, m.payload); return { outcome: 'applied' };
    }
    if (!this.central && m.type === 'sync.snapshot' && m.payload.scope === 'execution') {
      if (m.sender.kind !== 'worker' || m.sender.id !== route.dispatcherId || !m.payload.complete) throw new Error('ownership_conflict');
      const e = this.store.get('execution', m.executionId);
      if (!e) return { outcome: 'stale' };
      const current = m.payload.records[0];
      if (current?.executionId === e.executionId && current.ownerWorkerId === this.self.workerId) {
        if (current.state === 'completed') {
          this.adapter?.supersede?.(e.executionId);
          const h = this.store.get('local-handoff', `${e.projectId}:${e.taskId}`);
          if (h) this.store.put('local-handoff', `${e.projectId}:${e.taskId}`, { ...h, completedAt: current.completedAt || Date.now() });
        }
        this.store.put('worker-task', `${e.projectId}:${e.taskId}`, { ...current, activeExecutionId: e.executionId });
        this.store.put('execution', e.executionId, { ...e, reconciledOwner: this.self.workerId, ownershipSession: this.link.sessionId,
          state: current.state === 'completed' ? 'completed' : e.transferRequested && !originalProcessAlive(e) ? 'handoff_pending' : this.active.has(e.executionId) ? 'running' : originalProcessAlive(e) ? 'reconciliation_required' : 'accepted' });
      } else {
        this.store.put('execution', e.executionId, { ...e, state: 'stopped', superseded: true });
        this.adapter?.supersede?.(e.executionId);
      }
      for (const row of this.store.pending().filter((row) => row.message.executionId === e.executionId && row.message.dispatcherEpoch < route.epoch)) this.store.acknowledge(row.id);
      return { outcome: 'applied' };
    }
    if (!this.central && m.type === 'task.commit') {
      if (m.sender.kind !== 'worker' || m.sender.id !== route.dispatcherId) throw new Error('ownership_conflict');
      this.capacity.commit(m.executionId, m.payload);
      const execution = this.store.get('execution', m.executionId);
      if (execution?.state === 'accepted') this.store.put('execution', execution.executionId, { ...execution, ownershipSession: this.link.sessionId });
      return { outcome: 'applied' };
    }
    if (!this.central && m.type === 'task.pause') {
      const e = this.store.get('execution', m.executionId);
      if (!e || e.taskId !== m.taskId || m.sender.id !== route.dispatcherId) throw new Error('ownership_conflict');
      const previous = this.store.get('execution-pause-revision', e.executionId);
      if (previous && m.revision <= previous.revision) return { outcome: 'stale' };
      if (this.active.has(e.executionId)) throw new Error('Laufender Auftrag benötigt ausdrücklichen Stopp.');
      this.store.put('execution-pause-revision', e.executionId, { revision: m.revision });
      this.store.put('execution', e.executionId, { ...e, paused: m.payload.desired === 'paused' });
      return { outcome: 'applied' };
    }
    if (!this.central && m.type === 'task.result' && m.payload.action === 'released') {
      if (m.sender.kind !== 'worker' || m.sender.id !== route.dispatcherId) throw new Error('ownership_conflict');
      const e = this.store.get('execution', m.executionId);
      if (e && e.state !== 'released') {
        if (e.origin === 'local') this.state(e, 'released');
        else this.store.put('execution', e.executionId, { ...e, state: 'released' });
      }
      return { outcome: 'applied' };
    }
    return null;
  }
  start() {
    this.timer = setInterval(() => this.tick().catch(this.onError), 500); this.timer.unref(); return this;
  }
  async tick() {
    if (this.ticking || this.closing) return;
    this.ticking = true;
    try {
      this.sharedBudgets.transport(this.link);
      if (this.central) {
        if (Date.now() - (this.lastCleanup || 0) > 60000) { this.handoffs.cleanup(); this.lastCleanup = Date.now(); }
        await this.dispatcherTransfers?.tick();
        this.auditOffline();
        return;
      }
      for (const pending of this.store.list('provider-verification').filter((r) => r.state === 'pending')) {
        if (!this.adapter?.verify) continue;
        let result, error, retryAfterMs;
        try { result = await this.adapter.verify(pending.task); } catch (failure) { error = 'provider_check_pending'; retryAfterMs = failure.retryAfterMs; }
        this.store.transaction(() => {
          this.send('task.verify.result', { kind: 'central', id: this.link.connection.installationId }, { requestId: pending.commandId, result, error, retryAfterMs }, pending.task.projectId,
            { taskId: pending.task.taskId, topic: `${this.link.base}/central/inbox/${this.self.workerId}` });
          this.store.put('provider-verification', pending.commandId, { ...pending, state: 'replied' });
        });
      }
      if (this.adapter?.pollIssueChanges && !this.issuePoll && Date.now() - (this.lastIssuePoll || 0) >= 30000) {
        this.lastIssuePoll = Date.now();
        this.issuePoll = Promise.resolve().then(() => this.adapter.pollIssueChanges()).catch(this.onError).finally(() => { this.issuePoll = null; });
      }
      const pause = this.store.get('worker-control', 'pause');
      const configuredSlots = this.store.get('worker-settings', 'capacity')?.slots;
      if (configuredSlots) this.capacity.slots = configuredSlots;
      if (pause?.paused && !this.wasPaused) for (const executionId of this.active.keys()) {
        const e = this.store.get('execution', executionId), snapshot = this.adapter?.snapshot?.(executionId);
        if (e && snapshot) this.snapshot(e, snapshot);
      }
      this.wasPaused = Boolean(pause?.paused);
      if (pause?.paused && pause.force) for (const executionId of this.active.keys()) {
        const e = this.store.get('execution', executionId);
        this.adapter?.stop(executionId, { localOnly: e?.origin === 'local' && !this.link.connection });
      }
      for (const executionId of this.active.keys()) if (this.store.get('execution', executionId)?.transferRequested) this.adapter?.stop(executionId);
      for (const e of this.store.list('execution').filter((e) => e.state === 'handoff_pending' && !e.superseded && !e.releaseSent && !this.active.has(e.executionId) && (e.publishRetryAt || 0) <= Date.now())) {
        if (!this.adapter?.retryPublication || [...this.active.keys()].some((id) => { const active = this.store.get('execution', id); return active?.projectId === e.projectId && active.agent === e.agent; })) continue;
        const task = this.store.get('worker-task', `${e.projectId}:${e.taskId}`);
        try {
          const saved = await this.adapter.retryPublication(task, e);
          if (saved.handoff) this.snapshot(e, saved.handoff);
          if (saved.mergeProof?.verified) { this.state(e, 'completed', saved); continue; }
          this.store.put('execution', e.executionId, { ...e, ...saved, publishRetryAt: Date.now() + 30000 });
          if ((e.forcePaused || e.transferRequested) && this.canRelease(e)) this.releaseExecution({ ...e, ...saved }, task);
          else this.state(e, 'stopped', saved);
        } catch (error) { this.store.put('execution', e.executionId, { ...e, publishRetryAt: Date.now() + Math.max(30000, error.retryAfterMs || 0) }); }
      }
      for (const executionId of this.active.keys()) {
        const e = this.store.get('execution', executionId);
        if (!e) continue;
        const due = this.store.get('handoff-timer', executionId) || { snapshot: 0, checkpoint: Date.now() };
        if (Date.now() - due.snapshot >= 60000) {
          due.snapshot = Date.now();
          try { const snapshot = this.adapter.snapshot?.(executionId); if (snapshot) this.snapshot(e, snapshot); } catch (error) { this.onError(error); }
        }
        if (Date.now() - due.checkpoint >= (this.adapter.checkpointInterval?.(executionId) || 15 * 60000)) {
          due.checkpoint = Date.now(); try { this.adapter.checkpoint?.(executionId); } catch (error) { due.checkpoint = Date.now() - (this.adapter.checkpointInterval?.(executionId) || 15 * 60000) + Math.max(error.sharedBudget ? 1000 : 30000, error.retryAfterMs || 0); this.onError(error); }
        }
        this.store.put('handoff-timer', executionId, due);
      }
      await this.localTick();
      if (this.closing) return;
      if (this.link.online) {
        const pause = this.store.get('worker-control', 'pause') || {};
        const pendingTransfers = this.capacity.busy().filter((e) => ['handoff_pending', 'reconciliation_required'].includes(e.state)).map((e) => e.executionId);
        const control = { desired: pause.paused ? 'paused' : 'active', effective: pause.paused ? 'paused' : 'active',
          readyToStop: Boolean(pause.paused) && !this.active.size && !this.capacity.busy().some((e) => ['running', 'starting', 'stopping', 'handoff_pending', 'reconciliation_required'].includes(e.state)), pendingTransfers };
        const controlHash = fingerprint({ ...control, commandId: pause.commandId || null, sessionId: this.link.sessionId });
        if (this.lastControlHash !== controlHash) {
          const m = message('worker.pause.result', this.link.sender(), this.link.recipient(), this.link.nextRevision('worker-control'), control,
            { ...this.link.context(), ...(pause.commandId ? { commandId: pause.commandId } : {}) });
          this.store.enqueueSnapshot(`${this.link.base}/central/inbox/${this.self.workerId}`, m); this.lastControlHash = controlHash;
        }
        if (Date.now() - (this.lastProviderReport || 0) >= 60000) {
          const records = this.store.list('provider-budget').filter((r) => ['git', 'jira'].includes(r.provider)).map((r) => ({ key: r.key, provider: r.provider, day: r.day, calls: r.provider === 'git' ? r.observedCalls || 0 : r.calls || 0 }));
          if (records.length) {
            const m = message('provider.usage', this.link.sender(), this.link.recipient(), this.link.nextRevision('provider-usage'), { records }, this.link.context());
            this.store.enqueueSnapshot(`${this.link.base}/central/inbox/${this.self.workerId}`, m);
          }
          this.lastProviderReport = Date.now();
        }
        if (this.reportedSession !== this.link.sessionId) {
          for (const e of this.store.list('execution').filter((e) => e.origin === 'local' && this.store.get('local-task', `${e.projectId}:${e.taskId}`)?.activeExecutionId === e.executionId)) this.reportLocal(e, this.store.get('worker-task', `${e.projectId}:${e.taskId}`));
          this.reportedSession = this.link.sessionId;
        }
        if (Date.now() - (this.lastAvailability || 0) > 10000) {
          const projects = this.adapter?.projects?.() || this.store.list('project-binding').map((b) => b.projectId);
          const payload = { availabilityId: crypto.randomUUID(), freeSlots: this.adapter ? this.capacity.free() : 0, paused: !this.capacity.freeToStart(), projects, agents: this.adapter?.agents() || [], validUntil: new Date(Date.now() + 30000).toISOString(), webUrl: this.advertisedUrl() };
          const m = message('worker.availability', this.link.sender(), this.link.recipient(), this.link.nextRevision('availability'), payload, this.link.context());
          await this.link.client.publishAsync(`${this.link.base}/workers/${this.self.workerId}/availability`, JSON.stringify(m), { qos: 1, retain: true, properties: { messageExpiryInterval: 30 } });
          this.lastAvailability = Date.now();
        }
        for (const route of this.routes().filter((r) => r.dispatcherId === this.self.workerId)) {
          for (const member of route.members) {
            const availability = this.store.get('remote-availability', member.workerId);
            if (!availability || this.store.get('remote-presence', member.workerId)?.state !== 'online') continue;
            const offered = this.queue(route.projectId).offer(member.workerId, availability);
            if (offered) {
              this.send('task.offer', { kind: 'worker', id: member.workerId }, offered, route.projectId, { taskId: offered.taskId, topic: `${this.link.base}/workers/${member.workerId}/inbox` });
              this.publishState(offered);
            }
          }
        }
        if (this.adapter) for (const offer of this.store.list('worker-offer')) {
          if (offer.offer.validUntil <= Date.now()) { this.store.delete('worker-offer', offer.offer.offerId); continue; }
          if (!this.capacity.free()) { this.declineOffer(offer, 'no_capacity', 1000); continue; }
          const agent = this.adapter.select(offer, this.capacity.busy());
          if (!agent) { this.declineOffer(offer, 'no_capacity', 1000); continue; }
          try {
            await this.adapter.check(offer);
            this.clearConflict(offer);
            if (!this.link.online || this.closing) continue;
            const prepared = this.capacity.prepare(offer, agent, (execution) => {
              const route = this.route(offer.projectId);
              const outgoing = message('task.accept', this.link.sender(), { kind: 'worker', id: route.dispatcherId }, 1,
                { taskId: offer.taskId, executionId: execution.executionId, offerId: offer.offer.offerId, availabilityId: offer.offer.availabilityId, localState: 'prepared', checks: { jira: true, git: true, checkedAt: Date.now() } }, { ...this.link.context(), projectId: offer.projectId, taskId: offer.taskId, executionId: execution.executionId, dispatcherEpoch: route.epoch });
              return { topic: `${this.link.base}/projects/${offer.projectId}/dispatch/${route.dispatcherId}/inbox/${this.self.workerId}`, message: outgoing };
            });
            this.store.put('worker-task', `${offer.projectId}:${offer.taskId}`, { ...offer, activeExecutionId: prepared.executionId });
            this.store.delete('worker-offer', offer.offer.offerId);
            this.lastAvailability = 0;
          } catch (error) {
            const code = /no_capacity/.test(error.message) ? 'no_capacity' : /ownership_conflict/.test(error.message) ? 'ownership_conflict' : /needs_reconciliation/.test(error.message) ? 'needs_reconciliation' : 'provider_unavailable';
            this.store.transaction(() => {
              this.toDispatcher('task.result', offer, { action: 'offer_declined', offerId: offer.offer.offerId, code, retryAfterMs: error.retryAfterMs || 30000 }, { taskId: offer.taskId });
              this.store.delete('worker-offer', offer.offer.offerId);
              if (['ownership_conflict', 'needs_reconciliation'].includes(code)) {
                this.recordConflict(offer, code, error.evidence);
              }
            });
          }
        }
      }
      if (this.adapter && this.capacity.freeToStart()) for (const e of this.store.list('execution').filter((e) => e.state === 'accepted')) {
        if (e.paused || this.active.size >= this.capacity.slots || [...this.active.keys()].some((id) => this.store.get('execution', id)?.agent === e.agent)) continue;
        if (e.origin !== 'local' && this.store.get('dispatcher-barrier', e.projectId)) continue;
        if (e.origin !== 'local' && (!this.link.online || e.ownershipSession !== this.link.sessionId)) continue;
        if (this.active.has(e.executionId)) continue;
        const task = this.store.get('worker-task', `${e.projectId}:${e.taskId}`);
        if (task) this.startExecution(e, task);
      }
      await this.link.flush();
    } finally { this.ticking = false; }
  }
  state(execution, state, details = {}) {
    return this.store.transaction(() => {
      const { handoff: _handoff, ...metadata } = details;
      const old = this.store.get('execution', execution.executionId), next = { ...old, state, revision: old.revision + 1, ...metadata };
      this.store.put('execution', next.executionId, next);
      if (state === 'completed') {
        const key = `${next.projectId}:${next.taskId}`, h = this.store.get('local-handoff', key);
        if (h) this.store.put('local-handoff', key, { ...h, completedAt: Date.now() });
      }
      const task = this.store.get('worker-task', `${next.projectId}:${next.taskId}`);
      if (next.origin === 'local') {
        const local = this.store.get('local-task', `${next.projectId}:${next.taskId}`);
        const revision = (local?.revision || 0) + 1;
        this.store.put('task-view', `local:${next.taskId}`, { projectId: next.projectId, taskId: next.taskId, executionId: next.executionId, state, ownerWorkerId: this.self.workerId, origin: 'local', revision, paused: Boolean(local?.paused || next.paused) });
        if (local) this.store.put('local-task', `${next.projectId}:${next.taskId}`, { ...local, state, revision });
        this.reportLocal(next, task);
      } else this.toDispatcher('execution.status', task, { state, ...(next.integrationBase ? { integrationBase: next.integrationBase } : {}), ...(details.mergeProof ? { mergeProof: details.mergeProof } : {}) }, { taskId: next.taskId, executionId: next.executionId, revision: next.revision });
      return next;
    });
  }
  recordConflict(task, code, evidence) {
    const conflict = { code, evidence: evidence || { branch: task.resume?.branch || task.input?.id || task.taskId } };
    conflict.fingerprint = fingerprint({ projectId: task.projectId, taskId: task.taskId, ...conflict });
    this.store.put('conflict', `${task.projectId}:${task.taskId}`, { ...conflict, projectId: task.projectId, taskId: task.taskId });
    if (this.link.connection?.installationId) this.send('conflict.notice', { kind: 'central', id: this.link.connection.installationId }, conflict, task.projectId,
      { taskId: task.taskId, topic: `${this.link.base}/central/inbox/${this.self.workerId}` });
  }
  clearConflict(task) {
    const key = `${task.projectId}:${task.taskId}`, conflict = this.store.get('conflict', key);
    if (!conflict) return;
    this.store.delete('conflict', key);
    if (this.link.connection?.installationId) this.send('conflict.clear', { kind: 'central', id: this.link.connection.installationId }, { fingerprint: conflict.fingerprint }, task.projectId,
      { taskId: task.taskId, topic: `${this.link.base}/central/inbox/${this.self.workerId}` });
  }
  declineOffer(offer, code, retryAfterMs) {
    this.store.transaction(() => {
      this.toDispatcher('task.result', offer, { action: 'offer_declined', offerId: offer.offer.offerId, code, retryAfterMs }, { taskId: offer.taskId });
      this.store.delete('worker-offer', offer.offer.offerId);
    });
    this.lastAvailability = 0;
  }
  startExecution(e, task) {
    const promise = (async () => {
      try {
        const checked = await this.adapter.check(task, e);
        if (checked?.mergeProof?.verified) { this.state(e, 'completed', { mergeProof: checked.mergeProof }); return; }
        if (this.closing || !this.capacity.freeToStart() || e.origin !== 'local' && (!this.link.online || this.store.get('dispatcher-barrier', e.projectId)) || this.store.get('execution', e.executionId)?.state !== 'accepted') return;
        this.state(e, 'starting');
        const run = await this.adapter.start(task, e, (pid, metadata = {}) => {
          const running = this.state(e, 'running', { pid, processIdentity: processIdentity(pid), ...metadata });
          const snapshot = this.adapter.snapshot?.(e.executionId); if (snapshot) this.snapshot(running, snapshot);
        }, () => !this.closing && (e.origin === 'local' || this.link.online && !this.store.get('dispatcher-barrier', e.projectId)) && this.capacity.freeToStart() && this.store.get('execution', e.executionId)?.state === 'starting');
        const authoritative = this.store.get('execution', e.executionId);
        if (authoritative?.superseded || ['completed', 'released'].includes(authoritative?.state)) return;
        if (run.handoff) this.snapshot(e, run.handoff);
        this.state(e, run.mergeProof?.verified ? 'completed' : 'stopped', { ...run, forcePaused: Boolean(this.store.get('worker-control', 'pause')?.force) });
        if (!run.mergeProof?.verified && (this.store.get('worker-control', 'pause')?.force || this.store.get('execution', e.executionId)?.transferRequested) && this.canRelease(e) && run.publishedCommit) {
          this.releaseExecution({ ...this.store.get('execution', e.executionId), ...run }, task);
        }
      } catch (error) {
        const current = this.store.get('execution', e.executionId);
        if (!current || current.superseded || ['completed', 'released'].includes(current.state)) return;
        this.state(e, error.code === 'WORKER_PAUSED' ? e.origin !== 'local' && !this.link.online ? 'reconciliation_required' : 'accepted' : ['running', 'starting'].includes(current.state) ? 'handoff_pending' : 'start_failed', { forcePaused: Boolean(this.store.get('worker-control', 'pause')?.force) });
      }
    })().finally(() => { this.active.delete(e.executionId); this.lastAvailability = 0; });
    this.active.set(e.executionId, promise);
  }
  async close() {
    this.closing = true; clearInterval(this.timer);
    while (this.ticking) await new Promise((resolve) => setTimeout(resolve, 25));
    await Promise.allSettled([...this.active.values(), ...(this.issuePoll ? [this.issuePoll] : [])]);
  }
  auditOffline(now = Date.now()) {
    if (!this.link.online) return;
    for (const task of this.store.list('task-view').filter((t) => t.origin !== 'local' && t.executionId && t.state !== 'completed' && !t.paused)) {
      const key = `${task.projectId}:${task.taskId}`, manual = this.store.get('redistribution-request', key), transfer = task.transferIntent;
      if (task.target?.kind !== 'pool' && !manual?.manualBindingChange && !transfer?.changeBinding) continue;
      const source = this.store.list('registration').find((r) => r.workerId === task.ownerWorkerId);
      if (source?.presence?.state !== 'offline' || !manual && now - Date.parse(source.presence.observedAt) < 15 * 60000) continue;
      const previous = this.store.list('verification').filter((r) => r.key === key && r.executionId === task.executionId);
      if (previous.some((r) => ['pending', 'dispatched'].includes(r.state) || r.state === 'retry' && r.retryAt > now)) continue;
      const route = this.route(task.projectId);
      const worker = this.store.list('registration').find((r) => r.state === 'active' && r.presence?.state === 'online' && r.workerId !== task.ownerWorkerId && route?.members.some((m) => m.workerId === r.workerId) && r.availability?.projects?.includes(task.projectId));
      if (!worker) continue;
      const commandId = crypto.randomUUID();
      this.store.transaction(() => {
        this.store.put('verification', commandId, { key, workerId: worker.workerId, projectId: task.projectId, executionId: task.executionId, revision: task.revision, state: 'pending', target: manual?.target || transfer?.target, paused: Boolean(transfer?.paused), manualBindingChange: Boolean(manual?.manualBindingChange || transfer?.changeBinding) });
        const m = message('task.verify', this.link.sender(), { kind: 'worker', id: worker.workerId }, 1, { task: { ...task, integrationBase: task.integrationBase || this.store.get('handoff', `${task.projectId}:${task.taskId}`)?.payload.integrationBase } }, { registrationId: worker.registrationId, projectId: task.projectId, taskId: task.taskId, commandId });
        this.store.enqueue(`${this.link.base}/workers/${worker.workerId}/inbox`, m);
      });
    }
  }
  requestHandoff(projectId, taskId, target, { paused = false, changeBinding = false, requestId = crypto.randomUUID() } = {}) {
    requireId(projectId); requireId(taskId); requireId(requestId);
    const task = this.store.get('task-view', `${projectId}:${taskId}`), route = this.route(projectId);
    if (!this.central || !route || !task?.executionId || task.state === 'completed') throw new Error('Zentrale mit aktueller Projektausführung erforderlich.');
    if (typeof paused !== 'boolean' || typeof changeBinding !== 'boolean' || !['pool', 'worker'].includes(target?.kind)
      || target.kind === 'worker' && !route.members.some((r) => r.workerId === target.workerId)) throw new Error('Ungültiges Übergabeziel.');
    if (task.target.kind === 'worker' && fingerprint(task.target) !== fingerprint(target) && !changeBinding) throw new Error('Feste Bindung benötigt ausdrückliche Änderung.');
    return this.store.receive(`handoff-request:${requestId}`, fingerprint({ projectId, taskId, target, paused, changeBinding }), () => {
      const outgoing = message('task.handoff', this.link.sender(), { kind: 'worker', id: route.dispatcherId }, 1, { target, paused, changeBinding },
        { projectId, taskId, executionId: task.executionId, commandId: requestId, registrationId: route.dispatcherRegistrationId, dispatcherEpoch: route.epoch });
      this.store.enqueue(`${this.link.base}/projects/${projectId}/dispatch/${route.dispatcherId}/central`, outgoing);
      return { commandId: requestId, state: 'handoff_requested' };
    }).result;
  }
  requestRedistribution(projectId, taskId, target, manualBindingChange = false) {
    const key = `${requireId(projectId)}:${requireId(taskId)}`, task = this.store.get('task-view', key), route = this.route(projectId);
    if (!task || task.state === 'completed') throw new Error('Kein offener Auftrag.');
    if (task.target.kind === 'worker' && !manualBindingChange) throw new Error('Feste Bindung benötigt ausdrückliche Änderung.');
    if (!['pool', 'worker'].includes(target?.kind) || target.kind === 'worker' && !route.members.some((m) => m.workerId === target.workerId)) throw new Error('Zielworker ist dem Projekt nicht zugeordnet.');
    if (!task.executionId && ['queued', 'offered'].includes(task.state)) {
      const m = message('task.reassign', this.link.sender(), { kind: 'worker', id: route.dispatcherId }, 1,
        { queuedOnly: true, expectedRevision: task.revision, target, manualBindingChange }, { projectId, taskId, registrationId: route.dispatcherRegistrationId, dispatcherEpoch: route.epoch, commandId: crypto.randomUUID() });
      this.store.enqueue(`${this.link.base}/projects/${projectId}/dispatch/${route.dispatcherId}/central`, m); return;
    }
    const source = this.store.list('registration').find((r) => r.workerId === task.ownerWorkerId);
    if (source?.presence?.state !== 'offline') throw new Error('Erreichbare Quelle über gesichertes Handoff übergeben.');
    this.store.put('redistribution-request', key, { target, manualBindingChange, requestedAt: Date.now() });
    this.auditOffline();
  }
  disconnected() {
    this.sharedBudgets.transport(this.link);
    if (this.central) return;
    for (const e of this.store.list('execution')) if (e.origin !== 'local' && ['prepared', 'accepted'].includes(e.state)) this.store.put('execution', e.executionId, { ...e, previousState: e.state, state: 'reconciliation_required' });
  }
  reconcile() {
    if (this.central) return;
    for (const e of this.store.list('execution').filter((e) => e.origin !== 'local' && !['completed', 'released', 'start_failed'].includes(e.state))) {
      if (!this.route(e.projectId)) continue;
      this.toDispatcher('sync.request', e, { knownRevisions: {}, executionIds: [e.executionId], sessionId: this.link.sessionId }, { taskId: e.taskId, executionId: e.executionId });
    }
  }
  reportLocal(e, task) {
    if (!this.link.connection?.installationId) return;
    const local = this.store.get('local-task', `${e.projectId}:${e.taskId}`);
    if (local?.activeExecutionId !== e.executionId) return;
    this.send('execution.status', { kind: 'central', id: this.link.connection.installationId }, { origin: 'local', state: e.state, source: task?.source || null, mergeProof: e.mergeProof || null }, e.projectId,
      { topic: `${this.link.base}/central/inbox/${this.self.workerId}`, taskId: e.taskId, executionId: e.executionId, revision: local.revision || e.revision });
    if (this.route(e.projectId)?.members.some((member) => member.workerId === this.self.workerId)) this.toDispatcher('dependency.status', task || e, { origin: 'local', state: e.state, mergeProof: e.mergeProof || null },
      { taskId: e.taskId, executionId: e.executionId, revision: local.revision || e.revision });
  }
  snapshot(e, payload) {
    const key = `${e.projectId}:${e.taskId}`, cycle = this.store.get('handoff-cycle', key);
    if (cycle?.deleted) return;
    payload = { ...payload, handoffCycle: cycle?.cycle || 1 };
    const hash = fingerprint(payload), current = this.store.get('local-handoff', key);
    if (current?.executionId === e.executionId && current?.hash === hash) return;
    this.store.transaction(() => {
      const revision = (current?.revision || 0) + 1;
      this.store.put('local-handoff', key, { projectId: e.projectId, taskId: e.taskId, executionId: e.executionId, hash, revision, payload });
      if (!this.link.connection?.installationId) return;
      const m = message('handoff.snapshot', this.link.sender(), { kind: 'central', id: this.link.connection.installationId }, revision, payload,
        { ...this.link.context(), projectId: e.projectId, taskId: e.taskId, executionId: e.executionId });
      this.store.enqueueSnapshot(`${this.link.base}/handoffs/${e.projectId}/${e.taskId}/${this.self.workerId}`, m);
    });
  }
  canRelease(e) {
    return e.origin !== 'local' || Boolean(this.link.connection && this.route(e.projectId)?.members.some((m) => m.workerId === this.self.workerId));
  }
  releaseExecution(e, task) {
    this.store.transaction(() => {
      this.state(e, 'handoff_pending', { publishedCommit: e.publishedCommit, branch: e.branch, releaseSent: true });
      if (!/^[0-9a-f]{40,64}$/.test(e.publishedCommit || '') || !e.branch || !this.canRelease(e)) throw new Error('Gesicherte Übergabe und Projekt-Dispatcher erforderlich.');
      if (e.origin === 'local') {
        const local = this.store.get('local-task', `${e.projectId}:${e.taskId}`);
        const input = { taskId: local.taskId, submissionId: local.submissionId, input: local.input, dependencies: local.dependencies.filter((id) => !this.store.list('execution').some((e) => e.projectId === local.projectId && e.taskId === id && e.state === 'completed')),
          ...(local.source ? { source: local.source } : {}), ...(local.agentPreference ? { agentPreference: local.agentPreference } : {}),
          ...(e.integrationBase ? { integrationBase: e.integrationBase } : {}), target: { kind: 'pool' }, queueClass: 'handoff', previousExecutionId: e.executionId,
          resume: { branch: e.branch, commit: e.publishedCommit, pushConfirmed: true, possibleLocalLoss: false } };
        this.toDispatcher('handoff.adopt', task, { task: input }, { taskId: e.taskId, executionId: e.executionId });
      } else this.toDispatcher('handoff.release', task, { publishedCommit: e.publishedCommit, branch: e.branch, pushConfirmed: true, paused: false, ...(e.integrationBase ? { integrationBase: e.integrationBase } : {}) }, { taskId: e.taskId, executionId: e.executionId });
    });
  }
  async localTick() {
    for (const h of this.store.list('local-handoff')) if (h.completedAt && Date.now() - h.completedAt >= 14 * 86400000) this.store.delete('local-handoff', `${h.projectId}:${h.taskId}`);
    if (!this.adapter || !this.capacity.freeToStart()) return;
    for (const e of this.store.list('execution').filter((e) => e.origin === 'local' && !e.releaseSent && e.state === 'reconciliation_required' && !originalProcessAlive(e))) {
      this.store.put('execution', e.executionId, { ...e, state: 'accepted', reconciledOwner: this.self.workerId });
    }
    for (const task of this.store.list('local-task').filter((t) => t.state === 'stopped')) {
      const e = task.activeExecutionId ? this.store.get('execution', task.activeExecutionId) : null;
      if (e?.forcePaused && (e.localCommit || e.publishedCommit)) {
        this.store.put('local-task', `${task.projectId}:${task.taskId}`, { ...task, state: 'queued', previousExecutionId: e.executionId, resume: { branch: e.branch, commit: e.localCommit || e.publishedCommit, localOnly: Boolean(e.localCommit), pushConfirmed: !e.localCommit } });
        this.store.put('execution', e.executionId, { ...e, forcePaused: false });
      }
    }
    const pending = this.store.list('local-task').filter((t) => t.state === 'queued' && !t.paused && (t.nextAttemptAt || 0) <= Date.now()).sort((a, b) => a.queueSequence - b.queueSequence);
    for (const task of pending) {
      if (!this.capacity.free()) break;
      if (!(task.dependencies || []).every((id) => (this.store.list('execution').some((e) => e.projectId === task.projectId && e.taskId === id && e.state === 'completed') || this.store.get('dependency-view', `${task.projectId}:${id}`)?.mergeProof?.verified))) continue;
      const agent = this.adapter.select(task, this.capacity.busy()); if (!agent) continue;
      try {
        await this.adapter.check(task);
        this.clearConflict(task);
        this.store.transaction(() => {
          const e = this.capacity.prepare({ ...task, origin: 'local' }, agent);
          this.store.put('worker-task', `${task.projectId}:${task.taskId}`, { ...task, activeExecutionId: e.executionId });
          this.store.put('local-task', `${task.projectId}:${task.taskId}`, { ...task, state: 'accepted', activeExecutionId: e.executionId });
          this.store.put('execution', e.executionId, { ...e, state: 'accepted' });
        });
        this.lastAvailability = 0;
      } catch (error) {
        const code = /ownership_conflict/.test(error.message) ? 'ownership_conflict' : /needs_reconciliation/.test(error.message) ? 'needs_reconciliation' : 'provider_unavailable';
        this.store.transaction(() => {
          const current = this.store.get('local-task', `${task.projectId}:${task.taskId}`);
          this.store.put('local-task', `${task.projectId}:${task.taskId}`, { ...current, state: ['ownership_conflict', 'needs_reconciliation'].includes(code) ? 'reconciliation_required' : 'queued', lastError: code, nextAttemptAt: Date.now() + Math.max(error.sharedBudget || error.providerBudget ? 500 : 30000, error.retryAfterMs || 0) });
          if (code !== 'provider_unavailable') this.recordConflict(task, code, error.evidence);
        });
      }
    }
  }
}
