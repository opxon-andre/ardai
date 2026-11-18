import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { createProject, applyDefinition } from '../lib/distributed/projects.mjs';
import { DistributedRuntime, submitLocal } from '../lib/distributed/runtime.mjs';
import { baseTopic } from '../lib/distributed/protocol.mjs';

const uuid = () => crypto.randomUUID();
function fixture(t) {
  const root = fs.mkdtempSync('/tmp/ardai-local-handoff-'), a = new InstallationStore(root+'/a'), b = new InstallationStore(root+'/b');
  const ia = initializeWorker(a), ib = initializeWorker(b), central = uuid();
  const p = createProject(a, { name: 'Example', repository: { url: 'https://example.org/repo.git', baseBranch: 'main', integrationBranch: 'integration' } });
  const exported = { ...p, authority: { kind: 'central', id: central } };
  applyDefinition(b, { projectId: p.projectId, sender: { kind: 'central', id: central }, revision: 1, payload: exported });
  const members = [{workerId:ia.workerId,registrationId:uuid()},{workerId:ib.workerId,registrationId:uuid()}];
  const route = { projectId:p.projectId, epoch:1, dispatcherId:ia.workerId, dispatcherRegistrationId:members[0].registrationId, members };
  for(const s of [a,b]) s.put('project-routing',p.projectId,route);
  const link = (i,index) => ({ online:false, connection:{installationId:central,registrationId:members[index].registrationId}, base:baseTopic(central),
    sender:()=>({kind:'worker',id:i.workerId}),context:()=>({registrationId:members[index].registrationId}),flush:async()=>{} });
  t.after(()=>{a.close();b.close();fs.rmSync(root,{recursive:true,force:true});});
  return {a,b,p,route,la:link(ia,0),lb:link(ib,1)};
}
test('force-paused direct local task transfers only after a published commit and durable dispatcher adoption',async(t)=>{
  const {a,b,p,la,lb}=fixture(t);let started=0,finish;
  const adapter={agents:()=>['codex'],select:()=> 'codex',check:async()=>{},
    start:async(_task,_e,onStart)=>{started++;onStart(0);return new Promise(r=>{finish=r;});},
    stop:()=>finish({publishedCommit:'a'.repeat(40),branch:'task/local'})};
  const source=new DistributedRuntime(b,lb,{adapter}),dispatcher=new DistributedRuntime(a,la);
  const task={taskId:uuid(),submissionId:uuid(),input:{title:'local'},dependencies:[]};
  submitLocal(b,p.projectId,task);await source.tick();
  await new Promise(r=>setImmediate(r));assert.equal(started,1);
  source.capacity.pause(true,true);await source.tick();await new Promise(r=>setImmediate(r));
  const e=b.list('execution')[0], pending=b.pending().find(r=>r.message.type==='handoff.adopt');
  assert.equal(e.state,'handoff_pending');assert.equal(e.releaseSent,true);assert.ok(pending);
  assert.equal(dispatcher.queue(p.projectId).tasks().length,0,'destination has no job before adoption');
  // Reopening the runtime with a durable transfer in flight cannot revive its source.
  const recovered=new DistributedRuntime(b,lb,{adapter});recovered.capacity.pause(false);await recovered.tick();
  assert.equal(started,1);assert.equal(b.get('execution',e.executionId).state,'handoff_pending');
  dispatcher.apply(pending.message);dispatcher.apply(pending.message);
  assert.equal(dispatcher.queue(p.projectId).tasks().length,1);
  const queued=dispatcher.queue(p.projectId).get(task.taskId);
  assert.equal(queued.queueClass,'handoff');assert.equal(queued.resume.commit,'a'.repeat(40));assert.equal(queued.target.kind,'pool');
  const reply=a.pending().find(r=>r.message.type==='task.result').message;
  recovered.apply(reply);assert.equal(b.get('execution',e.executionId).state,'released');
  assert.equal(b.get('local-task',`${p.projectId}:${task.taskId}`).state,'released');
  await recovered.tick();assert.equal(started,1,'released local execution never starts again');
  await source.close();await recovered.close();await dispatcher.close();
});
test('failed push prevents transfer and retryPublication later releases the same local task',async(t)=>{
  const {b,p,lb}=fixture(t);let finish,retries=0;
  const adapter={agents:()=>['codex'],select:()=> 'codex',check:async()=>{},
    start:async(_task,_e,onStart)=>{onStart(0);return new Promise((_r,reject)=>{finish=reject;});},
    stop:()=>finish(new Error('push failed')),retryPublication:async()=>{retries++;return{publishedCommit:'b'.repeat(40),branch:'task/retry'};}};
  const runtime=new DistributedRuntime(b,lb,{adapter});
  submitLocal(b,p.projectId,{taskId:uuid(),submissionId:uuid(),input:{title:'retry'},dependencies:[]});
  await runtime.tick();await new Promise(r=>setImmediate(r));runtime.capacity.pause(true,true);await runtime.tick();await new Promise(r=>setImmediate(r));
  assert.equal(b.pending().some(r=>r.message.type==='handoff.adopt'),false);
  await runtime.tick();assert.equal(retries,1);assert.equal(b.pending().filter(r=>r.message.type==='handoff.adopt').length,1);
  await runtime.close();
});

test('planned handoff preserves the fixed owner until its push, then applies explicit target and paused state',async(t)=>{
 const {a,b,p,la,lb,route}=fixture(t),dispatcher=new DistributedRuntime(a,la),source=new DistributedRuntime(b,lb);
 const task={taskId:uuid(),submissionId:uuid(),input:{title:'planned'},dependencies:[],queueClass:'normal',target:{kind:'worker',workerId:lb.sender().id}};
 const q=dispatcher.queue(p.projectId);q.submit(task);
 const offered=q.offer(lb.sender().id,{availabilityId:uuid(),freeSlots:1,paused:false,projects:[p.projectId],validUntil:new Date(Date.now()+60000).toISOString()});
 const executionId=uuid();q.accept({taskId:task.taskId,workerId:lb.sender().id,executionId,offerId:offered.offer.offerId,dispatcherEpoch:1});
 b.put('execution',executionId,{executionId,projectId:p.projectId,taskId:task.taskId,agent:'codex',origin:'central',state:'running',revision:1});
 b.put('worker-task',`${p.projectId}:${task.taskId}`,{...task,projectId:p.projectId});
 const command={type:'task.handoff',sender:{kind:'central',id:la.connection.installationId},commandId:uuid(),projectId:p.projectId,taskId:task.taskId,executionId,
  payload:{target:{kind:'worker',workerId:la.sender().id},paused:true,changeBinding:false}};
 assert.throws(()=>dispatcher.apply(command),/Feste Bindung/);
 dispatcher.apply({...command,payload:{...command.payload,changeBinding:true}});
 assert.equal(q.get(task.taskId).ownerWorkerId,lb.sender().id);
 const stop=a.pending().find(r=>r.message.type==='execution.handoff').message;source.apply(stop);
 assert.equal(b.get('execution',executionId).transferRequested,command.commandId);
 assert.throws(()=>q.release(task.taskId,{executionId,workerId:lb.sender().id,branch:'task/planned',commit:'a'.repeat(40),pushConfirmed:false}),/push_failed/);
 source.releaseExecution({...b.get('execution',executionId),publishedCommit:'a'.repeat(40),branch:'task/planned'},b.get('worker-task',`${p.projectId}:${task.taskId}`));
 const release=b.pending().find(r=>r.message.type==='handoff.release').message;dispatcher.apply(release);
 const queued=q.get(task.taskId);assert.equal(queued.ownerWorkerId,null);assert.equal(queued.target.workerId,la.sender().id);assert.equal(queued.paused,true);
 assert.equal(q.offer(la.sender().id,{availabilityId:uuid(),freeSlots:1,paused:false,projects:[p.projectId],validUntil:new Date(Date.now()+60000).toISOString()}),null,'further pause is effective at destination');
 await source.close();await dispatcher.close();
});

test('local and pool tasks honor shared verified dependencies without routing local execution through central',async(t)=>{
 const {a,b,p,la,lb}=fixture(t),dispatcher=new DistributedRuntime(a,la),prerequisite=uuid(),dependent=uuid();
 const queue=dispatcher.queue(p.projectId);
 queue.submit({taskId:dependent,submissionId:uuid(),input:{title:'pool dependency'},dependencies:[prerequisite],target:{kind:'pool'},queueClass:'normal'});
 const capacity={availabilityId:uuid(),freeSlots:1,paused:false,projects:[p.projectId],validUntil:new Date(Date.now()+60000).toISOString()};
 assert.equal(queue.offer(la.sender().id,capacity),null);
 const proof={type:'dependency.status',sender:lb.sender(),registrationId:lb.connection.registrationId,projectId:p.projectId,taskId:prerequisite,revision:1,payload:{origin:'local',state:'completed'}};
 assert.throws(()=>dispatcher.apply(proof),/Abhängigkeitsbeleg/);
 dispatcher.apply({...proof,payload:{...proof.payload,mergeProof:{verified:true}}});
 assert.equal(queue.offer(la.sender().id,capacity).taskId,dependent);
 assert.throws(()=>queue.submit({taskId:prerequisite,submissionId:uuid(),input:{},dependencies:[],target:{kind:'pool'},queueClass:'normal'}),/source_conflict/);
 const completed={...queue.get(dependent),state:'completed',executionId:uuid(),mergeProof:{verified:true},revision:10};
 dispatcher.publishState(completed);
 const toSource=a.pending().find(row=>row.message.type==='dependency.status'&&row.message.recipient.id===lb.sender().id).message;
 let starts=0;
 const local=new DistributedRuntime(b,lb,{adapter:{agents:()=>['codex'],select:()=> 'codex',check:async()=>{},start:async(_task,_e,onStart)=>{starts++;onStart(0);return{mergeProof:{verified:true}};}}});
 local.apply(toSource);
 submitLocal(b,p.projectId,{taskId:uuid(),submissionId:uuid(),input:{title:'local depends on pool'},dependencies:[dependent]});
 await local.tick();await new Promise(r=>setImmediate(r));assert.equal(starts,1,'local task uses persisted pool completion even while offline');
 await local.close();await dispatcher.close();
});
