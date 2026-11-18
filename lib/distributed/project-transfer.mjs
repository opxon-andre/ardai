import { baseTopic, message, requireId, fingerprint } from './protocol.mjs';
import { validateDefinition, consentProjectTransfer, adoptProject, assignProject } from './projects.mjs';

export function requestProjectTransfer(store, projectId, expectedRevision, requestId) {
  requireId(projectId); requireId(requestId);
  const self = store.get('installation', 'self'), connection = store.get('connection', 'central');
  if (self?.role !== 'worker' || !connection) throw new Error('Gekoppelter Worker erforderlich.');
  return store.receive(`project-transfer-request:${requestId}`, fingerprint({ projectId, expectedRevision, centralId: connection.installationId }), () => {
    const currentConnection = store.get('connection', 'central');
    if (currentConnection?.registrationId !== connection.registrationId || currentConnection?.installationId !== connection.installationId) throw new Error('Worker-Kopplung wurde inzwischen geändert.');
    const old = store.get('project-transfer', projectId);
    if (old) throw new Error('Für dieses Projekt ist bereits eine Übertragung angefragt.');
    consentProjectTransfer(store, projectId, connection.installationId, expectedRevision);
    const project = store.get('project', projectId);
    const exported = { projectId, authority: project.authority, revision: project.revision, definition: validateDefinition(project.definition) };
    store.put('project-transfer', projectId, { ...store.get('project-transfer', projectId), requestId, state: 'pending' });
    const record = { requestId, projectId, name: project.definition.name, centralId: connection.installationId, state: 'pending', createdAt: new Date().toISOString() };
    store.put('project-transfer-history', requestId, record);
    const outgoing = message('project.transfer.request', { kind: 'worker', id: self.workerId }, { kind: 'central', id: connection.installationId }, expectedRevision,
      { requestId, project: exported }, { projectId, registrationId: connection.registrationId });
    store.enqueue(`${baseTopic(connection.installationId)}/central/inbox/${self.workerId}`, outgoing);
    return record;
  }).result;
}

export function decideProjectTransfer(store, requestId, accept) {
  requireId(requestId);
  if (typeof accept !== 'boolean' || store.get('installation', 'self')?.role !== 'central') throw new Error('Übernahme oder Ablehnung auf der Zentrale erforderlich.');
  return store.transaction(() => {
    const request = store.get('project-transfer-incoming', requestId);
    if (!request) throw new Error('Unbekannte Projektübertragung.');
    const state = accept ? 'accepted' : 'rejected';
    if (request.state !== 'pending') {
      if (request.state === state || accept && request.state === 'completed') return request;
      throw new Error('Übertragung wurde bereits entschieden.');
    }
    const self = store.get('installation', 'self'), registration = store.get('registration', request.registrationId);
    if (!registration || !['registered', 'active'].includes(registration.state) || registration.workerId !== request.workerId) throw new Error('Quellworker ist nicht mehr gekoppelt.');
    if (accept) {
      adoptProject(store, request.project, request.project.revision);
      assignProject(store, request.project.projectId, request.registrationId);
    }
    const next = { ...request, state, deliveryConfirmed: false, decidedAt: new Date().toISOString() };
    store.put('project-transfer-incoming', requestId, next);
    const response = message('project.transfer.result', { kind: 'central', id: self.installationId }, { kind: 'worker', id: request.workerId }, 1,
      { requestId, state }, { projectId: request.project.projectId, registrationId: request.registrationId });
    store.enqueue(`${baseTopic(self.installationId)}/workers/${request.workerId}/inbox`, response);
    return next;
  });
}

export function failProjectTransfer(store, projectId, requestId) {
  const consent = store.get('project-transfer', projectId), history = store.get('project-transfer-history', requestId);
  if (consent?.requestId !== requestId || !history) return;
  store.delete('project-transfer', projectId);
  store.put('project-transfer-history', requestId, { ...history, state: 'failed' });
}

// Called inside the normal MQTT inbox transaction. Payloads never contain local
// bindings, tokens or agent homes; existing execution state is not moved.
export function applyProjectTransfer(store, m) {
  const self = store.get('installation', 'self');
  if (m.type === 'project.transfer.request') {
    const { requestId, project } = m.payload;
    requireId(requestId); requireId(project?.projectId);
    const registration = store.get('registration', m.registrationId);
    if (self?.role !== 'central' || m.sender.kind !== 'worker' || registration?.workerId !== m.sender.id || !['registered', 'active'].includes(registration?.state)
      || project.authority?.kind !== 'local' || project.authority.id !== m.sender.id || project.projectId !== m.projectId || project.revision !== m.revision) throw new Error('Unberechtigte Projektübertragung.');
    if (!Number.isSafeInteger(project.revision) || project.revision < 1) throw new Error('Ungültige Projektversion.');
    const exported = { projectId: project.projectId, authority: { kind: 'local', id: m.sender.id }, revision: project.revision, definition: validateDefinition(project.definition) };
    const old = store.get('project-transfer-incoming', requestId);
    if (old) {
      if (old.registrationId !== m.registrationId || fingerprint(old.project) !== fingerprint(exported)) throw new Error('revision_conflict');
      return { outcome: 'duplicate' };
    }
    store.put('project-transfer-incoming', requestId, { requestId, project: exported, workerId: m.sender.id, registrationId: m.registrationId, state: 'pending', createdAt: new Date().toISOString() });
    return { outcome: 'applied' };
  }
  if (m.type === 'project.transfer.result') {
    const { requestId, state } = m.payload;
    requireId(requestId);
    const connection = store.get('connection', 'central'), history = store.get('project-transfer-history', requestId);
    if (self?.role !== 'worker' || m.sender.kind !== 'central' || m.sender.id !== connection?.installationId || m.registrationId !== connection.registrationId || !history || history.projectId !== m.projectId || history.centralId !== m.sender.id || !['accepted', 'rejected'].includes(state)) throw new Error('Unberechtigte Übernahmebestätigung.');
    const project = store.get('project', m.projectId), consent = store.get('project-transfer', m.projectId);
    if (state === 'rejected') {
      if (project?.authority.kind === 'central') return { outcome: 'stale' };
      if (consent?.requestId === requestId) store.delete('project-transfer', m.projectId);
      store.put('project-transfer-history', requestId, { ...history, state: 'rejected' });
    } else if (!['completed', 'rejected', 'failed'].includes(history.state)) store.put('project-transfer-history', requestId,
      { ...history, state: project?.authority.kind === 'central' && project.authority.id === m.sender.id ? 'completed' : 'awaiting_definition' });
    return { outcome: 'applied' };
  }
  return null;
}
