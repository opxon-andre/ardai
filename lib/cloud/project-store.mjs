import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cleanOpen, contentHash, validEnvelope, decryptSecrets } from './project-bundle.mjs';

// Projekte in der Zentrale (ardai cloud, Schritt 3): offener Teil im Klartext, geheimer Teil als Chiffretext (siehe project-bundle.mjs).
// Jede Änderung erhöht die Revision. Ein Worker darf nur auf der aktuellen Revision aufbauen (sonst Fehler "stale"), damit die
// Zentrale immer den neuesten Stand und seinen Urheber kennt. Datei atomar, Modus 0600.

const WRITE_GAP_MS = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function createProjectStore({ file = null, now = Date.now } = {}) {
  let data = { version: 1, projects: {} };
  try { const stored = JSON.parse(fs.readFileSync(file, 'utf8')); if (stored?.version === 1 && stored.projects) data = stored; } catch { /* erster Start */ }
  let lastWrite = 0, timer = null;
  const iso = () => new Date(now()).toISOString();

  const flush = () => {
    clearTimeout(timer); timer = null;
    if (!file) return;
    lastWrite = now();
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(data)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch { /* der nächste Versuch schreibt erneut */ }
  };
  const save = () => {
    if (!file || timer) return;
    const wait = Math.max(0, WRITE_GAP_MS - (now() - lastWrite));
    if (!wait) return flush();
    timer = setTimeout(flush, wait); timer.unref?.();
  };
  const summary = (p) => ({
    id: p.id, name: p.name, status: p.status || 'accepted', acceptedAt: p.acceptedAt || null, acceptedBy: p.acceptedBy || '', revision: p.revision, hash: p.hash, createdAt: p.createdAt, updatedAt: p.updatedAt, updatedBy: p.updatedBy,
    remote: p.open.remote, baseBranch: p.open.baseBranch, integrationBranch: p.open.integrationBranch, tracker: p.open.tracker,
    hasSecrets: Boolean(p.secrets), secretsAt: p.secretsAt || null,
  });

  return {
    flush,
    list({ accepted = false } = {}) { return Object.values(data.projects).filter((p) => !accepted || (p.status || 'accepted') === 'accepted').map(summary).sort((a, b) => a.name.localeCompare(b.name)); },
    get(id) { const p = data.projects[id]; return p ? { ...summary(p), open: p.open, secrets: p.secrets || null } : null; },

    // Neues Projekt (ohne id) oder neue Revision (mit id und baseRevision = aktuelle Revision). secrets weglassen = bisherige behalten.
    put({ id, name, open, secrets, baseRevision, by }) {
      const title = String(name || '').trim().slice(0, 80);
      if (!title) throw new Error('Projektname fehlt.');
      const cleaned = cleanOpen(open);
      if (secrets != null && !validEnvelope(secrets)) throw new Error('Zugangsdaten sind nicht verschlüsselt oder ungültig.');
      const hash = contentHash(cleaned);
      const by_ = { id: String(by?.id || '').slice(0, 60), name: String(by?.name || '').slice(0, 80) };
      const existing = id == null ? null : data.projects[id];
      if (id != null && !UUID.test(String(id))) throw new Error('Projekt-ID ungültig.');
      if (id != null && !existing) { const e = new Error('Projekt in der Zentrale unbekannt (gelöscht?).'); e.code = 'unknown'; throw e; }
      if (!existing) {
        const dup = Object.values(data.projects).find((p) => p.name.toLowerCase() === title.toLowerCase());
        if (dup) { const e = new Error(`Ein Projekt „${dup.name}“ gibt es in der Zentrale schon. Es lässt sich nur aktualisieren, wenn dieser Worker es von dort importiert hat.`); e.code = 'exists'; throw e; }
        // Ein neu eingereichtes Projekt wartet auf die Annahme durch einen Menschen an der Zentrale; Worker können es erst danach importieren.
        const project = { id: crypto.randomUUID(), name: title, status: 'pending', revision: 1, hash, open: cleaned, secrets: secrets || null, secretsAt: secrets ? iso() : null, createdAt: iso(), updatedAt: iso(), updatedBy: by_ };
        data.projects[project.id] = project; save();
        return { ...summary(project), changed: true };
      }
      if (Number(baseRevision) !== existing.revision) {
        const e = new Error(`Die Zentrale hat Revision ${existing.revision}, dieser Worker baut auf ${Number(baseRevision) || 0} auf. Erst die aktuelle Fassung übernehmen.`);
        e.code = 'stale'; e.current = existing.revision; throw e;
      }
      const changed = hash !== existing.hash || title !== existing.name || secrets != null;
      if (!changed) return { ...summary(existing), changed: false };
      Object.assign(existing, { name: title, hash, open: cleaned, revision: existing.revision + 1, updatedAt: iso(), updatedBy: by_ });
      if (secrets != null) { existing.secrets = secrets; existing.secretsAt = iso(); }
      save();
      return { ...summary(existing), changed: true };
    },

    // Annahme durch einen angemeldeten Menschen. Hat das Projekt Zugangsdaten, prüft die Zentrale das Passwort, indem sie das Paket kurz im
    // Speicher entschlüsselt (Passwort und Klartext werden nicht gespeichert). Das beweist, dass das Paket lesbar ist und der Annehmende das Passwort kennt.
    accept(id, password, by = '') {
      const p = data.projects[id];
      if (!p) throw new Error('Projekt unbekannt.');
      if ((p.status || 'accepted') === 'accepted') return summary(p);
      if (p.secrets) decryptSecrets(p.secrets, password);
      Object.assign(p, { status: 'accepted', acceptedAt: iso(), acceptedBy: String(by).slice(0, 80) });
      save();
      return summary(p);
    },

    remove(id) { const had = Object.hasOwn(data.projects, id); if (had) { delete data.projects[id]; save(); } return had; },
  };
}
