import { updateMaintenance } from '../lib/distributed/updates.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { InstallationStore } from '../lib/distributed/store.mjs';
import { initializeWorker } from '../lib/distributed/registry.mjs';
import { createProject, bindProject } from '../lib/distributed/projects.mjs';
import { serveInstallation } from '../lib/distributed/service.mjs';
import { submitTask } from '../lib/distributed/management.mjs';

const git=(...args)=>execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
async function until(fn){for(let i=0;i<400;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}assert.fail('two-project execution did not reach expected state');}
for (const sharedLogin of [false, true]) test('one standalone worker executes two projects with real agent processes, separate Git pushes and '+(sharedLogin?'shared worker login':'private environments'), {timeout:20000},async t=>{
 const root=fs.mkdtempSync('/tmp/ardai-multi-project-'),store=new InstallationStore(path.join(root,'installation'));initializeWorker(store);
 if(sharedLogin){const auth=path.join(store.root,'agent-environments','_worker','codex','.codex');fs.mkdirSync(auth,{recursive:true});fs.writeFileSync(path.join(auth,'auth.json'),'{}');}
 const release=path.join(root,'release'),projects=[];let service;
 t.after(async()=>{fs.writeFileSync(release,'stop');await service?.close();store.close();fs.rmSync(root,{recursive:true,force:true});});
 for(const [label,agent] of [['A','codex'],['B','claude']]){
  const folder=path.join(root,label);fs.mkdirSync(folder);const remote=path.join(folder,'remote.git'),seed=path.join(folder,'seed'),clone=path.join(folder,'clone');
  git('init','--bare','-q','--initial-branch=main',remote);git('init','-q','--initial-branch=main',seed);
  git('-C',seed,'config','user.name','Test');git('-C',seed,'config','user.email','test@example.org');
  fs.writeFileSync(path.join(seed,'README.md'),label);git('-C',seed,'add','.');git('-C',seed,'commit','-qm','Initial');git('-C',seed,'branch','integration');
  git('-C',seed,'remote','add','origin',remote);git('-C',seed,'push','-q','--all','origin');git('clone','-q',remote,clone);
  const url=`https://example.org/${label}.git`;git('-C',clone,'remote','set-url','origin',url);
  const fake=path.join(folder,'agent.mjs'),secrets=path.join(folder,'environment.json'),agents=path.join(folder,'agents.json');
  fs.writeFileSync(fake,`import fs from 'node:fs';if(process.env.CODEX_API_KEY!==${JSON.stringify('test-key-'+label)})throw Error('wrong project environment');fs.writeFileSync(${JSON.stringify('implemented-'+label+'.txt')},process.env.HOME);for(let i=0;i<1500&&!fs.existsSync(${JSON.stringify(release)});i++)await new Promise(r=>setTimeout(r,5));fs.writeFileSync('.ardai/.orchestrator-run/result.json',JSON.stringify({status:'done',tests:[],questions:[]}));console.log(JSON.stringify({type:'turn.completed'}));`);
  fs.writeFileSync(secrets,JSON.stringify({CODEX_API_KEY:'test-key-'+label,GIT_AUTHOR_NAME:'Test',GIT_COMMITTER_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.org',GIT_COMMITTER_EMAIL:'test@example.org'}));
  fs.writeFileSync(agents,JSON.stringify({agents:{[agent]:{kind:'codex',command:process.execPath,args:[fake],enabled:true}}}));
  const p=createProject(store,{name:label,repository:{url,baseBranch:'main',integrationBranch:'integration'}});
  bindProject(store,p.projectId,{clone,worktrees:path.join(folder,'worktrees'),secretsFile:secrets,agentConfigFile:agents});
  git('-C',clone,'config',`url.${remote}.insteadOf`,url);projects.push({...p,label,agent,remote});
 }
 service=await serveInstallation(store,{port:0,host:'127.0.0.1',env:{},slots:2,log:()=>{}});
 for(const p of projects)submitTask(store,p.projectId,{taskId:crypto.randomUUID(),submissionId:crypto.randomUUID(),input:{id:'TASK-'+p.label,title:'Project '+p.label},dependencies:[],agentPreference:p.agent});
 await until(()=>store.list('execution').filter(e=>e.state==='running').length===2);
 assert.equal(service.runtime.capacity.busy().length,2);assert.equal(service.runtime.capacity.free(),0);
 const updateJob=crypto.randomUUID();if(sharedLogin){updateMaintenance(store,updateJob);assert.equal(service.runtime.capacity.freeToStart(),false);assert.equal(service.runtime.capacity.busy().length,2,'update does not stop running agents');}
 fs.writeFileSync(release,'continue');await until(()=>store.list('execution').filter(e=>e.state==='completed').length===2);
 for(const p of projects){
  const home=git('--git-dir',p.remote,'show',`integration:implemented-${p.label}.txt`);
  assert.equal(home,sharedLogin?path.join(store.root,'agent-environments','_worker','codex'):path.join(store.root,'agent-environments',p.projectId,p.agent));
  const files=git('--git-dir',p.remote,'ls-tree','-r','--name-only','integration');
  assert.ok(!files.includes('implemented-'+(p.label==='A'?'B':'A')+'.txt'));
 }
 if(sharedLogin){assert.equal(service.runtime.capacity.free(),0,'update fence remains after agents finish');updateMaintenance(store,updateJob,true);assert.equal(service.runtime.capacity.free(),2);}
 assert.equal(store.get('connection','central'),null);assert.equal(store.pending().length,0);
});
