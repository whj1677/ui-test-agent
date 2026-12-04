import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fixture, until } from './fixtures/workspace-backend.mjs';
import { localReaderProcess } from './fixtures/local-reader-process.mjs';
import { CaseLibraryManager } from '../server/cases/manager.mjs';
import { readPythonDocxSegments } from '../server/requirements/python-docx-reader.mjs';
import { newSourceId } from '../server/requirements/store.mjs';
import { sha256 } from '../server/requirements/documents.mjs';
import { docxFixture } from './fixtures/docx-image-fixture.mjs';

const base='/requirements/local-reads';
const start=(f,request_id='local-request',extra={})=>f.request('POST',base,{epoch:1,request_id,...extra});
const current=async f=>(await f.request('GET',base+'/current')).data;
const cancel=(f,id)=>f.request('POST',base+'/'+id+'/cancel',{epoch:1});
const idle=f=>until(()=>!f.manager.documentReads);
function selectedDocument(){
  const body=docxFixture(), snapshot={bytes:body.length,sha256:sha256(body)};
  return {fileName:'private.docx',originalBody:body,readableBody:body,
    reading:{method:'python-local-path',original_snapshot:snapshot,readable_snapshot:snapshot,original_preserved:true}};
}

test('202 is independent of the picker, retries are idempotent, ownership and counters cover every import path',async t=>{
  let stop,trace,calls=0;
  const f=await fixture(t,{nativeDocumentReader:options=>{
    calls++;trace=options.onTrace;
    return new Promise((resolve,reject)=>{stop=()=>reject(Error('REQUIREMENT_LOCAL_PICK_CANCELLED'));
      options.signal.addEventListener('abort',stop,{once:true});});
  }});
  const other=(await f.projectStore.createProject({name:'Other'})).project_id;
  const first=await start(f), read=first.data.read;
  assert.equal(first.status,202);
  assert.equal(read.phase,'WAITING_SELECTION');
  assert.equal(first.data.reader_owner,'THIS_PROJECT');
  assert.equal('committing' in read,false);
  assert.equal((await start(f)).data.read.read_id,read.read_id);
  assert.equal(calls,1);
  assert.equal(f.manager.documentReads,1);
  assert.deepEqual(await start(f,'local-request',{kind:'MRD'}),{status:409,data:{error:'REQUIREMENT_LOCAL_READ_CONFLICT'}});
  assert.deepEqual(await start(f,'other-request'),{status:409,data:{error:'REQUIREMENT_LOCAL_READER_BUSY',reader_owner:'THIS_PROJECT',read_id:read.read_id}});
  await trace({phase:'SELECTION_COMPLETE'});
  assert.equal((await current(f)).read.phase,'READING');
  assert.deepEqual((await f.request('GET',base+'/current',{}, {},other)).data,{read:null,reader_owner:'OTHER_PROJECT'});
  assert.deepEqual(await f.request('POST',base,{epoch:1,request_id:'foreign-request'}, {},other),
    {status:409,data:{error:'REQUIREMENT_LOCAL_READER_BUSY',reader_owner:'OTHER_PROJECT'}});
  assert.equal((await f.request('POST',base+'/'+read.read_id+'/cancel',{epoch:1},{},other)).status,404);
  assert.equal((await f.request('POST',base+'/'+read.read_id+'/cancel',{epoch:2})).data.current_epoch,1);
  assert.equal((await f.request('POST','/workspace/reset',{...await f.version(),confirm:true})).data.blocking_task,read.read_id);
  for(const name of ['office','local']){
    const busy=await f.request('POST','/requirements/sources/'+name,{});
    assert.equal(busy.data.read_id,read.read_id);
  }
  stop(); await idle(f);
  assert.equal((await current(f)).read.phase,'CANCELLED');
  let rejectImport;
  const cases=new CaseLibraryManager(f.projectStore,{localReader:()=>new Promise((_,reject)=>{rejectImport=reject;})});
  const imported=cases.uploadLocal();
  await until(()=>rejectImport);
  assert.deepEqual(await start(f,'new-request'),{status:409,data:{error:'REQUIREMENT_LOCAL_READER_BUSY',reader_owner:'CASE_IMPORT'}});
  rejectImport(Error('REQUIREMENT_LOCAL_PICK_CANCELLED'));
  await assert.rejects(imported,/PICK_CANCELLED/);
  const sync=f.manager.uploadLocal(f.id);
  await until(()=>f.manager.documentReads===1);
  assert.equal((await current(f)).reader_owner,'THIS_PROJECT');
  assert.equal((await start(f,'another')).status,409);
  stop(); await assert.rejects(sync,/PICK_CANCELLED/);
  assert.equal((await start(f,'from-web',{filePath:'C:/private.docx'})).status,400);
});

test('cancel waits for the parser close event and temporary directory cleanup before the next acquisition',async t=>{
  const killed=Promise.withResolvers(),cleanup=Promise.withResolvers();
  let child,dir;
  const f=await fixture(t,{nativeDocumentReader:async({signal,onTrace})=>{
    dir=await fs.mkdtemp(path.join(os.tmpdir(),'workspace-child-'));
    try {
      await onTrace({phase:'SELECTION_COMPLETE'});
      return await readPythonDocxSegments(Buffer.from('synthetic'),{signal,pythonPath:'synthetic',spawnImpl:()=>{
        child=new EventEmitter();child.stdout=new PassThrough();child.stdin=new PassThrough();
        child.kill=()=>{killed.resolve();return true;};return child;
      }});
    } finally { await cleanup.promise;await fs.rm(dir,{recursive:true,force:true}); }
  }});
  const {read}= (await start(f)).data;
  await until(()=>child);
  let settled=false;
  const cancelling=cancel(f,read.read_id).then(result=>{settled=true;return result;});
  await killed.promise;
  assert.equal((await current(f)).read.phase,'CANCELLING');
  assert.equal((await start(f,'blocked')).status,409);
  child.emit('close',null);
  assert.ok((await fs.stat(dir)).isDirectory());
  assert.equal(settled,false);
  assert.equal(f.manager.documentReads,1);
  cleanup.resolve();
  const result=await cancelling;
  assert.equal(result.status,200);
  assert.equal(result.data.read.phase,'CANCELLED');
  await assert.rejects(fs.stat(dir),{code:'ENOENT'});
  assert.equal((await current(f)).reader_owner,'FREE');
  f.manager.nativeDocumentReader=async()=>{throw Error('XLSX_READ_CANCELLED');};
  assert.equal((await start(f,'immediate-next')).status,202);
  await idle(f);
  assert.equal((await current(f)).read.phase,'CANCELLED');
});

test('successful commit replaces selection, wins a racing cancel, and survives a late request retry',async t=>{
  const picked=Promise.withResolvers();
  const f=await fixture(t,{nativeDocumentReader:()=>picked.promise});
  const source=selectedDocument();
  const original=await f.manager.upload(f.id,{kind:'PRD',fileName:source.fileName,body:source.readableBody});
  await f.patch({selected_source_ids:[original.snapshot_id]});
  const options={replacesSourceId:original.snapshot_id};
  const {read}=(await start(f,'first',options)).data;
  const saving=Promise.withResolvers(), proceed=Promise.withResolvers();
  const create=f.manager.store.createSource.bind(f.manager.store);
  f.manager.store.createSource=async(...args)=>{saving.resolve();await proceed.promise;return create(...args);};
  picked.resolve(source);
  await saving.promise;
  assert.equal((await f.ws.persisted(f.id)).local_read.committing,true);
  const response=cancel(f,read.read_id);
  proceed.resolve();
  assert.equal((await response).data.read.phase,'COMPLETED');
  await idle(f);
  const workspace=await f.workspace();
  assert.deepEqual(workspace.selected_source_ids,[read.source_id]);
  assert.equal(workspace.local_read.file_name,'private.docx');
  assert.equal('committing' in workspace.local_read,false);
  assert.equal((await cancel(f,read.read_id)).data.read.phase,'COMPLETED');
  f.manager.nativeDocumentReader=async()=>{throw Error('REQUIREMENT_LOCAL_PICK_CANCELLED');};
  await start(f,'second');await idle(f);
  assert.equal((await start(f,'first',options)).data.read.read_id,read.read_id);
  assert.equal((await f.manager.listSources(f.id)).sources.length,2);
});

test('an epoch change during reading keeps the source without attaching it to the replacement workspace',async t=>{
  const gate=Promise.withResolvers();
  const f=await fixture(t,{nativeDocumentReader:()=>gate.promise});
  const {read}=(await start(f)).data;
  // Public reset refuses an active read. Simulate the persisted epoch boundary directly.
  await f.ws.mutate(f.id,w=>{w.epoch++;w.local_read=null;});
  gate.resolve(selectedDocument());
  await idle(f);
  assert.equal((await f.manager.getSource(f.id,read.source_id)).file_name,'private.docx');
  assert.deepEqual((await f.workspace()).selected_source_ids,[]);
  assert.equal((await f.workspace()).local_read,null);
});

test('a real native path read survives its caller and attaches the parsed Word snapshot', {skip:process.platform!=='win32'}, async t=>{
  const f=await fixture(t);
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'workspace-native-path-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const filePath=path.join(directory,'Source document.docx');
  await fs.writeFile(filePath,docxFixture({images:[],rule:'Only this project receives the document.'}));
  const accepted=await f.manager.startLocalRead(f.id,{epoch:1,request_id:'native-path',filePath});
  assert.equal(accepted.read.phase,'READING');
  await idle(f);
  const {read,reader_owner}=await current(f);
  assert.equal(read.phase,'COMPLETED');
  assert.equal(reader_owner,'FREE');
  assert.deepEqual((await f.workspace()).selected_source_ids,[read.source_id]);
  const source=await f.manager.getSource(f.id,read.source_id);
  assert.equal(source.segments[0].text,'Only this project receives the document.');
});

test('reader failures remain visible and shutdown drains the next background picker',async t=>{
  const f=await fixture(t,{nativeDocumentReader:async()=>{throw Error('REQUIREMENT_SOURCE_INTEGRITY_FAILED');}});
  await start(f); await idle(f);
  assert.equal((await current(f)).read.phase,'FAILED');
  assert.equal((await current(f)).read.error,'REQUIREMENT_SOURCE_INTEGRITY_FAILED');
  f.manager.nativeDocumentReader=({signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(Error('REQUIREMENT_LOCAL_PICK_CANCELLED')),{once:true});
  });
  await start(f,'next');
  await f.manager.shutdown();
  assert.equal(f.manager.documentReads,0);
  assert.equal((await current(f)).read.phase,'CANCELLED');
  assert.equal((await current(f)).reader_owner,'FREE');
});

test('init reconciles only complete committed snapshots and does not attach across epochs',async t=>{
  const f=await fixture(t), landed=await f.upload();
  const seed=async(phase,committing,source_id,epoch=1)=>{
    await f.ws.mutate(f.id,w=>{
      w.selected_source_ids=[];
      w.local_read={read_id:'read-fixture',request_id:'restart',epoch,phase,source_id,committing,
        file_name:null,error:null,started_at:'before',updated_at:'before',finished_at:null};
    });
    await f.manager.init();
    const before=await f.workspace();
    await f.manager.init();
    assert.deepEqual(await f.workspace(),before);
    return before;
  };
  for(const phase of ['WAITING_SELECTION','READING','CANCELLING','STOP_UNCONFIRMED']){
    const state=await seed(phase,false,landed.snapshot_id);
    assert.equal(state.local_read.phase,'INTERRUPTED');
    assert.deepEqual(state.selected_source_ids,[]);
  }
  assert.equal((await seed('READING',true,newSourceId())).local_read.phase,'INTERRUPTED');
  const same=await seed('READING',true,landed.snapshot_id);
  assert.equal(same.local_read.phase,'COMPLETED');
  assert.deepEqual(same.selected_source_ids,[landed.snapshot_id]);
  const stale=await seed('READING',true,landed.snapshot_id,0);
  assert.equal(stale.local_read.phase,'COMPLETED');
  assert.deepEqual(stale.selected_source_ids,[]);
  await fs.rm(path.join(f.manager.store.sourceRoot(f.id,landed.snapshot_id),'original.bin'));
  assert.equal((await seed('READING',true,landed.snapshot_id)).local_read.phase,'INTERRUPTED');
});

for (const mode of ['cancel', 'selection timeout', 'read timeout']) {
  test('unconfirmed ' + mode + ' holds both import paths until close and a terminal workspace write', {skip:process.platform !== 'win32'}, async t => {
    const host = localReaderProcess({selectionTimeoutMs:mode === 'selection timeout' ? 10 : 300000,readTimeoutMs:100});
    const f = await fixture(t, {nativeDocumentReader:host.read});
    const {read} = await f.manager.startLocalRead(f.id, {epoch:1,request_id:'late-close',
      ...(mode === 'read timeout' ? {filePath:'C:/fixture/source.docx'} : {})});
    const {child, tracePath} = await host.ready;
    try {
      if (mode === 'cancel') {
        const response = await cancel(f, read.read_id);
        assert.equal(response.status, 200);
        assert.equal(response.data.read.phase, 'STOP_UNCONFIRMED');
      }
      await until(async () => (await current(f)).read.phase === 'STOP_UNCONFIRMED');
      assert.equal((await cancel(f, read.read_id)).data.read.phase, 'STOP_UNCONFIRMED');
      assert.equal((await current(f)).reader_owner, 'THIS_PROJECT');
      assert.equal(f.manager.documentReads, 1);
      assert.equal((await start(f,'blocked')).status, 409);
      assert.equal((await f.request('POST','/workspace/reset',{...await f.version(),confirm:true})).data.blocking_task, read.read_id);
      await assert.rejects(new CaseLibraryManager(f.projectStore).uploadLocal(), /READER_BUSY/);
      assert.ok((await fs.stat(path.dirname(tracePath))).isDirectory());
      await until(() => host.kills >= 2);
    } finally { child.emit('close', 1); }
    await idle(f);
    const terminal = await current(f);
    assert.equal(terminal.reader_owner, 'FREE');
    assert.equal(terminal.read.phase, mode === 'cancel' ? 'CANCELLED' : 'FAILED');
    assert.equal(terminal.read.error, mode === 'cancel' ? null : 'REQUIREMENT_LOCAL_' + (mode === 'read timeout' ? 'PYTHON' : 'SELECTION') + '_TIMEOUT');
    await assert.rejects(fs.stat(path.dirname(tracePath)), {code:'ENOENT'});
    assert.equal(host.cleanups, 0);
  });
}

test('close racing the STOP_UNCONFIRMED write releases only after the final workspace commit', {skip:process.platform !== 'win32'}, async t => {
  const host = localReaderProcess({selectionTimeoutMs:5}), f = await fixture(t, {nativeDocumentReader:host.read});
  const writing = Promise.withResolvers(), proceed = Promise.withResolvers();
  const mutate = f.ws.mutate.bind(f.ws);
  t.mock.method(f.ws, 'mutate', (project, change, afterWrite) => mutate(project, async workspace => {
    const result = await change(workspace);
    if (workspace.local_read?.phase === 'STOP_UNCONFIRMED') { writing.resolve(); await proceed.promise; }
    return result;
  }, afterWrite));
  await start(f);
  const {child, tracePath} = await host.ready;
  await writing.promise;
  child.emit('close', 1);
  try {
    await until(async () => !(await fs.stat(path.dirname(tracePath)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    })));
    assert.equal(f.manager.documentReads, 1);
    await assert.rejects(new CaseLibraryManager(f.projectStore).uploadLocal(), /READER_BUSY/);
  } finally { proceed.resolve(); }
  await idle(f);
  const {read, reader_owner} = await current(f);
  assert.equal(read.phase, 'FAILED');
  assert.equal(read.error, 'REQUIREMENT_LOCAL_SELECTION_TIMEOUT');
  assert.equal(reader_owner, 'FREE');
});
