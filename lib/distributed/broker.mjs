import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { below, writeFile, writeJson } from '../setup-files.mjs';
import { baseTopic, requireId } from './protocol.mjs';

export const BROKER_IMAGE = 'eclipse-mosquitto:2.0.22@sha256:81a6193ae693942a3231cd3ac52875b02b7e3a19da671b2fb4b55cc874c5b279';
export function portNumber(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535 || [1883, 8883].includes(n)) throw new Error('Ungültiger Port (1883/8883 sind ausgeschlossen).');
  return n;
}
export async function assertPortFree(port, host = '0.0.0.0') {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(portNumber(port), host, resolve);
  });
  await new Promise((resolve, reject) => server.close((e) => e ? reject(e) : resolve()));
}
function acl(acltype, topic) { return { acltype, topic, allow: true }; }
export function workerACL(installationId, workerId) {
  requireId(workerId);
  const base = baseTopic(installationId);
  return [
    ...['publishClientSend'].flatMap((type) => [
      acl(type, `${base}/central/inbox/${workerId}`),
      acl(type, `${base}/workers/${workerId}/presence`),
      acl(type, `${base}/workers/${workerId}/availability`),
      acl(type, `${base}/handoffs/+/+/${workerId}`),
    ]),
    acl('subscribeLiteral', `${base}/workers/${workerId}/inbox`),
    acl('publishClientReceive', `${base}/workers/${workerId}/inbox`),
  ];
}
export function initialSecurity(installationId, credentials) {
  const salt = crypto.randomBytes(12), iterations = 210_000;
  const topics = [baseTopic(installationId) + '/#', '$CONTROL/dynamic-security/#'];
  return {
    defaultACLAccess: { publishClientSend: false, publishClientReceive: false, subscribe: false, unsubscribe: true },
    clients: [{ username: credentials.username, clientid: credentials.clientId, salt: salt.toString('base64'), iterations,
      password: crypto.pbkdf2Sync(credentials.password, salt, iterations, 64, 'sha512').toString('base64'), roles: [{ rolename: 'central' }] }],
    roles: [{ rolename: 'central', acls: topics.flatMap((topic) => ['publishClientSend', 'publishClientReceive', 'subscribePattern'].map((type) => acl(type, topic))) }],
    groups: [],
  };
}
export async function prepareCentral(store, { hostname, mqttPort = 4713, port = 4710, image = process.env.ARDAI_IMAGE || 'ardai:local', publicUrl = null, deploymentRoot = store.root, localPortCheck = true }) {
  if (!hostname || hostname.length > 253 || !(net.isIP(hostname) || /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(hostname))) throw new Error('Gültigen DNS-Namen oder IP-Adresse für das TLS-Zertifikat angeben.');
  mqttPort = portNumber(mqttPort); port = portNumber(port);
  if (port === mqttPort) throw new Error('Zentrale und Broker benötigen unterschiedliche Ports.');
  if (publicUrl) {
    const address = new URL(publicUrl);
    if (address.protocol !== 'https:' || address.username || address.password || address.search || address.hash || address.pathname !== '/') throw new Error('Öffentliche HTTPS-Basisadresse ohne Pfad oder Zugangsdaten erforderlich.');
    publicUrl = address.origin;
  }
  if (store.get('installation', 'self')) throw new Error('Installation ist bereits initialisiert.');
  if (!path.isAbsolute(deploymentRoot)) throw new Error('Absoluter Installationspfad für das Ziel erforderlich.');
  if (localPortCheck) { await assertPortFree(mqttPort); await assertPortFree(port); }
  const installationId = crypto.randomUUID();
  const credentials = { username: 'central-' + installationId, clientId: 'central-' + installationId, password: crypto.randomBytes(32).toString('base64url') };
  const root = store.root;
  for (const relative of ['tls', 'broker', 'compose.central.yaml']) if (fs.existsSync(path.join(root, relative))) throw new Error('Broker-/TLS-Dateien existieren bereits; sie werden nicht überschrieben.');
  const tls = below(root, 'tls');
  fs.mkdirSync(tls, { mode: 0o700 });
  const openssl = (...args) => execFileSync('openssl', args, { cwd: tls, stdio: ['ignore', 'ignore', 'pipe'] });
  // New installations only: existing keys/configurations are never overwritten.
  try {
    openssl('req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '3650', '-subj', '/CN=ardai installation ' + installationId);
    openssl('req', '-newkey', 'rsa:3072', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=' + hostname);
    writeFile(root, 'tls/server.ext', `subjectAltName=${net.isIP(hostname) ? 'IP' : 'DNS'}:${hostname}\nextendedKeyUsage=serverAuth\n`, { backup: false });
    openssl('x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.crt', '-days', '365', '-extfile', 'server.ext');
  } catch { throw new Error('TLS-Dateien konnten nicht erzeugt werden (openssl erforderlich).'); }
  for (const file of fs.readdirSync(tls)) fs.chmodSync(path.join(tls, file), 0o600);
  writeJson(root, 'broker/data/security.json', initialSecurity(installationId, credentials), { backup: false });
  writeFile(root, 'broker/mosquitto.conf', [
    'per_listener_settings false', 'allow_anonymous false', `listener ${mqttPort}`, 'protocol mqtt',
    'certfile /mosquitto/tls/server.crt', 'keyfile /mosquitto/tls/server.key', 'tls_version tlsv1.2',
    'persistence true', 'persistence_location /mosquitto/data/', 'autosave_interval 30', 'autosave_on_changes true',
    'max_packet_size 270336', 'message_size_limit 262144', 'max_queued_messages 10000',
    'plugin /usr/lib/mosquitto_dynamic_security.so', 'plugin_opt_config_file /mosquitto/data/security.json',
    'log_dest stdout', '',
  ].join('\n'), { backup: false });
  const publicHost = hostname.includes(':') ? `[${hostname}]` : hostname;
  const identity = { role: 'central', installationId, port, mqttPort, hostname, brokerUrl: `mqtts://${publicHost}:${mqttPort}`, publicUrl: publicUrl || `https://${publicHost}:${port}`, requireOidc: Boolean(publicUrl), credentials };
  store.put('installation', 'self', identity);
  // JSON is also valid Compose input; quoting protects paths and IPv6 literals.
  const uid = String(process.getuid?.() ?? 1000), gid = String(process.getgid?.() ?? 1000);
  writeJson(root, 'compose.central.yaml', { services: {
    mosquitto: { image: BROKER_IMAGE, user: `${uid}:${gid}`, restart: 'unless-stopped', ports: [`${mqttPort}:${mqttPort}`],
      volumes: [`${deploymentRoot}/broker/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro`, `${deploymentRoot}/broker/data:/mosquitto/data`, `${deploymentRoot}/tls/server.crt:/mosquitto/tls/server.crt:ro`, `${deploymentRoot}/tls/server.key:/mosquitto/tls/server.key:ro`] },
    central: { image, init: true, user: `${uid}:${gid}`, restart: 'unless-stopped',
      command: ['distributed', 'serve', '--root', '/var/lib/ardai'], ports: [`${port}:${port}`],
      volumes: [`${deploymentRoot}:/var/lib/ardai`], extra_hosts: ['host.docker.internal:host-gateway'],
      environment: { ARDAI_MQTT_CONNECT_URL: `mqtts://host.docker.internal:${mqttPort}`, ARDAI_MQTT_SERVERNAME: hostname,
        ARDAI_SECRETS_PATH: '/var/lib/ardai/secrets', ARDAI_OIDC_ISSUER: '${ARDAI_OIDC_ISSUER:-}', ARDAI_OIDC_CLIENT_ID: '${ARDAI_OIDC_CLIENT_ID:-}',
        ARDAI_OIDC_CLIENT_SECRET_FILE: '${ARDAI_OIDC_CLIENT_SECRET_FILE:-}', ARDAI_OIDC_GROUP: '${ARDAI_OIDC_GROUP:-}', ARDAI_OIDC_GROUPS_CLAIM: '${ARDAI_OIDC_GROUPS_CLAIM:-groups}' } },
  } }, { backup: false });
  return { installationId, root, port, mqttPort };
}
