import test from 'node:test';
import assert from 'node:assert/strict';
import {renderReports,bindReportFrame,formatReportTime,nativeReportRunRecords,nativeReportTasks} from '../web-v2/reports.js';
import {ReportSnapshots} from '../server/report-snapshots.mjs';
import {createWorkbenchServer} from '../server/app.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';

const deferred=()=>{let resolve,reject;const promise=new Promise((done,fail)=>{resolve=done;reject=fail;});return {promise,resolve,reject};};
const response=(value,ok=true)=>({ok,status:ok?200:503,json:async()=>value});
test('report loads without child-frame navigation and keeps style and internal links',async()=>{
 const events=()=>({handlers:new Map(),addEventListener(k,f){this.handlers.set(k,f);},removeEventListener(k){this.handlers.delete(k);}});
 const frame=events(),retry=events(),status={textContent:''},timers=new Map(),watchers=[];let seq=0,current=true;
 frame.style={};
 const doc=events();doc.body={childElementCount:1,scrollHeight:900,offsetHeight:900,getBoundingClientRect:()=>({height:900,top:0})};doc.documentElement={scrollHeight:900,offsetHeight:900};doc.adoptedStyleSheets=[];let scrollOptions,written='';
 const navigation={getBoundingClientRect:()=>({top:0,bottom:60})};
 const outer={scrollY:40,innerHeight:1000,scrollTo:options=>{scrollOptions=options;},getComputedStyle:()=>({position:'sticky',display:'block',visibility:'visible'})};
 frame.ownerDocument={defaultView:outer,querySelectorAll:()=>[navigation]};frame.getBoundingClientRect=()=>({top:120,bottom:1020});
 doc.open=()=>{};doc.write=html=>written=html;doc.close=()=>{};doc.querySelector=()=>null;doc.getElementById=id=>id==='case-1'?{getBoundingClientRect:()=>({top:900}),scrollIntoView(){assert.fail('anchor must not scroll the iframe');}}:null;
 doc.createElement=name=>{assert.equal(name,'template');return {set innerHTML(html){assert.equal(html,'<style media="screen">body {color:red}</style>');},content:{firstElementChild:{textContent:'body {color:red}',media:'screen'}}};};
 frame.contentDocument=doc;frame.contentWindow={...events(),
  CSSStyleSheet:class{constructor(options){this.media=options.media;}replaceSync(css){this.css=css;}},
  ResizeObserver:class{constructor(callback){this.callback=callback;watchers.push(this);}observe(){}disconnect(){this.disconnected=true;}},
  MutationObserver:class{constructor(callback){this.callback=callback;watchers.push(this);}observe(){}disconnect(){this.disconnected=true;}}
 };
 const dispose=bindReportFrame({frame,retry,status,url:'/report/html',isCurrent:()=>current,fetchReport:async()=>({ok:true,text:async()=>'<style media="screen">body {color:red}</style><p>report</p>'}),setTimer:fn=>{timers.set(++seq,fn);return seq;},clearTimer:id=>timers.delete(id)});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(written,'<p>report</p>');assert.equal(frame.src,undefined);assert.equal(status.textContent,'报告预览已加载');assert.match(doc.adoptedStyleSheets[0].css,/color:red/);assert.equal(doc.adoptedStyleSheets[0].media,'screen');
 let prevented=false;doc.handlers.get('click')({target:{closest:selector=>selector==='a[href^="#"]'?{getAttribute:()=> '#case-1'}:null},preventDefault(){prevented=true;}});assert.ok(prevented);assert.deepEqual(scrollOptions,{top:1000,behavior:'instant'});assert.equal(timers.size,0);
 current=false;await retry.handlers.get('click')();const height=frame.style.height;dispose();
 assert.equal(retry.handlers.size,0);assert.equal(doc.handlers.size,0);assert.equal(frame.contentWindow.handlers.size,0);
 assert.equal(watchers.length,2);assert.ok(watchers.every(observer=>observer.disconnected));
 doc.body.scrollHeight=1400;doc.body.offsetHeight=1400;watchers.forEach(observer=>observer.callback());
 assert.equal(frame.style.height,height,'late observer delivery after leaving must not resize the old frame');
});

test('leaving during initial preview fetch aborts it and a late reply cannot touch the frame',async()=>{
 const pending=deferred(),timers=new Map();let seq=0,writes=0,signal;
 const retry={handlers:new Map(),addEventListener(k,f){this.handlers.set(k,f);},removeEventListener(k){this.handlers.delete(k);}},status={};
 const doc={open(){writes++;},write(){writes++;},close(){writes++;}};
 const dispose=bindReportFrame({frame:{contentDocument:doc},status,retry,url:'/report/html',
  fetchReport:(_url,options)=>{signal=options.signal;return pending.promise;},setTimer:fn=>{timers.set(++seq,fn);return seq;},clearTimer:id=>timers.delete(id)});
 const text=status.textContent;dispose();assert.equal(signal.aborted,true);assert.equal(timers.size,0);assert.equal(retry.handlers.size,0);
 pending.resolve({ok:true,text:async()=>'<p>late content</p>'});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(writes,0);assert.equal(status.textContent,text);
});
test('failed or timed out report fetch offers retry and ignores stale responses',async()=>{
 const retry={handlers:new Map(),addEventListener(k,f){this.handlers.set(k,f);},removeEventListener(k){this.handlers.delete(k);}},status={},timers=new Map();let seq=0,calls=0,pending;
 const doc={body:{childElementCount:1},querySelectorAll:()=>[],open(){},write(){},close(){},addEventListener(){}};const frame={contentDocument:doc};
 const dispose=bindReportFrame({frame,retry,status,url:'/report/html',fetchReport:()=>{calls++;return calls===1?Promise.resolve({ok:false,status:500}):new Promise(resolve=>{pending=resolve;});},setTimer:fn=>{timers.set(++seq,fn);return seq;},clearTimer:id=>timers.delete(id)});
 await new Promise(resolve=>setImmediate(resolve));assert.match(status.textContent,/加载失败/);assert.equal(retry.hidden,false);const loading=retry.handlers.get('click')();assert.equal(retry.hidden,true);
 timers.get(seq)();assert.match(status.textContent,/加载失败/);assert.equal(retry.hidden,false);pending({ok:true,text:async()=>'<p>late</p>'});await loading;assert.match(status.textContent,/加载失败/);dispose();
});
const preview={group_key:'latest_per_case',case_count:1,entry_count:1,groups:[],group_options:[],counts:{requested:1}};
const makeNodes=(scope='run')=>{
 const nodes=new Map();
 for(const id of ['scope','group','message','create','upload','upload-reason','saved-list','cancel','latest-controls','latest-panel','batch-field','run-field','native-task-field','latest-preview','reload-preview','video','trace','batch','run','native-task']){
  const classes=new Set();
  nodes.set(`#report-${id}`,{classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name);},contains:name=>classes.has(name)},isConnected:true,value:id==='scope'?scope:id==='run'?'run-one':id==='native-task'?'native-task-one':id==='group'?'latest_per_case':'',checked:false,disabled:false,hidden:false,textContent:'',innerHTML:'',handlers:new Map(),addEventListener(name,handler){this.handlers.set(name,handler);}});
 }
 return nodes;
};
function fixture(t,{holdInitial=false,holdPreview=false,detail=false,nativeRun=false,nativeTask=false,projectLatest=false,ordinaryRecords,nativeRecords,savedReports=[],uploadBlocker=null,holdPaths=[],readTimeoutMs=15000}={}){
 const original={fetch:globalThis.fetch,document:globalThis.document};t.after(()=>Object.assign(globalThis,original));
 const nodes=makeNodes(projectLatest?'project_latest':nativeTask?'native_task':'run'),replacement=makeNodes(),requests=[],paints=[],navigations=[],initial=[],posts=[],previews=[];
 let current=true,selectedNodes=nodes,initialPhase=holdInitial,holdPathsActive=true;
 globalThis.document={querySelector:selector=>selectedNodes.get(selector)};
 const data=url=>{
  if(url.includes('latest-preview'))return {...preview,project_id:'project-one',native_records:nativeRecords??(nativeRun?[{project_id:'project-one',run_id:'run-native',task_id:'native-task',case_id:'case-native',external_id:'UI-N',case_version:3,purpose:'case',recorded_counts_for_case:true,counts_for_case:false,binding_status:'HISTORICAL',status:'PASSED',evidence_status:'INCOMPLETE',started_at:'2026-10-27T01:00:00Z'}]:[]),native_tasks:nativeTask?[{project_id:'project-one',task_id:'native-task-one',kind:'FROZEN_SCRIPT_RERUN',status:'RUNNING',created_at:'2026-10-27T01:00:00Z',items:[{case_id:'one'}]}]:[]};
  if(url.endsWith('/execution-records'))return {records:ordinaryRecords??[{schema:'workbench/backend-run-v1',project_id:'project-one',run_id:'run-one',status:'FAILED',executed_external_id:'C1',executed_case_version:1}]};
  if(url.endsWith('/batches'))return {batches:[]};
  return detail?{scope:'run',run_id:'run-one',report_id:'report-one',counts:{requested:1},entry_count:1}:{reports:savedReports,codegate_upload_blocker:uploadBlocker};
 };
 globalThis.fetch=(url,options={})=>{
  requests.push({url,method:options.method||'GET',body:options.body});
  if(options.method==='POST'){const pending=deferred();options.signal?.addEventListener('abort',()=>pending.reject(Error('aborted')),{once:true});posts.push({url,...pending});return pending.promise;}
  if(initialPhase||holdPathsActive&&holdPaths.some(path=>url.includes(path))){const pending=deferred();initial.push({url,...pending});return pending.promise;}
  if(holdPreview&&url.includes('latest-preview')&&requests.filter(r=>r.url.includes('latest-preview')).length>1){const pending=deferred();previews.push({url,...pending});return pending.promise;}
  return Promise.resolve(response(data(url)));
 };
 return {nodes,replacement,requests,paints,navigations,posts,previews,
  render:()=>renderReports({project:{project_id:'project-one'},query:new URLSearchParams(detail?'report_id=report-one':projectLatest?'':nativeTask?'native_task=native-task-one':nativeRun?'run_id=run-native':'run_id=run-one'),showPage:html=>paints.push(html),go:hash=>navigations.push(hash),isCurrent:()=>current,readTimeoutMs}),
  leave:()=>{current=false;selectedNodes=replacement;},
  settleInitial:(fail=false)=>{initialPhase=false;holdPathsActive=false;for(const pending of initial)pending.resolve(fail?response({error:'READ_FAILED'},false):response(data(pending.url)));},
 };
}

test('a hung batch read times out without hiding saved reports or enabling unavailable batches; retry recovers',async t=>{
 const f=fixture(t,{holdPaths:['/batches'],readTimeoutMs:15,savedReports:[{report_id:'saved-one',scope:'run',entry_count:1}]});
 const loading=f.render();assert.match(f.paints.at(-1),/正在读取报告资料，最多等待/);const dispose=await loading;const html=f.paints.at(-1);
 assert.match(html,/report_id=saved-one/);assert.match(html,/测试批次暂未读取/);assert.match(html,/重新加载报告列表/);
 f.nodes.get('#report-scope').value='batch';f.nodes.get('#report-scope').onchange();assert.equal(f.nodes.get('#report-create').disabled,true);
 await f.nodes.get('#report-create').onclick();assert.equal(f.posts.length,0);
 const paintCount=f.paints.length;f.settleInitial();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.paints.length,paintCount,'late reply must not repaint');
 await f.render();assert.doesNotMatch(f.paints.at(-1),/测试批次暂未读取/);dispose();
});

test('an unavailable saved report list is not presented as empty and can be retried',async t=>{
 const f=fixture(t,{holdPaths:['/reports'],readTimeoutMs:15});
 await f.render();assert.match(f.paints.at(-1),/已保存报告暂未读取/);assert.match(f.paints.at(-1),/重新加载报告列表/);
 assert.doesNotMatch(f.paints.at(-1),/尚未保存测试报告/);f.settleInitial();await f.render();assert.match(f.paints.at(-1),/尚未保存测试报告/);
});

test('a hung run source does not claim a specified run is absent and cannot submit an unverified choice',async t=>{
 const f=fixture(t,{holdPaths:['/execution-records'],readTimeoutMs:15});await f.render();
 assert.match(f.paints.at(-1),/指定范围的记录暂未读取，无法确认是否存在/);
 assert.doesNotMatch(f.paints.at(-1),/指定报告对象不属于当前项目/);
 assert.equal(f.nodes.get('#report-create').disabled,true);await f.nodes.get('#report-create').onclick();assert.equal(f.posts.length,0);
 f.settleInitial();await f.render();assert.doesNotMatch(f.paints.at(-1),/指定范围的记录暂未读取/);
});

test('a hung saved-report detail shows retry and back links; a late response cannot repaint',async t=>{
 const f=fixture(t,{detail:true,holdPaths:['/reports/report-one'],readTimeoutMs:15});await f.render();
 assert.match(f.paints.at(-1),/读取报告资料超时/);assert.match(f.paints.at(-1),/重试读取报告/);assert.match(f.paints.at(-1),/返回报告列表/);
 const paintCount=f.paints.length;f.settleInitial();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.paints.length,paintCount);
});

test('a hung latest preview still shows existing reports and offers bounded retry',async t=>{
 const f=fixture(t,{holdPaths:['latest-preview'],readTimeoutMs:15,savedReports:[{report_id:'saved-one',scope:'run',entry_count:1}]});await f.render();
 assert.match(f.paints.at(-1),/report_id=saved-one/);assert.match(f.paints.at(-1),/读取报告资料超时/);assert.match(f.paints.at(-1),/重试加载预览/);
});

test('a hung native source still permits selecting and reporting an already read ordinary run',async t=>{
 const f=fixture(t,{holdPaths:['latest-preview'],readTimeoutMs:15});await f.render();
 assert.match(f.paints.at(-1),/前端 DSH 运行暂未读取/);assert.equal(f.nodes.get('#report-create').disabled,false);
 const creating=f.nodes.get('#report-create').onclick();assert.equal(f.posts.length,1);
 assert.equal(JSON.parse(f.requests.find(request=>request.method==='POST').body).run_id,'run-one');
 f.posts[0].resolve(response({report_id:'normal-run-snapshot'}));await creating;
 assert.deepEqual(f.navigations,['#/projects/project-one/reports?report_id=normal-run-snapshot']);
});

test('switching preview has a bounded wait, shows retry, and recovers without a late overwrite',async t=>{
 const f=fixture(t,{holdPreview:true,readTimeoutMs:15});await f.render();
 assert.equal(f.requests.filter(r=>r.url.includes('latest-preview')).length,1);
 f.nodes.get('#report-group').handlers.get('change')({target:{value:'all'}});
 assert.match(f.nodes.get('#report-latest-preview').innerHTML,/正在加载最新结果/);
 await new Promise(resolve=>setTimeout(resolve,35));
 assert.match(f.nodes.get('#report-latest-preview').innerHTML,/读取报告资料超时/);
 assert.match(f.nodes.get('#report-latest-preview').innerHTML,/重试加载预览/);
 f.nodes.get('#report-latest-preview').handlers.get('click')({target:{closest:()=>true}});
 assert.equal(f.previews.length,2);f.previews[1].resolve(response(preview));await new Promise(resolve=>setImmediate(resolve));
 const loaded=f.nodes.get('#report-latest-preview').innerHTML;assert.match(loaded,/当前 1 条用例/);
 f.previews[0].resolve(response({...preview,case_count:99}));await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.nodes.get('#report-latest-preview').innerHTML,loaded);
});

test('saved reports appear newest first, with invalid or missing dates after known ones',async t=>{
 const reports=[
  {report_id:'earlier',scope:'run',entry_count:1,created_at:'2026-10-31T01:00:00Z'},
  {report_id:'unknown',scope:'run',entry_count:1,created_at:null},
  {report_id:'later',scope:'run',entry_count:1,created_at:'2026-10-31T03:00:00Z',codegate_upload:{eligible:true,build_label:'v2',environment:'qa'}},
  {report_id:'middle',scope:'run',entry_count:1,created_at:'2026-10-31T02:00:00Z'},
 ];
 const f=fixture(t,{savedReports:reports});const dispose=await f.render();
 try{const html=f.paints.at(-1);const index=id=>html.indexOf(`report_id=${id}`);
  assert.ok(index('later')>=0&&index('earlier')>=0&&index('unknown')>=0);
  assert.ok(index('later')<index('middle')&&index('middle')<index('earlier')&&index('earlier')<index('unknown'));
  assert.match(html, /<button class="button small cg-upload-inline" type="button" data-cg="report" data-value="later"[^>]*>上传到 CodeGate<\/button>/);
  assert.deepEqual(reports.map(row=>row.report_id),['earlier','unknown','later','middle'],'input snapshot order must remain unchanged');
 }finally{dispose?.();}
});

for(const fail of [false,true]){
 test(`report initial list ${fail?'failure':'success'} after leaving cannot paint or throw into the new route`,async t=>{
  const f=fixture(t,{holdInitial:true});const loading=f.render(),paintsAtDeparture=f.paints.length;f.leave();f.settleInitial(fail);await loading;
  assert.equal(f.paints.length,paintsAtDeparture);assert.equal(f.navigations.length,0);assert.ok(f.requests.every(r=>r.method==='GET'));
 });
 test(`saved report read ${fail?'failure':'success'} after leaving cannot paint or throw into the new route`,async t=>{
  const f=fixture(t,{holdInitial:true,detail:true});const loading=f.render(),paintsAtDeparture=f.paints.length;f.leave();f.settleInitial(fail);await loading;
  assert.equal(f.paints.length,paintsAtDeparture);assert.equal(f.requests.length,1);
 });
 test(`report creation ${fail?'failure':'success'} after leaving cannot navigate or edit either page`,async t=>{
  const f=fixture(t);await f.render();const submitting=f.nodes.get('#report-create').onclick();
  const message=f.nodes.get('#report-message').textContent;f.leave();
  f.posts[0].resolve(fail?response({error:'CREATE_FAILED'},false):response({report_id:'report-one'}));await submitting;
  assert.deepEqual(f.navigations,[]);assert.equal(f.nodes.get('#report-message').textContent,message);assert.equal(f.replacement.get('#report-message').textContent,'');assert.equal(f.replacement.get('#report-create').disabled,false);
 });
 test(`latest preview ${fail?'failure':'success'} after leaving cannot touch a replacement control`,async t=>{
  const f=fixture(t,{holdPreview:true});await f.render();f.nodes.get('#report-group').handlers.get('change')({target:{value:'all'}});const old=f.nodes.get('#report-latest-preview').innerHTML;f.leave();
  f.previews[0].resolve(fail?response({error:'PREVIEW_FAILED'},false):response(preview));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.nodes.get('#report-latest-preview').innerHTML,old);assert.equal(f.replacement.get('#report-latest-preview').innerHTML,'');
 });
 test(`cancel ${fail?'failure':'success'} after leaving cannot show old cancellation status`,async t=>{
  const f=fixture(t);await f.render();const creating=f.nodes.get('#report-create').onclick();const cancelling=f.nodes.get('#report-cancel').onclick();const old=f.nodes.get('#report-message').textContent;f.leave();
  f.posts[1].resolve(fail?response({error:'CANCEL_FAILED'},false):response({state:'STOPPING'}));await cancelling;
  f.posts[0].resolve(response({report_id:'report-one'}));await creating;
  assert.equal(f.nodes.get('#report-message').textContent,old);assert.deepEqual(f.navigations,[]);assert.equal(f.replacement.get('#report-message').textContent,'');
 });
}

test('old DOM handlers cannot submit, reload, or mutate after leaving',async t=>{
 const f=fixture(t);await f.render();f.leave();const before=f.requests.length,message=f.nodes.get('#report-message').textContent;
 await f.nodes.get('#report-create').onclick();await f.nodes.get('#report-cancel').onclick();f.nodes.get('#report-scope').onchange();
 f.nodes.get('#report-group').handlers.get('change')({target:{value:'all'}});
 f.nodes.get('#report-latest-preview').handlers.get('click')({target:{closest:()=>true}});
 f.nodes.get('#report-reload-preview').handlers.get('click')();
 assert.equal(f.requests.length,before);assert.deepEqual(f.navigations,[]);assert.equal(f.nodes.get('#report-message').textContent,message);
});

test('dispose or disconnected page blocks current-looking old handlers',async t=>{
 const f=fixture(t);const dispose=await f.render();dispose();await f.nodes.get('#report-create').onclick();assert.equal(f.posts.length,0);
 const g=fixture(t);await g.render();g.nodes.get('#report-scope').isConnected=false;await g.nodes.get('#report-create').onclick();assert.equal(g.posts.length,0);
});

test('current page preserves retry identity, retries failed cancellation, and navigates only on successful creation',async t=>{
 const f=fixture(t);await f.render();
 const first=f.nodes.get('#report-create').onclick();f.posts[0].resolve(response({error:'CREATE_FAILED'},false));await first;
 assert.match(f.nodes.get('#report-message').textContent,/生成结果暂未确认/);assert.doesNotMatch(f.nodes.get('#report-message').textContent,/CREATE_FAILED/);assert.match(f.nodes.get('#report-message').innerHTML,/<code>CREATE_FAILED<\/code>/);assert.equal(f.nodes.get('#report-create').disabled,false);
 const retry=f.nodes.get('#report-create').onclick();assert.equal(JSON.parse(f.requests.filter(r=>r.method==='POST')[0].body).request_id,JSON.parse(f.requests.filter(r=>r.method==='POST')[1].body).request_id);
 const cancellation=f.nodes.get('#report-cancel').onclick();await f.nodes.get('#report-cancel').onclick();assert.equal(f.posts.length,3);
 f.posts[2].resolve(response({error:'CANCEL_FAILED'},false));await cancellation;assert.equal(f.nodes.get('#report-cancel').disabled,false);
 f.posts[1].resolve(response({report_id:'report-one'}));await retry;assert.deepEqual(f.navigations,['#/projects/project-one/reports?report_id=report-one']);
});

test('creating a report freezes the selected scope and attachments until the request settles',async t=>{
 const f=fixture(t);await f.render();f.nodes.get('#report-video').checked=true;
 const controls=['scope','group','video','trace','batch','run','native-task'].map(id=>f.nodes.get(`#report-${id}`));
 const pending=f.nodes.get('#report-create').onclick();
 assert.ok(controls.every(control=>control.disabled));assert.match(f.nodes.get('#report-message').textContent,/暂不可更改/);
 const payload=JSON.parse(f.requests.find(request=>request.method==='POST').body);
 assert.equal(payload.scope,'run');assert.equal(payload.run_id,'run-one');assert.equal(payload.include_video,true);
 f.posts[0].resolve({ok:false,status:400,json:async()=>({error:'REPORT_SCOPE_INVALID'})});await pending;
 assert.ok(controls.every(control=>!control.disabled));assert.doesNotMatch(f.nodes.get('#report-message').textContent,/结果暂未确认/);
});

test('saved report with lost response keeps its request identity after scope changes and return to the page',async t=>{
 const f=fixture(t);await f.render();const pending=f.nodes.get('#report-create').onclick();
 const first=JSON.parse(f.requests.find(request=>request.method==='POST').body),saved={request:first,report_id:'already-saved'};
 f.posts[0].reject(Error('connection lost after server saved report'));await pending;
 assert.match(f.nodes.get('#report-message').textContent,/可能已保存/);assert.match(f.nodes.get('#report-message').textContent,/相同范围和附件重试/);
 f.nodes.get('#report-scope').value='project_latest';f.nodes.get('#report-scope').onchange();f.nodes.get('#report-scope').value='run';f.nodes.get('#report-scope').onchange();
 f.leave();const g=fixture(t);await g.render();const retry=g.nodes.get('#report-create').onclick();
 assert.deepEqual(JSON.parse(g.requests.find(request=>request.method==='POST').body),saved.request);
 g.posts[0].resolve(response({report_id:saved.report_id}));await retry;assert.deepEqual(g.navigations,['#/projects/project-one/reports?report_id=already-saved']);
});

test('a confirmed rejection releases its request identity while a server error keeps it',async t=>{
 const f=fixture(t);await f.render();const first=f.nodes.get('#report-create').onclick();const firstId=JSON.parse(f.requests.find(r=>r.method==='POST').body).request_id;
 f.posts[0].resolve({ok:false,status:400,json:async()=>({error:'REPORT_SCOPE_INVALID'})});await first;
 const second=f.nodes.get('#report-create').onclick();const secondId=JSON.parse(f.requests.filter(r=>r.method==='POST')[1].body).request_id;assert.notEqual(firstId,secondId);
 f.posts[1].resolve(response({error:'CREATE_FAILED'},false));await second;assert.match(f.nodes.get('#report-message').textContent,/结果暂未确认/);
 const third=f.nodes.get('#report-create').onclick();assert.equal(JSON.parse(f.requests.filter(r=>r.method==='POST')[2].body).request_id,secondId);
 f.posts[2].resolve(response({report_id:'recovered'}));await third;
});

test('real report route maps HTML failure after JSON save to 422; retry returns the existing snapshot',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'report-save-before-html-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const record={schema:'workbench/backend-run-v1',project_id:'project-one',run_id:'run-one',executed_case_id:'case-one',executed_case_version:1,executed_external_id:'CASE-1',execution_status:'FINISHED',status:'PASSED',frozen_case_content:{title:'fixture'},files:[]};
 const snapshots=new ReportSnapshots({root,caseStore:{getProject:async()=>({project_id:'project-one',name:'fixture',cases:[]})},records:async()=>[record],store:{runDirectory:()=>root}});
 snapshots.html=async()=>{throw Object.assign(Error('EACCES: controlled HTML failure'),{code:'EACCES'});};
 const server=createWorkbenchServer({reportSnapshots:snapshots,caseStore:snapshots.caseStore});
 const route=body=>new Promise(resolve=>{const req=Readable.from([Buffer.from(body)]);Object.assign(req,{method:'POST',url:'/api/case-library/projects/project-one/reports',headers:{host:'127.0.0.1:4322',origin:'http://127.0.0.1:4322','content-type':'application/json'}});
  const res=new EventEmitter();res.writeHead=status=>{res.statusCode=status;};res.end=bytes=>{res.emit('finish');resolve({status:res.statusCode,data:JSON.parse(String(bytes))});};server.emit('request',req,res);});
 const f=fixture(t);await f.render();const first=f.nodes.get('#report-create').onclick(),firstBody=f.requests.find(r=>r.method==='POST').body;
 const failed=await route(firstBody);assert.equal(failed.status,422);assert.equal(failed.data.error,'EACCES');assert.equal((await fs.readdir(root)).filter(file=>/^report-[a-f0-9]{40}\.json$/.test(file)).length,1);
 f.posts[0].resolve({ok:false,status:failed.status,json:async()=>failed.data});await first;assert.match(f.nodes.get('#report-message').textContent,/可能已保存/);
 const retry=f.nodes.get('#report-create').onclick(),secondBody=f.requests.filter(r=>r.method==='POST')[1].body;assert.equal(secondBody,firstBody);
 const recovered=await route(secondBody);assert.equal(recovered.status,201);f.posts[1].resolve(response(recovered.data));await retry;
 assert.equal((await fs.readdir(root)).filter(file=>/^report-[a-f0-9]{40}\.json$/.test(file)).length,1);assert.deepEqual(f.navigations,[`#/projects/project-one/reports?report_id=${recovered.data.report_id}`]);
});

test('report preview read failure sends one error response instead of headers twice',async()=>{
 const snapshots={get:async()=>({report_id:'report-one'}),html:async()=>{throw Error('EACCES: report unreadable');}};
 const server=createWorkbenchServer({reportSnapshots:snapshots,caseStore:{getProject:async()=>({project_id:'p'})}});
 const result=await new Promise(resolve=>{
  const req=Readable.from([]);Object.assign(req,{method:'GET',url:'/api/case-library/projects/p/reports/report-one/html',headers:{host:'127.0.0.1:4322'}});
  const res=new EventEmitter();let headers=0;
  res.writeHead=status=>{headers++;assert.equal(headers,1,'must not send success before the file is ready');res.statusCode=status;};
  res.end=body=>{res.emit('finish');resolve({status:res.statusCode,body:JSON.parse(String(body))});};
  server.emit('request',req,res);
 });
 assert.equal(result.status,422);assert.equal(result.body.error,'EACCES');
});

test('unavailable session storage warns against refreshing before and after an unknown outcome',async t=>{
 const original=globalThis.sessionStorage;globalThis.sessionStorage={getItem(){throw Error('storage denied');},setItem(){throw Error('storage denied');}};t.after(()=>{globalThis.sessionStorage=original;});
 const f=fixture(t);await f.render();const first=f.nodes.get('#report-create').onclick();assert.match(f.nodes.get('#report-message').textContent,/无法在刷新后保留请求，请勿刷新/);
 f.posts[0].reject(Error('lost response'));await first;assert.match(f.nodes.get('#report-message').textContent,/请勿刷新/);assert.match(f.nodes.get('#report-message').textContent,/先查看已保存报告/);
 const retry=f.nodes.get('#report-create').onclick();assert.equal(JSON.parse(f.requests.filter(r=>r.method==='POST')[0].body).request_id,JSON.parse(f.requests.filter(r=>r.method==='POST')[1].body).request_id);
 f.posts[1].resolve(response({report_id:'recovered'}));await retry;
});

test('creation timeout restores the form and keeps the same identity for a retry',async t=>{
 const f=fixture(t);await f.render();const original=globalThis.setTimeout;let expire;
 globalThis.setTimeout=(fn,ms)=>{assert.equal(ms,120000);expire=fn;return 0;};t.after(()=>{globalThis.setTimeout=original;});
 const first=f.nodes.get('#report-create').onclick();expire();await first;
 assert.match(f.nodes.get('#report-message').textContent,/结果暂未确认/);assert.equal(f.nodes.get('#report-scope').disabled,false);
 const retry=f.nodes.get('#report-create').onclick();assert.equal(JSON.parse(f.requests.filter(r=>r.method==='POST')[0].body).request_id,JSON.parse(f.requests.filter(r=>r.method==='POST')[1].body).request_id);
 f.posts[1].resolve(response({report_id:'recovered'}));await retry;
});

test('a cancellation request followed by a lost creation response remains unresolved',async t=>{
 const f=fixture(t);await f.render();const creating=f.nodes.get('#report-create').onclick(),cancelling=f.nodes.get('#report-cancel').onclick();
 f.posts[1].resolve(response({state:'CANCEL_REQUESTED'}));await cancelling;assert.match(f.nodes.get('#report-message').textContent,/等待服务端确认/);
 f.posts[0].reject(Error('connection lost'));await creating;assert.match(f.nodes.get('#report-message').textContent,/结果暂未确认/);assert.doesNotMatch(f.nodes.get('#report-message').textContent,/未保存新快照/);
 const retry=f.nodes.get('#report-create').onclick();const creates=f.requests.filter(r=>r.method==='POST'&&!r.url.endsWith('/cancel'));
 assert.equal(JSON.parse(creates[0].body).request_id,JSON.parse(creates[1].body).request_id);f.posts[2].resolve(response({report_id:'completed-before-cancel'}));await retry;
});

test('confirmed cancellation of a retry does not discard an earlier unknown snapshot identity',async t=>{
 const f=fixture(t);await f.render();const first=f.nodes.get('#report-create').onclick();f.posts[0].reject(Error('response lost'));await first;
 const retry=f.nodes.get('#report-create').onclick();f.posts[1].resolve({ok:false,status:422,json:async()=>({error:'REPORT_CANCELLED'})});await retry;
 assert.match(f.nodes.get('#report-message').textContent,/本次请求已取消/);assert.match(f.nodes.get('#report-message').textContent,/可能已保存/);
 const third=f.nodes.get('#report-create').onclick(),creates=f.requests.filter(r=>r.method==='POST');
 assert.equal(JSON.parse(creates[0].body).request_id,JSON.parse(creates[2].body).request_id);f.posts[2].resolve(response({report_id:'previously-saved'}));await third;
});

test('unresolved request identity survives module reload via session storage',async t=>{
 const original=globalThis.sessionStorage,values=new Map();
 globalThis.sessionStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
 t.after(()=>{globalThis.sessionStorage=original;});
 const first=await import('../web-v2/reports.js?storage-test-first'),second=await import('../web-v2/reports.js?storage-test-second');
 const payload={scope:'run',run_id:'reload-run',include_video:false,include_trace:false};
 const tracker=first.createReportRequestTracker(()=>'report-persisted','reload-project');assert.equal(tracker.forPayload(payload),'report-persisted');
 const recovered=second.createReportRequestTracker(()=>'report-new','reload-project');assert.equal(recovered.hasUnresolved,true);assert.equal(recovered.forPayload(payload),'report-persisted');
 recovered.reset();assert.equal(JSON.parse(values.get('workbench:report-requests:reload-project')).length,0);
});

test('report times convert explicit zones and leave unzoned time visibly unverified',()=>{
 assert.match(formatReportTime('2026-10-27T01:00:00Z'),/2026\/10\/27 09:00:00（北京时间）/);
 assert.match(formatReportTime('2026-10-27T09:00:00+08:00'),/2026\/10\/27 09:00:00（北京时间）/);
 assert.match(formatReportTime('2026-10-27 09:00:00'),/2026-10-27 09:00:00.*时区未记录/);
 assert.match(formatReportTime('2026-10-27T09:00:00'),/2026-10-27T09:00:00.*时区未记录/);
 assert.notEqual(formatReportTime('2026-10-27T09:00:00'),formatReportTime('2026-10-27T01:00:00Z'));
 assert.equal(formatReportTime(''),'时间未记录');assert.equal(formatReportTime('not-a-time'),'时间无效');assert.equal(formatReportTime('2026-02-31T01:00:00Z'),'时间无效');assert.equal(formatReportTime(new Date('invalid')),'时间无效');
});

test('native report options keep only this project formal runs, including historical incomplete evidence',()=>{
 const project={project_id:'project-one'},rows=[
  {project_id:'project-one',run_id:'current',purpose:'case',recorded_counts_for_case:true,counts_for_case:true,binding_status:'CURRENT',evidence_status:'COMPLETE'},
  {project_id:'project-one',run_id:'historical',purpose:'case',recorded_counts_for_case:true,counts_for_case:false,binding_status:'HISTORICAL',evidence_status:'INCOMPLETE'},
  {project_id:'project-one',run_id:'diagnostic',purpose:'diagnostic',recorded_counts_for_case:true,counts_for_case:true,binding_status:'CURRENT'},
  {project_id:'project-one',run_id:'uncounted',purpose:'case',recorded_counts_for_case:false,counts_for_case:true,binding_status:'CURRENT'},
  {project_id:'project-one',run_id:'unbound',purpose:'case',recorded_counts_for_case:true,counts_for_case:true,binding_status:'UNBOUND'},
  {project_id:'project-other',run_id:'foreign',purpose:'case',recorded_counts_for_case:true,counts_for_case:true,binding_status:'CURRENT'},
 ];
 const result=nativeReportRunRecords(project,{project_id:'project-one',records:rows});
 assert.deepEqual(result.map(row=>row.run_id),['current','historical']);assert.equal(result[1].evidence_status,'INCOMPLETE');
 assert.deepEqual(nativeReportRunRecords(project,{project_id:'project-other',records:rows}),[]);
});

test('a formal historical native run is selectable and submits the existing single-run scope',async t=>{
 const f=fixture(t,{nativeRun:true});await f.render();
 assert.match(f.paints.at(-1),/run-native/);assert.match(f.paints.at(-1),/证据 不完整/);assert.match(f.paints.at(-1),/2026\/10\/27 09:00:00（北京时间）/);
 const option=f.paints.at(-1).match(/<option value="run-native"[^>]*>[\s\S]*?<\/option>/)?.[0];assert.ok(option);assert.doesNotMatch(option,/ · 通过/);
 f.nodes.get('#report-run').value='run-native';const creating=f.nodes.get('#report-create').onclick();
 f.posts[0].resolve(response({report_id:'report-native'}));await creating;
 const payload=JSON.parse(f.requests.find(request=>request.method==='POST').body);
 assert.equal(payload.scope,'run');assert.equal(payload.run_id,'run-native');assert.equal(payload.task_id,undefined);
 assert.deepEqual(f.navigations,['#/projects/project-one/reports?report_id=report-native']);
});

test('ordinary backend runs remain selectable while foreign and diagnostic native runs cannot be selected',async t=>{
 const ordinaryRecords=[
  {schema:'workbench/backend-run-v1',project_id:'project-one',run_id:'run-one',status:'FAILED',executed_external_id:'API-1',executed_case_version:1,started_at:'2026-10-27T01:00:00Z'},
  {schema:'workbench/candidate-trial-v1',project_id:'project-other',run_id:'foreign-ordinary',status:'PASSED',executed_external_id:'OTHER',executed_case_version:1},
 ];
 const nativeRecords=[
  {project_id:'project-one',run_id:'native-formal',purpose:'case',recorded_counts_for_case:true,counts_for_case:true,binding_status:'CURRENT',status:'FAILED',external_id:'UI-1',case_version:1},
  {project_id:'project-one',run_id:'native-diagnostic',purpose:'diagnostic',recorded_counts_for_case:true,counts_for_case:true,binding_status:'CURRENT',status:'PASSED',external_id:'DIAG',case_version:1},
  {project_id:'project-other',run_id:'native-foreign',purpose:'case',recorded_counts_for_case:true,counts_for_case:true,binding_status:'CURRENT',status:'PASSED',external_id:'FOREIGN',case_version:1},
 ];
 const f=fixture(t,{ordinaryRecords,nativeRecords});await f.render();
 const html=f.paints.at(-1),select=html.match(/<select id="report-run">([\s\S]*?)<\/select>/)?.[1];assert.ok(select);
 assert.match(select,/<option value="run-one"/);assert.match(select,/API-1/);
 assert.match(select,/<option value="native-formal"/);
 assert.doesNotMatch(select,/foreign-ordinary|native-diagnostic|native-foreign/);
 f.nodes.get('#report-run').value='run-one';const creating=f.nodes.get('#report-create').onclick();
 f.posts[0].resolve(response({report_id:'report-api'}));await creating;
 const payload=JSON.parse(f.requests.find(request=>request.method==='POST').body);
 assert.equal(payload.scope,'run');assert.equal(payload.run_id,'run-one');
 assert.deepEqual(f.navigations,['#/projects/project-one/reports?report_id=report-api']);
});

test('native report tasks require actual task IDs and preserve project isolation',()=>{
 const project={project_id:'project-one'},tasks=[
  {project_id:'project-one',task_id:'older',status:'COMPLETED',created_at:'2026-10-26T01:00:00Z'},
  {project_id:'project-one',task_id:'newer',status:'RUNNING',created_at:'2026-10-27T01:00:00Z'},
  {project_id:'project-one',id:'not-a-task-id',status:'COMPLETED'},
  {project_id:'project-other',task_id:'foreign',status:'COMPLETED'},
 ];
 assert.deepEqual(nativeReportTasks(project,{project_id:'project-one',tasks}).map(task=>task.task_id),['newer','older']);
 assert.deepEqual(nativeReportTasks(project,{project_id:'project-other',tasks}),[]);
});

test('native task scope submits task_id without batch_id and preserves real status and API errors',async t=>{
 const f=fixture(t,{nativeTask:true});await f.render();
 assert.match(f.paints.at(-1),/native-task-one/);assert.match(f.paints.at(-1),/执行中/);assert.match(f.paints.at(-1),/(?:不作为|不是)普通测试批次/);
 assert.equal(f.nodes.get('#report-native-task-field').hidden,false);assert.equal(f.nodes.get('#report-run-field').hidden,true);
 const creating=f.nodes.get('#report-create').onclick();f.posts[0].resolve(response({report_id:'report-native-task'}));await creating;
 const payload=JSON.parse(f.requests.find(request=>request.method==='POST').body);
 assert.equal(payload.scope,'native_task');assert.equal(payload.task_id,'native-task-one');assert.equal(payload.batch_id,undefined);assert.equal(payload.run_id,undefined);assert.ok(payload.request_id);assert.equal(payload.include_video,false);assert.equal(payload.include_trace,false);
 assert.deepEqual(f.navigations,['#/projects/project-one/reports?report_id=report-native-task']);
 const failed=fixture(t,{nativeTask:true});await failed.render();const submitting=failed.nodes.get('#report-create').onclick();
 failed.posts[0].resolve(response({error:'REPORT_TASK_NOT_FINISHED'},false));await submitting;
 assert.match(failed.nodes.get('#report-message').textContent,/任务[^。]*未(?:结束|完成)/);assert.match(failed.nodes.get('#report-message').textContent,/等待|结束后/);assert.doesNotMatch(failed.nodes.get('#report-message').textContent,/REPORT_TASK_NOT_FINISHED/);assert.deepEqual(failed.navigations,[]);
});

for (const [code, explanation, next] of [
 ['REPORT_TASK_NOT_IN_PROJECT', /(?:不属于|不在).*项目|跨项目/, /项目|选择/],
 ['NATIVE_DSH_TASK_NOT_FOUND', /任务.*不存在|找不到.*任务/, /选择|刷新|返回/],
 ['REPORT_NATIVE_TASK_UNAVAILABLE', /任务.*(?:不可用|无法|未能)|无法.*任务/, /重试|选择|刷新|检查/],
]) test(`native task report explains ${code} and recovery without navigation`, async t => {
 const f=fixture(t,{nativeTask:true});await f.render();const submitting=f.nodes.get('#report-create').onclick();
 f.posts[0].resolve(response({error:code},false));await submitting;
 const text=f.nodes.get('#report-message').textContent;
 assert.match(text,explanation);assert.match(text,next);assert.doesNotMatch(text,new RegExp(code));assert.deepEqual(f.navigations,[]);
});

test('saved report preview offers adjacent offline HTML and structured JSON downloads', async t => {
 const f=fixture(t,{detail:true});
 const dispose=await f.render();
 try {
  assert.match(f.paints.at(-1), /下载 HTML<\/a>\s*<a class="button" href="\/api\/case-library\/projects\/project-one\/reports\/report-one\/json" download>导出 JSON<\/a>/);
 } finally { dispose(); }
});

test('report upload stays visible and changes availability and emphasis with scope',async t=>{
 const f=fixture(t,{projectLatest:true});await f.render();
 const scope=f.nodes.get('#report-scope'), upload=f.nodes.get('#report-upload');
 const create=f.nodes.get('#report-create'), reason=f.nodes.get('#report-upload-reason');
 assert.match(f.paints.at(-1),/<option value="project_latest" selected>/);
 assert.match(f.paints.at(-1),/<button\b[^>]*id="report-upload"[^>]*>/);
 assert.doesNotMatch(f.paints.at(-1).match(/<button\b[^>]*id="report-upload"[^>]*>/)[0],/\bhidden\b/);
 for(const value of ['project_latest','native_task','batch','run','project_latest']){
  scope.value=value;scope.onchange();
  const latest=value==='project_latest';
  assert.equal(upload.hidden,false,value);
  assert.equal(upload.disabled,latest,value);
  assert.equal(upload.classList.contains('primary'),!latest,value);
  assert.equal(create.classList.contains('primary'),latest,value);
  assert.equal(create.textContent,latest?'生成快照并预览':'仅生成预览',value);
  if(latest)assert.match(reason.textContent,/全项目汇总仅限本地查看.*指定前端测试任务、测试批次或单次运行/);
  else assert.equal(reason.textContent,'',value);
 }
});

test('fixed-scope upload shares preview request identity and shows binding or mixed-version decisions',async t=>{
 const blocked=fixture(t,{uploadBlocker:'CodeGate 服务地址已变更，请重新关联需求'});await blocked.render();
 assert.equal(blocked.nodes.get('#report-upload').disabled,true);
 assert.equal(blocked.nodes.get('#report-create').disabled,false);
 assert.match(blocked.nodes.get('#report-upload-reason').textContent,/重新关联/);
 const f=fixture(t);await f.render();
 const upload=f.nodes.get('#report-upload').onclick();
 const first=JSON.parse(f.requests.find(r=>r.method==='POST').body);
 f.posts[0].reject(Error('response lost'));await upload;
 const preview=f.nodes.get('#report-create').onclick();
 assert.equal(JSON.parse(f.requests.filter(r=>r.method==='POST')[1].body).request_id,first.request_id);
 f.posts[1].resolve(response({report_id:'saved'}));await preview;
 assert.match(f.navigations.at(-1),/report_id=saved/);
 const mixed=fixture(t);await mixed.render();const create=mixed.nodes.get('#report-upload').onclick();
 mixed.posts[0].resolve(response({report_id:'mixed',codegate_upload:{eligible:false,reason:'该快照跨 PRD 版本，请改选单次运行上传'}}));
 await create;assert.match(mixed.navigations.at(-1),/report_id=mixed/);
});
