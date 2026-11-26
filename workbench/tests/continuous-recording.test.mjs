import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {contentHash} from '../server/cases/excel.mjs';
import {executeNativeScript} from '../server/native-dsh/executor.mjs';
import {recordingDisplay} from '../server/native-dsh/recording-display.mjs';
import {ContinuousRecording} from '../server/native-dsh/continuous-recording.mjs';

test('screen scaling preserves CSS page size while recording native screen pixels',()=>{
  assert.deepEqual(recordingDisplay({width:1920,height:1200,scale:1.5}),{
    source:'EXPLICIT',viewport:{width:1280,height:800},deviceScaleFactor:1.5,size:{width:1920,height:1200}});
  assert.throws(()=>recordingDisplay({width:1920,height:1200,scale:0}),/INVALID/);
});

test('account switching never samples a detached session while attaching the next page',async()=>{
  const recorder=new ContinuousRecording('',{width:1280,height:800});
  let detached=false,staleReads=0;
  recorder.page={};
  recorder.client={async detach(){detached=true;await new Promise(resolve=>setTimeout(resolve,25));},async send(){if(detached)staleReads++;throw Error('detached session');}};
  const nextClient={async send(method){return method==='Page.getLayoutMetrics'?{cssVisualViewport:{pageX:0,pageY:0,clientWidth:1280,clientHeight:800,scale:1}}:{data:Buffer.from('next page').toString('base64')};}};
  const nextPage={context:()=>({newCDPSession:async()=>{await new Promise(resolve=>setTimeout(resolve,25));return nextClient;}}),evaluate:async()=>1};
  const timer=setInterval(()=>{if(!recorder.suspended)void recorder.capture();},1);
  try{await recorder.switchTo(nextPage);}finally{clearInterval(timer);await recorder.capturing;}
  assert.equal(staleReads,0);assert.equal(recorder.error,undefined);
  assert.equal(recorder.page,nextPage);assert.equal(recorder.frame.toString(),'next page');
});

test('continuous recorder receives real device pixels before encoding, rather than upscaling CSS frames',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-device-pixels-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:800},deviceScaleFactor:1.5});
    let releaseFont;
    const pendingFont=new Promise(resolve=>{releaseFont=resolve;});
    await page.route('https://font.invalid/pending.woff2',async route=>{await pendingFont;await route.abort();});
    t.after(()=>releaseFont());
    await page.setContent('<style>@font-face{font-family:pending;src:url(https://font.invalid/pending.woff2)}h1{font-family:pending,Arial}</style><h1>原生清晰度</h1>',{waitUntil:'domcontentloaded'});
    assert.equal(await page.evaluate(()=>document.fonts.status),'loading');
    const recorder=new ContinuousRecording(root,{width:1920,height:1200});
    await recorder.start(page);
    try{
      const size=await page.evaluate(async data=>{const img=new Image();img.src='data:image/jpeg;base64,'+data;await img.decode();return [img.naturalWidth,img.naturalHeight];},recorder.frame.toString('base64'));
      assert.deepEqual(size,[1920,1200]);
    }finally{await recorder.stop();}
  }finally{await browser.close();}
});

test('one continuous recording contains the step card and action and assertion marks under a strict page CSP', {timeout:90000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-continuous-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const workspace=path.join(root,'workspace');await fs.mkdir(workspace);
  const fixture={steps:[{order:1,action:'点击查询按钮',expected:'显示查询完成'},{order:2,action:'核对表头',expected:'包含创建时间'}]};
  await fs.writeFile(path.join(workspace,'case.spec.mjs'),String.raw`import {test,expect} from '@playwright/test';
test('CASE-1 continuous',async({page})=>{
 await test.step('CASE_STEP_1',async()=>{
  await page.route('http://recording.fixture.test/**',async route=>{
   const pathname=new URL(route.request().url()).pathname;
   if(pathname==='/fixture.css')return route.fulfill({contentType:'text/css',body:'button{position:absolute;left:100px;top:100px;width:200px;height:50px}table{position:absolute;left:100px;top:250px;width:1400px}tr{height:50px}'});
   if(pathname==='/fixture.js')return route.fulfill({contentType:'application/javascript',body:"document.querySelector('button').onclick=event=>event.target.textContent='查询完成';"});
   return route.fulfill({contentType:'text/html',headers:{'Content-Security-Policy':"default-src 'self'; style-src 'self'; script-src 'self'"},
    body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><button>查询</button><table><thead><tr><th>租户名称</th><th>有效时间</th></tr></thead></table><script src="/fixture.js"></script>'});
  });
  await page.goto('http://recording.fixture.test/');
  await page.getByRole('button').click();await expect(page.getByRole('button')).toHaveText('查询完成');
 });
 await test.step('CASE_STEP_2',async()=>{await expect(page.locator('thead tr')).toContainText('创建时间',{timeout:80});});
});`);
  const result=await executeNativeScript({workspace,runDirectory:path.join(root,'run'),entry:'case.spec.mjs',caseId:'CASE-1',executionMode:'BACKGROUND',
    recordingDisplay:{width:1600,height:1000,scale:1.25},browserExecutable:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',timeoutMs:45000,
    frozenCaseContent:fixture,identity:{run_id:'run-continuous',project_id:'project-test',source_task_id:'task-test',executed_case_id:'case-test',executed_case_version:1,executed_content_sha256:contentHash(fixture),executed_external_id:'CASE-1'}});
  assert.equal(result.status,'FAILED',result.error);assert.deepEqual(result.evidence_errors,[]);
  assert.deepEqual(result.step_replay.steps.map(s=>s.execution_status),['PASSED','FAILED']);
  const file=result.files.find(f=>f.file_name==='test-recording.webm');assert.ok(file,'one finished continuous recording is registered');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage();
    const video=(await fs.readFile(path.join(root,'run',file.relative_path))).toString('base64');
    const sampled=await page.evaluate(async data=>{
      const v=document.createElement('video');v.src='data:video/webm;base64,'+data;v.muted=true;document.body.append(v);
      await new Promise((resolve,reject)=>{v.onloadeddata=resolve;v.onerror=reject;});
      const canvas=document.createElement('canvas');canvas.width=v.videoWidth;canvas.height=v.videoHeight;
      const c=canvas.getContext('2d',{willReadFrequently:true});const seen={operation:false,passed:false,failed:false,hud:false};
      function count(x,y,w,h,kind){const {data}=c.getImageData(x,y,w,h);let n=0;for(let i=0;i<data.length;i+=4){const[r,g,b]=data.subarray(i,i+3);if(kind==='blue'?b>100&&b>r*2&&b>g*1.2:kind==='green'?g>65&&g>r*2&&g>b:r>110&&r>g*1.8&&r>b*1.4)n++;}return n;}
      await new Promise((resolve,reject)=>{
        const sample=()=>{c.drawImage(v,0,0);seen.operation ||= count(115,115,280,90,'blue')>20;seen.passed ||= count(115,115,280,90,'green')>20;seen.failed ||= count(115,302,1300,20,'red')>50;
          const pixel=c.getImageData(25,v.videoHeight-25,1,1).data;seen.hud ||= pixel[0]<40&&pixel[1]>25&&pixel[2]>40; if(!v.ended)v.requestVideoFrameCallback(sample);};
        v.onended=resolve;v.requestVideoFrameCallback(sample);v.playbackRate=2;v.play().catch(reject);
      });
      c.drawImage(v,0,0);
      const finalRed=count(115,302,1300,20,'red');
      // A single pixel can land on an antialiased status glyph. Verify a patch
      // of the final card background so text rasterization cannot hide the HUD.
      const cardPixels=y=>{
        const patch=c.getImageData(35,y,200,40).data;
        let total=0;
        for(let i=0;i<patch.length;i+=4)if(patch[i]<40&&patch[i+1]>25&&patch[i+2]>40)total++;
        return total;
      };
      const finalCardPixels=Math.max(cardPixels(30),cardPixels(v.videoHeight-70));
      return {...seen,finalRed,finalCardPixels,width:v.videoWidth,height:v.videoHeight,duration:v.duration};
    },video);
    assert.deepEqual([sampled.width,sampled.height],[1600,1000]);
    for(const key of ['operation','passed','failed','hud'])assert.equal(sampled[key],true,JSON.stringify(sampled));
    assert.ok(sampled.finalRed>50 && sampled.finalCardPixels>4000,'ending frame retains the failed target and step result: '+JSON.stringify(sampled));
    assert.ok(sampled.duration>2);
  }finally{await browser.close();}
});
