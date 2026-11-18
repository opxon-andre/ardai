import { fingerprint } from './protocol.mjs';

export class HandoffStore {
  constructor(store) { this.store = store; }
  key(projectId, taskId) { return `${projectId}:${taskId}`; }
  apply(m) {
    const key = this.key(m.projectId, m.taskId), tombstone = this.store.get('handoff-deleted', key);
    const cycle = m.payload.handoffCycle;
    if (!Number.isSafeInteger(cycle) || cycle < 1 || typeof m.payload.content !== 'string' || Buffer.byteLength(m.payload.content) > 192 * 1024) throw new Error('Ungültiger Handoff.');
    if (tombstone && cycle <= tombstone.cycle) return { outcome: 'stale' };
    if (cycle > 1 && this.store.get('handoff-open', key)?.cycle !== cycle) return { outcome: 'stale' };
    const current = this.store.get('handoff', key);
    if (this.store.get('closed-execution', m.executionId)) return { outcome: 'stale' };
    const task = this.store.get('task-view', key) || this.store.get('task-view', `local:${m.sender.id}:${m.taskId}`);
    if (task && (task.executionId !== m.executionId || task.ownerWorkerId !== m.sender.id)) {
      this.store.put('handoff-pending', `${m.executionId}:${m.sender.id}`, m); return { outcome: 'applied' };
    }
    if (current?.executionId === m.executionId && m.revision <= current.revision) {
      if (m.revision === current.revision && current.hash !== fingerprint(m.payload)) throw new Error('revision_conflict');
      return { outcome: 'stale' };
    }
    this.store.put('handoff', key, { projectId: m.projectId, taskId: m.taskId, workerId: m.sender.id, executionId: m.executionId, revision: m.revision,
      cycle, hash: fingerprint(m.payload), payload: m.payload, ...(task?.state === 'completed' ? { completedAt: task.completedAt || Date.now() } : {}) });
    return { outcome: 'applied' };
  }
  done(projectId, taskId, cycle = 1) {
    const key = this.key(projectId, taskId), current = this.store.get('handoff', key);
    this.store.put('handoff-deleted', key, { cycle: Math.max(cycle, current?.cycle || 0, this.store.get('handoff-deleted', key)?.cycle || 0) });
    this.store.delete('handoff-open', key);
    this.store.delete('handoff', key);
    for (const pending of this.store.list('handoff-pending')) if (pending.projectId === projectId && pending.taskId === taskId) this.store.delete('handoff-pending', `${pending.executionId}:${pending.sender.id}`);
  }
  reopen(projectId, taskId) {
    const key = this.key(projectId, taskId), previous = this.store.get('handoff-deleted', key);
    const cycle = (previous?.cycle || 0) + 1;
    this.store.put('handoff-open', key, { cycle }); return cycle;
  }
  completed(projectId, taskId, now = Date.now()) {
    const key = this.key(projectId, taskId), current = this.store.get('handoff', key);
    if (current && !current.completedAt) this.store.put('handoff', key, { ...current, completedAt: now });
  }
  cleanup(now = Date.now()) {
    for (const h of this.store.list('handoff')) if (h.completedAt && now - h.completedAt >= 14 * 86400000) this.done(h.projectId, h.taskId, h.cycle);
  }
  promote(task) {
    const pendingKey = `${task.executionId}:${task.ownerWorkerId}`, pending = this.store.get('handoff-pending', pendingKey);
    if (pending) { this.store.delete('handoff-pending', pendingKey); this.apply(pending); }
  }
}
