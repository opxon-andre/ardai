import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { SharedBudgetGate, SharedBudgetProtocol, SharedBudgetWait } from '../lib/distributed/shared-budget.mjs';

const uuid=()=>crypto.randomUUID(),key='a'.repeat(64);
function fixture(t){
 const root=fs.mkdtempSync('/tmp/ardai-shared-budget-'),central=new InstallationStore(root+'/central');
 central.put('installation','self',{role:'central',installationId:uuid()});
 const stores=[central],workers=[];
 for(let i=0;i<2;i++){const store=new InstallationStore(root+'/worker-'+i);initializeWorker(store);store.put('connection','central',{installationId:central.get('installation','self').installationId,registrationId:uuid()});const protocol=new SharedBudgetProtocol(store,{online:true,flush:async()=>{}});workers.push({store,protocol,gate:new SharedBudgetGate(store,key,'git')});stores.push(store);}
 t.after(()=>{for(const s of stores)s.close();fs.rmSync(root,{recursive:true,force:true});});
 return{central,server:new SharedBudgetProtocol(central,{}, {git:8,jira:8}),workers};
}
function request(worker,minimum,now){assert.throws(()=>worker.gate.ensure(minimum,now),SharedBudgetWait);return worker.store.pending().filter(r=>r.message.type==='budget.request').at(-1).message;}
function deliver(central,worker,now){const id=worker.store.get('installation','self').workerId;const result=central.pending().filter(r=>r.message.type==='budget.result'&&r.message.recipient.id===id).at(-1).message;worker.protocol.apply(result,now);return result;}
test('workers sharing one account cannot reserve the same budget twice, including semantic retries',t=>{
 const {central,server,workers:[a,b]}=fixture(t),now=100000;
 const first=request(a,5,now);server.apply(first,now);server.apply({...first,messageId:uuid()},now);
 assert.equal(central.list('shared-provider-budget')[0].used,8);deliver(central,a,now);
 const second=request(b,5,now);server.apply(second,now);deliver(central,b,now);
 assert.throws(()=>b.gate.ensure(5,now+10000),SharedBudgetWait,'explicit exhaustion waits rather than switching to fallback');
 for(let i=0;i<8;i++)assert.equal(a.gate.authorize(now+10),'shared');
 assert.equal(a.store.get('budget-credit',key).remaining,0);
 assert.throws(()=>a.gate.authorize(now+10),SharedBudgetWait);
 // A duplicate grant after its window expired cannot resurrect credits.
 const late={...first,messageId:uuid()};server.apply(late,now+61000);
 const response=central.pending().filter(r=>r.message.type==='budget.result'&&r.message.payload.requestId===first.payload.requestId).at(-1).message;
 assert.equal(response.payload.granted,0);
});
test('unreachable coordinator and offline broker retain local fallback; stale grants cannot replace newer requests',t=>{
 const {central,server,workers:[a]}=fixture(t),now=200000;
 const first=request(a,5,now);assert.throws(()=>a.gate.ensure(5,now+4999),SharedBudgetWait);
 assert.equal(a.gate.ensure(5,now+5000),'fallback');assert.equal(a.gate.authorize(now+5000),'fallback');
 server.apply(first,now+5000);const result=deliver(central,a,now+5000);assert.equal(a.gate.ensure(5,now+5001),'shared');
 a.protocol.transport({online:false,flush:async()=>{}});assert.equal(a.gate.authorize(now+5002),'fallback');
 const connection=a.store.get('connection','central');a.store.put('connection','central',{...connection,registrationId:uuid()});a.protocol.transport({online:true,flush:async()=>{}});
 request(a,5,now+5003);assert.throws(()=>a.protocol.apply(result,now+5004),/Budgetantwort/);
 assert.equal(a.store.get('budget-credit',key).remaining,0,'old registration credits are not reused');
});
test('grant age is accounted for and malformed budget answers or conflicting request IDs are rejected',t=>{
 const {central,server,workers:[a]}=fixture(t),now=300000,first=request(a,5,now);
 server.apply(first,now+1000);deliver(central,a,now+2000);
 assert.equal(a.store.get('budget-credit',key).expiresAt,now+60000,'round-trip time cannot extend a lease');
 assert.throws(()=>server.apply({...first,payload:{...first.payload,minimum:4}},now+2001),/Konflikt/);
 assert.throws(()=>a.protocol.apply({type:'budget.result',sender:{kind:'central',id:first.recipient.id},payload:{}},now+2001),/Budgetschlüssel/);
 assert.equal(central.list('shared-provider-budget')[0].used,8);
});
test('budget waits can be cancelled without waiting for the full quota window',async t=>{
 const {workers:[a]}=fixture(t);let proceed=true;
 a.store.put('budget-credit',key,{registrationId:a.store.get('connection','central').registrationId,waitUntil:Date.now()+60000});
 const pending=a.gate.ensureAsync(5,()=>proceed);proceed=false;
 assert.equal(await pending,'cancelled');
});
