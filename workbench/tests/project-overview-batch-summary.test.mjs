import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { testBlockersHtml } from '../web-v2/test-blockers.js';
import { batchSummary } from '../web-v2/batch-view.js';

// Exercise the actual homepage renderer with normal, timeout, exception and queued data.
const source = await fs.readFile(new URL('../web-v2/app.js', import.meta.url), 'utf8');
const start = source.indexOf('async function renderProjectOverview(');
const end = source.indexOf('function filteredCases(', start);
assert.ok(start >= 0 && end > start);
const renderer = source.slice(start, end);

test('recent batch homepage uses the same finished failure classification as batch details', async () => {
  const items = ['PASSED', 'FAILED', 'TIMEDOUT', 'TIMED_OUT', 'ERROR'].map(result => ({ state:'FINISHED', result }));
  items.push({ state:'QUEUED', result:'ERROR' });
  const latest = { batch_id:'batch-1', state:'RUNNING', created_at:'2026-01-01', items };
  let html = '';
  const context = vm.createContext({testBlockersHtml,
    Promise, Set, encodeURIComponent, location:{ hash:'#/projects/p' }, route:()=>({projectId:'p'}),
    api:async url => url.endsWith('/batches') ? { batches:[latest] } : url.endsWith('/execution-records') ? { records:[] } : url.endsWith('/requirements/sources') ? {sources:[]} : {},
    loadAutomationReadiness:async()=>[], loadNativeConsole:async()=>({load_error:true}),
    batchSummary, storedCaseType:()=>'', currentContent:()=>null, fmtDate:value=>value,
    stateLabel:value=>value, esc:value=>String(value), setBreadcrumb(){}, showPage(value){html=value;}, errorLabels:{},
  });
  vm.runInContext(renderer, context);
  await context.renderProjectOverview({project_id:'p', name:'合成项目', cases:[]});
  assert.match(html, /<span class="passed"><strong>1<\/strong> 通过<\/span>/);
  assert.match(html, /<span class="failed"><strong>4<\/strong> 失败<\/span>/);
  assert.match(html, /<span><strong>1<\/strong> 进行中<\/span>/);
  assert.equal(batchSummary(latest).failed, 4);
});

test('overview shows a non-ready shell immediately, reuses its environment, and discards aborted supplements',async()=>{
  const controller=new AbortController(),shown=[],requests=[],pending=[];
  const read=kind=>new Promise(resolve=>pending.push(()=>resolve(kind)));
  const context=vm.createContext({testBlockersHtml,Promise,Set,encodeURIComponent,location:{hash:'#/projects/p'},route:()=>({projectId:'p'}),
    api:(url,options)=>{requests.push({url,signal:options.signal});return read(url.endsWith('/batches')?{batches:[]}:url.endsWith('/execution-records')?{records:[]}:{sources:[]});},
    loadAutomationReadiness:(_project,options)=>{requests.push({signal:options.signal});return read([]);},
    loadNativeConsole:(_project,_api,options)=>{requests.push({signal:options.signal});return read({load_error:true});},
    batchSummary,storedCaseType:()=>'',currentContent:()=>null,fmtDate:value=>value,stateLabel:value=>value,
    esc:value=>String(value),setBreadcrumb(){},showPage:html=>shown.push(html),errorLabels:{}});
  vm.runInContext(renderer,context);
  const render=context.renderProjectOverview({project_id:'p',name:'先显示项目',cases:[]},{initialEnvironment:{ui_status:'CONFIGURED'},signal:controller.signal});
  assert.equal(shown.length,1);assert.match(shown[0],/<h1>先显示项目<\/h1>/);assert.match(shown[0],/状态尚未取得，不代表已就绪或数量为 0/);
  assert.equal(requests.some(request=>request.url?.split('?')[0].endsWith('/environment')),false);
  assert.ok(requests.every(request=>request.signal===controller.signal));
  controller.abort();context.location.hash='#/projects/other/cases';shown.push('new page');pending.forEach(resolve=>resolve());await render;
  assert.deepEqual(shown.slice(1),['new page']);
});

test('a failed readiness read remains unknown instead of becoming zero ready cases',async()=>{
  let html='';
  const context=vm.createContext({testBlockersHtml,Promise,Set,encodeURIComponent,location:{hash:'#/projects/p'},route:()=>({projectId:'p'}),
    api:async url=>url.endsWith('/batches')?{batches:[]}:url.endsWith('/execution-records')?{records:[]}:{sources:[]},
    loadAutomationReadiness:async()=>{throw Error('read failed');},loadNativeConsole:async()=>({load_error:true}),
    batchSummary,storedCaseType:()=>'',currentContent:()=>null,fmtDate:value=>value,stateLabel:value=>value,
    esc:value=>String(value),setBreadcrumb(){},showPage:value=>{html=value;},errorLabels:{}});
  vm.runInContext(renderer,context);
  await context.renderProjectOverview({project_id:'p',name:'项目',cases:[]},{initialEnvironment:{}});
  assert.match(html,/普通批次准备状态未取得/);assert.doesNotMatch(html,/普通批次：0 条可检查运行/);
});
