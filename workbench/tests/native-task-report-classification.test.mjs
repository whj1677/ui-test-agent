import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {NativeDshManager} from '../server/native-dsh/manager.mjs';
import {nativeReportRecords} from '../server/native-dsh/report-records.mjs';
import {ReportSnapshots} from '../server/report-snapshots.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-task-report-'));
  t.after(async()=>{
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));
    assert.match(path.basename(root),/^native-task-report-/);
    await fs.rm(root,{recursive:true,force:true});
  });
  const content={external_id:'UI-1',title:'冻结用例',case_type:'UI',steps:[{order:1,action:'读取',expected:'值正确'}]};
  const contentSha=hash(JSON.stringify(content));
  const project={project_id:`project-${randomUUID()}`,name:'报告',cases:[{case_id:'case-ui',current_version:1,versions:[{version:1,content_sha256:contentSha,content}]}]};
  const caseStore={getProject:async id=>id===project.project_id?structuredClone(project):null};
  const manager=new NativeDshManager({root,caseStore,client:{run(){assert.fail('no model calls');}},execute(){assert.fail('no script execution');}});
  const task={id:`native-${randomUUID()}`,project_id:project.project_id,status:'COMPLETED',items:[{case_id:'case-ui',case_version:1,content_sha256:contentSha,external_id:'UI-1',content,status:'PASSED'}],runs:[]};
  const save=()=>manager.save({schema:'workbench/native-dsh-v1',project_id:project.project_id,tasks:[task]});
  const add=async({at='2026-10-31T01:00:00Z',purpose='case',status='PASSED',legacy=false}={})=>{
    const id=`run-${randomUUID()}`,entry=purpose==='diagnostic'?'diagnostic.mjs':'specs/UI-1.spec.mjs';
    const script='export const frozen = true;';
    const files=[{path:entry,sha256:hash(script),bytes:Buffer.byteLength(script)}];
    const dir=path.join(manager.directory(project.project_id),'runs',id);
    await fs.mkdir(path.dirname(path.join(dir,'snapshot',entry)),{recursive:true});
    await fs.writeFile(path.join(dir,'snapshot',entry),script);
    const manifest={entry,case_id:'UI-1',script_sha256:hash(script),bundle_sha256:hash(JSON.stringify(files)),files,...(legacy?{}:{purpose})};
    await fs.writeFile(path.join(dir,'source-manifest.json'),JSON.stringify(manifest));
    const artifacts=[['source-manifest.json',JSON.stringify(manifest)],['snapshot/'+entry,script]].map(([relative_path,bytes])=>({id:randomUUID(),relative_path,sha256:hash(bytes),bytes:Buffer.byteLength(bytes),kind:'script'}));
    const run={id,case_id:'case-ui',status,started_at:at,finished_at:at,script_sha256:manifest.script_sha256,bundle_sha256:manifest.bundle_sha256,evidence_status:'COMPLETE',artifacts,...(legacy?{}:{entry,purpose,counts_for_case:purpose==='case'})};
    task.runs.push(run);return {run,dir};
  };
  const reports=new ReportSnapshots({root:path.join(root,'reports'),caseStore,records:id=>nativeReportRecords(manager,id),nativeTask:(id,taskId)=>manager.get(id,taskId)});
  const snapshot=request_id=>reports.create(project.project_id,{scope:'native_task',task_id:task.id,request_id});
  return {root,project,manager,task,save,add,reports,snapshot};
}

test('real manager reclassification blocks an older task pass and preserves existing snapshots',async t=>{
  const f=await fixture(t),old=await f.add();await f.save();
  const prior=await f.snapshot('prior-valid-pass');
  assert.equal(prior.counts.passed,1);
  const html=await f.reports.html(prior.report_id,f.project.project_id);
  const newer=await f.add({at:'2026-10-31T02:00:00Z',status:'FAILED'});
  newer.run.entry='../broken.mjs';
  // Deliberately reorder storage: timestamps must still choose the newer attempt.
  f.task.runs.reverse();await f.save();
  const sessionFile=path.join(f.manager.directory(f.project.project_id),'session.json');
  const persisted=await fs.readFile(sessionFile,'utf8');
  const projected=await f.manager.get(f.project.project_id,f.task.id);
  assert.equal(projected.runs.find(r=>r.id===newer.run.id).purpose,'unclassified');
  assert.equal(f.task.runs.find(r=>r.id===newer.run.id).purpose,'case');
  assert.deepEqual((await nativeReportRecords(f.manager,f.project.project_id)).map(r=>r.run_id),[old.run.id]);
  const latest=await f.snapshot('newer-invalid-entry');
  assert.equal(latest.counts.passed,0);assert.equal(latest.counts.incomplete,1);
  assert.equal(latest.entries[0].state,'INCOMPLETE');assert.equal(latest.entries[0].evidence_status,'INCOMPLETE');
  assert.equal(latest.entries[0].run_id,null);assert.equal(latest.entries[0].source_run_id,newer.run.id);
  assert.equal(latest.entries[0].reason,'NATIVE_RUN_CLASSIFICATION_UNAVAILABLE');
  assert.equal(latest.entries[0].result,'INCOMPLETE');assert.equal(latest.entries[0].source_run_status,'FAILED');
  assert.equal(latest.counts.executed,0);assert.equal(latest.counts.failed,0);assert.equal(latest.counts.not_run,0);
  assert.equal(await fs.readFile(sessionFile,'utf8'),persisted);
  assert.deepEqual(await f.snapshot('prior-valid-pass'),prior);
  assert.equal(await f.reports.html(prior.report_id,f.project.project_id),html);
});

test('confirmed diagnostics are excluded but missing historical manifests block fallback',async t=>{
  const f=await fixture(t),old=await f.add();
  await f.add({at:'2026-10-31T02:00:00Z',purpose:'diagnostic',status:'FAILED'});await f.save();
  const diagnostic=await f.snapshot('confirmed-diagnostic');
  assert.equal(diagnostic.counts.passed,1);assert.equal(diagnostic.entries[0].run_id,old.run.id);
  const historical=await f.add({at:'2026-10-31T03:00:00Z',legacy:true});
  // Missing files use a fresh run directory without a manifest, avoiding deletion.
  historical.run.id=`run-${randomUUID()}`;await f.save();
  assert.equal((await f.manager.get(f.project.project_id,f.task.id)).runs.at(-1).purpose,'unclassified');
  const missing=await f.snapshot('historical-manifest-missing');
  assert.equal(missing.counts.passed,0);assert.equal(missing.counts.incomplete,1);
  assert.equal(missing.entries[0].source_run_id,historical.run.id);
  assert.equal(missing.entries[0].reason,'NATIVE_RUN_CLASSIFICATION_UNAVAILABLE');
  assert.equal(missing.entries[0].result,'INCOMPLETE');assert.equal(missing.entries[0].source_run_status,'PASSED');assert.equal(missing.entries[0].state,'INCOMPLETE');
  assert.equal(missing.counts.executed,0);assert.equal(missing.counts.failed,0);assert.equal(missing.counts.not_run,0);
});

test('an invalid diagnostic cannot establish exclusion and foreign tasks cannot produce a report',async t=>{
  const f=await fixture(t);await f.add();
  const diagnostic=await f.add({at:'2026-10-31T02:00:00Z',purpose:'diagnostic',status:'FAILED'});
  diagnostic.run.entry='../invalid.mjs';await f.save();
  const unknown=await f.snapshot('unconfirmed-diagnostic');
  assert.equal(unknown.counts.passed,0);assert.equal(unknown.entries[0].state,'INCOMPLETE');
  assert.equal(unknown.entries[0].reason,'NATIVE_RUN_CLASSIFICATION_UNAVAILABLE');
  assert.equal(unknown.entries[0].result,'INCOMPLETE');assert.equal(unknown.entries[0].source_run_status,'FAILED');
  assert.equal(unknown.counts.executed,0);assert.equal(unknown.counts.failed,0);assert.equal(unknown.counts.not_run,0);assert.equal(unknown.counts.incomplete,1);
  const html=await f.reports.html(unknown.report_id,f.project.project_id);
  assert.match(html,/证据不完整/);assert.doesNotMatch(html,/此范围尚未执行|原始执行：失败|原始执行：未执行/);
  assert.match(html,/(?:记录|来源|原始)[^。<]{0,30}(?:原始|记录|状态)[^。<]{0,30}(?:<[^>]+>)*失败/,'retain the recorded source status with provenance');
  const card=(html.match(/<details id="case-0"[\s\S]*?<\/article>/)?.[0]||'').replace(/<[^>]+>/g,' ');
  assert.ok(card);assert.doesNotMatch(card,/原始执行：\s*不完整/,'the synthesized result is not the source status');
  assert.match(card,/(?:用途|身份|分类|归属)[^。\n]{0,30}(?:无法|未能|尚未|未)(?:核验|确认|分类|归类)|(?:无法|未能|尚未|未)(?:核验|确认|分类|归类)[^。\n]{0,30}(?:用途|身份|分类|归属)|(?:缺少|不足|无法|不能)[^。\n]{0,30}(?:确认|核验)[^。\n]{0,10}(?:是否正式|用途)/,'recorded status has an explicit unverified-purpose warning');
  f.task.project_id=`project-${randomUUID()}`;await f.save();
  assert.deepEqual(await nativeReportRecords(f.manager,f.project.project_id),[]);
  await assert.rejects(f.snapshot('foreign-task-rejected'),/REPORT_TASK_NOT_IN_PROJECT/);
});

test('confirmed formal failure with missing source remains executed and failed as well as incomplete',async t=>{
  const f=await fixture(t);await f.add();
  const failed=await f.add({at:'2026-10-31T02:00:00Z',status:'FAILED'});
  failed.run.id=`run-${randomUUID()}`;await f.save();
  const report=await f.snapshot('formal-failure-no-source');
  assert.equal(report.entries[0].result,'FAILED');assert.equal(report.entries[0].evidence_status,'INCOMPLETE');
  assert.equal(report.entries[0].run_id,failed.run.id);assert.equal(Object.hasOwn(report.entries[0],'source_run_status'),false);
  assert.equal(report.counts.executed,1);assert.equal(report.counts.failed,1);assert.equal(report.counts.not_run,0);assert.equal(report.counts.passed,0);
  assert.equal(report.entries[0].state,'INCOMPLETE');assert.equal(report.counts.incomplete,1);
});

test('undated historical attempts retain append order and a later confirmed run resolves the block',async t=>{
  const f=await fixture(t);await f.add();
  const unknown=await f.add({legacy:true});unknown.run.id=`run-${randomUUID()}`;
  for(const run of f.task.runs){delete run.started_at;delete run.finished_at;}
  await f.save();
  const blocked=await f.snapshot('undated-unknown-attempt');
  assert.equal(blocked.counts.passed,0);assert.equal(blocked.entries[0].source_run_id,unknown.run.id);
  const confirmed=await f.add({at:'2026-10-31T03:00:00Z'});await f.save();
  const resolved=await f.snapshot('confirmed-after-unknown');
  assert.equal(resolved.counts.passed,1);assert.equal(resolved.entries[0].run_id,confirmed.run.id);
});

test('native reports preserve a preflight error without retrying or counting an older pass',async t=>{
  const f=await fixture(t),failed=await f.add({status:'ERROR'});
  failed.run.error='NATIVE_CASE_NOT_EXECUTED';
  await f.save();
  const unstarted=await f.snapshot('case-never-started');
  assert.equal(unstarted.counts.not_run,1);
  assert.equal(unstarted.counts.failed,0);
  assert.equal(unstarted.entries[0].reason,failed.run.error);
  assert.equal(unstarted.entries[0].source_run_id,failed.run.id);
  assert.equal((await nativeReportRecords(f.manager,f.project.project_id))[0].status,'NOT_RUN');

  await f.add({at:'2026-10-31T00:00:00Z'});
  await f.save();
  const protectedCase=await f.snapshot('prior-business-run');
  assert.equal(protectedCase.entries[0].source_run_id,failed.run.id);
  assert.equal(protectedCase.entries[0].result,'INCOMPLETE');
  assert.equal(protectedCase.counts.incomplete,1);
  assert.equal(protectedCase.counts.passed,0);
  assert.equal(protectedCase.counts.failed,0);
  assert.equal(protectedCase.counts.not_run,0);
  assert.equal((await nativeReportRecords(f.manager,f.project.project_id))[0].status,'INCOMPLETE');
  assert.deepEqual(await f.snapshot('case-never-started'),unstarted);
});

test('report and console agree on both timeout spellings and process errors',async t=>{
  const f=await fixture(t),{run}=await f.add();
  for (const status of ['TIMED_OUT','TIMEDOUT','ERROR']) {
    run.status=status;
    await f.save();
    const report=await f.snapshot('failed-'+status);
    const {tasks}=await f.manager.console(f.project.project_id,{summary:true});
    assert.equal(report.counts.failed,1);
    assert.equal(report.counts.executed,1);
    assert.equal(tasks[0].summary.failed_count,1);
    assert.equal(tasks[0].summary.formal_executed_count,1);
    assert.deepEqual(tasks[0].remaining_case_ids,[]);
  }
});
