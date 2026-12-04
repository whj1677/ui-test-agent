import { errorCode } from '../web-v2/error-messages.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { renderBatchPage } from '../web-v2/batch-view.js';
import { buildExecutionListModel, executionRowSummaryHtml, filterExecutionRows, failureFeedbackHtml } from '../web-v2/execution-list.js';
import { buildFailureFeedback } from '../server/failure-feedback.mjs';

// In-memory only: no workbench, target server, login, or model is started.
const project = { project_id:'p', cases:[{ case_id:'c', external_id:'C-1', current_version:1,
  versions:[{ version:1, content:{ title:'用例', steps:[{order:1,action:'核对',expected:'查看结果'}] } }] }] };
const selection = { project_id:'p', case_id:'c', case_version:1, source_task_id:'build', candidate_version:1, bundle_sha256:'bundle' };
const batch = { project_id:'p', batch_id:'b', state:'FINISHED', created_at:'2026-10-31T00:00:00Z', items:[{
  case_id:'c', case_version:1, external_id:'C-1', title:'用例', state:'FINISHED', result:'FAILED', run_id:'r', selection,
}] };
function failedRun(error) {
  return { project_id:'p', batch_id:'b', run_id:'r', executed_case_id:'c', executed_case_version:1,
    status:'FAILED', execution_status:'FINISHED', source_build_task_id:'build', candidate_version:1, bundle_sha256:'bundle',
    frozen_case_content:{steps:[{order:1,action:'核对',expected:'查看结果'}]},
    step_coverage:{items:[{order:1,marker:'CASE_STEP_1',execution_status:'FAILED',attributed_errors:[{error}]}]} };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('PREPARING task keeps refreshing until completion, then stops polling', async t => {
  const saved = {window:globalThis.window, document:globalThis.document, setTimeout:globalThis.setTimeout, clearTimeout:globalThis.clearTimeout};
  const timers = new Map(); let timerId=0, status='PREPARING', html='', consoleReads=0;
  globalThis.window = {addEventListener(){},removeEventListener(){}};
  globalThis.document = {querySelector(selector){return selector==='#history-case-filter'?{}:null;},querySelectorAll(){return [];}};
  globalThis.setTimeout = fn => {const id=++timerId;timers.set(id,fn);return id;};
  globalThis.clearTimeout = id => timers.delete(id);
  t.after(()=>{for(const [key,value] of Object.entries(saved))value===undefined?delete globalThis[key]:globalThis[key]=value;});
  const api = async path => path.includes('?view=progress')
    ? {id:'task',task_id:'task',status,project_id:'p',items:[]}
    : path.includes('/native-dsh/console')
    ? (consoleReads++, {project_id:'p',scripts:[],records:[],tasks:[{task_id:'task',kind:'FROZEN_SCRIPT_RERUN',status,items:[]}]})
    : {batches:[]};
  const dispose = await renderBatchPage({project,query:new URLSearchParams('native_task=task'),showPage:value=>{html=value;},api,isCurrent:()=>true});
  assert.equal(consoleReads,0);
  assert.equal(timers.size,1,'an active PREPARING task must schedule a refresh');
  status='COMPLETED';const [id,fire]=timers.entries().next().value;timers.delete(id);fire();await flush();await flush();
  assert.equal(consoleReads,1);assert.match(html,/已完成/);
  assert.equal(timers.size,0,'a completed task must stop polling');dispose();
});

for (const [name,value,display] of [['null',null,'null'],['false',false,'false'],['zero',0,'0'],['empty','',/空字符串|&quot;&quot;/]]) {
  test(`trusted UI ${name} stays a recorded value in list and failure feedback`, () => {
    const error={type:'ASSERTION_MISMATCH', value_source:'PLAYWRIGHT_MATCHER_RESULT',actual_present:true,actual_recorded:true,actual:value};
    const record=failedRun(error);
    const row=buildExecutionListModel({project,batches:[batch],records:[record]}).rows[0];
    assert.equal(row.actual_recorded,true);assert.equal(row.actual,value);
    const text=executionRowSummaryHtml(row);if(display instanceof RegExp)assert.match(text,display);else assert.ok(text.includes(`实际：${display}`));
    assert.equal(filterExecutionRows([row],{issue:'with-actual'}).length,1);
    const feedback=buildFailureFeedback({record,caseContent:record.frozen_case_content});
    assert.equal(feedback.steps[0].actual_recorded,true);assert.equal(feedback.steps[0].actual,value);
  });
}

test('untrusted or explicitly absent UI actual is never presented as recorded', () => {
  for(const error of [
    {value_source:'LEGACY_PLAYWRIGHT_MESSAGE',actual_present:true,actual:'伪造的实际'},
    {value_source:'PLAYWRIGHT_MATCHER_RESULT',actual_present:false,actual:'伪造的实际'},
    {value_source:'PLAYWRIGHT_MATCHER_RESULT',actual_recorded:false,actual:'伪造的实际'},
    {value_source:'PLAYWRIGHT_MATCHER_RESULT',value_unavailable_reason:'VALUE_UNAVAILABLE',actual:'伪造的实际'},
    {value_source:'PLAYWRIGHT_MATCHER_RESULT',actual_present:true},
  ]) {
    const record=failedRun(error);
    const row=buildExecutionListModel({project,batches:[batch],records:[record]}).rows[0];
    assert.equal(row.actual_recorded,false);assert.doesNotMatch(executionRowSummaryHtml(row),/伪造的实际/);
    const feedback=buildFailureFeedback({record,caseContent:record.frozen_case_content});
    assert.equal(feedback.steps[0].actual_recorded,false);
  }
});

test('an explicitly empty expected value is not labelled missing', () => {
  // An empty case-step description is a missing requirement and cannot be confirmed;
  // here an HTTP assertion value itself is the valid empty string.
  const record={project_id:'p',run_id:'http-r',runner_kind:'HTTP_JSON',executed_case_id:'c',executed_case_version:1,
    status:'FAILED',execution_status:'FINISHED',http_evidence:{steps:[{order:1,requests:[{status:'FAILED',assertions:[{
      target:'json',pointer:'/message',status:'FAILED',expected:'',actual:'x',actual_exists:true,
    }]}]}]}};
  const row=buildExecutionListModel({project,records:[record],query:new URLSearchParams('view=history')}).rows[0];
  assert.equal(row.expected,'');
  const text=executionRowSummaryHtml(row);
  assert.match(text,/原预期：(?:&quot;&quot;|空字符串)/);
  assert.doesNotMatch(text,/原预期：未单独采集/);
});

test('a historical feedback step without a positive recorded marker cannot become trusted actual', () => {
  const run={project_id:'p',run_id:'r',executed_case_id:'c',executed_case_version:1,
    source_build_task_id:'build',candidate_version:1,bundle_sha256:'bundle',status:'FAILED'};
  run.failure_feedback={schema:'workbench/failure-feedback-v1',identity:{project_id:'p',run_id:'r',case_id:'c',case_version:1,
    source_task_id:'build',candidate_version:1,bundle_sha256:'bundle'},classification:{category:'NEEDS_ANALYSIS'},
    steps:[{order:1,status:'FAILED',expected:'核对',actual:'不能当作实测'}]};
  const html=failureFeedbackHtml(run);
  assert.match(html,/可信实际：未采集/);
  assert.doesNotMatch(html,/不能当作实测/);
});

test('a recorded missing HTTP field remains distinguishable even without an actual property', () => {
  const record={project_id:'p',run_id:'http-missing',runner_kind:'HTTP_JSON',executed_case_id:'c',executed_case_version:1,
    status:'FAILED',execution_status:'FINISHED',http_evidence:{steps:[{order:1,requests:[{status:'FAILED',assertions:[{
      target:'json',pointer:'/message',status:'FAILED',expected:'ok',actual_exists:false,
    }]}]}]}};
  const row=buildExecutionListModel({project,records:[record],query:new URLSearchParams('view=history')}).rows[0];
  assert.match(executionRowSummaryHtml(row),/字段不存在/);
  assert.equal(filterExecutionRows([row],{issue:'with-actual'}).length,1);
});

for(const stage of [1,2,3]) test(`late ${['','upload','preview','confirmation'][stage]} response does not repaint a different project`, async () => {
  // Exercise the product's actual import handlers with deferred responses, without
  // dispatching a browser or making network requests.
  const app=await fs.readFile(new URL('../web-v2/app.js',import.meta.url),'utf8');
  const source=app.slice(app.indexOf('const mappingLabels ='),app.indexOf('function fmtDate(')) +
    app.slice(app.indexOf('function short('),app.indexOf('function currentContent(')) +
    app.slice(app.indexOf('function draftFor('),app.indexOf('function resolveCaseVersion('));
  {
    const nodes=new Map(), renders=[], toasts=[];let resolve, requests=0;
    const response=new Promise(done=>{resolve=done;});
    const node=selector=>{if(selector==='#confirm-different-source')return null;if(!nodes.has(selector))nodes.set(selector,{dataset:selector==='#import-view'?{projectId:'p'}:{},isConnected:true,querySelectorAll:()=>[],files:[{name:'合成.csv'}],value:'',disabled:false,
      addEventListener(name,fn){this[name]=fn;}});return nodes.get(selector);};
    const state={importDrafts:new Map(),activeProjectId:'p',project:{project_id:'p'}};
    const location={hash:'#/projects/p/import'};
    const ctx=vm.createContext({errorCode,AbortController,setTimeout,clearTimeout,state,location,encodeURIComponent,URLSearchParams,
      setBreadcrumb(){},projectTabs(){return '';},showPage(html){renders.push(html);},toast(message){toasts.push(message);},
      messageFor:error=>error.message,document:{querySelector:node,querySelectorAll:()=>[]},
      currentNavigation:()=>{const initial=location.hash;return ()=>location.hash===initial;},
      route:()=>({raw:location.hash.slice(1),projectId:location.hash.split('/')[2]}),
      jsonOptions:body=>({method:'POST',body:JSON.stringify(body)}),uploadCaseFile:()=>{requests++;return response;},mutate:()=>{requests++;return response;},
      loadProject:async()=>{},
    });
    vm.runInContext(source,ctx);
    const draft={upload:{upload_id:'u',source_type:'case-package',package:{package_id:'pkg',case_count:1}},
      preview:stage===3?{preview_id:'preview',items:[]}:null,result:null};
    ctx.renderImport=()=>renders.push('old project repaint');
    ctx.bindImport({project_id:'p',name:'旧项目'},draft,stage);
    const button=node(stage===1?'#upload-file':stage===2?'#create-preview':'#confirm-import');
    const pending=button.click({currentTarget:button});
    assert.equal(requests,1,'the production handler must issue exactly one deferred request');
    location.hash='#/projects/q/cases';state.activeProjectId='q';state.project={project_id:'q'};
    node('#import-view').isConnected=false;
    resolve(stage===1?{upload_id:'u2'}:stage===2?{preview_id:'old-preview'}:{result:{added:1},idempotent:false});await pending;
    assert.deepEqual(renders,[],`late ${['','upload','preview','confirmation'][stage]} must not redraw another project`);
    assert.deepEqual(toasts,[],`late ${['','upload','preview','confirmation'][stage]} must not display a stale success message`);
    assert.equal(state.project.project_id,'q');
  }
});

test('same-source conflict count follows the decision and the submitted decision', async () => {
  const app=await fs.readFile(new URL('../web-v2/app.js',import.meta.url),'utf8');
  const source=app.slice(app.indexOf('const mappingLabels ='),app.indexOf('function fmtDate(')) +
    app.slice(app.indexOf('function short('),app.indexOf('function currentContent(')) +
    app.slice(app.indexOf('function draftFor('),app.indexOf('function resolveCaseVersion('));
  const nodes=new Map(), requests=[];
  const node=selector=>{if(selector==='#confirm-different-source')return null;if(!nodes.has(selector))nodes.set(selector,{
    dataset:selector==='#import-view'?{projectId:'p'}:{},isConnected:true,querySelectorAll:()=>[],disabled:false,textContent:'',
    addEventListener(name,fn){this[name]=fn;}});return nodes.get(selector);};
  const conflict={dataset:{conflict:'candidate-1'},value:'SKIP',addEventListener(name,fn){this[name]=fn;}};
  const state={importDrafts:new Map(),activeProjectId:'p',project:{project_id:'p'}};
  const ctx=vm.createContext({errorCode,AbortController,setTimeout,clearTimeout,state,encodeURIComponent,setBreadcrumb(){},projectTabs(){return '';},showPage(){},toast(){},
    messageFor:e=>e.message,route:()=>({raw:'/projects/p/import'}),
    document:{querySelector:node,querySelectorAll:selector=>selector==='[data-conflict]'?[conflict]:[]},
    jsonOptions:body=>({method:'POST',body:JSON.stringify(body)}),
    mutate:async(path,options)=>{requests.push({path,body:JSON.parse(options.body)});return {result:{added:1},idempotent:false};},
    loadProject:async()=>{},
  });
  vm.runInContext(source,ctx);ctx.renderImport=()=>{};
  const preview={preview_id:'preview',summary:{NEW:0,DUPLICATE:0,CONFLICT:1,PENDING_CLARIFICATION:0,UNIMPORTABLE:0},items:[{
    candidate_key:'candidate-1',classification:'CONFLICT',issues:[],content:{external_id:'T-1',title:'用例',steps:[]},source_location:{sheet:'用例',row:2},
  }]};
  const draft={upload:{upload_id:'u'},preview,result:null,decisions:{}};
  ctx.bindImport({project_id:'p'},draft,3);
  const count=()=>Number(node('#import-incoming-status').textContent.match(/\d+/)?.[0]);
  assert.equal(count(),0);conflict.value='IMPORT_COPY';conflict.change();assert.equal(count(),1);
  conflict.value='SKIP';conflict.change();assert.equal(count(),0);
  conflict.value='IMPORT_COPY';conflict.change();await node('#confirm-import').click();
  assert.equal(requests.length,1);assert.deepEqual(requests[0].body.decisions,{'candidate-1':'IMPORT_COPY'});
});

test('different-source same-number import requires acknowledgement before submission', async () => {
  const app=await fs.readFile(new URL('../web-v2/app.js',import.meta.url),'utf8');
  const source=app.slice(app.indexOf('const mappingLabels ='),app.indexOf('function fmtDate(')) +
    app.slice(app.indexOf('function short('),app.indexOf('function currentContent(')) +
    app.slice(app.indexOf('function draftFor('),app.indexOf('function resolveCaseVersion('));
  const nodes=new Map(),requests=[];
  const node=selector=>{if(!nodes.has(selector))nodes.set(selector,{
    dataset:selector==='#import-view'?{projectId:'p'}:{},isConnected:true,querySelectorAll:()=>[],disabled:false,checked:false,textContent:'',
    addEventListener(name,fn){this[name]=fn;}});return nodes.get(selector);};
  const state={importDrafts:new Map(),activeProjectId:'p',project:{project_id:'p'}};
  const ctx=vm.createContext({errorCode,AbortController,setTimeout,clearTimeout,state,encodeURIComponent,setBreadcrumb(){},projectTabs(){return '';},showPage(){},toast(){},
    messageFor:e=>e.message,route:()=>({raw:'/projects/p/import'}),
    document:{querySelector:node,querySelectorAll:()=>[]},
    jsonOptions:body=>({method:'POST',body:JSON.stringify(body)}),
    mutate:async(path,options)=>{requests.push({path,body:JSON.parse(options.body)});return {result:{added:1},idempotent:false};},
    loadProject:async()=>{},
  });
  vm.runInContext(source,ctx);ctx.renderImport=()=>{};
  const preview={preview_id:'preview',summary:{NEW:1,DUPLICATE:0,CONFLICT:0,PENDING_CLARIFICATION:0,UNIMPORTABLE:0},items:[{
    candidate_key:'candidate-1',classification:'NEW',issues:[{severity:'WARNING',code:'EXTERNAL_ID_COLLISION_DIFFERENT_SOURCE'}],
    content:{external_id:'T-1',title:'用例',steps:[]},source_location:{sheet:'用例',row:2},
  }]};
  const draft={upload:{upload_id:'u'},preview,result:null,decisions:{}};
  const html=ctx.renderPreviewStage(draft);
  assert.match(html,/独立新增/);assert.match(html,/不会覆盖/);assert.match(html,/id="confirm-different-source"/);
  ctx.bindImport({project_id:'p'},draft,3);
  const confirm=node('#confirm-import'),ack=node('#confirm-different-source');
  assert.equal(confirm.disabled,true);await confirm.click();assert.equal(requests.length,0);
  ack.checked=true;ack.change();assert.equal(confirm.disabled,false);await confirm.click();
  assert.equal(requests.length,1);assert.deepEqual(requests[0].body.decisions,{});
});
