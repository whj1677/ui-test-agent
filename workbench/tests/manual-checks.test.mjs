import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ManualChecks,interruptManualChecks,validateAttachments} from '../server/native-dsh/manual-checks.mjs';
import {manualCheckPlan} from '../web-v2/manual-check-plan.js';
import {executeNativeScript} from '../server/native-dsh/executor.mjs';
import {contentHash} from '../server/cases/excel.mjs';
import {manualRecordsHtml,manualStepSummary} from '../web-v2/manual-check-ui.js';
import {NativeDshManager} from '../server/native-dsh/manager.mjs';
import {randomUUID} from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import {once} from 'node:events';
import {Readable,Writable} from 'node:stream';
import {requestManualCheck} from '../server/native-dsh/manual-channel.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {nativeTaskHelper} from '../server/native-dsh/drafts.mjs';
const waitFor=async fn=>{for(let n=0;n<100;n++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw Error('wait timeout');};
function broker(waitMs=1000){
  const task={manual_checks:[]};let queue=Promise.resolve();
  const manager={get:async()=>structuredClone(task),update:(_p,_t,fn)=>{const next=queue.then(()=>fn(task));queue=next.catch(()=>{});return next;}};
  return {task,checks:new ManualChecks(manager,{waitMs}),context:{projectId:'p',taskId:'t',identity:{run_id:'r',executed_case_id:'c'},plan:[{order:1,action:'点击',expected:'现场指示灯亮起'}]}};
}
test('physical expectations are detected, explicit AUTO can correct detection, metadata is validated',()=>{
  const step={order:1,action:'点击启动',expected:'现场指示灯亮起'};
  assert.equal(manualCheckPlan({steps:[step]})[0].detected,true);
  assert.deepEqual(manualCheckPlan({steps:[{...step,verification_mode:'AUTO'}]}),[]);
  assert.equal(manualCheckPlan({steps:[{...step,verification_mode:'MIXED',manual_expected:'观察绿色指示灯'}]})[0].expected,'观察绿色指示灯');
  assert.throws(()=>manualCheckPlan({steps:[{...step,verification_mode:'PASSED'}]}));
  assert.deepEqual(manualCheckPlan({steps:[{...step,expected:'页面显示提交成功'}]}),[]);
});
test('ready then observation is bound to the run; wrong task and repeated verdict cannot settle it',async()=>{
  const {task,checks,context}=broker();const first=checks.wait(context,1,'READY');
  await waitFor(()=>task.manual_checks.length);
  const id=task.manual_checks[0].id;
  await assert.rejects(checks.answer('p','other',id,{status:'READY',actor:'tester'}));
  await checks.answer('p','t',id,{status:'READY',actor:'tester'});assert.equal((await first).status,'READY');
  await assert.rejects(checks.answer('p','t',id,{status:'READY',actor:'tester'}));
  const second=checks.wait(context,1,'OBSERVE');await waitFor(()=>task.manual_checks.length===2);
  await assert.rejects(checks.answer('p','t',task.manual_checks[1].id,{status:'FAILED',actor:'tester',actual:''}));
  await checks.answer('p','t',task.manual_checks[1].id,{status:'FAILED',actor:'tester',actual:'指示灯未亮'});
  assert.equal((await second).status,'FAILED');assert.equal(task.manual_checks[1].actual,'指示灯未亮');
  await assert.rejects(checks.wait(context,1,'OBSERVE'),/ALREADY_REQUESTED/);
});
test('timeout, cancellation and restart never manufacture a physical failure or replay an action',async()=>{
  const a=broker(20);assert.equal((await a.checks.wait(a.context,1,'READY')).status,'TIMED_OUT');
  const b=broker(),controller=new AbortController();const pending=b.checks.wait({...b.context,signal:controller.signal},1,'READY');
  await waitFor(()=>b.task.manual_checks.length);controller.abort();assert.equal((await pending).status,'CANCELLED');
  const stored=structuredClone({manual_checks:[{id:'check',status:'WAITING'}]});interruptManualChecks(stored);assert.equal(stored.manual_checks[0].status,'INTERRUPTED');
  const c=broker();const waiting=c.checks.wait(c.context,1,'READY');await waitFor(()=>c.task.manual_checks.length);await c.checks.finishRun('r');assert.equal((await waiting).status,'INTERRUPTED');
});
test('physical attachments are bounded and rendered separately with escaped human data',()=>{
  assert.throws(()=>validateAttachments([{name:'x.html',mime:'text/html',base64:Buffer.from('<script/>').toString('base64')}]));
  const html=manualRecordsHtml({project_id:'p'},{manual_checks:[{order:1,phase:'OBSERVE',status:'FAILED',actual:'<script>',actor:'tester',expected:'light',attachments:[]} ]});
  assert.match(html,/&lt;script&gt;/);assert.match(html,/现场人员/);
  assert.match(manualStepSummary({order:1,assertions:[{status:'FAILED'}]},{manual_checks:[{order:1,phase:'OBSERVE',status:'PASSED'}]}),/自动检查：失败/);
});

test('service initialization persists interruption and never resumes a physical checkpoint',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-recovery-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const projectId='project-'+randomUUID(),dir=path.join(root,projectId);await fs.mkdir(dir);
  await fs.writeFile(path.join(dir,'session.json'),JSON.stringify({project_id:projectId,tasks:[{id:'native-'+randomUUID(),status:'RUNNING',items:[{status:'RUNNING'}],runs:[],manual_checks:[{id:'waiting',phase:'OBSERVE',status:'WAITING'}]}]}));
  const manager=new NativeDshManager({root,caseStore:{getProject:async()=>({project_id:projectId})},execute:()=>assert.fail('must not repeat operation')});
  manager.confirmJobStopped = async () => true;
  await manager.init();const stored=JSON.parse(await fs.readFile(path.join(dir,'session.json'),'utf8'));
  assert.equal(stored.tasks[0].status,'INTERRUPTED');assert.equal(stored.tasks[0].manual_checks[0].status,'INTERRUPTED');assert.equal(manager.active,null);
});

test('manual channel allows a full five-minute wait and never retries rejected actions',async t=>{
  const env = {WORKBENCH_MANUAL_PORT:'12345',WORKBENCH_MANUAL_ACCESS:'fixture'};
  for(const key of Object.keys(env)){
    const previous=process.env[key];
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
  }
  Object.assign(process.env,env);
  const timeout=t.mock.method(AbortSignal,'timeout');
  const requests=[];
  t.mock.method(http,'request',(options,respond)=>new Writable({write(chunk,encoding,done){
    const body=JSON.parse(chunk);
    requests.push({auth:options.headers.Authorization,...body});
    respond(Object.assign(Readable.from(['{"status":"READY"}']),{statusCode:body.phase==='READY'?200:409}));
    done();
  }}));
  assert.deepEqual(await requestManualCheck(1,'READY'),{status:'READY'});
  await assert.rejects(requestManualCheck(1,'OBSERVE'),/MANUAL_CHECK_UNAVAILABLE/);
  assert.deepEqual(requests,[{auth:'Bearer fixture',order:1,phase:'READY'},{auth:'Bearer fixture',order:1,phase:'OBSERVE'}]);
  assert.deepEqual(timeout.mock.calls.map(call=>call.arguments[0]),[330_000,330_000]);
});

// Windows may deny TCP loopback. Exercise the same HTTP handlers and child
// processes over a per-test local pipe when that restriction is present.
async function localHttpTransport(t) {
  if(process.platform!=='win32')return '';
  const probe=net.createServer(socket=>socket.end()).listen(0,'127.0.0.1');
  await once(probe,'listening');
  try {
    const socket=net.connect(probe.address().port,'127.0.0.1');
    await once(socket,'connect');
    socket.destroy();
    return '';
  } catch(error) {
    if(error.code!=='EACCES')throw error;
  } finally {probe.close();}
  const pipe=String.raw`\\.\pipe\LOCAL\manual-${randomUUID()}`;
  const create=http.createServer;
  t.mock.method(http,'createServer',handler=>{
    const server=create(handler),ipc=create(handler).listen(pipe);
    server.once('close',()=>ipc.close());
    return server;
  });
  return `import http from 'node:http';import net from 'node:net';
    http.globalAgent.createConnection=()=>net.connect(${JSON.stringify(pipe)});\n`;
}

test('model execution bridge uses one bounded HTTP request for a manual wait, with no retry on timeout',async t=>{
  const transport=await localHttpTransport(t);
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-bridge-'));let requests=0;
  const server=http.createServer((req,res)=>{requests++;setTimeout(()=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({status:'PASSED'}));},100);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await fs.rm(root,{recursive:true,force:true});});
  const entry=path.join(root,'execute.mjs'),endpoint=`http://127.0.0.1:${server.address().port}`;
  await fs.writeFile(entry,transport+nativeTaskHelper(endpoint,'fixture',{manualTimeouts:{'CASE-1':2000}}));
  const passed=await promisify(execFile)(process.execPath,[entry,'CASE-1','spec.mjs']);assert.equal(JSON.parse(passed.stdout).status,'PASSED');
  await fs.writeFile(entry,transport+nativeTaskHelper(endpoint,'fixture',{manualTimeouts:{'CASE-1':30}}));
  await assert.rejects(promisify(execFile)(process.execPath,[entry,'CASE-1','spec.mjs']),/MANUAL_EXECUTION_RESPONSE_TIMEOUT/);
  assert.equal(requests,2);
});

test('real runner gates physical action and preserves pass, fail, unknown, and automatic failure', {timeout:240000}, async t=>{
  const root=await fs.mkdtemp(path.join(import.meta.dirname,'manual-assertions-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const symlink=fs.symlink;
  t.mock.method(fs,'symlink',async(target,destination,type)=>{
    try{await symlink(target,destination,type);}
    catch(error){
      if(error.code!=='EPERM'||path.basename(destination)!=='node_modules')throw error;
      assert.equal(target,path.resolve(import.meta.dirname,'../node_modules'));
    }
  });
  if(process.platform==='win32')process.env.PLAYWRIGHT_BROWSERS_PATH??=path.join(process.env.USERPROFILE,'AppData/Local/ms-playwright');
  const chromium=(await promisify(execFile)(process.execPath,['-p',"require('playwright').chromium.executablePath()"],{cwd:import.meta.dirname})).stdout.trim();
  const browserExecutable=process.env.DSH_PROBE_BROWSER_EXECUTABLE||(existsSync(chromium)?chromium:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe');
  const workspace=path.join(root,'workspace');await fs.mkdir(workspace);
  for(const scenario of ['PASSED','FAILED','UNABLE','NOT_READY','AUTO_FAILED','MISSING']){
    await t.test(scenario,async subtest=>{
      const transport=await localHttpTransport(subtest);
      const marker=path.join(root,scenario+'.txt');
      const content={external_id:'MANUAL-1',steps:[{order:1,action:'点击启动',expected:'指示灯亮起',verification_mode:'MIXED'},{order:2,action:'后续操作',expected:'继续'}]};
      await fs.writeFile(path.join(workspace,'case.spec.mjs'),transport+`import {test,expect} from '@playwright/test';import fs from 'node:fs/promises';test('MANUAL-1',async({page})=>{
        await test.step('CASE_STEP_1',async()=>{await page.setContent('<button>启动</button>');await page.getByRole('button').click();await fs.appendFile(${JSON.stringify(marker)},'click\\n');expect(1).toBe(${scenario==='AUTO_FAILED'?2:1});});
        await test.step('CASE_STEP_2',async()=>{await fs.appendFile(${JSON.stringify(marker)},'next\\n');expect(1).toBe(1);});});`);
      const receipts=[];
      const replayAbort = new AbortController();
      let manualVerdictRead = false;

      const result=await executeNativeScript({workspace,runDirectory:path.join(root,scenario),entry:'case.spec.mjs',caseId:'MANUAL-1',executionMode:'BACKGROUND',browserExecutable,timeoutMs:30000,
        recordingDisplay:{width:800,height:600,scale:1},identity:{run_id:'run-test',project_id:'project-test',source_task_id:'task-test',executed_case_id:'case-test',executed_case_version:1,executed_content_sha256:contentHash(content),executed_external_id:'MANUAL-1'},frozenCaseContent:content,
        signal:replayAbort.signal,
        onProgress:event=>{
          if(event.stage==='GENERATING_EVIDENCE'){
            assert.equal(manualVerdictRead,true);
            if(scenario==='MISSING')replayAbort.abort();
          }
        },
        requestManualCheck:async(order,phase)=>{
          const text=await fs.readFile(marker,'utf8').catch(()=> '');assert.equal(text,phase==='READY'?'':'click\n');
          const record={order,phase,status:phase==='READY'?(scenario==='NOT_READY'?'UNABLE':'READY'):scenario==='MISSING'?'PASSED':scenario,actor:'测试人员',actual:'本地模拟观察',finished_at:new Date().toISOString()};receipts.push(record);return record;
        },readManualChecks:async()=>{manualVerdictRead=true;return scenario==='MISSING'?[]:receipts;}});
      if(scenario==='MISSING'){
        assert.equal(result.evidence_status,'INCOMPLETE');
        assert.ok(result.evidence_errors.includes('MANUAL_ASSERTION_MISSING'));
        assert.ok(result.evidence_errors.includes('STEP_REPLAY_CANCELLED'));
      }
      assert.equal(result.status,['UNABLE','NOT_READY','MISSING'].includes(scenario)?'INCOMPLETE':scenario==='AUTO_FAILED'?'FAILED':scenario,JSON.stringify({error:result.error,evidence:result.evidence_errors}));
      assert.equal(await fs.readFile(marker,'utf8').catch(()=>''),scenario==='NOT_READY'?'':['PASSED','MISSING'].includes(scenario)?'click\nnext\n':'click\n');
      if(scenario==='MISSING')assert.equal(result.error,'MANUAL_ASSERTION_MISSING');
      if(!['PASSED','MISSING'].includes(scenario))assert.equal(result.step_replay.steps[1].execution_status,'NOT_EXECUTED');
      if(scenario==='AUTO_FAILED')assert.equal(receipts.length,1,'automatic failure must not request a human pass');
      else assert.equal(result.step_replay.steps[0].assertions.at(-1).verification_source,'MANUAL');
    });
  }
});
