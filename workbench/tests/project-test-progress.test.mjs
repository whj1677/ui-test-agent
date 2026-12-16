import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {trackProjectTests,chooseTestRecord, testProgressView, workbenchProgressView} from '../web-v2/project-test-progress.js';
import {renderTestProgress} from '../web-v2/test-progress.js';

test('active project batch outranks newer terminal tasks and previews',()=>{
  const running={batch_id:'b',state:'RUNNING',items:[{state:'RUNNING',external_id:'Q-2'},{state:'FINISHED',result:'PASSED'},{state:'BLOCKED'}]};
  assert.equal(chooseTestRecord([{task_id:'n',status:'COMPLETED',created_at:'2026-01-03'}],[{state:'PREVIEW'},running]),running);
  assert.equal(testProgressView({...running,mode:'diagnostic'}).executed,0);
  const view=testProgressView(running);
  assert.deepEqual([view.currentCase,view.executed,view.total,view.blocked],['Q-2',1,3,1]);
  assert.match(renderTestProgress(view), /本次测试 3 条[\s\S]*正式结果 1\/3/);
  const finished = testProgressView({...running,state:'FINISHED',results_unverified:true});
  assert.match(renderTestProgress(finished), /上次测试 3 条/);
});
test('blocked drafts and diagnostic passes never fill the formal result meter',()=>{
  const task={id:'n',status:'BLOCKED',items:[{case_id:'a',status:'NOT_RUN'}],drafts:[{case_id:'a',draft_status:'BLOCKED_PRECONDITION'}],runs:[{case_id:'a',status:'PASSED',purpose:'diagnostic'}]};
  const view=testProgressView(task);
  assert.deepEqual([view.tone,view.executed,view.total,view.blocked],['blocked',0,1,1]);
  assert.equal(testProgressView(task,true).tone,'unknown');
  assert.equal(testProgressView(null,true).executed,null);
  assert.equal(workbenchProgressView({status:'ready',native_dsh:{state_unconfirmed:true}}).tone,'unknown');
});

test('global active native polling uses task progress and renders its current case',async t=>{
  const previous={window:globalThis.window,document:globalThis.document};t.after(()=>Object.assign(globalThis,previous));
  globalThis.window={addEventListener(){}};
  globalThis.document={getElementById:()=>null,querySelector:()=>null};
  const host={contains:()=>false,replaceChildren(){}}, urls=[];
  const tracker=trackProjectTests(host,async url=>{
    urls.push(url);
    return {project_id:'p',id:'n',status:'RUNNING',items:[{case_id:'a',external_id:'TC-1',status:'RUNNING'}]};
  });
  tracker.enter('@workbench');
  await tracker.health({status:'ready',native_dsh:{project_id:'p',active_task_id:'n'}});
  tracker.enter(null);
  assert.deepEqual(urls,['/api/case-library/projects/p/native-dsh/tasks/n?view=progress']);
});

test('disk failure stages explain the available and required space', () => {
  const task = { id: 't', status: 'PARTIAL', stage: 'LOW_DISK', disk_budget: { free_bytes: 0, required_bytes: 1024 ** 3 } };
  assert.match(testProgressView(task).stage, /剩余 0 MB，至少需要 1 GB/);
  assert.doesNotMatch(testProgressView({ ...task, stage: 'NATIVE_DSH_UNAVAILABLE' }).stage, /NATIVE_DSH/);
});

const failedTask={
  project_id:'p/1',id:'native-1',status:'FAILED',results_unverified:true,
  error:'NATIVE_DSH_TURN_FAILED',turn_reason_kind:'error',turn_error_code:'TOOL_ERROR',
  batch_progress:{current:2,total:10},resumable:true,remaining_case_ids:['a','b'],
  execution_overview:{selected_count:200,attempted_case_count:198,attempt_count:212,
    formal_case_count:197,diagnostic_count:3,unattempted_case_count:2,remaining_case_count:2},
};
const counts={selected_count:200,formal_executed_count:197,passed_count:196,failed_count:1,
  blocked_count:0,unverified_count:1,not_run_count:2};
const passedCounts={...counts,formal_executed_count:200,passed_count:200,failed_count:0,unverified_count:0,not_run_count:0};

test('200 selected cases never stand in for verified results or override a failed task',()=>{
  for (const state of [null,'loading','error']) {
    const view=testProgressView(failedTask,false,state && {state});
    assert.deepEqual([view.tone,view.total,view.executed,view.passed,view.failed],['failed',200,null,null,null]);
    assert.match(view.activity,/第 2\/10 批.*模型请求或工具调用异常结束.*TOOL_ERROR/);
    const html=renderTestProgress(view);
    assert.match(html,/is-failed[\s\S]*已选 200 条/);
    assert.doesNotMatch(html,/is-done|上次测试 200 条|正式结果 200/);
  }
  const view=testProgressView(failedTask,false,{state:'verified',summary:counts});
  assert.deepEqual([view.tone,view.executed,view.passed,view.failed,view.notRun,view.blocked,view.unverified],
    ['failed',197,196,1,2,0,1]);
});

test('Native completion needs verified passes and ordinary batches need every result',()=>{
  const task={...failedTask,status:'COMPLETED',error:null};
  const verified=summary=>testProgressView(task,false,{state:'verified',summary});
  assert.equal(testProgressView(task).tone,'unverified');
  assert.equal(verified(counts).tone,'partial');
  assert.equal(verified({...passedCounts,unverified_count:1}).tone,'partial');
  assert.equal(verified({...passedCounts,selected_count:0,passed_count:0}).tone,'partial');
  assert.equal(verified({...counts,blocked_count:200}).tone,'blocked');
  assert.equal(verified(passedCounts).tone,'done');
  assert.equal(verified(passedCounts).toneLabel,'全部通过');
  assert.equal(testProgressView({...task,kind:'REGISTER_EXISTING_DRAFT'}).tone,'done');
  for (const [status,tone] of Object.entries({STOP_UNCONFIRMED:'unknown',RUNNING:'running',FAILED:'failed',
    TIMED_OUT:'failed',TIMEDOUT:'failed',CANCELLED:'partial',INTERRUPTED:'partial',PARTIAL:'partial',BLOCKED:'blocked'})) {
    assert.equal(testProgressView({...task,status},false,{state:'verified',summary:passedCounts}).tone,tone);
  }
  for (const state of ['FINISHED','COMPLETED']) {
    const batch=(...results)=>testProgressView({batch_id:'batch-1',state,items:results.map(result=>({state:'FINISHED',result}))});
    assert.equal(batch('PASSED','PASSED').tone,'done');
    assert.equal(batch('PASSED','ERROR').tone,'partial');
    assert.equal(batch('PASSED',null).tone,'partial');
    assert.notEqual(batch().tone,'done');
  }
});

// Component tests load local modules in a blank document, without a server or workbench bootstrap.
let browser;
test.after(async()=>browser?.close());
async function progressPage(t,task) {
  browser ??= await chromium.launch();
  const page=await browser.newPage({reducedMotion:'reduce'});
  t.after(()=>page.close());
  await page.route('**/*',async route=>{
    const {pathname}=new URL(route.request().url());
    if (pathname==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><main id="project-test-progress"></main>'});
    if (!/^\/[\w-]+\.(js|css)$/.test(pathname)) return route.abort();
    await route.fulfill({contentType:pathname.endsWith('.js')?'application/javascript':'text/css',
      body:await readFile(new URL('../web-v2'+pathname,import.meta.url))});
  });
  await page.goto('https://component.invalid/');
  for (const name of ['test-progress','theme-apple']) await page.addStyleTag({url:'/'+name+'.css'});
  await page.clock.install();
  await page.evaluate(async task=>{
    const {trackProjectTests}=await import('/project-test-progress.js');
    const project_id=task.project_id;
    window.row=task;
    window.requests=[];
    window.tracker=trackProjectTests(document.querySelector('main'),async (url,{signal})=>{
      if(url.endsWith('/batches')) return {batches:[]};
      if(url.includes('/console?')) {
        const request=Promise.withResolvers();
        requests.push({...request,url,signal});
        return request.promise;
      }
      return url.endsWith('/tasks?view=summary') ? {project_id,tasks:[row]} : row;
    });
    window.verify=(summary,remaining_case_ids=[])=>requests.at(-1).resolve({project_id,tasks:[
      {task_id:row.id,project_id,summary,remaining_case_ids,resumable:remaining_case_ids.length>0},
    ]});
    tracker.enter(project_id);
  },task);
  return page;
}

test('opening a failed task verifies once per dialog, preserves counts on poll and closes before both links',async t=>{
  const page=await progressPage(t,failedTask), dialog=page.locator('dialog');
  const open=()=>page.locator('[data-open-test-progress]').click();
  assert.equal(await page.evaluate(()=>requests.length),0);
  await open();
  assert.equal(await page.evaluate(()=>requests[0].url),'/api/case-library/projects/p%2F1/native-dsh/console?view=summary&task_id=native-1');
  assert.deepEqual(await page.locator('.is-failed').evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).getPropertyValue('--test-progress-accent').trim())),['#d70015','#d70015']);
  const text=await dialog.innerText();
  assert.match(text,/已选 200 条/);
  assert.match(text,/已尝试 198 条 · 未尝试 2 条（共记录 212 次尝试）/);
  assert.match(text,/正在核验正式执行结果与冻结脚本/);
  assert.equal((text.match(/核验中…/g)||[]).length,2);
  assert.equal(await dialog.locator('progress').count(),0);
  await page.evaluate(summary=>verify(summary,['a']),counts);
  assert.equal(await dialog.locator('progress').getAttribute('value'),'197');
  assert.match(await dialog.innerText(),/已选 200 条 · 记录 212 次尝试（覆盖 198 条，含诊断 3 次）/);
  assert.deepEqual(await dialog.locator('.test-progress-dialog__metric strong').allTextContents(),['196','1','2','1','0']);
  await page.clock.fastForward(45001);
  assert.equal(await page.evaluate(()=>requests.length),1);
  assert.match(await dialog.innerText(),/继续未执行用例（剩余 1 条）/);
  await page.evaluate(()=>{
    window.addEventListener('hashchange',()=>window.modalAtNavigation=Boolean(document.querySelector('dialog[open]')));
    document.querySelector('[data-progress-href*="batches"]').click();
  });
  await page.waitForFunction(()=>window.modalAtNavigation===false);
  assert.equal(await page.evaluate(()=>location.hash),'#/projects/p%2F1/batches?native_task=native-1');
  await open();
  assert.equal(await page.evaluate(()=>requests.length),2);
  await dialog.getByText('继续未执行用例',{exact:false}).click();
  assert.equal(await page.evaluate(()=>location.hash),'#/projects/p%2F1/native-dsh?resume_task=native-1');
  assert.equal(await dialog.count(),0);
  assert.ok(await page.evaluate(()=>requests[1].signal.aborted));
});

test('started dialog verifies on transition, keeps results across polls and rechecks frozen files on reopen',async t=>{
  const page=await progressPage(t,{...failedTask,status:'RUNNING',results_unverified:false,error:null,resumable:false});
  await page.evaluate(()=>{
    window.dispatchEvent(new CustomEvent('workbench-test-started',{detail:{projectId:row.project_id,record:row}}));
  });
  assert.equal(await page.locator('dialog.is-running').count(),1);
  assert.equal(await page.evaluate(()=>requests.length),0);
  await page.evaluate(()=>window.row={...row,status:'COMPLETED',results_unverified:true});
  await page.clock.fastForward(2501);
  assert.equal(await page.locator('dialog.is-unverified').count(),1);
  await page.evaluate(summary=>verify(summary),passedCounts);
  for (const ms of [4001,45001]) {
    await page.clock.fastForward(ms);
    assert.equal(await page.evaluate(()=>requests.length),1);
    assert.equal(await page.locator('dialog.is-done [data-field="tone-label"]').innerText(),'全部通过');
    assert.equal(await page.locator('dialog progress').getAttribute('value'),'200');
  }
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog').count(),0);
  await page.locator('[data-open-test-progress]').click();
  assert.equal(await page.evaluate(()=>requests.length),2);
  await page.evaluate(summary=>verify(summary),counts);
  assert.equal(await page.locator('dialog.is-partial [data-field="tone-label"]').innerText(),'部分完成');
});

test('failed verification retries on the next poll and leaving the project aborts the pending request',async t=>{
  const page=await progressPage(t,failedTask);
  await page.locator('[data-open-test-progress]').click();
  await page.evaluate(()=>requests[0].reject(Error('offline')));
  assert.match(await page.locator('dialog').innerText(),/正式结果暂未核验完成，请打开测试记录查看权威计数。/);
  await page.clock.fastForward(45001);
  assert.equal(await page.evaluate(()=>requests.length),2);
  await page.evaluate(()=>tracker.enter(null));
  assert.ok(await page.evaluate(()=>requests[1].signal.aborted));
  assert.equal(await page.locator('dialog').count(),0);
});
