import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fixture, until } from './fixtures/workspace-backend.mjs';
import { newDesignId, newSourceId } from '../server/requirements/store.mjs';
import { confirmDesignedCases } from '../server/cases/design.mjs';

const designInput = source => ({ sourceIds: [source.snapshot_id], scope: { mode: 'SELECTED', description: 'Duplicate identifier' }, allowModelText: true });
const reset = async f => f.request('POST', '/workspace/reset', { ...await f.version(), confirm: true });
async function legacyDesign(f, at, sources, extra = {}) {
  return f.manager.store.createDesign(f.id, { project_id: f.id, design_id: newDesignId(), revision: 1,
    updated_at: at, status: 'DRAFT', source_refs: sources.map(snapshot_id => ({ snapshot_id })), ...extra });
}
async function legacyChat(f, at, sources, active_turn_id = null) {
  const id = 'conversation-' + randomUUID();
  await f.assistant.store.write({ project_id: f.id, id, title: at, updated_at: at, source_ids: sources,
    sources: [], messages: [], turns: [], active_turn_id });
  return id;
}

test('read-only migration chooses running records and existing sources, open persists once, reset preserves history', async t => {
  const f = await fixture(t);
  const a = (await f.upload()).snapshot_id, b = (await f.upload('another')).snapshot_id;
  const pending = await legacyDesign(f, '1', [], { revision_basis: {} });
  const running = await legacyDesign(f, '2', [b, newSourceId(), a], { status: 'RUNNING' });
  const old = await legacyDesign(f, '3', [b]);
  const chat = await legacyChat(f, '1', [a], 'active-turn'), other = await legacyChat(f, '2', [b]);
  f.nativeDshManager.active = true;
  const { status, data } = await f.request('GET', '/workspace');
  assert.equal(status, 200);
  assert.equal(data.initialized, false);
  assert.equal(data.workspace.conversation_id, chat);
  assert.equal(data.workspace.current_design_id, running.design_id);
  assert.deepEqual(data.workspace.active_design_ids, [running.design_id, pending.design_id]);
  assert.deepEqual(data.workspace.selected_source_ids, [a,b]);
  await assert.rejects(fs.stat(f.ws.file(f.id)), { code: 'ENOENT' });
  assert.equal((await f.request('POST','/workspace/open')).data.error, 'NATIVE_DSH_BUSY');
  f.nativeDshManager.active = false;
  const opens = await Promise.all([f.request('POST','/workspace/open'), f.request('POST','/workspace/open')]);
  assert.ok(opens.every(r => r.data.initialized));
  assert.deepEqual(opens[0].data.workspace, opens[1].data.workspace);
  assert.equal((await f.assistant.create(f.id)).id, chat);
  const history = { status: 409, data: { error: 'WORKSPACE_HISTORY_READ_ONLY' } };
  for (const [method, route, body] of [
    ['POST', '/case-assistant/conversations/'+other+'/messages', { request_id:'history-test', text:'x' }],
    ['POST', '/case-assistant/conversations/'+other+'/turns/t/draft', {}],
    ['POST', '/case-assistant/conversations/'+other+'/turns/t/transfer', { indices:[0] }],
    ['POST', '/requirements/designs/'+old.design_id+'/generate', {}],
    ['PATCH', '/requirements/designs/'+old.design_id+'/candidates/c', {}],
    ['POST', '/requirements/designs/'+old.design_id+'/issue-review', {}],
    ['POST', '/requirements/designs/'+old.design_id+'/confirm', {}]
  ]) assert.deepEqual(await f.request(method, route, body), history);
  for (const state of ['RUNNING','CONFIRMING']) {
    const current = await f.manager.getDesign(f.id, running.design_id);
    await f.manager.store.updateDesign(f.id, running.design_id, current.revision, d => ({ ...d, status:state }));
    assert.deepEqual(await reset(f), { status:409, data:{ error:'WORKSPACE_TASK_BUSY', blocking_task:running.design_id } });
  }
  await f.manager.store.updateDesign(f.id, running.design_id, 3, d => ({ ...d, status:'PENDING_REVIEW' }));
  assert.equal((await reset(f)).data.workspace.epoch, 2);
  const view = (await f.request('POST','/workspace/open')).data.workspace;
  assert.equal(view.conversation_id,null);
  assert.equal(view.current_design_id,null);
  assert.deepEqual(view.active_design_ids,[]);
  assert.deepEqual(view.selected_source_ids,[]);
  assert.equal((await f.assistant.get(f.id,other)).id,other);
  assert.equal((await f.manager.listSources(f.id)).sources.length,2);
  const chats = await Promise.all([f.assistant.create(f.id),f.assistant.create(f.id)]);
  assert.equal(chats[0].id,chats[1].id);
  assert.notEqual(chats[0].id,chat);
});

test('legacy-only latest design restores existing sources and PATCH enforces 512 KiB, safe fields and CAS', async t => {
  const f = await fixture(t);
  const source = await f.upload();
  await legacyDesign(f,'1',[]);
  await legacyDesign(f,'2',[source.snapshot_id,newSourceId()]);
  const { workspace } = (await f.request('POST','/workspace/open')).data;
  assert.equal(workspace.conversation_id,null);
  assert.deepEqual(workspace.selected_source_ids,[source.snapshot_id]);
  const version = await f.version(), text = '字'.repeat(12000);
  const changes = { assistant:{ input_text:text, draft_edits:{ edit:text } }, legacy:{ scope:text }, add_source_ids:[newSourceId()] };
  const send = input => f.request('PATCH','/workspace/draft',input);
  const concurrent = await Promise.all([send({ ...version, changes }),send({ ...version, changes })]);
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(concurrent.find(r=>r.status===409).data, { error:'WORKSPACE_REVISION_CONFLICT', current_revision:2 });
  assert.equal((await f.workspace()).assistant.input_text,text);
  assert.deepEqual(await send({ ...version, epoch:0, changes }),{ status:409,data:{ error:'WORKSPACE_EPOCH_CONFLICT',current_epoch:1 } });
  assert.equal((await send({ ...await f.version(),changes:{ legacy:{ scope:'字'.repeat(175000) } } })).status,413);
  for (const changes of [{ epoch:2 },{ conversation_id:null },{ current_design_id:'x' },{ active_design_ids:[] },
    { local_read:null },{ legacy:{ active_design_ids:[] } },{ assistant:{ selected_draft_indices:['x'] } }])
    assert.deepEqual(await send({ ...await f.version(), changes }), { status:400,data:{ error:'WORKSPACE_DRAFT_INVALID' } });
  await f.patch({ remove_source_ids:[source.snapshot_id] });
  assert.deepEqual((await f.workspace()).selected_source_ids,[]);
});

test('binary source attachment deduplicates retries and stale epoch uploads stay in the library',async t=>{
  const f=await fixture(t);
  const headers={ 'content-type':'application/octet-stream','x-source-kind':'PRD','x-file-name':'file.md',
    'x-workspace-attach':'1','x-workspace-epoch':'1','x-workspace-request-id':'upload-1' };
  const upload=()=>f.request('POST','/requirements/sources',Buffer.from('Example'),headers);
  const [one,two]=await Promise.all([upload(),upload()]);
  assert.equal(one.status,201);
  assert.equal(two.data.snapshot_id,one.data.snapshot_id);
  assert.deepEqual((await f.workspace()).selected_source_ids,[one.data.snapshot_id]);
  await reset(f);
  headers['x-workspace-request-id']='upload-2';
  const stale=await upload();
  assert.equal(stale.status,201);
  assert.deepEqual((await f.workspace()).selected_source_ids,[]);
  assert.equal((await f.manager.getSource(f.id,stale.data.snapshot_id)).file_name,'file.md');
});

test('assistant freezes each submitted selection and clears only matching text and saved case edits',async t=>{
  let finish;
  const client={available:true,generate:({signal})=>new Promise((resolve,reject)=>{
    finish=resolve;signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});
  })};
  const f=await fixture(t,{client}), source=await f.upload(), chat=await f.assistant.create(f.id);
  const content={case_type:'UI',external_id:'UI-1',title:'Duplicate',module:'',preconditions:'',test_data:'',
    steps:[{order:1,action:'Submit',expected:'Rejected',source_refs:[]}]};
  for(const [i,text,buffer] of [[0,'First','First'],[1,'Second','Newer']]){
    await f.patch({assistant:{input_text:buffer,pending_send:{request_id:'request-'+i}}});
    await f.assistant.send(f.id,chat.id,{request_id:'request-'+i,text,source_ids:i===0?[source.snapshot_id]:[]});
    assert.equal((await reset(f)).data.error,'WORKSPACE_TASK_BUSY');
    const state=(await f.workspace()).assistant;
    assert.equal(state.input_text,i===0?'':'Newer');
    assert.equal(state.pending_send,null);
    finish({reply:'Draft',questions:[],cases:[content],image_observations:[]});
    await f.assistant.completion;
  }
  const saved=await f.assistant.store.get(f.id,chat.id);
  assert.deepEqual(saved.turns.map(t=>t.source_snapshots.map(s=>s.snapshot_id)),[[source.snapshot_id],[]]);
  const turn=saved.turns[0].id,key=turn+':0',newer={...content,title:'Newer'};
  for(const [revision,buffer] of [[0,content],[1,newer]]){
    await f.patch({assistant:{draft_edits:{[key]:buffer}}});
    await f.assistant.saveDraft(f.id,chat.id,turn,{revision,index:0,content});
    assert.deepEqual((await f.workspace()).assistant.draft_edits, revision===0?{}:{[key]:newer});
  }
});

test('batch starts change the current design, revision retries restore write access and edit cleanup compares content',async t=>{
  let finish;
  const f=await fixture(t,{modelClient:{ generate:({signal,input})=>new Promise((resolve,reject)=>{
    finish=()=>resolve({candidates:{UI:[],BACKEND:[{content:{case_type:'BACKEND',external_id:'API-1',title:'Duplicate',
      steps:[{order:1,action:'Submit',expected:'Rejected',source_refs:[input.source_segments[0]]}]}}]},
      issues:['one','two'].map(message=>({code:'CHECK',severity:'BLOCKING',message}))});
    signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});
  })}});
  f.manager.confirmCases=payload=>confirmDesignedCases(f.projectStore,payload);
  const source=await f.upload(),input=designInput(source);
  const main=await f.manager.createDesign(f.id,input);
  const batch=await f.manager.createDesign(f.id,{...input,batch_plan:{items:[{scope:input.scope.description,status:'PLANNED'}]}});
  const d=batch.design_id;
  assert.equal((await f.workspace()).current_design_id,main.design_id);
  await f.manager.startGeneration(f.id,d,{revision:1,allowModelText:true});
  assert.equal((await reset(f)).data.error,'WORKSPACE_TASK_BUSY');
  assert.equal((await f.workspace()).current_design_id,d);
  await until(()=>finish);
  finish();
  await until(()=>!f.manager.active);
  let design=await f.manager.getDesign(f.id,d);
  assert.equal((await f.workspace()).legacy.batch_plan.items[0].status,'PENDING_REVIEW');
  for(const [i,issue] of design.issues.entries()){
    const edit={ reviewer:'Engineer',decisionText:'Reviewed',affectedCandidateIds:[],noneAffectedConfirmed:true };
    const buffer=i===0?edit:{...edit,decisionText:'Newer'};
    await f.patch({legacy:{issue_edits:{[issue.issue_id]:buffer}}});
    design=await f.manager.reviewDesignIssue(f.id,d,{revision:design.revision,issueId:issue.issue_id,...edit});
    assert.deepEqual((await f.workspace()).legacy.issue_edits,i===0?{}:{[issue.issue_id]:buffer});
  }
  const candidate=design.candidates.BACKEND[0],c=candidate.candidate_id;
  for(const match of [true,false]){
    const buffer=match?candidate.content:{...candidate.content,title:'Newer'};
    await f.patch({legacy:{candidate_edits:{[c]:buffer}}});
    design=await f.manager.editCandidate(f.id,d,c,{revision:design.revision,content:candidate.content});
    assert.deepEqual((await f.workspace()).legacy.candidate_edits,match?{}:{[c]:buffer});
  }
  await f.manager.confirmCandidates(f.id,d,{revision:design.revision,projectRevision:design.projectRevision,candidateIds:[c]});
  const project=await f.projectStore.getProject(f.id), item=project.cases[0];
  const target={caseId:item.case_id,caseVersion:1,contentSha256:item.versions[0].content_sha256,projectRevision:project.revision,
    requestId:'case-revision-1',reason:'Check expected result'};
  const protocol=await f.manager.upload(f.id,{kind:'PROTOCOL',fileName:'p.md',body:Buffer.from('Reject duplicates')});
  const binding=await f.manager.createBinding(f.id,{caseId:item.case_id,caseVersion:1,caseContentSha256:target.contentSha256,
    protocolSourceId:protocol.snapshot_id,conflictNote:'Specify rejection reason'});
  const bindingRequest={caseId:item.case_id,bindingVersion:binding.version};
  const first=await f.manager.createCaseRevision(f.id,target), other=await f.manager.createBindingRevision(f.id,bindingRequest);
  await reset(f);
  assert.ok((await f.manager.createCaseRevision(f.id,target)).idempotent);
  assert.equal((await f.manager.createBindingRevision(f.id,bindingRequest)).design_id,other.design_id);
  const state=await f.workspace();
  assert.equal(state.current_design_id,null);
  assert.deepEqual(state.active_design_ids,[first.design_id,other.design_id]);
  for(const revision of [first,other]){
    const draft=revision.candidates.BACKEND[0];
    await f.manager.editCandidate(f.id,revision.design_id,draft.candidate_id,{revision:revision.revision,content:draft.content});
  }
});
