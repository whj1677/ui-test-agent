import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {testBlockersHtml} from '../web-v2/test-blockers.js';
import {nativeConsoleModel} from '../web-v2/native-console-view.js';

const source=await fs.readFile(new URL('../web-v2/app.js',import.meta.url),'utf8');
const start=source.indexOf('async function renderProjectOverview('), end=source.indexOf('function filteredCases(',start);
assert.ok(start>=0&&end>start);
const renderer=source.slice(start,end);

async function homepage({tasks=[],loadError=false}={}) {
  let html='';
  const project={project_id:'p',name:'合成项目',cases:[{case_id:'case-a',current_version:1,versions:[{version:1,content:{case_type:'UI',status:'CONFIRMED'}}]}]};
  const context=vm.createContext({testBlockersHtml,Promise,Set,encodeURIComponent,location:{hash:'#/projects/p'},route:()=>({projectId:'p'}),
    api:async url=>url.endsWith('/batches')?{batches:[]}:url.endsWith('/execution-records')?{records:[]}:url.endsWith('/requirements/sources')?{sources:[]}:{ui_status:'CONFIGURED'},
    loadAutomationReadiness:async()=>[],loadNativeConsole:async()=>loadError?{load_error:true}:{tasks,scripts:[]},
    nativeConsoleModel,storedCaseType:()=> 'UI',currentContent:item=>item.versions[0].content,
    batchSummary:()=>({passed:0,failed:0}),fmtDate:value=>value,stateLabel:value=>value,esc:value=>String(value),setBreadcrumb(){},showPage(value){html=value;},errorLabels:{}});
  vm.runInContext(renderer,context);await context.renderProjectOverview(project);
  return html.match(/<section class="project-next"[\s\S]*?<\/section>/)?.[0]||'';
}

test('finished and failed tasks direct users to their own records without implying a pass',async()=>{
  for(const status of ['COMPLETED','FAILED','PARTIAL']) {
    const html=await homepage({tasks:[{task_id:'native-one',status,created_at:'2026-01-01'}]});
    assert.match(html,/查看最近前端测试任务结果/);
    assert.match(html,/#\/projects\/p\/batches\?native_task=native-one/);
    assert.match(html,/任务状态不代表测试通过/);
    assert.match(html,/继续前端测试/);
  }
});

test('active, registration-only and unavailable tasks do not claim a completed result',async()=>{
  for(const task of [{task_id:'a',status:'RUNNING'}, {task_id:'b',status:'COMPLETED',kind:'REGISTER_EXISTING_DRAFT'}]) {
    const html=await homepage({tasks:[task]});
    assert.doesNotMatch(html,/查看最近前端测试任务结果/);
    assert.match(html,/前端测试/);
  }
  assert.match(await homepage({tasks:[{task_id:'a',status:'RUNNING'}]}),/运行中/);
  assert.match(await homepage({tasks:[{task_id:'b',status:'COMPLETED',kind:'REGISTER_EXISTING_DRAFT'}]}),/仅登记/);
  assert.match(await homepage({loadError:true}),/状态暂未读取/);
  assert.match(await homepage(),/还没有前端测试任务/);
});
