import crypto from 'node:crypto';
import { pauseTask, pauseWorker, submitTask } from './management.mjs';

// Deliberately shares the extension's display contract with the legacy console,
// while keeping installation identity and distributed controls explicit.
export function installationConsole(store, status) {
  const self = store.get('installation', 'self');
  const repository = `installation:${self.installationId || self.workerId}`;
  function snapshot() {
    const data = status(), central = self.role === 'central';
    const projects = data.projects.map(({ projectId, name }) => ({ projectId, name }));
    const instances = data.workers.map((w) => ({ id: w.workerId, name: w.name, registrationId: w.registrationId,
      self: !central, online: !central || w.state === 'active' && w.presence?.state === 'online' }));
    if (central) instances.unshift({ id: self.installationId, name: 'Zentrale / noch nicht zugeteilt', self: true, online: true });
    const tasks = [], seen = new Set();
    for (const t of [...data.tasks, ...data.submissions]) {
      const id = `${t.projectId}:${t.taskId}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const local = store.get('local-task', id), execution = t.executionId && store.get('execution', t.executionId);
      const instanceId = t.ownerWorkerId || t.workerId || (central ? self.installationId : self.workerId);
      const controllable = central ? Boolean(store.get('task-view', id) && store.get('project-routing', t.projectId))
        && !(t.executionId && ['active', 'assigned'].includes(t.state))
        : Boolean(local) && !['running', 'starting', 'stopping', 'handoff_pending', 'reconciliation_required'].includes(execution?.state);
      const remoteActions = controllable && !['completed', 'released'].includes(t.state) ? [t.paused ? 'activate' : 'pause'] : [];
      tasks.push({ id, projectId: t.projectId, projectName: projects.find((p) => p.projectId === t.projectId)?.name,
        remoteTaskId: t.taskId, title: local?.input?.title || t.input?.title || '',
        instanceId, instanceName: instances.find((w) => w.id === instanceId)?.name || instanceId,
        status: t.paused ? 'stopped' : ({ completed: 'done', active: 'running' }[t.state] || t.state),
        distributedState: t.state, remoteAvailable: true, remoteActions,
        branch: execution?.branch || '', lastNote: local?.input?.description || '',
      });
    }
    for (const t of tasks) if (!instances.some((w) => w.id === t.instanceId)) instances.push({ id: t.instanceId, name: t.instanceName, online: false });
    return { version: 1, backend: 'distributed', repository, at: new Date().toISOString(), mode: self.role,
      self: self.workerId || self.installationId, instances, projects, tasks, usage: {} };
  }
  function scoped(args) {
    if (args.repository !== repository || args.confirm !== true) throw new Error('Installation geändert oder Bestätigung fehlt.');
  }
  const schema = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
  const text = { type: 'string' }, confirm = { type: 'boolean' };
  const scope = { repository: text, confirm };
  return [
    { name: 'ardai_console_snapshot', description: 'Projektübergreifende Installationsansicht ohne Zugangsdaten.', inputSchema: schema(), run: snapshot },
    { name: 'ardai_console_action', description: 'Wartende Aufgabe pausieren oder aktivieren.',
      inputSchema: schema({ ...scope, task: text, action: { type: 'string', enum: ['pause', 'activate'] } }, ['repository', 'confirm', 'task', 'action']),
      run(args) {
        scoped(args);
        const task = snapshot().tasks.find((t) => t.id === args.task);
        if (!task?.remoteActions.includes(args.action)) throw new Error('Aktion aktuell nicht möglich.');
        pauseTask(store, task.projectId, task.remoteTaskId, args.action === 'pause' ? 'paused' : 'active');
        return { message: 'Aufgabensteuerung gespeichert.' };
      } },
    { name: 'ardai_installation_submit', description: 'Aufgabe im ausgewählten Projekt einreichen.',
      inputSchema: schema({ ...scope, projectId: text, taskId: text, submissionId: text, title: text, description: text }, ['repository', 'confirm', 'projectId', 'taskId', 'submissionId', 'title']),
      run(args) {
        scoped(args);
        if (!args.title.trim() || args.title.length > 1000 || (args.description?.length || 0) > 100000) throw new Error('Gültigen Titel und begrenzte Beschreibung angeben.');
        submitTask(store, args.projectId, { taskId: args.taskId, submissionId: args.submissionId,
          input: { title: args.title.trim(), description: args.description || '' }, dependencies: [] });
        return { message: 'Auftrag gespeichert.' };
      } },
    { name: 'ardai_installation_worker_control', description: 'Worker normal pausieren oder aktivieren; aktive Arbeit läuft aus.',
      inputSchema: schema({ ...scope, workerId: text, desired: { type: 'string', enum: ['active', 'paused'] } }, ['repository', 'confirm', 'workerId', 'desired']),
      run(args) {
        scoped(args);
        const worker = snapshot().instances.find((w) => w.id === args.workerId);
        if (!worker || self.role === 'central' && worker.self) throw new Error('Worker erforderlich.');
        pauseWorker(store, { registrationId: worker.registrationId, desired: args.desired, requestId: crypto.randomUUID() });
        return { message: 'Worker-Steuerung gespeichert; aktive Arbeit läuft bei einer Pause aus.' };
      } },
  ];
}
