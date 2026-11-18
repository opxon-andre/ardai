'use strict';
const { RpcClient, endpoint } = require('./client.cjs');
const ACTIONS = ['stop', 'retry', 'clean', 'archive', 'unarchive', 'pause', 'activate'];
const STATUS = { running: 'Läuft', ready: 'Bereit', interrupted: 'Unterbrochen', stopped: 'Gestoppt', failed: 'Fehlgeschlagen', done: 'Fertig',
  blocked: 'Wartet auf Abhängigkeit', 'needs-human': 'Wartet auf Antwort', 'handed-over': 'Übergeben',
  queued: 'Wartend', assigned: 'Zugeteilt', prepared: 'Vorbereitet', starting: 'Startet', stopping: 'Stoppt',
  submission_pending: 'Wird übermittelt', handoff_pending: 'Übergabe läuft', reconciliation_required: 'Abgleich erforderlich', start_failed: 'Start fehlgeschlagen' };
function validateSnapshot(snapshot) {
  if (snapshot?.version !== 1 || typeof snapshot.repository !== 'string' || !snapshot.repository || !Array.isArray(snapshot.instances) || !Array.isArray(snapshot.tasks)
    || snapshot.tasks.some((t) => !t || typeof t.id !== 'string' || typeof t.instanceId !== 'string' || !Array.isArray(t.remoteActions))) {
    throw new Error('Ungültiger Anzeigestand. ardai auf der Gegenstelle aktualisieren.');
  }
  return snapshot;
}
class Model {
  constructor(context, { clientFactory = (url, token) => new RpcClient(url, token), now = Date.now, changed = () => {}, pollMs = 10000, tokenChanged = () => {}, tokenRemoved = () => {} } = {}) {
    Object.assign(this, { context, clientFactory, now, changed, pollMs, tokenChanged, tokenRemoved });
    this.connection = context.globalState.get('ardai.connection'); this.snapshot = null;
    this.online = false; this.error = null; this.generation = 0; this.pending = null; this.mutations = new Set();
  }
  key(url) { return 'ardai.api-token:' + endpoint(url); }
  fresh() { return Boolean(this.online && this.snapshot && this.now() - this.lastSuccess <= this.pollMs * 3); }
  async connect(url, token) {
    const generation = ++this.generation;
    const normalized = endpoint(url);
    const snapshot = validateSnapshot(await this.clientFactory(normalized, token).call('ardai_console_snapshot'));
    if (generation !== this.generation) return;
    await this.context.secrets.store(this.key(normalized), token);
    await this.tokenChanged(normalized,token);
    if (generation !== this.generation) return;
    const connection = { url: normalized, repository: snapshot.repository };
    await this.context.globalState.update('ardai.connection', connection);
    if (generation !== this.generation) return;
    this.connection = connection; this.snapshot = snapshot;
    this.lastSuccess = this.now(); this.online = true; this.error = null; this.changed();
  }
  async disconnect() {
    this.generation++; const old = this.connection;
    this.connection = null; this.snapshot = null; this.online = false; this.error = null; this.changed();
    await this.context.globalState.update('ardai.connection', undefined);
    if (old) { await this.tokenRemoved(old.url); await this.context.secrets.delete(this.key(old.url)); }
  }
  async client() {
    if (!this.connection) throw new Error('Zuerst eine Verbindung zu ardai einrichten.');
    const connection = this.connection;
    const token = await this.context.secrets.get(this.key(connection.url));
    if (!token) throw new Error('API-Token fehlt. Verbindung erneut einrichten.');
    return this.clientFactory(connection.url, token);
  }
  refresh(registry = false) {
    if (this.pending) return this.pending;
    if (!this.connection) return Promise.resolve(false);
    const generation = this.generation;
    const pending = (async () => {
      try {
        const client = await this.client();
        if (registry && this.snapshot?.backend !== 'distributed') {
          const listed = await client.call('ardai_instances_list', { refresh: true });
          if (listed.error) throw new Error('Gemeinsame Registry konnte nicht von Git abgerufen werden.');
        }
        const next = validateSnapshot(await client.call('ardai_console_snapshot'));
        if (generation !== this.generation) return false;
        if (next.repository !== this.connection.repository) throw new Error('Das Projekt an dieser Adresse hat sich geändert. Verbindung neu einrichten.');
        this.snapshot = next; this.online = true; this.error = null; this.lastSuccess = this.now(); return true;
      } catch (error) {
        if (generation === this.generation) { this.online = false; this.error = error.message; }
        return false;
      } finally { if (generation === this.generation) this.changed(); }
    })();
    this.pending = pending;
    pending.finally(() => { if (this.pending === pending) this.pending = null; });
    return pending;
  }
  task(id) { return this.snapshot?.tasks.find((task) => task.id === id); }
  actions(task) { return this.fresh() && task?.remoteAvailable && !this.mutations.has(task.id) ? task.remoteActions.filter((action) => ACTIONS.includes(action)) : []; }
  async perform(action, id) {
    if (this.mutations.has(id)) throw new Error('Für diese Aufgabe wird bereits ein Befehl ausgeführt.');
    const generation = this.generation;
    this.mutations.add(id);
    try {
      if (!await this.refresh()) throw new Error(this.error || 'Verbindung nicht erreichbar.');
      if (generation !== this.generation) throw new Error('Verbindung geändert; Aktion abgebrochen.');
      const task = this.task(id);
      if (!this.fresh() || !task?.remoteAvailable || !task.remoteActions.includes(action) || !ACTIONS.includes(action)) throw new Error('Aufgabe verschoben oder Aktion nicht mehr möglich.');
      this.changed();
      const repository = this.connection.repository;
      const client = await this.client();
      if (generation !== this.generation) throw new Error('Verbindung geändert; Aktion abgebrochen.');
      return await client.call('ardai_console_action', { action, task: id, repository, confirm: true });
    } finally { this.mutations.delete(id); await this.refresh(); }
  }
  async manage(kind, args) {
    if (this.snapshot?.backend === 'distributed') throw new Error('Worker-Kopplung und Einrichtung erfolgen in der Weboberfläche.');
    if (!this.fresh() && !await this.refresh()) throw new Error(this.error || 'Verbindung nicht erreichbar.');
    const generation = this.generation;
    const repository = this.connection.repository;
    const client = await this.client();
    if (generation !== this.generation) throw new Error('Verbindung geändert; Aktion abgebrochen.');
    const result = await client.call('ardai_instance_' + kind, { ...args, repository, confirm: true });
    if (generation === this.generation) await this.refresh();
    return result;
  }
  async installationCall(name, args) {
    const generation = this.generation;
    if (!await this.refresh()) throw new Error(this.error || 'Verbindung nicht erreichbar.');
    if (generation !== this.generation) throw new Error('Verbindung geändert; Aktion abgebrochen.');
    if (this.snapshot?.backend !== 'distributed') throw new Error('Neue ardai-Installation erforderlich.');
    const repository = this.connection.repository, client = await this.client();
    if (generation !== this.generation) throw new Error('Verbindung geändert; Aktion abgebrochen.');
    try { return await client.call(name, { ...args, repository, confirm: true }); }
    finally { if (generation === this.generation) await this.refresh(); }
  }
}
function duration(ms) {
  if (!Number.isFinite(ms)) return '-';
  const minutes = Math.max(0, Math.round(ms / 60000));
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
function detail(task, snapshot, online) {
  if (!task) return 'Die Aufgabe ist nicht mehr in der aktuellen Ansicht enthalten.\n';
  const usage = snapshot.usage?.[task.id];
  return `${task.title || task.remoteTaskId || task.id}\n${'='.repeat(60)}\n\n` + [
    ['Ticket', task.remoteTaskId || task.id], ['Projekt', task.projectName || task.projectId || snapshot.repository], ['Instanz', task.instanceName || task.instanceId], ['Status', STATUS[task.status] || task.status],
    ['Verbindung', online && task.remoteAvailable ? 'Aktuell' : 'Veralteter Stand / nicht steuerbar'], ['Stand', snapshot.at],
    ['Agent', task.assignedAgent || task.lastAgent || task.preferredAgent || '-'], ['Size (Jira)', task.jiraSize || '-'], ['Epic', task.epic || '-'],
    ['Branch', task.branch || '-'], ['Dauer inkl. Pausen', usage ? duration(usage.endMs - usage.startMs) : '-'],
    ['Agentenzeit', usage ? duration(usage.agentMs) : '-'], ['Tokens', usage?.total ?? '-'],
  ].map(([key, value]) => `${key}: ${value}`).join('\n') + '\n\nLetzte Notiz\n------------\n' + (task.lastNote || '-') + '\n';
}
module.exports = { Model, STATUS, detail, validateSnapshot, duration, ACTIONS };
