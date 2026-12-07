import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {docxFixture} from './fixtures/docx-image-fixture.mjs';
import {inspectDocumentWithOffice,normalizeOfficeResult,readWordDocument,importNativeOfficeDocument} from '../server/requirements/office-reader.mjs';
import {sha256} from '../server/requirements/documents.mjs';
import {RequirementsManager} from '../server/requirements/manager.mjs';
import {requirementsRoute} from '../server/requirements-routes.mjs';
import {configureDiagnostics} from '../server/diagnostics.mjs';
const protectedBytes=Buffer.alloc(1024,0x17);
const extracted=provider=>({status:'PARTIAL',provider,segments:[{kind:'paragraph',location:{paragraph:2},text:'合成需求：名称不能为空。'},{kind:'table_cell',location:{table:1,cell:2},text:'重复编号必须拒绝。'}]});
async function temporary(t) {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'ui-office-test-'));
  t.after(async()=>{assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('ui-office-test-'));await fs.rm(directory,{recursive:true,force:true});});
  return directory;
}
test('standard DOCX uses Python; unsafe or oversized input never opens Office',async()=>{
  const reader=()=>assert.fail('must not invoke Office');
  const source=await inspectDocumentWithOffice({kind:'PRD',fileName:'标准.docx',body:docxFixture({images:[]})},{reader});
  assert.equal(source.read_status,'READ');assert.equal(source.reading_method,'python-docx');
  await assert.rejects(inspectDocumentWithOffice({kind:'PRD',fileName:'../坏.docx',body:protectedBytes},{reader}),/SOURCE_NAME_INVALID/);
  await assert.rejects(inspectDocumentWithOffice({kind:'PRD',fileName:'大.docx',body:Buffer.alloc(10*1024*1024+1)},{reader}),/SOURCE_SIZE_INVALID/);
});
test('protected DOCX freezes original bytes and positioned Word/WPS text, with uncovered images explicit',async()=>{
  for(const provider of ['wps','microsoft-word']) {
    const source=await inspectDocumentWithOffice({kind:'PRD',fileName:'受保护.docx',body:protectedBytes},{reader:async()=>extracted(provider)});
    assert.equal(source.sha256,sha256(protectedBytes));assert.equal(source.bytes,protectedBytes.length);
    assert.equal(source.read_status,'PARTIAL');assert.equal(source.reading.provider,provider);
    assert.equal(source.sections.images,'UNANALYZED');assert.deepEqual(source.embedded_images,[]);
    assert.equal(source.segments[1].location.table,1);assert.equal(source.segments[0].quote_sha256,sha256(source.segments[0].text));
  }
});
test('empty, unbounded or fabricated Office outputs are rejected',()=>{
  const input={kind:'PRD',fileName:'a.docx',body:protectedBytes};
  assert.throws(()=>normalizeOfficeResult(input,{segments:[]}),/OFFICE_EMPTY/);
  assert.throws(()=>normalizeOfficeResult(input,{segments:[{kind:'paragraph',location:{paragraph:1},text:'a'.repeat(2_000_001)}]}),/OFFICE_LIMIT/);
  assert.throws(()=>normalizeOfficeResult(input,{segments:[{kind:'paragraph',location:{path:'untrusted'},text:'a'}]}),/OFFICE_OPEN_FAILED/);
});

test('blank Office paragraphs and table cells do not discard readable text or weaken location checks',()=>{
  const input={kind:'PRD',fileName:'空段落.docx',body:protectedBytes};
  const blank={kind:'paragraph',location:{paragraph:19},text:'\t\u00a0\ufeff\r\n'};
  for(const provider of ['wps','microsoft-word']) {
    const document=extracted(provider);
    document.segments.splice(1,0,blank,{kind:'table_cell',location:{table:1,cell:1},text:' \t '});
    const source=normalizeOfficeResult(input,document);
    assert.equal(source.read_status,'PARTIAL');assert.equal(source.segments.length,2);
    assert.deepEqual(source.segments.map(s=>s.segment_id),['segment-1','segment-2']);
    assert.equal(source.segments[1].location.cell,2);
    assert.equal(source.segments[0].text,document.segments[0].text);
    assert.equal(source.segments[0].quote_sha256,sha256(document.segments[0].text));
    assert.throws(()=>normalizeOfficeResult(input,{provider,segments:[blank]}),/OFFICE_EMPTY/);
    assert.throws(()=>normalizeOfficeResult(input,{provider,segments:[{...blank,location:{path:'untrusted'}}]}),/OFFICE_OPEN_FAILED/);
  }
});
test('assistant original-path reading keeps paths private, forwards provider and filters model credentials',async t=>{
  const directory=await temporary(t),file=path.join(directory,'原文件.docx');await fs.writeFile(file,protectedBytes);
  const calls=[];
  const source=await importNativeOfficeDocument({originalPath:file,provider:'wps',reader:options=>readWordDocument({...options,environment:{...process.env,DEEPSEEK_API_KEY:'SYNTHETIC_SECRET',OPENAI_API_KEY:'SYNTHETIC_SECRET'},run:async(command,args,options)=>{
    calls.push(args);assert.equal(options.env.DEEPSEEK_API_KEY,undefined);assert.equal(options.env.OPENAI_API_KEY,undefined);
    const snapshot=args[args.indexOf('--input')+1];assert.notEqual(snapshot,file);
    assert.deepEqual(await fs.readFile(snapshot),protectedBytes);
    assert.equal(options.windowsHide,true,'Office reading must stay in the background');
    return {stdout:JSON.stringify(extracted('wps')),stderr:''};
  }})});
  assert.equal(calls.length,1);assert.equal(calls[0][0],'read');assert.ok(!calls[0].includes(file));assert.ok(calls[0].includes('wps'));
  assert.equal(source.inspected.sha256,sha256(protectedBytes));assert.equal(source.fileName,'原文件.docx');
  assert.doesNotMatch(JSON.stringify(source.inspected),/ui-office-test-|SYNTHETIC_SECRET/);
});

test('Office safety refusal is preserved and cleanup still runs after worker timeout',async()=>{
  await assert.rejects(readWordDocument({body:protectedBytes,run:async()=>({stdout:JSON.stringify({status:'FAILED',code:'REQUIREMENT_OFFICE_SAFE_MODE_UNSUPPORTED',phase:'READONLY_SECURITY'})})}),/OFFICE_SAFE_MODE_UNSUPPORTED/);
  const calls=[];
  await assert.rejects(readWordDocument({body:protectedBytes,run:async(_command,args)=>{
    calls.push(args[0]);
    if(args[0]==='cleanup')return {stdout:''};
    await fs.writeFile(args[args.indexOf('--owner')+1],'[]');
    throw Object.assign(Error('synthetic timeout'),{killed:true});
  }}),/OFFICE_TIMEOUT/);
  assert.deepEqual(calls,['read','cleanup']);
});
test('invalid local paths and unsupported platform do not fabricate a source',async()=>{
  await assert.rejects(readWordDocument({body:protectedBytes,platform:'linux'}),/OFFICE_REQUIRED/);
  for(const originalPath of [undefined,'relative.docx','C:/secret.txt','https://host/secret.docx','\\\\server\\secret.docx'])await assert.rejects(importNativeOfficeDocument({originalPath}),/OFFICE_PATH_INVALID/);
});
test('historical local Office snapshots remain readable without an Office process or model',async t=>{
  const root=await temporary(t),fileName='需求.docx';
  const inspected=normalizeOfficeResult({kind:'PRD',fileName,body:protectedBytes},extracted('wps'));
  const manager=new RequirementsManager({root,projectStore:{getProject:async()=>({})},nativeDocumentReader:()=>assert.fail('historical source must not reopen Office')});
  await manager.init();
  const p='project-00000000-0000-4000-8000-000000000001';
  const source=await manager.store.createSource(p,{...inspected,snapshot_id:'source-00000000-0000-4000-8000-000000000001',project_id:p,model_analysis_status:'NOT_RUN',created_at:new Date().toISOString()},protectedBytes);
  assert.equal(source.model_analysis_status,'NOT_RUN');assert.equal(source.reading.provider,'wps');
  assert.deepEqual(await manager.store.getSourceBytes(p,source.snapshot_id),protectedBytes);
  assert.equal((await manager.listSources(p)).sources.length,1);
});
test('Office source endpoint refuses untrusted origin and caller-supplied filesystem paths',async()=>{
  const base={request:{method:'POST'},response:{},url:new URL('http://127.0.0.1:4322/api/case-library/projects/p/requirements/sources/office'),manager:{uploadOffice:()=>assert.fail('must not open picker')},sendJson:(_r,status)=>assert.equal(status,403),trustedMutation:()=>false};
  assert.equal(await requirementsRoute(base),true);
  await assert.rejects(requirementsRoute({...base,trustedMutation:()=>true,readJsonBody:async()=>({provider:'wps',path:'C:/private.docx'})}),/LOCAL_REQUEST_INVALID/);
});
test('shutdown aborts an outstanding local Python read before source persistence',async t=>{
  const root=await temporary(t);let opened;
  const started=new Promise(resolve=>opened=resolve);
  const manager=new RequirementsManager({root,projectStore:{getProject:async()=>({})},nativeDocumentReader:({signal})=>new Promise((resolve,reject)=>{opened();signal.addEventListener('abort',()=>reject(Error('REQUIREMENT_LOCAL_PICK_CANCELLED')),{once:true});})});
  await manager.init();const upload=manager.uploadLocal('project-00000000-0000-4000-8000-000000000001');const rejection=assert.rejects(upload,/LOCAL_PICK_CANCELLED/);
  await started;await manager.shutdown();await rejection;
});

function traceLine(event,phase,details={}) {
  return JSON.stringify({schema:'workbench/office-diagnostic-v1',event,phase,provider:'KWPS.Application',elapsed_ms:12,details})+'\n';
}
test('installed WPS without COM registration is distinguishable in exported failure diagnostics',async t=>{
  const root=await temporary(t),journal=configureDiagnostics({root,version:'office-test'});
  await assert.rejects(readWordDocument({body:protectedBytes,provider:'wps',run:async(_worker,args)=>{
    await fs.writeFile(args[args.indexOf('--diagnostics')+1],traceLine('registration.checked','APPLICATION_REGISTRATION',{progid:'KWPS.Application',registry_view:64,registration_status:'not_found',installation_status:'app_paths',server_exists:true}));
    return {stdout:JSON.stringify({status:'FAILED',code:'REQUIREMENT_OFFICE_REQUIRED',phase:'APPLICATION_REGISTRATION',checks:[{progid:'KWPS.Application',registry_view:64,status:'not_found'}],attempts:[]})};
  }}),/OFFICE_REQUIRED/);
  const events=(await journal.export()).events.filter(event=>event.component==='office');
  assert.equal(new Set(events.map(event=>event.data.read_id)).size,1);
  const registration=events.find(event=>event.event==='worker.trace').data;
  assert.equal(registration.phase,'APPLICATION_REGISTRATION');assert.equal(registration.details.installation_status,'app_paths');assert.equal(registration.details.registration_status,'not_found');
  assert.equal(events.find(event=>event.event==='read.rejected').data.code,'REQUIREMENT_OFFICE_REQUIRED');
  assert.ok(events.some(event=>event.event==='worker.integrity_checked'&&event.data.valid));
});

test('Python fallback and COM activation failure share one read id and retain HRESULT and candidate attempts',async t=>{
  const root=await temporary(t),journal=configureDiagnostics({root,version:'office-test'});
  await assert.rejects(inspectDocumentWithOffice({kind:'PRD',fileName:'客户原文.docx',body:protectedBytes},{pythonReader:async()=>{throw Error('REQUIREMENT_DOCX_INVALID_ZIP');},reader:options=>readWordDocument({...options,run:async(_worker,args)=>{
    await fs.writeFile(args[args.indexOf('--diagnostics')+1],traceLine('stage.failed','CREATE_INSTANCE',{error_type:'System.Runtime.InteropServices.COMException',hresult:-2147221164,hresult_hex:'0x80040154',error_summary:'COM_CLASS_NOT_REGISTERED'}));
    return {stdout:JSON.stringify({status:'FAILED',code:'REQUIREMENT_OFFICE_OPEN_FAILED',provider:'KWPS.Application',phase:'CREATE_INSTANCE',hresult:-2147221164,hresult_hex:'0x80040154',attempts:[{provider:'KWPS.Application',status:'FAILED',phase:'CREATE_INSTANCE',hresult_hex:'0x80040154'}],segments:[{text:'PRIVATE_DOCUMENT_TEXT'}]})};
  }})}),/OFFICE_OPEN_FAILED/);
  const bundle=await journal.export(),events=bundle.events.filter(event=>event.component==='office');
  const fallback=events.find(event=>event.event==='standard_parser.fallback').data,rejected=events.find(event=>event.event==='read.rejected').data;
  assert.equal(fallback.read_id,rejected.read_id);assert.equal(fallback.reason,'REQUIREMENT_DOCX_INVALID_ZIP');assert.equal(fallback.bytes,protectedBytes.length);assert.equal(fallback.sha256,sha256(protectedBytes));
  assert.equal(rejected.phase,'CREATE_INSTANCE');assert.equal(rejected.hresult_hex,'0x80040154');assert.equal(rejected.attempts[0].provider,'KWPS.Application');
  assert.ok(!JSON.stringify(bundle).includes('PRIVATE_DOCUMENT_TEXT'));assert.ok(!JSON.stringify(bundle).includes('客户原文'));
});

test('timeout retains the last worker stage and cleanup failure without command, paths, document output or secrets',async t=>{
  const root=await temporary(t),journal=configureDiagnostics({root,version:'office-test'}),privatePath='E:\\客户资料\\PRIVATE_SOURCE.docx';
  const environment=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toUpperCase()!=='PATH'));
  environment.Path=path.join(process.env.SystemRoot,'System32');environment.DEEPSEEK_API_KEY='SYNTHETIC_SECRET';
  await assert.rejects(readWordDocument({body:protectedBytes,environment,run:async(_worker,args,options)=>{
    assert.equal(options.env.DEEPSEEK_API_KEY,undefined);assert.equal(options.env.Path,undefined);assert.equal(options.env.PATH,environment.Path);
    if(args[0]==='cleanup')throw Object.assign(Error('PRIVATE_DOCUMENT_TEXT '+privatePath),{code:'EPERM',stderr:'SYNTHETIC_SECRET 0x80070005'});
    await fs.writeFile(args[args.indexOf('--owner')+1],'[]');
    await fs.writeFile(args[args.indexOf('--diagnostics')+1],traceLine('stage.started','OPEN_DOCUMENT',{read_only:true}));
    throw Object.assign(Error('Command failed: '+privatePath+' PRIVATE_DOCUMENT_TEXT SYNTHETIC_SECRET'),{code:'ETIMEDOUT',killed:true,signal:'SIGTERM',stdout:'PRIVATE_DOCUMENT_TEXT',stderr:'SYNTHETIC_SECRET '+privatePath+' 0x80070005'});
  }}),/OFFICE_TIMEOUT/);
  const bundle=await journal.export(),serialized=JSON.stringify(bundle),events=bundle.events.filter(event=>event.component==='office');
  const failure=events.find(event=>event.event==='worker.failed').data;
  assert.equal(failure.last_phase,'OPEN_DOCUMENT');assert.equal(failure.last_event,'stage.started');assert.equal(failure.killed,true);assert.equal(failure.signal,'SIGTERM');assert.deepEqual(failure.stderr_codes,['0x80070005']);
  assert.equal(events.find(event=>event.event==='cleanup.failed').data.code,'EPERM');
  assert.equal(events.find(event=>event.event==='read.finished').data.status,'FAILED');
  assert.ok(events.some(event=>event.event==='environment.checked'&&event.data.system_cmd_exists));
  for(const forbidden of ['SYNTHETIC_SECRET','PRIVATE_DOCUMENT_TEXT','PRIVATE_SOURCE','客户资料',privatePath])assert.ok(!serialized.includes(forbidden),forbidden);
});

test('an actual child-process timeout retains the last native stage and completes safe cleanup',async t=>{
  const root=await temporary(t),journal=configureDiagnostics({root,version:'office-timeout-test'}),execute=promisify(execFile);
  const timeoutMs=500,calls=[];let timedOut;
  const script=`const fs=require('node:fs');fs.writeFileSync(process.argv[1],${JSON.stringify(traceLine('stage.started','OPEN_DOCUMENT',{read_only:true}))});fs.writeFileSync(process.argv[2],'[]');process.stdout.write('PRIVATE_TIMEOUT_DOCUMENT_TEXT');process.stderr.write('SYNTHETIC_TIMEOUT_SECRET E:/private/PRIVATE_TIMEOUT_SOURCE.docx');setInterval(()=>{},1000);`;
  const started=Date.now();
  await assert.rejects(readWordDocument({body:protectedBytes,run:async(_worker,args,options)=>{
    calls.push(args[0]);
    if(args[0]==='cleanup'){assert.equal(options.timeout,6000);return {stdout:''};}
    assert.equal(options.timeout,90000,'production timeout remains unchanged');
    // A real child hangs after flushing its last stage. Only the test runner's
    // execFile budget is shortened; the product code handles the real kill.
    try {
      return await execute(process.execPath,['-e',script,'--',args[args.indexOf('--diagnostics')+1],args[args.indexOf('--owner')+1]],{...options,timeout:timeoutMs});
    }catch(error){timedOut=error;throw error;}
  }}),/OFFICE_TIMEOUT/);
  const elapsed=Date.now()-started;
  assert.equal(timedOut?.killed,true,'execFile must actually kill the timed-out child');
  assert.ok(elapsed>=timeoutMs&&elapsed<6000,`bounded elapsed: ${elapsed}ms`);
  assert.deepEqual(calls,['read','cleanup']);
  const bundle=await journal.export(),serialized=JSON.stringify(bundle),events=bundle.events.filter(event=>event.component==='office');
  const failure=events.find(event=>event.event==='worker.failed').data;
  assert.equal(failure.last_phase,'OPEN_DOCUMENT');assert.equal(failure.last_event,'stage.started');assert.equal(failure.killed,true);
  assert.ok(failure.elapsed_ms>=timeoutMs);assert.ok(failure.stdout_bytes>0);assert.ok(failure.stderr_bytes>0);
  assert.ok(events.some(event=>event.event==='cleanup.finished'&&event.data.status==='SUCCEEDED'));
  assert.ok(events.some(event=>event.event==='worker.trace'&&event.data.phase==='OPEN_DOCUMENT'));
  for(const forbidden of ['PRIVATE_TIMEOUT_DOCUMENT_TEXT','SYNTHETIC_TIMEOUT_SECRET','PRIVATE_TIMEOUT_SOURCE','E:/private/'])assert.ok(!serialized.includes(forbidden),forbidden);
  t.diagnostic(JSON.stringify({timeout_ms:timeoutMs,elapsed_ms:elapsed,killed:failure.killed,last_phase:failure.last_phase,cleanup:'SUCCEEDED'}));
});

test('Office 读取的同一行单元格共用一段可引用正文', () => {
  const input={fileName:'table.docx',body:protectedBytes};
  const segments=['编号','预期','下一行'].map((text,i)=>({kind:'table_cell',location:{table:1,row:i<2?1:2,cell:i+1},text}));
  const source=normalizeOfficeResult(input,{provider:'wps',segments});
  assert.deepEqual(source.segments.map(s=>[s.location.row,s.text]),[[1,'编号 | 预期'],[2,'下一行']]);
  assert.equal(source.segments[0].quote_sha256,sha256('编号 | 预期'));
});
