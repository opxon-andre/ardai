import fs from 'node:fs';
import path from 'node:path';

// Worker-Seite der Warteschlange (ardai cloud, Schritt 4): Ticket von der Zentrale ziehen, Reservierung merken, am Ende zurückgeben.
// Die Reservierungen stehen in <runtimeDir>/cloud-claims.json (überstehen einen Neustart). Ein Worker ohne Zentrale kennt sie nicht.

export function createClaims(file) {
  const read = () => { try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return d && typeof d.claims === 'object' && d.claims ? d.claims : {}; } catch { return {}; } };
  const write = (claims) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, `${JSON.stringify({ claims })}\n`, { mode: 0o600 }); fs.renameSync(tmp, file); };
  return {
    list() { return Object.values(read()); },
    get(key) { return read()[key] || null; },
    add(entry) { const claims = read(); claims[entry.key] = { entry: entry.id, epoch: entry.epoch, project: entry.project, key: entry.key, at: new Date().toISOString() }; write(claims); },
    update(key, fields) { const claims = read(); if (claims[key]) { Object.assign(claims[key], fields); write(claims); } },
    remove(key) { const claims = read(); if (key in claims) { delete claims[key]; write(claims); } },
    removeEntry(entryId) { const claims = read(); const found = Object.values(claims).find((c) => c.entry === entryId); if (found) { delete claims[found.key]; write(claims); } return found || null; },
  };
}

// Das nächste passende Ticket oder null. families: Familien der Agents, die gerade frei sind.
export async function claimNext({ link, projectId, families }) {
  const result = await link.request('/cloud/v1/queue/claim', { projectId, families });
  return result.entry || null;
}

// Reservierung zurückgeben. "stale" (die Zentrale hat die Reservierung inzwischen anderweitig vergeben) gilt als erledigt: der Eintrag
// gehört dem Worker nicht mehr, es gibt nichts zurückzugeben.
export async function releaseClaim({ link, claim, outcome }) {
  try { await link.request('/cloud/v1/queue/release', { entryId: claim.entry, epoch: claim.epoch, outcome }); return 'released'; }
  catch (error) { if (error.code === 'stale') return 'stale'; throw error; }
}

// Den Handoff-Text einer Reservierung an die Zentrale melden (nur wenn sich der Text geändert hat).
export async function sendHandoff({ link, claim, text, branch, commit }) {
  try { await link.request('/cloud/v1/queue/handoff', { entryId: claim.entry, epoch: claim.epoch, text, branch, commit }); return 'sent'; }
  catch (error) { if (error.code === 'stale') return 'stale'; throw error; }
}
