import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readLocalPythonDocument} from '../server/requirements/local-python-reader.mjs';
import {resolveDocxPython,inspectPythonDocument} from '../server/requirements/python-docx-reader.mjs';
import {DiagnosticJournal, diagnostics} from '../server/diagnostics.mjs';
import {docxFixture} from './fixtures/docx-image-fixture.mjs';
import {localReaderProcess} from './fixtures/local-reader-process.mjs';

const helper=fileURLToPath(new URL('../server/requirements/local-python-reader.exe',import.meta.url));
const productWorker=fileURLToPath(new URL('../server/requirements/python-local-snapshot.py',import.meta.url));
const windows=process.platform==='win32';
const traceLine = phase => JSON.stringify({schema:'workbench/local-python-diagnostic-v1',phase,elapsed_ms:0}) + '\n';

test('selection after a long rejection trace gets its full read deadline, including a split final row', {skip:!windows}, async () => {
  const host = localReaderProcess({selectionTimeoutMs:500, readTimeoutMs:250, stopTimeoutMs:1000});
  const selected = Promise.withResolvers();
  let selections = 0;
  const read = host.read({onTrace:() => { selections++; selected.resolve(Date.now()); }});
  const failure = assert.rejects(read, /REQUIREMENT_LOCAL_PYTHON_TIMEOUT/);
  const {child, tracePath} = await host.ready;
  const row = traceLine('SELECTION_COMPLETE');
  await fs.writeFile(tracePath, traceLine('SELECTION_REJECTED').repeat(132) + row.slice(0, -4));
  await new Promise(resolve => setTimeout(resolve, 320));
  assert.equal(selections, 0);
  await fs.appendFile(tracePath, row.slice(-4));
  const at = await selected.promise;
  await until(() => host.kills);
  assert.ok(Date.now() - at >= 245);
  child.emit('close', 1);
  await failure;
  assert.equal(selections, 1);
  assert.equal(host.cleanups, 1);
});

for (const direct of [false, true]) {
  test('first deadline is for ' + (direct ? 'reading a supplied path' : 'choosing a file'), {skip:!windows}, async () => {
    const host = localReaderProcess({selectionTimeoutMs:10,readTimeoutMs:120,stopTimeoutMs:1000});
    const read = host.read(direct ? {originalPath:'C:/unit-test/document.docx'} : {});
    const failure = assert.rejects(read, direct ? /LOCAL_PYTHON_TIMEOUT/ : /LOCAL_SELECTION_TIMEOUT/);
    const {child} = await host.ready;
    await until(() => host.kills);
    child.emit('close', 1);
    await failure;
  });
}

test('selection already in the trace wins over an expired selection deadline on the same poll', {skip:!windows, timeout:5000}, async () => {
  const host = localReaderProcess({selectionTimeoutMs:1, readTimeoutMs:150, stopTimeoutMs:1000});
  const failure = assert.rejects(host.read({}), /REQUIREMENT_LOCAL_PYTHON_TIMEOUT/);
  const {child, tracePath} = await host.ready;
  await fs.writeFile(tracePath, traceLine('SELECTION_REJECTED').repeat(105) + traceLine('SELECTION_COMPLETE'));
  await until(() => host.kills);
  child.emit('close', 1);
  await failure;
});
async function temp(t) {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'local-python-reader-test-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  return directory;
}
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
async function until(check,timeout=5000) {
  const started=Date.now();
  while(Date.now()-started<timeout) {const value=await check();if(value)return value;await new Promise(resolve=>setTimeout(resolve,30));}
  assert.fail('expected child lifecycle event before deadline');
}
function invoke(request) {
  const child=spawn(helper,['read'],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  const complete=new Promise((resolve,reject)=>{
    const chunks=[];let total=0;
    child.on('error',reject);
    child.stdout.on('data',chunk=>{total+=chunk.length;assert.ok(total<32*1024*1024);chunks.push(chunk);});
    child.stderr.resume();
    child.on('close',code=>resolve({code,stdout:Buffer.concat(chunks).toString('utf8')}));
  });
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(request));
  return {child,complete};
}

test('native host reads Chinese/space DOCX and XLSX paths, preserves source and emits only metadata', {skip:!windows},async t=>{
  const directory=await temp(t),journal=new DiagnosticJournal({root:path.join(directory,'journal')});
  t.mock.method(diagnostics, 'record', journal.record.bind(journal));
  const docx=path.join(directory,'中文 需求 PRIVATE_NAME.docx'),source=docxFixture({images:[],rule:'PRIVATE_DOCUMENT_MARKER'});
  await fs.writeFile(docx,source);
  const actual=await readLocalPythonDocument({originalPath:docx,extensions:['.docx'],environment:{...process.env,PRIVATE_KEY:'PRIVATE_API_KEY_MARKER'}});
  assert.equal(actual.fileName,path.basename(docx));assert.deepEqual(actual.originalBody,source);assert.deepEqual(actual.readableBody,source);
  assert.equal(actual.reading.method,'python-local-path');assert.equal(actual.reading.original_preserved,true);
  assert.deepEqual(await fs.readFile(docx),source);
  const inspected=await inspectPythonDocument({kind:'PRD',fileName:actual.fileName,body:actual.readableBody});
  assert.equal(inspected.segments[0].text,'PRIVATE_DOCUMENT_MARKER');
  const xlsx=path.join(directory,'中文 电价.xlsx'),xlsxBody=await fs.readFile(new URL('./fixtures/m3a-excel-fidelity-boundary.xlsx',import.meta.url));
  await fs.writeFile(xlsx,xlsxBody);
  // Enterprise filters can give the native host encrypted original bytes and Python a readable ZIP.
  const rawHash=()=>execFileSync('certutil.exe',['-hashfile',xlsx,'SHA256'],{windowsHide:true}).toString().match(/[a-f0-9]{64}/i)[0].toLowerCase();
  const originalHash=rawHash();
  const sheet=await readLocalPythonDocument({originalPath:xlsx,extensions:['.xlsx']});
  assert.equal(createHash('sha256').update(sheet.originalBody).digest('hex'),originalHash);
  assert.equal(rawHash(),originalHash);
  assert.deepEqual(sheet.readableBody,xlsxBody);
  const events=(await journal.export()).events.filter(event=>event.component==='local-python');
  assert.ok(events.some(event=>event.event==='snapshot.captured'&&event.data.readable_container==='ZIP'));
  assert.ok(events.some(event=>event.data.phase==='PYTHON_PATH_READ'));
  const logs=JSON.stringify(events);
  for(const secret of [directory,'PRIVATE_NAME','PRIVATE_DOCUMENT_MARKER','PRIVATE_API_KEY_MARKER'])assert.ok(!logs.includes(secret));
});

test('capturing a local source preserves existing macro and archive safety checks', {skip:!windows},async t=>{
  const directory=await temp(t),originalPath=path.join(directory,'宏 需求.docx');
  await fs.writeFile(originalPath,docxFixture({images:[],extraEntries:[['word/vbaProject.bin','synthetic-macro']]}));
  const actual=await readLocalPythonDocument({originalPath});
  await assert.rejects(inspectPythonDocument({kind:'PRD',fileName:actual.fileName,body:actual.readableBody}),/REQUIREMENT_DOCX_MACRO_UNSUPPORTED/);
  await assert.rejects(readLocalPythonDocument({originalPath,extensions:['.xlsx']}),/REQUIREMENT_SOURCE_TYPE_UNSUPPORTED/);
  const large=path.join(directory,'超限.docx');await fs.writeFile(large,Buffer.alloc(10*1024*1024+1));
  await assert.rejects(readLocalPythonDocument({originalPath:large}),/REQUIREMENT_SOURCE_SIZE_INVALID/);
  const controller=new AbortController();controller.abort();
  await assert.rejects(readLocalPythonDocument({signal:controller.signal}),/REQUIREMENT_LOCAL_PICK_CANCELLED/);
});

test('timeout and cancellation reap the owned PowerShell/Python tree and leave unrelated processes running', {skip:!windows},async t=>{
  const directory=await temp(t),originalPath=path.join(directory,'卡住 原件.docx');
  await fs.writeFile(originalPath,'PRIVATE_SOURCE_UNCHANGED');
  const script=path.join(directory,'hanging.py');
  await fs.writeFile(script,"import subprocess,sys,time,os\nchild=subprocess.Popen([sys.executable,'-I','-B','-c','import time;time.sleep(60)'])\nopen(os.path.join(os.path.dirname(__file__),'grandchild.pid'),'w').write(str(child.pid))\ntime.sleep(60)\n");
  const unrelated=spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{windowsHide:true,stdio:'ignore'});
  t.after(()=>{try{unrelated.kill();}catch{}});
  for(const cancel of [false,true]) {
    const ownerPath=path.join(directory,cancel?'cancel-owner.json':'timeout-owner.json'),tracePath=path.join(directory,cancel?'cancel.ndjson':'timeout.ndjson');
    const request={originalPath,pythonPath:await resolveDocxPython(),scriptPath:script,ownerPath,tracePath,extensions:['.docx'],readTimeoutMs:cancel?30000:1600};
    const running=invoke(request);t.after(()=>{try{running.child.kill();}catch{}});
    const python=await until(()=>fs.readFile(ownerPath+'.python','utf8').then(JSON.parse).catch(()=>null));
    const shell=JSON.parse(await fs.readFile(ownerPath,'utf8'));
    const grandchild=await until(()=>fs.readFile(path.join(directory,'grandchild.pid'),'utf8').then(Number).catch(()=>null));
    assert.ok(alive(python.pid));assert.ok(alive(shell.pid));
    if(cancel)running.child.kill();
    const result=await running.complete;
    if(!cancel)assert.equal(JSON.parse(result.stdout).code,'REQUIREMENT_LOCAL_PYTHON_TIMEOUT');
    await until(()=>!alive(python.pid)&&!alive(shell.pid)&&!alive(grandchild));
    assert.ok(alive(unrelated.pid));assert.equal(await fs.readFile(originalPath,'utf8'),'PRIVATE_SOURCE_UNCHANGED');
    const trace=await fs.readFile(tracePath,'utf8');assert.match(trace,/PYTHON_PATH_READ/);assert.ok(!trace.includes(originalPath));assert.ok(!trace.includes('PRIVATE_SOURCE_UNCHANGED'));
    await fs.rm(path.join(directory,'grandchild.pid'),{force:true});
  }
});
