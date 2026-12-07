import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { NativeDshManager } from '../server/native-dsh/manager.mjs';
import { nativeDshRoute } from '../server/native-dsh/routes.mjs';
import { contentHash } from '../server/cases/excel.mjs';
import { registeredRunEvidence } from '../server/native-dsh/reruns.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const contentSha = 'a'.repeat(64);
const pause = () => new Promise(resolve => setTimeout(resolve, 5));
async function until(predicate) { for (let i = 0; i < 200; i++) { if (predicate()) return; await pause(); } throw Error('TEST_TIMEOUT'); }

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-dsh-reruns-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^native-dsh-reruns-/);
    await fs.rm(root, { recursive: true, force: true });
  });
  const projectId = `project-${randomUUID()}`, sourceTaskId = `native-${randomUUID()}`, sourceRunId = `run-${randomUUID()}`;
  const content = { external_id: 'TC-001', title: '冻结用例', steps: [{ order: 1, action: '原动作', expected: '原预期' }] };
  const project = { project_id: projectId, cases: [{ case_id: 'case-one', current_version: 1, versions: [{ version: 1, content_sha256: contentSha, content }] }] };
  const sourceDirectory = path.join(root, projectId, 'runs', sourceRunId), entry = 'specs/TC-001.spec.mjs';
  await fs.mkdir(path.join(sourceDirectory, 'snapshot/specs'), { recursive: true });
  const script = 'export const frozen = "original";', helper = 'export const helper = "old version";';
  const files = [{ path: entry, bytes: Buffer.byteLength(script), sha256: digest(script) }, { path: 'helper.mjs', bytes: Buffer.byteLength(helper), sha256: digest(helper) }];
  const manifest = { entry, case_id: 'TC-001', purpose: 'case', script_sha256: digest(script), bundle_sha256: digest(JSON.stringify(files)), files };
  const contents = { 'source-manifest.json': JSON.stringify(manifest), [`snapshot/${entry}`]: script, 'snapshot/helper.mjs': helper };
  const artifacts = [];
  for (const [relative_path, value] of Object.entries(contents)) {
    await fs.writeFile(path.join(sourceDirectory, relative_path), value);
    artifacts.push({ id: `${sourceRunId}-${digest(relative_path).slice(0, 24)}`, kind: relative_path.startsWith('snapshot/') ? 'script' : 'report', relative_path,
      name: path.basename(relative_path), sha256: digest(value), bytes: Buffer.byteLength(value) });
  }
  const environmentIdentity = { environment_id: 'env-one', configuration_sha256: 'e'.repeat(64) };
  const original = { id: sourceTaskId, project_id: projectId, status: 'COMPLETED', environment_id: 'env-one', environment_identity: environmentIdentity,
    created_at: '2026-10-15T00:00:00.000Z', items: [{ case_id: 'case-one', case_version: 1, content_sha256: contentSha, external_id: 'TC-001', formal_entry: entry, content, status: 'PASSED' }],
    runs: [{ id: sourceRunId, case_id: 'case-one', external_id: 'TC-001', case_version: 1, case_content_sha256: contentSha,
      status: 'PASSED', entry, purpose: 'case', counts_for_case: true, script_sha256: manifest.script_sha256, bundle_sha256: manifest.bundle_sha256,
      started_at: '2026-10-15T00:00:01.000Z', finished_at: '2026-10-15T00:00:02.000Z', artifacts }] };
  const sessionFile = path.join(root, projectId, 'session.json');
  await fs.writeFile(sessionFile, JSON.stringify({ project_id: projectId, session_id: 'session-preserved', tasks: [original] }));
  let authValid = true, protectedCount = 0, otherActive = false, executeImpl;
  const executions = [];
  const manager = new NativeDshManager({ root, workspaceRoot: path.join(root, 'never-use-workspace'),
    caseStore: { getProject: async id => id === projectId ? structuredClone(project) : null },
    projectEnvironments: { assert: async (id, kind, environmentId) => {
      assert.equal(id, projectId); assert.equal(kind, 'ui'); assert.equal(environmentId, 'env-one'); return { ui_identity: environmentIdentity };
    } },
    buildManager: { browserExecutable: 'fake.exe', developmentEnvironments: [{ id: 'env-one', normal_url: 'http://sut.invalid', auth_requirement: { environment_id: 'env-one', role: 'tester' } }],
      authSessions: {
        check: async () => ({ status: authValid ? 'VALID' : 'INVALID', session_version: 'auth-v1' }),
        beginTaskProtection: () => { protectedCount++; return () => { protectedCount--; }; },
        stateForExecution: async () => ({ cookies: [], origins: [] }),
        attachEndpoint() { assert.fail('frozen rerun does not need a model exploration browser'); }
      } },
    client: { available: false, run() { assert.fail('frozen rerun must never call DSH/model'); } }, otherActive: () => otherActive,
    execute: async args => {
      executions.push(args);
      if (executeImpl) return executeImpl(args);
      assert.equal(args.workspace, undefined); assert.equal(args.frozenSource.runDirectory, sourceDirectory);
      assert.equal(args.identity.executed_case_id, 'case-one'); assert.equal(args.frozenCaseContent.steps[0].expected, '原预期');
      await fs.cp(sourceDirectory, args.runDirectory, { recursive: true });
      return { status: 'FAILED', error: 'REAL_ASSERTION_FAILED', started_at: '2026-10-15T02:00:00.000Z', finished_at: '2026-10-15T02:00:01.000Z',
        script_sha256: manifest.script_sha256, bundle_sha256: manifest.bundle_sha256,
        artifacts: artifacts.map(file => ({ ...file, id: file.id.slice(sourceRunId.length + 1) })), evidence_status: 'INCOMPLETE',
        step_coverage: { complete: false, items: [{ order: 1, execution_status: 'FAILED' }] } };
    }
  });
  const selection = { source_task_id: sourceTaskId, source_run_id: sourceRunId, case_id: 'case-one', case_version: 1,
    content_sha256: contentSha, script_sha256: manifest.script_sha256, bundle_sha256: manifest.bundle_sha256 };
  const input = () => ({ request_id: randomUUID(), allow_execution: true, items: [structuredClone(selection)], timeout_minutes: 1 });
  return { root, manager, projectId, project, original, sessionFile, sourceDirectory, manifest, selection, input, executions,
    setAuth: value => { authValid = value; }, setBusy: value => { otherActive = value; }, setExecute: value => { executeImpl = value; },
    setEnvironmentHash: value => { environmentIdentity.configuration_sha256 = value; },
    protectedCount: () => protectedCount };
}

test('preflight and frozen rerun require no model, preserve source, append actual failure, and are idempotent', async t => {
  const f = await fixture(t), before = await fs.readFile(f.sessionFile), sourceBefore = await fs.readFile(path.join(f.sourceDirectory, 'snapshot/helper.mjs'));
  const preview = await f.manager.previewRerun(f.projectId, { items: [f.selection] });
  assert.equal(preview.allowed, true); assert.equal(preview.model_calls, 0); assert.equal(f.executions.length, 0);
  assert.deepEqual(await fs.readFile(f.sessionFile), before);
  const input = {...f.input(), software_version:'release-12'}, task = await f.manager.createRerun(f.projectId, input);
  await f.manager.completion;
  const saved = await f.manager.get(f.projectId, task.id);
  assert.equal(saved.kind, 'FROZEN_SCRIPT_RERUN'); assert.equal(saved.model_calls, 0); assert.equal(saved.status, 'PARTIAL');
  assert.equal(saved.software_version, 'release-12'); assert.equal(saved.runs[0].software_version, 'release-12');
  assert.equal(saved.environment_snapshot.base_url, 'http://sut.invalid/');
  assert.equal(saved.environment_snapshot.project_id, f.projectId);
  assert.equal(saved.runs[0].status, 'FAILED'); assert.equal(saved.runs[0].source_run_id, f.selection.source_run_id);
  assert.equal(saved.runs[0].evidence_status, 'INCOMPLETE'); assert.equal(f.executions.length, 1); assert.equal(f.protectedCount(), 0);
  assert.equal((await f.manager.createRerun(f.projectId, input)).id, task.id); assert.equal(f.executions.length, 1);
  await assert.rejects(f.manager.createRerun(f.projectId, { ...input, timeout_minutes: 2 }), /REQUEST_CONFLICT/);
  const stored = JSON.parse(await fs.readFile(f.sessionFile)); assert.deepEqual(stored.tasks[0], f.original);
  assert.deepEqual(await fs.readFile(path.join(f.sourceDirectory, 'snapshot/helper.mjs')), sourceBefore);
  assert.equal(stored.session_id, 'session-preserved');
  const console = await f.manager.console(f.projectId);
  assert.equal(console.records[0].environment_binding.base_url, 'http://sut.invalid/');
  assert.equal(console.records[0].execution_kind, 'FROZEN_SCRIPT_RERUN'); assert.equal(console.records[0].status, 'FAILED');
  assert.equal(console.records[0].evidence_status, 'INCOMPLETE'); assert.equal(console.records[0].step_coverage.items[0].execution_status, 'FAILED');
});

test('frozen rerun records its original environment when configuration changes during login check', async t => {
  const f = await fixture(t);
  const original = f.manager.buildManager.developmentEnvironments[0];
  original.name = '复跑原环境';
  let releaseCheck, reportCheckStarted, first = true;
  const pendingCheck = new Promise(resolve => { releaseCheck = resolve; });
  const checkStarted = new Promise(resolve => { reportCheckStarted = resolve; });
  f.manager.buildManager.authSessions.check = async () => {
    if (first) { first = false; reportCheckStarted(); await pendingCheck; }
    return { status: 'VALID', session_version: 'auth-v1' };
  };
  const input = f.input();
  const creating = f.manager.createRerun(f.projectId, input);
  await checkStarted;
  assert.deepEqual(await f.manager.requestReceipt(f.projectId,input.request_id),{status:'STARTING',task:null});
  original.name = '旧对象被修改';
  original.normal_url = 'http://changed.invalid';
  f.manager.buildManager.developmentEnvironments[0] = { ...original, name: '替换后的环境' };
  releaseCheck();
  const task = await creating;
  assert.equal((await f.manager.requestReceipt(f.projectId,input.request_id)).task.id,task.id);
  await f.manager.completion;
  const saved = await f.manager.get(f.projectId, task.id);
  assert.equal(saved.environment_snapshot.name, '复跑原环境');
  assert.equal(saved.environment_snapshot.base_url, 'http://sut.invalid/');
  assert.equal(saved.environment_identity.environment_id, 'env-one');
  assert.equal(saved.environment_identity.configuration_sha256, 'e'.repeat(64));
  assert.equal(saved.model_calls, 0);
});

test('preflight rejects stale case, source hash, foreign source, diagnostics, changed environment and invalid login', async t => {
  const f = await fixture(t);
  for (const [change, reason] of [[{ case_version: 2 }, 'NATIVE_DSH_CASE_CHANGED'], [{ bundle_sha256: 'b'.repeat(64) }, 'NATIVE_DSH_RERUN_SOURCE_CHANGED'],
    [{ source_task_id: `native-${randomUUID()}` }, 'NATIVE_DSH_RERUN_SOURCE_NOT_FOUND']]) {
    assert.equal((await f.manager.previewRerun(f.projectId, { items: [{ ...f.selection, ...change }] })).reason, reason);
  }
  f.setAuth(false); assert.equal((await f.manager.previewRerun(f.projectId, { items: [f.selection] })).reason, 'NATIVE_DSH_LOGIN_REQUIRED');
  await assert.rejects(f.manager.createRerun(f.projectId, f.input()), /LOGIN_REQUIRED/); f.setAuth(true);
  f.project.cases[0].current_version = 2; assert.equal((await f.manager.previewRerun(f.projectId, { items: [f.selection] })).reason, 'NATIVE_DSH_CASE_CHANGED');
  f.project.cases[0].current_version = 1;
  f.setEnvironmentHash('f'.repeat(64)); assert.equal((await f.manager.previewRerun(f.projectId, { items: [f.selection] })).reason, 'NATIVE_DSH_ENVIRONMENT_CHANGED');
  f.setEnvironmentHash('e'.repeat(64));
  const stored = JSON.parse(await fs.readFile(f.sessionFile)); stored.tasks[0].runs[0].purpose = 'diagnostic'; await fs.writeFile(f.sessionFile, JSON.stringify(stored));
  assert.equal((await f.manager.previewRerun(f.projectId, { items: [f.selection] })).reason, 'NATIVE_DSH_RERUN_FORMAL_SOURCE_REQUIRED');
  assert.equal(f.executions.length, 0);
});

test('source mutation after preflight blocks startup and never falls back to workspace', async t => {
  const f = await fixture(t), input = f.input();
  assert.equal((await f.manager.previewRerun(f.projectId, input)).allowed, true);
  await fs.writeFile(path.join(f.sourceDirectory, 'snapshot/helper.mjs'), 'mutated frozen file');
  await assert.rejects(f.manager.createRerun(f.projectId, input), /SOURCE_FILE_MISMATCH/);
  assert.equal(f.executions.length, 0); assert.equal((await f.manager.load(f.projectId)).tasks.length, 1);
});

test('rerun shares busy protection and cancellation releases only confirmed execution', async t => {
  const f = await fixture(t);
  f.setBusy(true); await assert.rejects(f.manager.createRerun(f.projectId, f.input()), /NATIVE_DSH_BUSY/); f.setBusy(false);
  f.setExecute(args => new Promise(resolve => args.signal.addEventListener('abort', () => resolve({ status: 'CANCELLED', artifacts: [], finished_at: new Date().toISOString() }), { once: true })));
  const task = await f.manager.createRerun(f.projectId, f.input()); await until(() => f.executions.length === 1);
  await assert.rejects(f.manager.createRerun(f.projectId, f.input()), /NATIVE_DSH_BUSY/);
  assert.equal(f.protectedCount(), 1); await f.manager.stop(f.projectId, task.id); await f.manager.completion;
  assert.equal((await f.manager.get(f.projectId, task.id)).status, 'CANCELLED'); assert.equal(f.protectedCount(), 0); assert.equal(f.manager.active, null);
});

test('unconfirmed execution retains STOP_UNCONFIRMED lock and login protection', async t => {
  const f = await fixture(t);
  f.setExecute(async () => ({ status: 'ERROR', stop_unconfirmed: true, artifacts: [], error: 'PROCESS_STOP_UNCONFIRMED' }));
  const task = await f.manager.createRerun(f.projectId, f.input()); await f.manager.completion;
  assert.equal((await f.manager.get(f.projectId, task.id)).status, 'STOP_UNCONFIRMED');
  assert.equal(f.manager.active.unconfirmed, true); assert.equal(f.protectedCount(), 1); assert.equal(f.manager.storageFault, true);
  f.manager.active.release(); assert.equal(f.protectedCount(), 0);
});

test('registered evidence remaps file references consistently and rerun routes enforce mutation gate', async () => {
  const result = registeredRunEvidence({ error: 'video', tests: [{ actual: 'video' }], artifacts: [{ id: 'video', relative_path: 'video.webm' }], files: [{ file_id: 'video' }], window_recording: { file_id: 'video' },page_recording:{file_ids:['video']} }, 'run-owned');
  assert.equal(result.files[0].file_id, result.artifacts[0].id); assert.equal(result.window_recording.file_id, result.artifacts[0].id);assert.equal(result.page_recording.file_ids[0],result.artifacts[0].id);
  assert.equal(result.error, 'video'); assert.equal(result.tests[0].actual, 'video');
  for (const [suffix, method] of [['reruns/preflight', 'previewRerun'], ['reruns', 'createRerun']]) {
    let called = false, status;
    const args = { request: { method: 'POST' }, response: {}, url: new URL(`http://127.0.0.1/api/case-library/projects/project-one/native-dsh/${suffix}`),
      manager: { [method]: async (id, input) => { called = true; assert.equal(id, 'project-one'); assert.deepEqual(input, { items: [] }); return {}; } },
      sendJson: (_, value) => { status = value; }, readJsonBody: async () => ({ items: [] }), trustedMutation: () => false };
    await nativeDshRoute(args); assert.equal(status, 403); assert.equal(called, false);
    await nativeDshRoute({ ...args, trustedMutation: () => true }); assert.equal(called, true); assert.equal(status, suffix.includes('preflight') ? 200 : 202);
  }
});

test('a failed STOPPING write still aborts immediately and dispatches no further item', async t => {
  const f=await fixture(t);
  const accept=f.manager.acceptTask.bind(f.manager);
  f.manager.acceptTask=(value,task)=>{task.items.push({...task.items[0],case_id:'second'});return accept(value,task);};
  f.setExecute(({signal})=>new Promise(resolve=>signal.addEventListener('abort',()=>resolve({status:'CANCELLED',artifacts:[]}))));
  const task=await f.manager.createRerun(f.projectId,f.input());
  await until(()=>f.executions.length===1);
  const save=f.manager.save.bind(f.manager);
  f.manager.save=value=>{
    if(value.tasks.at(-1).status==='STOPPING')throw Error('STOP_WRITE_FAILED');
    return save(value);
  };
  const stopping=f.manager.stop(f.projectId,task.id);
  assert.equal(f.manager.active.stopRequested,true);
  assert.equal(f.executions[0].signal.aborted,true);
  await assert.rejects(stopping,/STOP_WRITE_FAILED/);
  await f.manager.completion;
  const saved=await f.manager.get(f.projectId,task.id);
  assert.equal(saved.status,'CANCELLED');assert.equal(saved.items[1].status,'NOT_RUN');
  assert.equal(f.executions.length,1);
});

test('a terminal write contains the entire outcome and exposes a storage fault on failure', async t=>{
  const f=await fixture(t), save=f.manager.save.bind(f.manager);
  let writes=0;
  f.manager.save=value=>{
    const task=value.tasks.at(-1);
    if(task.kind==='FROZEN_SCRIPT_RERUN' && task.status==='PARTIAL'){
      writes++;
      assert.ok(task.finished_at);assert.ok(Number.isFinite(task.elapsed_ms));
      assert.ok(task.stage);assert.equal(task.error,null);
      throw Error('DISK_FULL');
    }
    return save(value);
  };
  const task=await f.manager.createRerun(f.projectId,f.input());
  await assert.rejects(f.manager.completion,/DISK_FULL/);
  assert.equal(writes,1);assert.equal(f.manager.storageFault,true);
  assert.equal(f.manager.lastDiagnostic.task_id,task.id);
  assert.equal(f.manager.lastDiagnostic.phase,'SAVE_TERMINAL_STATE');
  assert.equal((await f.manager.get(f.projectId,task.id)).finished_at,undefined);
});

test('shutdown during the acceptance write interrupts the receipt without starting a child',async t=>{
  const f=await fixture(t), save=f.manager.save.bind(f.manager);
  f.manager.save=async value=>{
    await save(value);
    if(value.tasks.at(-1).kind==='FROZEN_SCRIPT_RERUN')f.manager.shutdownRequested=true;
  };
  const task=await f.manager.createRerun(f.projectId,f.input());
  assert.equal(task.status,'INTERRUPTED');assert.ok(task.finished_at);
  assert.equal((await f.manager.get(f.projectId,task.id)).status,'INTERRUPTED');
  assert.equal(f.executions.length,0);
});

test('matching job clearance releases retained protection exactly once',async t=>{
  const f=await fixture(t);
  const owner={wrapper_pid:417,wrapper_started_utc_ticks:'631000000000',stop_event:'Local-test-'+randomUUID(),meta_path:path.join(f.root,'job.json')};
  f.setExecute(async ({onOwnedProcess})=>{await onOwnedProcess(owner);return {status:'ERROR',stop_unconfirmed:true,artifacts:[]};});
  const task=await f.manager.createRerun(f.projectId,f.input());await f.manager.completion;
  assert.equal(f.protectedCount(),1);
  const meta={schema:'workbench/owned-process-meta-v1',...owner,status:'STOPPED',job_cleared:true};
  await fs.writeFile(owner.meta_path,JSON.stringify({...meta,wrapper_started_utc_ticks:'2'}));
  assert.equal((await f.manager.stop(f.projectId,task.id)).status,'STOP_UNCONFIRMED');
  await fs.writeFile(owner.meta_path,JSON.stringify(meta));
  const [a,b]=await Promise.all([f.manager.reconcileStop(f.projectId,task.id),f.manager.stop(f.projectId,task.id)]);
  assert.equal(a.status,'CANCELLED');assert.equal(b.status,'CANCELLED');
  assert.equal(f.manager.active,null);assert.equal(f.protectedCount(),0);assert.equal(f.manager.storageFault,false);
  await f.manager.update(f.projectId,task.id,t=>{t.status='STOPPING';});
  await f.manager.init();
  assert.equal((await f.manager.get(f.projectId,task.id)).status,'INTERRUPTED');
});

test('shutdown while preflight is pending drains the request without creating a receipt',async t=>{
  const f=await fixture(t), input=f.input();
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  const sessions=f.manager.buildManager.authSessions,check=sessions.check;
  sessions.check=async scope=>{entered.resolve();await release.promise;return check(scope);};
  const pending=f.manager.createRerun(f.projectId,input);await entered.promise;
  const shutdown=f.manager.shutdown();release.resolve();
  await assert.rejects(pending,/SERVICE_STOPPING/);await shutdown;
  assert.deepEqual(await f.manager.requestReceipt(f.projectId,input.request_id),{status:'NOT_FOUND',task:null});
  assert.equal(f.executions.length,0);
});

for (const stopAt of [1, 2]) {
  test('low disk at ' + (stopAt === 1 ? 'task' : 'item') + ' admission reports pending and completed counts', async t => {
    const f = await fixture(t);
    let calls = 0;
    f.manager.diskPreflight = async () => ++calls < stopAt ? { ok: true } : { ok: false, code: 'LOW_DISK', free_bytes: 100, required_bytes: 200 };
    const task = await f.manager.createRerun(f.projectId, f.input());
    await f.manager.completion;
    const saved = await f.manager.get(f.projectId, task.id);
    assert.equal(saved.error, 'LOW_DISK');
    assert.equal(saved.disk_budget.completed_count, 0);
    assert.equal(saved.disk_budget.pending_count, 1);
    assert.equal(saved.items[0].reason, 'LOW_DISK');
    assert.equal(f.executions.length, 0);
  });
}

test('low disk between two items retains the first verdict and skips only the pending item', async t => {
  const f = await fixture(t);
  const accept = f.manager.acceptTask.bind(f.manager);
  f.manager.acceptTask = (session, task) => {
    task.items.push({ ...task.items[0], case_id: 'second' });
    return accept(session, task);
  };
  f.manager.diskPreflight = async () => f.executions.length
    ? { ok: false, code: 'LOW_DISK', free_bytes: 100, required_bytes: 200 } : { ok: true };
  const task = await f.manager.createRerun(f.projectId, f.input());
  await f.manager.completion;
  const saved = await f.manager.get(f.projectId, task.id);
  assert.equal(saved.status, 'PARTIAL');
  assert.equal(saved.items[0].status, 'FAILED');
  assert.equal(saved.items[1].reason, 'LOW_DISK');
  assert.equal(saved.disk_budget.completed_count, 1);
  assert.equal(saved.disk_budget.pending_count, 1);
  assert.equal(f.executions.length, 1);
});

test('evidence stage is visible to polling without rewriting the session', async t => {
  const f = await fixture(t);
  f.setExecute(async ({ onProgress, identity }) => {
    const before = await fs.readFile(f.sessionFile);
    onProgress({ type: 'stage', stage: 'GENERATING_EVIDENCE' });
    const current = await f.manager.progress(f.projectId, identity.source_task_id);
    assert.equal(current.stage, 'GENERATING_EVIDENCE');
    assert.equal(current.current_item.status, 'RUNNING');
    assert.deepEqual(await fs.readFile(f.sessionFile), before);
    return { status: 'PASSED', artifacts: [], evidence_status: 'INCOMPLETE' };
  });
  const task = await f.manager.createRerun(f.projectId, f.input());
  await f.manager.completion;
  const saved = await f.manager.get(f.projectId, task.id);
  assert.equal(saved.runs[0].status, 'PASSED');
  assert.notEqual(saved.stage, 'GENERATING_EVIDENCE');
});

test('explicit and project preflight scale to 501 cases and dispatch one serial parent with fresh source checks', async t => {
  const f = await fixture(t), {manager, projectId, project} = f;
  const selections = [f.selection];
  for (let i = 1; i <= 500; i++) {
    const external_id = 'TC-' + (1000 + i), case_id = 'case-' + i;
    const content = {...project.cases[0].versions[0].content, external_id, case_type:'UI', status:'CONFIRMED'};
    const content_sha256 = contentHash(content), entry = 'specs/' + external_id + '.spec.mjs';
    const script = Buffer.from('export default ' + i), script_sha256 = digest(script);
    const manifest = [{path:entry, bytes:script.length, sha256:script_sha256}], bundle_sha256 = digest(JSON.stringify(manifest));
    const id = 'imported-script-' + digest(entry);
    const pkg = {schema:'workbench/script-package-v1', runtime:'PLAYWRIGHT', case_content_sha256:content_sha256, entry,
      manifest, files:[{path:entry, content_base64:script.toString('base64')}], script_sha256, bundle_sha256};
    project.cases.push({case_id, current_version:1, versions:[{version:1, content, content_sha256, imported_scripts:[{id, package:pkg}]}]});
    selections.push({source_kind:'IMPORTED_SCRIPT', source_draft_id:id, case_id, case_version:1, content_sha256, script_sha256, bundle_sha256});
  }
  project.cases.push({case_id:'missing', current_version:1, versions:[]});
  // Keep the large fixture in memory. Real manifests, content hashes, manager admission and dispatch are exercised.
  const session = await manager.load(projectId);
  manager.loadSession = async () => session;
  manager.save = async () => {};
  manager.diskPreflight = async () => ({ok:true});
  manager.console = () => assert.fail('reruns must never scan the full console');
  let reads = 0, auth = 0, probes = 0;
  manager.caseStore.getProject = async () => { reads++; return project; };
  manager.buildManager.authSessions.check = async () => { auth++; return {status:'VALID', session_version:'v1'}; };
  manager.buildManager.developmentEnvironments[0].check = async () => { probes++; };
  manager.projectEnvironments.binding = async () => ({ui_environment_id:'env-one'});
  const preflight = async body => {
    reads = auth = probes = 0;
    const result = await manager.previewRerun(projectId, body);
    assert.equal(result.allowed, true, result.reason);
    assert.deepEqual([reads, auth, probes], [1, 1, 1]);
    return result;
  };
  for (const count of [1,20,21,501]) assert.equal((await preflight({items:selections.slice(0,count)})).items.length, count);
  await assert.rejects(manager.previewRerun(projectId,{items:[]}), /CASES_INVALID/);
  await assert.rejects(manager.previewRerun(projectId,{items:[f.selection,{...f.selection,case_version:2}]}), /CASES_INVALID/);
  const preview = await preflight({scope:'project'});
  assert.deepEqual(preview.skipped, [{case_id:'missing',reason:'NATIVE_DSH_RERUN_SOURCE_NOT_FOUND'}]);
  const dispatched = [], parents = new Set();
  let executing = 0;
  f.setExecute(async ({identity}) => {
    assert.equal(++executing, 1);
    parents.add(identity.source_task_id);
    dispatched.push(identity.executed_case_id);
    await Promise.resolve();
    executing--;
    return {status:'PASSED', artifacts:[], evidence_status:'COMPLETE'};
  });
  const input = {scope:'project', allow_execution:true, request_id:randomUUID(), environment_identity:preview.environment_identity};
  await assert.rejects(manager.createRerun(projectId,{...input, selection_sha256:'stale'}), /SOURCE_CHANGED/);
  probes = auth = 0;
  const task = await manager.createRerun(projectId, {...input, selection_sha256:preview.selection_sha256});
  await manager.completion;
  assert.equal(session.tasks.at(-1).status, 'COMPLETED');
  assert.deepEqual([...parents], [task.id]);
  assert.deepEqual(dispatched, selections.map(row => row.case_id));
  assert.equal(probes, 1 + selections.length);
  assert.equal(auth, 1);
});

test('mutation between admission and dispatch blocks the individual run without rescanning history',async t=>{
  const f=await fixture(t);
  f.manager.console=()=>assert.fail('unexpected full console');
  let checks=0;
  f.manager.diskPreflight=async()=>{
    if(++checks===2)await fs.writeFile(path.join(f.sourceDirectory,'snapshot/helper.mjs'),'changed before dispatch');
    return {ok:true};
  };
  const task=await f.manager.createRerun(f.projectId,f.input());
  await f.manager.completion;
  const saved=await f.manager.get(f.projectId,task.id);
  assert.equal(f.executions.length,0);
  assert.equal(saved.runs[0].error,'SOURCE_FILE_MISMATCH');
});
