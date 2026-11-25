import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Warteschlange und Reservierungen der Zentrale (ardai cloud, Schritt 4).
// Die Zentrale vergibt Tickets nacheinander (ein Prozess, ein Speicher), "first come, first served": Ein Worker mit freiem Agenten fragt
// nach dem nächsten passenden Ticket und bekommt eine Reservierung oder nichts. Jede Reservierung hat eine Epoche, die bei jedem Wechsel
// hochzählt; Meldungen mit alter Epoche gelten nicht, ein Worker mit verlorener Reservierung bricht ab. Es gibt KEINE automatische
// Neuvergabe bei Ausfall eines Worker: neu vergeben wird nur auf Entscheidung des Menschen ("Übergeben").
//   queued   wartet auf einen Worker
//   claimed  reserviert (claim: Worker, seit wann, bis wann die letzte Meldung reicht)
//   done / failed / stopped   Ende (stopped = der Mensch hat am Worker gestoppt; wieder einreihen nur auf Entscheidung)

export const LEASE_MS = 15 * 60_000; // Anzeige: so lange gilt eine Reservierung ohne Meldung als "frisch"
const MAX_PER_CALL = 50, MAX_HELD = 10, WRITE_GAP_MS = 2000, MAX_HANDOFF = 24_000;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/;
const FAMILY = /^[a-z][a-z0-9-]*$/;
const OUTCOMES = ['done', 'failed', 'stopped', 'returned'];

export function createQueue({ file = null, now = Date.now } = {}) {
  let data = { version: 1, seq: 0, entries: {} };
  try { const stored = JSON.parse(fs.readFileSync(file, 'utf8')); if (stored?.version === 1 && stored.entries) data = stored; } catch { /* erster Start */ }
  let lastWrite = 0, timer = null;
  const iso = () => new Date(now()).toISOString();
  const flush = () => {
    clearTimeout(timer); timer = null;
    if (!file) return;
    lastWrite = now();
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, `${JSON.stringify(data)}\n`, { mode: 0o600 }); fs.renameSync(tmp, file); } catch { /* nächster Versuch */ }
  };
  const save = () => { if (!file || timer) return; const wait = Math.max(0, WRITE_GAP_MS - (now() - lastWrite)); if (!wait) return flush(); timer = setTimeout(flush, wait); timer.unref?.(); };
  const view = (e) => ({ id: e.id, project: e.project, key: e.key, title: e.title, order: e.order, state: e.state, epoch: e.epoch, prefer: e.prefer, claim: e.claim, createdAt: e.createdAt, createdBy: e.createdBy, endedAt: e.endedAt || null,
    handoff: e.handoff ? { at: e.handoff.at, commit: e.handoff.commit, branch: e.handoff.branch, bytes: e.handoff.text.length, by: e.handoff.by } : null });
  const stale = (message) => { const err = new Error(message); err.code = 'stale'; return err; };

  return {
    flush,
    list() { return Object.values(data.entries).sort((a, b) => a.order - b.order).map(view); },
    get(id) { const e = data.entries[id]; return e ? view(e) : null; },

    // Tickets ans Ende der Schlange. Ein Ticket, das für dasselbe Projekt schon wartet oder reserviert ist, wird nicht doppelt eingereiht.
    add({ projectId, keys, prefer = '', by = '' }) {
      if (!projectId) throw new Error('Projekt fehlt.');
      const list = [...new Set((Array.isArray(keys) ? keys : []).map((k) => String(k).trim()).filter(Boolean))];
      if (!list.length) throw new Error('Keine Ticket-Schlüssel angegeben.');
      if (list.length > MAX_PER_CALL) throw new Error(`Höchstens ${MAX_PER_CALL} Tickets auf einmal.`);
      const bad = list.find((k) => !KEY.test(k)); if (bad) throw new Error(`Ungültiger Ticket-Schlüssel: ${bad.slice(0, 40)}`);
      const family = String(prefer || '').trim().toLowerCase(); if (family && !FAMILY.test(family)) throw new Error('Ungültige Agent-Familie.');
      const added = [], skipped = [];
      for (const key of list) {
        if (Object.values(data.entries).some((e) => e.project === projectId && e.key === key && ['queued', 'claimed'].includes(e.state))) { skipped.push(key); continue; }
        data.seq += 1;
        const id = crypto.randomUUID();
        data.entries[id] = { id, project: projectId, key, title: '', order: data.seq, state: 'queued', epoch: 0, prefer: family, claim: null, createdAt: iso(), createdBy: String(by).slice(0, 80) };
        added.push(id);
      }
      if (added.length) save();
      return { added, skipped };
    },

    // Nächstes passendes Ticket für einen Worker: das erste wartende des Projekts, dessen bevorzugte Familie der Worker frei hat.
    claim({ workerId, workerName = '', projectId, families = [] }) {
      const have = new Set((Array.isArray(families) ? families : []).map((f) => String(f).toLowerCase()).filter((f) => FAMILY.test(f)));
      if (!have.size) return null;
      if (Object.values(data.entries).filter((e) => e.state === 'claimed' && e.claim?.workerId === workerId).length >= MAX_HELD) return null;
      const entry = Object.values(data.entries).sort((a, b) => a.order - b.order).find((e) => e.state === 'queued' && e.project === projectId && (!e.prefer || have.has(e.prefer)));
      if (!entry) return null;
      Object.assign(entry, { state: 'claimed', epoch: entry.epoch + 1, claim: { workerId, workerName: String(workerName).slice(0, 80), at: iso(), seenAt: iso() } });
      save();
      return { ...view(entry), handoffText: entry.handoff || null };
    },

    // Der Handoff-Text des Tickets (kleiner Datensatz, kein Git): der Worker meldet ihn bei jeder Änderung samt Branch und letztem
    // gepushten Commit. Er gehört zur Reservierung (Epoche) und wird beim Abschluss gelöscht. Der übernehmende Worker bekommt ihn mit dem Ticket.
    setHandoff({ workerId, entryId, epoch, text, branch = '', commit = '' }) {
      const e = data.entries[entryId];
      if (!e || e.state !== 'claimed' || e.claim?.workerId !== workerId || e.epoch !== Number(epoch)) throw stale('Die Reservierung gehört diesem Worker nicht mehr.');
      const body = String(text || '');
      if (!body.trim()) throw new Error('Handoff leer.');
      // Ist er zu lang, bleibt der Schluss (die jüngsten Einträge).
      e.handoff = { text: body.length > MAX_HANDOFF ? body.slice(-MAX_HANDOFF) : body, branch: String(branch).slice(0, 120), commit: /^[0-9a-f]{7,64}$/.test(String(commit)) ? String(commit) : '', at: iso(), by: e.claim.workerName };
      save(); return view(e);
    },

    // Mit jedem Statusbericht: die Reservierungen, die der Worker hält, bleiben frisch. Zurück kommt, was er nicht mehr halten darf
    // (der Mensch hat übergeben, Epoche weitergezählt, Eintrag gelöscht): der Worker bricht diese Aufgaben ab.
    renew(workerId, claims = []) {
      const lost = [];
      for (const item of (Array.isArray(claims) ? claims : []).slice(0, 50)) {
        const e = data.entries[item?.entry];
        if (!e || e.state !== 'claimed' || e.claim?.workerId !== workerId || e.epoch !== item.epoch) lost.push(String(item?.entry || '').slice(0, 60));
        else e.claim.seenAt = iso();
      }
      if (claims.length) save();
      return { lost };
    },

    // Der Worker gibt eine Reservierung zurück oder meldet das Ende. Alte Epoche = abgelehnt (Fehler "stale").
    release({ workerId, entryId, epoch, outcome }) {
      if (!OUTCOMES.includes(outcome)) throw new Error('Unbekanntes Ergebnis.');
      const e = data.entries[entryId];
      if (!e) throw stale('Eintrag unbekannt.');
      if (e.state !== 'claimed' || e.claim?.workerId !== workerId || e.epoch !== Number(epoch)) throw stale('Die Reservierung gehört diesem Worker nicht mehr.');
      if (outcome === 'returned') Object.assign(e, { state: 'queued', epoch: e.epoch + 1, claim: null });
      else { Object.assign(e, { state: outcome, endedAt: iso(), outcome }); if (outcome === 'done') delete e.handoff; }
      save();
      return view(e);
    },

    // Entscheidung des Menschen: Reservierung entziehen (Epoche steigt, der Worker bricht bei seiner nächsten Meldung ab) und neu einreihen.
    handOver(entryId) {
      const e = data.entries[entryId];
      if (!e || e.state !== 'claimed') throw new Error('Nur reservierte Tickets lassen sich übergeben.');
      Object.assign(e, { state: 'queued', epoch: e.epoch + 1, claim: null });
      save(); return view(e);
    },
    // Beendetes (fehlgeschlagen oder gestoppt) wieder einreihen, ans Ende der Schlange.
    requeue(entryId) {
      const e = data.entries[entryId];
      if (!e || !['failed', 'stopped'].includes(e.state)) throw new Error('Nur fehlgeschlagene oder gestoppte Tickets lassen sich wieder einreihen.');
      data.seq += 1; Object.assign(e, { state: 'queued', epoch: e.epoch + 1, claim: null, order: data.seq, endedAt: null });
      save(); return view(e);
    },
    // Entfernen: wartende und beendete Einträge. Ein reservierter Eintrag muss erst übergeben werden.
    remove(entryId) {
      const e = data.entries[entryId];
      if (!e) return false;
      if (e.state === 'claimed') throw new Error('Das Ticket ist reserviert. Erst übergeben, dann entfernen.');
      delete data.entries[entryId]; save(); return true;
    },
    removeProject(projectId) { for (const e of Object.values(data.entries)) if (e.project === projectId && e.state !== 'claimed') delete data.entries[e.id]; save(); },
  };
}
