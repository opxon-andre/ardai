'use strict';
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { endpoint } = require('./client.cjs');
const MAX = 8 * 1024 * 1024;
function profile(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 16384 || process.platform !== 'win32' && (stat.mode & 0o077)) throw new Error('Private MCP-Zugangsdatei ist nicht ausreichend geschützt. Einrichtung im ardai-Plugin wiederholen.');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (typeof data.token !== 'string' || data.token.length < 32 || data.token.length > 4096 || !/^[\x21-\x7e]+$/.test(data.token)) throw new Error('MCP-Zugang fehlt. Instanz im ardai-Plugin erneut verbinden.');
  return { url: endpoint(data.url), token: data.token };
}
function scrub(value, token) {
  if (typeof value === 'string') return value.split(token).join('[Token entfernt]');
  if (Array.isArray(value)) return value.map(v => scrub(v, token));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v])=>[scrub(k,token),scrub(v,token)]));
  return value;
}
function forward(file, rpc, { timeoutMs = 30000, projectId = null } = {}) {
  let auth;
  try { auth = profile(file); } catch { return Promise.reject(new Error('MCP-Zugang nicht verfügbar. Verbindung im ardai-Plugin einrichten.')); }
  const payload = JSON.stringify(rpc), url = new URL(auth.url);
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = message => { if (!settled) { settled=true;reject(new Error(message)); } };
    const req = (url.protocol === 'https:' ? https : http).request(url, { method:'POST', headers:{'Content-Type':'application/json',Accept:'application/json',Authorization:'Bearer '+auth.token,'Content-Length':Buffer.byteLength(payload)} }, res => {
      const chunks=[];let size=0;
      res.on('data',chunk=>{size+=chunk.length;if(size>MAX){fail('MCP-Antwort zu groß.');req.destroy();return;}chunks.push(chunk)});
      res.once('error',()=>fail('MCP-Verbindung unterbrochen. Aufgabenstatus vor erneutem Delegieren prüfen.'));
      res.once('end',()=>{
        if(settled)return;
        if(res.statusCode===202&&rpc.id===undefined){settled=true;resolve(null);return;}
        if(res.statusCode!==200)return fail('ardai-MCP antwortet mit HTTP '+res.statusCode+'. Verbindung und Instanz-Token im Plugin prüfen.');
        let result;try{result=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return fail('Ungültige MCP-Antwort.')}
        if(result.id!==rpc.id)return fail('MCP-Antwort gehört nicht zur Anfrage.');
        if(rpc.method==='initialize' && result.result) result.result.instructions=(result.result.instructions||'')+'\nVor der Delegation ardai_console_snapshot lesen. Projekt und repository aus dem aktuellen Snapshot verwenden. Nach einem Timeout zuerst den Aufgabenstatus prüfen und bestehende taskId/submissionId beibehalten; nicht blind neu einreichen.'+(projectId?' Workspace-Projekt in ardai: '+projectId+'. Für Aufträge dieses Workspaces diese projectId verwenden. Keine andere Projektzuordnung raten.':'');
        settled=true;resolve(scrub(result,auth.token));
      });
    });
    const timer=setTimeout(()=>{fail('Zeitüberschreitung. Keine automatische Wiederholung: Aufgabenstatus vor erneutem Delegieren prüfen.');req.destroy()},timeoutMs);
    req.once('close',()=>clearTimeout(timer));req.once('error',()=>fail('ardai-MCP nicht erreichbar. Verbindung im Plugin prüfen.'));
    req.end(payload);
  });
}
function serve(file, projectId) {
  let pending='';const active=new Set();
  const output=value=>process.stdout.write(JSON.stringify(value)+'\n');
  process.stdin.setEncoding('utf8');
  process.stdin.on('data',chunk=>{
    pending+=chunk;
    if(Buffer.byteLength(pending)>MAX){process.stderr.write('MCP-Eingabe zu groß.\n');process.stdin.destroy();process.exitCode=1;return;}
    let index;
    while((index=pending.indexOf('\n'))>=0){
      const line=pending.slice(0,index);pending=pending.slice(index+1);if(!line.trim())continue;
      let rpc;try{rpc=JSON.parse(line);if(!rpc||Array.isArray(rpc)||rpc.jsonrpc!=='2.0'||typeof rpc.method!=='string')throw Error();}catch{output({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Ungültige MCP-Nachricht.'}});continue;}
      if(active.size>=16){if(rpc.id!==undefined)output({jsonrpc:'2.0',id:rpc.id,error:{code:-32000,message:'Zu viele gleichzeitige MCP-Anfragen.'}});continue;}
      const request=forward(file,rpc,{projectId}).then(result=>{if(rpc.id!==undefined&&result)output(result)},error=>{if(rpc.id!==undefined)output({jsonrpc:'2.0',id:rpc.id,error:{code:-32000,message:error.message}})}).finally(()=>active.delete(request));active.add(request);
    }
  });
}
function serveProfile(id,projectId) {
  if(!/^ardai-[a-f0-9]{16}$/.test(id))throw new Error('Ungültige ardai-MCP-Verbindung.');
  serve(require('node:path').join(require('node:os').homedir(),'.ardai','mcp-client',id+'.json'),projectId||null);
}
if(require.main===module)serve(process.argv[2],process.argv[3]||null);
module.exports={forward,profile,scrub,serveProfile};
