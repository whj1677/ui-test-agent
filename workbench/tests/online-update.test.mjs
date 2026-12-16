import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import {Readable} from 'node:stream';
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import http from 'node:http';
import net from 'node:net';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs/promises';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createWorkbenchServer} from '../server/app.mjs';
import {createUpdateManager, createUpdateProbe} from '../server/update-manager.mjs';
import {verifyPortable} from '../scripts/verify-portable.mjs';
import {prepareLaunch} from '../scripts/native-entry.mjs';
import {NATIVE_PLAYWRIGHT_VERSION, prepareNativeWorkspaceRuntime} from '../server/native-dsh/workspace-runtime.mjs';

const exec = promisify(execFile);
const repo = fileURLToPath(new URL('../../',import.meta.url));
const hub = path.resolve(repo,'../agent-release-hub');
const updater = path.join(hub,'updater/dist/WorkbenchUpdater.exe');
const identity = {service_instance_id:'same-process', data_root_sha256:'a'.repeat(64)};
const release = {version:'1.0.0', build_number:10, runtime_compat:'ui-test-agent-win-x64-v1'};
const read = async file => JSON.parse(await fs.readFile(file,'utf8'));
const hash = value => createHash('sha256').update(value).digest('hex');
async function temporary(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'online-update-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  return dir;
}
async function put(file, data) {
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,data);
}

// Exercise the real router in memory. No second workbench listener or data root.
function request(server,url,method='GET',headers={},body={}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  Object.assign(req,{url,method,headers:{host:'127.0.0.1:4322',origin:'http://127.0.0.1:4322','content-type':'application/json',...headers}});
  return new Promise(resolve => {
    const res = new EventEmitter();
    res.writeHead = (status,headers) => {res.status=status; res.headers=headers;};
    res.end = bytes => {
      res.emit('finish');
      resolve({status:res.status,headers:res.headers,body:res.headers['content-type'].includes('json') ? JSON.parse(bytes) : String(bytes)});
    };
    server.emit('request',req,res);
  });
}

function mockHubRequests(t,handle) {
  return t.mock.method(http,'request',(url,options,onResponse)=>{
    assert.equal(url.pathname,'/api/apps/ui-test-agent/latest');
    const req=new EventEmitter();
    req.end=()=>handle({
      reply(statusCode,value) {
        const response=Readable.from([JSON.stringify(value ?? null)]);
        response.statusCode=statusCode;
        onResponse(response);
      },
      disconnect() { req.emit('error',Error('socket hang up')); },
    });
    return req;
  });
}

async function packageFixture(dir) {
  const source = `
import json, sys, runpy, zipfile, os
from pathlib import Path
root, hub = map(Path, sys.argv[1:])
sys.path.insert(0, str(hub / 'publisher'))
import manifest as shared
p = runpy.run_path('workbench/scripts/package-portable.py')
stage = root / 'program'
files = p['SOURCE'].collect()
for name in ['workbench/server/app.mjs','workbench/server/update-manager.mjs','workbench/web-v2/update.js',
             'workbench/web-v2/update.css','workbench/web-v2/index.html','workbench/scripts/native-entry.mjs']:
    assert name in files and p['classify_layer'](name) == 'app', name
runtime = ['runtime/node/node.exe','runtime/node/LICENSE','vendor/sample.mjs','workbench/vendor/test.js',
           'custom/读取.DLL','native/addon.node','reader.pyd','install.whl','local.build.json',
           'node_modules/a.js','workbench/node_modules/b.js','workbench/native/node_modules/c.js','harness-probe/node_modules/d.js',
           'workbench/server/requirements/local-python-reader.exe','workbench/server/requirements/local-python-reader.build.json']
runtime += ['runtime/python/'+n for n in ['python.exe','python314.dll','python3.dll','python314.zip','python314._pth',
            'LICENSE.txt','pyexpat.pyd','_elementtree.pyd','vcruntime140.dll','vcruntime140_1.dll',
            'wheels/openpyxl-3.1.5-py2.py3-none-any.whl','wheels/et_xmlfile-2.0.0-py3-none-any.whl','wheels/defusedxml-0.7.1-py2.py3-none-any.whl']]
app = ['workbench/server/index.mjs','workbench/server/licensing/deployment-policy.mjs','workbench/server/workbench-window.mjs',
       'workbench/web-v2/premium-workbench.css','workbench/web-v2/local-document.js','workbench/web-v2/update.js','workbench/web-v2/update.css']
app += ['workbench/server/requirements/'+n for n in ['python-docx-reader.py','python-docx-reader.mjs','python-xlsx-reader.py',
        'python-xlsx-reader.mjs','local-python-reader.mjs','python-local-snapshot.py']]
content = {n:n.encode() for n in runtime+app}
content['runtime/node/node.exe'] = os.urandom(1024*1024)
content[p['RELEASE']] = files[p['RELEASE']]
records = [p['file_record'](n, v) for n,v in content.items()]
assert {f['path'] for f in records if f['layer']=='runtime'} == set(runtime)
digest = p['compute_runtime_hash'](list(reversed(records)))
assert digest == shared.compute_runtime_hash(p['RUNTIME_COMPAT'],[f for f in records if f['layer']=='runtime'])
def build(number):
    release = p['prepare_release'](content, digest, '1.0.' + str(number-10), number)
    assert release['native_dsh'] and release['schema']=='workbench/release-v1'
    for n,v in content.items():
        file = stage/n
        file.parent.mkdir(parents=True,exist_ok=True)
        file.write_bytes(v)
    manifest = dict(schema='workbench/portable-package-v1', platform='win32-x64', runtime_hash=digest,
                    runtime_compat=p['RUNTIME_COMPAT'],files=[p['file_record'](n,v) for n,v in sorted(content.items())])
    (stage/p['MANIFEST']).write_bytes(p['json_bytes'](manifest))
    assert shared.verify_manifest(stage)==manifest
    return manifest
old = build(10)
content[app[0]]=b'updated business code'
target = build(11)
assert digest == p['compute_runtime_hash'](target['files'])
zip_path = root/'app-layer.zip'
p['write_app_layer'](stage, zip_path, target, hub/'updater/dist/WorkbenchUpdater.exe')
assert zip_path.stat().st_size < 128*1024
with zipfile.ZipFile(zip_path) as z:
    assert set(z.namelist()) == set(app) | {p['RELEASE'],p['MANIFEST'],'updater/WorkbenchUpdater.exe','updater/updater.json'}
    assert json.loads(z.read(p['MANIFEST'])) == target
    assert json.loads(z.read('updater/updater.json'))['sha256'] == p['digest'](z.read('updater/WorkbenchUpdater.exe'))
    assert z.read(app[0])==content[app[0]]
(root/'old.json').write_bytes(p['json_bytes'](old))
`;
  await exec('python',['-B','-X','utf8','-c',source,dir,hub],{cwd:repo,windowsHide:true});
  return path.join(dir,'program');
}

test('#10 layered ZIP agrees with publisher, updated app passes strong installed verification',async t => {
  const root = await packageFixture(await temporary(t));
  const manifest = await read(path.join(root,'portable-manifest.json'));
  const next = await read(path.join(root,'workbench/release.json'));
  assert.equal(next.build_number,11);
  assert.equal(next.runtime_hash,manifest.runtime_hash);
  assert.equal((await verifyPortable(root,{installed:true})).files,manifest.files.length);
  await fs.appendFile(path.join(root,'workbench/server/index.mjs'),'modified');
  await assert.rejects(verifyPortable(root,{installed:true}),/PORTABLE_FILE_CHANGED/);
});

test('#11 launcher, supervisor and IPC child exit naturally after a slow apply-update drain',async t => {
  const dir = await temporary(t);
  const moduleURL = name => JSON.stringify(new URL(name,import.meta.url).href);
  await put(path.join(dir,'launch.mjs'),`
    import {launchSupervisor} from ${moduleURL('../scripts/native-entry.mjs')};
    process.exitCode=await launchSupervisor({runtime:{root:process.cwd(),node:process.execPath},
      env:{...process.env,LOCALAPPDATA:process.cwd()}},true);
  `);
  await put(path.join(dir,'workbench/server/owned-supervisor.mjs'),`
    import {supervise} from ${moduleURL('../server/owned-supervisor.mjs')};
    import {fork} from 'node:child_process';
    import assert from 'node:assert/strict';
    assert.equal(Number(process.env.WORKBENCH_LAUNCHER_PID),process.ppid);
    let forks=0;
    process.exitCode=await supervise({childPath:'server/child.mjs',shutdownMs:5,spawn(...args){
      assert.equal(++forks,1);
      const child=fork(...args);
      child.kill=signal=>{console.log('kill',signal);};
      return child;
    }});
    console.log('supervisor',process.exitCode,forks);
  `);
  await put(path.join(dir,'workbench/server/child.mjs'),`
    import assert from 'node:assert/strict';
    import {createServiceRestart} from ${moduleURL('../server/service-restart.mjs')};
    import {setTimeout as delay} from 'node:timers/promises';
    assert.equal(process.env.WORKBENCH_UPDATE_PROBE,'1');
    assert.equal(Number(process.env.WORKBENCH_SUPERVISOR_PID),process.ppid);
    const state={accepting:true};
    let writes=1;
    const restart=createServiceRestart({serviceState:state,serviceIdentity:{service_instance_id:'fixture'},
      inFlightMutations:()=>writes,onDrain:async()=>{await delay(160);console.log('drained');return {closed:true};}});
    restart.markReady();
    process.on('message',async m=>{
      if(m.type!=='supervisor-hello')return;
      const apply=()=>restart.request('fixture',{mode:'apply-update'});
      assert.equal((await apply()).error,'WORKBENCH_BUSY');
      assert.equal(state.accepting,true);
      writes=0;
      const result=apply();
      assert.equal(state.accepting,false);
      (await result).beginDrain();
    });
  `);
  const {stdout} = await exec(process.execPath,['launch.mjs'],{cwd:dir,env:{...process.env,LOCALAPPDATA:dir},windowsHide:true,timeout:12000});
  assert.match(stdout,/drained\s+supervisor 0 1/);
  assert.doesNotMatch(stdout,/kill|restart_failed/);
});

const probeEnv = {AGENT_UPDATE_PROBE_TOKEN:'one-time',AGENT_UPDATE_WATCH_PID:String(process.pid)};
const token = {'x-update-probe-token':'one-time',origin:undefined,'content-type':undefined};
test('#12 probe blocks all other routes and commits in place exactly once with a native token',async () => {
  let commits=0,writes=0;
  const updateProbe = createUpdateProbe({env:probeEnv,onCommit:()=>commits++,onShutdown:assert.fail});
  const server = createWorkbenchServer({updateProbe,release,serviceIdentity:identity,caseManager:{createProject:async()=>({id:++writes})}});
  const health = async () => (await request(server,'/api/health')).body;
  const before = await health();
  assert.deepEqual(before.release,{version:release.version,build_number:10});
  assert.equal(before.service_identity.data_root_sha256,identity.data_root_sha256);
  assert.equal(before.update_probe,true);
  assert.equal(before.accepting,false);
  const write = () => request(server,'/api/case-library/projects','POST');
  assert.equal((await write()).status,503);
  assert.equal((await request(server,'/api/diagnostics')).status,503);
  assert.equal((await request(server,'/workspace/')).status,503);
  for (const action of ['commit','probe-shutdown']) {
    assert.equal((await request(server,'/api/update/'+action,'POST',{'x-update-probe-token':'wrong'})).status,403);
  }
  assert.equal(commits+writes,0);
  const commit = () => request(server,'/api/update/commit','POST',token);
  assert.equal((await commit()).status,200);
  assert.equal((await commit()).status,403);
  const after = await health();
  assert.equal(after.update_probe,false);
  assert.equal(after.accepting,true);
  assert.equal(after.service_identity.service_instance_id,before.service_identity.service_instance_id);
  assert.equal((await write()).status,201);
  assert.deepEqual([commits,writes],[1,1]);
});

test('#12 authenticated shutdown and lost updater both terminate an uncommitted probe',async () => {
  let stops=0;
  const probe = env => createUpdateProbe({env,onShutdown:()=>stops++,onCommit:assert.fail,pollMs:10});
  const server = createWorkbenchServer({updateProbe:probe(probeEnv)});
  assert.equal((await request(server,'/api/update/probe-shutdown','POST',token)).status,200);
  assert.equal(stops,1);
  const child = spawn(process.execPath,['-e','process.exit(0)'],{windowsHide:true});
  const pending = probe({...probeEnv,AGENT_UPDATE_WATCH_PID:String(child.pid)});
  await once(child,'exit');
  for (let i=0;i<100 && pending.active;i++) await delay(10);
  assert.equal(stops,2);
});

test('#13 source and unmanaged installs cannot trigger updates, assets are explicitly served',async t => {
  const root = path.join(await temporary(t),'program');
  const gate = (entry,managed,updaterExe) => createUpdateManager({root,release,
    env:{WORKBENCH_MANAGED_ENTRY:entry},updaterExe,serviceRestart:{isManaged:()=>managed}}).status().enabled;
  assert.equal(gate('native',true,updater),false);
  await put(path.join(root,'portable-manifest.json'),'{}');
  assert.equal(gate('native',false,updater),false);
  assert.equal(gate('dev',true,updater),false);
  assert.equal(gate('native',true),false);
  assert.equal(gate('native',true,updater),true);
  const server = createWorkbenchServer();
  assert.equal((await request(server,'/api/update/status')).body.enabled,false);
  assert.equal((await request(server,'/api/update/start','POST')).status,503);
  for (const route of ['check','start','cancel','result/ack'])
    assert.equal((await request(server,'/api/update/'+route,'POST',{origin:'http://external.invalid'})).status,403);
  for (const ext of ['js','css']) {
    const asset = await request(server,'/workspace/update.'+ext);
    assert.equal(asset.status,200);
    assert.match(asset.headers['content-type'],ext === 'js' ? /javascript/ : /css/);
    assert.ok(asset.body.length>100);
  }
});

test('silent route preserves offline and available status and discards an older reply', async t => {
  const dir=await temporary(t), root=path.join(dir,'program');
  const current={...release,runtime_hash:'a'.repeat(64)};
  const candidate=build_number=>({...current,app_id:'ui-test-agent',build_number,version:`1.0.${build_number}`,
    artifacts:{app_layer:{url:'/app-layer.zip',bytes:1258291,sha256:'b'.repeat(64)}}});
  const pending=[];
  mockHubRequests(t,reply=>pending.push(reply));
  await put(path.join(root,'portable-manifest.json'),'{}');
  await put(path.join(dir,'updater/WorkbenchUpdater.exe'),'fixture');
  await put(path.join(dir,'updater/install-config.json'),JSON.stringify({hub_url:'http://127.0.0.1:49152'}));
  const manager=createUpdateManager({root,release:current,env:{WORKBENCH_MANAGED_ENTRY:'native'},serviceRestart:{isManaged:()=>true}});
  const serviceState={accepting:true};
  const server=createWorkbenchServer({updateManager:manager,serviceState});
  const check=async (query='')=>{
    const reply=await request(server,'/api/update/check'+query,'POST');
    assert.equal(reply.status,200);
    return reply.body;
  };
  async function hubRequest() {
    for(let n=0; n<250 && pending.length===0; n++)await delay(10);
    assert.equal(pending.length,1);
    return pending.shift();
  }
  const idle=manager.status();
  const offline=check('?silent=1');
  const first=await hubRequest();
  assert.deepEqual(manager.status(),idle);
  assert.equal(serviceState.inFlightMutations || 0,0);
  first.disconnect();
  assert.deepEqual(await offline,idle);

  const manualFailure=check('?silent=0');
  const failure=await hubRequest();
  assert.equal(manager.status().state,'CHECKING');
  assert.deepEqual(await check('?silent=1'),manager.status());
  failure.reply(503);
  const failed=await manualFailure;
  assert.equal(failed.state,'FAILED');
  assert.match(failed.error,/检查更新失败.*503/);
  const malformed=check('?silent=1');
  (await hubRequest()).reply(200,{...candidate(11),artifacts:{}});
  assert.deepEqual(await malformed,failed);
  const failedOffline=check('?silent=1');
  (await hubRequest()).disconnect();
  assert.deepEqual(await failedOffline,failed);
  const recovered=check('?silent=1');
  (await hubRequest()).reply(200,candidate(10));
  assert.deepEqual(await recovered,{...failed,state:'UP_TO_DATE',error:null});

  const oldProbe=check('?silent=1');
  const old=await hubRequest();
  const manual=check();
  (await hubRequest()).reply(200,candidate(12));
  const available=await manual;
  assert.equal(available.state,'AVAILABLE');
  assert.equal(available.mode,'app-layer');
  assert.deepEqual(available.latest,candidate(12));
  assert.equal(available.total_bytes,1258291);
  old.reply(200,candidate(11));
  assert.deepEqual(await oldProbe,available);
  assert.deepEqual(await check('?silent=1'),available);
  assert.deepEqual(pending,[]);
});

test('#14 direct latest check, real downloader, busy cancellation and detached idle handoff',async t => {
  const dir = await temporary(t);
  const root = await packageFixture(dir);
  const archive = await fs.readFile(path.join(dir,'app-layer.zip'));
  const next = await read(path.join(root,'workbench/release.json'));
  const current = {...release,runtime_hash:next.runtime_hash};
  const artifact = {url:'/app-layer.zip',bytes:archive.length,sha256:hash(archive)};
  const latest = {...next,app_id:'ui-test-agent',artifacts:{app_layer:artifact,full_installer:{...artifact,url:'/setup.exe',bytes:123456789}}};
  let hubOnline=true;
  // This listener serves only the two release-hub fixture resources.
  const publisher = http.createServer((req,res) => {
    if (req.url === '/api/apps/ui-test-agent/latest') {
      if (hubOnline) res.end(JSON.stringify(latest));
      else res.writeHead(503).end();
    }
    else if (req.url === artifact.url) res.end(archive);
    else res.writeHead(404).end();
  });
  publisher.listen(0,'127.0.0.1');
  await once(publisher,'listening');
  t.after(() => publisher.close());
  const port=publisher.address().port;
  // Exercise the real downloader's completed-resume path when the test sandbox blocks TCP.
  const offline=await new Promise((resolve,reject)=>{
    const socket=net.connect(port,'127.0.0.1');
    socket.once('connect',()=>{socket.destroy(); resolve(false);});
    socket.once('error',error=>error.code==='EACCES'?resolve(true):reject(error));
  });
  const config = {schema:'agent-updater-config/v1',app_id:'ui-test-agent',install_root:dir,program_dir:root,
    updates_dir:path.join(dir,'updates'),hub_url:'http://127.0.0.1:'+port,
    manifest_rel_path:'portable-manifest.json',release_rel_path:'workbench/release.json',
    protected_paths:['workbench/.local','workbench/scripts/start-workbench.local.json']};
  await put(path.join(dir,'updater/install-config.json'),JSON.stringify(config));
  await fs.copyFile(updater,path.join(dir,'updater/WorkbenchUpdater.exe'));
  const direct = offline ? mockHubRequests(t,hub=>hub.reply(hubOnline?200:503,latest)) : t.mock.method(http,'request');
  const env = {WORKBENCH_MANAGED_ENTRY:'native',WORKBENCH_LAUNCHER_PID:'123',WORKBENCH_SUPERVISOR_PID:'456'};
  const calls = [];
  let busy = true;
  const manager = createUpdateManager({root,env,serviceIdentity:identity,release:current,pollMs:30,
    activity:()=>({confirmable:true,busy,reasons:busy?['active_batch_id','workbench_window.pending_downloads']:[]}),
    serviceRestart:{isManaged:()=>true,available:()=>!busy,request:async (id,options)=>{
      calls.push({id,options});
      return {beginDrain:()=>calls.push('drained')};
    }},
    spawnProcess:(file,args,options)=>{
      calls.push({file,args,options});
      if (args[0]==='download') {
        if (offline) {
          const downloadDir=path.join(config.updates_dir,'downloads');
          mkdirSync(downloadDir,{recursive:true});
          const transaction=path.basename(path.dirname(args[4]));
          writeFileSync(path.join(downloadDir,transaction+'.part'),archive);
        }
        return spawn(file,args,options);
      }
      // Never run an apply transaction or launch a second workbench.
      return Object.assign(new EventEmitter(),{pid:12345,unref:()=>calls.push('detached')});
    }});
  t.after(()=>manager.cancel());
  const server = createWorkbenchServer({updateManager:manager});
  const post = async (action,body) => (await request(server,'/api/update/'+action,'POST',{},body)).body;
  assert.equal(manager.status().enabled,true);
  latest.build_number=10;
  assert.equal((await post('check')).state,'UP_TO_DATE');
  assert.equal(direct.mock.calls[0].arguments[1].agent,false);
  latest.build_number=11;
  latest.runtime_compat='v2';
  assert.equal((await post('check')).mode,'full-installer');
  latest.runtime_compat=current.runtime_compat;
  latest.runtime_hash='b'.repeat(64);
  assert.equal((await post('check')).total_bytes,123456789);
  latest.runtime_hash=current.runtime_hash;
  async function assertSilentSkipped(state) {
    const callsBefore=direct.mock.callCount();
    assert.equal((await post('check?silent=1')).state,state);
    assert.equal(direct.mock.callCount(),callsBefore);
  }
  async function waitFor(state) {
    for (let n=0;n<250;n++) {
      const status=manager.status();
      assert.notEqual(status.state,'FAILED',status.error);
      if (status.state===state) return status;
      await delay(40);
    }
    assert.fail(JSON.stringify(manager.status()));
  }
  async function stage() {
    assert.equal((await post('check')).mode,'app-layer');
    await assertSilentSkipped('AVAILABLE');
    assert.equal((await post('start')).state,'DOWNLOADING');
    await assertSilentSkipped('DOWNLOADING');
    const status=await waitFor('WAITING_IDLE');
    assert.equal(status.downloaded_bytes,archive.length);
    assert.equal(status.verified,true);
    assert.match(status.busy_reasons.join('，'),/批量测试.*下载/);
    await assertSilentSkipped('WAITING_IDLE');
  }
  await stage();
  assert.equal(calls.length,1);
  const cancelled=await post('cancel');
  assert.equal(cancelled.state,'CANCELLED');
  hubOnline=false;
  assert.deepEqual(await post('check?silent=1'),cancelled);
  hubOnline=true;
  await fs.access(calls[0].args.at(-1)+'.cancel');
  await stage();
  busy=false;
  await waitFor('APPLYING');
  await assertSilentSkipped('APPLYING');
  const apply=calls[2];
  assert.equal(apply.args[0],'apply');
  assert.equal(apply.args.at(-1),'--ui');
  assert.deepEqual(apply.options,{detached:true,stdio:'ignore',cwd:config.updates_dir});
  assert.deepEqual(calls.slice(3),['detached',{id:identity.service_instance_id,options:{mode:'apply-update'}},'drained']);
  const plan=await read(apply.args[4]);
  assert.deepEqual(plan.wait_pids,[123,456,process.pid]);
  assert.equal(plan.expected_port,4322);
  assert.equal(plan.data_root_sha256,identity.data_root_sha256);
  assert.equal(plan.to_build_number,11);
  assert.equal((await read(path.join(plan.staging_dir,'workbench/release.json'))).version,plan.to_version);
  assert.equal((await post('cancel')).state,'APPLYING');
  const result={transaction_id:plan.transaction_id,status:'SUCCEEDED',to_version:plan.to_version};
  await put(path.join(config.updates_dir,'last-result.json'),JSON.stringify(result));
  assert.deepEqual((await request(server,'/api/update/result')).body,result);
  assert.equal((await post('result/ack',{transaction_id:'stale'})).acknowledged,false);
  assert.equal((await post('result/ack',result)).acknowledged,true);
  assert.equal((await request(server,'/api/update/result')).body,null);
});

test('#16 real postinstall-cleanup removes obsolete app, runtime and browser trees while protecting local data',async t => {
  const dir=await temporary(t);
  const root=await packageFixture(dir);
  const previous=path.join(dir,'old.json');
  const old=await read(previous);
  const obsolete=['workbench/server/gone.mjs','vendor/old.dll'];
  const protectedFiles=['workbench/.local/fresh25-b/data/save.json','workbench/scripts/start-workbench.local.json'];
  for (const name of [...obsolete,...protectedFiles]) {
    await put(path.join(root,name),'keep');
    old.files.push({path:name,layer:name.endsWith('.dll')?'runtime':'app',bytes:4,sha256:hash('keep')});
  }
  old.files.sort((a,b)=>a.path<b.path?-1:1);
  const files=old.files.filter(f=>f.layer==='runtime').map(({bytes,path,sha256})=>({bytes,path,sha256}));
  old.runtime_hash=hash(JSON.stringify({files,platform:old.platform,runtime_compat:old.runtime_compat}));
  await put(previous,JSON.stringify(old));
  const browsers=['runtime/browsers/chromium-1111','runtime/browsers/chromium_headless_shell-1111'];
  for (const name of browsers) await put(path.join(root,name,'debug.log'),'obsolete');
  await assert.rejects(verifyPortable(root,{installed:true}),/PORTABLE_UNLISTED_FILE/);
  await exec(updater,['postinstall-cleanup','--program',root,'--old-manifest',previous,
    '--new-manifest',path.join(root,'portable-manifest.json'),'--protect','workbench/.local',
    '--protect','workbench/scripts/start-workbench.local.json'],{cwd:dir,windowsHide:true});
  for (const name of [...obsolete,...browsers]) await assert.rejects(fs.stat(path.join(root,name)),{code:'ENOENT'});
  for (const name of protectedFiles) assert.equal(await fs.readFile(path.join(root,name),'utf8'),'keep');
  const verified = await verifyPortable(root,{installed:true});
  assert.equal(verified.files,old.files.length-4);
});

async function launchFixture(t) {
  const dir=await temporary(t), root=path.join(dir,'program');
  const environment={...process.env,LOCALAPPDATA:path.join(dir,'local-app-data')};
  const runtimeHome=path.join(environment.LOCALAPPDATA,'ui-test-agent/runtime');
  const workspace='workbench/.local/fresh25-b';
  const legacy=path.join(dir,workspace), current=path.join(root,workspace);
  const modules=path.join(root,'workbench/node_modules');
  for (const file of ['workbench/scripts/native/WindowsCredential.exe','workbench/scripts/native/build-manifest.json',
    'workbench/native/package.json','workbench/native/package-lock.json']) {
    await put(path.join(root,file),await fs.readFile(path.join(repo,file)));
  }
  for (const dependency of ['workbench/native','harness-probe']) {
    const dsh=path.join(root,dependency,'node_modules/@deepseek-ai/dsh');
    await put(path.join(dsh,'package.json'),JSON.stringify({name:'@deepseek-ai/dsh',version:'0.2.0-rc.2',bin:{dsh:'lib/bin.js'}}));
    await put(path.join(dsh,'lib/bin.js'),'');
  }
  await put(path.join(root,'workbench/scripts/verify-runtime-dependencies.mjs'),'');
  await put(path.join(root,'workbench/server/licensing/cli.mjs'),'console.log(JSON.stringify({state:"fixture"}));');
  await put(path.join(root,'browser.exe'),'browser fixture');
  const packages=[['@playwright/test',{playwright:NATIVE_PLAYWRIGHT_VERSION}],['playwright',{'playwright-core':NATIVE_PLAYWRIGHT_VERSION}],['playwright-core',{}]];
  for (const [name,dependencies] of packages) {
    await put(path.join(modules,name,'package.json'),JSON.stringify({name,version:NATIVE_PLAYWRIGHT_VERSION,dependencies}));
  }
  await put(path.join(modules,'playwright/index.js'),`module.exports={chromium:{executablePath:()=>${JSON.stringify(path.join(root,'browser.exe'))}}};`);
  const baseRoot=path.join(environment.LOCALAPPDATA,'ui-test-agent/native-dsh');
  const prepare=()=>prepareLaunch({root,runtimeHome,environment});
  return {dir,root,legacy,current,prepare,baseRoot,modules};
}

function nativeProjectsFixture(baseRoot,data) {
  const identity=process.platform==='win32'?data.toLowerCase():data;
  return path.join(baseRoot,hash(identity).slice(0,16),'projects');
}

test('native launch leaves fresh and already populated program layouts alone',async t=>{
  const {root,legacy,current,prepare,baseRoot}=await launchFixture(t);
  assert.equal((await prepare()).existingWorkspace,false);
  await assert.rejects(fs.stat(path.join(root,'workbench/.local')),{code:'ENOENT'});
  const caseFile='case-library/projects/customer/cases.json';
  const runFile='data/runs/customer-run.json';
  await put(path.join(current,caseFile),'current cases');
  await put(path.join(current,runFile),'current runs');
  await put(path.join(legacy,caseFile),'old cases');
  await put(path.join(legacy,'build-tasks/old-script.mjs'),'old script');
  assert.equal((await prepare()).data,current);
  assert.equal(await fs.readFile(path.join(current,caseFile),'utf8'),'current cases');
  assert.equal(await fs.readFile(path.join(current,runFile),'utf8'),'current runs');
  await assert.rejects(fs.stat(path.join(current,'build-tasks')),{code:'ENOENT'});
  await assert.rejects(fs.stat(baseRoot),{code:'ENOENT'});
});

test('native launch copies legacy cases, scripts, runs and external projects while retaining both old trees',async t=>{
  const {legacy,current,prepare,baseRoot,modules}=await launchFixture(t);
  const assets={'case-library/projects/customer/cases.json':'legacy cases','build-tasks/script.mjs':'legacy script',
    'data/runs/run.json':'legacy run','data/native-dsh/project-customer/session.json':'legacy native session'};
  for (const [file,bytes] of Object.entries(assets))await put(path.join(legacy,file),bytes);
  const old=await fs.realpath(path.join(legacy,'data'));
  const oldProjects=nativeProjectsFixture(baseRoot,old);
  const relativeScript='customer/workspace/customer-test.mjs';
  await put(path.join(oldProjects,relativeScript),'legacy workspace script');
  await put(path.join(current,'workspace-profile.json'),' {"schema":"workbench/data-profile-v1","profile":"empty"} ');
  await fs.mkdir(path.join(current,'case-library/projects'),{recursive:true});
  await fs.mkdir(path.join(current,'data/native-dsh/host-workspace'),{recursive:true});
  const external=nativeProjectsFixture(baseRoot,path.join(current,'data'));
  await fs.mkdir(external,{recursive:true});

  const prepared=await prepare();
  assert.equal(prepared.env.WORKBENCH_DATA_DIR,current);
  for (const [file,bytes] of Object.entries(assets)) {
    assert.equal(await fs.readFile(path.join(current,file),'utf8'),bytes);
    assert.equal(await fs.readFile(path.join(legacy,file),'utf8'),bytes);
  }
  assert.equal(await fs.readFile(path.join(current,'workspace-profile.json'),'utf8'),' {"schema":"workbench/data-profile-v1","profile":"empty"} ');
  const workspace=await prepareNativeWorkspaceRuntime({dataRoot:path.join(current,'data'),baseRoot},{sourceModules:modules});
  assert.equal(workspace.projectsRoot,external);
  assert.equal(await fs.readFile(path.join(external,relativeScript),'utf8'),'legacy workspace script');
  assert.equal(await fs.readFile(path.join(oldProjects,relativeScript),'utf8'),'legacy workspace script');
  await put(path.join(external,relativeScript),'new workspace script');
  await prepare();
  assert.equal(await fs.readFile(path.join(external,relativeScript),'utf8'),'new workspace script');
  assert.deepEqual(await fs.readdir(path.dirname(current)),['fresh25-b']);
});

test('migration failure stops launch with legacy data intact and can retry',async t=>{
  const {legacy,current,prepare,baseRoot}=await launchFixture(t);
  const session='data/native-dsh/project-customer/session.json';
  await put(path.join(legacy,session),'legacy native session');
  const oldProjects=nativeProjectsFixture(baseRoot,await fs.realpath(path.join(legacy,'data')));
  await put(path.join(oldProjects,'customer/script.mjs'),'legacy script');
  const blocked=nativeProjectsFixture(baseRoot,path.join(current,'data'));
  await put(blocked,'unrelated file');
  await assert.rejects(prepare(),{message:'RUNTIME_LEGACY_DATA_MIGRATION_FAILED'});
  assert.equal(await fs.readFile(path.join(legacy,session),'utf8'),'legacy native session');
  assert.equal(await fs.readFile(path.join(oldProjects,'customer/script.mjs'),'utf8'),'legacy script');
  assert.equal(await fs.readFile(blocked,'utf8'),'unrelated file');
  assert.deepEqual(await fs.readdir(path.dirname(current)),[]);
  await fs.unlink(blocked);
  assert.equal((await prepare()).existingWorkspace,true);
  assert.equal(await fs.readFile(path.join(current,session),'utf8'),'legacy native session');
  assert.equal(await fs.readFile(path.join(blocked,'customer/script.mjs'),'utf8'),'legacy script');
});
