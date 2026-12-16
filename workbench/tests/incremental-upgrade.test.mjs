import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {upgradeInstallation,rollbackInstallation,resolveInstallation} from '../scripts/incremental-upgrade.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const encode=v=>Buffer.from(JSON.stringify(v,null,2)+'\n');
const nativeId='workspace-native-assistant-v1',officeId='office-docx-read-v1';
const stabilityId='workspace-stability-v2';
const uxId='workspace-stability-v3';
const packagerUrl=new URL('../scripts/package-workspace-upgrade.py',import.meta.url);
const nativePackage='workbench/native/node_modules/@deepseek-ai/dsh/package.json';
const nativeBin='workbench/native/node_modules/@deepseek-ai/dsh/lib/bin.js';
const nativeVersion='0.1.1-native.20261118.assistant-transfer';
const updates='workbench/.local/updates';
async function write(root,name,value) {const file=path.join(root,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,value);}
async function fixture(t,{inno=false,native=false,version=native?nativeVersion:'0.1.0-native.20261026.1',extraFiles={}}={}) {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'ui-upgrade-test-')),outer=path.join(temp,'旧版 中文目录'),root=inno?path.join(outer,'program'):outer,bundle=path.join(temp,'功能包');
  t.after(async()=>{assert.equal(path.dirname(temp),path.resolve(os.tmpdir()));assert.ok(path.basename(temp).startsWith('ui-upgrade-test-'));await fs.rm(temp,{recursive:true,force:true});});
  const before=Buffer.from('const value = "old version";\n');
  const after=Buffer.from(native?`const field = '$';\nconst tokens = ["$'", "$&", "$$"];\n`:'const value = "new office feature";\n');
  const module='workbench/server/requirements/manager.mjs';
  const newModule=native?'workbench/server/requirements/workspace-store.mjs':'workbench/server/requirements/office-reader.mjs';
  const payloads={[newModule]:Buffer.from('new local reader')};
  if(native)payloads['workbench/web-v2/workspace-sync.js']=Buffer.from('new workspace sync');
  const files={
    'package.json':encode({name:'deepseek-ui-test-agent'}),
    'runtime/node/node.exe':Buffer.from('existing runtime sentinel'),
    'runtime/browsers/old-browser.bin':Buffer.from('existing browser sentinel'),
    'node_modules/old-dependency/package.json':encode({name:'old dependency'}),
    'workbench/release.json':encode({schema:'workbench/release-v1',version,status:'PENDING_ACCEPTANCE'}),[module]:before,
    ...extraFiles,
  };
  if(native) {
    files[nativePackage]=encode({name:'@deepseek-ai/dsh',version:'0.2.0-rc.2'});
    files[nativeBin]=Buffer.from('existing native DSH sentinel');
  }
  for(const [name,data] of Object.entries(files))await write(root,name,data);
  const manifest={schema:'workbench/portable-package-v1',platform:'win32-x64',release:JSON.parse(files['workbench/release.json']),files:Object.entries(files).map(([name,data])=>({path:name,bytes:data.length,sha256:sha(data)}))};
  await write(root,'portable-manifest.json',encode(manifest));
  const originals=new Map([...Object.entries(files),['portable-manifest.json',encode(manifest)]]);
  const userData={'workbench/.local/fresh25-b/project.json':'existing project','workbench/scripts/start-workbench.local.json':'existing settings','workbench/.local/credentials.dpapi':'encrypted credential sentinel'};
  for(const [name,data] of Object.entries(userData))await write(root,name,data);
  const definition={schema:'workbench/incremental-upgrade-v1',id:native?nativeId:officeId,requirement:native?'REQ-0042 + REQ-0043':'REQ-0001/v15',
    payload:Object.entries(payloads).map(([name,data])=>({path:name,bytes:data.length,sha256:sha(data)})),
    edits:[{path:module,variants:[{before_sha256:sha(before),after_sha256:sha(after),changes:[{before:before.toString(),after:after.toString()}]}]}]};
  await write(bundle,'upgrade.json',encode(definition));
  for(const [name,data] of Object.entries(payloads))await write(bundle,'payload/'+name,data);
  const options={selected:outer,bundle,portCheck:async()=>{}};
  return {root,outer,bundle,options,module,newModule,definition,originals,userData,after,payloads};
}
async function untouched(f) {for(const [name,data] of Object.entries(f.userData))assert.equal(await fs.readFile(path.join(f.root,name),'utf8'),data);for(const name of ['runtime/node/node.exe','runtime/browsers/old-browser.bin','node_modules/old-dependency/package.json'])assert.deepEqual(await fs.readFile(path.join(f.root,name)),f.originals.get(name));}
test('old portable/Inno directory resolves; dry-run changes no bytes or user state',async t=>{
  const f=await fixture(t,{inno:true});assert.equal((await resolveInstallation(f.outer)).root,f.root);
  assert.equal((await upgradeInstallation({...f.options,checkOnly:true})).status,'READY_TO_UPGRADE');
  for(const [name,data] of f.originals)assert.deepEqual(await fs.readFile(path.join(f.root,name)),data);
  await assert.rejects(fs.stat(path.join(f.root,'workbench/.local/updates')),/ENOENT/);await untouched(f);
});
test('upgrade and repeat preserve environment/data and update the exact integrity records',async t=>{
  const f=await fixture(t);const result=await upgradeInstallation(f.options);assert.equal(result.status,'UPGRADED');
  assert.equal((await upgradeInstallation(f.options)).status,'ALREADY_CURRENT');
  const manifest=JSON.parse(await fs.readFile(path.join(f.root,'portable-manifest.json'),'utf8'));
  for(const name of [f.module,f.newModule,'workbench/release.json']){const data=await fs.readFile(path.join(f.root,name)),row=manifest.files.find(x=>x.path===name);assert.equal(row.sha256,sha(data));assert.equal(row.bytes,data.length);}
  assert.match(manifest.release.version,/\+office-read\.1$/);await untouched(f);
});
test('explicit rollback restores all original program bytes and preserves user/environment sentinels',async t=>{
  const f=await fixture(t);await upgradeInstallation(f.options);
  assert.equal((await rollbackInstallation(f.options)).status,'ROLLED_BACK');
  for(const [name,data] of f.originals)assert.deepEqual(await fs.readFile(path.join(f.root,name)),data);
  await assert.rejects(fs.stat(path.join(f.root,f.newModule)),/ENOENT/);await untouched(f);
});
test('injected mid-update failure automatically restores only files actually changed',async t=>{
  const f=await fixture(t);await assert.rejects(upgradeInstallation({...f.options,afterWrite:async()=>{throw Error('INJECTED_WRITE_FAILURE');}}),/INJECTED_WRITE_FAILURE/);
  for(const [name,data] of f.originals)assert.deepEqual(await fs.readFile(path.join(f.root,name)),data);
  await assert.rejects(fs.stat(path.join(f.root,f.newModule)),/ENOENT/);await untouched(f);
});
test('running workbench and unknown source versions are refused before any update',async t=>{
  const f=await fixture(t);
  await assert.rejects(upgradeInstallation({...f.options,portCheck:async()=>{throw Error('UPGRADE_WORKBENCH_RUNNING');}}),/WORKBENCH_RUNNING/);
  await write(f.root,f.module,'unrecognized manual edit');await assert.rejects(upgradeInstallation(f.options),/VERSION_NOT_SUPPORTED/);
  await assert.rejects(fs.stat(path.join(f.root,'workbench/.local/updates')),/ENOENT/);await untouched(f);
});
test('modified patch payload and path traversal cannot write program or user files',async t=>{
  const f=await fixture(t);await write(f.bundle,'payload/'+f.newModule,'tampered');await assert.rejects(upgradeInstallation(f.options),/PAYLOAD_CHANGED/);
  f.definition.payload[0].path='../outside';await write(f.bundle,'upgrade.json',encode(f.definition));await assert.rejects(upgradeInstallation(f.options),/BUNDLE_INVALID/);
  for(const [name,data] of f.originals)assert.deepEqual(await fs.readFile(path.join(f.root,name)),data);await untouched(f);
});
test('rollback refuses later manual edits and does not overwrite them',async t=>{
  const f=await fixture(t);await upgradeInstallation(f.options);await write(f.root,f.module,'later manual change');
  await assert.rejects(rollbackInstallation(f.options),/CHANGED_AFTER_INSTALL/);
  assert.equal(await fs.readFile(path.join(f.root,f.module),'utf8'),'later manual change');await untouched(f);
});

async function verifyManifest(f) {
  const manifest=JSON.parse(await fs.readFile(path.join(f.root,'portable-manifest.json'),'utf8'));
  for(const {path:name,bytes,sha256} of manifest.files) {
    const data=await fs.readFile(path.join(f.root,name));
    assert.equal(data.length,bytes,name);
    assert.equal(sha(data),sha256,name);
  }
  assert.deepEqual(manifest.release,JSON.parse(await fs.readFile(path.join(f.root,'workbench/release.json'),'utf8')));
  return manifest;
}
async function assertRestored(f) {
  await verifyManifest(f);
  for(const [name,data] of f.originals)assert.deepEqual(await fs.readFile(path.join(f.root,name)),data,name);
  for(const name of Object.keys(f.payloads))await assert.rejects(fs.lstat(path.join(f.root,name)),{code:'ENOENT'});
  await untouched(f);
}
test('native workspace check, upgrade, repeat and ID-filtered rollback preserve portable integrity',async t=>{
  const f=await fixture(t,{inno:true,native:true});
  const version=nativeVersion+'+native-ca.1';
  assert.deepEqual(await upgradeInstallation({...f.options,checkOnly:true}),
    {status:'READY_TO_UPGRADE',base_version:nativeVersion,version,files:5});
  await assertRestored(f);
  const result=await upgradeInstallation({...f.options,afterWrite:async name=>{
    if(name!==f.newModule)return;
    const lock=JSON.parse(await fs.readFile(path.join(f.root,updates,'incremental-update.lock'),'utf8'));
    assert.equal(lock.pid,process.pid);
    assert.equal(lock.id,nativeId);
    assert.equal(new Date(lock.started_at).toISOString(),lock.started_at);
  }});
  assert.equal(result.status,'UPGRADED');
  assert.equal(result.version,version);
  const manifest=await verifyManifest(f);
  assert.equal(manifest.release.version,version);
  assert.equal(manifest.updates.at(-1).id,nativeId);
  for(const name of Object.keys(f.payloads))assert.ok(manifest.files.some(row=>row.path===name));
  await untouched(f);
  assert.deepEqual(await upgradeInstallation(f.options),{status:'ALREADY_CURRENT',version,files:0});
  await assert.rejects(rollbackInstallation({...f.options,id:officeId}),{message:'UPGRADE_NO_BACKUP'});
  assert.deepEqual(await rollbackInstallation({...f.options,id:nativeId}),{status:'ROLLED_BACK',files:5});
  await assertRestored(f);
});
test('native text replacements retain literal dollar expressions and exact SHA-256',async t=>{
  const f=await fixture(t,{native:true});
  await upgradeInstallation(f.options);
  const data=await fs.readFile(path.join(f.root,f.module));
  assert.deepEqual(data,f.after);
  assert.equal(sha(data),f.definition.edits[0].variants[0].after_sha256);
});
test('PREPARED recovery clears stale locks, validates every file and restores only applied bytes',async t=>{
  const f=await fixture(t,{native:true});
  const {backup}=await upgradeInstallation(f.options);
  const journalFile=path.join(f.root,backup,'journal.json');
  const journal=JSON.parse(await fs.readFile(journalFile,'utf8'));
  journal.status='PREPARED';
  for(const record of journal.files)record.applied=false;
  await fs.writeFile(journalFile,encode(journal));
  // The interruption happened after the payloads and edited module were
  // written, and before the two metadata files were replaced.
  for(const name of ['workbench/release.json','portable-manifest.json'])await write(f.root,name,f.originals.get(name));
  const nativeLock=path.join(updates,'incremental-update.lock'),legacyLock=path.join(updates,'office-update.lock');
  const pid=123456;
  await write(f.root,nativeLock,encode({pid,id:nativeId,started_at:new Date().toISOString()}));
  await write(f.root,legacyLock,'');
  const options={...f.options,isAlive:async value=>{assert.equal(value,pid);return false;}};
  await assert.rejects(rollbackInstallation({...options,portCheck:async()=>{throw Error('UPGRADE_WORKBENCH_RUNNING');}}),{message:'UPGRADE_WORKBENCH_RUNNING'});
  assert.ok(await fs.stat(path.join(f.root,nativeLock)));
  await write(f.root,legacyLock,encode({pid:process.pid,id:officeId}));
  await assert.rejects(rollbackInstallation(f.options),{message:'UPGRADE_IN_PROGRESS'});
  await write(f.root,legacyLock,'');
  await write(f.root,f.module,'externally modified');
  await assert.rejects(rollbackInstallation(options),{message:'UPGRADE_CHANGED_AFTER_INSTALL'});
  assert.deepEqual(await fs.readFile(path.join(f.root,f.newModule)),f.payloads[f.newModule]);
  assert.equal(await fs.readFile(path.join(f.root,f.module),'utf8'),'externally modified');
  assert.equal(JSON.parse(await fs.readFile(journalFile,'utf8')).status,'PREPARED');
  await write(f.root,f.module,f.after);
  await write(f.root,'portable-manifest.json','externally modified manifest');
  await assert.rejects(rollbackInstallation(options),{message:'UPGRADE_CHANGED_AFTER_INSTALL'});
  await write(f.root,'portable-manifest.json',f.originals.get('portable-manifest.json'));
  const releaseBackup=path.join(backup,'files','workbench/release.json');
  await write(f.root,releaseBackup,'corrupt backup for an unchanged file');
  await assert.rejects(rollbackInstallation(options),{message:'UPGRADE_BACKUP_INVALID'});
  assert.deepEqual(await fs.readFile(path.join(f.root,f.module)),f.after);
  await write(f.root,releaseBackup,f.originals.get('workbench/release.json'));
  assert.deepEqual(await rollbackInstallation(options),{status:'ROLLED_BACK',files:5});
  assert.equal(JSON.parse(await fs.readFile(journalFile,'utf8')).status,'ROLLED_BACK');
  assert.deepEqual((await fs.readdir(path.dirname(journalFile))).sort(),['files','journal.json']);
  for(const lock of [nativeLock,legacyLock])await assert.rejects(fs.lstat(path.join(f.root,lock)),{code:'ENOENT'});
  await assertRestored(f);
});
test('native upgrade rejects missing or incompatible DSH 0.2.0-rc.2 before writing',async t=>{
  const f=await fixture(t,{native:true});
  const expected={message:'UPGRADE_NATIVE_DSH_MISSING'};
  await fs.unlink(path.join(f.root,nativePackage));
  await assert.rejects(upgradeInstallation({...f.options,checkOnly:true}),expected);
  await write(f.root,nativePackage,encode({name:'@deepseek-ai/dsh',version:'0.1.6-alpha.2'}));
  await assert.rejects(upgradeInstallation(f.options),expected);
  await write(f.root,nativePackage,f.originals.get(nativePackage));
  await fs.unlink(path.join(f.root,nativeBin));
  await assert.rejects(upgradeInstallation(f.options),expected);
  await fs.mkdir(path.join(f.root,nativeBin));
  await assert.rejects(upgradeInstallation(f.options),expected);
  await assert.rejects(fs.lstat(path.join(f.root,updates)),{code:'ENOENT'});
});
test('native release version matches the service identity pattern at the 80-character limit',async t=>{
  const suffix='+native-ca.1';
  const f=await fixture(t,{native:true,version:'A'.repeat(80-suffix.length)});
  const result=await upgradeInstallation(f.options);
  assert.equal(result.version.length,80);
  assert.match(result.version,/^[0-9A-Za-z][0-9A-Za-z.+-]{0,79}$/);
  assert.equal((await verifyManifest(f)).release.version,result.version);
  for(const version of ['A'.repeat(81-suffix.length),'0.1 invalid']) {
    const invalid=await fixture(t,{native:true,version});
    await assert.rejects(upgradeInstallation(invalid.options),{message:'UPGRADE_VERSION_INVALID'});
    await assertRestored(invalid);
  }
});
test('native upgrade uses its exact allowlist instead of accepting extra requirements files',async t=>{
  const f=await fixture(t,{native:true});
  f.definition.payload[0].path='workbench/server/requirements/unlisted.mjs';
  await write(f.bundle,'upgrade.json',encode(f.definition));
  await assert.rejects(upgradeInstallation(f.options),{message:'UPGRADE_BUNDLE_INVALID'});
  await assertRestored(f);
});

test('manual rollback journals before restoring and resumes the newest interrupted transaction',async t=>{
  const f=await fixture(t,{native:true}),{backup}=await upgradeInstallation(f.options);
  const directory=path.join(f.root,backup),journalFile=path.join(directory,'journal.json');
  const older=path.join(path.dirname(directory),'0000-older');
  await fs.cp(directory,older,{recursive:true});
  const rename=fs.rename;
  let restores=0;
  const interrupted=t.mock.method(fs,'rename',async(from,to)=>{
    if(path.basename(from).startsWith('.program-')){
      assert.equal(JSON.parse(await fs.readFile(journalFile)).status,'ROLLING_BACK');
      if(++restores===2)throw Error('interrupted');
    }
    return rename(from,to);
  });
  await assert.rejects(rollbackInstallation(f.options),/interrupted/);
  interrupted.mock.restore();
  const journal=JSON.parse(await fs.readFile(journalFile));
  assert.equal(journal.status,'ROLLING_BACK');
  await fs.unlink(path.join(f.root,f.newModule));
  const original=await fs.readFile(path.join(f.root,f.module));
  for(const status of ['ROLLING_BACK','ROLLBACK_FAILED']){
    journal.status=status;await fs.writeFile(journalFile,encode(journal));
    await write(f.root,f.module,'third-party edit');
    await assert.rejects(rollbackInstallation(f.options),/UPGRADE_CHANGED_AFTER_INSTALL/);
    assert.deepEqual(await fs.readFile(journalFile),encode(journal));
    await write(f.root,f.module,original);
  }
  await rollbackInstallation(f.options);
  assert.equal(JSON.parse(await fs.readFile(path.join(older,'journal.json'))).status,'COMMITTED');
  await assertRestored(f);
});

async function writeStabilityBundle(f,payloads,edits) {
  f.payloads=payloads;
  const definition={
    schema:'workbench/incremental-upgrade-v1',id:stabilityId,requirement:'REQ-0042 + REQ-0043 + REQ-0044',
    payload:Object.entries(payloads).map(([name,data])=>({path:name,bytes:data.length,sha256:sha(data)})),
    edits:edits.map(({name,data,preimages})=>({path:name,variants:preimages.map(before=>({
      before_sha256:before===null?null:sha(before),after_sha256:sha(data),bytes:data.length,payload:true,
    }))})),
  };
  await write(f.bundle,'upgrade.json',encode(definition));
  for(const [name,data] of Object.entries(payloads))await write(f.bundle,'payload/'+name,data);
  for(const {name,data} of edits)await write(f.bundle,'payload/'+name,data);
}

const ownedProcess='workbench/server/windows/owned-process.exe';
const localReader='workbench/server/requirements/local-python-reader.exe';
const oldReaderBytes=Buffer.from([0x4d,0x5a,0x00,0x0d,0x0a,0xff]);
const newReaderBytes=Buffer.from([0x4d,0x5a,0x0d,0x0a,0x80,0x00]);
const ownedProcessBytes=Buffer.from([0x4d,0x5a,0x00,0x80,0x0d,0x0a,0xff]);

test('stability installs and replaces exact binary bytes and rolls back both operations',async t=>{
  const f=await fixture(t,{native:true,extraFiles:{[localReader]:oldReaderBytes}});
  await writeStabilityBundle(f,{[ownedProcess]:ownedProcessBytes},[{name:localReader,data:newReaderBytes,preimages:[oldReaderBytes]}]);
  await assert.rejects(upgradeInstallation({...f.options,afterWrite:async name=>{
    if(name===localReader)throw Error('INJECTED_BINARY_WRITE_FAILURE');
  }}),/INJECTED_BINARY_WRITE_FAILURE/);
  await assertRestored(f);

  const version=nativeVersion+'+stability.2';
  const result=await upgradeInstallation(f.options);
  assert.equal(result.status,'UPGRADED');
  assert.equal(result.version,version);
  assert.equal(result.files,4);
  const manifest=await verifyManifest(f);
  for(const [name,data] of [[ownedProcess,ownedProcessBytes],[localReader,newReaderBytes]]) {
    assert.deepEqual(await fs.readFile(path.join(f.root,name)),data);
    assert.deepEqual(manifest.files.find(row=>row.path===name),{path:name,bytes:data.length,sha256:sha(data)});
  }
  assert.deepEqual(await upgradeInstallation(f.options),{status:'ALREADY_CURRENT',version,files:0});
  assert.deepEqual(await rollbackInstallation({...f.options,id:stabilityId}),{status:'ROLLED_BACK',files:4});
  await assertRestored(f);
});

test('one stability bundle upgrades and restores both baselines without rewriting identical files',async t=>{
  const workspaceStore='workbench/server/requirements/workspace-store.mjs',stylesheet='workbench/web-v2/requirements.css';
  const oldStore=Buffer.from('native assistant workspace store\n'),newStore=Buffer.from('stability workspace store\n');
  const oldStyles=Buffer.from('/* original */\n'),newStyles=Buffer.from('/* native assistant and stability */\n');
  const clean=await fixture(t,{native:true,extraFiles:{[stylesheet]:oldStyles}});
  const patchedVersion=nativeVersion+'+native-ca.1';
  const patched=await fixture(t,{native:true,version:patchedVersion,extraFiles:{[workspaceStore]:oldStore,[stylesheet]:newStyles}});
  await writeStabilityBundle(clean,{},[
    {name:workspaceStore,data:newStore,preimages:[null,oldStore]},
    {name:stylesheet,data:newStyles,preimages:[oldStyles,newStyles]},
  ]);
  patched.payloads={};

  for(const [f,baseVersion,fileCount] of [[clean,nativeVersion,4],[patched,patchedVersion,3]]) {
    const options={...f.options,bundle:clean.bundle},version=baseVersion+'+stability.2';
    assert.deepEqual(await upgradeInstallation({...options,checkOnly:true}),{status:'READY_TO_UPGRADE',base_version:baseVersion,version,files:fileCount});
    const result=await upgradeInstallation(options);
    assert.equal(result.status,'UPGRADED');
    assert.equal(result.files,fileCount);
    assert.deepEqual(await fs.readFile(path.join(f.root,workspaceStore)),newStore);
    assert.deepEqual(await fs.readFile(path.join(f.root,stylesheet)),newStyles);
    const manifest=await verifyManifest(f);
    assert.ok(manifest.updates.at(-1).files.some(row=>row.path===stylesheet && row.sha256===sha(newStyles)));
    const journal=JSON.parse(await fs.readFile(path.join(f.root,result.backup,'journal.json')));
    assert.equal(journal.files.some(row=>row.path===stylesheet),f===clean);
    assert.deepEqual(await upgradeInstallation(options),{status:'ALREADY_CURRENT',version,files:0});
    if(f===patched) {
      await write(f.root,stylesheet,oldStyles);
      await assert.rejects(upgradeInstallation(options),{message:'UPGRADE_CHANGED_AFTER_INSTALL'});
      await write(f.root,stylesheet,newStyles);
    }
    assert.deepEqual(await rollbackInstallation({...options,id:stabilityId}),{status:'ROLLED_BACK',files:fileCount});
    await assertRestored(f);
  }
  await assert.rejects(fs.lstat(path.join(clean.root,workspaceStore)),{code:'ENOENT'});
});

test('stability rejects a tampered replacement binary before writing any files',async t=>{
  const f=await fixture(t,{native:true,extraFiles:{[localReader]:oldReaderBytes}});
  await writeStabilityBundle(f,{[ownedProcess]:ownedProcessBytes},[{name:localReader,data:newReaderBytes,preimages:[oldReaderBytes]}]);
  const tampered=Buffer.from(newReaderBytes);
  tampered[2]^=1;
  await write(f.bundle,'payload/'+localReader,tampered);
  await assert.rejects(upgradeInstallation(f.options),{message:'UPGRADE_PAYLOAD_CHANGED'});
  await assert.rejects(fs.lstat(path.join(f.root,updates)),{code:'ENOENT'});
  await assertRestored(f);
});

const uxMetadata=['workbench/release.json','portable-manifest.json'];
const quotedPaths=source=>Array.from(source.matchAll(/'([^']+)'/g),match=>match[1]);
async function readPackagerPaths() {
  const source=await fs.readFile(packagerUrl,'utf8');
  return ['PAYLOAD','EDITS'].map(name=>quotedPaths(source.match(new RegExp(`^${name} = \\(([^)]+)\\)`,'m'))[1]));
}

test('workspace-stability-v3 packager and updater allowlist cover the same 105 runtime files',async ()=>{
  const [payload,edits]=await readPackagerPaths();
  assert.deepEqual(payload,['workbench/web-v2/error-messages.js']);
  assert.equal(edits.length,104);
  assert.deepEqual(edits,[...edits].sort());
  const runtime=[...payload,...edits];
  assert.equal(new Set(runtime).size,105);
  const source=await fs.readFile(new URL('../scripts/incremental-upgrade.mjs',import.meta.url),'utf8');
  const allowlist=quotedPaths(source.match(/^const uxPaths=new Set\(\[([^\]]+)\]\);/m)[1]);
  assert.deepEqual(allowlist.sort(),[...runtime,...uxMetadata].sort());
});

test('one workspace-stability-v3 package checks, upgrades, repeats and rolls back all three baselines',async t=>{
  const [payload,edits]=await readPackagerPaths();
  const runtime=[...payload,...edits];
  const nativeSuffix='+native-ca.1';
  const versions=[nativeVersion,nativeVersion+nativeSuffix,nativeVersion+nativeSuffix+'+stability.2'];
  const installedBinary=await fs.readFile(new URL('../../'+ownedProcess,import.meta.url));
  const workspaceStore='workbench/server/requirements/workspace-store.mjs';
  const baselines=[];
  for(const [index,version] of versions.entries()) {
    const extraFiles=Object.fromEntries(edits.map(name=>[name,Buffer.from(`${version}: ${name}\n`)]));
    if(index===0)delete extraFiles[workspaceStore];
    if(index<2)delete extraFiles[ownedProcess];
    else extraFiles[ownedProcess]=installedBinary;
    const f=await fixture(t,{native:true,inno:index===0,version,extraFiles});
    f.payloads=Object.fromEntries(runtime.filter(name=>!f.originals.has(name)).map(name=>[name,null]));
    baselines.push(f);
  }

  const bundle=path.join(path.dirname(baselines[0].outer),'ux-bundle');
  const zip=bundle+'.zip';
  const run=promisify(execFile);
  const {stdout}=await run('python',[fileURLToPath(packagerUrl),...baselines.flatMap(f=>['--baseline',f.root]),'--output',zip]);
  const packed=JSON.parse(stdout);
  assert.deepEqual(packed.base_versions,versions);
  assert.equal(packed.payload_files,1);
  assert.equal(packed.edited_program_files,104);
  await run('python',['-m','zipfile','-e',zip,bundle]);
  const definition=JSON.parse(await fs.readFile(path.join(bundle,'upgrade.json'),'utf8'));
  assert.equal(definition.id,uxId);
  const preimages=name=>definition.edits.find(row=>row.path===name).variants.map(row=>row.before_sha256);
  assert.deepEqual(preimages(ownedProcess),[null,sha(installedBinary)]);
  assert.deepEqual(preimages(localReader),baselines.map(f=>sha(f.originals.get(localReader))));

  for(const [index,f] of baselines.entries()) {
    const baseVersion=versions[index],version=baseVersion+'+ux.3';
    await t.test(baseVersion,async ()=>{
      const options={...f.options,bundle};
      const files=runtime.length+uxMetadata.length-(index===2?1:0);
      if(index===0) {
        await fs.unlink(path.join(f.root,nativeBin));
        await assert.rejects(upgradeInstallation({...options,checkOnly:true}),{message:'UPGRADE_NATIVE_DSH_MISSING'});
        await write(f.root,nativeBin,f.originals.get(nativeBin));
      }
      if(index===2)assert.equal(version.length,69);
      assert.deepEqual(await upgradeInstallation({...options,checkOnly:true}),{status:'READY_TO_UPGRADE',base_version:baseVersion,version,files});
      await assertRestored(f);
      await assert.rejects(fs.lstat(path.join(f.root,updates)),{code:'ENOENT'});

      const result=await upgradeInstallation(options);
      assert.deepEqual([result.status,result.version,result.files],['UPGRADED',version,files]);
      const manifest=await verifyManifest(f);
      assert.equal(manifest.release.version,version);
      assert.equal(manifest.updates.at(-1).id,uxId);
      assert.deepEqual(manifest.updates.at(-1).files.map(row=>row.path).sort(),[...runtime,'workbench/release.json'].sort());
      await untouched(f);
      assert.deepEqual(await upgradeInstallation(options),{status:'ALREADY_CURRENT',version,files:0});
      assert.deepEqual(await rollbackInstallation({...options,id:uxId}),{status:'ROLLED_BACK',files});
      await assertRestored(f);
    });
  }
});

const batchRecoveryId='native-batch-recovery-v1';
const batchPayload=[
  'workbench/server/native-dsh/batch-scheduler.mjs',
  'workbench/server/native-dsh/summary.mjs',
];
const batchEdits=[
  'workbench/server/app.mjs',
  'workbench/server/native-dsh/client.mjs',
  'workbench/server/native-dsh/completion.mjs',
  'workbench/server/native-dsh/console.mjs',
  'workbench/server/native-dsh/executor.mjs',
  'workbench/server/native-dsh/log-safety.mjs',
  'workbench/server/native-dsh/manager.mjs',
  'workbench/server/native-dsh/report-records.mjs',
  'workbench/server/native-dsh/reporter.mjs',
  'workbench/server/native-dsh/routes.mjs',
  'workbench/server/report-snapshots.mjs',
  'workbench/web-v2/batch-view.js',
  'workbench/web-v2/error-messages.js',
  'workbench/web-v2/native-console-view.js',
  'workbench/web-v2/native-dsh.js',
  'workbench/web-v2/project-test-progress.js',
  'workbench/web-v2/test-history.js',
  'workbench/web-v2/test-progress.css',
  'workbench/web-v2/test-progress.js',
  'workbench/web-v2/theme-apple.css',
];

test('Native DSH batch recovery packages, checks, installs and rolls back exact CRLF baselines',async t=>{
  const current='0.2.0-native.20261214.3',legacy='0.2.0-native.20261214';
  const missingEdit='workbench/web-v2/error-messages.js';
  const runtime=[...batchPayload,...batchEdits];
  const files=runtime.length+2;
  const baselines=[];
  for(const version of [current,legacy]) {
    const extraFiles=Object.fromEntries(batchEdits.map(name=>[name,Buffer.from(`/* ${version}: ${name} */\r\n/* preimage */\r\n`)]));
    if(version===legacy) {
      delete extraFiles[missingEdit];
      extraFiles['runtime/node/node.exe']=Buffer.from('legacy runtime sentinel');
    }
    const f=await fixture(t,{native:true,inno:version===current,version,extraFiles});
    f.payloads=Object.fromEntries(runtime.filter(name=>!f.originals.has(name)).map(name=>[name,null]));
    baselines.push(f);
  }

  const temp=path.dirname(baselines[0].outer),zip=path.join(temp,'batch-recovery.zip');
  const packager=fileURLToPath(new URL('../scripts/package-batch-recovery-upgrade.py',import.meta.url));
  const run=promisify(execFile);
  const bootstrap='升级测试工作台.exe',instructions='升级说明.md';
  const bootstrapBytes=Buffer.from([0x4d,0x5a,0xff]);
  await write(temp,'bootstrap.exe',bootstrapBytes);
  // Run the bundle's CLI without depending on the live workbench port.
  const closedPort=`data:text/javascript,${encodeURIComponent(`
    import net from 'node:net';
    net.connect = () => {
      const socket = new net.Socket();
      queueMicrotask(() => socket.emit('error', {code: 'ECONNREFUSED'}));
      return socket;
    };
  `)}`;

  for(const [index,baseVersion] of [current,legacy].entries()) {
    await t.test(baseVersion,async ()=>{
      const f=baselines[index],targets=baselines.slice(0,index+1),bundle=path.join(temp,baseVersion);
      const args=[packager,...targets.flatMap(target=>['--baseline',target.root]),'--output',zip];
      if(index)args.push('--bootstrap',path.join(temp,'bootstrap.exe'),'--overwrite');
      const {stdout}=await run('python',args);
      const packed=JSON.parse(stdout);
      assert.deepEqual(packed.base_versions,[current,legacy].slice(0,index+1));
      await run('python',['-m','zipfile','-e',zip,bundle]);
      const entries=await fs.readdir(bundle,{recursive:true,withFileTypes:true});
      const names=entries.filter(entry=>entry.isFile()).map(entry=>path.relative(bundle,path.join(entry.parentPath,entry.name)).split(path.sep).join('/'));
      const expected=['upgrade.json','upgrade.mjs',instructions,...runtime.map(name=>'payload/'+name)];
      if(index)expected.push(bootstrap);
      assert.deepEqual(names.sort(),expected.sort());
      if(index)assert.deepEqual(await fs.readFile(path.join(bundle,bootstrap)),bootstrapBytes);
      assert.deepEqual(await fs.readFile(path.join(bundle,instructions)),await fs.readFile(new URL('../docs/native-batch-recovery-upgrade.md',import.meta.url)));

      const {payload,edits,...metadata}=JSON.parse(await fs.readFile(path.join(bundle,'upgrade.json'),'utf8'));
      assert.deepEqual(metadata,{
        schema:'workbench/incremental-upgrade-v1',id:batchRecoveryId,
        title:'测试进度展示、大批量恢复与诊断日志增量更新',requirement:'REQ-0048',environment_included:false,
        node_sha256:targets.map(target=>sha(target.originals.get('runtime/node/node.exe'))),
      });
      assert.deepEqual(payload.map(row=>row.path),batchPayload);
      assert.deepEqual(edits.map(row=>row.path),batchEdits);
      for(const {path:name,variants} of edits) {
        assert.deepEqual(variants.map(row=>row.before_sha256),targets.map(target=>{
          const before=target.originals.get(name);
          return before?sha(before):null;
        }));
      }

      const script=path.join(bundle,'upgrade.mjs');
      const updater=await import(pathToFileURL(script).href);
      const options={...f.options,bundle},version=baseVersion+'+batch-fix.1';
      if(!index) {
        await fs.unlink(path.join(f.root,nativeBin));
        await assert.rejects(updater.upgradeInstallation({...options,checkOnly:true}),{message:'UPGRADE_NATIVE_DSH_MISSING'});
        await write(f.root,nativeBin,f.originals.get(nativeBin));
      }
      const check=await run(process.execPath,['--import',closedPort,script,'--target',f.outer,'--bundle',bundle,'--check-only']);
      assert.deepEqual(JSON.parse(check.stdout),{status:'READY_TO_UPGRADE',base_version:baseVersion,version,files});
      await assertRestored(f);
      await assert.rejects(fs.lstat(path.join(f.root,updates)),{code:'ENOENT'});

      const result=await updater.upgradeInstallation(options);
      assert.deepEqual([result.status,result.version,result.files],['UPGRADED',version,files]);
      const manifest=await verifyManifest(f);
      assert.equal(manifest.release.version,version);
      assert.deepEqual(manifest.release.incremental_update,{id:batchRecoveryId,base_version:baseVersion,requirement:'REQ-0048'});
      assert.deepEqual(manifest.updates.at(-1),{id:batchRecoveryId,base_version:baseVersion,files:[...runtime,'workbench/release.json'].map(name=>({
        path:name,sha256:manifest.files.find(row=>row.path===name).sha256,
      }))});
      for(const name of runtime) {
        const originalSource=await fs.readFile(new URL('../../'+name,import.meta.url));
        assert.deepEqual(await fs.readFile(path.join(bundle,'payload',name)),originalSource,name);
        assert.deepEqual(await fs.readFile(path.join(f.root,name)),originalSource,name);
      }
      await untouched(f);
      assert.deepEqual(await updater.upgradeInstallation(options),{status:'ALREADY_CURRENT',version,files:0});
      assert.deepEqual(await updater.rollbackInstallation({...options,id:batchRecoveryId}),{status:'ROLLED_BACK',files});
      await assertRestored(f);
    });
  }
});
