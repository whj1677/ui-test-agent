import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {projectAutomation} from '../server/project-automation.mjs';
import {caseAutomation} from '../server/build/candidate-trials.mjs';
import {BuildTaskStore} from '../server/build/store.mjs';
import {CaseLibraryStore} from '../server/cases/store.mjs';
import {contentHash} from '../server/cases/excel.mjs';
import {developmentBundle} from '../server/build/development-bundle.mjs';
import {createWorkbenchServer} from '../server/app.mjs';

async function fixture(t){
  const parent=fileURLToPath(new URL('../.local/',import.meta.url));
  const root=await fs.mkdtemp(path.join(parent,'project-automation-test-'));
  t.after(async()=>{assert.equal(path.dirname(root),path.resolve(parent));assert.ok(path.basename(root).startsWith('project-automation-test-'));await fs.rm(root,{recursive:true,force:true});});
  const store=new BuildTaskStore(path.join(root,'tasks')),caseStore=new CaseLibraryStore(path.join(root,'cases'));
  await store.init();await caseStore.init();
  let project=await caseStore.createProject({name:'readiness regression'});
  const cases=Array.from({length:77},(_,i)=>{
    const content={external_id:'CHECK-'+i,title:'case '+i,case_type:i===76?'BACKEND':'UI',status:'CONFIRMED',steps:[{order:1,action:'observe',expected:'expected'}]};
    return {case_id:'case-'+randomUUID(),current_version:1,versions:[{version:1,content,content_sha256:contentHash(content)}]};
  });
  project=await caseStore.updateProject(project.project_id,project.revision,p=>({...p,cases}));
  const item=cases[0],taskId='build-'+randomUUID();
  await store.createTask({task_id:taskId,source:{project_id:project.project_id,case_id:item.case_id,case_version:1,content_sha256:item.versions[0].content_sha256},files:[],candidates:[],environment_ref:{environment_id:'engineering'},active_attempt_id:null});
  const final=path.join(store.taskDirectory(taskId),'development/final');await fs.mkdir(final,{recursive:true});
  await fs.writeFile(path.join(final,'candidate.spec.mjs'),"import './helper.mjs';\n");await fs.writeFile(path.join(final,'helper.mjs'),'export const value=1;\n');
  const bundle=await developmentBundle(final,{validate:false});
  await store.updateTask(taskId,p=>({...p,development:{submission:{bundle}},candidates:[{version:1,sha256:bundle.files.find(f=>f.path==='candidate.spec.mjs').sha256,bundle}]}));
  const selection={project_id:project.project_id,case_id:item.case_id,case_version:1,content_sha256:item.versions[0].content_sha256,source_task_id:taskId,candidate_version:1,bundle_sha256:bundle.sha256,environment_id:'engineering'};
  let scans=0,backendReads=0;
  const originalList=store.listTasks.bind(store);store.listTasks=()=>{scans++;return originalList();};
  const manager={store,caseStore,candidateTrialAuthorizations:[{...selection,lanes:['normal']}],candidateTrialEnvironments:[{id:'engineering',check:async()=>{}}],developmentEnvironments:[]};
  manager.caseAutomation=(...args)=>caseAutomation(manager,...args);
  const backendManager={automation:async(pid,cid,v)=>{assert.equal(pid,project.project_id);assert.equal(cid,cases[76].case_id);assert.equal(v,1);backendReads++;return {candidates:[{reason:'BACKEND_PLAN_REVIEW_REQUIRED'}]};}};
  const read=options=>projectAutomation({caseStore,buildManager:manager,backendManager,projectId:project.project_id,revision:project.revision,...options});
  return {root,final,project,caseStore,store,manager,backendManager,read,counts:()=>({scans,backendReads})};
}

test('77-case readiness reads the task list once and retains actual candidate hash and backend rejection checks',async t=>{
  const f=await fixture(t),value=await f.read();
  assert.equal(value.items.length,77);assert.equal(value.project_revision,f.project.revision);
  assert.deepEqual(f.counts(),{scans:1,backendReads:1});
  assert.deepEqual(value.items[0].automation,await f.manager.caseAutomation(f.project.project_id,f.project.cases[0].case_id,1));
  assert.equal(value.items[0].automation.candidates[0].reason,null);
  assert.equal(value.items[76].automation.candidates[0].reason,'BACKEND_PLAN_REVIEW_REQUIRED');
  await fs.writeFile(path.join(f.final,'helper.mjs'),'changed helper');
  const changed=await f.read();
  assert.equal(changed.items[0].automation.candidates[0].reason,'TRIAL_BUNDLE_CHANGED');
  assert.equal(f.counts().scans,3); // aggregate, exact old single-item parity, aggregate again
});

test('stale project revisions and mid-read project changes cannot return readiness for an obsolete snapshot',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.read({revision:f.project.revision-1}),/CASE_PROJECT_REVISION_CONFLICT/);
  assert.equal(f.counts().scans,0);
  const original=f.store.listTasks.bind(f.store);
  f.store.listTasks=async()=>{await f.caseStore.updateProject(f.project.project_id,f.project.revision,p=>({...p,name:'changed during read'}));return original();};
  await assert.rejects(f.read(),/CASE_PROJECT_REVISION_CONFLICT/);
});

test('cancelled navigation stops the remaining candidate reads instead of returning an empty ready list',async t=>{
  const f=await fixture(t);let cancelled=false,calls=0;
  const original=f.manager.caseAutomation;
  f.manager.caseAutomation=async(...args)=>{calls++;const value=await original(...args);cancelled=true;return value;};
  assert.equal(await f.read({isCancelled:()=>cancelled}),null);
  assert.equal(calls,1);assert.deepEqual(f.counts(),{scans:1,backendReads:0});
});

test('aggregate GET binds project revision and returns equivalent scoped results without a listening workbench',async t=>{
  const f=await fixture(t),server=createWorkbenchServer({caseStore:f.caseStore,buildManager:f.manager,backendManager:f.backendManager});
  const request=revision=>new Promise(resolve=>{
    const input=Readable.from([]);Object.assign(input,{url:`/api/case-library/projects/${f.project.project_id}/automation?revision=${revision}`,method:'GET',headers:{host:'127.0.0.1:4322'}});
    const output=new EventEmitter();output.writeHead=status=>{output.status=status;};output.end=body=>{output.emit('finish');resolve({status:output.status,body:JSON.parse(String(body))});};
    server.emit('request',input,output);
  });
  assert.equal((await request(f.project.revision)).body.items.length,77);
  assert.equal((await request(f.project.revision-1)).status,409);
  assert.equal((await request('invalid')).status,400);
});
