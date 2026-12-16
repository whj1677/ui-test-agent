import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';

const asset = name => fs.readFile(new URL(`../web-v2/${name}`,import.meta.url),'utf8');
const [html,source,...styles] = await Promise.all([
  asset('index.html'), asset('update.js'), ...['styles.css','workspace-v2.css','update.css','theme-apple.css'].map(asset),
]);
const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const silent = '/api/update/check?silent=1';
const check = '/api/update/check';
const start = '/api/update/start';
const cancel = '/api/update/cancel';
const available = (build_number=11, mode='app-layer') => ({state:'AVAILABLE', latest:{build_number,version:`1.0.${build_number}`,notes:['更新说明']},mode});
const chromiumPath=chromium.executablePath();
const profileBrowser=path.join(os.homedir(),'AppData/Local/ms-playwright',...chromiumPath.split(path.sep).slice(-3));
const executablePath=process.env.WORKBENCH_TEST_BROWSER || [chromiumPath,profileBrowser].find(existsSync)
  || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

// Run the production markup and module in Chromium with a fake clock and an in-memory API.
async function fixture(t, initial={state:'IDLE'}, intervals={}) {
  const browser=await chromium.launch({headless:true,executablePath});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1050,height:720}});
  await page.route('**/*',route=>route.abort());
  await page.clock.install({time:0});
  await page.clock.pauseAt(1000);
  await page.setContent(html.replace(/<link\b[^>]*>|<script\b[^>]*>[\s\S]*?<\/script>/g,''));
  await page.addStyleTag({content:styles.join('\n')});
  await page.evaluate(async ({moduleUrl,initial,intervals})=>{
    const standard={enabled:true,current_version:'1.0.10',total_bytes:1258291,downloaded_bytes:0,busy_reasons:[],can_cancel:false};
    window.calls=[];
    window.replies={};
    window.toasts=[];
    window.dirty=true;
    window.dirtyChecks=0;
    const {setupUpdates}=await import(moduleUrl);
    window.cleanup=setupUpdates({status:{...standard,...initial},...intervals,
      jsonOptions:body=>({method:'POST',body}),
      isDirty:()=>{window.dirtyChecks++;return window.dirty;},toast:(...args)=>window.toasts.push(args),
      api:async (url,options)=>{
        if(url==='/api/update/result')return null;
        window.calls.push([url,options?.method]);
        let reply=window.replies[url];
        if(reply==='pending')reply=await new Promise(resolve=>{window.completeProbe=resolve;});
        if(!reply)throw Error('offline');
        return {...standard,...reply};
      },
    });
  },{moduleUrl,initial,intervals});
  return page;
}

const calls = page => page.evaluate(()=>window.calls.map(([url])=>url));
const reply = (page,url,value) => page.evaluate(([endpoint,result])=>{window.replies[endpoint]=result;},[url,value]);
const online = page => page.evaluate(()=>window.dispatchEvent(new Event('online')));
const visible = (page,state='visible') => page.evaluate(value=>{
  Object.defineProperty(document,'visibilityState',{configurable:true,value});
  document.dispatchEvent(new Event('visibilitychange'));
},state);
const dialog = page => page.locator('#update-dialog');
const banner = page => page.locator('#update-banner');
const errorText = page => page.locator('#update-status.update-error').textContent();

test('offline startup reconnects online, shows the lightweight banner and guards upgrade with isDirty',async t=>{
  const page=await fixture(t);
  assert.deepEqual(await calls(page),[silent]);
  assert.equal(await banner(page).isVisible(),false);
  assert.equal(await dialog(page).isVisible(),false);
  assert.deepEqual(await page.evaluate(()=>window.toasts),[]);
  await reply(page,silent,available());
  await online(page);
  assert.equal(await banner(page).isVisible(),true);
  assert.match(await banner(page).textContent(),/新版本 1\.0\.11.*轻量增量更新 · 1\.2 MB.*保留全部脚本、用例与测试数据/s);
  const rect=await banner(page).boundingBox();
  assert.equal(await banner(page).evaluate(el=>getComputedStyle(el).position),'fixed');
  assert.equal(rect.x+rect.width,1050-16);
  assert.equal(rect.y+rect.height,720-16);
  assert.equal(await page.locator('#update-banner-start').evaluate(el=>getComputedStyle(el).color),'rgb(255, 255, 255)');
  assert.equal(await page.locator('#update-badge').isVisible(),true);
  await page.locator('#update-banner-start').click();
  assert.equal(await banner(page).isVisible(),false);
  assert.equal(await dialog(page).isVisible(),true);
  assert.match(await errorText(page),/请先保存或取消当前编辑/);
  assert.deepEqual(await calls(page),[silent,silent]);

  await page.evaluate(()=>{window.dirty=false;});
  await reply(page,start,{...available(),state:'DOWNLOADING',can_cancel:true});
  await page.locator('#update-start').click();
  assert.equal(await page.evaluate(()=>window.dirtyChecks),2);
  assert.equal(await page.locator('#update-progress').isVisible(),true);
  assert.match(await page.locator('#update-status').textContent(),/正在下载/);
  await reply(page,'/api/update/status',{...available(),state:'WAITING_IDLE',downloaded_bytes:1258291,can_cancel:true,busy_reasons:['测试正在执行']});
  await page.clock.runFor(600);
  assert.match(await page.locator('#update-status').textContent(),/空闲后将自动升级.*测试正在执行/s);
  await online(page);
  await visible(page);
  await page.clock.fastForward(30000);
  assert.equal((await calls(page)).filter(url=>url===silent).length,2);
  await reply(page,cancel,{state:'CANCELLED'});
  await page.locator('#update-cancel').click();
  assert.match(await page.locator('#update-status').textContent(),/已取消升级/);
  assert.equal((await calls(page)).at(-1),cancel);
});

test('offline retries and current-version checks follow their intervals and pause for an available build',async t=>{
  const page=await fixture(t);
  await page.clock.runFor(29999);
  assert.deepEqual(await calls(page),[silent]);
  await reply(page,silent,{state:'UP_TO_DATE'});
  await page.clock.runFor(1);
  assert.deepEqual(await calls(page),[silent,silent]);
  await page.clock.runFor(59999);
  await visible(page);
  await visible(page,'hidden');
  assert.deepEqual(await calls(page),[silent,silent]);
  await page.clock.runFor(1);
  await visible(page);
  assert.deepEqual(await calls(page),[silent,silent,silent]);
  await page.clock.runFor(599999);
  assert.deepEqual(await calls(page),[silent,silent,silent]);
  await reply(page,silent,available(11,'full-installer'));
  await page.clock.runFor(1);
  assert.match(await banner(page).textContent(),/完整安装包 · 1\.2 MB（含运行环境更新）/);
  assert.equal(await banner(page).isVisible(),true);
  await online(page);
  await visible(page);
  await page.clock.runFor(600000);
  assert.deepEqual(await calls(page),[silent,silent,silent,silent]);
});

test('later suppresses the same build for the session, and the top badge and newer build remain actionable',async t=>{
  const page=await fixture(t,available(),{retryMs:20,recheckMs:100,focusCooldownMs:10});
  await page.locator('#update-banner-later').click();
  assert.equal(await banner(page).isVisible(),false);
  await page.locator('#update-badge').click();
  assert.equal(await dialog(page).isVisible(),true);
  await page.locator('#update-later').click();

  await reply(page,check,available());
  await page.locator('#update-check').click();
  await page.locator('#update-later').click();
  assert.equal(await banner(page).isVisible(),false);
  assert.equal(await page.locator('#update-badge').isVisible(),true);

  await reply(page,check,{state:'UP_TO_DATE'});
  await page.locator('#update-check').click();
  await page.locator('#update-later').click();
  await reply(page,silent,available(12));
  await page.clock.runFor(100);
  assert.equal(await banner(page).isVisible(),true);
  assert.match(await banner(page).textContent(),/新版本 1\.0\.12/);
  await page.locator('#update-banner-details').click();
  assert.equal(await dialog(page).isVisible(),true);
  assert.equal(await banner(page).isVisible(),false);
  assert.match(await page.locator('#update-notes').textContent(),/更新说明/);
  await page.locator('#update-later').click();
  assert.equal(await banner(page).isVisible(),false);
});

test('stale silent responses leave manual errors visible and cleanup removes timers and listeners',async t=>{
  const page=await fixture(t,{state:'FAILED',error:'旧错误'},{retryMs:30,focusCooldownMs:60});
  await reply(page,silent,'pending');
  await online(page);
  await reply(page,check,{state:'FAILED',error:'手动检查失败'});
  await page.locator('#update-check').click();
  await page.evaluate(value=>window.completeProbe(value),available());
  assert.equal(await errorText(page),'手动检查失败');
  assert.equal(await page.locator('#update-badge').isVisible(),false);
  await reply(page,silent,available(12));
  await page.clock.runFor(30);
  assert.equal(await errorText(page),'手动检查失败');
  assert.equal(await banner(page).isVisible(),false);
  await page.locator('#update-later').click();
  assert.equal(await banner(page).isVisible(),true);

  await reply(page,check,{state:'IDLE'});
  await page.locator('#update-check').click();
  const before=await calls(page);
  await page.evaluate(()=>window.cleanup());
  await online(page);
  await visible(page);
  await page.clock.runFor(300);
  assert.deepEqual(await calls(page),before);
});
