// Opt-in standalone-package acceptance. This test never starts a workbench.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {docxFixture} from './fixtures/docx-image-fixture.mjs';

const execute=promisify(execFile),require=createRequire(import.meta.url),unzipper=require('unzipper');
const root=fileURLToPath(new URL('../..',import.meta.url));
const exe=process.env.DOCUMENT_PROBE_EXE;
const word=process.env.DOCUMENT_PROBE_WORD;
const excel=process.env.DOCUMENT_PROBE_EXCEL;
const evidence=process.env.DOCUMENT_PROBE_TEST_OUTPUT;
const configured=Boolean(exe&&word&&excel&&evidence);
const secret='DOCUMENT_PROBE_SYNTHETIC_SECRET_MUST_NOT_BE_RECORDED';
const marker='DOCUMENT_PROBE_SYNTHETIC_BODY_MUST_NOT_BE_RECORDED';

function checkedAbsolute(value) {
  assert.ok(typeof value==='string'&&path.isAbsolute(value),'explicit absolute path required');
  assert.doesNotMatch(value,/[\r\n\0]/);return path.resolve(value);
}
async function freshDirectory(directory) {await fs.mkdir(directory,{recursive:false});return directory;}
async function dotnetView(file) {
  // The customer's filesystem policy can expose different byte views to Node
  // and .NET. Compare input preservation using one consistent .NET view.
  const encoded=Buffer.from(checkedAbsolute(file),'utf8').toString('base64');
  const script=`$ErrorActionPreference='Stop';$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'));$b=[IO.File]::ReadAllBytes($p);$s=[Security.Cryptography.SHA256]::Create();try{$h=([BitConverter]::ToString($s.ComputeHash($b))).Replace('-','').ToLowerInvariant()}finally{$s.Dispose()};@{bytes=$b.Length;sha256=$h;header=([BitConverter]::ToString($b[0..([Math]::Min(3,$b.Length-1))])).Replace('-','').ToLowerInvariant()}|ConvertTo-Json -Compress`;
  const result=await execute(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,timeout:30000,maxBuffer:128*1024});
  return JSON.parse(result.stdout.replace(/^\uFEFF/,''));
}
async function runProbe(command,args,output,t,{timeoutMs=650000}={}) {
  const started=Date.now(),chunks=[],errors=[],timeline=[];
  let lastProgress=0,bytes=0;
  const result=await new Promise((resolve,reject)=>{
    const child=spawn(command,args,{cwd:path.dirname(command),windowsHide:true,env:{...process.env,DEEPSEEK_API_KEY:secret,OPENAI_API_KEY:secret}});
    const timer=setTimeout(()=>{child.kill();reject(Error('PROBE_ACCEPTANCE_PROCESS_TIMEOUT'));},timeoutMs);
    const receive=target=>chunk=>{
      bytes+=chunk.length;
      if(bytes>4*1024*1024){child.kill();reject(Error('PROBE_ACCEPTANCE_OUTPUT_LIMIT'));return;}
      target.push(Buffer.from(chunk));
      timeline.push({received_ms:Date.now()-started,bytes:chunk.length});
      if(Date.now()-lastProgress>10000){lastProgress=Date.now();t.diagnostic(`probe running: ${Math.floor((Date.now()-started)/1000)}s`);}
    };
    child.stdout.on('data',receive(chunks));child.stderr.on('data',receive(errors));
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('close',(code,signal)=>{clearTimeout(timer);resolve({exit_code:code,signal,elapsed_ms:Date.now()-started,stdout:Buffer.concat(chunks).toString('utf8'),stderr:Buffer.concat(errors).toString('utf8'),output_timeline:timeline});});
  });
  await fs.writeFile(path.join(output,'cli.stdout.log'),result.stdout,{flag:'wx'});
  await fs.writeFile(path.join(output,'cli.stderr.log'),result.stderr,{flag:'wx'});
  await fs.writeFile(path.join(output,'cli-process-result.json'),JSON.stringify({exit_code:result.exit_code,signal:result.signal,elapsed_ms:result.elapsed_ms,output_timeline:result.output_timeline},null,2)+'\n',{flag:'wx'});
  assert.doesNotMatch(result.stdout+result.stderr,new RegExp(secret));
  return result;
}
function assertPrivate(text,inputs=[]) {
  assert.ok(!text.includes(secret),'report must not contain credentials');
  assert.ok(!text.includes(marker),'report must not contain document body');
  for(const file of inputs){
    for(const value of [file,file.replaceAll('\\','/'),file.replaceAll('\\','\\\\'),path.basename(file)])assert.ok(!text.toLowerCase().includes(value.toLowerCase()),'report must not contain source names or paths');
  }
}
async function readReport(output,inputs=[]) {
  const files=await fs.readdir(output),archiveName=files.find(name=>name.endsWith('.zip'));
  assert.ok(archiveName,'a diagnostic ZIP must be retained');
  const archive=await unzipper.Open.file(path.join(output,archiveName));
  const names=archive.files.map(entry=>entry.path).sort();
  assert.deepEqual(names,['app-summary.json','events.jsonl','report.json'],'diagnostic ZIP contains only the three public logs');
  const content={};
  for(const entry of archive.files){assert.equal(entry.type,'File');assert.ok(entry.uncompressedSize<=8*1024*1024);content[entry.path]=(await entry.buffer()).toString('utf8').replace(/^\uFEFF/,'');assertPrivate(content[entry.path],inputs);}
  const report=JSON.parse(content['report.json']),summary=JSON.parse(content['app-summary.json']);
  const events=content['events.jsonl'].trim().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
  assert.equal(report.schema,'document-read-probe/report-v1');
  assert.ok(events.length>0);
  for(const event of events)assert.equal(event.schema,'document-read-probe/event-v1');
  return {report,summary,events,archive:path.join(output,archiveName)};
}
async function createHangingFixture(dir) {
  const fixture=await freshDirectory(path.join(dir,'独立 fixture'));
  const harness=path.join(fixture,'DocumentProbeHarness.exe');
  const worker=path.join(dir,'DocumentProbeHangingWorker.exe');
  const compiler=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const source=path.join(root,'workbench/tools/document-read-probe');
  const fixtures=path.join(root,'workbench/tests/fixtures');
  const references=['Microsoft.CSharp.dll','System.Web.Extensions.dll','System.Windows.Forms.dll','System.Drawing.dll','System.IO.Compression.dll','System.IO.Compression.FileSystem.dll'].map(name=>`/reference:${name}`);
  await execute(compiler,['/nologo','/target:exe','/platform:x64',`/out:${worker}`,path.join(fixtures,'DocumentProbeHangingWorker.cs')],{windowsHide:true,timeout:30000});
  await execute(compiler,['/nologo','/target:exe','/platform:x64','/main:DocumentProbeHarness',...references,`/out:${harness}`,path.join(source,'ProbeEngine.cs'),path.join(source,'ProbeApp.cs'),path.join(fixtures,'DocumentProbeHarness.cs')],{windowsHide:true,timeout:30000,maxBuffer:256*1024});
  const required=[
    'runtime/python/python.exe','runtime/python/python314.dll','runtime/python/python314.zip','runtime/python/python314._pth',
    'runtime/python/wheels/openpyxl-3.1.5-py2.py3-none-any.whl','runtime/python/wheels/et_xmlfile-2.0.0-py3-none-any.whl','runtime/python/wheels/defusedxml-0.7.1-py2.py3-none-any.whl',
    'workbench/server/requirements/python-docx-reader.py','workbench/server/requirements/python-xlsx-reader.py',
    'workbench/server/requirements/office-word-reader.exe','workbench/server/requirements/office-word-reader.build.json'
  ];
  for(const relative of required){
    const file=path.join(fixture,...relative.split('/'));await fs.mkdir(path.dirname(file),{recursive:true});
    if(relative.endsWith('.exe'))await fs.copyFile(worker,file);
    else await fs.writeFile(file,'ENGINEERING_FIXTURE_NOT_A_DELIVERED_RUNTIME\n',{flag:'wx'});
  }
  await execute(harness,['--write-fixture-manifest',fixture],{windowsHide:true,timeout:30000});
  const input=path.join(dir,'PRIVATE_SYNTHETIC_INPUT_NAME.docx');
  await fs.writeFile(input,docxFixture({images:[],rule:marker}),{flag:'wx'});
  return {fixture,harness,input,before:await dotnetView(input)};
}

test('standalone probe acceptance requires an explicit complete target configuration',()=>{
  if([exe,word,excel,evidence].some(Boolean))assert.ok(configured,'set DOCUMENT_PROBE_EXE, DOCUMENT_PROBE_WORD, DOCUMENT_PROBE_EXCEL and DOCUMENT_PROBE_TEST_OUTPUT together');
});
test('final EXE reads protected Word and Excel without modifying inputs or exposing their contents',{skip:!configured||process.platform!=='win32',timeout:700000},async t=>{
  for(const value of [exe,word,excel,evidence])checkedAbsolute(value);
  assert.match(path.dirname(exe),/[\u4e00-\u9fff]/,'acceptance runs from the ordinary extracted Chinese directory');
  assert.match(path.dirname(exe),/ /,'acceptance runs from the ordinary extracted directory containing a space');
  await freshDirectory(evidence);
  const before=await Promise.all([dotnetView(word),dotnetView(excel)]);
  for(const view of before){assert.ok(view.bytes>512);assert.notEqual(view.header,'504b0304','the acceptance inputs must be the local protected files');}
  await fs.writeFile(path.join(evidence,'protected-input-before.json'),JSON.stringify({view:'WINDOWS_POWERSHELL_DOTNET',inputs:before},null,2)+'\n',{flag:'wx'});
  const output=path.join(evidence,'真实 加密读取');
  const result=await runProbe(exe,['--files',word,excel,'--output',output],evidence,t);
  assert.equal(result.exit_code,0,'real encrypted-document reading must complete');
  assert.equal(result.signal,null);
  assertPrivate(result.stdout+result.stderr,[word,excel]);
  const logs=await readReport(output,[word,excel]);
  assert.equal(logs.report.status,'COMPLETED');
  assert.equal(logs.report.package.status,'VERIFIED');
  assert.equal(logs.report.file_count,2);assert.equal(logs.report.passed_count,2);assert.equal(logs.report.failed_count,0);
  assert.equal(logs.report.document_text_included,false);assert.equal(logs.report.source_paths_included,false);
  assert.equal(logs.report.model_calls,0);assert.equal(logs.report.network_requests,0);
  for(let i=0;i<2;i++){
    const file=logs.report.files[i];
    assert.equal(file.file_id,`file-${i+1}`);assert.equal(file.status,'PASSED');assert.equal(file.original_unchanged,true);
    // A protected filesystem can give the GUI EXE a readable view while
    // PowerShell gets encrypted bytes. Compare each process view to itself.
    assert.equal(file.input_after.sha256,file.input.sha256);assert.equal(file.input_after.bytes,file.input.bytes);
    const routes=file.routes.filter(route=>route.status==='PASSED');assert.ok(routes.length>0);
    if(i===0){assert.ok(routes.some(route=>route.route.startsWith('OFFICE_')&&route.counts.segment_count>0),'protected Word has positioned text through local Office');}
    else{assert.ok(routes.some(route=>route.route.startsWith('PYTHON_')&&route.counts.sheet_count>0&&route.counts.cell_count>0),'protected Excel has actual sheet and cell extraction');}
  }
  for(const stage of ['PACKAGE_VERIFICATION_STARTED','PACKAGE_VERIFICATION_FINISHED','INPUT_READ_STARTED','SOURCE_INTEGRITY_CHECKED','FILE_FINISHED','RUN_FINISHED'])assert.ok(logs.events.some(event=>event.stage===stage),`diagnostic stage recorded: ${stage}`);
  assert.ok(logs.events.some(event=>event.stage==='OFFICE_STAGE'&&event.details.phase==='OPEN_DOCUMENT'),'Word document-open stage is recorded');
  assert.deepEqual(await Promise.all([dotnetView(word),dotnetView(excel)]),before,'original protected files are unchanged');
  await fs.writeFile(path.join(evidence,'protected-input-preservation.json'),JSON.stringify({status:'PASSED',external_view:'WINDOWS_POWERSHELL_DOTNET',inputs:before,probe_inputs:logs.report.files.map(file=>({input:file.input,input_after:file.input_after,original_unchanged:file.original_unchanged}))},null,2)+'\n',{flag:'wx'});
});
test('final EXE retains a useful report for a missing input',{skip:!configured||process.platform!=='win32',timeout:120000},async t=>{
  const output=path.join(evidence,'失败报告'),logsDir=await freshDirectory(path.join(evidence,'失败 CLI'));
  const missing=path.join(evidence,'PRIVATE_MISSING_INPUT_NAME.docx');
  const result=await runProbe(exe,['--files',missing,'--output',output],logsDir,t,{timeoutMs:90000});
  assert.notEqual(result.exit_code,0);
  const logs=await readReport(output,[missing]);
  assert.ok(['FAILED','COMPLETED_WITH_FAILURES'].includes(logs.report.status));
  assert.ok(logs.events.some(event=>/failed|error|reject/i.test(JSON.stringify(event))),'failure stage is recorded');
});

test('real hanging worker respects the unchanged production timeout and keeps progress and report',{skip:!configured||process.platform!=='win32',timeout:120000},async t=>{
  const dir=await freshDirectory(path.join(evidence,'工程 挂起注入'));
  const {fixture,harness,input,before}=await createHangingFixture(dir);
  const output=path.join(dir,'超时 报告');
  const result=await runProbe(harness,[fixture,output,input],dir,t,{timeoutMs:85000});
  assert.equal(result.exit_code,1);
  assert.ok(result.elapsed_ms>=29000&&result.elapsed_ms<70000,'the real worker must reach the production 30s timeout and terminate');
  assert.ok(result.output_timeline.some(row=>row.received_ms>=5000&&row.received_ms<28000),'progress arrives during the wait');
  assert.match(result.stdout,/已等待 \d+ 秒/);
  assertPrivate(result.stdout+result.stderr,[input]);
  const logs=await readReport(output,[input]);
  assert.equal(logs.report.status,'COMPLETED_WITH_FAILURES');
  assert.equal(logs.report.package.version,'ENGINEERING_HANG_FIXTURE_DEFAULT_BUDGET');
  assert.equal(logs.report.package.status,'VERIFIED');
  assert.deepEqual(logs.report.budgets,{python_ms:30000,office_ms:90000,file_ms:240000,cleanup_extra_ms:6000,maximum_files:10});
  assert.equal(logs.report.file_count,1);assert.equal(logs.report.failed_count,1);
  assert.equal(logs.report.files[0].routes.length,1,'a timed-out Python worker is not retried through equivalent routes');
  const route=logs.report.files[0].routes[0];
  assert.equal(route.code,'PROBE_WORKER_TIMEOUT');assert.equal(route.process.timed_out,true);assert.notEqual(route.process.exit_code,null);
  assert.ok(logs.events.some(event=>event.stage==='WORKER_FINISHED'&&event.details.timed_out===true),'failure timing and phase are retained');
  assert.ok(logs.events.some(event=>event.stage==='RUN_FINISHED'));
  assert.deepEqual(await dotnetView(input),before);
  await fs.writeFile(path.join(dir,'engineering-timeout-results.json'),JSON.stringify({scope:'ENGINEERING_FIXTURE_NOT_FINAL_PACKAGE_DOCUMENT_READING',status:'PASSED',elapsed_ms:result.elapsed_ms,output_timeline:result.output_timeline,report_zip:logs.archive},null,2)+'\n',{flag:'wx'});
});

test('cancellation stops a real hanging worker and retains collected diagnostics',{skip:!configured||process.platform!=='win32',timeout:45000},async t=>{
  const dir=await freshDirectory(path.join(evidence,'工程 取消注入'));
  const {fixture,harness,input,before}=await createHangingFixture(dir);
  const output=path.join(dir,'取消 报告');
  const result=await runProbe(harness,[fixture,output,input,'700'],dir,t,{timeoutMs:20000});
  assert.equal(result.exit_code,2);assert.equal(result.signal,null);
  assert.ok(result.elapsed_ms<10000,'cancellation stops the hanging worker promptly');
  assertPrivate(result.stdout+result.stderr,[input]);
  const logs=await readReport(output,[input]);
  assert.equal(logs.report.status,'CANCELLED');assert.equal(logs.summary.status,'CANCELLED');
  assert.equal(logs.report.code,'PROBE_CANCELLED');assert.equal(logs.report.file_count,1);
  assert.equal(logs.report.package.status,'VERIFIED');
  const file=logs.report.files[0];
  assert.equal(file.status,'CANCELLED');assert.equal(file.original_unchanged,true);
  assert.equal(file.routes.length,1,'no later reading route starts after cancellation');
  const route=file.routes[0];
  assert.equal(route.route,'PYTHON_ORIGINAL_BYTES');assert.equal(route.code,'PROBE_CANCELLED');
  assert.equal(route.process.cancelled,true);assert.equal(route.process.timed_out,false);
  assert.notEqual(route.process.exit_code,null,'the cancelled worker has a confirmed exit');
  const workerPid=Number((await fs.readFile(path.join(fixture,'runtime/python/fixture-worker.pid'),'utf8')).trim());
  assert.ok(Number.isInteger(workerPid)&&workerPid>0,'the real fixture worker started');
  assert.throws(()=>process.kill(workerPid,0),error=>error.code==='ESRCH','the exact cancelled fixture process no longer exists');
  const start=logs.events.findIndex(event=>event.stage==='PYTHON_ORIGINAL_BYTES_STARTED');
  const finish=logs.events.findIndex(event=>event.stage==='WORKER_FINISHED'&&event.details.cancelled===true);
  assert.ok(start>=0&&finish>start,'pre-cancellation diagnostics remain in the report');
  assert.ok(logs.events.some(event=>event.stage==='TEMPORARY_FILES_REMOVED'));
  assert.ok(logs.events.some(event=>event.stage==='RUN_FINISHED'&&event.details.status==='CANCELLED'));
  assert.deepEqual(await dotnetView(input),before,'cancellation preserves the original source');
  await fs.writeFile(path.join(dir,'engineering-cancellation-results.json'),JSON.stringify({scope:'ENGINEERING_FIXTURE_NOT_FINAL_PACKAGE_DOCUMENT_READING',status:'PASSED',cancel_after_ms:700,elapsed_ms:result.elapsed_ms,worker_pid:workerPid,worker_exit_confirmed:true,source_unchanged:true,report_zip:logs.archive},null,2)+'\n',{flag:'wx'});
});
