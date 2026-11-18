import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { createProject, assignProject } from '../lib/distributed/projects.mjs';
import { configureDispatcher } from '../lib/distributed/routing.mjs';
import { submitTask, pauseWorker } from '../lib/distributed/management.mjs';
import { DistributedRuntime } from '../lib/distributed/runtime.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';

const uuid=()=>crypto.randomUUID();
const definition={name:'Example',repository:{url:'https://example.org/repo.git',baseBranch:'main',integrationBranch:'integration'}};
function fixture(t,central=false){
 const root=fs.mkdtempSync('/tmp/ardai-management-'),store=new InstallationStore(root);
 if(central)store.put('installation','self',{role:'central',installationId:uuid()});else initializeWorker(store);
 const project=createProject(store,definition);
 t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true});});return{store,project};
}
const task=()=>({taskId:uuid(),submissionId:uuid(),input:{title:'Example task'},dependencies:[]});
test('central submission persists once, validates membership and rejects altered retries before MQTT',t=>{
 const {store,project}=fixture(t,true),registrationId=uuid(),workerId=uuid();
 store.put('registration',registrationId,{registrationId,workerId,state:'active'});
 assignProject(store,project.projectId,registrationId);
 store.put('project-routing',project.projectId,{epoch:1,dispatcherId:workerId,dispatcherRegistrationId:registrationId,members:[{workerId,registrationId}]});
 const input={...task(),input:{title:'Example task',preferredAgent:'claude'}},before=store.pending().length;
 const first=submitTask(store,project.projectId,input);
 assert.deepEqual(submitTask(store,project.projectId,input),first);
 assert.equal(store.pending().length,before+1);
 assert.equal(store.pending().at(-1).message.payload.agentPreference,'claude','ticket preference is forwarded unchanged');
 assert.throws(()=>submitTask(store,project.projectId,{...input,input:{title:'Changed'}}),/Konflikt/);
 assert.throws(()=>submitTask(store,project.projectId,{...task(),target:{kind:'worker',workerId:uuid()}}),/nicht zugeordnet/);
 assert.throws(()=>submitTask(store,project.projectId,{...task(),resume:{commit:'a'.repeat(40)}}),/gesicherte Freigabe/);
});
test('ordered remote pause commands and worker replies cannot regress; readiness updates after work drains',async t=>{
 const {store:central}=fixture(t,true),{store:worker}=fixture(t),self=worker.get('installation','self'),registrationId=uuid();
 central.put('registration',registrationId,{registrationId,workerId:self.workerId,state:'active'});
 const paused={registrationId,desired:'paused',requestId:uuid()};pauseWorker(central,paused);pauseWorker(central,paused);
 pauseWorker(central,{registrationId,desired:'active',requestId:uuid()});
 const messages=central.pending().map(r=>r.message);assert.equal(messages.length,2);assert.equal(messages[1].revision,2);
 const centralId=central.get('installation','self').installationId;
 const link={online:false,connection:{installationId:centralId},sender:()=>({kind:'worker',id:self.workerId}),context:()=>({registrationId}),flush:async()=>{}};
 const runtime=new DistributedRuntime(worker,link);runtime.apply(messages[1]);assert.equal(runtime.apply(messages[0]).outcome,'stale');
 assert.equal(worker.get('worker-control','pause').paused,false);
 const c=new DistributedRuntime(central,{});
 const reply={type:'worker.pause.result',sender:{id:self.workerId},revision:2,payload:{effective:'paused',readyToStop:true}};
 c.apply(reply);assert.equal(c.apply({...reply,revision:1,payload:{effective:'active'}}).outcome,'stale');
 assert.equal(central.get('worker-pause',self.workerId).readyToStop,true);
 await runtime.close();await c.close();
});
test('dispatcher membership revisions prevent delayed configuration regression and concurrent overwrite',async t=>{
 const {store,project}=fixture(t,true),a=uuid(),b=uuid();
 for(const id of [a,b])store.put('registration',id,{registrationId:id,workerId:uuid(),state:'active',capabilities:['project-commands-v2']});
 assignProject(store,project.projectId,a);
 const security={ensure:async()=>{},command:async()=>({client:{roles:[]}})};
 const initial=await configureDispatcher(store,security,project.projectId,a);
 assignProject(store,project.projectId,b);
 const updated=await configureDispatcher(store,security,project.projectId,a);assert.equal(updated.revision,2);
 const {store:worker}=fixture(t),runtime=new DistributedRuntime(worker,{connection:{installationId:store.get('installation','self').installationId}});
 worker.put('project',project.projectId,store.get('project',project.projectId));
 const msg=r=>({type:'project.dispatcher',projectId:project.projectId,sender:{kind:'central'},payload:r});
 runtime.apply(msg(updated));assert.equal(runtime.apply(msg(initial)).outcome,'stale');
 assert.equal(worker.get('project-routing',project.projectId).members.length,2);
 const outcomes=await Promise.allSettled([configureDispatcher(store,security,project.projectId,a),configureDispatcher(store,security,project.projectId,a)]);
 assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);await runtime.close();
});
test('worker web APIs create local work, edit with CAS, pause and configure shared capacity without a broker',async t=>{
 const {store,project}=fixture(t);
 const service=await serveInstallation(store,{port:0,host:'127.0.0.1',env:{},log:()=>{}});t.after(()=>service.close());
 const token=store.get('private','ui-token').value;
 const call=async(action,body,auth=true)=>fetch(new URL('/api/'+action,service.url),{method:'POST',headers:auth?{'X-Orchestrator-Token':token}:{},body:JSON.stringify(body)});
 assert.equal((await call('distributed-submit',{projectId:project.projectId,task:task()},false)).status,403);
 const input=task();assert.equal((await call('distributed-submit',{projectId:project.projectId,task:input})).status,200);
 assert.equal((await call('distributed-submit',{projectId:project.projectId,task:input})).status,200);assert.equal(store.list('local-task').length,1);
 assert.equal(service.status().tasks.find(t=>t.taskId===input.taskId).state,'queued');
 assert.equal((await call('distributed-task-control',{projectId:project.projectId,taskId:input.taskId,desired:'paused'})).status,200);
 assert.equal(store.get('local-task',`${project.projectId}:${input.taskId}`).paused,true);
 assert.equal((await call('distributed-task-control',{projectId:project.projectId,taskId:input.taskId,desired:'active'})).status,200);
 assert.equal(store.get('local-task',`${project.projectId}:${input.taskId}`).paused,false);
 assert.equal((await call('distributed-project-update',{projectId:project.projectId,expectedRevision:1,definition:{...definition,name:'Edited'}})).status,200);
 assert.equal((await call('distributed-project-update',{projectId:project.projectId,expectedRevision:1,definition})).status,400);
 assert.equal(store.get('project',project.projectId).definition.name,'Edited');
 await call('distributed-worker-control',{desired:'paused'});assert.equal(service.status().paused,true);
 assert.equal(service.status().readyToStop,true);
 assert.equal((await call('distributed-worker-capacity',{slots:3})).status,200);assert.equal(store.get('worker-settings','capacity').slots,3);
 assert.equal((await call('distributed-worker-capacity',{slots:0})).status,400);
 assert.equal((await call('distributed-project-assign',{projectId:project.projectId,registrationId:uuid()})).status,400);
 const html=await fetch(service.url).then(r=>r.text());assert.match(html,/id="submit-task-form"/);assert.match(html,/id="edit-project-form"/);
});

test('management UI keeps drafts on concurrent edits and reuses IDs after a lost submission response',async t=>{
 const {store,project}=fixture(t);
 const service=await serveInstallation(store,{port:0,host:'127.0.0.1',env:{},log:()=>{}});t.after(()=>service.close());
 const html=await fetch(service.url).then(r=>r.text()),state=service.status();
 class Element {constructor(){this.value='';this.children=[];}replaceChildren(){this.children=[];}append(c){this.children.push(c);}reset(){}showModal(){}}
 const ids=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],new Element()]));
 const posts=[];let refresh,failSubmit=true;
 vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],{
  document:{getElementById:id=>ids[id]||null,createElement:()=>new Element()},localStorage:{getItem:()=>null},
  crypto:{getRandomValues:bytes=>crypto.webcrypto.getRandomValues(bytes)},setInterval:fn=>{refresh=fn;},confirm:()=>false,
  fetch:async(url,init)=>{if(init.method==='POST'){posts.push({url,body:JSON.parse(init.body)});if(url==='api/distributed-submit'&&failSubmit){failSubmit=false;return{ok:false,json:async()=>({message:'Antwort verloren'})};}return{ok:true,json:async()=>({message:'Gespeichert'})};}return{ok:true,json:async()=>state};}
 });
 await new Promise(r=>setImmediate(r));assert.equal(posts.length,0);
 ids['edit-project'].value=project.projectId;ids['edit-project'].onchange();ids['edit-name'].value='Unsaved draft';
 state.projects[0].revision=2;await refresh();assert.equal(ids['edit-name'].value,'Unsaved draft');assert.match(ids['edit-version'].textContent,/inzwischen geändert/);
 await ids['edit-project-form'].onsubmit({preventDefault(){}});assert.equal(posts[0].body.expectedRevision,1);assert.equal(posts[0].body.definition.name,'Unsaved draft');
 ids['submit-project'].value=project.projectId;ids['submit-title'].value='Run once';
 await ids['submit-task-form'].onsubmit({preventDefault(){}});await ids['submit-task-form'].onsubmit({preventDefault(){}});
 const submissions=posts.filter(p=>p.url==='api/distributed-submit');assert.equal(submissions.length,2);
 assert.equal(submissions[0].body.task.submissionId,submissions[1].body.task.submissionId);
 assert.equal(submissions[0].body.task.taskId,submissions[1].body.task.taskId);
 const before=posts.length;ids['worker-force'].onclick();assert.equal(posts.length,before,'declining force confirmation changes nothing');
});

test('source loss during planned handoff preserves explicit target and further pause after normal grace and verification',async t=>{
 const {store,project}=fixture(t,true),sourceId=uuid(),targetId=uuid(),sourceReg=uuid(),targetReg=uuid(),executionId=uuid(),taskId=uuid();
 const route={projectId:project.projectId,epoch:1,dispatcherId:targetId,dispatcherRegistrationId:targetReg,members:[{workerId:sourceId,registrationId:sourceReg},{workerId:targetId,registrationId:targetReg}]};
 store.put('project-routing',project.projectId,route);
 store.put('registration',sourceReg,{registrationId:sourceReg,workerId:sourceId,state:'active',presence:{state:'offline',observedAt:new Date(Date.now()-16*60000).toISOString()}});
 store.put('registration',targetReg,{registrationId:targetReg,workerId:targetId,state:'active',presence:{state:'online'},availability:{projects:[project.projectId]}});
 const record={projectId:project.projectId,taskId,executionId,ownerWorkerId:sourceId,state:'active',revision:5,target:{kind:'worker',workerId:sourceId},transferIntent:{target:{kind:'worker',workerId:targetId},paused:true,changeBinding:true}};
 store.put('task-view',`${project.projectId}:${taskId}`,record);
 const centralId=store.get('installation','self').installationId;
 const runtime=new DistributedRuntime(store,{online:true,base:'test',sender:()=>({kind:'central',id:centralId}),context:()=>({})});
 runtime.auditOffline();const request=store.list('verification')[0];assert.ok(request);assert.equal(request.paused,true);
 runtime.apply({type:'task.verify.result',sender:{kind:'worker',id:targetId},payload:{requestId:store.db.prepare("SELECT id FROM records WHERE scope='verification'").get().id,result:{checks:{jira:true,git:true,ownership:true,completed:false},resume:null}}});
 const outgoing=store.pending().find(r=>r.message.type==='task.reassign').message;
 assert.equal(outgoing.payload.target.workerId,targetId);assert.equal(outgoing.payload.paused,true);assert.equal(outgoing.payload.manualBindingChange,true);
 await runtime.close();
});

test('resolved conflict acknowledgements cannot delete newer evidence or resurrect a delayed old notice',async t=>{
 const {store}=fixture(t,true),runtime=new DistributedRuntime(store,{}),workerId=uuid(),projectId=uuid(),taskId=uuid();
 const notice=fingerprint=>({type:'conflict.notice',projectId,taskId,sender:{id:workerId},payload:{fingerprint,code:'ownership_conflict',evidence:{branch:'task/EX-1'}}});
 const clear=fingerprint=>({type:'conflict.clear',projectId,taskId,sender:{id:workerId},payload:{fingerprint}});
 runtime.apply(clear('a'.repeat(64)));assert.equal(runtime.apply(notice('a'.repeat(64))).outcome,'stale');
 runtime.apply(notice('b'.repeat(64)));runtime.apply(clear('a'.repeat(64)));
 assert.equal(store.list('conflict')[0].fingerprint,'b'.repeat(64));await runtime.close();
});

test('Jira submission belongs to the selected project and carries ticket preference without secret fields',t=>{
 const {store}=fixture(t),project=createProject(store,{...definition,jira:{baseUrl:'https://example.atlassian.net',cloudId:'cloud-test',projectKey:'EX'}});
 const input={...task(),input:{title:'Jira task',preferredAgent:'claude'},source:{provider:'jira',issueId:'EX-123'}};
 const accepted=submitTask(store,project.projectId,input);assert.equal(accepted.source.issueKey,'EX-123');assert.equal(accepted.source.siteId,'cloud-test');assert.equal(accepted.agentPreference,'claude');
 assert.throws(()=>submitTask(store,project.projectId,{...task(),source:{provider:'jira',issueId:'OTHER-1'}}),/nicht zum konfigurierten/);
 assert.throws(()=>submitTask(store,project.projectId,{...task(),source:{provider:'jira',issueId:'EX-1',token:'not-a-real-token'}}),/Aufgabenursprung/);
 assert.equal(store.list('local-task').length,1);
});
