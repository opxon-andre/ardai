'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { endpoint } = require('./client.cjs');
const LAUNCH = "require(require('node:path').join(require('node:os').homedir(),'.ardai','mcp-client','mcp-bridge.cjs')).serveProfile(process.argv[1],process.argv[2])";
const ROOT = () => path.join(os.homedir(),'.ardai','mcp-client');
const idFor = url => 'ardai-'+crypto.createHash('sha256').update(endpoint(url)).digest('hex').slice(0,16);
function tokenFile(url, root=ROOT()) { return path.join(root,idFor(url)+'.json'); }
function writePrivate(url,token,root=ROOT()) {
  const file=tokenFile(url,root);fs.mkdirSync(root,{recursive:true,mode:0o700});fs.chmodSync(root,0o700);
  if(typeof token!=='string'||token.length<32||token.length>4096||!/^[\x21-\x7e]+$/.test(token))throw new Error('Gültigen Instanz-Token verwenden.');
  const temp=file+'.'+crypto.randomUUID();
  try{fs.writeFileSync(temp,JSON.stringify({url:endpoint(url),token}),{flag:'wx',mode:0o600});fs.renameSync(temp,file);fs.chmodSync(file,0o600);}finally{fs.rmSync(temp,{force:true})}
  return file;
}
function syncExisting(url,token,root=ROOT()) { if(fs.existsSync(tokenFile(url,root)))writePrivate(url,token,root); }
function removePrivate(url,root=ROOT()) {fs.rmSync(tokenFile(url,root),{force:true});}
function regular(file) {try{if(fs.lstatSync(file).isSymbolicLink())throw new Error('MCP-Konfiguration darf kein symbolischer Link sein: '+path.basename(file));return fs.readFileSync(file,'utf8')}catch(error){if(error.code==='ENOENT')return '';throw error}}
function replace(file,text) {
  const temp=file+'.ardai-'+crypto.randomUUID();
  try{fs.writeFileSync(temp,text,{flag:'wx',mode:0o600});fs.renameSync(temp,file);}finally{fs.rmSync(temp,{force:true});}
}
function configure({workspace,url,token,projectId=null,runtime='node',privateRoot=ROOT(),extensionRoot=__dirname}) {
  if(!path.isAbsolute(workspace)||!fs.statSync(workspace).isDirectory())throw new Error('Lokales Projektverzeichnis erforderlich.');
  if(projectId!==null&&(typeof projectId!=='string'||!/^[A-Za-z0-9_-]{1,120}$/.test(projectId)))throw new Error('Ungültige Projektkennung.');
  const id=idFor(url),codex=path.join(workspace,'.codex/config.toml'),claude=path.join(workspace,'.mcp.json');
  if(fs.existsSync(path.dirname(codex))&&fs.lstatSync(path.dirname(codex)).isSymbolicLink())throw new Error('Symbolische .codex-Verzeichnisse werden nicht verändert.');
  const beforeCodex=regular(codex),beforeClaude=regular(claude);
  let parsed;try{parsed=beforeClaude.trim()?JSON.parse(beforeClaude):{};}catch{throw new Error('.mcp.json ist kein gültiges JSON; Datei bleibt unverändert.')}
  if(!parsed||Array.isArray(parsed)||typeof parsed!=='object'||parsed.mcpServers&&(typeof parsed.mcpServers!=='object'||Array.isArray(parsed.mcpServers)))throw new Error('Ungültiges mcpServers-Objekt.');
  const begin='# BEGIN ardai-managed MCP '+id,end='# END ardai-managed MCP '+id;
  let clean=beforeCodex;
  const starts=clean.match(new RegExp('^'+begin+'\\r?$', 'gm'))||[];
  const managed=new RegExp('^'+begin+'\\r?\\n[\\s\\S]*?^'+end+'(?:\\r?\\n|$)', 'gm');
  const blocks=clean.match(managed)||[];
  if(starts.length!==blocks.length||blocks.length>1)throw new Error('Unvollständiger oder doppelter ardai-Konfigurationsblock.');
  clean=clean.replace(managed,'');
  if(new RegExp('^\\s*\\[\\s*mcp_servers\\s*\\.\\s*["\']?'+id+'["\']?\\s*\\]','m').test(clean))throw new Error('Gleichnamiger MCP-Eintrag wird bereits manuell verwaltet.');
  const existing=parsed.mcpServers?.[id];
  if(existing && (!Array.isArray(existing.args)||(existing.args[0]!=='-e'||existing.args[1]!==LAUNCH)))throw new Error('Gleichnamiger Claude-MCP-Eintrag wird bereits manuell verwaltet.');
  fs.mkdirSync(privateRoot,{recursive:true,mode:0o700});
  const relative=path.relative(fs.realpathSync(workspace),fs.realpathSync(privateRoot));if(!relative||!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative))throw new Error('Private MCP-Zugänge müssen außerhalb des Projekt-Workspaces liegen.');
  // Stable helper paths survive extension upgrades and work with VS Code closed.
  for(const name of ['mcp-bridge.cjs','client.cjs']){const source=path.join(extensionRoot,name),dest=path.join(privateRoot,name);fs.copyFileSync(source,dest);fs.chmodSync(dest,0o600);}
  writePrivate(url,token,privateRoot);const args=['-e',LAUNCH,id,...(projectId?[projectId]:[])];
  const block=[begin,'[mcp_servers.'+id+']','command = '+JSON.stringify(runtime),'args = '+JSON.stringify(args),'startup_timeout_sec = 30','tool_timeout_sec = 120',end,''].join('\n');
  const nextCodex=clean.trimEnd()+'\n\n'+block;
  parsed.mcpServers={...(parsed.mcpServers||{}),[id]:{type:'stdio',command:runtime,args}};
  const nextClaude=JSON.stringify(parsed,null,2)+'\n';
  fs.mkdirSync(path.dirname(codex),{recursive:true});
  const stamp=crypto.randomUUID();
  for(const [file,old]of [[codex,beforeCodex],[claude,beforeClaude]])if(fs.existsSync(file)){const backup=path.join(privateRoot,'backups',stamp);fs.mkdirSync(backup,{recursive:true,mode:0o700});fs.writeFileSync(path.join(backup,path.basename(file)),old,{mode:0o600,flag:'wx'});}
  try{replace(codex,nextCodex);replace(claude,nextClaude);}catch(error){try{if(beforeCodex)replace(codex,beforeCodex);else fs.rmSync(codex,{force:true});if(beforeClaude)replace(claude,beforeClaude);else fs.rmSync(claude,{force:true});}catch{}throw error;}
  return {id,files:[codex,claude],projectId};
}
module.exports={configure,idFor,tokenFile,syncExisting,removePrivate};
