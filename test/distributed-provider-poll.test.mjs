import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { ProjectExecutor } from '../lib/distributed/executor.mjs';
import { DistributedRuntime } from '../lib/distributed/runtime.mjs';

function fixture(t){const root=fs.mkdtempSync('/tmp/ardai-issue-poll-'),store=new InstallationStore(root);initializeWorker(store);t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true});});return store;}
function task(store,issueId='10001'){
 const task={projectId:crypto.randomUUID(),taskId:crypto.randomUUID(),source:{provider:'jira',issueId}};
 const key=`${task.projectId}:${task.taskId}`;store.put('worker-task',key,task);store.put('local-handoff',key,{projectId:task.projectId,taskId:task.taskId,payload:{content:'saved'}});return{task,key};
}
const link={connection:null,online:false,flush:async()=>{}};
test('background Jira reads detect Done and reopening without treating Done as Git completion',async t=>{
 const store=fixture(t),{key}=task(store),executor=new ProjectExecutor(store),runtime=new DistributedRuntime(store,link,{adapter:executor});
 const now=Date.now();let category='done',updated=new Date(now).toISOString(),calls=0;
 executor.configuration=()=>({jiraBudget:{key:'account'},jira:{request:async()=>{calls++;return{fields:{status:{statusCategory:{key:category}},updated}};}}});
 await executor.pollIssueChanges(now);assert.equal(calls,1);assert.equal(store.get('local-handoff',key),null);assert.equal(store.get('handoff-cycle',key).deleted,true);
 assert.equal(store.list('execution').length,0,'Jira Done alone creates no completed execution');
 await executor.pollIssueChanges(now+1000);assert.equal(calls,1,'fresh status is not polled again');
 category='new';updated=new Date(now+60000).toISOString();await executor.pollIssueChanges(now+5*60000+1);
 assert.equal(calls,2);assert.deepEqual(store.get('handoff-cycle',key),{cycle:2,deleted:false});
 await runtime.close();
});
test('same account and issue share a status read across projects; unavailable provider budget waits',async t=>{
 const store=fixture(t),first=task(store),second=task(store),executor=new ProjectExecutor(store),now=Date.now();let calls=0,observed=0;
 executor.onIssueStatus=()=>{observed++;};
 executor.configuration=()=>({jiraBudget:{key:'shared'},jira:{request:async()=>{calls++;return{fields:{status:{statusCategory:{key:'new'}},updated:new Date(now).toISOString()}};}}});
 store.put('provider-budget','shared',{notBefore:now+1000});await executor.pollIssueChanges(now);assert.equal(calls,0);
 await executor.pollIssueChanges(now+2000);await executor.pollIssueChanges(now+2000);
 assert.equal(calls,1);assert.equal(observed,2);assert.ok(store.get('jira-poll',first.key));assert.ok(store.get('jira-poll',second.key));
});
test('failed background checks back off and do not block local pause or runtime ticks',async t=>{
 const store=fixture(t),{key}=task(store),executor=new ProjectExecutor(store),now=Date.now();let calls=0;
 executor.configuration=()=>({jiraBudget:{key:'limited'},jira:{request:async()=>{calls++;throw Object.assign(new Error('limit'),{retryAfterMs:10*60000});}}});
 await executor.pollIssueChanges(now);await executor.pollIssueChanges(now+5*60000+1);assert.equal(calls,1);assert.equal(store.get('jira-poll',key).retryAt,now+10*60000);
 let release;const runtime=new DistributedRuntime(store,link,{adapter:{pollIssueChanges:()=>new Promise(r=>{release=r;})}});
 await runtime.tick();await new Promise(r=>setImmediate(r));assert.ok(release);
 runtime.capacity.pause(true);await runtime.tick();assert.equal(runtime.capacity.freeToStart(),false);
 release();await runtime.close();
});
