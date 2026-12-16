// VT-0045-04. Component fixtures use a blank browser document and local modules.
// No HTTP listener, workbench bootstrap, project data or external network is used.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { workspaceFacade } from './fixtures/workspace-frontend.mjs';

const web = new URL('../web-v2/', import.meta.url);
const app = await readFile(new URL('app.js', web), 'utf8');
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function fixture(t, hash = '') {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'component.invalid') {
      if (url.pathname === '/') return route.fulfill({contentType:'text/html', body:'<!doctype html><meta charset="utf-8"><main></main>'});
      if (/^\/[\w-]+\.js$/.test(url.pathname) && url.pathname !== '/app.js') {
        return route.fulfill({contentType:'application/javascript', body:await readFile(new URL(url.pathname.slice(1),web))});
      }
    }
    await route.abort();
  });
  await page.goto('https://component.invalid/'+hash);
  await page.evaluate(() => {
    window.showPage = html => { document.querySelector('main').innerHTML = html; };
    window.$ = selector => document.querySelector(selector);
  });
  return page;
}

function part(from, to) {
  const start = app.indexOf(from), end = app.indexOf(to, start + 1);
  assert.ok(start >= 0 && end > start, from);
  return app.slice(start, end);
}

test('CodeGate header, case filters and saved reports fit desktop viewports', async t => {
  const page = await fixture(t);
  const index = await readFile(new URL('index.html', web), 'utf8');
  const styles = [...index.matchAll(/rel="stylesheet" href="\/workspace\/([^"]+)"/g)];
  await page.addStyleTag({ content: (await Promise.all(styles.map(([, file]) => readFile(new URL(file, web), 'utf8')))).join('\n') });
  await page.evaluate(header => {
    document.querySelector('main').outerHTML = `<div class="shell"><aside class="sidebar"></aside><div class="workspace">
      <div class="workspace-header">${header}</div><main class="content"></main></div></div>`;
    document.querySelector('#breadcrumbs').innerHTML = '<a>项目</a><span>/</span><a>园区访客预约与门岗核销</a><span>/</span><a>工作台</a><span>/</span><strong>用例</strong>';
    const codegate = document.querySelector('#codegate-project');
    codegate.hidden = false;
    codegate.innerHTML = '<div class="cg-pill"><span>已关联 · 园区访客预约与门岗核销 · CodeGate 测试项目</span><details><summary>项目关联</summary></details></div>';
    document.querySelector('#service-label').textContent = '工作台服务运行中';
  }, index.match(/<header class="topbar">[^]*?<\/header>/)[0]);
  const views = [
    `<section class="panel case-list"><div class="panel-body"><div class="table-toolbar"><div class="filters">
      <label class="search"><input placeholder="按编号或标题搜索"></label><select><option>${'很长的模块名称'.repeat(14)}</option></select>
      <select><option>全部内容状态</option></select><select><option>全部类型</option></select>
      </div></div><div class="table-wrap"><table><tbody><tr><td>本页</td><td><button class="case-link"><span>${'园区访客预约与门岗核销'.repeat(6)}</span></button></td>
      <td>未分类</td><td>内容已确认</td><td>查看用例 <button class="button small">删除</button></td></tr></tbody></table></div></div></section>`,
    `<div class="report-layout"><section class="panel"><div class="panel-body">创建固定快照报告</div></section>
      <section class="panel report-saved"><div class="table-wrap"><table><tbody><tr><td>2026-12-09 09:00 · 指定前端测试任务</td><td>100 条</td>
      <td><a>预览报告</a> <button class="button small">上传到 CodeGate</button></td></tr></tbody></table></div></section></div>`,
  ];
  for (const width of [1440, 1024, 761, 760]) {
    await page.setViewportSize({ width, height: 900 });
    for (const view of views) {
      const layout = await page.evaluate(html => {
        document.querySelector('main').innerHTML = html;
        const { scrollWidth, clientWidth } = document.documentElement;
        const topbar = document.querySelector('.topbar');
        const caseColumns = [...document.querySelectorAll('.case-list td')].map(cell => getComputedStyle(cell).whiteSpace);
        return { scrollWidth, clientWidth, overflow: topbar.scrollWidth > topbar.clientWidth, wrapping: getComputedStyle(topbar).flexWrap, caseColumns };
      }, view);
      assert.ok(layout.scrollWidth <= layout.clientWidth, `page overflow at ${width}px`);
      assert.equal(layout.overflow, false, `topbar overflow at ${width}px`);
      if (width === 1440) {
        assert.equal(layout.wrapping, 'nowrap');
        if (layout.caseColumns.length) assert.deepEqual(layout.caseColumns.slice(1), ['normal', 'nowrap', 'nowrap', 'nowrap']);
      }
    }
  }
});

async function codegateFixture(t) {
  const page = await fixture(t, '#/projects/project-12345678/cases');
  const responses = {
    config: {authenticated:true}, alerts: [], projects: [], 'project-12345678': {cases:[]},
    state: {binding:{requirement_title:'需求', synced_prd_version:1}, watch:{}, missing_req_ids:[], cases:{}},
    'sync-cases': {},
  };
  let pending;
  await page.route('**/api/**', async route => {
    const endpoint = new URL(route.request().url()).pathname.split('/').pop();
    if (endpoint === pending?.endpoint) await pending.promise;
    await route.fulfill({json:responses[endpoint]});
  });
  await page.evaluate(async () => {
    showPage('<div id="codegate-project"></div><div id="codegate-alert"></div><button id="codegate-connection"></button>' +
      '<dialog id="codegate-dialog"></dialog><div id="toast" class="toast" role="status"></div>');
    await import('/codegate.js');
  });
  const summary = page.locator('.cg-pill summary');
  await summary.waitFor();
  async function start(action, endpoint) {
    pending = {endpoint, ...Promise.withResolvers()};
    await summary.click();
    await page.locator(`#codegate-project [data-cg="${action}"]`).click();
    return pending.resolve;
  }
  return {page, summary, start};
}

test('CodeGate 全量同步立即反馈，刷新后仍在忙碌且完成时明确提示', async t => {
  const {page, summary, start} = await codegateFixture(t);
  const sync = page.locator('[data-cg=sync]');
  const finish = await start('sync', 'sync-cases');
  assert.match(await page.locator('#toast.visible').innerText(), /正在.*同步/);
  assert.match(await summary.innerText(), /同步中/);
  assert.ok(await sync.isDisabled());
  await page.evaluate(() => {
    window.oldPill = $('.cg-pill');
    document.dispatchEvent(new Event('codegate-page'));
  });
  await page.waitForFunction(() => !oldPill.isConnected);
  assert.match(await summary.innerText(), /同步中/);
  assert.ok(await sync.isDisabled());
  finish();
  await page.waitForFunction(() => !$('[data-cg=sync]').disabled);
  assert.doesNotMatch(await summary.innerText(), /同步中/);
  assert.match(await page.locator('#toast.visible:not(.error)').innerText(), /完成.*同步|同步.*成功/);
});

test('CodeGate keeps sync success distinct from a subsequent refresh error and translates the code', async t => {
  const {page, start} = await codegateFixture(t);
  const finish = await start('sync', 'sync-cases');
  await page.route('**/codegate/state', route => route.fulfill({status:503, json:{error:'CASE_ASSISTANT_UNAVAILABLE'}}));
  finish();
  const error = await page.locator('#toast.visible.error').innerText();
  assert.match(error, /完成.*同步.*刷新失败.*AI 用例助手尚未启用/);
  assert.doesNotMatch(error, /CASE_ASSISTANT_UNAVAILABLE/);
});

test('CodeGate 设置、关联和变更影响在请求期间显示加载弹窗，状态栏在内容上方', async t => {
  const {page, start} = await codegateFixture(t);
  const dialog = page.locator('#codegate-dialog');
  for (const [action, endpoint, ready] of [
    ['settings', 'config', 'save'], ['bind', 'projects', 'bind-save'], ['impact', 'state', 'pull-impact'],
  ]) {
    const finish = await start(action, endpoint);
    assert.ok(await dialog.isVisible(), action);
    assert.match(await dialog.locator('.cg-loading[role=status]').innerText(), /正在读取/);
    finish();
    await dialog.locator(`[data-cg="${ready}"]`).waitFor();
    assert.equal(await dialog.locator('header + #codegate-message[role=status] + section').count(), 1);
    await dialog.locator('[data-cg=close]').click();
  }
});

test('01 · both legacy task pollers cancel timers and discard a terminal read after leaving', async t => {
  const page = await fixture(t);
  await page.addScriptTag({content:part('async function renderBuildTasksRoute(', 'function failureSummary(')});
  for (const development of [false,true]) {
    const result = await page.evaluate(async development => {
      const timers = new Map(), paints = [];
      window.setTimeout = (fn, ms) => { timers.set(fn,ms); return fn; };
      window.clearTimeout = fn => timers.delete(fn);
      window.BUILD_TERMINAL = new Set(['READY']);
      const controller = new AbortController(), late = Promise.withResolvers();
      const task = {source:{project_id:'p'},task_status:'RUNNING',active_attempt_id:'attempt',authorization:development?{logical_id:'d'}:{}};
      let reads = 0, current = true;
      window.api = (_, {signal}) => { if(signal!==controller.signal)throw Error('wrong lifetime'); return ++reads===1?task:late.promise; };
      window.renderBuildTaskDetail = (_,row) => paints.push(row.task_status);
      const dispose = await renderBuildTasksRoute({project_id:'p'}, 'task', () => current, controller.signal);
      const [[tick,ms]] = timers;
      const polling = tick();
      current = false; controller.abort(); dispose();
      late.resolve({...task,task_status:'READY'}); await polling;
      await tick();
      return {reads,paints,ms,remaining:timers.size};
    },development);
    assert.deepEqual(result,{reads:2,paints:['RUNNING'],ms:1500,remaining:0});
  }
  assert.match(app,/installProjectPage\(renderBuildTasksRoute\(/);
});

test('02 · both progress dialog entries stop the displayed project/task once and refresh that task', async t => {
  for (const mode of ['global-native','global-batch','started-batch']) {
    const page = await fixture(t);
    await page.evaluate(async mode => {
      const global=mode.startsWith('global'), native=mode==='global-native';
      const {trackProjectTests} = await import('/project-test-progress.js');
      const project_id='project/one', taskId=native?'native-1':'batch-1';
      const row=native?{project_id,id:taskId,status:'RUNNING'}:{project_id,batch_id:taskId,state:'RUNNING'};
      window.calls=[];window.stopReply=Promise.withResolvers();
      const tracker=trackProjectTests($('main'),async (url,options) => {
        calls.push({url,method:options.method,headers:options.headers,body:options.body});
        if(options.method==='POST')return stopReply.promise;
        if(url.endsWith('/batches'))return {batches:[]};
        if(url.includes('summary'))return {project_id,tasks:[]};
        return row;
      });
      tracker.enter(global?'@workbench':project_id);
      if(global) {
        await tracker.health(native?{native_dsh:{project_id,active_task_id:taskId}}:{active_batch_id:taskId,active_batch_project_id:project_id});
        $('[data-open-test-progress]').click();
      } else window.dispatchEvent(new CustomEvent('workbench-test-started',{detail:{projectId:project_id,record:row}}));
      window.setStopping=state=>{row[native?'status':'state']=state;};
      window.leave=()=>tracker.enter(null);
    },mode);
    const native=mode==='global-native';
    const button=page.getByRole('button',{name:'停止本次测试'});
    await button.click();
    assert.ok(await button.isDisabled());
    await page.evaluate(()=>{ $('[data-field="stop"]').click(); stopReply.reject(Error('WORKBENCH_UNREACHABLE')); });
    await page.waitForFunction(()=>!$('[data-field="stop-error"]').hidden && !$('[data-field="stop"]').disabled);
    const error=await page.locator('[data-field="stop-error"]').innerText();
    assert.match(error,/停止未确认：.+/);assert.doesNotMatch(error,/WORKBENCH_/);
    const path='/api/case-library/projects/project%2Fone/'+(native?'native-dsh/tasks/native-1':'batches/batch-1');
    const calls=await page.evaluate(()=>window.calls);
    assert.deepEqual(calls.filter(c=>c.method==='POST'),[{url:path+'/stop',method:'POST',headers:{'content-type':'application/json'},body:'{}'}]);
    assert.equal(calls.at(-1).url,path+(native?'?view=progress':''));
    await page.evaluate(state=>{
      setStopping(state);window.stopReply=Promise.withResolvers();$('[data-field="stop"]').click();stopReply.resolve({});
    },native?'STOP_UNCONFIRMED':'STOPPING');
    await page.waitForFunction(()=>/正在停止|停止尚未确认/.test($('[data-field="headline"]').textContent));
    assert.ok(await button.isDisabled());
    await page.evaluate(()=>leave());
  }
});

test('03 · failed native summary and detail polls retain the same manual text and file controls', async t => {
  const page = await fixture(t);
  await page.clock.install();
  await page.evaluate(async () => {
    const {trackProjectTests}=await import('/project-test-progress.js');
    const row={project_id:'p',id:'native-m',status:'RUNNING',manual_checks:[{id:'m',status:'WAITING',phase:'OBSERVE',deadline:new Date(Date.now()+60000)}]};
    window.offline=false;
    window.tracker=trackProjectTests($('main'), async url=>{
      if(url.endsWith('/batches'))return {batches:[]};
      if(offline)throw Error('WORKBENCH_UNREACHABLE');
      return structuredClone(url.includes('summary')?{project_id:'p',tasks:[row]}:row);
    });
    tracker.enter('p');
    const check=row.manual_checks[0];
    window.done=()=>{offline=false;row.status='COMPLETED';row.manual_checks=[];};
    window.nextCheck=()=>{row.status='RUNNING';row.manual_checks=[{...check,id:'second'}];};
  });
  await page.locator('[name=actual]').fill('看到了红灯');
  await page.locator('[name=attachments]').setInputFiles({name:'red.png',mimeType:'image/png',buffer:Buffer.from('photo')});
  await page.evaluate(async ()=>{
    window.original=$('#manual-check-dialog'); offline=true;
    await tracker.health({}); await tracker.health({native_dsh:{project_id:'p',active_task_id:'native-m'}});
  });
  for (const delay of [0,3500]) {
    await page.clock.fastForward(delay);
    await page.waitForFunction(()=>!$('[data-poll-retry]').hidden);
    assert.deepEqual(await page.evaluate(()=>[original===$('#manual-check-dialog'),$('[name=actual]').value,$('[name=attachments]').files[0].name]),[true,'看到了红灯','red.png']);
  }
  await page.evaluate(()=>done());await page.clock.fastForward(3500);
  await page.waitForFunction(()=>!$('#manual-check-dialog'));
  await page.evaluate(()=>{nextCheck();return tracker.health({native_dsh:{project_id:'p',active_task_id:'native-next'}});});
  await page.waitForFunction(()=>Boolean($('#manual-check-dialog')));
  await page.evaluate(()=>tracker.enter(null));
  assert.equal(await page.locator('#manual-check-dialog').count(),0);
});

test('04 · Back dismisses delete and pending completion cannot navigate the new route',async t=>{
  const page=await fixture(t,'#/projects/p/cases');
  await page.addScriptTag({content:part('function openModal(', 'const projectIndex')});
  await page.evaluate(async ()=>{
    const {openCaseLifecycle}=await import('/case-lifecycle.js');
    window.modalRoot=document.createElement('div');document.body.append(modalRoot);window.esc=String;
    window.writes=0;window.changed=0;window.reply=Promise.withResolvers();
    window.openDelete=()=>openCaseLifecycle({project:{project_id:'p',cases:[{case_id:'c',current_version:1,versions:[{version:1}]}]},ids:['c'],
      openModal,mutate:()=>{writes++;return reply.promise;},jsonOptions:x=>x,onChanged:()=>changed++});
    history.pushState(null,'','#/projects/p/cases/c');openDelete();
    window.confirmButton=$('#modal-confirm');
    history.back();
  });
  await page.waitForFunction(()=>!$('#modal-confirm'));
  // A queued intent issued before the hashchange handler also has to be inert.
  await page.evaluate(()=>{openDelete();location.hash='#/projects/q';$('#modal-confirm').click();});
  assert.equal(await page.evaluate(()=>writes),0);
  await page.waitForFunction(()=>!$('#modal-confirm'));
  await page.evaluate(()=>{history.replaceState(null,'','#/projects/p/cases');openDelete();$('#modal-confirm').click();location.hash='#/projects/q';reply.resolve({});});
  await page.waitForFunction(()=>!$('#modal-confirm'));
  assert.deepEqual(await page.evaluate(()=>[writes,changed]),[1,0]);
});

test('05 · overview refreshes recent task and next action only for its own mounted project',async t=>{
  const page=await fixture(t,'#/projects/p');
  await page.addScriptTag({content:part('async function renderProjectOverview(', 'function filteredCases(')});
  await page.evaluate(async ()=>{
    Object.assign(window,{route:()=>({projectId:'p'}),esc:String,setBreadcrumb(){},storedCaseType:()=> 'UI',currentContent:()=>({status:'CONFIRMED'}),
      fmtDate:String,testBlockersHtml:()=>'',loadAutomationReadiness:async()=>[],api:async()=>({}),reads:0});
    const task={task_id:'native-test',status:'RUNNING'}; window.finish=id=>window.dispatchEvent(new CustomEvent('workbench-test-finished',{detail:{projectId:id}}));
    window.loadNativeConsole=async()=>{reads++;return {tasks:[task],scripts:[],cases:[]};};window.nativeConsoleModel=(_,x)=>x;
    window.leave=await renderProjectOverview({project_id:'p',name:'项目',cases:[{}]},{initialEnvironment:{ui_status:'CONFIGURED'}});
    task.status='COMPLETED';finish('other');
  });
  assert.match(await page.locator('.recent-native-tasks').innerText(),/运行中/);
  assert.match(await page.locator('.recent-native-tasks + .recent-batch-empty').innerText(),/暂无记录/);
  await page.evaluate(()=>finish('p'));
  await page.waitForFunction(()=>$('.project-next').textContent.includes('查看最近前端测试任务结果'));
  assert.match(await page.locator('.recent-native-tasks').innerText(),/已完成/);
  assert.equal(await page.evaluate(()=>{leave();finish('p');return reads;}),2);
});

test('06 · active batch keeps filter, unchanged row and disclosure while raw JSON waits for open',async t=>{
  const page=await fixture(t);await page.clock.install();
  await page.evaluate(async ()=>{
    const {renderBatchPage}=await import('/batch-view.js');
    let reads=0;window.serialized=[];
    window.leave=await renderBatchPage({project:{project_id:'p',cases:[]},query:new URLSearchParams('batch_id=batch-1'),showPage,api:async()=>{
      const n=++reads;return {batch_id:'batch-1',state:'RUNNING',items:[{case_id:'a',state:'QUEUED'},{case_id:'b',state:n===1?'QUEUED':'FINISHED',result:'PASSED'}],
        toJSON(){serialized.push(n);return {read:n};}};
    }});
    window.filter=$('#batch-state-filter');filter.focus();window.row=$('tbody tr');window.details=$('.batch-technical');
  });
  await page.clock.fastForward(2500);
  assert.deepEqual(await page.evaluate(()=>[document.activeElement===filter,$('tbody tr')===row,$('.batch-progress progress').value,serialized.length]),[true,true,1,0]);
  await page.evaluate(()=>{details.open=true;});await page.waitForFunction(()=>details.querySelector('pre').textContent.includes('2'));
  await page.clock.fastForward(2500);
  assert.deepEqual(await page.evaluate(()=>[details===$('.batch-technical'),details.open,JSON.parse(details.querySelector('pre').textContent).read]),[true,true,3]);
  await page.evaluate(()=>leave());
});

test('07 · early notes submit is prevented and the saved observation survives history failure',async t=>{
  const page=await fixture(t);
  const result=await page.evaluate(async ()=>{
    const {executionNotesHtml,mountExecutionNotes}=await import('/execution-notes.js');
    showPage(executionNotesHtml());const history=Promise.withResolvers(),writes=[];
    const init=mountExecutionNotes({root:$('main'),projectId:'p',runId:'r',api:(_,options)=>{if(!options)return history.promise;writes.push(options.text);return {note_id:'n',text:options.text};},jsonOptions:x=>x});
    const form=$('form'),button=$('button');form.elements.observation.value='现场观察';
    const early=form.dispatchEvent(new Event('submit',{cancelable:true}));const locked=button.disabled;
    history.reject(Error('WORKBENCH_UNREACHABLE'));await init;
    const enabled=!button.disabled;form.requestSubmit();await Promise.resolve();
    return {early,locked,enabled,writes};
  });
  assert.deepEqual(result,{early:false,locked:true,enabled:true,writes:['现场观察']});
});

test('08 · assistant startup retry repeats reads in place and unlocks the original composer',async t=>{
  const page=await fixture(t);
  await page.addScriptTag({content:workspaceFacade.toString()});
  await page.evaluate(async ()=>{
    const {renderCaseAssistant}=await import('/case-assistant.js');
    window.attempts=0;window.leave=await renderCaseAssistant({project:{project_id:'p'},showPage,requirementsApi:workspaceFacade(),
      assistantApi:{list:async()=>{if(++attempts===1)throw Error('WORKBENCH_UNREACHABLE');return {conversations:[]};}}});
    window.composer=$('[data-ca-text]');
  });
  assert.ok(await page.locator('[data-ca-upload]').isDisabled());
  assert.match(await page.locator('[data-ca-error]').innerText(),/连接/);
  await page.getByRole('button',{name:'重新加载'}).click();
  assert.deepEqual(await page.evaluate(()=>[attempts,composer===$('[data-ca-text]'),composer.readOnly,$('[data-ca-send]').disabled,$('[data-ca-upload]').disabled]),[2,true,false,false,false]);
  await page.evaluate(()=>leave());
});

test('assistant focus refresh keeps chat nodes, expanded details and scroll position while a turn completes', async t => {
  const page = await fixture(t);
  await page.addScriptTag({content:workspaceFacade.toString()});
  await page.addStyleTag({content:'.ca-feed {height:120px;overflow:auto} .ca-message {min-height:90px}'});
  const result = await page.evaluate(async () => {
    const {renderCaseAssistant} = await import('/case-assistant.js');
    const requirementsApi = workspaceFacade({conversation_id:'c'});
    const assistant = requirementsApi.state('p').assistant;
    Object.assign(assistant, {selected_turn_id:'A', selected_draft_indices:[0]});
    const first = {id:'A', status:'COMPLETED', user_message_id:'m0', questions:['范围？'], checks:{issues:['检查提示']}};
    const conversation = {id:'c', active_turn_id:'B', turns:[first, {id:'B', status:'RUNNING'}],
      messages:Array.from({length:6}, (_,i) => ({id:'m'+i, role:'user', text:'消息'+i}))};
    let reads = 0;
    const leave = await renderCaseAssistant({project:{project_id:'p'}, showPage, requirementsApi,
      assistantApi:{list:async () => ({conversations:[]}), get:async () => { reads++; return structuredClone(conversation); }}});
    const refresh = async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      await new Promise(resolve => setTimeout(resolve, 0));
    };
    const feed = $('.ca-feed'), message = $('.ca-message'), checks = $('.ca-checks'), progress = $('[data-ca-cancel]');
    $('.ca-history-questions').open = checks.open = true;
    feed.scrollTop = 80;
    await refresh();
    const unchanged = [reads, message.isConnected, checks.isConnected, progress.isConnected,
      $('.ca-history-questions').open, checks.open, feed.scrollTop];
    conversation.turns[1].stage = 'GENERATING';
    feed.scrollTop = feed.scrollHeight - feed.clientHeight - 12;
    const nearBottom = feed.scrollTop;
    await refresh();
    const progressOnly = [message.isConnected, checks.isConnected, feed.scrollTop === nearBottom];
    conversation.messages.push({id:'m6', role:'assistant', text:'生成完成'});
    conversation.turns[1].status = 'COMPLETED';
    conversation.active_turn_id = null;
    await refresh();
    const completed = [assistant.selected_turn_id, assistant.selected_draft_indices, $('[data-ca-turn]').value,
      $('.ca-history-questions').open, feed.scrollTop === feed.scrollHeight - feed.clientHeight];
    assistant.selected_turn_id = 'A'; // A late workspace snapshot still has the original selection.
    await refresh();
    const selected = $('[data-ca-turn]').value;
    await leave();
    return {unchanged, progressOnly, completed, selected};
  });
  assert.deepEqual(result.unchanged, [2, true, true, true, true, true, 80]);
  assert.deepEqual(result.progressOnly, [true, true, true]);
  assert.deepEqual(result.completed, ['B', [], 'B', true, true]);
  assert.equal(result.selected, 'B');
});

test('assistant editing preserves other expanded previews, checks and the terminal error', async t => {
  const page = await fixture(t);
  await page.addScriptTag({content:workspaceFacade.toString()});
  const states = await page.evaluate(async () => {
    const {renderCaseAssistant} = await import('/case-assistant.js');
    const turn = {id:'A', status:'FAILED', partial_draft:true, error:'CASE_ASSISTANT_DSH_FAILED',
      cases:[{title:'A', original:{title:'原始稿'}}, {title:'B'}], checks:{issues:['核对']}};
    const leave = await renderCaseAssistant({project:{project_id:'p'}, showPage, requirementsApi:workspaceFacade({conversation_id:'c'}),
      assistantApi:{list:async () => ({conversations:[]}), get:async () => ({id:'c', turns:[turn], messages:[]})}});
    const expanded = () => [...document.querySelectorAll('[data-ca-results] details')].map(n => n.open);
    for (const node of document.querySelectorAll('[data-ca-results] details:not(details details)')) node.open = true;
    $('[data-ca-edit="0"]').click();
    const editing = expanded();
    $('[data-ca-cancel-edit]').click();
    const cancelled = expanded();
    await leave();
    return {editing, cancelled};
  });
  assert.deepEqual(states.editing, [true, true, true, true]);
  assert.deepEqual(states.cancelled, [true, true, true, false, true]);
});

test('09 · case and page selection update counts, actions and script link without repaint or scrolling',async t=>{
  const page=await fixture(t,'#/projects/p/cases');
  await page.addScriptTag({content:[part('function esc(', 'function toast('),part('function filteredCases(', 'async function loadAutomationReadiness('),
    part('async function renderCases(', 'async function exportCases(')].join('\n')});
  await page.evaluate(async ()=>{
    Object.assign(window,await import('/case-selection.js'),await import('/case-review.js'),await import('/workflow.js'),
      await import('/prd-coverage-view.js'),await import('/case-content-view.js'));
    window.setBreadcrumb=()=>{};window.state={selected:new Map(),pageSize:10};window.scrolls=0;window.scrollTo=()=>scrolls++;
    const cases=['a','b'].map(case_id=>({case_id,external_id:case_id,title:case_id,current_version:1,versions:[{version:1,content:{case_type:'UI',status:'PENDING_CONFIRMATION'}}]}));
    await renderCases({project_id:'p',cases});window.row=$('tbody tr');
  });
  await page.locator('.case-check').first().check();
  assert.match(await page.locator('#confirm-selected-content').innerText(),/（1）/);
  await page.locator('#page-select').check();
  assert.deepEqual(await page.evaluate(()=>[row===$('tbody tr'),scrolls,$('#export-selected').textContent,$('#delete-selected').disabled,
    new URLSearchParams(location.hash.split('?')[1]).get('selected'),$('#workspace-scripts').getAttribute('href')]),
    [true,0,'导出所选（2）',false,'a,b','#/projects/p/automation?selected=a%2Cb']);
});

test('10 · stable search and row selection, 25/page, cross-page rerun and frozen revision',async t=>{
  const page=await fixture(t,'#/projects/p/execution-list?batch_id=batch-1');
  await page.evaluate(async ()=>{
    const {renderExecutionList}=await import('/execution-list.js');
    const items=Array.from({length:26},(_,i)=>({case_id:'c'+i,external_id:'TC-'+i,case_version:1,state:'FINISHED',result:'FAILED',run_id:'r'+i,
      selection:{source_task_id:'s',candidate_version:1,bundle_sha256:'sha'}}));
    const batch={batch_id:'batch-1',project_id:'p',items,state:'FINISHED'};
    const records=items.map(item=>({...item.selection,run_id:item.run_id,project_id:'p',batch_id:'batch-1',source_build_task_id:'s',
      executed_case_id:item.case_id,executed_case_version:1,status:'FAILED',finished_at:'2026-01-01'}));
    await renderExecutionList({project:{project_id:'p',cases:[]},query:new URLSearchParams('batch_id=batch-1'),showPage,
      api:async url=>url.endsWith('/batches')?{batches:[batch]}:url.endsWith('/execution-records')?{records}:{project_id:'p'},
      onRerun:rows=>window.rerun=rows.map(row=>row.case_id),onRevise:rows=>window.revise=rows.map(row=>row.case_id)});
    window.search=$('#execution-search');window.row=$('tbody tr');window.detail=row.querySelector('details');detail.open=true;
  });
  await page.locator('#execution-search').fill('TC-');
  assert.deepEqual(await page.evaluate(()=>[document.activeElement===search,$('tbody tr')===row,detail.open,$('tbody').rows.length]),[true,true,true,25]);
  await page.locator('[data-select-row]').first().check();
  assert.ok(await page.evaluate(()=>$('tbody tr')===row));
  await page.locator('#execution-next').click();assert.equal(await page.locator('tbody tr').count(),1);
  await page.locator('[data-select-row]').check();await page.locator('#execution-rerun').click();await page.locator('#execution-revise').click();
  assert.ok(await page.locator('#execution-prev').isDisabled());
  // Even a synthetic change during editing cannot alter the captured revision scope.
  await page.evaluate(()=>{const box=$('[data-select-row]');box.checked=false;box.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.locator('#execution-feedback').fill('观察到不符');await page.locator('#execution-revision-ack').check();await page.locator('#execution-revision-submit').click();
  assert.deepEqual(await page.evaluate(()=>[rerun,revise]),[['c0','c25'],['c0','c25']]);
  await page.locator('#execution-revision-cancel').click();assert.ok(await page.locator('#execution-prev').isEnabled());
});

test('设计预审轮询随弹窗关闭或离页停止，过期缺口须重新同步，单项补全保留目标', async t => {
  const id = 'project-12345678', page = await fixture(t, '#/projects/'+id+'/cases?view=prd');
  const gaps = [{req_id:'R1', kind:'weak_assertion', case_ids:['UI-001'], missing_criteria:['核对编号'], summary:'补强断言'}];
  let review = {state:'queued', review_id:1, fingerprint:'abc', gaps:[], stale:false, local_dirty:false};
  const reads = [], starts = [], sends = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let result;
    if (path.endsWith('/design-review')) {
      if (route.request().method() === 'POST') starts.push(route.request().postDataJSON());
      reads.push(review.state);
      result = review;
    } else if (path.endsWith('/state')) result = {binding:{synced_source_id:'doc',synced_prd_version:1},
      watch:{design_review:review}, design_review_local_dirty:review.local_dirty, missing_req_ids:[], cases:{}};
    else if (path.endsWith('/messages')) { sends.push(route.request().postDataJSON()); result = {}; }
    else if (path.endsWith('/conversations')) result = {id:'chat'};
    else if (path.endsWith('/alerts')) result = [];
    else result = {authenticated:true};
    await route.fulfill({json:result});
  });
  await page.evaluate(async () => {
    document.body.innerHTML = '<div id="codegate-project"></div><div id="codegate-alert"></div><button id="codegate-connection"></button><dialog id="codegate-dialog"></dialog>';
    await import('/codegate.js');
  });
  const dialog = page.locator('#codegate-dialog');
  async function openReview() {
    await page.locator('#codegate-project summary').click();
    await page.locator('#codegate-project [data-cg=design-review]').click();
  }
  await openReview();
  await dialog.getByText('排队中').waitFor();
  await dialog.getByRole('button',{name:'关闭'}).click();
  const count = reads.length;
  await page.waitForTimeout(2100);
  assert.equal(reads.length,count);
  await openReview();
  await dialog.getByText('排队中').waitFor();
  review = {...review,state:'pending_review',local_dirty:true,gaps,alignment:{reqs_total:2,reqs_covered:1,criteria_total:3,criteria_covered:1}};
  await dialog.getByText('断言薄弱').waitFor();
  await dialog.getByRole('button',{name:/按预审缺口一键补全/}).click();
  await dialog.locator('#codegate-message').getByText(/同步并重新预审/).waitFor();
  assert.deepEqual(sends,[]);
  review = {...review,local_dirty:false};
  await dialog.getByRole('button',{name:'同步并重新预审'}).click();
  await dialog.getByRole('button',{name:'补充此缺口'}).click();
  await page.waitForURL('**/#/projects/'+id+'/requirements');
  assert.deepEqual(starts,[{force:true}]);
  assert.equal(sends[0].mode,'prd_gap_addition');
  assert.equal(sends[0].gap_source,'design_review');
  assert.deepEqual(sends[0].target_req_ids,['R1']);
  assert.equal(sends[0].gap_index,0);
  assert.equal(sends[0].source_id,'doc');
  assert.equal(await dialog.isVisible(),false);
  review = {...review,state:'running'};
  await openReview();
  await dialog.getByText('预审中').waitFor();
  await page.evaluate(() => {location.hash = '#/projects';});
  const leaving = reads.length;
  await page.waitForTimeout(2100);
  assert.equal(reads.length,leaving);
  assert.equal(await dialog.isVisible(),false);
});
