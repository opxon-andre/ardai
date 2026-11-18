import crypto from 'node:crypto';
import { requireId, fingerprint } from './protocol.mjs';

const taskKey = (projectId, taskId) => `${projectId}:${taskId}`;
// One durable dispatcher owns each project queue. No MQTT/PUBACK is a claim.
export class ProjectQueue {
  constructor(store, projectId, epoch) {
    requireId(projectId);
    if (!Number.isSafeInteger(epoch) || epoch < 1) throw new Error('Ungültige Dispatcher-Epoche.');
    this.store = store; this.projectId = projectId; this.epoch = epoch;
  }
  writable() { const control = this.store.get('dispatcher-control', this.projectId); if (control && control.state !== 'active') throw new Error('dispatcher_frozen'); }
  get(taskId) { return this.store.get('queue-task', taskKey(this.projectId, taskId)); }
  tasks() { return this.store.list('queue-task').filter((t) => t.projectId === this.projectId); }
  submit(input) {
    this.writable();
    requireId(input.taskId); requireId(input.submissionId);
    if (!['pool', 'worker'].includes(input.target?.kind) || !['normal', 'handoff'].includes(input.queueClass) || !Array.isArray(input.dependencies)) throw new Error('Ungültiger Auftrag.');
    if (input.target.kind === 'worker') requireId(input.target.workerId);
    for (const dependency of input.dependencies) { requireId(dependency); if (dependency === input.taskId) throw new Error('Zyklische Abhängigkeit.'); }
    if (input.queueClass === 'handoff' && !input.resume?.pushConfirmed) throw new Error('Handoff ist noch nicht gesichert freigegeben.');
    const hash = fingerprint(input);
    return this.store.transaction(() => {
      const previous = this.tasks().find((t) => t.submissionId === input.submissionId || t.taskId === input.taskId);
      if (previous) { if (previous.submissionHash !== hash) throw new Error('submission_conflict'); return previous; }
      const sourceKey = input.source?.provider && input.source?.issueId ? fingerprint({ provider: input.source.provider, siteId: input.source.siteId || '', issueId: input.source.issueId }) : null;
      if (sourceKey && this.tasks().some((t) => t.sourceKey === sourceKey && t.state !== 'completed')) throw new Error('source_conflict');
      if (this.store.get('dependency-view', taskKey(this.projectId, input.taskId))?.state === 'completed') throw new Error('source_conflict');
      const sequence = (this.store.get('queue-sequence', this.projectId)?.value || 0) + 1;
      this.store.put('queue-sequence', this.projectId, { value: sequence });
      const task = { ...structuredClone(input), projectId: this.projectId, dispatcherEpoch: this.epoch, sourceKey, submissionHash: hash, queueSequence: sequence, revision: 1, state: 'queued', ownerWorkerId: null, executionId: null, offer: null };
      this.store.put('queue-task', taskKey(this.projectId, task.taskId), task);
      return task;
    });
  }
  offer(workerId, availability, suitable = () => true, now = Date.now()) {
    requireId(workerId);
    const control = this.store.get('dispatcher-control', this.projectId);
    if (control && control.state !== 'active' || this.store.get('dispatcher-barrier', this.projectId)) return null;
    requireId(availability.availabilityId);
    if (!Number.isInteger(availability.freeSlots) || availability.freeSlots < 0 || typeof availability.paused !== 'boolean' || !Array.isArray(availability.projects) || !Number.isFinite(Date.parse(availability.validUntil))) throw new Error('Ungültige Kapazitätsmeldung.');
    if (availability.paused || availability.freeSlots < 1 || Date.parse(availability.validUntil) <= now || !availability.projects.includes(this.projectId)) return null;
    return this.store.transaction(() => {
      const tasks = this.tasks();
      for (const task of tasks) {
        if (task.state === 'offered' && task.offer.validUntil <= now) {
          Object.assign(task, { state: 'queued', offer: null, revision: task.revision + 1 });
          this.store.put('queue-task', taskKey(this.projectId, task.taskId), task);
        }
      }
      const candidate = tasks.filter((t) => t.state === 'queued' && !t.paused && (t.target.kind === 'pool' || t.target.workerId === workerId)
        && (t.cooldowns?.[workerId] || 0) <= now && t.dependencies.every((id) => tasks.some((other) => other.taskId === id && other.state === 'completed') || this.store.get('dependency-view', taskKey(this.projectId, id))?.mergeProof?.verified) && suitable(t, availability))
        .sort((a, b) => (a.queueClass === 'handoff' ? 0 : 1) - (b.queueClass === 'handoff' ? 0 : 1) || a.queueSequence - b.queueSequence)[0];
      if (!candidate) return null;
      const offer = { offerId: crypto.randomUUID(), workerId, availabilityId: availability.availabilityId, validUntil: now + 30000 };
      const next = { ...candidate, state: 'offered', offer, revision: candidate.revision + 1 };
      this.store.put('queue-task', taskKey(this.projectId, next.taskId), next);
      return next;
    });
  }
  accept({ taskId, workerId, executionId, offerId, dispatcherEpoch }, now = Date.now()) {
    this.writable();
    requireId(workerId); requireId(executionId);
    return this.store.transaction(() => {
      const task = this.get(taskId);
      if (!task || dispatcherEpoch !== this.epoch || task.dispatcherEpoch !== this.epoch) throw new Error('needs_reconciliation');
      if (task.executionId === executionId && task.ownerWorkerId === workerId) return task;
      if (task.state !== 'offered' || task.offer.offerId !== offerId || task.offer.workerId !== workerId || task.offer.validUntil <= now || task.paused) throw new Error('offer_rejected');
      const next = { ...task, acceptedOfferId: offerId, state: 'assigned', ownerWorkerId: workerId, executionId, revision: task.revision + 1, offer: null, executionRevision: 0 };
      this.store.put('queue-task', taskKey(this.projectId, taskId), next);
      return next;
    });
  }
  decline(taskId, workerId, offerId, code, retryAfterMs = 30000) {
    this.writable();
    const task = this.get(taskId);
    if (!task || task.state !== 'offered' || task.offer.workerId !== workerId || task.offer.offerId !== offerId) return { outcome: 'stale' };
    this.store.put('queue-task', taskKey(this.projectId, taskId), { ...task, state: ['ownership_conflict', 'needs_reconciliation'].includes(code) ? 'reconciliation_required' : 'queued',
      offer: null, revision: task.revision + 1, cooldowns: { ...task.cooldowns, [workerId]: Date.now() + Math.max(1000, retryAfterMs) } });
    return { outcome: 'applied' };
  }
  status({ taskId, workerId, executionId, revision, state, mergeProof, integrationBase }) {
    this.writable();
    if (integrationBase !== undefined && !/^[a-f0-9]{40,64}$/.test(integrationBase)) throw new Error('Ungültiger Integrationsbasis-Commit.');
    if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('Ungültige Ausführungsrevision.');
    return this.store.transaction(() => {
      const task = this.get(taskId);
      if (!task || task.executionId !== executionId || task.ownerWorkerId !== workerId) return { outcome: 'stale' };
      if (revision < task.executionRevision) return { outcome: 'stale' };
      const statusHash = fingerprint({ state, mergeProof: mergeProof || null, integrationBase: integrationBase || null });
      if (revision === task.executionRevision) {
        if (statusHash !== task.executionStatusHash) throw new Error('revision_conflict');
        return { outcome: 'duplicate' };
      }
      if (task.state === 'completed' && state !== 'completed') throw new Error('invalid_transition');
      if (!['accepted', 'starting', 'running', 'start_failed', 'reconciliation_required', 'stopped', 'handoff_pending', 'completed'].includes(state)) throw new Error('invalid_transition');
      if (state === 'completed' && !mergeProof?.verified) throw new Error('Merge-Beleg erforderlich.');
      const next = { ...task, ...(integrationBase ? { integrationBase } : {}), state: state === 'running' ? 'active' : ['starting', 'accepted'].includes(state) ? 'assigned' : state, executionRevision: revision, executionStatusHash: statusHash, revision: task.revision + 1, ...(state === 'completed' ? { transferIntent: null, completedAt: Date.now(), mergeProof } : {}) };
      this.store.put('queue-task', taskKey(this.projectId, taskId), next);
      return { outcome: 'applied' };
    });
  }
  release(taskId, { executionId, workerId, branch, commit, pushConfirmed, paused = false, integrationBase }) {
    this.writable();
    return this.store.transaction(() => {
      const task = this.get(taskId);
      if (task?.lastRelease?.executionId === executionId && task.lastRelease.workerId === workerId && task.lastRelease.commit === commit && task.lastRelease.branch === branch) return task;
      if (!task || task.executionId !== executionId || task.ownerWorkerId !== workerId) throw new Error('ownership_conflict');
      if (!pushConfirmed || !/^[0-9a-f]{40,64}$/.test(commit) || !branch) throw new Error('push_failed');
      const next = { ...task, ...(integrationBase && /^[a-f0-9]{40,64}$/.test(integrationBase) ? { integrationBase } : {}), lastRelease: { executionId, workerId, commit, branch }, target: task.transferIntent?.target || task.target, transferIntent: null, state: 'queued', queueClass: 'handoff', queueSequence: (this.store.get('queue-sequence', this.projectId)?.value || 0) + 1,
        paused: Boolean(task.paused || paused || task.transferIntent?.paused), ownerWorkerId: null, executionId: null, offer: null, revision: task.revision + 1, resume: { branch, commit, pushConfirmed: true, possibleLocalLoss: false } };
      this.store.put('queue-sequence', this.projectId, { value: next.queueSequence });
      this.store.put('queue-task', taskKey(this.projectId, taskId), next);
      return next;
    });
  }
  reassign(taskId, { expectedRevision, target, manualBindingChange = false, checks, lostExecutionId, handoff = null, paused = false }) {
    this.writable();
    return this.store.transaction(() => {
      const task = this.get(taskId);
      if (!task || task.revision !== expectedRevision || task.executionId !== lostExecutionId) throw new Error('revision_conflict');
      if (task.target.kind === 'worker' && !manualBindingChange) throw new Error('Feste Worker-Bindung benötigt ausdrücklichen manuellen Wechsel.');
      if (task.state === 'completed') throw new Error('Abgeschlossene Aufgabe wird nicht neu verteilt.');
      if (!checks?.jira || !checks?.git || !checks?.ownership || checks.completed !== false) throw new Error('needs_reconciliation');
      if (!['pool', 'worker'].includes(target?.kind)) throw new Error('Ungültiges Ziel.');
      if (target.kind === 'worker') requireId(target.workerId);
      const sequence = (this.store.get('queue-sequence', this.projectId)?.value || 0) + 1;
      const next = { ...task, target, transferIntent: null, paused: Boolean(task.paused || paused), state: 'queued', ownerWorkerId: null, executionId: null, offer: null, revision: task.revision + 1, queueSequence: sequence,
        queueClass: handoff ? 'handoff' : 'normal', resume: handoff ? { ...handoff, possibleLocalLoss: true } : null, previousExecutionId: lostExecutionId };
      this.store.put('queue-sequence', this.projectId, { value: sequence });
      this.store.put('queue-task', taskKey(this.projectId, taskId), next);
      return next;
    });
  }
}

const BUSY = new Set(['prepared', 'accepted', 'starting', 'running', 'stopping', 'handoff_pending', 'reconciliation_required']);
export class WorkerCapacity {
  constructor(store, slots) {
    if (!Number.isInteger(slots) || slots < 1 || slots > 1000) throw new Error('Ungültige Worker-Kapazität.');
    this.store = store; this.slots = slots;
  }
  busy() { return this.store.list('execution').filter((e) => BUSY.has(e.state) && !(e.paused && ['prepared', 'accepted'].includes(e.state))); }
  free() { return !this.freeToStart() ? 0 : Math.max(0, this.slots - this.busy().length); }
  prepare(task, agent, outgoing) {
    return this.store.transaction(() => {
      const prior = this.store.list('execution').find((e) => e.projectId === task.projectId && e.taskId === task.taskId && BUSY.has(e.state));
      if (prior) {
        if (prior.offerId !== (task.offer?.offerId || null) || prior.dispatcherEpoch !== (task.dispatcherEpoch || null)) throw new Error('needs_reconciliation');
        return prior;
      }
      if (!this.free() || this.busy().some((e) => e.agent === agent)) throw new Error('no_capacity');
      const execution = { projectId: task.projectId, taskId: task.taskId, executionId: crypto.randomUUID(), offerId: task.offer?.offerId || null, dispatcherEpoch: task.dispatcherEpoch || null, agent, origin: task.origin || 'central', state: 'prepared', revision: 1 };
      this.store.put('execution', execution.executionId, execution);
      if (outgoing) {
        const { topic, message } = outgoing(execution);
        this.store.enqueue(topic, message);
      }
      return execution;
    });
  }
  commit(executionId, commit) {
    return this.store.transaction(() => {
      const e = this.store.get('execution', executionId);
      if (!e || commit.offerId !== undefined && commit.offerId !== e.offerId || e.taskId !== commit.taskId || e.projectId !== commit.projectId || e.dispatcherEpoch !== commit.dispatcherEpoch || commit.executionId !== e.executionId || commit.ownerWorkerId !== this.store.get('installation', 'self')?.workerId) throw new Error('ownership_conflict');
      if (e.state !== 'prepared') return { execution: e, start: false };
      const next = { ...e, state: 'accepted', revision: e.revision + 1 };
      this.store.put('execution', e.executionId, next);
      return { execution: next, start: this.freeToStart() };
    });
  }
  freeToStart() { return !this.store.get('worker-control', 'pause')?.paused && !this.store.get('installation-maintenance', 'update'); }
  pause(paused, force = false) { this.store.put('worker-control', 'pause', { paused: Boolean(paused), force: Boolean(force) }); }
  recover() {
    // A restart never spawns agents from local execution data alone.
    return this.store.transaction(() => this.busy().map((e) => this.store.put('execution', e.executionId, { ...e, previousState: e.previousState || e.state, state: e.releaseSent ? 'handoff_pending' : 'reconciliation_required' })));
  }
}
