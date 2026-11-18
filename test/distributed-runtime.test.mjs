import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { createProject } from '../lib/distributed/projects.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';
import { pauseTask } from '../lib/distributed/management.mjs';
import { submitLocal } from '../lib/distributed/runtime.mjs';
import { processIdentity, originalProcessAlive } from '../lib/distributed/process-identity.mjs';

async function until(fn) {
  for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); }
  assert.fail('runtime did not reach expected state');
}
test('reused PIDs do not impersonate an interrupted agent after a container restart', { skip: process.platform !== 'linux' }, () => {
  const identity = processIdentity(process.pid);
  assert.ok(identity?.started);
  assert.equal(originalProcessAlive({ pid: process.pid, processIdentity: identity }), true);
  assert.equal(originalProcessAlive({ pid: process.pid, processIdentity: { ...identity, started: String(BigInt(identity.started) + 1n) } }), false);
});
test('unpaired worker executes local tasks without broker, obeys pause and resumes force-paused work', async (t) => {
  const root = fs.mkdtempSync('/tmp/ardai-local-runtime-'), store = new InstallationStore(root); initializeWorker(store);
  const project = createProject(store, { name: 'Local', repository: { url: 'https://example.org/repo.git', baseBranch: 'main', integrationBranch: 'integration' } });
  store.put('project-binding', project.projectId, { projectId: project.projectId });
  let starts = 0, stops = 0, release;
  const adapter = {
    agents: () => ['codex'], select: () => 'codex', check: async () => {},
    start: async (task, _e, onStart) => {
      starts++; onStart(123);
      if (task.input.title === 'hold' && starts === 2) return new Promise((resolve) => { release = resolve; });
      return { mergeProof: { verified: true }, publishedCommit: 'a'.repeat(40), branch: 'task/local' };
    },
    stop: () => { stops++; release?.({ publishedCommit: 'a'.repeat(40), branch: 'task/local' }); },
  };
  const service = await serveInstallation(store, { adapter, port: 0, host: '127.0.0.1', log: () => {} });
  t.after(async () => { release?.({}); await service.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const task = { taskId: crypto.randomUUID(), submissionId: crypto.randomUUID(), input: { title: 'first' }, dependencies: [] };
  service.runtime.capacity.pause(true);
  submitLocal(store, project.projectId, task); await service.runtime.tick(); assert.equal(starts, 0);
  service.runtime.capacity.pause(false); await service.runtime.tick();
  await until(() => store.list('execution')[0]?.state === 'completed');
  assert.equal(starts, 1); assert.equal(store.pending().length, 0);
  assert.equal(submitLocal(store, project.projectId, task).state, 'completed');
  const hold = { ...task, taskId: crypto.randomUUID(), submissionId: crypto.randomUUID(), input: { title: 'hold' } };
  submitLocal(store, project.projectId, hold); await service.runtime.tick();
  await until(() => starts === 2);
  service.runtime.capacity.pause(true); await service.runtime.tick(); assert.equal(stops, 0, 'normal pause never stops running work');
  service.runtime.capacity.pause(true, true); await service.runtime.tick();
  await until(() => !service.runtime.active.size);
  assert.equal(service.status().readyToStop, true);
  service.runtime.capacity.pause(false); await service.runtime.tick();
  await until(() => starts === 3 && !service.runtime.active.size);
  assert.equal(store.get('local-task', `${project.projectId}:${hold.taskId}`).state, 'completed');
});

test('direct local ownership conflicts are visible and require explicit retry after successful reconciliation',async(t)=>{
 const root=fs.mkdtempSync('/tmp/ardai-local-conflict-'),store=new InstallationStore(root);initializeWorker(store);
 const project=createProject(store,{name:'Example',repository:{url:'https://example.org/repo.git',baseBranch:'main',integrationBranch:'integration'}});
 let checks=0,starts=0,resolved=false;
 const adapter={agents:()=>['codex'],select:()=> 'codex',check:async()=>{checks++;if(!resolved)throw Object.assign(new Error('ownership_conflict'),{evidence:{branch:'task/EX-1',commit:'a'.repeat(40)}});},start:async(_t,_e,onStart)=>{starts++;onStart(0);return{mergeProof:{verified:true}};}};
 const service=await serveInstallation(store,{adapter,host:'127.0.0.1',port:0,env:{},log:()=>{}});
 t.after(async()=>{await service.close();store.close();fs.rmSync(root,{recursive:true,force:true});});
 const task={taskId:crypto.randomUUID(),submissionId:crypto.randomUUID(),input:{title:'conflict'},dependencies:[]};submitLocal(store,project.projectId,task);
 await service.runtime.tick();await service.runtime.tick();assert.equal(checks,1);assert.equal(starts,0);assert.equal(service.status().conflicts[0].code,'ownership_conflict');
 assert.equal(service.status().tasks[0].state,'reconciliation_required');
 resolved=true;pauseTask(store,project.projectId,task.taskId,'active');await service.runtime.tick();
 await until(()=>starts===1&&!service.runtime.active.size);assert.equal(service.status().conflicts.length,0);
});
test('unavailable providers do not cause direct local fetch retries on every tick',async(t)=>{
 const root=fs.mkdtempSync('/tmp/ardai-local-provider-wait-'),store=new InstallationStore(root);initializeWorker(store);
 const project=createProject(store,{name:'Example',repository:{url:'https://example.org/repo.git',baseBranch:'main',integrationBranch:'integration'}});let checks=0;
 const adapter={agents:()=>['codex'],select:()=> 'codex',check:async()=>{checks++;throw new Error('provider unavailable');}};
 const service=await serveInstallation(store,{adapter,host:'127.0.0.1',port:0,env:{},log:()=>{}});
 t.after(async()=>{await service.close();store.close();fs.rmSync(root,{recursive:true,force:true});});
 const task={taskId:crypto.randomUUID(),submissionId:crypto.randomUUID(),input:{title:'wait'},dependencies:[]};submitLocal(store,project.projectId,task);
 await service.runtime.tick();await service.runtime.tick();assert.equal(checks,1);
 assert.equal(store.get('local-task',`${project.projectId}:${task.taskId}`).lastError,'provider_unavailable');
 pauseTask(store,project.projectId,task.taskId,'active');await service.runtime.tick();assert.equal(checks,2,'explicit activation may request another guarded check');
});
