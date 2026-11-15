'use strict';
const http = require('node:http');
const https = require('node:https');

function endpoint(value) {
  const url = new URL(String(value).trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('HTTP(S)-Adresse ohne Zugangsdaten, Query oder Fragment angeben.');
  }
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/mcp$/, '') + '/mcp';
  return url.href;
}
class RpcClient {
  constructor(url, token, { timeoutMs = 15000 } = {}) {
    this.url = endpoint(url); this.token = token; this.timeoutMs = timeoutMs; this.sequence = 0;
    if (typeof token !== 'string' || !token.trim() || /[\r\n]/.test(token)) throw new Error('Gültiges API-Token angeben.');
  }
  call(name, args = {}) {
    const id = ++this.sequence;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (error) => {
        if (settled) return; settled = true;
        reject(new Error(String(error.message || error).split(this.token).join('[Token entfernt]')));
      };
      const url = new URL(this.url);
      const request = (url.protocol === 'https:' ? https : http).request(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + this.token,
          'Content-Length': Buffer.byteLength(payload) },
      }, (response) => {
        const chunks = []; let size = 0;
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > 8 * 1024 * 1024) { fail(new Error('Antwort überschreitet 8 MiB.')); request.destroy(); return; }
          chunks.push(chunk);
        });
        response.on('error', fail);
        response.on('end', () => {
          if (settled) return;
          if (response.statusCode === 401) return fail(new Error('API-Token wurde abgelehnt (401).'));
          if (response.statusCode !== 200) return fail(new Error(`ardai antwortet mit HTTP ${response.statusCode}. Adresse und MCP-Zugang prüfen.`));
          let rpc;
          try { rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return fail(new Error('Keine gültige MCP-Antwort.'));
          }
          if (rpc.id !== id) return fail(new Error('MCP-Antwort gehört nicht zur Anfrage.'));
          if (rpc.error) return fail(new Error(/unknown tool/i.test(rpc.error.message) ? 'ardai auf der Gegenstelle für die VS-Code-Erweiterung aktualisieren.' : rpc.error.message));
          const text = rpc.result?.content?.find((item) => item.type === 'text')?.text;
          if (rpc.result?.isError) return fail(new Error(text || 'ardai meldet einen Fehler.'));
          if (typeof text !== 'string') return fail(new Error('Unvollständige MCP-Antwort.'));
          settled = true;
          try { resolve(JSON.parse(text)); } catch { resolve(text); }
        });
      });
      // A total deadline also covers peers that keep sending small chunks.
      const timer = setTimeout(() => { fail(new Error('Zeitüberschreitung. Befehle werden nicht automatisch wiederholt; Aufgabenstatus prüfen.')); request.destroy(); }, this.timeoutMs);
      request.on('close', () => clearTimeout(timer));
      request.on('error', fail);
      request.end(payload);
    });
  }
}
module.exports = { RpcClient, endpoint };
