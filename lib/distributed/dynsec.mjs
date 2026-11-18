import crypto from 'node:crypto';
import { workerACL } from './broker.mjs';

const CONTROL = '$CONTROL/dynamic-security/v1';
export class DynamicSecurity {
  constructor(client) {
    this.client = client;
    this.waiting = new Map();
    this.listener = (topic, raw) => {
      if (topic !== CONTROL + '/response') return;
      let body;
      try { body = JSON.parse(raw); } catch { return; }
      for (const response of body.responses || []) {
        const pending = this.waiting.get(response.correlationData);
        if (pending) {
          clearTimeout(pending.timer); this.waiting.delete(response.correlationData);
          if (response.error) pending.reject(new Error(response.command + ': ' + response.error)); else pending.resolve(response.data);
        }
      }
    };
    client.on('message', this.listener);
  }
  async ready() { await this.client.subscribeAsync(CONTROL + '/response', { qos: 1 }); }
  async command(command, fields = {}) {
    const correlationData = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(correlationData); reject(new Error('Broker-Verwaltung: Antwort ausstehend.')); }, 5000);
      this.waiting.set(correlationData, { resolve, reject, timer });
      this.client.publishAsync(CONTROL, JSON.stringify({ commands: [{ command, correlationData, ...fields }] }), { qos: 1 }).catch((error) => {
        clearTimeout(timer); this.waiting.delete(correlationData); reject(error);
      });
    });
  }
  async ensure(command, fields) {
    try { return await this.command(command, fields); }
    catch (error) { if (!/already/i.test(error.message)) throw error; }
  }
  async provision(installationId, registration) {
    const { registrationId, workerId, password } = registration;
    const rolename = 'worker-' + registrationId;
    await this.ensure('createRole', { rolename });
    // Per-registration role; retries replace identical ACLs rather than broaden access.
    for (const a of workerACL(installationId, workerId)) await this.ensure('addRoleACL', { rolename, ...a });
    await this.ensure('createClient', { username: registrationId, clientid: registrationId, password, roles: [{ rolename }] });
    await this.command('setClientPassword', { username: registrationId, password });
    await this.command('setClientId', { username: registrationId, clientid: registrationId });
    const existing = await this.command('getClient', { username: registrationId });
    if (!existing?.client?.roles?.some((role) => role.rolename === rolename)) await this.command('addClientRole', { username: registrationId, rolename });
  }
  async revoke(registrationId) {
    // Disabling disconnects the current device as well as refusing reconnection.
    try { await this.command('disableClient', { username: registrationId }); }
    catch (error) { if (!/not found|does not exist/i.test(error.message)) throw error; }
  }
  close() {
    this.client.off('message', this.listener);
    for (const pending of this.waiting.values()) { clearTimeout(pending.timer); pending.reject(new Error('Broker-Verwaltung beendet.')); }
    this.waiting.clear();
  }
}
