import { sameRepository } from './state-sync.mjs';
import { canBulkAction } from './task-actions.mjs';

export const CENTRAL_ACTIONS = ['stop', 'retry', 'clean', 'archive', 'unarchive'];
export function monitorActions(task) {
  if (!task || task.status === 'handed-over') return [];
  if (task.archivedAt) return ['unarchive'];
  return CENTRAL_ACTIONS.filter((action) => canBulkAction(task, action));
}
export const centralTaskKey = (instance, task) => Buffer.from(JSON.stringify([instance, task])).toString('base64url');

// Cache only remote display data; it never becomes local scheduler state.
export class CentralMonitor {
  constructor({ instances, call, repository, self, now = Date.now, pollMs = 10000 }) {
    Object.assign(this, { instances, call, repository, self, now, pollMs });
    this.cache = new Map();
  }
  peers() { return this.instances().filter((peer) => peer.id !== this.self); }
  async read(peer) {
    let snapshot;
    try { snapshot = await this.call(peer, 'ardai_monitor_snapshot', {}); }
    catch (error) {
      if (/unknown tool|tool.*not found/i.test(error.message)) throw new Error('Gegenstelle benötigt ein Update für den Zentralmodus.');
      throw error;
    }
    if (snapshot?.version !== 1 || !Array.isArray(snapshot.tasks)) throw new Error('Gegenstelle benötigt ein Update für den Zentralmodus.');
    if (snapshot.tasks.some((task) => !task || typeof task.id !== 'string' || !task.id || typeof task.status !== 'string')) throw new Error('Ungültiger Aufgabenstatus von der Gegenstelle.');
    if (!sameRepository(snapshot.repository, this.repository())) throw new Error('Anderes Projekt/Repository: Anzeige und Steuerung gesperrt.');
    return snapshot;
  }
  refresh(force = false) {
    return Promise.all(this.peers().map((peer) => {
      const entry = this.cache.get(peer.id) || {};
      if (entry.pending) return entry.pending;
      if (!force && entry.checkedAt && this.now() - entry.checkedAt < this.pollMs) return;
      const pending = this.read(peer).then((snapshot) => {
        this.cache.set(peer.id, { snapshot, url: peer.url, online: true, at: this.now(), checkedAt: this.now() });
      }).catch((error) => {
        // Do not retain a snapshot when an ID is repointed to another endpoint.
        this.cache.set(peer.id, { snapshot: entry.url === peer.url ? entry.snapshot : null, url: peer.url,
          at: entry.at, checkedAt: this.now(), online: false, error: error.message });
      });
      this.cache.set(peer.id, { ...entry, pending });
      return pending;
    }));
  }
  view() {
    const tasks = [], usage = {}, instances = [];
    for (const peer of this.peers()) {
      const entry = this.cache.get(peer.id) || {};
      const current = entry.url === peer.url;
      const fresh = current && entry.online && this.now() - entry.at <= this.pollMs * 3;
      const snapshot = current ? entry.snapshot : null;
      instances.push({ id: peer.id, name: peer.name, online: Boolean(fresh), at: entry.at || null,
        error: entry.error || (!snapshot ? 'Status wird abgerufen …' : !fresh ? 'Status veraltet' : null),
        runner: snapshot?.runner || false, running: snapshot?.tasks.filter((task) => task.status === 'running').length || 0 });
      for (const task of snapshot?.tasks || []) {
        const key = centralTaskKey(peer.id, task.id);
        tasks.push({ ...task, id: key, remoteTaskId: task.id, instanceId: peer.id, instanceName: peer.name,
          remoteAvailable: Boolean(fresh), remoteActions: fresh ? monitorActions(task) : [] });
        if (snapshot.usage?.[task.id]) usage[key] = snapshot.usage[task.id];
      }
    }
    return { state: { tasks, agents: {}, questions: [], testResults: [] }, usage, instances };
  }
  async act(action, keys, { confirm = false } = {}) {
    if (!CENTRAL_ACTIONS.includes(action) || !Array.isArray(keys) || !keys.length || keys.some((key) => typeof key !== 'string')) throw new Error('Ungültige Remote-Aktion.');
    if (action === 'clean' && !confirm) throw new Error('Clean-Bestätigung fehlt.');
    const peers = new Map(this.peers().map((peer) => [peer.id, peer]));
    const groups = new Map();
    // Resolve against server-side cache, never accept arbitrary browser URLs.
    for (const key of new Set(keys)) {
      const task = this.view().state.tasks.find((task) => task.id === key);
      if (!task || !task.remoteAvailable || !task.remoteActions.includes(action)) throw new Error('Aufgabe nicht erreichbar oder Aktion nicht möglich. Ansicht aktualisieren.');
      if (!groups.has(task.instanceId)) groups.set(task.instanceId, []);
      groups.get(task.instanceId).push(task.remoteTaskId);
    }
    const results = await Promise.all([...groups].map(async ([id, tasks]) => {
      const peer = peers.get(id), messages = [];
      try {
        const snapshot = await this.read(peer);
        for (const task of tasks) {
          const current = snapshot.tasks.find((item) => item.id === task);
          if (!monitorActions(current).includes(action)) { messages.push(`${task}: Zustand geändert, übersprungen`); continue; }
          try {
            const result = await this.call(peer, 'ardai_monitor_action', { action, task, repository: this.repository(), confirm: true });
            messages.push(`${task}: ${typeof result === 'string' ? result : JSON.stringify(result)}`);
          } catch (error) { messages.push(`${task}: Ergebnis unklar/fehlgeschlagen (${error.message}). Nicht automatisch wiederholt; Zustand prüfen.`); }
        }
      } catch (error) { messages.push(error.message); }
      return `${peer.name}: ${messages.join('; ')}`;
    }));
    await this.refresh(true);
    return results.join('\n');
  }
}
