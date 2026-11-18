import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { createProject, applyDefinition } from '../lib/distributed/projects.mjs';
import { DistributedRuntime } from '../lib/distributed/runtime.mjs';
import { DispatcherTransfers } from '../lib/distributed/dispatcher-transfer.mjs';
import { dispatcherRole, memberRole } from '../lib/distributed/routing.mjs';
import { submitTask } from '../lib/distributed/management.mjs';
import { baseTopic } from '../lib/distributed/protocol.mjs';
const uuid=()=>crypto.randomUUID();
function fixture(t){
 const root=fs.mkdtempSync('/tmp/ardai-dispatcher-transfer-'),central=new InstallationStore(root+'/central'),a=new InstallationStore(root+'/a'),b=new InstallationStore(root+'/b');
 const ci=uuid();central.put('installation','self',{role:'central',installationId:ci});const ia=initializeWorker(a),ib=initializeWorker(b);
 const p=createProject(central,{name:'Example',repository:{url:'https://example.org/repo.git',baseBranch:'main',integrationBranch:'integration'}});
 const members=[{workerId:ia.workerId,registrationId:uuid()},{workerId:ib.workerId,registrationId:uuid()}];
 for(const member of members)central.put('registration',member.registrationId,{...member,state:'active',presence:{state:'online'},capabilities:['project-commands-v2','dispatcher-transfer-v1'],password:'fake'});
 const route={projectId:p.projectId,dispatcherId:ia.workerId,dispatcherRegistrationId:members[0].registrationId,epoch:1,revision:1,securityVersion:2,members};
 central.put('project-routing',p.projectId,route);
 const links=members.map((m)=>({online:false,connection:{installationId:ci,registrationId:m.registrationId},base:baseTopic(ci),sender:()=>({kind:'worker',id:m.workerId}),context:()=>({registrationId:m.registrationId}),flush:async()=>{}}));
 for(const [i,store] of [a,b].entries()){store.put('connection','central',links[i].connection);applyDefinition(store,{projectId:p.projectId,sender:{kind:'central',id:ci},revision:1,payload:p});store.put('project-routing',p.projectId,route);}
 const link={online:true,base:baseTopic(ci),sender:()=>({kind:'central',id:ci}),context:()=>({}),flush:async()=>{}};
 const runtimes=[new DistributedRuntime(central,link),new DistributedRuntime(a,links[0]),new DistributedRuntime(b,links[1])];
 const roles=new Map(members.map(m=>[m.registrationId,new Set([memberRole(route,m)])]));roles.get(members[0].registrationId).add(dispatcherRole(route));roles.get(members[0].registrationId).add('unrelated-project-role');
 const events=[];const security={ensure:async(command,fields)=>{events.push(command+':'+fields.rolename);},command:async(command,fields)=>{
  const set=roles.get(fields.username);if(command==='getClient')return{client:{roles:[...set].map(rolename=>({rolename}))}};
  if(command==='addClientRole')set.add(fields.rolename);else if(command==='removeClientRole')set.delete(fields.rolename);events.push(command+':'+fields.rolename);
 }};
 let cleaned=0;const manager=new DispatcherTransfers(central,link,security,{resetSessions:async()=>{cleaned++;assert.equal(a.get('dispatcher-control',p.projectId).state,'frozen');assert.equal(b.get('dispatcher-control',p.projectId).state,'staged');assert.ok(!roles.get(members[0].registrationId).has(dispatcherRole(route)));}});
 runtimes[0].dispatcherTransfers=manager;
 const stores=[central,a,b],actor=new Map([[ci,0],[ia.workerId,1],[ib.workerId,2]]);
 t.after(async()=>{for(const runtime of runtimes)await runtime.close();for(const store of stores)store.close();fs.rmSync(root,{recursive:true,force:true});});
 async function drain(){let changed=false;for(const [i,store] of stores.entries())for(const row of store.pending()){
  const barrier=store.get('dispatcher-barrier',row.message.projectId);if(i&&barrier&&row.message.dispatcherEpoch<=barrier.fromEpoch&&!row.message.type.startsWith('dispatcher.'))continue;
  if(store.get('outbox-blocked',row.id))continue;
  try{runtimes[actor.get(row.message.recipient.id)].apply(row.message);store.acknowledge(row.id);changed=true;}catch(error){if(error.message!=='dispatcher_frozen')throw error;}
 }return changed;}
 return{central,a,b,p,route,members,manager,runtimes,drain,roles,events,get cleaned(){return cleaned;}};
}
test('controlled dispatcher switch transfers chunked queue, fences old roles and preserves late unconfirmed submissions',async t=>{
 const f=fixture(t),{central,a,b,p,route,members,manager,runtimes,drain}=f;
 const input={taskId:uuid(),submissionId:uuid(),input:{title:'kept',description:'漢字'.repeat(30000)},target:{kind:'pool'},queueClass:'normal',dependencies:[]};
 runtimes[1].queue(p.projectId).submit(input);
 const begin=manager.begin(p.projectId,members[1].registrationId);assert.equal(manager.begin(p.projectId,members[1].registrationId,begin.transferId).transferId,begin.transferId);
 await drain();assert.equal(a.get('dispatcher-control',p.projectId).state,'frozen');
 assert.throws(()=>runtimes[1].queue(p.projectId).submit({...input,taskId:uuid(),submissionId:uuid()}),/dispatcher_frozen/);
 assert.ok(central.list('dispatcher-export-chunk').length>1,'snapshot is split below MQTT packet size');
 const late={taskId:uuid(),submissionId:uuid(),input:{title:'not acknowledged before freeze'},dependencies:[]};submitTask(central,p.projectId,late);
 await drain();assert.equal(runtimes[1].queue(p.projectId).get(late.taskId),null);
 for(let i=0;i<12&&central.get('dispatcher-transfer',p.projectId).phase!=='completed';i++){await manager.tick();await drain();}
 assert.equal(central.get('dispatcher-transfer',p.projectId).phase,'completed');assert.equal(manager.begin(p.projectId,members[1].registrationId,begin.transferId).phase,'completed','lost final response cannot start a second transfer');assert.equal(f.cleaned,1);assert.ok(f.roles.get(members[0].registrationId).has('unrelated-project-role'));
 assert.equal(a.list('queue-task').length,0);assert.equal(a.get('dispatcher-control',p.projectId).state,'retired');
 assert.equal(b.get('project-routing',p.projectId).epoch,2);assert.equal(b.get('dispatcher-control',p.projectId).state,'active');
 assert.equal(runtimes[2].queue(p.projectId).get(input.taskId).input.description,input.input.description);
 assert.equal(runtimes[2].queue(p.projectId).get(late.taskId).input.title,late.input.title);
 assert.equal(central.list('dispatcher-export-chunk').length,0);assert.equal(central.get('dispatcher-transfer-snapshot',p.projectId),null);
 assert.ok(f.roles.get(members[1].registrationId).has(dispatcherRole(b.get('project-routing',p.projectId))));
 assert.equal(a.list('dispatcher-barrier').length,0);assert.equal(b.list('dispatcher-barrier').length,0);
});
test('busy or unavailable source is not replaced; abort removes staged barriers and delayed controls stay obsolete',async t=>{
 const {central,a,b,p,members,manager,runtimes,drain}=fixture(t);
 const task={taskId:uuid(),submissionId:uuid(),input:{title:'busy'},target:{kind:'pool'},queueClass:'normal',dependencies:[]};runtimes[1].queue(p.projectId).submit(task);
 const original=runtimes[1].queue(p.projectId).get(task.taskId);a.put('queue-task',`${p.projectId}:${task.taskId}`,{...original,state:'active',executionId:uuid(),ownerWorkerId:members[1].workerId});
 const started=manager.begin(p.projectId,members[1].registrationId);await drain();await drain();
 assert.equal(central.get('dispatcher-transfer',p.projectId).phase,'aborted');assert.equal(a.list('dispatcher-barrier').length,0);assert.equal(b.list('dispatcher-barrier').length,0);
 const delayed={type:'dispatcher.barrier',projectId:p.projectId,sender:{kind:'central',id:central.get('installation','self').installationId},payload:{transferId:started.transferId,fromEpoch:1}};
 assert.equal(runtimes[1].apply(delayed).outcome,'stale');
 central.put('registration',members[0].registrationId,{...central.get('registration',members[0].registrationId),presence:{state:'offline'}});
 assert.throws(()=>manager.begin(p.projectId,members[1].registrationId),/erreichbar/);
 assert.equal(central.get('project-routing',p.projectId).epoch,1);
});
