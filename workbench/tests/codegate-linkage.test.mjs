import test from 'node:test';
import ExcelJS from 'exceljs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {CodeGateClient} from '../server/codegate-client.mjs';
import {CodeGateSync, localCasesDigest, designReviewDirty} from '../server/codegate-sync.mjs';
import {codegateRoute} from '../server/codegate-routes.mjs';
import {CaseLibraryStore} from '../server/cases/store.mjs';
import {CaseLibraryManager} from '../server/cases/manager.mjs';
import {RequirementsStore} from '../server/requirements/store.mjs';
import {WorkspaceStore} from '../server/requirements/workspace-store.mjs';
import {CaseAssistantStore} from '../server/case-assistant/store.mjs';
import {RequirementsManager} from '../server/requirements/manager.mjs';
import {CaseAssistantManager} from '../server/case-assistant/manager.mjs';
import {coverageView} from '../web-v2/prd-coverage-view.js';
import {CaseAssistantMcpSession} from '../server/case-assistant/mcp-session.mjs';
import {WorkbenchStore} from '../server/store.mjs';
import {ReportSnapshots, structuredReportSnapshot} from '../server/report-snapshots.mjs';
import {BatchManager} from '../server/batches.mjs';
import {contentHash} from '../server/cases/excel.mjs';
import {diagnosticText} from '../server/diagnostics.mjs';

const secret = 'mock-codegate-password';
const content = (code = 'TC-1') => ({case_type:'UI', external_id:code, title:'查询已登记设备', module:'查询',
  preconditions:'设备已登记', test_data:'A-01', status:'CONFIRMED',
  steps:[{order:1, action:'查询设备', expected:'显示登记记录', verification_mode:'MANUAL'}]});
const prd = version => ({id:10 + version, version, status:'confirmed', content_sha256:String(version).repeat(64),
  items:[{req_id:'REQ-A',text:'设备查询'}, {req_id:'REQ-B',text:'设备详情'}],
  diff:{to_prd_id:10+version, summary:'设备查询新增验收条件', added:[{req_id:'REQ-B',title:'设备详情'}], removed:[],
    modified:[{req_id:'REQ-A',title:'设备查询',criteria_added:['显示登记记录']}]}});
const markdown = '# 设备\n\n## REQ-A 设备查询\n\n显示登记记录\n\n### 验收条件\n\n编号匹配\n\n## REQ-B 设备详情\n\n显示设备名称';

async function mockGate(t) {
  const remote = {prd:prd(1), cases:new Map(), posts:[], batches:[], reports:[], watches:[], logins:0, unauthorized:0};
  function seed(key, text = content()) {
    const row = {sync_key:key, server_revision:1, case_code:text.external_id, title:text.title, case_type:text.case_type,
      content_json:text, content_sha256:contentHash(text).toLowerCase(), prd_id:remote.prd.id, prd_version:remote.prd.version,
      prd_content_sha256:remote.prd.content_sha256, prd_item_ids:['REQ-A'], sync_status:'aligned', impact_reason:null};
    remote.cases.set(key, row); return row;
  }
  const server = http.createServer(async (req, res) => {
    const send = (value, code = 200) => { res.writeHead(code, {'content-type':'application/json'}); res.end(JSON.stringify(value)); };
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks), route = req.url.slice(4);
    const body = req.headers['content-type'] === 'application/json' ? JSON.parse(bytes) : null;
    if (route === '/auth/login') {
      if (body.password !== secret) return send({detail:'unauthorized'}, 401);
      return send({name:'测试员', access_token:'session-' + ++remote.logins});
    }
    if (remote.unauthorized > 0) { remote.unauthorized--; return send({}, 401); }
    if (req.headers.authorization !== 'Bearer session-' + remote.logins) return send({}, 401);
    const all = [...remote.cases.values()];
    if (route === '/projects') return send([{id:1,name:'设备项目',role:'tester'}]);
    if (route === '/projects/1/requirements') return send([{id:2,title:'设备管理'}]);
    if (route === '/requirements/2/prd-package') return send({project_id:1,project_name:'设备项目',requirement_id:2,
      requirement_title:'设备管理',latest_confirmed_prd:remote.prd,markdown:remote.markdown ?? markdown,batches:remote.batches,uncovered_gaps:[{req_id:'REQ-B',summary:'缺少详情用例'}]});
    if (route === '/tester/prd-watch') {
      remote.watches.push(body.items);
      return send(body.items.map(item => ({requirement_id:item.requirement_id,latest_confirmed_prd:remote.prd,
        changed:item.known_prd_id !== remote.prd.id, prd_diff:remote.prd.diff,
        case_summary:{needs_review:all.filter(c=>c.sync_status==='needs_review').length},uncovered_gaps:[]})));
    }
    if (route === '/requirements/2/test-cases/design-review') {
      if (req.method === 'POST') (remote.reviewStarts ??= []).push(body);
      return send(remote.review);
    }
    if (route === '/requirements/2/test-cases') return send({cases:all});
    if (route === '/requirements/2/test-cases/sync') {
      remote.posts.push(body);
      for (const row of body.cases) {
        const old = remote.cases.get(row.sync_key);
        if ((old?.server_revision ?? 0) !== row.base_server_revision) return send({detail:{conflicts:[{
          sync_key:row.sync_key,server_revision:old?.server_revision ?? 0,server_case:old}]}},409);
      }
      const receipts = body.cases.map(row => {
        const next = {...row,server_revision:row.base_server_revision+1,
          sync_status:row.status==='deprecated'?'deprecated':!row.prd_item_ids.length?'unlinked':
            row.reviewed_prd_id===remote.prd.id && row.reviewed_prd_content_sha256===remote.prd.content_sha256?'aligned':'needs_review',
          prd_id:row.reviewed_prd_id, prd_content_sha256:row.reviewed_prd_content_sha256};
        remote.cases.set(row.sync_key,next);
        return {sync_key:row.sync_key,server_revision:next.server_revision,sync_status:next.sync_status};
      });
      return send({request_id:body.request_id, receipts});
    }
    if (route === '/requirements/2/batches') {
      const batch = {...body,id:remote.batches.length+1,prd_id:remote.prd.id,writable:true};
      remote.batches.push(batch); return send(batch);
    }
    if (/^\/batches\/\d+\/reports$/.test(route)) {
      const form = await new Response(bytes,{headers:{'content-type':req.headers['content-type']}}).formData();
      const file = form.get('file'), report = JSON.parse(await file.text());
      if (report.codegate_context.prd_id !== remote.prd.id) return send({detail:'旧 PRD 报告，拒绝入库'},409);
      remote.reports.push({source:form.get('source'),name:file.name,report});
      return send({verification_status:'auto_matched'});
    }
    if (/^\/batches\/\d+\/acceptance$/.test(route)) return send({coverage_state:'pending',coverage_findings:[{req_id:'REQ-B'}]});
    send({},404);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return Object.assign(remote,{url:'http://127.0.0.1:'+server.address().port,seed});
}

async function fixture(t) {
  const remote = await mockGate(t);
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'codegate-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let stored;
  const credentials = {read:async()=>stored,write:async p=>{stored=p;},clear:async()=>{stored=null;}};
  const client = new CodeGateClient({dataRoot:root,credentialStore:credentials});
  await client.init();
  const config = {base_url:remote.url,username:'tester',password:secret};
  await client.save(config);
  const store = new CaseLibraryStore(path.join(root,'cases')); await store.init();
  const id = (await store.createProject({name:'联动验证'})).project_id;
  const cases = new CaseLibraryManager(store);
  const workspaceStore = new WorkspaceStore({requirementsStore:new RequirementsStore(path.join(root,'requirements')),
    assistantStore:new CaseAssistantStore(path.join(root,'assistant'))});
  const requirements = new RequirementsManager({workspaceStore,projectStore:store});
  await requirements.init();
  const runStore = new WorkbenchStore(root); await runStore.init();
  const reports = new ReportSnapshots({root:path.join(root,'reports'), caseStore:store, store:runStore, records:()=>runStore.listRuns()});
  const sync = new CodeGateSync({client,caseManager:cases,requirementsManager:requirements,reportSnapshots:reports,onError:()=>{}});
  cases.onCaseMutated = (pid,key)=>sync.onCaseMutated(pid,key);
  runStore.codegate = sync;
  const bind = ()=>sync.pullPrd(id,{requirement_id:2});
  const idle = ()=>sync.serial(id, s=>s);
  const request = async (method, route, body, trusted = true) => {
    let status, value;
    await codegateRoute({request:{method},response:{},url:new URL(route,'http://127.0.0.1:4322'),sync,
      trustedMutation:()=>trusted,readJsonBody:async()=>body,sendJson:(_,s,v)=>{status=s;value=v;}});
    return {status,value};
  };
  return {remote,root,credentials,client,config,store,id,cases,requirements,runStore,reports,sync,bind,idle,request,base:'/api/case-library/projects/'+id+'/codegate/'};
}

test('配置与凭据独立，401 只重登一次，更换地址隔离原绑定',async t=>{
  const f = await fixture(t);
  assert.equal(await f.credentials.read(),secret);
  const disk = JSON.parse(await fs.readFile(path.join(f.root,'codegate-config.json')));
  assert.deepEqual(disk,{base_url:f.remote.url,username:'tester',poll_interval_seconds:30});
  assert.equal(diagnosticText(secret).includes(secret),false);
  assert.equal(JSON.stringify(await f.request('GET','/api/codegate/config')).includes(secret),false);
  assert.equal((await f.request('POST','/api/codegate/logout',{},false)).status,403);
  await assert.rejects(f.client.save({...f.config,base_url:'file:///secret'}));
  await assert.rejects(f.client.save({...f.config,base_url:f.remote.url+'\n'}));
  await assert.rejects(f.client.save({...f.config,base_url:f.remote.url+'/x\u0085y'}));
  assert.equal((await f.client.testConnection(f.config)).name,'测试员');
  assert.equal((await f.client.projects())[0].id,1);
  f.remote.unauthorized=1;
  assert.equal((await f.client.requirements(1))[0].id,2);
  const before=f.remote.logins;
  f.remote.unauthorized=2;
  await assert.rejects(f.client.projects(),{status:401});
  assert.equal(f.remote.logins,before+1);
  await f.bind();
  const local=await f.cases.createCase(f.id,{content:content()});
  const key=(await f.idle()).cases[local.case_id].sync_key;
  const second=await mockGate(t);
  await assert.rejects(f.client.testConnection({base_url:second.url,username:'tester'}),{status:400});
  await f.client.save({...f.config,base_url:second.url});
  assert.equal((await f.sync.status(f.id)).rebind_required,true);
  await assert.rejects(f.sync.syncCases(f.id),{status:409});
  await f.sync.poll();
  assert.equal(second.posts.length+second.watches.length,0);
  const rebound=await f.sync.pullPrd(f.id,{requirement_id:2,rebind:true});
  assert.equal(rebound.cases[local.case_id].sync_key,key); assert.equal(rebound.cases[local.case_id].base_server_revision,0);
  assert.deepEqual(rebound.cases[local.case_id].prd_refs,[]);
  await f.client.clear(); assert.equal(await f.credentials.read(),null);
});

test('Windows 原生 DPAPI 或其他平台进程内密码与 USERPROFILE 隔离',async t=>{
  const remote=await mockGate(t), dir=await fs.mkdtemp(path.join(os.tmpdir(),'codegate-dpapi-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const options={dataRoot:dir,environment:{USERPROFILE:dir}};
  const first=new CodeGateClient(options); await first.init();
  const file=path.join(dir,'.ui-test-agent','credentials','codegate-password.dpapi');
  const config={base_url:remote.url,username:'user',password:secret};
  if (process.platform==='win32') {
    // Probe Windows independently of the broker. A sandbox without a user profile
    // must fail closed, while a loaded profile must pass the real round trip below.
    const probe=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      "Add-Type -AssemblyName System.Security; try { $null=[Security.Cryptography.ProtectedData]::Protect([byte[]](1),$null,'CurrentUser') } catch { exit 3 }"],{windowsHide:true});
    if (probe.status===3) {
      await assert.rejects(first.save(config),{status:503});
      await assert.rejects(fs.access(file),{code:'ENOENT'});
      t.diagnostic('Windows CurrentUser DPAPI 实测不可用，已验证拒绝保存；真实加解密往返待有用户配置文件的环境验证。');
      return;
    }
    assert.equal(probe.status,0);
  }
  await first.save(config);
  assert.equal((await first.projects()).length,1);
  if(process.platform==='win32'){
    assert.match(await fs.readFile(file,'utf8'),/^[0-9a-f]+$/);
    const restored=new CodeGateClient(options); await restored.init();
    assert.equal((await restored.projects()).length,1);
    await restored.save({base_url:remote.url,username:'user',password:secret});
  } else await assert.rejects(fs.access(file),{code:'ENOENT'});
  await first.clear();
  await assert.rejects(fs.access(file),{code:'ENOENT'});
});

test('REG-03 标题索引、跨快照排除与 Sidecar 原子写入不改变项目版本或批准内容',async t=>{
  const f=await fixture(t), state=await f.bind(), b=state.binding;
  assert.equal(b.synced_prd_version,1);
  assert.deepEqual(await f.requirements.store.getSourceBytes(f.id,b.synced_source_id),Buffer.from(markdown));
  assert.deepEqual(b.segment_to_req_id,{'segment-2':'REQ-A','segment-3':'REQ-A','segment-4':'REQ-A','segment-5':'REQ-A','segment-6':'REQ-B','segment-7':'REQ-B'});
  const local=await f.cases.createCase(f.id,{content:content(),root_source:{type:'case-assistant',stable_id:'draft-1',
    step_sources:[{source_refs:[{source_id:b.synced_source_id,segment_id:'segment-3'},{source_id:'old',segment_id:'segment-7'}]}]}});
  const meta=(await f.idle()).cases[local.case_id];
  assert.match(meta.sync_key,/^[a-f0-9-]{36}$/);
  assert.deepEqual(meta.prd_refs,['REQ-A']); assert.equal(meta.base_server_revision,1);
  assert.equal(f.remote.posts[0].mode,'upsert'); assert.equal(f.remote.posts[0].cases[0].base_server_revision,0);
  await f.store.updateProject(f.id,null,p=>{p.cases[0].versions[0].imported_scripts=[{approval:'APPROVED',sha256:'frozen'}];return p;});
  const file=path.join(f.store.projectDirectory(f.id),'project.json'), before=await fs.readFile(file);
  await f.sync.syncCases(f.id); await f.sync.poll(); await f.sync.update(f.id,'dismiss',{});
  assert.equal(f.remote.posts.at(-1).mode,'full');
  assert.deepEqual(await fs.readFile(file),before);
  assert.equal((await f.sync.read(f.id)).cases[local.case_id].sync_key,meta.sync_key);
});

test('E2E-05 拉取静默还原，升版、双向修改冲突与人工解决',async t=>{
  const f=await fixture(t); await f.bind();
  const row=f.remote.seed('cloud-key'); f.remote.seed('teammate',content('TC-2'));
  await f.sync.pullCases(f.id); await f.idle();
  let project=await f.store.getProject(f.id);
  const key=project.cases[0].case_id;
  assert.equal(project.cases[0].root_source.type,'codegate-sync');
  assert.deepEqual(project.cases[0].versions[0].content,content());
  row.content_json.title='云端修订'; row.server_revision++; row.content_sha256=contentHash(row.content_json).toLowerCase();
  await f.sync.pullCases(f.id); project=await f.store.getProject(f.id);
  assert.equal(project.cases[0].current_version,2); assert.equal(f.remote.posts.length,0);
  row.content_json.title='协作者修改'; row.server_revision++; row.content_sha256=contentHash(row.content_json).toLowerCase();
  await f.cases.updateCase(f.id,key,{revision:project.revision,content:{...row.content_json,title:'本地修改'}});
  let meta=(await f.idle()).cases[key];
  assert.equal(meta.base_server_revision,2); assert.equal(meta.pending_sync_error.conflict.server_case.content_json.title,'协作者修改');
  assert.equal((await f.store.getProject(f.id)).cases[0].title,'本地修改');
  await f.sync.pullCases(f.id);
  await f.sync.update(f.id,'resolve',{case_id:key,server_revision:3,choice:'local'});
  assert.equal(f.remote.cases.get('cloud-key').title,'本地修改');
  await f.sync.update(f.id,'auto-sync',{enabled:false});
  project=await f.store.getProject(f.id);
  await f.cases.updateCase(f.id,key,{revision:project.revision,content:{...content(),title:'未推修改'}});
  const incoming=f.remote.cases.get('cloud-key'); incoming.content_json.title='采用此版本'; incoming.server_revision++;
  await f.sync.pullCases(f.id); meta=(await f.sync.read(f.id)).cases[key];
  await f.sync.update(f.id,'resolve',{case_id:key,server_revision:meta.pending_sync_error.conflict.server_revision,choice:'cloud'});
  assert.equal((await f.store.getProject(f.id)).cases[0].title,'采用此版本');
  await f.sync.update(f.id,'deprecate',{case_id:key});
  assert.equal(f.remote.cases.get('cloud-key').sync_status,'deprecated');
  assert.equal(f.remote.cases.get('teammate').sync_status,'aligned');
});

test('缺失条目只统计仍存在且未停用的本地用例，省略目标或传空数组时自动补选',async t=>{
  const f=await fixture(t);
  f.remote.prd.items.push({req_id:'PRD-GLOBAL',title:'通用要求'});
  const {binding}=await f.bind();
  f.remote.seed('active');
  const deprecated=f.remote.seed('deprecated',content('TC-2'));
  deprecated.prd_item_ids=['REQ-B']; deprecated.sync_status='deprecated';
  await f.sync.pullCases(f.id);
  await f.sync.serial(f.id,async state=>{
    state.cases['removed-local-case']={prd_refs:['REQ-B'],remote_sync_status:'aligned'};
    await f.sync.save(f.id,state);
  });
  const input={mode:'prd_gap_addition',source_id:binding.synced_source_id};
  assert.deepEqual((await f.sync.status(f.id)).missing_req_ids,['REQ-B']);
  for (const options of [{},{target_req_ids:[]}]) {
    const context=await f.sync.assistantContext(f.id,{...input,...options});
    assert.deepEqual(context.target_req_ids,['REQ-B']); assert.deepEqual(context.items,[binding.synced_items[1]]);
  }
  f.remote.seed('new-active',content('TC-3')).prd_item_ids=['REQ-B'];
  await f.sync.pullCases(f.id);
  assert.deepEqual((await f.sync.status(f.id)).missing_req_ids,[]);
  await assert.rejects(f.sync.assistantContext(f.id,input),/当前 PRD 条目均已关联测试用例/);
});

test('多条目补例逐例按步骤来源关联，无法映射到目标的用例沿用整组目标',async t=>{
  const f=await fixture(t);
  f.remote.prd.items.push({req_id:'REQ-C',title:'设备维护'});
  f.remote.markdown=markdown+'\n\n## REQ-C 设备维护';
  const {binding:b}=await f.bind();
  await f.sync.update(f.id,'auto-sync',{enabled:false});
  const context=await f.sync.assistantContext(f.id,{mode:'prd_gap_addition',source_id:b.synced_source_id,target_req_ids:['REQ-A','REQ-B']});
  const candidates=[['segment-3','segment-8'],['segment-7'],['segment-3','segment-7'],['segment-8']].map((segments,i)=>({
    content:content('AI-'+i), root_source:{type:'case-assistant',stable_id:'draft-'+i,
      step_sources:[{order:1,source_refs:segments.map(segment_id=>({source_id:b.synced_source_id,segment_id}))}]},
  }));
  candidates[0].root_source.step_sources[0].source_refs.push({source_id:b.synced_source_id,segment_id:'segment-7',validity:'INVALID',issue:'REFERENCE_NOT_READ'});
  const expected=[['REQ-A'],['REQ-B'],['REQ-A','REQ-B'],context.target_req_ids];
  const result=await f.sync.transfer(f.id,context,'first',candidates);
  const first=await f.sync.status(f.id);
  assert.deepEqual(result.imported_case_ids.map(id=>first.cases[id].prd_refs),expected);
  const replay=await f.sync.transfer(f.id,context,'second',candidates);
  assert.deepEqual(replay.matched_case_ids,result.imported_case_ids);
  const state=await f.sync.status(f.id);
  assert.deepEqual(result.imported_case_ids.map(id=>state.cases[id].prd_refs),expected);
});

test('联动上下文计入大小限制，默认每次读取 300 段并保留未读标记',async ()=>{
  const segments=Array.from({length:301},(_,i)=>({segment_id:'s'+i,text:String(i)}));
  const session=new CaseAssistantMcpSession({sources:[{snapshot_id:'doc',body:Buffer.alloc(0),segments}]});
  assert.equal(Object.hasOwn(await session.invoke('read_context'),'codegate_context'),false);
  const page=await session.invoke('read_source',{source_id:'doc'});
  assert.equal(page.segments.length,300); assert.equal(page.next_offset,300);
  assert.equal((await session.invoke('read_source',{source_id:'doc',limit:80})).segments.length,80);
  const ref={source_id:'doc',segment_id:'s300'};
  assert.equal(session.normalizeReference(ref).issue,'REFERENCE_NOT_READ');
  assert.equal((await session.invoke('read_source',{source_id:'doc',offset:page.next_offset})).next_offset,null);
  assert.deepEqual(session.normalizeReference(ref),ref);
  assert.throws(()=>new CaseAssistantMcpSession({codegateContext:{summary:'字'.repeat(250000)}}),/CONTEXT_LIMIT_EXCEEDED/);
});

test('批量监测去噪，助手携 Diff 原地升版及新增缺口用例后自动对齐',async t=>{
  const f=await fixture(t); const first=await f.bind();
  const other=(await f.store.createProject({name:'第二工作区'})).project_id;
  await f.sync.pullPrd(other,{requirement_id:2});
  const row=f.remote.seed('cloud-key'); await f.sync.pullCases(f.id);
  const local=(await f.store.getProject(f.id)).cases[0];
  f.remote.prd=prd(2); row.server_revision++; row.sync_status='needs_review'; row.impact_reason='验收条件修改';
  await f.sync.poll();
  assert.equal(f.remote.watches.length,1); assert.equal(f.remote.watches[0].length,2);
  let state=await f.sync.read(f.id);
  assert.equal(state.watch.unread_alert,true);
  assert.equal(state.cases[local.case_id].remote_sync_status,'needs_review');
  await f.sync.update(f.id,'dismiss',{}); await f.sync.poll();
  assert.equal((await f.sync.read(f.id)).watch.unread_alert,false);
  await assert.rejects(f.sync.assistantContext(f.id,{mode:'prd_diff_revision',source_id:first.binding.synced_source_id}),{status:409});
  state=await f.bind();
  let modelContext, draft=0;
  const client={available:true,async generate(input){
    const {messages}=input;
    modelContext=await new CaseAssistantMcpSession(input).invoke('read_context');
    return {reply:'请核对',questions:[],image_observations:[],cases:[{...content('NEW-'+ ++draft),case_id:'draft-1',
      title:'修订查询',pending_questions:[],steps:[{order:1,action:'查询设备',expected:'显示登记记录',source_refs:[{message_id:messages.at(-1).id}]}]}]};
  }};
  const assistant=new CaseAssistantManager({root:path.join(f.root,'assistant'),projectStore:f.store,caseLibrary:f.cases,sourceStore:f.requirements.store,client});
  assistant.codegate=f.sync; await assistant.init();
  const chat=await assistant.create(f.id);
  async function transfer(input) {
    await assistant.send(f.id,chat.id,{...input,source_id:state.binding.synced_source_id,request_id:randomUUID()});
    await assistant.completion;
    const turn=(await assistant.get(f.id,chat.id)).turns.at(-1);
    const result=await assistant.transferDrafts(f.id,chat.id,turn.id,{revision:0,indices:[0]});
    await f.idle(); return result;
  }
  await transfer({mode:'prd_diff_revision',target_case_id:local.case_id,text:'请保留人工核查步骤'});
  const prompt=modelContext.messages.at(-1).text;
  assert.match(prompt,/REQ-A · 设备查询/); assert.ok(prompt.includes(local.title));
  assert.match(prompt,/新增验收条件.*显示登记记录/); assert.match(prompt,/请保留人工核查步骤/);
  assert.doesNotMatch(prompt,/\{"旧用例":|criteria_added/);
  assert.equal((await assistant.get(f.id,chat.id)).title,`修订 ${local.external_id}（REQ-A）`);
  assert.deepEqual(modelContext.codegate_context.old_content,versionOf(local).content);
  assert.deepEqual(modelContext.codegate_context.prd_diff,state.watch.prd_diff);
  const revised=(await f.store.getProject(f.id)).cases[0];
  assert.equal(revised.case_id,local.case_id); assert.equal(revised.current_version,2);
  assert.equal(revised.versions[1].content.requirements_origin,undefined);
  assert.equal(revised.versions[1].content.steps[0].source_refs,undefined);
  assert.equal(revised.versions[1].content.steps[0].verification_mode,'MANUAL');
  assert.equal(f.remote.cases.get('cloud-key').sync_status,'aligned');
  assert.equal(f.remote.cases.get('cloud-key').reviewed_prd_id,12);
  const result=await transfer({mode:'prd_gap_addition',target_req_ids:['REQ-B']});
  const added=(await f.sync.read(f.id)).cases[result.imported_case_ids[0]];
  assert.deepEqual(added.prd_refs,['REQ-B']); assert.equal(added.remote_sync_status,'aligned');
});

test('冻结运行与批次：轻量 multipart、即时建批、范围拒绝、旧 PRD 409、覆盖查询',async t=>{
  const f=await fixture(t); await f.bind(); f.remote.seed('cloud-key'); await f.sync.pullCases(f.id);
  const item=(await f.store.getProject(f.id)).cases[0], start=new Date().toISOString();
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a79sAAAAASUVORK5CYII=','base64');
  const screenshot={file_id:'shot-1',relative_path:'screenshot.png',kind:'screenshot',mime_type:'image/png',
    bytes:png.length,sha256:createHash('sha256').update(png).digest('hex').toUpperCase()};
  const run=await f.runStore.createRun({schema:'workbench/backend-run-v1',run_id:'run-'+randomUUID(),project_id:f.id,
    executed_case_id:item.case_id,executed_case_version:1,executed_external_id:item.external_id,executed_content_sha256:versionOf(item).content_sha256,
    frozen_case_content:versionOf(item).content,started_at:start,created_at:start,software_version:'build-1',environment_binding:{name:'qa'},
    execution_status:'FINISHED',status:'PASSED',evidence_status:'COMPLETE',files:[screenshot]});
  await fs.writeFile(path.join(f.runStore.runDirectory(run.run_id),'screenshot.png'),png);
  const batchManager=new BatchManager({root:path.join(f.root,'batches'),caseStore:f.store,runStore:f.runStore,
    buildManager:{assertStorageWritable(){},otherActive:()=>false,store:f.runStore}});
  batchManager.codegate=f.sync;
  batchManager.validateEnvironment=async()=>{};
  batchManager.execute=async batch=>{Object.assign(batch.items[0],{run_id:run.run_id,state:'FINISHED'});batch.state='FINISHED';await batchManager.save(batch);};
  const batch=await batchManager.save({batch_id:'batch-'+randomUUID(),project_id:f.id,state:'PREVIEW',created_at:start,software_version:'build-1',
    items:[{case_id:item.case_id,case_version:1,external_id:item.external_id,state:'QUEUED',selection:{environment_id:'qa'}}]});
  await batchManager.start(batch.batch_id,f.id,{request_id:randomUUID()}); await batchManager.completion;
  f.reports.batchManager=batchManager;
  const make=opts=>f.reports.createSnapshot(f.id,{...opts,request_id:randomUUID()});
  const snapshot=await make({scope:'batch',batch_id:batch.batch_id});
  assert.equal(snapshot.codegate_context.prd_id,11); assert.equal(snapshot.entries[0].server_revision,1);
  const media=structuredReportSnapshot({...snapshot,entries:[{media:[{included:true,data_url:'data:image/png;base64,AAAA'}]}]});
  assert.equal(JSON.stringify(media).includes('base64'),false);
  const send=payload=>f.request('POST',f.base+'push-report',payload);
  const receipt=await send({report_id:snapshot.report_id,create_batch:true,build_label:'build-1',environment:'qa'});
  assert.equal(receipt.status,200); assert.equal(receipt.value.result.verification_status,'auto_matched');
  const {name,source,report}=f.remote.reports[0];
  assert.match(snapshot.entries[0].media[0].data_url,/^data:image\/png;base64,/);
  assert.equal(report.entries[0].media[0].data_url,undefined);
  assert.equal(name,'report.json'); assert.equal(source,'test_agent'); assert.equal(report.schema,'workbench/report-snapshot-v1');
  assert.equal(report.entries[0].actual_executed_at,start); assert.deepEqual(report.entries[0].prd_refs,['REQ-A']);
  assert.equal(report.entries[0].sync_key,'cloud-key'); assert.equal(report.entries[0].case_code,'TC-1');
  assert.equal((await f.request('GET',f.base+'acceptance?batch_id=1')).value.coverage_state,'pending');
  f.remote.prd=prd(2); await f.bind();
  const single=await make({scope:'run',run_id:run.run_id});
  assert.deepEqual(single.codegate_context,{requirement_id:2,prd_id:11,prd_version:1,prd_content_sha256:'1'.repeat(64),build_label:'build-1',environment:'qa',executed_at:start});
  const stale=await send({report_id:single.report_id,batch_id:1});
  assert.equal(stale.status,409); assert.match(stale.value.detail,/旧 PRD/); assert.equal(f.remote.reports.length,1);
  const mixed=await make({scope:'project_latest',group_key:'latest_per_case'});
  const denied=await send({report_id:mixed.report_id,create_batch:true});
  assert.equal(denied.status,409); assert.match(denied.value.detail,/全项目最新汇总仅限本地预览/);
  assert.equal(f.remote.batches.length,1);
});
test('轮询定时器在 30 秒触发、按配置继续且可关闭',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const sync=new CodeGateSync({client:{config:{poll_interval_seconds:30}},caseManager:{store:{}}});
  let calls=0; sync.poll=async()=>{calls++;};
  sync.start(); sync.start();
  t.mock.timers.tick(29999); assert.equal(calls,0);
  sync.client.config.poll_interval_seconds=2;
  t.mock.timers.tick(1); await Promise.resolve(); assert.equal(calls,1);
  t.mock.timers.tick(2000); await Promise.resolve(); assert.equal(calls,2);
  sync.stop(); t.mock.timers.tick(30000); assert.equal(calls,2);
});

test('同一 PRD 下新增待复核身份重新提醒，设计来源原地升版可人工确认',async t=>{
  const f=await fixture(t); await f.bind();
  const row=f.remote.seed('cloud-key'); await f.sync.pullCases(f.id);
  await f.sync.poll(); row.sync_status='needs_review'; row.server_revision++;
  await f.sync.poll(); assert.equal((await f.sync.read(f.id)).watch.unread_alert,true);
  await f.sync.update(f.id,'dismiss',{}); await f.sync.poll();
  assert.equal((await f.sync.read(f.id)).watch.unread_alert,false);
  f.remote.seed('new-key',content('TC-2')).sync_status='needs_review';
  await f.sync.poll(); assert.equal((await f.sync.read(f.id)).watch.unread_alert,true);
  const p=await f.store.updateProject(f.id,null,p=>{
    const c=p.cases[0]; c.root_source.type='requirements-design';
    const v=c.versions[0]; v.content.requirements_origin={design_id:'old'};
    v.content.steps[0].source_refs=[{segment_id:'segment-1'}];
    v.content_sha256=contentHash(v.content); return p;
  });
  const old=p.cases[0], draft={...versionOf(old).content,status:'PENDING_CONFIRMATION'};
  await f.cases.reviseCaseFromAssistant(f.id,old.case_id,{content:draft,rationale:'PRD_DIFF_REVISION'});
  await f.idle();
  const after=await f.store.getProject(f.id), v=versionOf(after.cases[0]);
  assert.deepEqual(after.cases[0].versions[0],versionOf(old));
  assert.equal(v.content.requirements_origin,undefined); assert.equal(v.content.steps[0].source_refs,undefined);
  const posts=f.remote.posts.length;
  await f.cases.confirmContents(f.id,{revision:after.revision,confirm_content:true,reviewer:'测试员',
    items:[{case_id:old.case_id,case_version:v.version,content_sha256:v.content_sha256}]});
  await f.idle(); assert.equal(f.remote.posts.length,posts+1);
  assert.equal(f.remote.posts.at(-1).cases[0].content_json.status,'CONFIRMED');
});

test('网络中断后复用请求与同步键并保留停用意图',async t=>{
  const f=await fixture(t); await f.bind(); f.remote.seed('cloud-key'); await f.sync.pullCases(f.id);
  const local=(await f.store.getProject(f.id)).cases[0];
  const original=f.client.syncTestCases.bind(f.client); let first;
  f.client.syncTestCases=async (_,body)=>{first=body; throw Error('模拟响应中断');};
  await assert.rejects(f.sync.update(f.id,'deprecate',{case_id:local.case_id}),/响应中断/);
  f.client.syncTestCases=original;
  await f.sync.syncCases(f.id,[local.case_id]);
  assert.deepEqual(f.remote.posts.at(-1),first);
  assert.equal(f.remote.cases.get('cloud-key').sync_status,'deprecated');
});

test('建例任务中新运行首次落盘才冻结，历史记录不回填',async t=>{
  const f=await fixture(t); await f.bind();
  const row=f.remote.seed('cloud-key'); await f.sync.pullCases(f.id);
  const local=(await f.store.getProject(f.id)).cases[0], at=Date.now();
  const previous={task_id:'build-test',source:{project_id:f.id,case_id:local.case_id,external_id:local.external_id},
    development:{self_tests:[{number:1,started_at:at-1000}]}};
  const next=structuredClone(previous); next.development.self_tests.push({number:2,started_at:at});
  await f.sync.freezeBuildRecords(previous,next);
  assert.equal(next.codegate_runs['build-test-dev-1'],undefined);
  const frozen=next.codegate_runs['build-test-dev-2']; assert.equal(frozen.entries[0].sync_key,row.sync_key);
  f.remote.prd=prd(2); await f.bind(); const persisted=structuredClone(next);
  await f.sync.freezeBuildRecords(next,persisted);
  assert.deepEqual(persisted.codegate_runs,next.codegate_runs);
});

function versionOf(item) { return item.versions.find(v=>v.version===item.current_version); }

test('非 Windows 密码只驻留进程内，重启后需重新输入',async t=>{
  const f=await fixture(t);
  const dir=path.join(f.root,'memory');
  const opts={dataRoot:dir, platform:'linux',environment:{}};
  const a=new CodeGateClient(opts); await a.init(); await a.save(f.config);
  assert.equal((await a.projects()).length,1);
  assert.deepEqual(await fs.readdir(dir),['codegate-config.json']);
  const b=new CodeGateClient(opts); await b.init();
  await assert.rejects(b.projects(),{status:401});
});

if (process.env.CODEGATE_TEST_OFFICIAL === '1') test('正式 4322 工作台连接弹窗、Mock 登录与配置隔离',async t=>{
  const remote=await mockGate(t), origin='http://127.0.0.1:4322';
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const config=await fetch(origin+'/api/codegate/config').then(r=>r.json());
  const errors=[]; page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/workspace/');
  await page.locator('#codegate-connection').click();
  const dialog=page.locator('#codegate-dialog');
  await dialog.locator('[name=url]').fill(remote.url);
  await dialog.locator('[name=username]').fill('tester');
  await dialog.locator('[name=password]').fill(secret);
  await dialog.getByRole('button',{name:'测试连接并登录'}).click();
  await dialog.getByText('登录成功 · 测试员').waitFor();
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  assert.deepEqual(await fetch(origin+'/api/codegate/config').then(r=>r.json()),config);
  assert.equal(remote.logins,1);
  const {projects}=await fetch(origin+'/api/case-library/projects').then(r=>r.json());
  if (projects.length) {
    const id=projects[0].project_id;
    await page.goto(origin+'/workspace/#/projects/'+id+'/cases');
    if (!config.authenticated) await page.getByRole('button',{name:'连接 CodeGate'}).waitFor();
    const before=projects[0].revision;
    assert.equal((await fetch(origin+'/api/case-library/projects/'+id).then(r=>r.json())).revision,before);
  }
  assert.deepEqual(errors,[]);
});

test('report push dialog prefills the frozen build and environment', async t => {
  const project = {project_id:'project-test'}, reportId = 'report-test';
  const base = '/api/case-library/projects/' + project.project_id;
  const snapshot = {report_id:reportId, scope:'native_task', codegate_upload:{eligible:true,build_label:'build-172',environment:'QA "华东"'}, codegate_context:{build_label:'build-172', environment:'QA "华东"'}};
  const responses = new Map([
    [base + '/reports/' + reportId, snapshot], [base + '/codegate/package', {batches:[]}],
    [base + '/codegate/state', {cases:{}}], ['/api/codegate/config', {}], ['/api/codegate/alerts', []],
  ]);
  t.mock.method(globalThis, 'fetch', async url => Response.json(responses.get(url)));
  t.mock.method(globalThis, 'setInterval', () => {});
  const listeners = new Map(), fieldset = {};
  const dialog = {contains:() => false, addEventListener() {}, showModal() { this.open = true; },
    querySelector:selector => selector === '#cg-new-batch' ? fieldset : {value:'new'}};
  const nodes = new Map([['#codegate-dialog', dialog], ['#codegate-project', {}], ['#codegate-connection', {}], ['#codegate-alert', {}]]);
  globalThis.document = {querySelector:selector => nodes.get(selector), querySelectorAll:() => [],
    addEventListener:(event, listener) => listeners.set(event, listener)};
  globalThis.window = {addEventListener() {}};
  globalThis.location = {hash:`#/projects/${project.project_id}/reports`};
  t.after(() => { delete globalThis.document; delete globalThis.window; delete globalThis.location; });

  const {renderReports} = await import('../web-v2/reports.js');
  await import('../web-v2/codegate.js');
  let html;
  const dispose = await renderReports({project, query:new URLSearchParams({report_id:reportId}), showPage:value => { html = value; }});
  dispose();
  const reportButton = html.match(/<button[^>]+data-cg="report"[^>]*>/)?.[0];
  const data = Object.fromEntries(Array.from(reportButton.matchAll(/data-([\w-]+)="([^"]*)"/g),
    ([, key, value]) => [key, value.replaceAll('&quot;', '"')]));
  assert.equal(data.env, snapshot.codegate_context.environment);
  await listeners.get('click')({target:{closest:() => ({dataset:data})}});
  assert.match(dialog.innerHTML, /name="build" value="build-172"/);
  assert.match(dialog.innerHTML, /name="environment" value="QA &quot;华东&quot;"/);
});


test('T-TA-01 原生任务聚合各次执行的冻结上下文，相同 PRD 可回传，混版被拒', async t => {
  const f = await fixture(t);
  await f.bind();
  f.remote.seed('one');
  await f.sync.pullCases(f.id);
  const [local] = (await f.store.getProject(f.id)).cases;
  const ver = versionOf(local), taskId = 'native-' + randomUUID();
  const item = {case_id: local.case_id, case_version: 1, external_id: local.external_id, content: ver.content, content_sha256: ver.content_sha256};
  const build = 'build-172', at = new Date().toISOString();
  const codegate = await f.sync.freeze(f.id, [item], {build_label: build, environment:'qa', executed_at:at});
  const run = {id:'run-' + randomUUID(), purpose:'case', counts_for_case:true, case_id:local.case_id, status:'PASSED', codegate};
  const task = {id:taskId, project_id:f.id, status:'COMPLETED', software_version:build, items:[item], runs:[run]};
  f.reports.nativeTask = async () => task;
  f.reports.nativeRecords = async () => [{schema:'workbench/native-dsh-report-run-v1', run_id:run.id, task_id:taskId, project_id:f.id,
    executed_case_id:local.case_id, executed_case_version:1, executed_content_sha256:ver.content_sha256, execution_status:'FINISHED', status:'PASSED', files:[], codegate}];
  const snapshot = () => f.reports.create(f.id, {request_id:randomUUID(), scope:'native_task', task_id:taskId});
  const report = await snapshot();
  assert.equal(report.codegate_server_url,f.remote.url);
  assert.deepEqual(report.codegate_context,codegate.codegate_context);
  assert.equal(report.entries[0].software_version,build);
  const push = report_id => f.request('POST', f.base+'push-report', {report_id,create_batch:true,build_label:build,environment:'qa'});
  assert.equal((await push(report.report_id)).status,200);
  assert.equal(f.remote.reports[0].report.entries[0].sync_key,'one');
  task.runs.unshift({...run, id:'run-'+randomUUID(),codegate:{...codegate,codegate_context:{...codegate.codegate_context,prd_id:999}}});
  const mixed = await snapshot();
  assert.equal(mixed.codegate_mixed_prd,true);
  assert.equal((await push(mixed.report_id)).status,409);
  assert.equal(f.remote.batches.length,1);
});

test('T-TA-02 确认无需修改按回执更新基准，拒绝旧版，排除冲突并即时消隐', async t => {
  const f = await fixture(t);
  await f.bind();
  const bound = await f.sync.read(f.id);
  assert.ok((await f.requirements.workspace(f.id)).workspace.selected_source_ids.includes(bound.binding.synced_source_id));
  const first = f.remote.seed('a'), second = f.remote.seed('b',content('TC-2'));
  second.prd_item_ids = ['REQ-B'];
  await f.sync.pullCases(f.id);
  const [a,b] = (await f.store.getProject(f.id)).cases;
  f.remote.prd = prd(2);
  for (const row of [first,second]) { row.sync_status='needs_review'; row.server_revision++; }
  await f.sync.poll();
  const post = (action, input = {}) => f.request('POST', f.base+action, input);
  for (const action of ['acknowledge','acknowledge-all']) assert.equal((await post(action,{case_id:a.case_id})).status,409);
  await f.bind();
  first.server_revision++;
  assert.equal((await post('acknowledge',{case_id:a.case_id})).status,409);
  let state = await f.sync.read(f.id);
  assert.equal(state.cases[a.case_id].prd_sync_basis.reviewed_prd_id,11);
  assert.ok(state.cases[a.case_id].pending_sync_error.conflict);
  assert.equal((await post('acknowledge-all')).status,200);
  state = await f.sync.read(f.id);
  assert.equal(state.cases[b.case_id].prd_sync_basis.reviewed_prd_id,12);
  assert.deepEqual(f.remote.posts.at(-1).cases.map(c => c.sync_key),['b']);
  assert.equal(state.watch.unread_alert,true);
  await post('resolve',{case_id:a.case_id,choice:'cloud',server_revision:first.server_revision});
  assert.equal((await post('acknowledge',{case_id:a.case_id})).status,200);
  state = await f.sync.read(f.id);
  assert.equal(state.cases[a.case_id].prd_sync_basis.reviewed_prd_id,12);
  assert.equal(state.watch.remote_state.case_summary.needs_review,0);
  assert.equal(state.watch.unread_alert,false);
});

test('T-TA-02 批量回执仅推进 aligned，响应不完整时两条基准都保留', async t => {
  const f = await fixture(t);
  await f.bind();
  const rows = [f.remote.seed('a'), f.remote.seed('b',content('TC-2'))];
  await f.sync.pullCases(f.id);
  f.remote.prd = prd(2);
  for (const row of rows) { row.sync_status='needs_review'; row.server_revision++; }
  await f.sync.poll();
  await f.bind();
  let partial = false;
  f.client.syncTestCases = async (_, {cases}) => {
    const before = Object.values((await f.sync.read(f.id)).cases);
    assert.deepEqual(before.map(m=>m.prd_sync_basis.reviewed_prd_id), [11,11]);
    assert.deepEqual(cases.map(c=>c.reviewed_prd_id), [12,12]);
    const receipts = cases.map((c,i)=>({sync_key:c.sync_key, server_revision:c.base_server_revision+1, sync_status:i?'needs_review':'aligned'}));
    return {receipts: partial ? receipts : receipts.slice(0,1)};
  };
  const acknowledge = () => f.request('POST', f.base+'acknowledge-all', {});
  assert.equal((await acknowledge()).status,502);
  partial = true;
  assert.equal((await acknowledge()).status,200);
  const state = await f.sync.read(f.id);
  const meta = Object.fromEntries(Object.values(state.cases).map(m=>[m.sync_key,m]));
  assert.equal(meta.a.prd_sync_basis.reviewed_prd_id,12);
  assert.equal(meta.b.prd_sync_basis.reviewed_prd_id,11);
  assert.equal(state.watch.remote_state.case_summary.needs_review,1);
  assert.equal(state.watch.unread_alert,true);
});

test('缺失条目单独展示，冲突计数与稍后提醒按修订去重',async t=>{
  const f=await fixture(t);await f.bind();
  assert.ok((await f.sync.status(f.id)).missing_req_ids.length);
  await f.sync.serial(f.id,async s=>{s.watch.unread_alert=true;await f.sync.save(f.id,s);});
  assert.deepEqual(await f.sync.alerts(),[]);assert.equal((await f.sync.read(f.id)).watch.unread_alert,false);
  f.remote.seed('one');await f.sync.pullCases(f.id);
  const clash=revision=>f.sync.serial(f.id,async s=>{
    Object.values(s.cases)[0].pending_sync_error={conflict:{server_revision:revision}};
    await f.sync.save(f.id,s);
  });
  await clash(2);let [alert]=await f.sync.alerts();assert.equal(alert.conflict_count,1);assert.equal(alert.needs_review_count,0);
  assert.match(alert.summary,/1 个同步冲突/);
  await f.sync.update(f.id,'dismiss',{});await f.sync.poll();assert.deepEqual(await f.sync.alerts(),[]);
  await clash(3);assert.equal((await f.sync.alerts()).length,1);
});

test('报告资格覆盖范围、混版、登录、绑定地址、冻结上下文和构建环境',async t=>{
  const f=await fixture(t);const check=r=>f.sync.uploadEligibility(f.id,r);
  const snap={scope:'native_task',codegate_server_url:f.config.base_url,codegate_context:{requirement_id:2,build_label:'v2',environment:'qa'}};
  assert.match((await check({...snap,scope:'project_latest'})).reason,/仅限本地预览/);
  assert.match((await check({...snap,codegate_mixed_prd:true})).reason,/跨 PRD/);
  assert.match((await check(snap)).reason,/尚未关联/);await f.bind();
  for (const scope of ['run','batch','native_task']) assert.deepEqual(await check({...snap,scope}),{eligible:true,reason:null,build_label:'v2',environment:'qa'});
  for (const override of [{codegate_context:null},{codegate_context:{requirement_id:9}},{codegate_server_url:'other'}])
    assert.match((await check({...snap,...override})).reason,/冻结上下文/);
  f.client.token=null;assert.match((await check(snap)).reason,/尚未关联/);
  f.client.config.base_url='http://localhost:9999';assert.match((await check(snap)).reason,/重新关联需求/);
});

test('预审代理保留指纹与本地摘要，冲突阻断全量推送和重新预审', async t => {
  const f = await fixture(t), {binding} = await f.bind();
  const remote = f.remote.seed('sync-key');
  await f.sync.pullCases(f.id);
  await f.sync.update(f.id, 'auto-sync', {enabled:false});
  const [local] = (await f.store.getProject(f.id)).cases;
  f.remote.review = {review_id:12, fingerprint:'initial', prd_id:binding.synced_prd_id, state:'passed', stale:false,
    gaps:[{req_id:'REQ-A', kind:'weak_assertion', case_ids:[local.external_id]}]};
  const route = f.base + 'design-review';
  const started = await f.request('POST', route, {force:true});
  assert.equal(started.status, 200);
  assert.equal(started.value.local_dirty, false);
  assert.equal(f.remote.posts.at(-1).mode, 'full');
  assert.deepEqual(f.remote.reviewStarts, [{force:true}]);
  const before = (await f.request('GET', route)).value;
  assert.equal(before.local_cases_digest, started.value.local_cases_digest);
  await f.cases.reviseCaseFromAssistant(f.id, local.case_id, {content:{...content(), title:'本地改动'}, silent:true});
  const dirty = (await f.request('GET', route)).value;
  assert.equal(dirty.local_dirty, true);
  assert.equal(dirty.local_cases_digest, before.local_cases_digest);
  const state = (await f.request('GET', f.base + 'state')).value;
  assert.equal(state.design_review_local_dirty, true);
  assert.notEqual(localCasesDigest(state, (await f.store.getProject(f.id)).cases), dirty.local_cases_digest);
  await assert.rejects(f.sync.assistantContext(f.id, {mode:'prd_gap_addition', source_id:binding.synced_source_id, gap_source:'design_review'}),
    {status:409, message:/同步并重新预审/});
  f.remote.cases.get(remote.sync_key).server_revision++;
  assert.equal((await f.request('POST', route, {force:true})).status, 409);
  assert.equal((await f.request('POST', route, {})).status, 409);
  assert.equal(f.remote.reviewStarts.length, 1);
});

test('全部条目已关联时，按预审原地补强 UI-001 并仅新增 UI-002', async t => {
  const f = await fixture(t);
  f.remote.prd.items = [{req_id:'R1', title:'设备查询', acceptance_criteria:['显示编号','空结果']}, {req_id:'R2', title:'设备详情'}];
  const {binding} = await f.bind();
  f.remote.seed('weak-key', content('UI-001')).prd_item_ids = ['R1','R2'];
  f.remote.seed('other-key', content('UI-003')).prd_item_ids = ['R2'];
  await f.sync.pullCases(f.id);
  await f.sync.update(f.id, 'auto-sync', {enabled:false});
  const [weak, other] = (await f.store.getProject(f.id)).cases;
  f.remote.review = {review_id:17, prd_id:binding.synced_prd_id, fingerprint:'abc', state:'pending_review', stale:false,
    mappings:[{req_id:'R1', status:'partial', criteria_results:[{criterion:'显示编号',status:'covered',case_ids:['UI-001'],summary:'编号与结果行一致'}]}],
    gaps:[{req_id:'R1',kind:'weak_assertion',summary:'核对编号',missing_criteria:[],case_ids:['weak-key']},
      {req_id:'R1',kind:'partial_coverage',summary:'未检查空结果',missing_criteria:['空结果'],case_ids:[]}]};
  await f.sync.triggerDesignReview(f.id);
  const state = await f.sync.status(f.id);
  assert.deepEqual(state.missing_req_ids, []);
  assert.equal(state.design_review_local_dirty, false);
  const view = coverageView(await f.store.getProject(f.id), state);
  assert.match(view, /本地有效用例 2/);
  assert.match(view, /已关联条目 2 · 缺失条目 0/);
  assert.match(view, /data-gap-source="design_review"/);
  assert.match(view, /未检查空结果/);
  assert.match(view, /编号与结果行一致/);
  let context;
  const expected = '结果表仅显示 A-01 一行';
  const client = {available:true, async generate(input) {
    const session = new CaseAssistantMcpSession(input);
    context = (await session.invoke('read_context')).codegate_context;
    const cases = ['UI-001','UI-002'].map((external_id,i) => ({case_id:'draft-'+i, external_id, title:'查询 '+external_id,
      case_type:'UI', scenario_type:i ? '边界值' : '主流程', priority:'P1', ...(i ? {} : {target_case_id:weak.case_id}),
      test_data:i ? 'B-00' : 'A-01', steps:[{order:1, action:i ? '搜索 B-00' : '搜索 A-01', expected:i ? '列表显示 0 行' : expected, source_refs:[]}]}));
    await session.invoke('stage_cases', {cases});
    await session.invoke('submit_response', {reply:'请核对', questions:[], use_staged_cases:true, image_observations:[]});
    return session.response;
  }};
  const assistant = new CaseAssistantManager({root:path.join(f.root,'assistant'), projectStore:f.store, caseLibrary:f.cases, sourceStore:f.requirements.store, client});
  assistant.codegate = f.sync;
  await assistant.init();
  const chat = await assistant.create(f.id);
  await assistant.send(f.id, chat.id, {mode:'prd_gap_addition', source_id:binding.synced_source_id, request_id:randomUUID(), gap_source:'design_review'});
  await assistant.completion;
  const turn = (await assistant.get(f.id,chat.id)).turns[0];
  assert.equal(turn.status,'COMPLETED');
  assert.deepEqual(turn.codegate.design_review_snapshot, {
    fingerprint:'abc', local_cases_digest:state.design_review.local_cases_digest
  });
  assert.deepEqual(context.target_req_ids,['R1']);
  assert.deepEqual(context.existing_cases.map(c => c.external_id),['UI-001']);
  assert.deepEqual(context.weak_cases[0].content,versionOf(weak).content);
  assert.equal(context.weak_case_map['UI-001'],weak.case_id);
  assert.equal(turn.cases[0].target_case_id,weak.case_id);
  await assistant.saveDraft(f.id, chat.id, turn.id, {revision:0,index:0,content:{...turn.cases[0],priority:'P0'}});
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await assistant.export(f.id, chat.id, turn.id, 'UI'));
  assert.deepEqual(['M2','N2','M3','N3'].map(cell => workbook.worksheets[0].getCell(cell).value), ['主流程','P0','边界值','P1']);
  const transfer = () => assistant.transferDrafts(f.id, chat.id, turn.id, {revision:1,indices:[0,1]});
  const result = await transfer();
  assert.equal(result.added,1);
  assert.deepEqual(result.matched_case_ids,[weak.case_id]);
  assert.deepEqual(await transfer(),result);
  const project = await f.store.getProject(f.id), linkage = await f.sync.status(f.id);
  assert.equal(project.cases.length,3);
  assert.deepEqual(project.cases.find(c => c.case_id === other.case_id),other);
  const revised = project.cases.find(c => c.external_id === 'UI-001');
  assert.equal(revised.case_id,weak.case_id);
  assert.equal(revised.current_version,weak.current_version+1);
  assert.equal(versionOf(revised).content.steps[0].expected,expected);
  assert.equal(versionOf(revised).content.priority,'P0');
  assert.deepEqual(linkage.cases[weak.case_id].prd_refs,['R1','R2']);
  const added = project.cases.find(c => c.external_id === 'UI-002');
  assert.deepEqual(linkage.cases[added.case_id].prd_refs,['R1']);
  assert.equal(versionOf(added).content.scenario_type,'边界值');
  assert.equal(linkage.design_review_local_dirty,true);
});

test('同一 PRD 下预审指纹或本地用例摘要变化时拒绝旧草稿入库', async t => {
  const f = await fixture(t);
  const {binding} = await f.bind();
  f.remote.seed('teammate-key');
  await f.sync.pullCases(f.id);
  await f.sync.update(f.id, 'auto-sync', {enabled:false});
  const [teammate] = (await f.store.getProject(f.id)).cases;
  const review = {review_id:1, prd_id:binding.synced_prd_id, fingerprint:'first-review', state:'pending_review', stale:false,
    gaps:[{req_id:'REQ-B',kind:'missing_coverage',summary:'补详情用例'}]};
  f.remote.review = review;
  await f.sync.triggerDesignReview(f.id);
  const input = {mode:'prd_gap_addition', source_id:binding.synced_source_id, gap_source:'design_review'};
  const context = await f.sync.assistantContext(f.id, input);
  const draft = {content:content('TC-NEW'), root_source:{type:'case-assistant',stable_id:'draft-new'}};
  const stale = {status:409, message:'CODEGATE_DESIGN_REVIEW_STALE', detail:/重新预审并核对缺口/};
  const transfer = snapshot => f.sync.transfer(f.id, snapshot, 'batch-stale', [draft]);
  const edit = title => f.cases.reviseCaseFromAssistant(f.id, teammate.case_id, {content:{...content(),title},silent:true});
  const assertUnchanged = async () => {
    const before = await f.store.getProject(f.id), linkage = await f.sync.read(f.id);
    await assert.rejects(transfer(context), stale);
    assert.deepEqual(await f.store.getProject(f.id), before);
    assert.deepEqual(await f.sync.read(f.id), linkage);
  };

  // A remote re-review can happen before the local pre-review cache is refreshed.
  f.remote.review = {...review,review_id:2,fingerprint:'remote-rerun'};
  await assertUnchanged();
  f.remote.review = review;
  await edit('同事补充查询断言');
  await assertUnchanged();

  f.remote.review = {...review,review_id:3,fingerprint:'after-edit'};
  const fresh = await f.sync.triggerDesignReview(f.id);
  assert.equal(fresh.prd_id, review.prd_id);
  assert.notEqual(fresh.local_cases_digest, context.design_review_snapshot.local_cases_digest);
  await assertUnchanged();

  const freshContext = await f.sync.assistantContext(f.id, input);
  const readReview = f.client.designReview.bind(f.client);
  let editedProject;
  t.mock.method(f.client, 'designReview', async requirementId => {
    const latest = await readReview(requirementId);
    await edit('入库提交前同事再次修改');
    editedProject = await f.store.getProject(f.id);
    return latest;
  });
  await assert.rejects(transfer(freshContext), stale);
  assert.deepEqual(await f.store.getProject(f.id), editedProject);
});

test('预审摘要只采纳有效用例、正文哈希和已排序 PRD 引用', () => {
  const c = (id,status='CONFIRMED') => ({case_id:id, status, current_version:1, versions:[{version:1,content_sha256:id}]});
  const meta = key => ({sync_key:key,last_synced_content_sha256:key,prd_refs:['R2','R1']});
  const cases = [c('a'),c('b')], state = {binding:{synced_prd_id:11,synced_content_sha256:'prd'},
    watch:{design_review:{prd_id:11}}, cases:{a:meta('a'),b:meta('b'),c:{...meta('c'),remote_sync_status:'deprecated'}}};
  const digest = localCasesDigest(state,cases); state.watch.design_review.local_cases_digest = digest;
  state.cases.a.prd_refs.reverse();
  assert.equal(localCasesDigest(state,[{...c('gone'),deletion:{}},c('c'),c('old','DEPRECATED'),...cases.toReversed()]),digest);
  assert.deepEqual(designReviewDirty(state,cases),{local_dirty:false,reason:null});
  assert.equal(designReviewDirty(state,cases.slice(1)).local_dirty,true);
  state.cases.a.prd_refs.pop(); assert.equal(designReviewDirty(state,cases).local_dirty,true);
  state.cases.a.prd_refs.push('R2');
  state.watch.design_review.stale = true; assert.equal(designReviewDirty(state,cases).local_dirty,true);
  state.watch.design_review.stale = false;
  state.watch.design_review.prd_id++; assert.equal(designReviewDirty(state,cases).reason,'prd_changed');
  state.watch.design_review.prd_id--;
  state.watch.remote_state = {latest_confirmed_prd:{id:12}}; assert.equal(designReviewDirty(state,cases).reason,'prd_changed');
});

test('覆盖视图按条目列出有效用例及未关联项，只在有验收条件时显示全局条目', () => {
  const makeCase = id => ({case_id:id,external_id:id,title:'设备 '+id,current_version:1,versions:[
    {version:1,content_sha256:id,content:{...content(id),scenario_type:'主流程',priority:'P1'}}]});
  const project = {project_id:'p',cases:['a','b','c'].map(makeCase)};
  const global = {req_id:'PRD-GLOBAL',title:'全局',acceptance_criteria:[]};
  const state = {binding:{synced_prd_version:2,synced_items:[{req_id:'R1',title:'查询'},global]},
    cases:{a:{prd_refs:['R1','PRD-GLOBAL'],remote_sync_status:'aligned',last_synced_content_sha256:'a'},
      b:{prd_refs:[]},c:{prd_refs:['R1'],remote_sync_status:'deprecated'}},
    watch:{design_review:{state:'pending_review',gaps:[{req_id:'R1',summary:'补查询'}]}},design_review_local_dirty:true};
  const first = coverageView(project,state);
  assert.match(first,/本地有效用例 2/);
  assert.match(first,/未关联 PRD 条目的用例 · 1/);
  assert.match(first,/data-cg="edit-refs" data-value="b"/);
  assert.match(first,/cases\/a\?tab=content/);
  assert.match(first,/本地有未同步修改/);
  assert.doesNotMatch(first,/PRD-GLOBAL|addition-design-gaps|cases\/c\?tab=content/);
  global.acceptance_criteria.push('显示编号');
  state.design_review_local_dirty = false;
  const second = coverageView(project,state);
  assert.match(second,/PRD-GLOBAL · 全局/);
  assert.match(second,/已关联条目 2 · 缺失条目 0/);
  assert.match(second,/data-cg="addition-design-gaps"/);
  assert.match(coverageView(project,{...state,rebind_required:true}),/data-cg="bind"/);
});

test('覆盖视图显示条目和全局预审缺口，已匹配验收条件的缺口只显示一次', () => {
  const criterion = '验证查询结果';
  const itemGaps = [
    {kind:'weak_assertion', case_ids:['TC-01'], summary:'缺少结果断言', label:'断言薄弱'},
    {kind:'partial_coverage', case_ids:['TC-02'], summary:'缺少边界分支', label:'覆盖不全'},
    {kind:'evidence_check', case_ids:['TC-03','TC-04'], summary:'核对响应契约', label:'缺少步骤实证'},
  ];
  const state = {
    binding:{synced_prd_version:2,synced_items:[{req_id:'R1',title:'查询',acceptance_criteria:[criterion]}]},
    cases:{},
    design_review:{state:'pending_review',mappings:[{req_id:'R1',status:'partial',criteria_results:[{criterion,status:'covered'}]}],gaps:[
      ...itemGaps.map(({kind,case_ids,summary}) => ({req_id:'R1',kind,case_ids,summary,missing_criteria:[]})),
      {req_id:'R1',summary:'补充结果检查',missing_criteria:[criterion,'旧验收条件']},
      {req_id:'R1',summary:'补充旧条件检查',missing_criteria:['旧验收条件']},
      {req_id:'PRD-GLOBAL',kind:'missing_coverage',summary:'补充全局检查',missing_criteria:[]},
      {req_id:'R99',summary:'补充其他条目检查',missing_criteria:[]},
    ]},
  };
  const project = {project_id:'p',cases:[]};
  const view = coverageView(project,state);
  const item = view.match(/<article class="prd-item">[\s\S]*?<\/article>/)[0];
  const gaps = item.match(/<ul class="prd-gaps">([\s\S]*?)<\/ul>/)[1];
  const rows = gaps.match(/<li>[\s\S]*?<\/li>/g);
  for (const {label,case_ids,summary} of itemGaps) {
    const row = rows.find(row => row.includes(`<small>${summary}</small>`));
    assert.ok(row?.includes(`<span class="badge warning">${label}</span>`),summary);
    for (const id of case_ids) assert.ok(row.includes(`<span class="badge">${id}</span>`));
  }
  assert.match(gaps,/补充旧条件检查/);
  assert.match(gaps,/补充结果检查/);
  assert.equal(view.match(/补充结果检查/g)?.length,1);
  assert.match(item,/5 项预审缺口<\/span><\/header>\s*<ul class="prd-gaps">[\s\S]*?<details class="prd-criteria"><summary>验收条件明细（1 条 · 全部已覆盖）<\/summary>/);
  assert.match(view,/class="prd-item"><h3>未归入上述条目的预审缺口<\/h3>[\s\S]*?PRD-GLOBAL[\s\S]*?漏测场景[\s\S]*?补充全局检查[\s\S]*?R99[\s\S]*?补充其他条目检查/);
  assert.match(view,/<span class="badge warning">待人工复核<\/span>/);
  state.design_review.mappings[0].criteria_results[0].status = 'partial';
  assert.match(coverageView(project,state),/<details class="prd-criteria" open><summary>验收条件明细（1 条）<\/summary>/);
  state.design_review.state = 'passed';
  assert.match(coverageView(project,state),/<span class="badge success">预审通过<\/span>/);
});
