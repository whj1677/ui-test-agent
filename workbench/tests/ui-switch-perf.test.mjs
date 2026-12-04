import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { randomUUID, createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { createWorkbenchServer } from '../server/app.mjs';
import { ProjectEnvironments } from '../server/project-environments.mjs';
import { ProjectTargetAccess } from '../server/project-target-access.mjs';
import { projectAutomation } from '../server/project-automation.mjs';
import { ScriptOperations } from '../server/script-operations.mjs';
import { caseAutomation } from '../server/build/candidate-trials.mjs';
import { developmentBundle } from '../server/build/development-bundle.mjs';
import { contentHash } from '../server/cases/excel.mjs';
import { importedScriptDrafts } from '../server/cases/script-package.mjs';
import { NativeDshManager } from '../server/native-dsh/manager.mjs';
import { nativeTaskProgress } from '../web-v2/native-console-view.js';
import { testProgressView } from '../web-v2/project-test-progress.js';
import { api, onApiMutation } from '../web-v2/api.js';
import { ReportSnapshots } from '../server/report-snapshots.mjs';
import { nativeReportRecords } from '../server/native-dsh/report-records.mjs';
import { renderReports } from '../web-v2/reports.js';

const id = 'project-' + randomUUID(), base = '/api/case-library/projects/' + id;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const app = await fs.readFile(new URL('../web-v2/app.js', import.meta.url), 'utf8');
const slice = (start, end) => {
  const i = app.indexOf(start), j = app.indexOf(end, i + 1);
  assert.ok(i >= 0 && j > i);
  return app.slice(i, j);
};
async function directory(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ui-switch-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
function routes(options) {
  const handle = createWorkbenchServer(options).listeners('request')[0];
  return async (url, body) => {
    const request = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      method: body ? 'POST' : 'GET', url, headers: { host: '127.0.0.1:4322',
        ...(body ? {origin:'http://127.0.0.1:4322','content-type':'application/json'} : {}) },
    });
    const response = new EventEmitter();
    let result;
    response.writeHead = status => { response.statusCode = status; };
    response.end = body => { result = JSON.parse(body); response.emit('finish'); };
    await handle(request, response);
    assert.ok([200,201].includes(response.statusCode), JSON.stringify(result));
    return result;
  };
}

test('all three catalogs defer a stalled target, refresh live, and reuse only a fresh exact identity', async t => {
  const env = { id:'startup', validation_mode:'normal-only', normal_url:'http://127.0.0.1:1/' };
  let calls = 0, reason = 'unreachable';
  const trial = { id:env.id, configurationIdentity:{kind:'registered-static-html'}, async check() {
    calls++;
    if (reason === 'stalled') await new Promise(resolve => setTimeout(resolve, 250));
    if (reason) throw Error(reason);
  } };
  const buildManager = { developmentEnvironments:[env], candidateTrialEnvironments:[trial] };
  const caseStore = { getProject: async () => ({project_id:id}) };
  const environments = new ProjectEnvironments({buildManager, caseStore, root:await directory(t), backendManager:{all:async()=>[]}});
  buildManager.projectEnvironments = environments;
  environments.binding = async () => ({project_id:id, ui_environment_id:env.id, ui_identity:await environments.identity(id,'ui',env.id)});
  const targets = new ProjectTargetAccess({buildManager, caseStore, root:environments.file});
  targets.read = async () => ({targets:[{project_id:id, environment_id:env.id}]});
  const get = routes({caseStore,buildManager,projectEnvironments:environments,projectTargetAccess:targets});
  const endpoints = [
    [base+'/environment?', data=>data.ui], [base+'/targets?', data=>data.targets[0]],
    ['/api/script-environments?project_id='+id+'&', data=>data.environments[0]],
  ];
  reason = 'stalled';
  for (const [url, row] of endpoints) {
    const start = performance.now(), saved = row(await get(url+'probe=0'));
    assert.ok(performance.now()-start < 100, url);
    assert.deepEqual([saved.readiness_deferred,saved.ready,saved.reason],[true,false,null]);
  }
  assert.equal(calls,0);
  for (const [url, row] of endpoints) {
    reason = 'unreachable';
    const before = calls, fresh = row(await get(url+'refresh=1'));
    assert.equal(calls,before+1);
    assert.deepEqual([fresh.ready,fresh.reason],[false,reason]);
    const cached = row(await get(url+'probe=0'));
    assert.deepEqual([cached.checked_at,cached.reason,cached.probe_cached],[fresh.checked_at,reason,true]);
    assert.equal(calls,before+1);
    reason = null;
    assert.equal(row(await get(url)).ready,true);
    assert.equal(calls,before+2);
    env.normal_url += 'x';
    assert.equal(row(await get(url+'probe=0')).readiness_deferred,true);
  }
  await get(endpoints[0][0]+'refresh=1');
  const originalNow = Date.now();
  t.mock.method(Date,'now',()=>originalNow+15001);
  assert.equal((await get(endpoints[0][0]+'probe=0')).ui.readiness_deferred,true);
});

test('target, binding and login writes immediately invalidate displayed readiness', async t => {
  const root=await directory(t), caseStore={getProject:async()=>({project_id:id})};
  const buildManager={developmentEnvironments:[],candidateTrialEnvironments:[]};
  const projectTargetAccess=new ProjectTargetAccess({root,caseStore,buildManager});
  const projectEnvironments=new ProjectEnvironments({root,caseStore,buildManager,backendManager:{all:async()=>[]}});
  Object.assign(buildManager,{projectTargetAccess,projectEnvironments});
  const request=routes({caseStore,buildManager,projectTargetAccess,projectEnvironments,
    authSessions:{environment(){},async clear(){return {status:'NOT_LOGGED_IN'};}}});
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:200}));
  const body={name:'Target',entry_url:'http://127.0.0.1:1/',path_prefix:'/',operator:'operator',confirm_non_production:true};
  const target=await request(base+'/targets',body);
  const binding={revision:0,ui_environment_id:target.environment_id,backend_environment_id:null};
  const read=async query=>(await request(base+'/environment?'+query)).ui;
  await request(base+'/environment',binding);
  for (const write of [
    ()=>request(base+'/targets',{...body,name:'Second'}),
    ()=>request(base+'/environment',{...binding,revision:1}),
    ()=>request(base+'/auth/clear',{environment_id:target.environment_id,role:'tester'}),
  ]) {
    assert.equal((await read('refresh=1')).ready,true);
    assert.equal((await read('probe=0')).probe_cached,true);
    await write();
    assert.deepEqual((await read('probe=0')).readiness_deferred,true);
  }
});

test('ten frozen candidates share one target and role check per automation or generation preflight', async t => {
  const root = await directory(t), final = path.join(root,'development','final');
  await fs.mkdir(final,{recursive:true});
  await fs.writeFile(path.join(final,'candidate.spec.mjs'),"import './helper.mjs';");
  await fs.writeFile(path.join(final,'helper.mjs'),'export const value = 1;');
  const bundle = await developmentBundle(final,{validate:false});
  const project = {project_id:id,revision:1,cases:Array.from({length:10},(_,i)=>{
    const content = {external_id:'T'+i,title:'Case '+i,case_type:'UI',status:'CONFIRMED',steps:[]};
    return {case_id:'c'+i,current_version:1,versions:[{version:1,content,content_sha256:contentHash(content)}]};
  })};
  const auth = {environment_id:'target',role:'tester'}, origin='http://127.0.0.1:1';
  const tasks = project.cases.map(item=>({task_id:item.case_id,source:{project_id:id,case_id:item.case_id,case_version:1,
    content_sha256:item.versions[0].content_sha256},environment_ref:{environment_id:'target'},auth_requirement:auth,
    verification_status:'TECHNICAL_VALIDATION_PASSED',development:{submission:{bundle}},files:[],
    candidates:[{version:1,bundle,sha256:bundle.files.find(f=>f.path==='candidate.spec.mjs').sha256}]}));
  let probes=0, sessions=0;
  const caseStore={getProject:async()=>project};
  const env = {id:'target',normal_url:origin+'/',validation_mode:'normal-only',auth_requirement:auth};
  const manager={caseStore,userInitiatedOperations:true,developmentEnvironments:[env],candidateTrialAuthorizations:[],
    store:{root,taskDirectory:()=>root,listTasks:async()=>tasks,getTask:async key=>tasks.find(task=>task.task_id===key)},
    candidateTrialEnvironments:[{id:'target',configurationIdentity:{kind:'registered-auth-target',normal_url:env.normal_url},
      check:async()=>{probes++;}}],
    authSessions:{environment:()=>({origin}),check:async()=>{sessions++;return {status:'VALID'};}}};
  manager.caseAutomation=(...args)=>caseAutomation(manager,...args);
  const overview=()=>projectAutomation({caseStore,buildManager:manager,projectId:id,revision:1});
  assert.deepEqual((await overview()).items.map(row=>row.automation.candidates[0].reason),Array(10).fill(null));
  assert.deepEqual([probes,sessions],[1,1]);
  const scripts = new ScriptOperations({root,caseStore,buildManager:manager});
  const preflight = await scripts.preflight(id,{mode:'generate',environment_id:'target',
    items:project.cases.map(item=>({case_id:item.case_id,case_version:1}))});
  assert.deepEqual(preflight.items.map(row=>row.reason),Array(10).fill('SCRIPT_ALREADY_EXISTS'));
  assert.deepEqual([probes,sessions],[2,2]);
  await fs.writeFile(path.join(final,'helper.mjs'),'changed');
  assert.ok((await overview()).items.every(row=>row.automation.candidates[0].reason==='TRIAL_BUNDLE_CHANGED'));
});

test('terminal progress and task summaries read no frozen files and never display an unverified pass', async t => {
  const root=await directory(t), caseId='one', external='TC1', entry='specs/TC1.spec.mjs';
  const content={external_id:external,title:'Case one'}, contentSha=contentHash(content);
  const project={project_id:id,cases:[{case_id:caseId,current_version:1,versions:[{version:1,content,content_sha256:contentSha}]}]};
  const manager=new NativeDshManager({root,caseStore:{getProject:async()=>project}});
  const taskId='native-'+randomUUID(), runId='run-'+randomUUID();
  const dir=path.join(root,id,'runs',runId);
  await fs.mkdir(path.join(dir,'snapshot','specs'),{recursive:true});
  const files=[{path:entry,bytes:1,sha256:sha('x')},{path:'helper.mjs',bytes:1,sha256:sha('y')}];
  const run={id:runId,case_id:caseId,external_id:external,entry,purpose:'case',counts_for_case:true,status:'PASSED',
    script_sha256:sha('x'),bundle_sha256:sha(JSON.stringify(files))};
  await fs.writeFile(path.join(dir,'source-manifest.json'),JSON.stringify({...run,case_id:external,files}));
  await fs.writeFile(path.join(dir,'snapshot',entry),'x');
  await fs.writeFile(path.join(dir,'snapshot','helper.mjs'),'z');
  const task={id:taskId,project_id:id,status:'COMPLETED',error:'LOW_DISK',disk_budget:{free_bytes:0},runs:[
    {...run,id:'run-'+randomUUID(),purpose:undefined},run],items:[{case_id:caseId,case_version:1,external_id:external,
      content,content_sha256:contentSha,status:'PASSED'}]};
  await fs.writeFile(path.join(root,id,'session.json'),JSON.stringify({project_id:id,tasks:[task]}));
  const reads=[],read=fs.readFile;
  t.mock.method(fs,'readFile',async function(file,...args){reads.push(path.basename(file));return read(file,...args);});
  const get=routes({nativeDshManager:manager});
  const summary=(await get(base+'/native-dsh/tasks?view=summary')).tasks[0];
  const progress=await get(base+'/native-dsh/tasks/'+taskId+'?view=progress');
  assert.deepEqual(reads,['session.json','session.json']);
  for(const row of [summary,progress]){
    assert.equal(row.error,'LOW_DISK'); assert.deepEqual(row.disk_budget,task.disk_budget);
    assert.equal(row.results_unverified,true);
    const view=testProgressView(row);
    assert.deepEqual([view.executed,view.passed,view.failed],[null,null,null]);
    assert.equal(nativeTaskProgress(row).passed,null);
  }
  const verified=await manager.console(id,{summary:true});
  assert.equal(verified.records.find(r=>r.run_id===runId).source.reason,'SOURCE_FILE_MISMATCH');
  assert.ok(reads.includes('helper.mjs'));
});

test('scoped drafts never inspect packages belonging to another case or version', () => {
  const excluded={get imported_scripts(){assert.fail('out-of-scope package inspected');}};
  const selected={case_id:'selected',versions:[{version:1,get imported_scripts(){return excluded.imported_scripts;}},
    {version:2,imported_scripts:[]}]};
  const other={case_id:'other',get versions(){assert.fail('out-of-scope case inspected');}};
  assert.deepEqual(importedScriptDrafts({cases:[other,selected]},{caseId:'selected',caseVersion:2}),[]);
});

test('navigation aborts combined reads before timeout and leaves the header transport independent', async () => {
  const route=new AbortController(), timeout=new AbortController(), requests=[];
  const context=vm.createContext({AbortController,navigationReadController:route,document:{querySelector(){}},
    onApiMutation(){}, trackProjectTests:(_host,request)=>request,
    requestApi:(_path,options)=>{requests.push(options.signal);return new Promise(()=>{});}});
  vm.runInContext(slice('async function api(', 'const loading = document.querySelector'),context);
  const page=context.api('/api/script-environments',{signal:timeout.signal});
  vm.runInContext("projectProgress('/header',{signal:undefined})",context);
  route.abort();
  await assert.rejects(page,{name:'AbortError'});
  assert.equal(requests[0].aborted,true);assert.equal(requests[1],undefined);
  assert.equal(timeout.signal.aborted,false);
});

test('report preview shares one verified summary and snapshot creation requests full records again', async t => {
  const modes=[], tasks=[{task_id:'native-one',status:'COMPLETED'}];
  const manager={console:async(projectId,{summary})=>{
    assert.equal(projectId,id); modes.push(summary);
    return {project_id:id,records:[],tasks};
  }};
  let releaseRecords;
  const ordinary=new Promise(resolve=>{releaseRecords=resolve;});
  const project={project_id:id,name:'Reports',cases:[]};
  const reports=new ReportSnapshots({root:await directory(t),caseStore:{getProject:async()=>project},
    records:()=>ordinary,nativeRecords:(projectId,options)=>nativeReportRecords(manager,projectId,options)});
  const preview=reports.latestPreview(id,'latest_per_case');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(modes,[true]);
  releaseRecords([]);
  assert.deepEqual((await preview).native_tasks,tasks);
  const snapshot=await reports.create(id,{scope:'project_latest',group_key:'latest_per_case',request_id:'report-test'});
  assert.equal(snapshot.project.project_id,id);
  assert.deepEqual(modes,[true,false]);
});

test('reports abort every initial read on route leave before render returns its disposer',async t=>{
  const route=new AbortController(), signals=[], paints=[];
  t.mock.method(globalThis,'fetch',(_url,options)=>{signals.push(options.signal);return new Promise(()=>{});});
  const render=renderReports({project:{project_id:id},query:new URLSearchParams(),signal:route.signal,showPage:html=>paints.push(html)});
  assert.equal(signals.length,4);
  route.abort();
  (await render)();
  assert.ok(signals.every(signal=>signal.aborted));assert.equal(paints.length,1);
});

test('same-project cache expires at five seconds and a write from another view immediately invalidates it',async t=>{
  let unsubscribe, now=10000;
  t.after(()=>unsubscribe?.());
  const context=vm.createContext({onApiMutation:fn=>{unsubscribe=onApiMutation(fn);},Date:{now:()=>now},
    requestedRoute:{projectId:id,query:new URLSearchParams()},force:false});
  vm.runInContext(slice('const state = {','const app = document.querySelector')+
    slice('  const reuseProject =','  if (!reuseProject()'),context);
  const cached=()=>vm.runInContext('reuseProject()',context);
  vm.runInContext('state.project={project_id:requestedRoute.projectId}; state.projectLoadedAt=Date.now()',context);
  assert.equal(cached(),true);
  now+=5001;assert.equal(cached(),false);now--;
  context.requestedRoute.query.set('assistant_import','1');assert.equal(cached(),false);
  context.requestedRoute.query.delete('assistant_import');assert.equal(cached(),true);
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:204}));
  await api('/api/assistant-transfer',{method:'POST'});
  assert.equal(cached(),false);
});

