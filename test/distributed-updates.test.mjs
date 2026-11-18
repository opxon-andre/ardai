import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { WorkerCapacity } from '../lib/distributed/queue.mjs';
import { InstallationUpdates, updateMaintenance } from '../lib/distributed/updates.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';

function fixture(t){const root=fs.mkdtempSync('/tmp/ardai-update-api-'),store=new InstallationStore(root);initializeWorker(store);t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true})});return store;}

test('host updater tests: pinning, backup, both roles, rollback, recovery and registry policy',()=>{
 execFileSync('python3',['test/fixtures/updater_checks.py'],{stdio:['ignore','pipe','pipe']});
});

test('maintenance fences all worker starts, survives reopening and preserves an independent operator pause',t=>{
 const store=fixture(t),capacity=new WorkerCapacity(store,2),jobId=crypto.randomUUID();
 assert.equal(capacity.free(),2);updateMaintenance(store,jobId);assert.equal(capacity.free(),0);assert.equal(capacity.freeToStart(),false);
 assert.throws(()=>updateMaintenance(store,crypto.randomUUID()),/anderer/);
 const second=new InstallationStore(store.root);assert.equal(second.get('installation-maintenance','update').jobId,jobId);second.close();
 store.put('worker-control','pause',{paused:true});updateMaintenance(store,jobId,true);assert.equal(capacity.free(),0,'operator pause stays intact');
 store.put('worker-control','pause',{paused:false});assert.equal(capacity.free(),2);
});

test('UI bridge uses only the installation socket and reports an absent updater without blocking',async t=>{
 const store=fixture(t),bridge=new InstallationUpdates(store);t.after(()=>bridge.close());
 assert.equal(bridge.status().enabled,false);await bridge.pending;assert.equal(bridge.status().enabled,false);
 fs.mkdirSync(path.dirname(bridge.endpoint),{recursive:true});const actions=[];
 const server=net.createServer(socket=>socket.once('data',chunk=>{actions.push(JSON.parse(chunk));socket.end(JSON.stringify({ok:true,data:{enabled:true,phase:'idle',channel:'stable'}})+'\n')}));
 await new Promise(resolve=>server.listen(bridge.endpoint,resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 assert.equal((await bridge.request('check')).enabled,true);await bridge.request('install','registry.example.org/ardai@sha256:'+'a'.repeat(64));
 assert.deepEqual(actions.map(a=>a.action),['check','install']);assert.equal(actions[1].digest.endsWith('a'.repeat(64)),true);
});

test('HTTP update controls require a UI token, preserve pause and refuse a conflicting maintenance job',async t=>{
 const store=fixture(t),service=await serveInstallation(store,{host:'127.0.0.1',port:0,env:{},log:()=>{}});t.after(()=>service.close());
 const token=store.get('private','ui-token').value,base=`http://127.0.0.1:${service.server.address().port}`;
 const post=(name,body,authorized=true)=>fetch(base+'/api/distributed-update-'+name,{method:'POST',headers:authorized?{'X-Orchestrator-Token':token}:{},body:JSON.stringify(body)});
 for(const action of ['check','install','prepare','finish'])assert.equal((await post(action,{},false)).status,403);
 const jobId=crypto.randomUUID();assert.equal((await post('prepare',{jobId})).status,200);
 assert.equal(service.status().paused,false);assert.equal(service.status().updateReady,true);
 assert.equal((await post('prepare',{jobId:crypto.randomUUID()})).status,400);
 assert.equal((await post('finish',{jobId})).status,200);assert.equal(service.status().updateReady,false);
 assert.equal((await post('install',{digest:'latest'})).status,400,'no host updater is invoked implicitly');
 const html=await(await fetch(service.url)).text();assert.match(html,/Stable-Update installieren/);assert.match(html,/Experimentelle latest-Versionen/);
});

test('real isolated host updater replaces a worker and rolls back a failed candidate', {skip:process.env.ARDAI_TEST_UPDATER!=='1',timeout:180000},()=>{
 const output=execFileSync('python3',['test/fixtures/updater_container.py'],{encoding:'utf8',timeout:170000});
 assert.match(output,/flow passed: updated/);assert.match(output,/flow passed: rolled_back/);
});
