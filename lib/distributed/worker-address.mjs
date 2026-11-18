import fs from 'node:fs';
import { localAddresses, urlHost } from '../network.mjs';

export function workerAddress(value) {
  if (!value || typeof value !== 'string' || value.length > 2048) throw new Error('Worker-Adresse als HTTP(S)-URL angeben.');
  const explicit = value.includes('://');
  const url = new URL(explicit ? value : `http://${value}`);
  if (!explicit && !url.port) url.port = '4711';
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('HTTP(S)-Adresse ohne Zugangsdaten angeben.');
  return url.href;
}

export function advertisedAddress(store, env = process.env, interfaces) {
  const configured = store.get('worker-settings', 'address')?.url || env.ARDAI_WORKER_PUBLIC_URL;
  if (configured) return { url: workerAddress(configured), source: 'configured' };
  const container = env.ARDAI_CONTAINER === '1' || fs.existsSync('/.dockerenv');
  if (!container) return { url: 'http://localhost:4711/', source: 'node' };
  // Bridge/container addresses are not useful to a browser on another host.
  // Prefer private LAN interfaces; a configured host URL covers Docker bridges/WSL.
  const lan = localAddresses(interfaces).filter((ip) => /^192\.168\./.test(ip) || /^10\./.test(ip));
  return lan.length === 1 ? { url: `http://${urlHost(lan[0])}:4711/`, source: 'detected' } : { url: null, source: 'unknown' };
}
