import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { below } from '../setup-files.mjs';

// Installation state is deliberately separate from repository and task state.
export class InstallationStore {
  constructor(root) {
    if (!path.isAbsolute(root)) throw new Error('Absolutes Installationsverzeichnis angeben.');
    for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
      const marker = path.join(dir, '.git');
      if (fs.existsSync(path.join(marker, 'HEAD')) || fs.existsSync(marker) && fs.statSync(marker).isFile()) throw new Error('Installationsdaten dürfen nicht in einem Projektklon liegen.');
      if (dir === path.dirname(dir)) break;
    }
    const file = below(root, 'installation.sqlite');
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    this.root = root;
    this.depth = 0;
    this.db = new DatabaseSync(file);
    fs.chmodSync(file, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS records (scope TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(scope,id));
      CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, topic TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, hash TEXT NOT NULL, result TEXT NOT NULL);`);
  }
  get(scope, id) {
    const row = this.db.prepare('SELECT data FROM records WHERE scope=? AND id=?').get(scope, id);
    return row ? JSON.parse(row.data) : null;
  }
  list(scope) { return this.db.prepare('SELECT data FROM records WHERE scope=? ORDER BY id').all(scope).map((r) => JSON.parse(r.data)); }
  put(scope, id, data) {
    this.db.prepare('INSERT INTO records VALUES (?,?,?) ON CONFLICT(scope,id) DO UPDATE SET data=excluded.data').run(scope, id, JSON.stringify(data));
    return data;
  }
  delete(scope, id) { this.db.prepare('DELETE FROM records WHERE scope=? AND id=?').run(scope, id); }
  transaction(fn) {
    const savepoint = this.depth ? `ardai_${this.depth}` : null;
    this.db.exec(savepoint ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
    this.depth++;
    try {
      const value = fn();
      if (value?.then) throw new Error('Asynchrone Operation innerhalb einer Speichertransaktion.');
      this.db.exec(savepoint ? `RELEASE ${savepoint}` : 'COMMIT');
      return value;
    } catch (error) {
      this.db.exec(savepoint ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK'); throw error;
    } finally { this.depth--; }
  }
  enqueue(topic, message) {
    const data = JSON.stringify(message);
    const previous = this.db.prepare('SELECT topic,data FROM outbox WHERE id=?').get(message.messageId);
    if (previous && (previous.topic !== topic || previous.data !== data)) throw new Error('messageId bereits mit anderem Inhalt gespeichert.');
    this.db.prepare('INSERT OR IGNORE INTO outbox VALUES (?,?,?)').run(message.messageId, topic, data);
  }
  pending() { return this.db.prepare('SELECT id,topic,data FROM outbox ORDER BY rowid').all().map((r) => ({ ...r, message: JSON.parse(r.data) })); }
  enqueueSnapshot(topic, message) {
    for (const row of this.pending()) if (row.topic === topic && row.message.type === message.type && row.message.executionId === message.executionId && row.message.revision < message.revision) this.acknowledge(row.id);
    this.enqueue(topic, message);
  }
  acknowledge(id) {
    this.db.prepare('DELETE FROM outbox WHERE id=?').run(id);
    this.delete('outbox-blocked', id);
  }
  receive(id, hash, apply) {
    return this.transaction(() => {
      const old = this.db.prepare('SELECT hash,result FROM inbox WHERE id=?').get(id);
      if (old) {
        if (old.hash !== hash) throw new Error('messageId-Konflikt.');
        return { duplicate: true, result: JSON.parse(old.result) };
      }
      const result = apply();
      if (result?.then) throw new Error('Asynchrone Inbox-Mutation ist nicht erlaubt.');
      this.db.prepare('INSERT INTO inbox VALUES (?,?,?)').run(id, hash, JSON.stringify(result ?? null));
      return { duplicate: false, result };
    });
  }
  close() { this.db.close(); }
}
