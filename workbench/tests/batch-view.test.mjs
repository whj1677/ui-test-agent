import {createRecordPoller} from '../web-v2/record-polling.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {batchSummary,batchRemainingItems,batchDetailHtml,batchRerunRequest,renderBatchPage} from '../web-v2/batch-view.js';
const item=(id,state,result='NOT_RUN')=>({case_id:id,case_version:1,external_id:id,title:id,state,result});

test('technical pass is visible without hiding pending requirement review in advanced details',()=>{
 const row={...item('a','FINISHED','PASSED'),qualification:'LIMITED_TECHNICAL_TRIAL_NOT_APPROVED'};
 const html=batchDetailHtml({batch_id:'b',state:'FINISHED',items:[row]},{project_id:'p',cases:[row]});
 assert.match(html,/运行通过/);assert.match(html,/脚本要求待核对/);
 assert.ok(html.indexOf('脚本要求待核对')<html.indexOf('高级：'));
 assert.equal(batchSummary({items:[row]}).passed,1);
});
test('stopped summary and retry only use this batch, including actual last completed result',()=>{
 const batch={batch_id:'batch-1',state:'CANCELLED',items:[item('a','FINISHED','PASSED'),item('b','CANCELLED'),item('c','NOT_RUN'),item('d','NOT_RUN')]};
 assert.deepEqual(batchSummary(batch),{total:4,passed:1,failed:0,interrupted:1,blocked:0,notStarted:2,running:0,unknown:0,processed:2});
 assert.deepEqual(batchRemainingItems(batch).map(i=>i.case_id),['b','c','d']);
 const html=batchDetailHtml(batch,{project_id:'p',cases:[...batch.items,item('e','BLOCKED'),item('f','BLOCKED')]});
 assert.match(html,/本次范围 4 条/);assert.match(html,/另外 2 条未选入本次/);assert.match(html,/选择本次未完成的 3 条/);
 assert.doesNotMatch(html,/本次范围 6 条/);
});
test('stop requested does not fabricate cancelled results or offer retry while current execution runs',()=>{
 const batch={batch_id:'b',state:'STOPPING',items:[item('a','FINISHED','PASSED'),item('b','RUNNING'),item('c','QUEUED')]};
 const summary=batchSummary(batch);assert.equal(summary.passed,1);assert.equal(summary.interrupted,0);assert.equal(summary.running,1);
 const html=batchDetailHtml(batch,{project_id:'p',cases:batch.items});assert.match(html,/结果以实际返回为准/);assert.doesNotMatch(html,/id="rerun-remaining"/);
 batch.items[1]=item('b','FINISHED','PASSED');batch.items[2]=item('c','NOT_RUN');batch.state='CANCELLED';
 assert.equal(batchSummary(batch).passed,2);assert.deepEqual(batchRemainingItems(batch).map(i=>i.case_id),['c']);
});
test('unknown and blocked results remain separate from passed; titles are escaped',()=>{
 const batch={batch_id:'b',state:'FINISHED',items:[item('<img src=x>','FINISHED','UNKNOWN'),item('b','BLOCKED'),item('c','FINISHED','FAILED')]};
 assert.equal(batchSummary(batch).unknown,1);assert.equal(batchSummary(batch).blocked,1);assert.equal(batchSummary(batch).passed,0);
 const html=batchDetailHtml(batch,{project_id:'p',cases:batch.items});assert.match(html,/&lt;img src=x&gt;/);assert.doesNotMatch(html,/<img src=x>/);
 assert.deepEqual(batchRemainingItems(batch),[]);
});
test('timeout and transport error count as failed and offer retry, with distinct status labels',()=>{
 const batch={batch_id:'b',state:'FINISHED',items:[item('t','FINISHED','TIMED_OUT'),item('e','FINISHED','ERROR'),item('old','FINISHED','TIMEDOUT')]};
 const html=batchDetailHtml(batch,{project_id:'p',cases:batch.items});
 assert.equal(batchSummary(batch).failed,3);
 assert.match(html,/执行超时（失败）/);assert.match(html,/执行异常（失败）/);
 assert.match(html,/id="rerun-failed"/);assert.doesNotMatch(html,/结果待核对/);
});
test('queued batch item is displayed as waiting, not cancelled',()=>{
 const batch={batch_id:'b',state:'RUNNING',items:[item('q','QUEUED')]};
 const html=batchDetailHtml(batch,{project_id:'p',cases:batch.items});
 assert.match(html,/排队中/);assert.doesNotMatch(html,/已取消/);
});
test('rerun requires every frozen identity and retains the original selections',()=>{
 const selection=(case_id)=>({project_id:'p',case_id,case_version:1,content_sha256:'case-hash',source_task_id:'task',candidate_version:2,bundle_sha256:'bundle',environment_id:'env'});
 const a={...item('a','FINISHED','TIMED_OUT'),selection:selection('a')};
 const b={...item('b','FINISHED','ERROR'),selection:{...selection('b'),kind:'HTTP_JSON'}};
 const request=batchRerunRequest([a,b],'p');
 assert.deepEqual(request,{ids:['a','b'],selections:[a.selection,b.selection]});
 assert.equal(request.selections[0],a.selection);assert.equal(request.selections[1],b.selection);
 for(const bad of [null,{}, {...b.selection,bundle_sha256:''}, {...b.selection,case_id:'other'}, {...b.selection,project_id:'other'}, {...b.selection,case_version:2}]){
  assert.equal(batchRerunRequest([a,{...b,selection:bad}],'p'),null);
 }
 assert.equal(batchRerunRequest([],'p'),null);
});
test('failed retry blocks incomplete frozen identity and launches only the saved selection',async()=>{
 const originalWindow=globalThis.window,originalDocument=globalThis.document;
 const handlers=new Map(),error={textContent:''},filter={};let calls=[];
 const nodes=new Map([['#batch-state-filter',filter],['#batch-action-error',error],['#rerun-failed',{addEventListener:(_,fn)=>handlers.set('retry',fn)}]]);
 globalThis.window={addEventListener(){},removeEventListener(){}};
 globalThis.document={querySelector:selector=>nodes.get(selector)||null};
 const selection={project_id:'p',case_id:'a',case_version:1,content_sha256:'case-hash',source_task_id:'task',candidate_version:2,bundle_sha256:'bundle',environment_id:'env'};
 const row={...item('a','FINISHED','ERROR'),selection:null};
 const project={project_id:'p',cases:[row]};
 const batch={batch_id:'b',project_id:'p',state:'FINISHED',items:[row]};
 const render=()=>renderBatchPage({project,query:new URLSearchParams('batch_id=b'),showPage(){},api:async()=>({batches:[batch]}),launchBatch:(...args)=>calls.push(args)});
 try{
  let dispose=await render();handlers.get('retry')();
  assert.equal(calls.length,0);assert.match(error.textContent,/冻结脚本或计划身份缺失或不匹配/);assert.match(error.textContent,/核对原记录/);dispose();
  row.selection=selection;dispose=await render();handlers.get('retry')();
  assert.equal(calls.length,1);assert.equal(calls[0][1],'selected');assert.deepEqual(calls[0][2],['a']);assert.deepEqual(calls[0][3],[selection]);assert.equal(error.textContent,'');dispose();
 }finally{globalThis.window=originalWindow;globalThis.document=originalDocument;}
});


test('mixed failed retry identifies only invalid frozen identities and offers manual selection',async()=>{
 const originalWindow=globalThis.window,originalDocument=globalThis.document;
 const handlers=new Map(),error={textContent:''},filter={};const calls=[];
 const nodes=new Map([['#batch-state-filter',filter],['#batch-action-error',error],['#rerun-failed',{addEventListener:(_,fn)=>handlers.set('retry',fn)}]]);
 globalThis.window={addEventListener(){},removeEventListener(){}};
 globalThis.document={querySelector:selector=>nodes.get(selector)||null};
 const selection=case_id=>({project_id:'p',case_id,case_version:1,content_sha256:'case-hash',source_task_id:'task',candidate_version:2,bundle_sha256:'bundle',environment_id:'env'});
 const good={...item('good','FINISHED','ERROR'),external_id:'GOOD-1',selection:selection('good')};
 const missing={...item('missing','FINISHED','TIMED_OUT'),external_id:'BAD-1',title:'缺身份',selection:null};
 const mismatch={...item('mismatch','FINISHED','FAILED'),external_id:'BAD-2',title:'身份不匹配',selection:{...selection('mismatch'),case_id:'other'}};
 const project={project_id:'p',cases:[good,missing,mismatch]},batch={batch_id:'b',project_id:'p',state:'FINISHED',items:[good,missing,mismatch]};
 try{
  const dispose=await renderBatchPage({project,query:new URLSearchParams('batch_id=b'),showPage(){},api:async()=>({batches:[batch]}),launchBatch:(...args)=>calls.push(args)});
  handlers.get('retry')();
  assert.equal(calls.length,0);assert.match(error.textContent,/BAD-1（缺身份）/);assert.match(error.textContent,/BAD-2（身份不匹配）/);
  assert.doesNotMatch(error.textContent,/GOOD-1/);assert.match(error.textContent,/本次未启动复跑/);assert.match(error.textContent,/全部测试记录.*按用例查看.*本次批次.*手动勾选/);
  dispose();
 }finally{globalThis.window=originalWindow;globalThis.document=originalDocument;}
});

test('history paints before reads finish, reuses labelled rows on return, and preserves them on failure',async t=>{
 const original={window:globalThis.window,document:globalThis.document};t.after(()=>Object.assign(globalThis,original));
 globalThis.window={addEventListener(){},removeEventListener(){}};globalThis.document={querySelector:()=>null};
 const project={project_id:'history-fast',cases:[]},paints=[];
 let release;
 const delayed=new Promise(resolve=>{release=resolve;});
 const native={project_id:project.project_id,tasks:[],records:[]};
 const rows={batches:[{batch_id:'slow-test',state:'FINISHED',items:[item('FAST-1','FINISHED','FAILED')]}]};
 const render=api=>renderBatchPage({project,query:new URLSearchParams(),showPage:html=>paints.push(html),api});
 const first=render(async path=>{await delayed;return path.includes('/console')?native:rows;});
 assert.match(paints.at(-1),/正在读取测试记录/);assert.doesNotMatch(paints.at(-1),/还没有测试记录|0 次测试/);
 release();(await first)();assert.match(paints.at(-1),/FAST-1/);
 const failed=render(async()=>{throw Error('network');});
 assert.match(paints.at(-1),/正在更新；先显示/);assert.match(paints.at(-1),/FAST-1/);
 (await failed)();assert.match(paints.at(-1),/更新失败，保留上次已读取的记录/);assert.match(paints.at(-1),/1 失败/);
 const fresh=render(async path=>path.includes('/console')?native:{batches:[]});
 (await fresh)();assert.doesNotMatch(paints.at(-1),/FAST-1/);assert.match(paints.at(-1),/还没有测试记录/);
});

test('history read times out visibly; navigation aborts without painting a late result or leaking another project',async t=>{
 const original={window:globalThis.window,document:globalThis.document};t.after(()=>Object.assign(globalThis,original));
 let leave;globalThis.window={addEventListener:(_,fn)=>{leave=fn;},removeEventListener(){}};globalThis.document={querySelector:()=>null};
 const paints=[],signals=[];
 const stalled=(_path,{signal})=>new Promise((resolve,reject)=>{
   signals.push(signal);const timer=setTimeout(()=>resolve({batches:[]}),1000);
   signal.addEventListener('abort',()=>{clearTimeout(timer);reject(Error('aborted'));},{once:true});
 });
 const render=()=>renderBatchPage({project:{project_id:'history-timeout',cases:[]},query:new URLSearchParams(),showPage:html=>paints.push(html),api:stalled,readTimeoutMs:15});
 const dispose=await render();assert.match(paints.at(-1),/读取超过 15 秒/);assert.match(paints.at(-1),/重新读取/);
 assert.doesNotMatch(paints.at(-1),/FAST-1|还没有测试记录/);assert.ok(signals.every(signal=>signal.aborted));dispose();
 const pending=render(),paintCount=paints.length;leave();(await pending)();assert.equal(paints.length,paintCount);
});

test('record polling backs off with one timer, resets after success and aborts on disposal',async t=>{
  const timers=new Map(), replies=[true,Error('read'),Error('read'),Error('read'),Error('read'),true];
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{const id=Symbol();timers.set(id,{fn,ms});return id;});
  t.mock.method(globalThis,'clearTimeout',id=>timers.delete(id));
  const delayed=Promise.withResolvers();
  let signal, confirmed=0;
  const poller=createRecordPoller(async current=>{
    signal=current;const reply=replies.length?replies.shift():await delayed.promise;
    if(reply instanceof Error)throw reply;
    if(!current.aborted)confirmed++;
    return reply;
  });
  await poller.refresh();
  for(const ms of [2500,4000,8000,15000,15000,2500]){
    assert.equal(timers.size,1);
    const [id,next]=[...timers][0];assert.equal(next.ms,ms);timers.delete(id);
    const pending=next.fn();
    if(!replies.length && ms===2500 && confirmed===2){
      poller.dispose();assert.equal(signal.aborted,true);delayed.resolve(true);
    }
    await pending;
  }
  assert.equal(confirmed,2);assert.equal(timers.size,0);
});

test('ordinary detail reads only its own batch for direct, wrapped and list responses',async t=>{
  const previous={window:globalThis.window,document:globalThis.document};t.after(()=>Object.assign(globalThis,previous));
  globalThis.window={addEventListener(){},removeEventListener(){}};
  globalThis.document={querySelector:selector=>selector==='#batch-state-filter'?{}:null};
  const project={project_id:'p',cases:[]},batch={project_id:'p',batch_id:'b',state:'FINISHED',items:[]};
  for(const response of [batch,{batch},{batches:[batch]}]){
    const reads=[],html=[];
    const dispose=await renderBatchPage({project,query:new URLSearchParams('batch_id=b'),showPage:page=>html.push(page),
      api:async url=>{reads.push(url);return response;}});
    dispose();
    assert.deepEqual(reads,['/api/case-library/projects/p/batches/b']);
    assert.match(html.at(-1),/本次用例/);
  }
});

test('terminal native detail verifies only the requested task after compact progress',async t=>{
  const previous={window:globalThis.window,document:globalThis.document};t.after(()=>Object.assign(globalThis,previous));
  globalThis.window={addEventListener(){},removeEventListener(){}};
  globalThis.document={querySelector:selector=>selector==='#history-case-filter'?{}:null,querySelectorAll:()=>[]};
  const reads=[],html=[],task={project_id:'p',id:'n/1',task_id:'n/1',status:'PARTIAL',items:[]};
  const dispose=await renderBatchPage({project:{project_id:'p',cases:[]},query:new URLSearchParams('native_task=n%2F1'),showPage:page=>html.push(page),
    api:async url=>{reads.push(url);return url.includes('/console')?{project_id:'p',tasks:[task],records:[]}:task;}});
  dispose();
  assert.deepEqual(reads,['/api/case-library/projects/p/native-dsh/tasks/n%2F1?view=progress',
    '/api/case-library/projects/p/native-dsh/console?view=summary&task_id=n%2F1']);
  assert.match(html.at(-1),/部分完成/);
});

test('active native detail reads compact progress without loading history',async t=>{
  const previous={window:globalThis.window,document:globalThis.document};t.after(()=>Object.assign(globalThis,previous));
  globalThis.window={addEventListener(){},removeEventListener(){}};
  globalThis.document={querySelector:selector=>selector==='#history-case-filter'?{}:null,querySelectorAll:()=>[]};
  const reads=[],html=[];
  const dispose=await renderBatchPage({project:{project_id:'p',cases:[]},query:new URLSearchParams('native_task=n'),showPage:page=>html.push(page),
    api:async url=>{reads.push(url);return {project_id:'p',id:'n',task_id:'n',status:'RUNNING',counts:{passed:1,failed:0},items:[{case_id:'c',external_id:'TC-1',status:'PASSED'}]};}});
  dispose();
  assert.deepEqual(reads,['/api/case-library/projects/p/native-dsh/tasks/n?view=progress']);
  assert.match(html.at(-1),/TC-1/);
});
