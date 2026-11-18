import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn,execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {configure,idFor,tokenFile,syncExisting,removePrivate}=require('../vscode-extension/src/workspace-mcp.cjs');
const {forward}=require('../vscode-extension/src/mcp-bridge.cjs');
const {createMcp}=await import('../lib/mcp.mjs');
const token='test-private-instance-token-32-characters';
function fixture(t){const base=fs.mkdtempSync(path.join(os.tmpdir(),'ardai-workspace-mcp-')),workspace=path.join(base,'project'),home=path.join(base,'home'),privateRoot=path.join(home,'.ardai/mcp-client');fs.mkdirSync(workspace);fs.mkdirSync(home);t.after(()=>fs.rmSync(base,{recursive:true,force:true}));return {base,workspace,home,privateRoot};}
function codexConfig(file){return JSON.parse(execFileSync('python3',['-c','import tomllib,json,sys;print(json.dumps(tomllib.load(open(sys.argv[1],"rb"))))',file],{encoding:'utf8'}));}

test('setup preserves existing native configurations, supports multiple instances and stores no tokens or host paths in project files',t=>{
 const f=fixture(t);fs.mkdirSync(path.join(f.workspace,'.codex'));fs.writeFileSync(path.join(f.workspace,'.codex/config.toml'),'# kept comment\n[mcp_servers.graph]\ncommand = "python3"\n');fs.writeFileSync(path.join(f.workspace,'.mcp.json'),JSON.stringify({custom:'kept',mcpServers:{jira:{type:'http',url:'https://jira.invalid/mcp'}}}));
 const options={...f,url:'https://central.invalid/ardai',token,projectId:'project-one'};
 const first=configure(options),again=configure(options);assert.equal(first.id,again.id);
 const second=configure({...options,url:'http://localhost:4711',projectId:null});assert.notEqual(first.id,second.id);
 const codex=codexConfig(first.files[0]),claude=JSON.parse(fs.readFileSync(first.files[1]));
 assert.equal(codex.mcp_servers.graph.command,'python3');assert.equal(claude.custom,'kept');assert.equal(claude.mcpServers.jira.url,'https://jira.invalid/mcp');
 for(const id of [first.id,second.id]){assert.equal(codex.mcp_servers[id].command,'node');assert.deepEqual(codex.mcp_servers[id].args,claude.mcpServers[id].args);}
 const text=first.files.map(p=>fs.readFileSync(p,'utf8')).join('\n');assert.equal(text.includes(token),false);assert.equal(text.includes(f.home),false);assert.equal(text.includes(process.execPath),false);
 const file=tokenFile(options.url,f.privateRoot);assert.equal(JSON.parse(fs.readFileSync(file)).token,token);assert.equal(fs.statSync(file).mode&0o777,0o600);assert.equal(fs.statSync(f.privateRoot).mode&0o777,0o700);
 assert.equal(fs.readdirSync(path.join(f.privateRoot,'backups')).length,3);
});

test('invalid files, manually managed names and private data inside the workspace are refused without altering project settings',t=>{
 const f=fixture(t),claude=path.join(f.workspace,'.mcp.json');fs.writeFileSync(claude,'not json');
 assert.throws(()=>configure({...f,url:'https://a.invalid',token}),/gültiges JSON/);assert.equal(fs.readFileSync(claude,'utf8'),'not json');assert.equal(fs.existsSync(path.join(f.workspace,'.codex')),false);
 fs.writeFileSync(claude,'{}');assert.throws(()=>configure({...f,privateRoot:path.join(f.workspace,'private'),url:'https://a.invalid',token}),/außerhalb/);
 const id=idFor('https://a.invalid');fs.mkdirSync(path.join(f.workspace,'.codex'));const file=path.join(f.workspace,'.codex/config.toml');const manual=`[mcp_servers.${id}]\nurl = "https://manual.invalid/mcp"\n`;fs.writeFileSync(file,manual);assert.throws(()=>configure({...f,url:'https://a.invalid',token}),/manuell/);assert.equal(fs.readFileSync(file,'utf8'),manual);
});

test('credential rotation and disconnect reuse the same per-instance profile without altering other instances',t=>{
 const f=fixture(t),a='https://a.invalid',b='https://b.invalid';configure({...f,url:a,token});configure({...f,url:b,token});
 syncExisting(a,'replacement-token-at-least-32-characters',f.privateRoot);
 assert.equal(JSON.parse(fs.readFileSync(tokenFile(a,f.privateRoot))).token,'replacement-token-at-least-32-characters');assert.equal(JSON.parse(fs.readFileSync(tokenFile(b,f.privateRoot))).token,token);
 removePrivate(a,f.privateRoot);assert.equal(fs.existsSync(tokenFile(a,f.privateRoot)),false);assert.equal(fs.existsSync(tokenFile(b,f.privateRoot)),true);
});

async function serverFixture(t){
 const mcp=createMcp({token,tools:[{name:'snapshot',description:'Read',inputSchema:{type:'object',properties:{}},run:()=>({project:'one'})},{name:'submit',description:'Write',inputSchema:{type:'object',properties:{}},run:()=>({accepted:true})}],log:()=>{}});let writes=0;
 const server=http.createServer(async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);if(body.method==='tools/call'&&body.params.name==='submit')writes++;
 await mcp.handle({req,res,readText:async()=>raw,send:(status,value,type='text/plain',headers={})=>{res.writeHead(status,{'Content-Type':type,...headers});res.end(value)}});
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close()});return {url:'http://127.0.0.1:'+server.address().port,server,get writes(){return writes}};
}

test('generated Codex and Claude stdio configurations discover real MCP tools and delegate once without model calls or VS Code running',async t=>{
 const f=fixture(t),remote=await serverFixture(t),installed=configure({...f,url:remote.url,token,projectId:'project-one'});const codex=codexConfig(installed.files[0]).mcp_servers[installed.id],claude=JSON.parse(fs.readFileSync(installed.files[1])).mcpServers[installed.id];
 for(const config of [codex,claude]){
  const child=spawn(process.execPath,config.args,{env:{...process.env,HOME:f.home,USERPROFILE:f.home},stdio:['pipe','pipe','pipe']});t.after(()=>child.kill());let output='',errors='';child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>errors+=v);
  const packets=[{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}}},{jsonrpc:'2.0',method:'notifications/initialized'},{jsonrpc:'2.0',id:2,method:'tools/list'},{jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'submit',arguments:{}}}];
  child.stdin.end(packets.map(p=>JSON.stringify(p)).join('\n')+'\n');
  const exit=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill();reject(Error('stdio timeout '+errors))},10000);child.once('exit',code=>{clearTimeout(timer);resolve(code)})});assert.equal(exit,0,errors);
  const responses=output.trim().split('\n').map(v=>JSON.parse(v));assert.equal(responses.length,3);assert.match(responses.find(v=>v.id===1).result.instructions,/project-one/);assert.equal(responses.find(v=>v.id===2).result.tools.some(v=>v.name==='submit'),true);assert.equal(responses.find(v=>v.id===3).result.isError,false);assert.equal(output.includes(token),false);
 }
 assert.equal(remote.writes,2,'each native client submits exactly once');
});

test('bridge refuses redirects and stale or missing credentials, and never retries a timed-out write',async t=>{
 const f=fixture(t);let count=0;const server=http.createServer((req,res)=>{count++;if(req.url==='/redirect/mcp'){res.writeHead(302,{Location:'http://evil.invalid/mcp'});res.end();return;}if(req.url==='/echo/mcp'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({jsonrpc:'2.0',id:1,error:{code:1,message:token}}));}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close()});const base='http://127.0.0.1:'+server.address().port;
 const rpc={jsonrpc:'2.0',id:1,method:'tools/list'};
 for(const suffix of ['/redirect','/echo','/timeout']){const options={...f,url:base+suffix,token};configure(options);const file=tokenFile(options.url,f.privateRoot);
  if(suffix==='/redirect')await assert.rejects(forward(file,rpc),/302/);
  if(suffix==='/echo')assert.equal(JSON.stringify(await forward(file,rpc)).includes(token),false);
  if(suffix==='/timeout')await assert.rejects(forward(file,rpc,{timeoutMs:30}),/Keine automatische Wiederholung/);
 }
 assert.equal(count,3);await assert.rejects(forward(path.join(f.privateRoot,'missing'),rpc),/nicht verfügbar/);
});

test('installed native Codex and Claude recognize the generated workspace entries', {skip:process.env.ARDAI_TEST_NATIVE_MCP_CLIENTS!=='1',timeout:30000},async t=>{
 const f=fixture(t),installed=configure({...f,url:'https://server.invalid',token});
 fs.mkdirSync(path.join(f.home,'.codex'),{recursive:true});
 fs.writeFileSync(path.join(f.home,'.codex/config.toml'),`[projects.${JSON.stringify(f.workspace)}]\ntrust_level = "trusted"\n`);
 const env={...process.env,HOME:f.home,USERPROFILE:f.home,CODEX_HOME:path.join(f.home,'.codex'),CLAUDE_CONFIG_DIR:path.join(f.home,'.claude')};
 for(const [command,args] of [['codex',['mcp','get',installed.id,'--json']],['claude',['mcp','get',installed.id]]]){
  const child=spawn(command,args,{cwd:f.workspace,env,stdio:['ignore','pipe','pipe']});let output='',error='';child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>error+=v);const status=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)});assert.equal(status,0,error);assert.ok(output.includes(installed.id),command+' did not see project entry');assert.equal(output.includes(token),false);assert.equal(error.includes(token),false);
 }
});
