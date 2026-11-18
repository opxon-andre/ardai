import crypto from 'node:crypto';

export const VERSION = 1;
export const FEATURES = ['mqtt-v1', 'project-commands-v2', 'dispatcher-transfer-v1', 'shared-budget-v1'];
export const MAX_BYTES = 256 * 1024;
export const isId = (id) => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
export function requireId(id) { if (!isId(id)) throw new Error('Ungültige UUID.'); return id; }
export const baseTopic = (installationId) => `ardai/v1/${requireId(installationId)}`;
export function message(type, sender, recipient, revision, payload, context = {}) {
  return { ...context, protocolVersion: VERSION, type, messageId: crypto.randomUUID(), sender, recipient, sentAt: new Date().toISOString(), revision, payload };
}
export function decode(raw) {
  if (Buffer.byteLength(raw) > MAX_BYTES) throw new Error('Nachricht zu groß.');
  const m = JSON.parse(raw.toString());
  if (m.protocolVersion !== VERSION) throw new Error('unsupported_version');
  for (const id of ['messageId', 'registrationId', 'sessionId', 'projectId', 'taskId', 'executionId', 'commandId', 'correlationId']) {
    if (m[id] !== undefined) requireId(m[id]);
  }
  requireId(m.messageId);
  if (!['worker', 'central'].includes(m.sender?.kind) || !['worker', 'central'].includes(m.recipient?.kind)) throw new Error('Ungültiger Absender/Empfänger.');
  requireId(m.sender.id); requireId(m.recipient.id);
  if (typeof m.type !== 'string' || !Number.isSafeInteger(m.revision) || m.revision < 1 || !m.payload || Array.isArray(m.payload) || typeof m.payload !== 'object' || !Number.isFinite(Date.parse(m.sentAt))) throw new Error('Ungültige Nachricht.');
  return m;
}
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
  return value;
}
export const fingerprint = (value) => crypto.createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
