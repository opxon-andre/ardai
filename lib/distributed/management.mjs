import crypto from 'node:crypto';
import { baseTopic, message, requireId, fingerprint } from './protocol.mjs';
import { submitLocal } from './runtime.mjs';

export function submitTask(store, projectId, raw) {
  requireId(projectId);
  const self = store.get('installation', 'self'), project = store.get('project', projectId);
  if (!project || !self) throw new Error('Bekanntes Projekt erforderlich.');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Auftrag erforderlich.');
  requireId(raw.taskId); requireId(raw.submissionId);
  if (!raw.input || typeof raw.input !== 'object' || Array.isArray(raw.input) || !Array.isArray(raw.dependencies)) throw new Error('Aufgabeninhalt und Abhängigkeiten erforderlich.');
  for (const id of raw.dependencies) { requireId(id); if (id === raw.taskId) throw new Error('Zyklische Abhängigkeit.'); }
  const preference = raw.agentPreference ?? raw.input.preferredAgent;
  if (preference != null && (typeof preference !== 'string' || !/^[a-zA-Z0-9][\w.-]{0,79}$/.test(preference))) throw new Error('Ungültige Agentenpräferenz.');
  if (raw.queueClass && raw.queueClass !== 'normal' || raw.resume || raw.previousExecutionId) throw new Error('Handoffs benötigen eine gesicherte Freigabe durch den ausführenden Worker.');
  let source = raw.source;
  if (source !== undefined) {
    if (!source || typeof source !== 'object' || Array.isArray(source) || typeof source.provider !== 'string' || Object.keys(source).some((key) => !['provider', 'issueId', 'issueKey', 'siteId'].includes(key))) throw new Error('Ungültiger Aufgabenursprung.');
    if (source.provider === 'jira') {
      const jira = project.definition.jira;
      if (!jira || typeof source.issueId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(source.issueId)) throw new Error('Jira-Projekt und gültige Ticket-ID oder Ticket-Key erforderlich.');
      const issueKey = source.issueKey || (/^[A-Z][A-Z0-9_]*-[0-9]+$/.test(source.issueId) ? source.issueId : null);
      if (issueKey && (typeof issueKey !== 'string' || !/^[A-Z][A-Z0-9_]*-[0-9]+$/.test(issueKey))) throw new Error('Ungültiger Jira-Ticket-Key.');
      if (issueKey && !issueKey.startsWith(jira.projectKey + '-')) throw new Error('Ticket gehört nicht zum konfigurierten Jira-Projekt.');
      source = { provider: 'jira', issueId: source.issueId, ...(issueKey ? { issueKey } : {}), siteId: jira.cloudId || new URL(jira.baseUrl).origin };
    }
  }
  const target = raw.target || (self.role === 'central' ? { kind: 'pool' } : { kind: 'worker', workerId: self.workerId });
  if (!['pool', 'worker'].includes(target.kind)) throw new Error('Ungültiges Aufgabenziel.');
  if (target.kind === 'worker') requireId(target.workerId);
  if (self.role === 'worker' && (target.kind !== 'worker' || target.workerId !== self.workerId)) throw new Error('Direkte Aufträge werden auf diesem Worker ausgeführt. Für Pool-Aufträge die Zentrale verwenden.');
  const task = { taskId: raw.taskId, submissionId: raw.submissionId, input: structuredClone(raw.input), dependencies: [...raw.dependencies],
    target, queueClass: 'normal', ...(source ? { source: structuredClone(source) } : {}), ...(preference ? { agentPreference: preference } : {}) };
  if (Buffer.byteLength(JSON.stringify(task)) > 192 * 1024) throw new Error('Auftrag zu groß.');
  if (self.role === 'worker') return submitLocal(store, projectId, task);
  const route = store.get('project-routing', projectId);
  if (self.role !== 'central' || project.authority.id !== self.installationId || !route) throw new Error('Zentral verwaltetes Projekt mit zugeordnetem Dispatcher erforderlich.');
  if (target.kind === 'worker' && !route.members.some((member) => member.workerId === target.workerId)) throw new Error('Zielworker ist dem Projekt nicht zugeordnet.');
  return store.receive(`submission:${task.submissionId}`, fingerprint({ projectId, task }), () => {
    const old = store.get('task-submission', `${projectId}:${task.taskId}`);
    if (old) throw new Error('submission_conflict');
    const outgoing = message('task.submit', { kind: 'central', id: self.installationId }, { kind: 'worker', id: route.dispatcherId }, 1, task,
      { projectId, taskId: task.taskId, registrationId: route.dispatcherRegistrationId, dispatcherEpoch: route.epoch });
    store.enqueue(`${baseTopic(self.installationId)}/projects/${projectId}/dispatch/${route.dispatcherId}/central`, outgoing);
    return store.put('task-submission', `${projectId}:${task.taskId}`, { projectId, taskId: task.taskId, submissionId: task.submissionId, messageId: outgoing.messageId, state: 'submission_pending' });
  }).result;
}

export function pauseWorker(store, { registrationId, desired, force = false, requestId = crypto.randomUUID() }) {
  if (!['active', 'paused'].includes(desired) || typeof force !== 'boolean' || desired === 'active' && force) throw new Error('Pause/Aktivierung und optional Force für eine Pause angeben.');
  requireId(requestId);
  const self = store.get('installation', 'self');
  if (self?.role === 'worker') {
    store.put('worker-control', 'pause', { paused: desired === 'paused', force, commandId: requestId });
    return { desired, state: 'saved' };
  }
  requireId(registrationId);
  const registration = store.get('registration', registrationId);
  if (self?.role !== 'central' || registration?.state !== 'active') throw new Error('Aktiver Worker auf der Zentrale erforderlich.');
  return store.receive(`worker-control:${requestId}`, fingerprint({ registrationId, desired, force }), () => {
    const revision = (store.get('worker-control-sequence', registration.workerId)?.value || 0) + 1;
    store.put('worker-control-sequence', registration.workerId, { value: revision });
    const outgoing = message('worker.pause', { kind: 'central', id: self.installationId }, { kind: 'worker', id: registration.workerId }, revision,
      { desired, force }, { registrationId, commandId: requestId });
    store.enqueue(`${baseTopic(self.installationId)}/workers/${registration.workerId}/inbox`, outgoing);
    return store.put('worker-control-request', registration.workerId, { commandId: requestId, registrationId, desired, force, state: 'pending' });
  }).result;
}

export function pauseTask(store, projectId, taskId, desired, requestId = crypto.randomUUID()) {
  requireId(projectId); requireId(taskId); requireId(requestId);
  if (!['active', 'paused'].includes(desired)) throw new Error('Aufgabenpause oder Aktivierung erforderlich.');
  const self = store.get('installation', 'self'), key = `${projectId}:${taskId}`;
  if (self?.role === 'worker') return store.transaction(() => {
    const task = store.get('local-task', key), execution = task?.activeExecutionId ? store.get('execution', task.activeExecutionId) : null;
    if (!task || ['completed', 'released'].includes(task.state)) throw new Error('Offener direkt lokaler Auftrag erforderlich.');
    if (execution && ['running', 'starting', 'stopping', 'handoff_pending', 'reconciliation_required'].includes(execution.state)) throw new Error('Laufender Auftrag benötigt eine gesicherte Übergabe oder Worker-Pause.');
    store.put('local-task', key, { ...task, paused: desired === 'paused', ...(desired === 'active' ? { nextAttemptAt: 0 } : {}), ...(desired === 'active' && ['reconciliation_required', 'start_failed'].includes(task.state) ? { state: 'queued', nextAttemptAt: 0, previousExecutionId: execution?.executionId || task.previousExecutionId } : {}) });
    if (execution) store.put('execution', execution.executionId, { ...execution, paused: desired === 'paused' });
    return { taskId, desired, state: 'saved' };
  });
  const route = store.get('project-routing', projectId), task = store.get('task-view', key);
  if (self?.role !== 'central' || !route || !task || task.state === 'completed') throw new Error('Offene zentral verwaltete Aufgabe erforderlich.');
  if (task.executionId && ['active', 'assigned'].includes(task.state)) throw new Error('Laufende Aufgabe gezielt übergeben und dabei bei Bedarf weiter pausieren.');
  return store.receive(`task-control:${requestId}`, fingerprint({ projectId, taskId, desired }), () => {
    const revision = (store.get('task-control-sequence', key)?.value || 0) + 1;
    store.put('task-control-sequence', key, { value: revision });
    const outgoing = message('task.pause', { kind: 'central', id: self.installationId }, { kind: 'worker', id: route.dispatcherId }, revision, { desired },
      { projectId, taskId, dispatcherEpoch: route.epoch, registrationId: route.dispatcherRegistrationId, commandId: requestId });
    store.enqueue(`${baseTopic(self.installationId)}/projects/${projectId}/dispatch/${route.dispatcherId}/central`, outgoing);
    return { taskId, desired, state: 'pending' };
  }).result;
}
