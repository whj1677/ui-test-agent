import test from 'node:test';
import {contentHash} from '../server/cases/excel.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { instrumentNativeSource } from '../server/native-dsh/evidence-transform.mjs';
import { executeNativeScript } from '../server/native-dsh/executor.mjs';
import { prepareWindowRecorder } from '../server/build/window-recorder.mjs';
const hash = v => createHash('sha256').update(v).digest('hex');
const content = { steps: [{ order: 1, action: 'Open local page and check values', expected: 'Known values retained' }, { order: 2, action: 'Check the visible heading', expected: 'Ready' }] };
const identity = { run_id: 'run-engineering', project_id: 'project-engineering', source_task_id: 'task-engineering', executed_case_id: 'case-engineering', executed_case_version: 1, executed_content_sha256: hash(JSON.stringify(content)), executed_external_id: 'CASE-1' };

test('wide composite assertion targets retain green and red video clips at native page resolution', {timeout:60000}, async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-composite-recording-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const workspace=path.join(root,'workspace'); await fs.mkdir(workspace);
  const fixture={steps:[{order:1,action:'检查表头',expected:'应含创建时间'}]};
  await fs.writeFile(path.join(workspace,'case.spec.mjs'),`import {test,expect} from '@playwright/test';
test('CASE-1 wide table',async({page})=>{await test.step('CASE_STEP_1',async()=>{
  await page.setContent('<table style="position:absolute;left:216px;top:185px;width:1400px;border-spacing:0"><thead><tr style="height:47px"><th>租户名称</th><th>有效时间</th></tr></thead></table>');
  const row=page.locator('thead tr');
  await expect(row).toContainText('租户名称');
  await expect(row).toContainText('创建时间',{timeout:80});
});});`);
  const result=await executeNativeScript({workspace,runDirectory:path.join(root,'run'),entry:'case.spec.mjs',caseId:'CASE-1',executionMode:'BACKGROUND',
    recordingDisplay:{width:1280,height:800,scale:1},recordingPresentation:'ASSERTION_CLIPS',
    browserExecutable:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',timeoutMs:30000,
    identity:{...identity,executed_content_sha256:contentHash(fixture)},frozenCaseContent:fixture});
  assert.equal(result.status,'FAILED');
  const checks=result.step_replay.steps[0].assertions;
  assert.deepEqual(checks.map(c=>c.status),['PASSED','FAILED']);
  assert.equal(checks[1].target_capture,undefined,'composite rows still cannot be published as redacted text crops');
  const {chromium}=await import('@playwright/test');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try {
    const page=await browser.newPage();
    for(const check of checks){
      assert.equal(check.recorded_clip?.phase,'AFTER_MATCHER',JSON.stringify(check));
      const file=result.files.find(f=>f.file_name===check.recorded_clip.file_name);
      assert.equal(file.kind,'trial_assertion_clip');
      const data=(await fs.readFile(path.join(root,'run',file.relative_path))).toString('base64');
      const frame=await page.evaluate(async({data,passed})=>{
        const v=document.createElement('video'); v.src='data:video/webm;base64,'+data;
        await new Promise((resolve,reject)=>{v.onloadeddata=resolve;v.onerror=reject;});
        await new Promise(resolve=>{v.onseeked=resolve;v.currentTime=v.duration-Math.min(.45,v.duration/2);});
        const canvas=document.createElement('canvas');canvas.width=v.videoWidth;canvas.height=v.videoHeight;
        const ctx=canvas.getContext('2d');ctx.drawImage(v,0,0);
        const {data:pixels}=ctx.getImageData(216,179,1000,9);
        let count=0;
        for(let i=0;i<pixels.length;i+=4){const [r,g,b]=pixels.subarray(i,i+3);if(passed?g>65&&g>r*2&&g>b:r>110&&r>g*1.8&&r>b*1.4)count++;}
        return {width:v.videoWidth,height:v.videoHeight,colored:count};
      },{data,passed:check.status==='PASSED'});
      assert.deepEqual([frame.width,frame.height],[1280,800]);
      assert.ok(frame.colored>100,`${check.status} actual wide header ring: ${JSON.stringify(frame)}`);
    }
  }finally{await browser.close();}
});

test('required data absent on a loaded page records FAILED, actual count zero and a typed missing-data reason', {timeout:90000}, async t => {
  const browserExecutable='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-required-data-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const workspace=path.join(root,'workspace'); await fs.mkdir(workspace);
  const frozenCaseContent={steps:[{order:1,action:'查询应存在的测试租户',expected:'有一条记录'}]};
  await fs.writeFile(path.join(workspace,'case.spec.mjs'),"import {test,expect} from '@playwright/test';test('CASE-1 required data',async({page})=>{await test.step('CASE_STEP_1',async()=>{await page.goto('data:text/html,<main data-loaded=true>Loaded</main>');await expect(page.locator('main[data-loaded]')).toBeVisible();expect.soft(await page.locator('main li').count(),'必需测试数据').toBe(1);expect(await page.locator('main li').count(),'必需测试数据：查询应返回指定租户').toBe(1);});});");
  const result=await executeNativeScript({workspace,runDirectory:path.join(root,'run'),entry:'case.spec.mjs',caseId:'CASE-1',identity:{...identity,executed_content_sha256:hash(JSON.stringify(frozenCaseContent))},frozenCaseContent,browserExecutable,executionMode:'BACKGROUND',timeoutMs:45000});
  assert.equal(result.status,'FAILED');assert.equal(result.failure_category,'MISSING_TEST_DATA');
  const observations=result.step_replay.steps[0].assertions.filter(a=>a.failure_category==='MISSING_TEST_DATA');
  assert.equal(observations.length,2);
  for(const observation of observations){assert.equal(observation.actual,0);assert.equal(observation.assertion_expected,1);}
});

test('background matcher observations capture safe actuals without exposing sensitive attributes', { timeout: 120000 }, async t => {
  const browserExecutable = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if (!await fs.stat(browserExecutable).catch(() => null)) return t.skip('No local Edge');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-safe-matchers-'));
  const workspace = path.join(root, 'workspace'); await fs.mkdir(workspace);
  const caseContent = { external_id:'CASE-1', case_type:'UI', status:'CONFIRMED', steps:[{order:1,action:'Open local synthetic page and inspect controls',expected:'Known text and state'}] };
  try {
    const url = 'http://127.0.0.1:49381/architecture/';
    const source = `import {test,expect} from '@playwright/test';test('CASE-1 safe matchers',async({page})=>{await page.route('http://127.0.0.1:49381/**',route=>route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:'<button aria-expanded="false" data-token="sample-secret">设备中心</button>'}));await test.step('CASE_STEP_1',async()=>{await page.goto(${JSON.stringify(url)});const button=page.getByRole('button');await expect(button).toContainText('设备');await expect(button).toHaveAttribute('aria-expanded','false');await expect(page.locator('#missing')).toBeHidden();await expect(page).toHaveURL(${JSON.stringify(url)});await expect(button).toHaveAttribute('data-token','sample-secret');await page.goto(${JSON.stringify(url+'?session=sample-secret')});await expect(page).toHaveURL(${JSON.stringify(url+'?session=sample-secret')});});});`;
    await fs.writeFile(path.join(workspace,'case.spec.mjs'),source);
    const result = await executeNativeScript({ workspace, runDirectory:path.join(root,'run'), entry:'case.spec.mjs', caseId:'CASE-1', executionMode:'BACKGROUND', browserExecutable, timeoutMs:45000,
      identity:{...identity,run_id:'run-safe-matchers',executed_content_sha256:contentHash(caseContent)}, frozenCaseContent:caseContent });
    assert.equal(result.status,'PASSED',result.error);
    const assertions = result.step_replay.steps[0].assertions;
    const byName = name => assertions.find(a=>a.matcher_name===name);
    assert.equal(byName('toContainText').actual,'设备中心');
    const attribute=assertions.find(a=>a.matcher_name==='toHaveAttribute' && a.actual_present);
    assert.equal(attribute.actual,'false');assert.equal(attribute.assertion_expected,'false');
    assert.equal(byName('toBeHidden').actual,true);
    assert.equal(byName('toHaveURL').actual,url);
    for(const assertion of assertions.filter(a=>a.actual_present))assert.equal(assertion.observation_phase,'AFTER_MATCHER');
    const sensitive=assertions.find(a=>a.matcher_name==='toHaveAttribute' && !a.actual_present);
    assert.equal(sensitive.value_unavailable_reason,'SENSITIVE_OR_UNSUPPORTED_ATTRIBUTE_NOT_CAPTURED');
    assert.equal(sensitive.expected_present,false);assert.equal(Object.hasOwn(sensitive,'assertion_expected'),false);
    const unsafeUrl=assertions.find(a=>a.matcher_name==='toHaveURL' && !a.actual_present);
    assert.equal(unsafeUrl.value_unavailable_reason,'SENSITIVE_OR_UNSUPPORTED_URL_NOT_CAPTURED');
    assert.equal(unsafeUrl.expected_present,false);assert.equal(Object.hasOwn(unsafeUrl,'assertion_expected'),false);
    assert.ok(!JSON.stringify(unsafeUrl).includes('sample-secret'));
    assert.deepEqual(result.assertion_coverage,{total:6,actual:4,missing:2,status:'INCOMPLETE'});
    assert.equal(result.evidence_status,'INCOMPLETE');
  } finally { assert.equal(path.dirname(root),path.resolve(os.tmpdir())); assert.match(path.basename(root),/^native-safe-matchers-/); await fs.rm(root,{recursive:true,force:true}); }
});

test('failed sensitive matchers keep failed assertion evidence without copying secrets', { timeout: 120000 }, async t => {
  const browserExecutable = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if (!await fs.stat(browserExecutable).catch(() => null)) return t.skip('No local Edge');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-sensitive-failure-'));
  const workspace=path.join(root,'workspace');await fs.mkdir(workspace);
  const caseContent={external_id:'CASE-1',case_type:'UI',status:'CONFIRMED',steps:[{order:1,action:'Check synthetic state',expected:'Assertions remain truthful'}]};
  try {
    const url='http://127.0.0.1:49381/architecture/?session=actual-secret';
    const wrong='http://127.0.0.1:49381/architecture/?session=expected-secret';
    const source=`import {test,expect} from '@playwright/test';test('CASE-1 sensitive failure',async({page})=>{await page.route('http://127.0.0.1:49381/**',route=>route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:'<button data-token="actual-secret">Ready</button>'}));await test.step('CASE_STEP_1',async()=>{await page.goto(${JSON.stringify(url)});await expect.soft(page.getByRole('button')).toHaveAttribute('data-token','expected-secret',{timeout:100});await expect.soft(page).toHaveURL(${JSON.stringify(wrong)},{timeout:100});});});`;
    await fs.writeFile(path.join(workspace,'case.spec.mjs'),source);
    const result=await executeNativeScript({workspace,runDirectory:path.join(root,'run'),entry:'case.spec.mjs',caseId:'CASE-1',executionMode:'BACKGROUND',browserExecutable,timeoutMs:45000,
      identity:{...identity,run_id:'run-sensitive-failure',executed_content_sha256:contentHash(caseContent)},frozenCaseContent:caseContent});
    assert.equal(result.status,'FAILED');
    const assertions=result.step_replay.steps[0].assertions;
    assert.equal(assertions.length,2);
    for(const a of assertions){assert.equal(a.status,'FAILED');assert.equal(a.actual_present,false);assert.equal(a.expected_present,false);assert.equal(Object.hasOwn(a,'actual'),false);assert.equal(Object.hasOwn(a,'assertion_expected'),false);assert.ok(!JSON.stringify(a).includes('actual-secret'));assert.ok(!JSON.stringify(a).includes('expected-secret'));}
  } finally {assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^native-sensitive-failure-/);await fs.rm(root,{recursive:true,force:true});}
});

test('capture shutdown backpressure and slow release preserve clock and reject excessive gaps', {timeout:120000},async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-recording-release-')),workspace=path.join(root,'workspace');
  try{
    await fs.mkdir(workspace);
    const recorder=await fs.readFile(new URL('../server/build/window-recorder.cs',import.meta.url),'utf8');
    assert.ok(recorder.includes('static void ReleaseWindow() {'));
    await fs.writeFile(path.join(workspace,'case.spec.mjs'),"import {test,expect} from '@playwright/test';test('CASE-1 slow release',async({page})=>{await test.step('CASE_STEP_1',async()=>{await page.setContent('<h1>Recorder release fixture</h1>');await expect(page.getByRole('heading')).toHaveText('Recorder release fixture');});await test.step('CASE_STEP_2',async()=>{await expect(page.getByRole('heading')).toBeVisible();});});");
    for(const delay of [450,1700]){
    const source=path.join(root,`slow-release-${delay}.cs`);
    await fs.writeFile(source,recorder.replace('static void ReleaseWindow() {','static void ReleaseWindow() { Thread.Sleep(1000);')
      .replace('reason = stopReason;',`Thread.Sleep(${delay}); reason = stopReason;`));
    const result=await executeNativeScript({workspace,runDirectory:path.join(root,'run-'+delay),entry:'case.spec.mjs',caseId:'CASE-1',identity:{...identity,run_id:'run-slow-window-release-'+delay},frozenCaseContent:content,browserExecutable:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',timeoutMs:30000},
      {prepareRecorder:()=>prepareWindowRecorder({source,cacheRoot:path.join(root,'cache')})});
    assert.equal(result.status,'PASSED',result.error);
    const recording=result.window_recording;
    if(delay>1500){
      assert.notEqual(recording.status,'COMPLETE');assert.equal(recording.native_reason,'WINDOW_CAPTURE_GAP');
      assert.notEqual(result.window_timeline.status,'VERIFIED');
      assert.ok(result.files.some(file => ['trial_video','trial_screenshot'].includes(file.kind)));
      assert.equal(result.evidence_status,'COMPLETE');continue;
    }
    assert.equal(recording.status,'COMPLETE');
    const captured=(Date.parse(recording.ended_at)-Date.parse(recording.started_at))/1000;
    assert.ok(Math.abs(captured-recording.encoded_duration_seconds)<=.25,JSON.stringify({captured,encoded:recording.encoded_duration_seconds}));
    assert.equal(result.window_timeline.status,'VERIFIED');assert.equal(result.evidence_status,'COMPLETE');
    }
  }finally{
    assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^native-recording-release-/);
    await fs.rm(root,{recursive:true,force:true});
  }
});

test('a minimized owned window is restored with real frames and an unchanged recording clock', {timeout:60000},async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-recording-recovery-')),workspace=path.join(root,'workspace');await fs.mkdir(workspace);
  try{
    const source="import {test,expect} from '@playwright/test';test('CASE-1 recording fault injection',async({page})=>{await test.step('CASE_STEP_1',async()=>{await page.setContent('<h1>Recorder engineering fixture</h1>');await expect(page.getByRole('heading')).toHaveText('Recorder engineering fixture');});await test.step('CASE_STEP_2',async()=>{const session=await page.context().newCDPSession(page);try{const {windowId}=await session.send('Browser.getWindowForTarget');await session.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'minimized'}});await page.waitForFunction(()=>document.visibilityState==='visible');await expect(page.getByRole('heading')).toHaveText('Recorder engineering fixture');}finally{await session.detach();}});});";
    await fs.writeFile(path.join(workspace,'case.spec.mjs'),source);
    const result=await executeNativeScript({workspace,runDirectory:path.join(root,'run'),entry:'case.spec.mjs',caseId:'CASE-1',identity:{...identity,run_id:'run-real-window-recovery'},frozenCaseContent:content,
      browserExecutable:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',timeoutMs:30000});
    assert.equal(result.status,'PASSED',result.error);assert.equal(result.window_recording.status,'COMPLETE',JSON.stringify(result.window_recording));
    assert.ok(result.window_recording.minimization_recoveries.some(r=>r.status==='RESTORED'));
    assert.ok(result.window_recording.maximum_capture_gap_ms<=1500);assert.equal(result.window_timeline.status,'VERIFIED');assert.equal(result.evidence_status,'COMPLETE');
  }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('real imported bundle retains lineage in observations and produces complete step/window evidence', {timeout:60000}, async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-imported-evidence-'));
  try{
    const caseContent={external_id:'CASE-1',case_type:'UI',status:'CONFIRMED',steps:[{order:1,action:'Show the engineering fixture',expected:'Ready and value 42'},{order:2,action:'Check the engineering fixture result',expected:'Known object'}]};
    const entry='specs/CASE-1.spec.mjs',texts={
      'lib/fixture.mjs':"import {expect} from '@playwright/test';export async function check(page){await expect(page.getByRole('heading')).toHaveText('Ready');}",
      [entry]:"import {test,expect} from '@playwright/test';import {check} from '../lib/fixture.mjs';test('CASE-1 imported fixture',async({page})=>{await test.step('CASE_STEP_1',async()=>{await page.setContent('<h1>Ready</h1><input aria-label=\"Value\" value=\"42\">');await check(page);await expect(page.getByRole('textbox')).toHaveValue('42');});await test.step('CASE_STEP_2',async()=>{expect({fixture:true}).toEqual({fixture:true});});});"
    };
    const files=Object.entries(texts).map(([path,text])=>({path,bytes:Buffer.byteLength(text),sha256:hash(text)}));
    const pkg={schema:'workbench/script-package-v1',runtime:'PLAYWRIGHT',entry,case_content_sha256:contentHash(caseContent),script_sha256:hash(texts[entry]),bundle_sha256:hash(JSON.stringify(files)),manifest:files,files:Object.entries(texts).map(([path,text])=>({path,content_base64:Buffer.from(text).toString('base64')})),provenance:{}};
    const runDirectory=path.join(root,'run'),source_draft_id='imported-script-'+hash('fixture lineage');
    const result=await executeNativeScript({runDirectory,entry,caseId:'CASE-1',timeoutMs:45000,browserExecutable:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      identity:{...identity,run_id:'run-imported-lineage',executed_content_sha256:contentHash(caseContent),source_kind:'IMPORTED_SCRIPT',source_draft_id},frozenCaseContent:caseContent,
      frozenSource:{entry,script_sha256:pkg.script_sha256,bundle_sha256:pkg.bundle_sha256,importedPackage:pkg}});
    assert.equal(result.status,'PASSED',result.error);assert.equal(result.evidence_status,'COMPLETE',JSON.stringify({coverage:result.step_coverage,errors:result.evidence_errors}));
    assert.equal(result.window_timeline.status,'VERIFIED');assert.equal(result.step_coverage.observed_steps,2);assert.deepEqual(result.assertion_coverage,{total:3,actual:3,missing:0,status:'COMPLETE'});
    const observations=(await fs.readFile(path.join(runDirectory,'artifacts/step-evidence/step-observations.ndjson'),'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(observations.length,2);assert.equal(observations.every(row=>row.source_kind==='IMPORTED_SCRIPT'&&row.source_draft_id===source_draft_id),true);
    for(const [name,text]of Object.entries(texts))assert.equal(await fs.readFile(path.join(runDirectory,'snapshot',name),'utf8'),text);
  }finally{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^native-imported-evidence-/);await fs.rm(root,{recursive:true,force:true});}
});

test('source instrumentation binds only unique explicit boundaries and preserves shared lexical scope', () => {
  const source = "import {test,expect} from '@playwright/test'; test('CASE-1',async()=>{\n// 步骤 1：setup\nconst x=1;expect(x).toBe(1);\n// 步骤 2：check\nexpect(x).not.toBe(2);});";
  const result = instrumentNativeSource(source, 'case.mjs', { entry: true, steps: content.steps });
  assert.equal(result.mapping.status, 'BOUND');
  assert.match(result.source, /const x=1/); assert.match(result.source, /boundary\(2\);.*wrapExpect/s);
  assert.equal((result.source.match(/const x=1/g) || []).length, 1);
  assert.equal(instrumentNativeSource(source.replace('// 步骤 2：check', ''), 'case.mjs', { entry: true, steps: content.steps }).mapping.status, 'UNAVAILABLE');
  assert.equal(instrumentNativeSource(source + "test('second',async()=>{});", 'case.mjs', { entry: true, steps: content.steps }).mapping.status, 'UNAVAILABLE');
});

test('real local fixture preserves assertions and frozen bytes while collecting full-window step evidence', { timeout: 120000 }, async t => {
  const browserExecutable = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if (!await fs.stat(browserExecutable).catch(() => null)) return t.skip('No local Edge');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-evidence-engineering-'));
  const workspace = path.join(root, 'workspace'); await fs.mkdir(workspace);
  try {
    const pageFile = path.join(root, 'fixture.html');
    await fs.writeFile(pageFile, '<!doctype html><title>Evidence engineering fixture</title><h1 class="ready">Ready</h1><label>Numeric field<input id="value" value="0"></label><input id="empty" value="">');
    const source = `import {test,expect} from '@playwright/test';import {Checks} from './helper.mjs';test('CASE-1 local evidence',async({page})=>{const shared=2;const checks=new Checks();try{await test.step('CASE_STEP_1',async()=>{await page.goto(${JSON.stringify(pathToFileURL(pageFile).href)});for(const v of [null,false,0,[]])checks.check(v);expect(shared).not.toBe(3);});await test.step('CASE_STEP_2',async()=>{expect(shared).toBe(2);await expect(page.getByRole('heading')).toHaveText('Ready');await expect(page.locator('#value')).toHaveValue('0');await expect(page.locator('#empty')).toHaveValue('');await expect(page.getByRole('heading')).toHaveClass(/ready/);await expect(page.getByRole('heading')).toHaveCount(1);await expect(page.getByRole('heading')).toBeVisible();await expect.soft(page.getByRole('heading')).not.toHaveText('Wrong');});}finally{void shared;}});`;
    await fs.writeFile(path.join(workspace, 'case.spec.mjs'), source);
    await fs.writeFile(path.join(workspace, 'helper.mjs'), "import {expect} from '@playwright/test';export class Checks {check(v){expect(v).toEqual(v);}}");
    const runDirectory = path.join(root, 'run');
    const result = await executeNativeScript({ workspace, runDirectory, entry: 'case.spec.mjs', caseId: 'CASE-1', browserExecutable, timeoutMs: 45000, identity, frozenCaseContent: content });
    assert.equal(result.status, 'PASSED', result.error + '\n' + await fs.readFile(path.join(runDirectory, 'stderr.log'), 'utf8'));
    assert.equal(result.script_sha256, hash(source));
    assert.equal(await fs.readFile(path.join(runDirectory, 'snapshot/case.spec.mjs'), 'utf8'), source);
    assert.equal(result.step_coverage?.status, 'COMPLETE', JSON.stringify({ mapping: result.evidence_mapping, errors: result.evidence_errors }));
    const first = result.step_replay.steps[0].assertions;
    assert.deepEqual(first.slice(0, 4).map(a => a.actual), [null, false, 0, []]);
    assert.equal(first.length, 5); assert.ok(first.every(a => a.status === 'PASSED'));
    const locator = result.step_replay.steps[1].assertions.find(a => a.matcher_name === 'toHaveText');
    assert.equal(locator.actual, 'Ready'); assert.equal(locator.value_source, 'PLAYWRIGHT_LOCATOR_OBSERVATION');
    assert.equal(locator.observation_phase, 'AFTER_MATCHER');assert.ok(Date.parse(locator.observed_at)>=Date.parse(locator.started_at));
    const all=result.step_replay.steps[1].assertions;
    assert.deepEqual(all.filter(a=>a.matcher_name==='toHaveValue').map(a=>a.actual),['0','']);
    assert.equal(all.find(a=>a.matcher_name==='toHaveClass').actual,'ready');
    assert.equal(all.find(a=>a.matcher_name==='toHaveCount').actual,1);
    assert.equal(all.find(a=>a.matcher_name==='toBeVisible').actual,true);
    assert.equal(all.at(-1).is_not,true);assert.equal(all.at(-1).is_soft,true);assert.equal(all.at(-1).actual,'Ready');
    assert.deepEqual(result.assertion_coverage,{total:13,actual:13,missing:0,status:'COMPLETE'});
    assert.equal(result.window_recording.status, 'COMPLETE', JSON.stringify(result.window_recording));
    assert.equal(result.window_timeline.status, 'VERIFIED', JSON.stringify(result.window_timeline));
    assert.equal(result.evidence_status, 'COMPLETE', JSON.stringify(result.evidence_errors));
    // A frozen rerun cannot borrow changed helpers from the mutable workspace.
    await fs.writeFile(path.join(workspace, 'helper.mjs'), 'throw Error("mutable helper must not run");');
    const rerun = await executeNativeScript({ runDirectory: path.join(root, 'rerun'), entry: 'case.spec.mjs', caseId: 'CASE-1', browserExecutable, timeoutMs: 45000,
      frozenSource: { runDirectory, entry: 'case.spec.mjs', script_sha256: result.script_sha256, bundle_sha256: result.bundle_sha256 },
      identity: { ...identity, run_id: 'run-engineering-rerun' }, frozenCaseContent: content });
    assert.equal(rerun.status, 'PASSED', JSON.stringify(rerun.evidence_budget ?? rerun.error)); assert.equal(rerun.bundle_sha256, result.bundle_sha256);
    await fs.writeFile(path.join(runDirectory, 'snapshot/helper.mjs'), 'changed');
    const invalid = await executeNativeScript({ workspace, runDirectory: path.join(root, 'invalid'), entry: 'case.spec.mjs', caseId: 'CASE-1',
      frozenSource: { runDirectory, entry: 'case.spec.mjs', script_sha256: result.script_sha256, bundle_sha256: result.bundle_sha256 } }, { execute: () => assert.fail('Must reject before process') });
    assert.match(invalid.error, /FROZEN_SOURCE_CHANGED/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('real fixture retains soft and hard failure semantics with trustworthy actual values', { timeout: 60000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-evidence-failure-'));
  const workspace = path.join(root, 'workspace'); await fs.mkdir(workspace);
  try {
    const source = "import {test,expect} from '@playwright/test';test('CASE-1 failures',async({page})=>{\n// 步骤 1：soft failure\nconst shared=2;await page.setContent('<h1>Ready</h1>');expect.soft(false,'actual false is retained').toBe(true);\n// 步骤 2：hard failure\nexpect(shared).not.toBe(3);await expect(page.getByRole('heading')).toHaveText('Wrong',{timeout:100});});";
    await fs.writeFile(path.join(workspace, 'case.spec.mjs'), source);
    const result = await executeNativeScript({ workspace, runDirectory: path.join(root, 'run'), entry: 'case.spec.mjs', caseId: 'CASE-1',
      browserExecutable: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', timeoutMs: 30000, identity: { ...identity, run_id: 'run-failure' }, frozenCaseContent: content });
    assert.equal(result.status, 'FAILED', result.error + JSON.stringify(result.report));
    assert.equal(result.script_sha256, hash(source));
    assert.deepEqual(result.step_replay.steps.map(s => s.execution_status), ['FAILED','FAILED']);
    const soft = result.step_replay.steps[0].assertions[0];
    assert.equal(soft.actual, false); assert.equal(soft.status, 'FAILED'); assert.equal(soft.value_source, 'PLAYWRIGHT_SOFT_MATCHER_ARGUMENTS');
    const locator = result.step_replay.steps[1].assertions.at(-1);
    assert.equal(locator.status, 'FAILED'); assert.equal(locator.actual, 'Ready'); assert.equal(locator.assertion_expected, 'Wrong');
    assert.equal(locator.value_source, 'PLAYWRIGHT_MATCHER_RESULT');
    assert.equal(result.window_timeline.status, 'VERIFIED', JSON.stringify(result.window_timeline));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('evidence finalization failure and unknown termination never invent a business failure or completion', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-evidence-fault-'));
  const workspace = path.join(root, 'workspace'); await fs.mkdir(workspace);
  try {
    await fs.writeFile(path.join(workspace, 'case.spec.mjs'), "import {test} from '@playwright/test';test('CASE-1',async()=>{await test.step('CASE_STEP_1',async()=>{});await test.step('CASE_STEP_2',async()=>{});});");
    async function execute(command, args) {
      const config = (await import(pathToFileURL(args.at(-1)).href)).default;
      await fs.writeFile(config.reporter[0][1].outputFile, JSON.stringify({ finished_at: new Date().toISOString(), status: 'passed', tests: [{title:'CASE-1',status:'passed',expected_status:'passed'}] }));
      return { exitCode: 0, stdout: '', stderr: '', pid: 1234, exitObserved: true, closeObserved: true };
    }
    const options = { workspace, runDirectory: path.join(root, 'run'), entry: 'case.spec.mjs', caseId:'CASE-1', identity, frozenCaseContent: content };
    const result = await executeNativeScript(options, { execute, prepareRecorder: async()=>null, finalizeEvidence: ()=>{throw Error('fault injection');} });
    assert.equal(result.status, 'PASSED'); assert.equal(result.evidence_status, 'INCOMPLETE');
    assert.ok(result.evidence_errors.includes('NATIVE_EVIDENCE_FINALIZATION_FAILED'));
    assert.ok(result.step_replay.steps.every(s => s.execution_status === 'MISSING'));
    const stopped = await executeNativeScript({ ...options, runDirectory: path.join(root,'stop') }, { prepareRecorder:async()=>null,
      execute:async(...args)=>({ ...await execute(...args), termination:'cancelled', exitObserved:false,closeObserved:false }) });
    assert.equal(stopped.status,'CANCELLED'); assert.equal(stopped.stop_unconfirmed,true); assert.equal(stopped.evidence_status,'INCOMPLETE');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('unsupported CommonJS TypeScript is diagnosed before formal execution and keeps frozen source', { timeout: 30000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-evidence-ts-'));
  const workspace = path.join(root,'workspace'); await fs.mkdir(workspace);
  try {
    await fs.writeFile(path.join(workspace,'case.spec.ts'), "import {test,expect} from '@playwright/test';test('CASE-1 typed',async()=>{const n:number=2;expect(n).toBe(2);});");
    const result = await executeNativeScript({ workspace,runDirectory:path.join(root,'run'),entry:'case.spec.ts',caseId:'CASE-1',
      identity:{...identity,run_id:'run-ts'},frozenCaseContent:content,timeoutMs:15000 },{execute:()=>assert.fail('Unsupported formal evidence must not start a child')});
    assert.equal(result.status,'ERROR');assert.equal(result.error,'NATIVE_EVIDENCE_CONTRACT_UNBOUND');
    assert.equal(result.evidence_status,'INCOMPLETE');assert.equal(result.evidence_preflight.business_execution_started,false);
    assert.equal(result.evidence_mapping.reason,'NATIVE_EVIDENCE_REQUIRES_ESM_MJS');
    assert.equal(await fs.readFile(path.join(root,'run/snapshot/case.spec.ts'),'utf8'),await fs.readFile(path.join(workspace,'case.spec.ts'),'utf8'));
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});


test('real background browser records only page evidence and never requests desktop capture', {timeout:90000}, async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-background-engineering-')),workspace=path.join(root,'workspace');await fs.mkdir(workspace);
  try{
    const source=`import {test,expect} from '@playwright/test';test('BG-1 background',async({page})=>{await test.step('CASE_STEP_1',async()=>{await page.setContent('<h1>Background ready</h1>');await expect(page.locator('h1')).toHaveText('Background ready');expect(await page.evaluate(()=>navigator.userAgent)).toContain('HeadlessChrome');});});`;
    await fs.writeFile(path.join(workspace,'background.spec.mjs'),source);
    const result=await executeNativeScript({workspace,runDirectory:path.join(root,'run'),entry:'background.spec.mjs',caseId:'BG-1',executionMode:'BACKGROUND',browserExecutable:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',timeoutMs:40000,
      identity:{run_id:'run-bg',project_id:'project-bg',source_task_id:'task-bg',executed_case_id:'case-bg',executed_case_version:1,executed_content_sha256:'a'.repeat(64),executed_external_id:'BG-1'},frozenCaseContent:{steps:[{order:1,action:'Show synthetic background page',expected:'Background ready in a headless browser'}]}},
      {prepareRecorder:()=>assert.fail('No desktop recording in background')});
    assert.equal(result.status,'PASSED',result.error);assert.equal(result.execution_mode,'BACKGROUND');assert.equal(result.page_recording.status,'COMPLETE');
    assert.equal(result.window_recording.status,'NOT_REQUESTED');assert.notEqual(result.window_timeline.status,'VERIFIED');
    assert.ok(result.files.some(file=>file.kind==='trial_video'));assert.ok(result.files.some(file=>file.kind==='trial_trace'));
    assert.equal(result.evidence_status,'COMPLETE',JSON.stringify(result.evidence_errors));assert.equal(await fs.readFile(path.join(workspace,'background.spec.mjs'),'utf8'),source);
  }finally{assert.ok(path.basename(root).startsWith('native-background-engineering-'));await fs.rm(root,{recursive:true,force:true});}
});
test('failed locator capture is registered only for a unique visible safe checked leaf', {timeout:90000}, async t => {
  const browserExecutable='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-target-capture-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const workspace=path.join(root,'workspace'); await fs.mkdir(workspace);
  const fixture={steps:[{order:1,action:'检查合成控件',expected:'记录各自结果'}]};
  await fs.writeFile(path.join(workspace,'case.spec.mjs'),`import {test,expect} from '@playwright/test';
test('CASE-1 target capture',async({page})=>{await test.step('CASE_STEP_1',async()=>{
  await page.setContent('<button id=target style="position:fixed;left:75.5px;top:83.25px;width:120px;height:32px"><span>查询</span></button><button id=private><span class=token>sample</span></button><button id=moving style="position:fixed;left:12px;top:150px">Move</button><button id=end style="position:fixed;left:660px;top:440px;width:140px;height:40px">Finish</button><b>A</b><b>B</b><span id="secret">Private</span><p hidden>Hidden</p>');
  await page.locator('#moving').evaluate(el=>new MutationObserver(changes=>{
    if(changes.some(change=>change.attributeName.startsWith('data-wb-capture-'))) el.style.left='32px';
  }).observe(el,{attributes:true}));
  await expect.soft(page.locator('#target')).toHaveText('Different',{timeout:80});
  await expect.soft(page.locator('#missing')).toBeVisible({timeout:80});
  await expect.soft(page.locator('b')).toHaveText('Different',{timeout:80});
  await expect.soft(page.locator('#secret')).toHaveText('Different',{timeout:80});
  await expect.soft(page.locator('p')).toBeVisible({timeout:80});
  await expect.soft(page.locator('#private')).toHaveText('Different',{timeout:80});
  expect.soft(0).toBe(1);
  await expect.soft(page.locator('#moving')).toHaveText('Different',{timeout:80});
  await expect(page.locator('#end')).toHaveText('Hard failure',{timeout:80});
});});`);
  const result=await executeNativeScript({workspace,runDirectory:path.join(root,'run'),entry:'case.spec.mjs',caseId:'CASE-1',executionMode:'BACKGROUND',browserExecutable,timeoutMs:45000,
    recordingDisplay:{width:1280,height:800,scale:1},recordingPresentation:'ASSERTION_CLIPS',
    identity:{...identity,executed_content_sha256:contentHash(fixture)},frozenCaseContent:fixture});
  assert.equal(result.status,'FAILED');
  const assertions=result.step_replay.steps[0].assertions;
  assert.equal(assertions.length,9);
  assert.ok(assertions.every(a=>a.status==='FAILED'));
  const capture=assertions[0].target_capture;
  assert.equal(capture?.phase,'AFTER_MATCHER');
  assert.deepEqual([capture.viewport_rect.x,capture.viewport_rect.y,capture.viewport_rect.width,capture.viewport_rect.height],[75.5,83.25,120,32]);
  assert.ok(capture.viewport_rect.viewport_width>=195.5 && capture.viewport_rect.viewport_height>=115.25);
  const file=result.files.find(f=>f.file_id===capture.file_id);
  assert.equal(file.kind,'trial_screenshot');
  const png=await fs.readFile(path.join(root,'run',file.relative_path));
  assert.equal(png.subarray(1,4).toString(),'PNG');
  assert.ok(png.readUInt32BE(16)<200 && png.readUInt32BE(20)<100);
  const {default:bundle}=await import('playwright-core/lib/utilsBundle');
  const {data}=bundle.PNG.sync.read(png);
  let redPixels=0;
  for(let i=0;i<data.length;i+=4) if(data[i]===187 && data[i+1]===41 && data[i+2]===56) redPixels++;
  assert.ok(redPixels>20,'red inset frame is present on the target pixels');
  assert.ok(assertions.slice(1,-2).every(a=>!a.target_capture));
  assert.ok(assertions.at(-2).target_capture?.file_id);
  assert.equal(assertions.at(-2).target_capture.viewport_rect,undefined);
  assert.ok(assertions.at(-1).target_capture?.file_id);
  assert.notEqual(assertions.at(-1).target_capture.file_id,capture.file_id);
  const cues=result.step_replay.chapters[0].assertion_cues;
  assert.deepEqual(cues.map(c=>c.assertion_index),assertions.map((_,index)=>index));
  assert.ok(cues.every(c=>c.end_seconds-c.start_seconds>=1.75));
  const viewportFile=result.files.find(f=>f.file_id===capture.viewport_file_id);
  assert.equal(viewportFile.file_name,capture.viewport_file_name);
  const viewportPng=bundle.PNG.sync.read(await fs.readFile(path.join(root,'run',viewportFile.relative_path)));
  const crop=bundle.PNG.sync.read(png);
  for(let y=0;y<crop.height;y++) {
    const offset=((Math.floor(capture.viewport_rect.y)+y)*viewportPng.width+Math.floor(capture.viewport_rect.x))*4;
    assert.deepEqual(crop.data.subarray(y*crop.width*4,(y+1)*crop.width*4),viewportPng.data.subarray(offset,offset+crop.width*4));
  }
  const {chromium}=await import('@playwright/test');
  const browser=await chromium.launch({headless:true,executablePath:browserExecutable});
  try {
    const page=await browser.newPage();
    async function sample(kind, times) {
      const file=result.files.find(f=>f.kind===kind);
      const b64=(await fs.readFile(path.join(root,'run',file.relative_path))).toString('base64');
      return page.evaluate(async ({b64,times,kind})=>{
        const vid=document.createElement('video');
        vid.src='data:video/webm;base64,'+b64;
        vid.muted=true;document.body.append(vid);
        await new Promise((resolve,reject)=>{vid.onloadeddata=resolve;vid.onerror=reject;});
        const canvas=document.createElement('canvas');
        canvas.width=vid.videoWidth;canvas.height=vid.videoHeight;
        const ctx=canvas.getContext('2d',{willReadFrequently:true});
        const replay=kind==='trial_step_replay_video';
        const scale=replay ? Math.min(1210/1280,635/800) : Math.min(vid.videoWidth/1280,vid.videoHeight/800);
        const dx=replay ? (1280-1280*scale)/2 : 0, dy=replay ? 237 : 0;
        function redCount(x,y,w,h) {
          const {data}=ctx.getImageData(Math.max(0,Math.floor(dx+(x-4)*scale)),Math.max(0,Math.floor(dy+(y-4)*scale)),
            Math.ceil((w+8)*scale),Math.ceil((h+8)*scale));
          let n=0;for(let i=0;i<data.length;i+=4) if(data[i]>125 && data[i]>data[i+1]*1.6 && data[i]>data[i+2]*1.4)n++;
          return n;
        }
        const samples=[];
        await new Promise((resolve,reject)=>{
          let index=0;
          const onFrame=(_,frame)=>{
            if(!times || frame.mediaTime>=times[index]){
              ctx.drawImage(vid,0,0);
              samples.push([redCount(75.5,83.25,120,32),redCount(660,440,140,40)]);
              index++;
            }
            if(times && index===times.length){vid.pause();resolve();}else vid.requestVideoFrameCallback(onFrame);
          };
          vid.onended=resolve;
          vid.requestVideoFrameCallback(onFrame);
          vid.play().catch(reject);
        });
        vid.remove();
        return samples;
      },{b64,times,kind});
    }
    const points=[cues[0].start_seconds+0.3,cues[0].end_seconds-0.3,cues[6].start_seconds+0.7,cues.at(-1).start_seconds+0.7];
    const [first,held,absent,last]=await sample('trial_step_replay_video',points);
    // Later assertions intentionally hold their highlight. Inspect the whole
    // source video instead of truncating the final-target check at 5.6 seconds.
    const rawSamples=await sample('trial_video',null);
    assert.ok(rawSamples.some(([first])=>first>20),'original video includes the first target ring: '+JSON.stringify(rawSamples));
    assert.ok(rawSamples.some(([,last])=>last>20),'original video includes the final target ring: '+JSON.stringify(rawSamples));
    assert.ok(first[0]>80 && first[1]<10 && held[0]>80,JSON.stringify({first,held}));
    assert.ok(absent.every(count=>count<10),JSON.stringify(absent));
    assert.ok(last[1]>80 && last[0]<10,JSON.stringify(last));
  } finally { await browser.close(); }
  assert.ok(!JSON.stringify(result.step_replay).includes('iVBOR'));
  const {registeredRunEvidence}=await import('../server/native-dsh/reruns.mjs');
  const registered=registeredRunEvidence(result,'registered-run');
  const registeredId=registered.step_replay.steps[0].assertions[0].target_capture.file_id;
  assert.equal(registeredId,'registered-run-'+capture.file_id);
  assert.ok(registered.files.some(f=>f.file_id===registeredId));
});

test('replay cancellation, deadline, and size caps preserve all settled native verdicts', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-verdict-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'source');
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace, 'case.spec.mjs'), "import {test} from '@playwright/test';test('CASE-1',async()=>{await test.step('CASE_STEP_1',async()=>{});});");
  for (const [verdict, reason] of [['PASSED', 'STEP_REPLAY_CANCELLED'], ['FAILED', 'STEP_REPLAY_TIMEOUT'],
    ['ERROR', 'REPLAY_SIZE_LIMIT_EXCEEDED'], ['PASSED', 'STEP_REPLAY_SKIPPED_BUDGET']]) {
    const controller = new AbortController(), stages = [];
    const runDirectory = path.join(root, reason);
    const result = await executeNativeScript({ workspace, runDirectory, entry: 'case.spec.mjs', caseId: 'CASE-1',
      executionMode: 'BACKGROUND', identity, frozenCaseContent: { steps: [content.steps[0]] },
      signal: controller.signal, onProgress: event => { if (event.type === 'stage') stages.push(event.stage); },
    }, {
      execute: async (command, args, { env }) => {
        const config = (await import(pathToFileURL(args.at(-1)).href)).default;
        const status = verdict === 'FAILED' ? 'failed' : 'passed';
        await fs.writeFile(config.reporter[0][1].outputFile, JSON.stringify({ status, finished_at: new Date().toISOString(),
          tests: [{ title: 'CASE-1', status, expected_status: 'passed' }] }));
        const { identity } = JSON.parse(await fs.readFile(env.NATIVE_EVIDENCE_CONFIG));
        const dir = path.join(runDirectory, 'artifacts', 'step-evidence');
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, 'runtime-metadata.json'), JSON.stringify({ ...identity, mapping: { status: 'BOUND' },
          test_count: 1, errors: verdict === 'ERROR' ? ['NATIVE_DSH_ACCOUNT_STEP_MISMATCH'] : [] }));
        const assertions = reason === 'STEP_REPLAY_SKIPPED_BUDGET' ? Array(67).fill({ status: 'FAILED' }) : [];
        await fs.writeFile(path.join(dir, 'step-observations.ndjson'), JSON.stringify({ ...identity, order: 1, step_id: 'CASE_STEP_1', status: verdict, assertions }));
        return { exitCode: status === 'passed' ? 0 : 1 };
      },
      renderReplay: async ({ signal, deadlineMs }) => {
        assert.notEqual(reason, 'STEP_REPLAY_SKIPPED_BUDGET');
        assert.equal(deadlineMs, 33000);
        if (reason === 'STEP_REPLAY_CANCELLED') { controller.abort(); signal.throwIfAborted(); }
        return { replay: { status: 'UNAVAILABLE', reason } };
      },
    });
    assert.equal(result.status, verdict);
    assert.equal(result.evidence_status, 'INCOMPLETE');
    assert.ok(result.evidence_errors.includes(reason), JSON.stringify(result.evidence_errors));
    assert.deepEqual(stages, ['GENERATING_EVIDENCE']);
  }
});

test('T-TA-03 pure navigation and a covered assertion retain COMPLETE when replay is unavailable', async () => {
  const {finalizeNativeEvidence} = await import('../server/native-dsh/evidence-result.mjs');
  const assertion = {status:'PASSED',actual_present:true,actual_recorded:true,actual:'Ready'};
  const run = {status:'PASSED',execution_mode:'BACKGROUND',step_coverage:{status:'COMPLETE'},
    step_replay:{status:'UNAVAILABLE',reason:'STEP_REPLAY_TIMEOUT',steps:[{assertions:[]},{assertions:[assertion]}]},
    evidence_errors:['STEP_REPLAY_TIMEOUT'],artifacts:[{id:'shot',kind:'screenshot',name:'ready.png',relative_path:'artifacts/ready.png'}]};
  finalizeNativeEvidence(run,identity,[]);
  assert.equal(run.status,'PASSED');
  assert.equal(run.evidence_status,'COMPLETE');
  assert.deepEqual(run.assertion_coverage,{total:1,actual:1,missing:0,status:'COMPLETE'});
  assertion.actual_present=false;
  finalizeNativeEvidence(run,identity,[]);
  assert.equal(run.evidence_status,'INCOMPLETE');
});
