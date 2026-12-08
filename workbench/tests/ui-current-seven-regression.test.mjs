import {designFields} from '../web-v2/case-content-view.js';
import { manualCheckFields } from '../web-v2/manual-check-plan.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {testBlockersHtml} from '../web-v2/test-blockers.js';
import {nativeConsoleModel} from '../web-v2/native-console-view.js';

// These checks execute the real render and navigation handlers against in-memory
// data. They never start a workbench, browser, external model or target system.
const source = await fs.readFile(new URL('../web-v2/app.js', import.meta.url), 'utf8');
const between = (start, end) => {
  const left = source.indexOf(start), right = source.indexOf(end, left);
  assert.ok(left >= 0 && right > left, `missing source boundaries ${start}`);
  return source.slice(left, right);
};
const overviewSource = between('async function renderProjectOverview(', 'function filteredCases(');
const navigationSource = between('function isDirty()', "window.addEventListener('beforeunload'");
const editorSource = between('function openCaseEdit(', 'const BUILD_TERMINAL');
const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

async function overview(tasks, options = {}) {
  let html = '';
  const project = { project_id:'p', name:'合成项目', cases:[{ case_id:'c', current_version:1, versions:[{version:1, content:{case_type:'UI',status:'CONFIRMED'}}]}] };
  const context = vm.createContext({
    testBlockersHtml, Promise, Set, encodeURIComponent, location:{hash:'#/projects/p'}, route:()=>({projectId:'p'}),
    api:async url => url.endsWith('/batches') ? {batches:[]} : url.endsWith('/execution-records') ? {records:[]} : url.endsWith('/requirements/sources') ? {sources:[]} : {ui_status:'CONFIGURED'},
    loadAutomationReadiness:async()=>[],
    loadNativeConsole:async()=>options.unavailable ? {load_error:true} : {tasks, scripts:[]},
    nativeConsoleModel,
    storedCaseType:()=> 'UI', currentContent:item=>item.versions[0].content,
    batchSummary:()=>({passed:0,failed:0}), fmtDate:value=>String(value), stateLabel:value=>value,
    esc, setBreadcrumb(){}, showPage(value){html=value;}, errorLabels:{},
  });
  vm.runInContext(overviewSource, context);
  await context.renderProjectOverview(project);
  const next = html.match(/<section class="project-next"[\s\S]*?<\/section>/)?.[0];
  assert.ok(next, 'homepage must render a suggested next action');
  return next.replaceAll('&amp;', '&');
}

for (const status of ['COMPLETED', 'FAILED', 'PARTIAL']) test(`homepage directs the user to the recorded ${status} front-end task`, async () => {
  const task = {task_id:'task-example',status,created_at:'2026-11-01T01:00:00Z',finished_at:'2026-11-01T01:01:00Z'};
  const next = await overview([task]);
  assert.match(next, /(?:结果|记录|任务)/);
  assert.match(next, /(?:batches|native-dsh)/);
  assert.doesNotMatch(next, /<strong>开始前端测试<\/strong>/);
});

test('homepage keeps an active task distinct from completion and empty or unavailable history', async () => {
  const running = await overview([{task_id:'task-running',status:'RUNNING',created_at:'2026-11-01T01:00:00Z'}]);
  assert.doesNotMatch(running, /<strong>[^<]*(?:已完成|已通过)[^<]*<\/strong>/);
  assert.match(running, /(?:任务|进度|测试)/);
  const empty = await overview([]);
  assert.doesNotMatch(empty, /native_task=task-running|已完成|已通过/);
  const unavailable = await overview([], {unavailable:true});
  assert.doesNotMatch(unavailable, /native_task=task-running|已完成|已通过/);
});

function editorHarness() {
  const nodes = new Map(), state = {editing:null, environmentDirty:false}, location = {hash:'#/projects/p/cases/c?tab=content&return=%23%2Fprojects%2Fp%2Fautomation%3Ftest_type%3Dall%26selected%3Dc%252Cd'};
  const origin = '#/projects/p/automation?test_type=all&selected=c%2Cd';
  let allowLeave = false, confirms = 0, rendered = 0;
  const fields = {external_id:'CASE-1',title:'合成用例',module:'',status:'PENDING_CONFIRMATION',preconditions:'',test_data:'',case_type:'UI'};
  const row = {querySelector:selector=>({value:selector==='[data-action]'?'打开页面':'页面显示结果'})};
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, {listeners:{},disabled:false,value:'',textContent:'',className:'',
      addEventListener(type, handler){this.listeners[type]=handler;},
      querySelector(inner){return inner==='[type=submit]'?node('#submit'):null;}});
    return nodes.get(selector);
  };
  const document = {querySelector:node, querySelectorAll:selector=>selector==='.edit-step'?[row]:[]};
  const project = {project_id:'p',name:'合成项目',revision:5};
  const content = {...fields, steps:[{order:1,action:'打开页面',expected:'页面显示结果'}]};
  const item = {case_id:'c',external_id:'CASE-1',current_version:1};
  const version = {version:1,content};
  const context=vm.createContext({
    manualCheckFields, designFields, state, location, document, URLSearchParams, encodeURIComponent, structuredClone, esc,
    route:()=>({query:new URLSearchParams(location.hash.split('?')[1] || '')}),
    setBreadcrumb(){}, showPage(){}, hasExecutionFeedbackDraft:()=>false, render(){rendered++;},
    confirm(){confirms++;return allowLeave;}, FormData:class {get(key){return fields[key] ?? null;}},
    mutate:async()=>({...project,revision:6}),jsonOptions:body=>body,toast(){}, messageFor:error=>String(error),
  });
  vm.runInContext(navigationSource + editorSource, context);
  return {context,state,location,origin,node,project,item,version,fields,
    setAllow(value){allowLeave=value;}, get confirms(){return confirms;},get rendered(){return rendered;}};
}

function assertSelectionPreserved(hash, origin) {
  if (hash.startsWith('#/projects/p/automation?')) {
    const params = new URLSearchParams(hash.split('?')[1]);
    assert.equal(params.get('test_type'), 'all');
    assert.equal(params.get('selected'), 'c,d');
  } else {
    assert.match(hash, /^#\/projects\/p\/cases\/c\?/);
    const params = new URLSearchParams(hash.split('?')[1]);
    assert.equal(params.get('return'), origin);
  }
}

test('cancel editing returns to the original context and preserves the selected cases', () => {
  const h=editorHarness();
  h.context.openCaseEdit(h.project,h.item,h.version);
  h.node('#cancel-edit').listeners.click();
  assertSelectionPreserved(h.location.hash,h.origin);
  assert.equal(h.confirms,0);
});

test('declining to abandon unsaved edits keeps the form and confirms before navigation', () => {
  const h=editorHarness();
  h.context.openCaseEdit(h.project,h.item,h.version);
  h.node('#case-edit-form').listeners.input();
  const before=h.location.hash;
  h.node('#cancel-edit').listeners.click();
  assert.equal(h.confirms,1);
  assert.equal(h.location.hash,before);
  assert.equal(h.state.editing?.dirty,true);
  h.setAllow(true);
  h.node('#cancel-edit').listeners.click();
  assert.equal(h.confirms,2);
  assertSelectionPreserved(h.location.hash,h.origin);
});

test('saving an edited case opens its new version without dropping the original selection', async () => {
  const h=editorHarness();
  h.context.openCaseEdit(h.project,h.item,h.version);
  h.node('#case-edit-form').listeners.input();
  await h.node('#case-edit-form').listeners.submit({preventDefault(){}});
  assertSelectionPreserved(h.location.hash,h.origin);
  assert.equal(new URLSearchParams(h.location.hash.split('?')[1]).get('version'),'2');
  assert.equal(h.confirms,0);
});

test('saving a new case version clears stale result and script identifiers', async () => {
  const h=editorHarness();
  h.location.hash += '&run_id=old-run&native_run=old-native&batch_id=old-batch&script_task=old-task&candidate=1';
  h.context.openCaseEdit(h.project,h.item,h.version);
  await h.node('#case-edit-form').listeners.submit({preventDefault(){}});
  const query = new URLSearchParams(h.location.hash.split('?')[1]);
  assert.equal(query.get('version'), '2');
  assert.equal(query.get('return'),h.origin);
  for (const key of ['run_id','native_run','batch_id','script_task','candidate']) assert.equal(query.has(key),false,`${key} belongs to the previous version`);
});

for (const status of ['BLOCKED', 'PARTIAL']) {
  test(`${status} rerun shows the disk budget and a collapsed technical code`, () => {
    const html = testBlockersHtml({ kind: 'FROZEN_SCRIPT_RERUN', status, error: 'LOW_DISK',
      disk_budget: { free_bytes: 320 * 1024 ** 2, required_bytes: 1.25 * 1024 ** 3 } }, 'p');
    assert.match(html, /当前剩余 320 MB，至少需要 1.25 GB/);
    const [primary, detail] = html.split('</p><details class="error-tech-details">');
    assert.doesNotMatch(primary, /LOW_DISK/);
    assert.match(detail, /^<summary>查看技术详情<\/summary>.*<code>LOW_DISK<\/code>/);
  });
}
