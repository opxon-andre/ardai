import crypto from 'node:crypto';
import { baseTopic, message, requireId, fingerprint } from './protocol.mjs';

function acl(acltype, topic) { return { acltype, topic, allow: true }; }
const configuring = new WeakMap();
export function routingBusy(store, projectId) { return configuring.get(store)?.has(projectId) || false; }
export async function configureDispatcher(store, security, projectId, registrationId) {
  let active = configuring.get(store); if (!active) configuring.set(store, active = new Set());
  if (active.has(projectId)) throw new Error('Projekt-Routing wird bereits aktualisiert.');
  active.add(projectId);
  try { return await configure(store, security, projectId, registrationId); } finally { active.delete(projectId); }
}
async function configure(store, security, projectId, registrationId) {
  requireId(projectId); requireId(registrationId);
  const transfer = store.get('dispatcher-transfer', projectId);
  if (transfer && !['completed', 'aborted'].includes(transfer.phase)) throw new Error('Dispatcher-Wechsel zuerst abschließen oder abbrechen.');
  const self = store.get('installation', 'self'), project = store.get('project', projectId), dispatcher = store.get('registration', registrationId);
  if (self.role !== 'central' || project?.authority.id !== self.installationId || dispatcher?.state !== 'active') throw new Error('Zentrales Projekt und aktiver Dispatcher erforderlich.');
  const members = store.list('project-assignment').filter((a) => a.projectId === projectId)
    .map((a) => store.get('registration', a.registrationId)).filter((r) => r?.state === 'active').map(({ workerId, registrationId }) => ({ workerId, registrationId }));
  if (!members.some((m) => m.registrationId === registrationId)) throw new Error('Dispatcher muss dem Projekt zugeordnet sein.');
  if (members.some((m) => !store.get('registration', m.registrationId)?.capabilities?.includes('project-commands-v2'))) throw new Error('Projekt-Worker zunächst auf die aktuelle Version mit projektgebundenen Kommandos aktualisieren.');
  const old = store.get('project-routing', projectId);
  if (old && old.securityVersion !== 2) throw new Error('Alte Broker-Rollen nicht automatisch übernehmen; neue Installation und frische Kopplung verwenden.');
  // Automatic dispatcher replacement requires M5's authoritative queue transfer.
  if (old && old.dispatcherRegistrationId !== registrationId) throw new Error('Dispatcher-Wechsel benötigt einen abgeglichenen Queue-Transfer.');
  const routing = { projectId, epoch: old?.epoch || 1, dispatcherId: dispatcher.workerId, dispatcherRegistrationId: registrationId, members, revision: (old?.revision || 0) + 1, securityVersion: 2 };
  const base = baseTopic(self.installationId);
  await provisionRoutingSecurity(store, security, routing);
  store.transaction(() => {
    const current = store.get('project-routing', projectId);
    const currentMembers = store.list('project-assignment').filter((a) => a.projectId === projectId).map((a) => store.get('registration', a.registrationId)).filter((r) => r?.state === 'active').map(({ workerId, registrationId }) => ({ workerId, registrationId }));
    if (fingerprint(current) !== fingerprint(old) || fingerprint(currentMembers) !== fingerprint(members)) throw new Error('revision_conflict');
    store.put('project-routing', projectId, routing);
    for (const member of members) {
      const m = message('project.dispatcher', { kind: 'central', id: self.installationId }, { kind: 'worker', id: member.workerId }, routing.revision, routing, { projectId, registrationId: member.registrationId, commandId: crypto.randomUUID() });
      store.enqueue(`${base}/workers/${member.workerId}/inbox`, m);
    }
  });
  return routing;
}

export function commandTopic(base, projectId, workerId, dispatcherId) {
  return `${base}/projects/${projectId}/workers/${workerId}/from/${dispatcherId}`;
}
export function dispatcherRole(route) { return `dispatcher-${route.projectId}-${route.epoch}`; }
export function memberRole(route, member) { return `member-${route.projectId}-${route.epoch}-${member.registrationId}`; }
async function attach(security, registrationId, rolename) {
  const current = await security.command('getClient', { username: registrationId });
  if (!current?.client?.roles?.some((role) => role.rolename === rolename)) await security.command('addClientRole', { username: registrationId, rolename });
}
export async function provisionRoutingSecurity(store, security, route) {
  const base = baseTopic(store.get('installation', 'self').installationId), dbase = `${base}/projects/${route.projectId}/dispatch/${route.dispatcherId}`;
  const dRole = dispatcherRole(route);
  await security.ensure('createRole', { rolename: dRole });
  const grant = (rolename, type, topic) => security.ensure('addRoleACL', { rolename, ...acl(type, topic) });
  for (const member of route.members) {
    const mRole = memberRole(route, member), inbox = commandTopic(base, route.projectId, member.workerId, route.dispatcherId);
    await security.ensure('createRole', { rolename: mRole });
    for (const type of ['subscribeLiteral', 'publishClientReceive']) {
      await grant(dRole, type, `${dbase}/inbox/${member.workerId}`);
      await grant(mRole, type, inbox);
      for (const suffix of ['availability', 'presence']) await grant(dRole, type, `${base}/workers/${member.workerId}/${suffix}`);
    }
    await grant(dRole, 'publishClientSend', inbox);
    await grant(mRole, 'publishClientSend', `${dbase}/inbox/${member.workerId}`);
    await attach(security, member.registrationId, mRole);
  }
  for (const type of ['subscribeLiteral', 'publishClientReceive']) await grant(dRole, type, `${dbase}/central`);
  await grant(dRole, 'publishClientSend', `${base}/projects/${route.projectId}/state`);
  await attach(security, route.dispatcherRegistrationId, dRole);
}
export async function retireRoutingSecurity(security, route) {
  const roles = new Set();
  for (const [registrationId, rolename] of [[route.dispatcherRegistrationId, dispatcherRole(route)], ...route.members.map((m) => [m.registrationId, memberRole(route, m)])]) {
    const current = await security.command('getClient', { username: registrationId });
    if (current?.client?.roles?.some((role) => role.rolename === rolename)) await security.command('removeClientRole', { username: registrationId, rolename });
    roles.add(rolename);
  }
  for (const rolename of roles) try { await security.command('deleteRole', { rolename }); } catch (error) { if (!/not found|does not exist/i.test(error.message)) throw error; }
}
