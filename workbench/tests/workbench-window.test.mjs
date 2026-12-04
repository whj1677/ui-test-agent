import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {chromium} from '@playwright/test';
import {ManagedWorkbenchWindow,workbenchWindowEntry} from '../server/workbench-window.mjs';

const projectId = 'project-managed-window-fixture';
const route = `#/projects/${projectId}/requirements`;
const executablePath = process.env.DSH_PROBE_BROWSER_EXECUTABLE || (process.platform === 'win32' ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : chromium.executablePath());
async function until(check) {
  const deadline=Date.now()+5000;
  while(Date.now()<deadline) {const value=await check();if(value)return value;await new Promise(resolve=>setTimeout(resolve,25));}
  assert.fail('owned window operation did not complete');
}
async function fixture(t,manager = {uploadLocal:async()=>({snapshot_id:'synthetic-source'})}) {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'workbench-window-'));
  const contexts=[];
  let launchOptions;
  // Pure protocol fixture: no HTTP server/workbench is started. Only this
  // browser's exact formal URL is fulfilled with a minimal file-input page.
  const browserType={async launchPersistentContext(profile,options) {
    launchOptions=options;
    // This fixture-only flag permits the protocol to report its actual launch
    // arguments, so the private pipe/no-debug-port assertion uses evidence.
    const context=await chromium.launchPersistentContext(profile,{...options,headless:true,args:['--enable-automation']});
    contexts.push(context);
    await context.route('**/*',request => request.request().url().startsWith('http://127.0.0.1:4322/workspace/')
      ? request.fulfill({contentType:'text/html',body:'<!doctype html><input id="file" type="file"><iframe src="/workspace/frame"></iframe>'}) : request.abort());
    return context;
  }};
  const window=new ManagedWorkbenchWindow({requirementsManager:manager,profileDirectory:path.join(directory,'profile'),downloadsDirectory:path.join(directory,'downloads'),executablePath,browserType,headless:true,environment:{...process.env,PRIVATE_API_KEY:'fixture-must-not-reach-browser'}});
  t.after(async()=>{await window.shutdown();await Promise.allSettled(contexts.map(context=>context.close()));await fs.rm(directory,{recursive:true,force:true});});
  return {window,directory,contexts,options:()=>launchOptions,page:()=>contexts.at(-1).pages()[0]};
}

test('managed window accepts only workbench hash routes',async()=>{
  assert.equal(workbenchWindowEntry(route),'http://127.0.0.1:4322/workspace/'+route);
  for(const value of ['http://evil.example/','#/projectsEvil','#/projects/../secrets','#/projects\\evil','#/projects\n']) assert.throws(()=>workbenchWindowEntry(value),/WORKBENCH_WINDOW_ROUTE_INVALID/);
});

test('a disk-backed File reaches the original-path reader, while constructed Files and foreign sources are rejected',async t=>{
  const calls=[];
  const f=await fixture(t,{uploadLocal:async(id,options)=>{calls.push({id,options});return {snapshot_id:'synthetic-source',reading_method:'python-local-path'};}});
  const original=path.join(f.directory,'中文 原件.docx');await fs.writeFile(original,'synthetic disk-backed document');
  await f.window.open({route});
  assert.equal(f.options().env.PRIVATE_API_KEY,undefined);
  assert.ok(!f.options().args?.some(value=>value.includes('remote-debugging-port')));
  const protocol=await f.contexts[0].newCDPSession(f.page());
  const command=await protocol.send('Browser.getBrowserCommandLine');
  assert.ok(command.arguments.includes('--remote-debugging-pipe'));
  assert.ok(!command.arguments.some(value=>value.startsWith('--remote-debugging-port')));
  await protocol.detach();
  const page=f.page();await page.locator('#file').setInputFiles(original);
  const source=await page.evaluate(projectId=>window.workbenchLocalDocuments.importFile(document.querySelector('#file').files[0],{projectId,kind:'PRD'}),projectId);
  assert.equal(source.snapshot_id,'synthetic-source');
  assert.deepEqual(calls,[{id:projectId,options:{originalPath:original,kind:'PRD'}}]);
  await assert.rejects(page.evaluate(projectId=>window.workbenchLocalDocuments.importFile(new File(['fake'],'constructed.docx'),{projectId}),projectId),/WORKBENCH_WINDOW_FILE_NOT_LOCAL/);
  await assert.rejects(page.evaluate(()=>window.workbenchLocalDocuments.importFile(document.querySelector('#file').files[0],{projectId:'project-different'})),/WORKBENCH_WINDOW_SOURCE_INVALID/);
  const binding=await page.evaluate(()=>Object.getOwnPropertyNames(window).find(key=>key.startsWith('__workbenchImport_')));
  const child=page.frames().find(frame=>frame!==page.mainFrame());
  await child.waitForLoadState();
  // page.exposeBinding is available in child frames but the native boundary
  // refuses them before looking up any File or invoking the reader.
  await assert.rejects(child.evaluate(({binding,projectId})=>window[binding]({token:crypto.randomUUID(),options:{projectId}}),{binding,projectId}),/WORKBENCH_WINDOW_SOURCE_INVALID/);
  assert.equal(calls.length,1);
  const sizes=await page.evaluate(()=>Object.getOwnPropertyNames(window).filter(key=>key.startsWith('__workbenchFiles_')).map(key=>window[key].size));
  assert.deepEqual(sizes,[0]);
  assert.equal((await f.window.open()).reused,true);
  await page.goto('data:text/html,foreign-page');
  await assert.rejects(page.evaluate(({binding,projectId})=>window[binding]({token:'00000000-0000-0000-0000-000000000000',options:{projectId}}),{binding,projectId}),/WORKBENCH_WINDOW_SOURCE_INVALID/);
  assert.equal(calls.length,1);
});

test('controlled close preserves only assistant drafts and active ids, restoring once without persisting other storage',async t=>{
  const f=await fixture(t);await f.window.open({route});
  const draft=`case-assistant-draft:${projectId}:conversation-fixture`;
  const active=`case-assistant-active:${projectId}`;
  await f.page().evaluate(({draft,active})=>{sessionStorage.setItem(draft,JSON.stringify({text:'private unfinished requirement',sourceIds:[]}));sessionStorage.setItem(active,'conversation-fixture');sessionStorage.setItem('unrelated-secret','must-not-persist');},{draft,active});
  await f.window.close();
  const saved=JSON.parse(await fs.readFile(f.window.draftFile,'utf8'));
  assert.deepEqual(Object.keys(saved).sort(),[active,draft].sort());
  await f.window.open({route});
  assert.equal(await f.page().evaluate(key=>sessionStorage.getItem(key),draft),saved[draft]);
  assert.equal(await f.page().evaluate(()=>sessionStorage.getItem('unrelated-secret')),null);
  await assert.rejects(fs.stat(f.window.draftFile),{code:'ENOENT'});
  await f.page().evaluate(key=>sessionStorage.setItem(key,'latest edit after restore'),draft);
  await f.page().reload();
  assert.equal(await f.page().evaluate(key=>sessionStorage.getItem(key),draft),'latest edit after restore');
  await f.page().evaluate(key=>sessionStorage.removeItem(key),draft);
  await f.page().reload();
  assert.equal(await f.page().evaluate(key=>sessionStorage.getItem(key),draft),null);
});

test('human confirmations stay pending and route reuse preserves the document and dirty-state guard',async t=>{
  const f=await fixture(t);await f.window.open({route});
  const page=f.page();
  const dialogPromise=page.waitForEvent('dialog');
  const result=page.evaluate(()=>confirm('human confirmation fixture'));
  const dialog=await dialogPromise;
  assert.equal(f.window.diagnostics().dialog_pending,true);
  let completed=false;void result.then(()=>{completed=true;});
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(completed,false);
  await assert.rejects(f.window.close(),/WORKBENCH_WINDOW_DIALOG_PENDING/);
  assert.equal(page.isClosed(),false);
  await dialog.accept();assert.equal(await result,true);
  await until(()=>!f.window.diagnostics().dialog_pending);
  await page.evaluate(()=>{window.fixtureDocument='preserve';addEventListener('hashchange',()=>{window.fixtureGuardResult=confirm('dirty form fixture');});});
  const dirtyDialog=page.waitForEvent('dialog');
  const reopened=f.window.open({route:`#/projects/${projectId}/cases`});
  const guard=await dirtyDialog;await guard.dismiss();await reopened;
  assert.equal(await page.evaluate(()=>window.fixtureDocument),'preserve');
  assert.equal(await page.evaluate(()=>window.fixtureGuardResult),false);
});

test('owned downloads survive context close and same-name exports preserve the earlier file',async t=>{
  const f=await fixture(t);await f.window.open({route});
  const page=f.page();
  await page.evaluate(()=>{window.downloadNotices=[];addEventListener('workbench-download-saved',event=>window.downloadNotices.push(event.detail));});
  for(const text of ['first export','second export']) {
    await page.evaluate(text=>{const anchor=document.createElement('a');anchor.download='测试用例.xlsx';anchor.href='data:application/octet-stream,'+encodeURIComponent(text);anchor.click();},text);
    await until(()=>fs.readdir(f.window.downloadsDirectory).then(files=>files.length=== (text.startsWith('first')?1:2)).catch(()=>false));
    await until(()=>!f.window.active);
  }
  assert.equal((await page.evaluate(()=>window.downloadNotices)).length,2);
  await f.window.close();
  assert.equal(await fs.readFile(path.join(f.window.downloadsDirectory,'测试用例.xlsx'),'utf8'),'first export');
  assert.equal(await fs.readFile(path.join(f.window.downloadsDirectory,'测试用例 (1).xlsx'),'utf8'),'second export');
});

test('download notices skip open dialogs and a stalled notice releases close after 500 ms',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'workbench-notice-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const session=Object.assign(new EventEmitter(),{send:async()=>{}});
  let notices=0;
  const page=Object.assign(new EventEmitter(),{
    url:()=>workbenchWindowEntry(route),isClosed:()=>false,exposeBinding:async()=>{},goto:async()=>{},
    evaluate:async(fn,arg)=>{
      if (arg?.fileName) {notices++;return new Promise(()=>{});}
      return arg?true:{};
    },
  });
  const context=Object.assign(new EventEmitter(),{pages:()=>[page],newCDPSession:()=>session,addInitScript:async()=>{},close:async()=>context.emit('close')});
  const window=new ManagedWorkbenchWindow({profileDirectory:root,downloadsDirectory:root,
    browserType:{launchPersistentContext:async()=>context}});
  await window.open({route});
  const download=name=>({suggestedFilename:()=>name,saveAs:file=>fs.writeFile(file,'saved')});
  page.emit('dialog');
  page.emit('download',download('first.txt'));
  await until(()=>!window.diagnostics().pending_downloads);
  assert.equal(notices,0);
  session.emit('Page.javascriptDialogClosed');
  page.emit('download',download('second.txt'));
  await until(()=>notices===1);
  await window.close();
  assert.equal(window.diagnostics().last_error,null);
  assert.equal(await fs.readFile(path.join(root,'second.txt'),'utf8'),'saved');
});
