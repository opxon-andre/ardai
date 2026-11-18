import net from 'node:net';
import path from 'node:path';

export class InstallationUpdates {
  constructor(store) {
    this.store = store;
    this.endpoint = path.join(store.root, 'private', 'updates', 'control.sock');
    this.cached = { enabled: false, channel: 'stable', message: 'Update-Dienst auf diesem Host noch nicht eingerichtet.' };
    this.pending = null; this.closed = false; this.lastRefresh = 0;
  }
  request(action, digest) {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(this.endpoint); let data = '';
      const fail = () => { socket.destroy(); reject(new Error('Update-Dienst auf diesem Host nicht erreichbar.')); };
      socket.setTimeout(3000, fail); socket.once('error', fail);
      socket.once('connect', () => socket.write(JSON.stringify({ action, ...(digest ? { digest } : {}) }) + '\n'));
      socket.on('data', chunk => {
        data += chunk.toString(); if (data.length > 32768) return fail();
        if (!data.includes('\n')) return;
        socket.destroy();
        try { const response = JSON.parse(data); if (!response.ok) return reject(new Error(response.message)); this.cached = response.data; resolve(response.data); }
        catch { reject(new Error('Update-Dienst hat ungültig geantwortet.')); }
      });
      socket.once('end', () => { if (!data.includes('\n')) fail(); });
    });
  }
  status() {
    if (!this.closed && !this.pending && Date.now() - this.lastRefresh > 1000) {
      this.lastRefresh = Date.now();
      this.pending = this.request('status').catch(() => { this.cached = { enabled: false, channel: 'stable', message: 'Update-Dienst auf diesem Host nicht erreichbar oder noch nicht eingerichtet.' }; }).finally(() => { this.pending = null; });
    }
    return this.cached;
  }
  close() { this.closed = true; }
}

export function updateMaintenance(store, jobId, finish = false) {
  if (typeof jobId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(jobId)) throw new Error('Gültige Update-Kennung erforderlich.');
  const existing = store.get('installation-maintenance', 'update');
  if (existing && existing.jobId !== jobId) throw new Error('Ein anderer Update-Vorgang läuft.');
  if (finish) { if (existing) store.delete('installation-maintenance', 'update'); }
  else store.put('installation-maintenance', 'update', { jobId, startedAt: existing?.startedAt || Date.now() });
}
