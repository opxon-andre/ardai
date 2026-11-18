import net from 'node:net';
import http from 'node:http';
import { isId } from './protocol.mjs';

function addresses(ranges) {
  if (!Array.isArray(ranges) || !ranges.length || ranges.length > 16) throw new Error('1–16 explizite IPv4-Adressen oder CIDR-Bereiche angeben.');
  const result = new Set();
  for (const range of ranges) {
    if (typeof range !== 'string') throw new Error('Ungültiger Suchbereich.');
    const [ip, mask, extra] = range.split('/');
    if (net.isIP(ip) !== 4 || extra !== undefined || mask !== undefined && !/^\d+$/.test(mask)) throw new Error('IPv4-Adresse oder CIDR erforderlich.');
    const bits = mask === undefined ? 32 : Number(mask);
    if (bits < 24 || bits > 32) throw new Error('Ein Suchbereich darf höchstens 256 Adressen umfassen (/24 bis /32).');
    const number = ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
    const count = 2 ** (32 - bits), start = Math.floor(number / count) * count;
    for (let offset = 0; offset < count; offset++) {
      const n = start + offset;
      result.add([24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join('.'));
      if (result.size > 256) throw new Error('Ein Suchlauf darf höchstens 256 Adressen prüfen.');
    }
  }
  return [...result];
}
function probe(host, { timeoutMs = 750, port = 4711 } = {}) {
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: '/.well-known/ardai', agent: false }, (res) => {
      if (res.statusCode !== 200) { res.resume(); resolve(null); return; }
      let body = '';
      res.on('data', (chunk) => { body += chunk; if (body.length > 4096) req.destroy(); });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          resolve(data.service === 'ardai' && data.protocolVersion === 1 && data.role === 'worker' && data.paired === false && isId(data.workerId) ? { host, port, workerId: data.workerId } : null);
        } catch { resolve(null); }
      });
      res.on('error', () => resolve(null));
    });
    const deadline = setTimeout(() => { req.destroy(); resolve(null); }, timeoutMs);
    req.on('close', () => clearTimeout(deadline));
    req.on('error', () => resolve(null));
  });
}
// Only called by explicit CLI/UI action. No timer, reconnect hook or startup scan.
export async function discoverWorkers(ranges, options = {}) {
  const hosts = addresses(ranges), found = [];
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(8, hosts.length) }, async () => {
    while (cursor < hosts.length) {
      const result = await probe(hosts[cursor++], options);
      if (result) found.push(result);
    }
  }));
  return found.sort((a, b) => a.host.localeCompare(b.host));
}
