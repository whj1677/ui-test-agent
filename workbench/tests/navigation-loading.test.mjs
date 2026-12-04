import { describeError, errorDetailsHtml } from '../web-v2/error-messages.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { selectionRouteIdentity } from '../web-v2/case-selection.js';
import { renderCaseContent, loadCaseExecutionContext } from '../web-v2/case-content-view.js';
import { api as realApi, ApiError } from '../web-v2/api.js';
import { automationState } from '../web-v2/workflow.js';

const project={project_id:'one',name:'项目'},item={case_id:'case',current_version:2,root_source:{row:7},versions:[{version:1},{version:2}]};
const version={version:2,content_sha256:'abc',content:{external_id:'TC-1',title:'正文',status:'CONFIRMED',steps:[{order:1,action:'<click>',expected:'expected'}]}};
const row={project_id:'one',case_id:'case',case_version:2,content_sha256:'ABC'};

test('content renders without any readiness/history request and preserves version/source and edit behavior',t=>{
  const old=globalThis.document,nodes=new Map(),edits=[],navigations=[];let html='';
  globalThis.document={querySelector:s=>{if(!nodes.has(s))nodes.set(s,{addEventListener:(name,fn)=>nodes.get(s)[name]=fn});return nodes.get(s);}};
  t.after(()=>{if(old===undefined)delete globalThis.document;else globalThis.document=old;});
  const input={project,item,version,query:new URLSearchParams('tab=content&native_run=old'),showPage:v=>html=v,go:v=>navigations.push(v),statusText:()=> '内容已确认',sourceHtml:'<p>原始来源</p>',onEdit:()=>edits.push('edit')};
  renderCaseContent(input);
  assert.match(html,/原始用例正文/);assert.match(html,/&lt;click&gt;/);assert.match(html,/原始来源/);assert.match(html,/来源物理行列与版本身份/);
  nodes.get('#edit-case').click();assert.deepEqual(edits,['edit']);
  nodes.get('#content-version').onchange({target:{value:'1'}});assert.equal(navigations[0],'#/projects/one/cases/case?tab=content&version=1');
  renderCaseContent({...input,version:{...version,version:1}});assert.match(html,/历史正文只读/);assert.doesNotMatch(html,/id="edit-case"/);
});

test('native result reads its own summary without unrelated legacy readiness or records',async()=>{
  const calls=[];const result=await loadCaseExecutionContext({project,item,version,query:new URLSearchParams('tab=results'),
    loadNativeConsole:async()=>({records:[row]}),api:async path=>{calls.push(path);return {candidates:[]};}});
  assert.equal(calls.length,0);assert.equal(result[0].deferred,true);assert.deepEqual(result[2],{records:[]});
});

test('legacy links, all-history view, mismatched native source and failed summary keep the real legacy lookup',async()=>{
  for(const [query,data] of [
    ['tab=results&run_id=legacy',{records:[row]}],['tab=results&batch_id=batch',{records:[row]}],
    ['tab=history',{records:[row]}],['tab=scripts',{records:[row]}],['tab=results',{records:[]}],
    ['tab=results',{records:[{...row,content_sha256:'other'}]}],['tab=results',{records:[{...row,project_id:'other'}]}],
    ['tab=results',{records:[row],load_error:'failed'}],
  ]){
    const calls=[];const result=await loadCaseExecutionContext({project,item,version,query:new URLSearchParams(query),loadNativeConsole:async()=>data,
      api:async path=>{calls.push(path);return path.endsWith('/execution-records')?{records:['legacy']}:{candidates:[]};}});
    assert.equal(calls.length,2,query);assert.deepEqual(result[2],{records:['legacy']});
  }
  await assert.rejects(loadCaseExecutionContext({project,item,version,query:new URLSearchParams(),loadNativeConsole:async()=>({records:[]}),api:async path=>{if(path.endsWith('/execution-records'))throw Error('read failed');return {};}}),/read failed/);
});

const appSource=await fs.readFile(new URL('../web-v2/app.js',import.meta.url),'utf8');
const start=appSource.indexOf('async function render(force = false)'),end=appSource.indexOf("window.addEventListener('hashchange'",start);
function routing(){
  const shown=[],loads=[],pending=new Map(),rejects=new Map();const context=vm.createContext({
    projectPageLeaving:null,stageNav:{dataset:{}},renderProjectStages(){},projectProgress:{enter(){}},
    renderEpoch:0,navigationReadController:null,AbortController,encodeURIComponent,activeProjectDispose:null,activeRequirementsRoute:null,loadedRequirementsUi:null,visiblePageRoute:'#/projects/old/cases',
    state:{projects:[],projectsLoaded:false,activeProjectId:'one',selected:new Map()},loading:{hidden:true},app:{hidden:false},location:{hash:'#/projects/one/cases'},
    route:()=>{const parts=context.location.hash.slice(2).split('/');return {parts,query:new URLSearchParams(),projectId:parts[1]};},
    refreshServiceHealth:()=>new Promise(()=>{}),loadProjects:async()=>{throw Error('deep route must not load all projects');},
    loadProject:id=>{loads.push(id);return new Promise((resolve,reject)=>{pending.set(id,resolve);rejects.set(id,reject);});},
    setSidebarNavigation(){},setBreadcrumb(){},esc:value=>String(value),showPage(){context.loading.hidden=true;context.app.hidden=false;},renderCases:p=>shown.push(p.project_id),showFatal:e=>{throw e;},URLSearchParams,selectionRouteIdentity,
  });
  vm.runInContext(appSource.slice(start,end),context);
  return {context,shown,loads,pending,rejects};
}
test('navigation shows feedback and paints deep routes without waiting for health or downloading every project',async()=>{
  const f=routing(),loading=f.context.render();await Promise.resolve();
  assert.equal(f.context.loading.hidden,false);assert.equal(f.context.app.hidden,true);assert.deepEqual(f.loads,['one']);
  f.pending.get('one')(project);await loading;assert.deepEqual(f.shown,['one']);
});
test('late project responses do not replace a newer navigation',async()=>{
  const f=routing(),first=f.context.render();await Promise.resolve();f.context.location.hash='#/projects/two/cases';const second=f.context.render();await Promise.resolve();
  f.pending.get('two')({project_id:'two'});await second;f.pending.get('one')(project);await first;assert.deepEqual(f.shown,['two']);
});


const readStart=appSource.indexOf('let projectListReadSequence ='),readEnd=appSource.indexOf('async function mutate(',readStart);
assert.ok(readStart>=0&&readEnd>readStart);
function projectReads(api=realApi) {
  const timers=new Map(),state={projects:[],projectsLoaded:false,project:null};let timerId=0,currentProject='one',serviceUpdates=0;
  const context=vm.createContext({state,api,ApiError,AbortController,encodeURIComponent,
    route:()=>({projectId:currentProject}),setService:()=>{serviceUpdates++;},
    setTimeout:(fn,ms)=>{assert.equal(ms,15000);timers.set(++timerId,fn);return timerId;},clearTimeout:id=>timers.delete(id),
  });
  vm.runInContext(appSource.slice(readStart,readEnd),context);
  return {context,state,timers,expire(){const [id,fn]=timers.entries().next().value;timers.delete(id);fn();},setRoute:id=>{currentProject=id;},get serviceUpdates(){return serviceUpdates;}};
}
function deferredRead(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}

const apiStart=appSource.indexOf('async function api('),apiEnd=appSource.indexOf('const state =',apiStart);
assert.ok(apiStart>=0&&apiEnd>apiStart);
test('navigation and force reload abort their actual read signal without painting a late page',async()=>{
  for(const force of [false,true]) {
    const f=routing(),requests=[],errors=[];
    Object.assign(f.context,{ApiError,setTimeout,clearTimeout,setService(){},showFatal:error=>errors.push(error),
      requestApi:(_url,options)=>{const pending=deferredRead();requests.push({...pending,signal:options.signal});return pending.promise;}});
    vm.runInContext(appSource.slice(apiStart,apiEnd)+'\n'+appSource.slice(readStart,readEnd),f.context);
    const first=f.context.render();await Promise.resolve();
    if(!force)f.context.location.hash='#/projects/two/cases';
    const second=f.context.render(force);await Promise.resolve();
    assert.equal(requests[0].signal.aborted,true);assert.equal(requests[1].signal.aborted,false);
    const id=force?'one':'two';requests[1].resolve({project_id:id,revision:2,cases:[]});await second;await first;
    requests[0].resolve({project_id:'one',revision:1,cases:[]});await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(f.shown,[id]);assert.deepEqual(errors,[]);
  }
});

test('navigation cancellation does not attach a signal to an admitted mutation',async()=>{
  const controller=new AbortController(),requests=[],pending=deferredRead();
  const context=vm.createContext({navigationReadController:controller,requestApi:(path,options)=>{requests.push({path,options});return pending.promise;}});
  vm.runInContext(appSource.slice(apiStart,apiEnd),context);
  const request=context.api('/api/case-library/projects/one/imports/confirm',{method:'POST',body:'{}'});
  controller.abort();assert.equal(requests[0].options.signal,undefined);
  pending.resolve({saved:true});assert.equal((await request).saved,true);
});

const readinessStart=appSource.indexOf('async function loadAutomationReadiness('),readinessEnd=appSource.indexOf('function automationStatusText(',readinessStart);
function readinessFixture(project,snapshot) {
  const requests=[];
  const context=vm.createContext({ApiError,encodeURIComponent,storedCaseType:item=>item.type||'UI',loadBackendFeature:async()=>{},automationState,
    api:async(path,options)=>{requests.push({path,options});return snapshot;}});
  vm.runInContext(appSource.slice(readinessStart,readinessEnd),context);
  return {requests,read:()=>context.loadAutomationReadiness(project)};
}
test('77 current cases use one version-bound aggregate while preserving every automation verdict',async()=>{
  const project={project_id:'many',revision:12,cases:Array.from({length:77},(_,index)=>({case_id:'case-'+index,current_version:index%3+1}))};
  const items=project.cases.map((item,index)=>({case_id:item.case_id,case_version:item.current_version,automation:{candidates:index%3===0?[]:[{applies_to_selected_version:index%3===1,reason:null}]}}));
  const f=readinessFixture(project,{project_id:'many',project_revision:12,items:[...items].reverse()}),result=await f.read();
  assert.equal(f.requests.length,1);assert.equal(f.requests[0].path,'/api/case-library/projects/many/automation?revision=12');
  assert.equal(result.length,77);
  for(let index=0;index<77;index++) {
    assert.equal(result[index].item,project.cases[index]);
    assert.equal(result[index].reason,automationState(items[index].automation).reason);
  }
});

test('mismatched aggregate project, revision, case version and duplicate rows never become ready',async()=>{
  const project={project_id:'one',revision:2,cases:[{case_id:'first',current_version:2},{case_id:'second',current_version:1}]};
  const valid={project_id:'one',project_revision:2,items:project.cases.map(item=>({case_id:item.case_id,case_version:item.current_version,automation:{candidates:[{applies_to_selected_version:true,reason:null}]}}))};
  for(const changed of [
    {...valid,project_id:'other'}, {...valid,project_revision:1},
    {...valid,items:valid.items.map((item,index)=>index?item:{...item,case_version:1})},
    {...valid,items:[valid.items[0],valid.items[0]]},
  ]) await assert.rejects(readinessFixture(project,changed).read(),error=>error.code==='CASE_PROJECT_REVISION_CONFLICT');
});

test('a delayed backend module cannot issue an old project read on the next navigation signal',async()=>{
  const oldController=new AbortController(),nextController=new AbortController(),module=deferredRead(),requests=[];
  const project={project_id:'old',revision:3,cases:[{case_id:'backend-case',current_version:1,type:'BACKEND'}]};
  const context=vm.createContext({ApiError,encodeURIComponent,navigationReadController:oldController,storedCaseType:item=>item.type,
    loadBackendFeature:()=>module.promise,automationState,
    api:async(path,options)=>{requests.push({path,signal:options.signal || context.navigationReadController.signal});return {project_id:'old',project_revision:3,items:[{case_id:'backend-case',case_version:1,automation:{candidates:[]}}]};}});
  vm.runInContext(appSource.slice(readinessStart,readinessEnd),context);
  const loading=context.loadAutomationReadiness(project,{signal:oldController.signal});
  assert.equal(requests.length,1,'the project read does not wait behind a JavaScript module');
  oldController.abort();context.navigationReadController=nextController;module.resolve({});
  await assert.rejects(loading,error=>error.name==='AbortError');
  assert.equal(requests.length,1);assert.equal(requests[0].signal,oldController.signal);assert.equal(requests[0].signal.aborted,true);
  assert.equal(nextController.signal.aborted,false);
});

test('project detail bounds a hung JSON body, reports timeout, and ignores it after a successful retry',async t=>{
  const oldFetch=globalThis.fetch,body=deferredRead(),signals=[];let call=0;
  t.after(()=>{globalThis.fetch=oldFetch;});
  globalThis.fetch=async(_path,options)=>{signals.push(options.signal);return {ok:true,status:200,json:()=>++call===1?body.promise:Promise.resolve({project_id:'one',revision:2})};};
  const f=projectReads(),first=f.context.loadProject('one');await Promise.resolve();f.expire();
  await assert.rejects(first,error=>error.code==='CASE_PROJECT_READ_TIMEOUT');assert.equal(signals[0].aborted,true);
  const retry=await f.context.loadProject('one');assert.equal(retry.revision,2);assert.equal(f.state.project.revision,2);
  body.resolve({project_id:'one',revision:1});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.state.project.revision,2);assert.equal(f.state.projects[0].revision,2);
});

test('project list bounds a hung fetch and a subsequent retry can populate the list',async t=>{
  const oldFetch=globalThis.fetch,signals=[];let call=0;t.after(()=>{globalThis.fetch=oldFetch;});
  globalThis.fetch=(_path,options)=>{signals.push(options.signal);return ++call===1?new Promise(()=>{}):Promise.resolve({ok:true,status:200,json:async()=>({projects:[{project_id:'one'}]})});};
  const f=projectReads(),first=f.context.loadProjects();f.expire();
  await assert.rejects(first,error=>error.code==='CASE_PROJECT_READ_TIMEOUT');assert.equal(signals[0].aborted,true);assert.equal(f.state.projectsLoaded,false);
  await f.context.loadProjects();assert.equal(f.state.projectsLoaded,true);assert.equal(f.state.projects[0].project_id,'one');assert.equal(f.serviceUpdates,1);
});

test('older overlapping reads for the same project cannot replace newer data',async()=>{
  const requests=[];const f=projectReads(()=>{const pending=deferredRead();requests.push(pending);return pending.promise;});
  const old=f.context.loadProject('one'),newer=f.context.loadProject('one');requests[1].resolve({project_id:'one',revision:2});await newer;
  requests[0].resolve({project_id:'one',revision:1});await old;
  assert.equal(f.state.project.revision,2);assert.equal(f.state.projects[0].revision,2);
});

test('project and list replies after a route changes do not alter cached state',async()=>{
  const requests=[];let current=true;const f=projectReads(()=>{const pending=deferredRead();requests.push(pending);return pending.promise;});
  const oldProject=f.context.loadProject('one',()=>current),oldList=f.context.loadProjects(()=>current);current=false;f.setRoute('two');
  requests[0].resolve({project_id:'one',revision:1});requests[1].resolve({projects:[{project_id:'one'}]});await Promise.all([oldProject,oldList]);
  assert.equal(f.state.project,null);assert.equal(f.state.projects.length,0);assert.equal(f.state.projectsLoaded,false);assert.equal(f.serviceUpdates,0);
});

test('a project route reports the bounded-read failure instead of waiting for report rendering',async()=>{
  const f=routing(),errors=[];f.context.showFatal=error=>errors.push(error.code);f.context.loadProject=async()=>{throw new ApiError('CASE_PROJECT_READ_TIMEOUT',0);};
  f.context.location.hash='#/projects/one/reports';await f.context.render();
  assert.deepEqual(errors,['CASE_PROJECT_READ_TIMEOUT']);assert.match(f.context.loading.innerHTML,/最多等待 15 秒/);
});


test('older overlapping project list replies cannot replace the latest list',async()=>{
  const requests=[];const f=projectReads(()=>{const pending=deferredRead();requests.push(pending);return pending.promise;});
  const old=f.context.loadProjects(),newer=f.context.loadProjects();requests[1].resolve({projects:[{project_id:'new'}]});await newer;
  requests[0].resolve({projects:[{project_id:'old'}]});await old;
  assert.equal(f.state.projects[0].project_id,'new');assert.equal(f.serviceUpdates,1);
});

test('project read timeout produces an actionable error and retries through the existing navigation',()=>{
  const labelsStart=appSource.indexOf('const errorLabels ='),labelsEnd=appSource.indexOf('\n};',labelsStart)+3;
  const messageStart=appSource.indexOf('function messageFor(error)'),messageEnd=appSource.indexOf('\n',messageStart);
  const fatalStart=appSource.indexOf('function showFatal(error)'),fatalEnd=appSource.indexOf('function openModal(',fatalStart);
  let html='',retry,forced;const context=vm.createContext({describeError,errorDetailsHtml,state:{},loading:{},app:{},esc:value=>value,
    setSidebarNavigation(){},showPage:value=>{html=value;},document:{querySelector:()=>({addEventListener:(_event,handler)=>{retry=handler;}})},render:force=>{forced=force;},setService(){},
  });
  vm.runInContext(appSource.slice(labelsStart,labelsEnd)+'\n'+appSource.slice(messageStart,messageEnd)+'\n'+appSource.slice(fatalStart,fatalEnd),context);
  context.showFatal(new ApiError('CASE_PROJECT_READ_TIMEOUT',0));assert.match(html,/读取项目资料超时/);assert.match(html,/重新连接/);retry();assert.equal(forced,true);
});


test('a response cannot render the old page when the hash changes before its navigation handler runs',async()=>{
  const f=routing(),first=f.context.render();await Promise.resolve();f.context.location.hash='#/projects/one/reports';
  f.pending.get('one')(project);await first;assert.deepEqual(f.shown,[]);
});


test('an old project read error cannot replace the page after a hash change before its handler runs',async()=>{
  const f=routing(),errors=[];f.context.showFatal=error=>errors.push(error);
  const first=f.context.render();await Promise.resolve();f.context.location.hash='#/projects/one/reports';
  f.rejects.get('one')(new ApiError('CASE_PROJECT_READ_TIMEOUT',0));await first;
  assert.deepEqual(errors,[]);assert.deepEqual(f.shown,[]);
});


test('an environment response body that stalls times out without changing project data',async t=>{
  const oldFetch=globalThis.fetch,body=deferredRead(),signals=[];t.after(()=>{globalThis.fetch=oldFetch;});
  globalThis.fetch=async(_path,options)=>{signals.push(options.signal);return {ok:true,status:200,json:()=>body.promise};};
  const f=projectReads(),pending=f.context.readProjectWithTimeout('/api/case-library/projects/one/environment',15000,'CASE_ENVIRONMENT_READ_TIMEOUT');
  await Promise.resolve();f.expire();await assert.rejects(pending,error=>error.code==='CASE_ENVIRONMENT_READ_TIMEOUT');
  assert.equal(signals[0].aborted,true);assert.equal(f.state.project,null);body.resolve({ui_environment_id:'late'});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(f.state.project,null);
});

test('an environment read timeout reaches the existing retry page',async()=>{
  const f=routing(),errors=[];f.context.showFatal=error=>errors.push(error.code);
  f.context.location.hash='#/projects/one/automation';
  f.context.readProjectWithTimeout=async()=>{throw new ApiError('CASE_ENVIRONMENT_READ_TIMEOUT',0);};
  const loading=f.context.render();await Promise.resolve();f.pending.get('one')({...project,cases:[]});await loading;
  assert.deepEqual(errors,['CASE_ENVIRONMENT_READ_TIMEOUT']);assert.match(f.context.loading.innerHTML,/正在读取项目环境/);
});


test('a superseded same-project read cannot drive the real router with stale project data',async()=>{
  const f=routing(),requests=[];f.context.ApiError=ApiError;f.context.AbortController=AbortController;
  f.context.setTimeout=setTimeout;f.context.clearTimeout=clearTimeout;f.context.encodeURIComponent=encodeURIComponent;
  f.context.api=()=>{const pending=deferredRead();requests.push(pending);return pending.promise;};
  f.context.setService=()=>{};f.context.renderCases=p=>f.shown.push(p.revision);
  vm.runInContext(appSource.slice(readStart,readEnd),f.context);
  const oldRender=f.context.render();await Promise.resolve();const newRead=f.context.loadProject('one');
  requests[1].resolve({project_id:'one',revision:2});await newRead;
  requests[0].resolve({project_id:'one',revision:1});await oldRender;
  assert.equal(f.context.state.project.revision,2);assert.equal(f.context.state.projects[0].revision,2);
  assert.deepEqual(f.shown,[],'superseded response must not render or cause a fatal page');
});

test('unknown import confirmation warns on browser unload but allows in-app navigation',()=>{
  const start=appSource.indexOf('function isDirty()'),end=appSource.indexOf('let projectListReadSequence',start),events=new Map();
  let confirmations=0;const state={editing:null,environmentDirty:false,allowNavigation:false,importDrafts:new Map([['p',{confirmUncertain:{previewId:'preview-one',decisions:{}}}]])};
  const context=vm.createContext({state,hasExecutionFeedbackDraft:()=>false,window:{addEventListener:(name,fn)=>events.set(name,fn)},
    document:{addEventListener(){}},location:{hash:'#/projects/p/import'},confirm:()=>{confirmations++;return false;},render(){}});
  vm.runInContext(appSource.slice(start,end),context);
  assert.equal(context.go('#/projects/p/cases'),true);assert.equal(confirmations,0);assert.equal(state.importDrafts.get('p').confirmUncertain.previewId,'preview-one');
  const event={prevented:false,returnValue:undefined,preventDefault(){this.prevented=true;}};events.get('beforeunload')(event);
  assert.equal(event.prevented,true);assert.equal(event.returnValue,'');
  state.importDrafts.get('p').confirmUncertain=null;const clean={prevented:false,preventDefault(){this.prevented=true;}};events.get('beforeunload')(clean);assert.equal(clean.prevented,false);
});
