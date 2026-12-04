import {createWorkbenchServer} from '../server/app.mjs';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createPaths } from '../server/paths.mjs';
import { WorkbenchStore } from '../server/store.mjs';
import { BuildTaskStore } from '../server/build/store.mjs';
import { BuildTaskManager } from '../server/build/manager.mjs';
import { CaseLibraryStore } from '../server/cases/store.mjs';
import { contentHash } from '../server/cases/excel.mjs';
import { digest } from '../server/build/development-session.mjs';
import { developmentBundle } from '../server/build/development-bundle.mjs';
import { BatchManager } from '../server/batches.mjs';

async function fixture(t, waitForCancel = false) {
  const root = await fs.mkdtemp(fileURLToPath(new URL('../.local/candidate-trial-test-', import.meta.url)));
  const paths = createPaths({localRoot:root}), store = new BuildTaskStore(paths.buildTasksRoot), runStore = new WorkbenchStore(paths.dataRoot), caseStore = new CaseLibraryStore(paths.caseLibraryRoot);
  await store.init(); await runStore.init(); await caseStore.init();
  const project = await caseStore.createProject({name:'trial engineering'}), caseId=`case-${randomUUID()}`, taskId=`build-${randomUUID()}`;
  const content={external_id:'ENGINEERING',title:'one',status:'CONFIRMED',steps:[{order:1,action:'observe',expected:'good'}]};
  await caseStore.updateProject(project.project_id,1,p=>({...p,cases:[{case_id:caseId,current_version:1,versions:[{version:1,content,content_sha256:contentHash(content)}]}]}));
  await store.createTask({task_id:taskId,source:{project_id:project.project_id,case_id:caseId,case_version:1,content_sha256:contentHash(content),external_id:content.external_id},files:[],candidates:[],environment_ref:{environment_id:'engineering'},active_attempt_id:null});
  const final=path.join(store.taskDirectory(taskId),'development/final');await fs.mkdir(final,{recursive:true});
  await fs.writeFile(path.join(final,'candidate.spec.mjs'),"import './helper.mjs';\n");await fs.writeFile(path.join(final,'helper.mjs'),'export const value = 1;\n');
  const bundle=await developmentBundle(final,{validate:false});
  await store.updateTask(taskId,r=>({...r,development:{submission:{bundle},self_tests:[]},candidates:[{version:1,sha256:bundle.files.find(f=>f.path==='candidate.spec.mjs').sha256,bundle,trial_runs:[]}]}));
  const request={project_id:project.project_id,case_id:caseId,case_version:1,content_sha256:contentHash(content),source_task_id:taskId,candidate_version:1,bundle_sha256:bundle.sha256,environment_id:'engineering',lane:'normal',request_id:`request-${randomUUID()}`};
  let executes=0,releases=0;
  const options={paths,store,runStore,caseStore,candidateTrialAuthorizations:[{...request,lanes:['normal']}],candidateTrialEnvironments:[{id:'engineering',check:async()=>{},acquire:async()=>({url:'http://127.0.0.1:1',identity:{id:'engineering-owned'},release:async()=>{releases++;}})}],adapter:{verifyCandidate:async({runDirectory,signal,candidatePath})=>{
    executes++;assert.equal(await fs.readFile(path.join(path.dirname(candidatePath),'helper.mjs'),'utf8'),'export const value = 1;\n');
    if(waitForCancel&&!signal.aborted)await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    await fs.mkdir(runDirectory,{recursive:true});const reportPath=path.join(runDirectory,'playwright-report.json');
    await fs.writeFile(reportPath,JSON.stringify({suites:[{specs:[{title:'one',tests:[{expectedStatus:'passed',results:[{status:'passed',steps:[{title:'CASE_STEP_1',category:'test.step',duration:1}]}]}]}]}],stats:{expected:1,unexpected:0,skipped:0,flaky:0}}));
    return {reportPath,process:{exitCode:0,termination:signal.aborted?'cancelled':null}};
  },runHarnessTask:()=>{throw Error('MODEL_MUST_NOT_START');}}};
  const manager=new BuildTaskManager(options);t.after(async()=>{if(manager.active)await manager.stopCandidateTrial(manager.active.runId);await manager.settle();await fs.rm(root,{recursive:true,force:true});});
  return {root,final,store,runStore,caseStore,project,request,manager,options,counts:()=>({executes,releases})};
}


async function batchFixture(t,cancel=false){const f=await fixture(t,cancel);f.batches=new BatchManager({root:path.join(f.root,'batches'),buildManager:f.manager,caseStore:f.caseStore,runStore:f.runStore});await f.batches.init();return f;}
const input=f=>({project_id:f.project.project_id,scope:'single',case_ids:[f.request.case_id],software_version:'engineering-v1'});
const receipt={request_id:'engineering-request-123',allow_partial:true};
test('batch concurrent replay, frozen versions, software label and no model',async t=>{
 const f=await batchFixture(t);const b=await f.batches.preview(input(f));
 const current=await f.caseStore.getProject(f.project.project_id);await f.caseStore.updateProject(current.project_id,current.revision,p=>({...p,cases:p.cases.map(c=>({...c,current_version:2,versions:[...c.versions,{version:2,content:{...c.versions[0].content,title:'v2'},content_sha256:contentHash({...c.versions[0].content,title:'v2'})}]}))}));
 const [a,r]=await Promise.all([f.batches.start(b.batch_id,b.project_id,receipt),f.batches.start(b.batch_id,b.project_id,receipt)]);assert.equal(a.batch_id,r.batch_id);await f.batches.completion;
 const done=await f.batches.get(b.batch_id);assert.equal(done.items[0].result,'PASSED');assert.equal(done.items[0].case_version,1);assert.equal(f.counts().executes,1);
 const run=await f.runStore.getRun(done.items[0].run_id);assert.equal(run.software_version,'engineering-v1');assert.equal(run.model_calls,0);assert.equal(run.approval_status,'NOT_APPROVED');
 const next=await f.batches.preview(input(f));assert.equal(next.items[0].reason,'CASE_VERSION_NOT_APPLICABLE');assert.equal(next.items[0].case_version,2);
 await assert.rejects(f.batches.get(b.batch_id,'another-project'),/PROJECT/);await assert.rejects(f.batches.start(b.batch_id,b.project_id,{...receipt,request_id:'different-request'}),/CONFLICT/);
});
test('whole project retains missing scripts and requires partial consent',async t=>{
 const f=await batchFixture(t);const p=await f.caseStore.getProject(f.project.project_id);await f.caseStore.updateProject(p.project_id,p.revision,x=>({...x,cases:[...x.cases,{...x.cases[0],case_id:'case-missing-script'}]}));
 const b=await f.batches.preview({...input(f),scope:'project'});assert.equal(b.items.length,2);assert.equal(b.items[1].reason,'SCRIPT_MISSING');
 await assert.rejects(f.batches.start(b.batch_id,b.project_id,{...receipt,allow_partial:false}),/PARTIAL/);await f.batches.start(b.batch_id,b.project_id,receipt);await f.batches.completion;const d=await f.batches.get(b.batch_id);assert.equal(d.items[1].state,'BLOCKED');assert.equal(f.counts().executes,1);
 await assert.rejects(f.batches.preview({...input(f),case_ids:['other-case']}),/CROSS_PROJECT/);
});
test('requirements rejection is separate from PASSED, explicit diagnostic only',async t=>{
 const f=await batchFixture(t);f.manager.requirementReviews=[{...f.request,requirements_status:'NOT_ACCEPTED_ACTION_CHANGED',finding:'changed action'}];const b=await f.batches.preview(input(f));assert.equal(b.items[0].reason,'REQUIREMENTS_REJECTED_DIAGNOSTIC_ONLY');
 await assert.rejects(f.manager.startCandidateTrial(f.request),/DIAGNOSTIC/);const diagnostic=await f.batches.preview({...input(f),mode:'diagnostic'});await f.batches.start(diagnostic.batch_id,diagnostic.project_id,receipt);await f.batches.completion;assert.equal((await f.batches.get(diagnostic.batch_id)).items[0].result,'PASSED');
});
test('cancel stops owned run and remaining queue; restart never replays',async t=>{
 const f=await batchFixture(t,true);const b=await f.batches.preview(input(f));await f.batches.start(b.batch_id,b.project_id,receipt);while(!f.counts().executes)await new Promise(r=>setTimeout(r,5));await f.batches.stop(b.batch_id,b.project_id);await f.batches.completion;assert.equal((await f.batches.get(b.batch_id)).state,'CANCELLED');assert.ok((await f.batches.get(b.batch_id)).cancel_requested_at);
 const pending=await f.batches.preview(input(f));pending.state='RUNNING';await f.batches.save(pending);await f.batches.init();assert.equal((await f.batches.get(pending.batch_id)).state,'INTERRUPTED');assert.equal(f.counts().executes,1);
});
test('changed helper rejects admission; restored bytes can retry same request',async t=>{
 const f=await batchFixture(t);const b=await f.batches.preview(input(f));
 await fs.writeFile(path.join(f.final,'helper.mjs'),'changed');
 await assert.rejects(f.batches.start(b.batch_id,b.project_id,receipt),/BUNDLE_CHANGED/);
 assert.equal(f.counts().executes,0);assert.equal((await f.batches.get(b.batch_id)).state,'PREVIEW');
 await fs.writeFile(path.join(f.final,'helper.mjs'),'export const value = 1;\n');
 await f.batches.start(b.batch_id,b.project_id,receipt);await f.batches.completion;assert.equal(f.counts().executes,1);
});
test('automatic preflight is read-only, invalid input and zero runnable cannot start',async t=>{
 const f=await batchFixture(t);const preview=await f.batches.preview(input(f),{persist:false});
 assert.equal(preview.batch_id,null);assert.equal(preview.items[0].state,'QUEUED');assert.equal((await f.batches.list()).length,0);
 await assert.rejects(f.batches.preview({...input(f),software_version:'x'.repeat(161)},{persist:false}),/REQUEST_INVALID/);
 f.manager.candidateTrialAuthorizations=[];const blocked=await f.batches.preview(input(f));
 assert.equal(blocked.items[0].reason,'TRIAL_NOT_AUTHORIZED');await assert.rejects(f.batches.start(blocked.batch_id,blocked.project_id,receipt),/NO_RUNNABLE/);assert.equal(f.counts().executes,0);
});
test('changed authorization and environment are checked again before admission',async t=>{
 const f=await batchFixture(t);const b=await f.batches.preview(input(f));const auth=f.manager.candidateTrialAuthorizations;
 f.manager.candidateTrialAuthorizations=[];await assert.rejects(f.batches.start(b.batch_id,b.project_id,receipt),/NOT_AUTHORIZED/);
 f.manager.candidateTrialAuthorizations=auth;const env=f.manager.candidateTrialEnvironments[0];env.configurationIdentity={revision:2};
 await assert.rejects(f.batches.start(b.batch_id,b.project_id,receipt),/ENVIRONMENT_CONFIGURATION_CHANGED/);
 delete env.configurationIdentity;await f.batches.start(b.batch_id,b.project_id,receipt);await f.batches.completion;assert.equal(f.counts().executes,1);
});

test('whole-project explicit script choice resolves ambiguity and freezes that version',async t=>{
 const f=await batchFixture(t);
 await f.store.updateTask(f.request.source_task_id,task=>({...task,candidates:[...task.candidates,{...structuredClone(task.candidates[0]),version:2}]}));
 f.manager.candidateTrialAuthorizations.push({...f.manager.candidateTrialAuthorizations[0],candidate_version:2});
 const request={...input(f),scope:'project'};
 const ambiguous=await f.batches.preview(request,{persist:false});
 assert.equal(ambiguous.items[0].reason,'SCRIPT_SELECTION_REQUIRED');
 const automation=await f.manager.caseAutomation(f.project.project_id,f.request.case_id,1);
 const chosen=automation.candidates.find(c=>c.selection.candidate_version===2).selection;
 const b=await f.batches.preview({...request,selections:[chosen]});
 assert.equal(b.items[0].reason,null);assert.deepEqual(b.items[0].selection,chosen);
 const invalid=await f.batches.preview({...request,selections:[{...chosen,bundle_sha256:'A'.repeat(64)}]},{persist:false});
 assert.equal(invalid.items[0].state,'BLOCKED');
 await f.batches.start(b.batch_id,b.project_id,{...receipt,allow_partial:false});await f.batches.completion;
 const done=await f.batches.get(b.batch_id),run=await f.runStore.getRun(done.items[0].run_id);
 assert.equal(run.candidate_version,2);assert.equal(run.bundle_sha256,chosen.bundle_sha256);
 assert.equal(run.model_calls,0);assert.equal(f.counts().executes,1);
});

test('freeze and start have distinct project-scoped receipts and replay independently',async t=>{
  const f=await batchFixture(t);
  const request={...input(f),preview_request_id:'preview-receipt-123'};
  assert.deepEqual(await f.batches.requestReceipt(request.project_id,request.preview_request_id),{status:'NOT_FOUND',task:null});
  const freeze=f.batches.preview(request);
  assert.equal((await f.batches.requestReceipt(request.project_id,request.preview_request_id)).status,'STARTING');
  const b=await freeze;
  assert.equal((await f.batches.preview(request)).batch_id,b.batch_id);
  await assert.rejects(f.batches.preview({...request,software_version:'changed'}),/CONFLICT/);
  await assert.rejects(f.batches.start(b.batch_id,b.project_id,{...receipt,request_id:b.preview_request_id}),/CONFLICT/);
  const start=f.batches.start(b.batch_id,b.project_id,receipt);
  assert.equal((await f.batches.requestReceipt(b.project_id,receipt.request_id)).status,'STARTING');
  await start;await f.batches.completion;
  for(const id of [b.preview_request_id,receipt.request_id]){
    assert.equal((await f.batches.requestReceipt(b.project_id,id)).task.batch_id,b.batch_id);
    assert.equal((await f.batches.requestReceipt('other-project',id)).status,'NOT_FOUND');
  }
  assert.equal((await f.batches.list()).length,1);assert.equal(f.counts().executes,1);
});

test('stop during item validation aborts before a failed STOPPING write and launches zero runs',async t=>{
  const f=await batchFixture(t), b=await f.batches.preview(input(f));
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  f.batches.validateEnvironment=async()=>{if(f.batches.active){entered.resolve();await release.promise;}};
  const save=f.batches.save.bind(f.batches);
  f.batches.save=async value=>{
    if(value.state==='STOPPING'){
      assert.equal(f.batches.active.controller.signal.aborted,true);
      throw Error('STOP_WRITE_FAILED');
    }
    return save(value);
  };
  await f.batches.start(b.batch_id,b.project_id,receipt);
  await entered.promise;
  await assert.rejects(f.batches.stop(b.batch_id,b.project_id),/STOP_WRITE_FAILED/);
  release.resolve();await f.batches.completion;
  const done=await f.batches.get(b.batch_id);
  assert.equal(done.state,'CANCELLED');assert.equal(done.items[0].state,'NOT_RUN');
  assert.equal(done.items[0].run_id,undefined);assert.equal(f.counts().executes,0);
});

test('cancelling a child awaiting its environment lease prevents browser dispatch',async t=>{
  const f=await batchFixture(t), b=await f.batches.preview(input(f));
  const env=f.manager.candidateTrialEnvironments[0],acquire=env.acquire;
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  env.acquire=async lane=>{entered.resolve();await release.promise;return acquire(lane);};
  await f.batches.start(b.batch_id,b.project_id,receipt);
  await entered.promise;
  const stop=f.batches.stop(b.batch_id,b.project_id);
  release.resolve();await stop;await f.batches.completion;
  assert.equal(f.counts().executes,0);
  assert.equal((await f.batches.get(b.batch_id)).state,'CANCELLED');
});

async function routeRequest(server,path,method='GET',body={}){
  const req=Readable.from(method==='POST'?[Buffer.from(JSON.stringify(body))]:[]);
  Object.assign(req,{url:'/api/case-library/projects/p/'+path,method,headers:{host:'127.0.0.1:4322',origin:'http://127.0.0.1:4322','content-type':'application/json'}});
  return new Promise(resolve=>{
    const res=new EventEmitter();
    res.writeHead=status=>{res.status=status;};
    res.end=bytes=>{res.emit('finish');resolve([res.status,JSON.parse(String(bytes))]);};
    server.emit('request',req,res);
  });
}

test('HTTP receipt reads stay project scoped and STOP_UNCONFIRMED tasks can reconcile while degraded',async()=>{
  const seen=[];
  const receipt=(project,id)=>{seen.push([project,id]);return {status:'STARTING',task:null};};
  const server=createWorkbenchServer({batchManager:{requestReceipt:receipt},nativeDshManager:{storageFault:true,
    requestReceipt:receipt,reconcileStop:(project,id)=>{seen.push([project,id]);return {id,status:'CANCELLED'};}}});
  const request=(...args)=>routeRequest(server,...args);
  for(const kind of ['batches','native-dsh'])assert.deepEqual(await request(kind+'/requests/receipt'),[200,{status:'STARTING',task:null}]);
  assert.deepEqual(await request('native-dsh/tasks/locked/reconcile-stop','POST'),[202,{id:'locked',status:'CANCELLED'}]);
  assert.deepEqual(seen,[['p','receipt'],['p','receipt'],['p','locked']]);
});

test('a running candidate receives cancellation before the STOPPING write can fail',async t=>{
  const f=await batchFixture(t,true), batch=await f.batches.preview(input(f));
  await f.batches.start(batch.batch_id,batch.project_id,receipt);
  while(!f.counts().executes)await new Promise(resolve=>setTimeout(resolve,5));
  const stop=f.manager.stopCandidateTrial.bind(f.manager),save=f.batches.save.bind(f.batches);
  let notified, failed=false;
  f.manager.stopCandidateTrial=id=>{notified=id;return stop(id);};
  f.batches.save=async value=>{
    if(value.state==='STOPPING' && !failed){
      failed=true;
      assert.equal(notified,f.manager.active.runId);
      assert.equal(f.batches.active.controller.signal.aborted,true);
      throw Error('STOP_WRITE_FAILED');
    }
    return save(value);
  };
  await assert.rejects(f.batches.stop(batch.batch_id,batch.project_id),/STOP_WRITE_FAILED/);
  await f.batches.completion;
  const saved=await f.batches.get(batch.batch_id);
  assert.equal(saved.items[0].run_id,notified);assert.equal(saved.state,'CANCELLED');
  assert.equal(f.counts().executes,1);
});

test('stopping a batch during replay preserves its saved trial verdict', async t => {
  const f = await batchFixture(t);
  const entered = Promise.withResolvers();
  f.manager.renderReplay = async ({ signal }) => {
    entered.resolve();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    throw Error('STEP_REPLAY_CANCELLED');
  };
  const batch = await f.batches.preview(input(f));
  await f.batches.start(batch.batch_id, batch.project_id, receipt);
  await entered.promise;
  const before = await f.runStore.getRun(f.manager.active.runId);
  assert.equal(before.business_verdict_settled, true);
  assert.equal(before.complete_pass, true);
  await f.batches.stop(batch.batch_id, batch.project_id);
  await f.batches.completion;
  const done = await f.batches.get(batch.batch_id);
  const run = await f.runStore.getRun(before.run_id);
  assert.equal(run.execution_status, 'FINISHED');
  assert.equal(run.evidence_error, 'STEP_REPLAY_CANCELLED');
  assert.equal(run.evidence_status, 'INCOMPLETE');
  assert.equal(done.items[0].state, 'FINISHED');
  assert.equal(done.items[0].result, 'PASSED');
  assert.equal(done.items[0].complete_pass, true);
});

test('large JSON budgets are scoped to batch admission, native reruns and generation',async()=>{
  const rows=Array.from({length:200},(_,i)=>({case_id:'case-'+i,case_version:1,content_sha256:'a'.repeat(64)}));
  const submitted=body=>({count:body.items.length});
  const native=(_project,body)=>submitted(body);
  const server=createWorkbenchServer({batchManager:{preview:submitted},nativeDshManager:{previewRerun:native,createRerun:native,create:native}});
  assert.ok(Buffer.byteLength(JSON.stringify({items:rows}))>16*1024);
  for(const [route,status] of [['batches/preflight',200],['batches',200],['native-dsh/reruns/preflight',200],['native-dsh/reruns',202],['native-dsh/tasks',202]]){
    assert.deepEqual(await routeRequest(server,route,'POST',{items:rows}),[status,{count:200}]);
    const limit=route==='native-dsh/tasks'?256*1024:8*1024*1024;
    const exact={items:rows,pad:''};
    exact.pad='x'.repeat(limit-Buffer.byteLength(JSON.stringify(exact)));
    assert.deepEqual(await routeRequest(server,route,'POST',exact),[status,{count:200}]);
    assert.equal((await routeRequest(server,route,'POST',{...exact,pad:exact.pad+'x'}))[0],413);
  }
  for(const action of ['start','stop'])assert.equal((await routeRequest(server,'batches/id/'+action,'POST',{items:rows}))[0],413);
});

test('batch preview and start each probe one shared account and environment for 51 candidate bindings',async t=>{
  const f=await batchFixture(t),{manager,caseStore,batches,request}=f, projectId=request.project_id;
  const count=51, ids=Array.from({length:count},(_,i)=>i?'mapped-'+i:request.case_id);
  const original=await caseStore.getProject(projectId);
  await caseStore.updateProject(projectId,original.revision,p=>({...p,cases:ids.map(case_id=>({...p.cases[0],case_id}))}));
  const env=manager.candidateTrialEnvironments[0], auth_requirement={environment_id:env.id,role:'qa'};
  const url='http://sut.invalid';
  env.configurationIdentity={kind:'registered-auth-target',normal_url:url};
  manager.developmentEnvironments=[{id:env.id,normal_url:url,auth_requirement}];
  await f.store.updateTask(request.source_task_id,task=>({...task,auth_requirement}));
  for(const case_id of ids.slice(1))manager.candidateTrialAuthorizations.push({...request,case_id,lanes:['normal'],source_binding:{case_id:request.case_id}});
  let reads=0,probes=0,auth=0;
  const get=caseStore.getProject.bind(caseStore);
  caseStore.getProject=async id=>{reads++;return get(id);};
  env.check=async()=>{probes++;};
  manager.authSessions={environment:()=>({origin:url}),check:async()=>{auth++;return {status:'VALID'};}};
  const preview=await batches.preview({project_id:projectId,scope:'project'});
  assert.ok(preview.items.every(i=>i.state==='QUEUED'),JSON.stringify(preview.items[0]));
  assert.equal(preview.items.length,count);assert.deepEqual([reads,probes,auth],[1,1,1]);
  batches.execute=async()=>{}; // isolate admission from the separately tested execution-time checks
  await batches.start(preview.batch_id,projectId,receipt);
  assert.deepEqual([reads,probes,auth],[2,2,2]);
});
