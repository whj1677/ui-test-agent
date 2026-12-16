import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { snapshotSources, collectArtifacts, rejectSymlinkPath, inside } from './executor.mjs';
import { executionPurpose } from './execution-purpose.mjs';
import { redact } from './transcript.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sameSha = (a, b) => typeof a === 'string' && typeof b === 'string' && /^[a-f0-9]{64}$/i.test(a) && a.toLowerCase() === b.toLowerCase();
const blockerCodes = new Set(['MISSING_AUTHORIZED_TEST_DATA', 'TEST_DATA_UNVERIFIED', 'TARGET_UNAVAILABLE', 'LOGIN_REQUIRED', 'OTHER_PRECONDITION']);
export const REGISTER_EXISTING_DRAFT = 'REGISTER_EXISTING_DRAFT';
export const EXECUTE_RESPONSE_TIMEOUT_MS = 750_000; // 540s runner + 150s replay + 60s persistence

export async function prepareExistingDraftWorkspace(source, workspace, item) {
  if (inside(path.resolve(source), path.resolve(workspace)) || inside(path.resolve(workspace), path.resolve(source))) throw Error('NATIVE_DRAFT_DIRECTORY_UNSAFE');
  await rejectSymlinkPath(path.resolve(source)); await rejectSymlinkPath(path.resolve(workspace));
  try { if (!(await fs.stat(path.join(source, item.formal_entry))).isFile()) throw Error('NATIVE_ENTRY_NOT_IN_SOURCE_BUNDLE'); }
  catch (error) { if (error.code === 'ENOENT') throw Error('NATIVE_ENTRY_NOT_IN_SOURCE_BUNDLE'); throw error; }
  await fs.mkdir(workspace, { recursive: true });
  const manifest = await snapshotSources(path.resolve(source), path.resolve(workspace), item.formal_entry);
  return { script_sha256: manifest.script_sha256, bundle_sha256: manifest.bundle_sha256 };
}

function boundItem(project, task, input) {
  const item = task.items.find(row => row.case_id === input.case_id);
  if (!item) throw Error('NATIVE_DSH_CASE_NOT_IN_TASK');
  const current = project?.cases.find(row => row.case_id === item.case_id);
  const version = current?.versions.find(row => row.version === current.current_version);
  if (!version || current.current_version !== input.case_version || item.case_version !== input.case_version ||
    !sameSha(item.content_sha256, input.content_sha256) || !sameSha(version.content_sha256, input.content_sha256) ||
    version.content.status !== 'CONFIRMED' || version.content.case_type !== 'UI') throw Error('NATIVE_DSH_CASE_CHANGED');
  executionPurpose({ entry: input.entry, purpose: 'case' }, item);
  if (input.entry !== item.formal_entry) throw Error('NATIVE_DSH_FORMAL_ENTRY_MISMATCH');
  return item;
}

export function registerNativeDraft(manager, projectId, taskId, input, authorization) {
  const active = manager.active;
  const authorized = () => manager.authorized(projectId, taskId, authorization) && manager.active === active;
  if (!authorized() || active.finishing) throw Error('NATIVE_DSH_DRAFT_NOT_AUTHORIZED');
  if (active.executePromise || active.draftPromise) throw Error('NATIVE_DSH_EXECUTOR_BUSY');
  const operation = async () => {
    if (!input || !/^[\w-]{8,100}$/.test(input.request_id || '') ||
      Object.keys(input).some(key => !['request_id', 'case_id', 'case_version', 'content_sha256', 'entry', 'draft_status', 'blocker'].includes(key))) throw Error('NATIVE_DSH_REQUEST_INVALID');
    if (!['UNEXECUTED', 'BLOCKED_PRECONDITION'].includes(input.draft_status)) throw Error('NATIVE_DSH_DRAFT_STATUS_INVALID');
    let blocker = null;
    if (input.draft_status === 'BLOCKED_PRECONDITION') {
      if (!blockerCodes.has(input.blocker?.code) || typeof input.blocker.summary !== 'string' || !input.blocker.summary.trim() || input.blocker.summary.length > 1200) throw Error('NATIVE_DSH_DRAFT_BLOCKER_REQUIRED');
      blocker = { code: input.blocker.code, summary: redact(input.blocker.summary.trim()), source: 'DSH_REPORTED', verification_status: 'NOT_VERIFIED' };
    } else if (input.blocker != null) throw Error('NATIVE_DSH_DRAFT_BLOCKER_INVALID');
    const task = await manager.get(projectId, taskId);
    if (task.project_id !== projectId || task.status !== 'RUNNING' || task.kind === 'FROZEN_SCRIPT_RERUN' || !active.workspace) throw Error('NATIVE_DSH_DRAFT_NOT_AUTHORIZED');
    const requestSha = hash(input), previous = task.drafts?.find(row => row.request_id === input.request_id);
    if (previous) {
      if (previous.request_sha256 !== requestSha) throw Error('NATIVE_DSH_REQUEST_CONFLICT');
      return previous;
    }
    if (task.missing_data_policy === 'FAIL_VERIFIED_ABSENCE' && blocker?.code === 'MISSING_AUTHORIZED_TEST_DATA') {
      throw Error('NATIVE_DSH_MISSING_DATA_REQUIRES_FORMAL_ASSERTION');
    }
    const item = boundItem(await manager.caseStore.getProject(projectId), task, input);
    const id = `draft-${randomUUID()}`, root = path.join(manager.directory(projectId), 'drafts', id), snapshot = path.join(root, 'snapshot');
    if (inside(path.resolve(active.workspace), path.resolve(root)) || inside(path.resolve(root), path.resolve(active.workspace))) throw Error('NATIVE_DRAFT_DIRECTORY_UNSAFE');
    await rejectSymlinkPath(path.resolve(active.workspace)); await rejectSymlinkPath(root);
    await fs.mkdir(path.dirname(root), { recursive: true }); await fs.mkdir(root); await fs.mkdir(snapshot);
    const manifest = await snapshotSources(path.resolve(active.workspace), snapshot, input.entry);
    if (task.kind === REGISTER_EXISTING_DRAFT && (!sameSha(manifest.script_sha256, item.existing_source?.script_sha256) ||
        !sameSha(manifest.bundle_sha256, item.existing_source?.bundle_sha256))) throw Error('NATIVE_DSH_EXISTING_SOURCE_CHANGED');
    const created_at = new Date().toISOString();
    await fs.writeFile(path.join(root, 'source-manifest.json'), JSON.stringify({ ...manifest, entry: input.entry, purpose: 'draft',
      case_id: item.external_id, project_id: projectId, task_id: taskId, case_version: item.case_version,
      content_sha256: item.content_sha256, created_at }, null, 2), { flag: 'wx' });
    const artifacts = (await collectArtifacts(root)).map(file => ({ ...file, id: `${id}-${file.id}` }));
    const draft = { schema: 'workbench/native-dsh-draft-v1', operation: 'REGISTER_DRAFT', id, project_id: projectId, task_id: taskId,
      request_id: input.request_id, request_sha256: requestSha, created_at, case_id: item.case_id, external_id: item.external_id,
      case_version: item.case_version, content_sha256: item.content_sha256, entry: input.entry,
      draft_status: input.draft_status, blocker, execution_status: 'NOT_RUN', evidence_status: 'NOT_CAPTURED', counts_for_case: false,
      script_sha256: manifest.script_sha256, bundle_sha256: manifest.bundle_sha256, artifacts };
    await manager.update(projectId, taskId, async stored => {
      if (!authorized() || stored.status !== 'RUNNING') throw Error('NATIVE_DSH_DRAFT_NOT_AUTHORIZED');
      boundItem(await manager.caseStore.getProject(projectId), stored, input);
      (stored.drafts ||= []).push(draft);
    });
    return structuredClone(draft);
  };
  active.draftPromise = operation();
  return active.draftPromise.finally(() => { active.draftPromise = null; });
}

export const nativeTimeoutMessages = {
  NATIVE_DSH_NO_PROGRESS_TIMEOUT: '原生 DSH 长时间没有执行进展，已停止本次任务。',
  NATIVE_DSH_APPROVAL_TIMEOUT: '原生 DSH 等待审批超时，已停止当前回合。',
  NATIVE_DSH_TASK_DEADLINE_EXCEEDED: '整个任务已达到总时限，已停止并保留已有结果。',
};

export function nativeTaskOutcome(task, result, active) {
  if (active.unconfirmed) return 'STOP_UNCONFIRMED';
  if (active.controller.signal.aborted) return active.controller.signal.reason === 'timeout' ? 'TIMED_OUT' : 'CANCELLED';
  if (result.error === 'LOW_DISK') return task.runs.length ? 'PARTIAL' : 'BLOCKED';
  const latest = new Map((task.drafts || []).map(draft => [draft.case_id, draft]));
  const blocked = task.items.filter(item => latest.get(item.case_id)?.draft_status === 'BLOCKED_PRECONDITION').length;
  if (result.error === 'NATIVE_DSH_SYSTEM_CIRCUIT_OPEN') return task.runs.length || blocked ? 'PARTIAL' : 'FAILED';
  if (Object.hasOwn(nativeTimeoutMessages,result.error)) return 'TIMED_OUT';
  if (result.error) return 'FAILED';
  if (task.runs.length) {
    const evidence = new Map(task.runs.filter(run => run.counts_for_case).map(run => [run.case_id, run.evidence_status]));
    return task.items.every(item => item.status === 'PASSED' && evidence.get(item.case_id) !== 'INCOMPLETE') ? 'COMPLETED' : 'PARTIAL';
  }
  if (blocked && blocked === task.items.length) return 'BLOCKED';
  if (task.kind === REGISTER_EXISTING_DRAFT && latest.size && task.items.every(item => latest.has(item.case_id))) return 'COMPLETED';
  return blocked ? 'PARTIAL' : 'FAILED';
}

export function nativeTaskHelper(endpoint, token, { registrationOnly = false, manualTimeouts = {} } = {}) {
  return `import { readFile } from 'node:fs/promises';
const args=process.argv.slice(2),register=args[0]==='register-draft',finish=args[0]==='finish-batch';
${registrationOnly ? "if(!register)throw Error('NATIVE_DSH_EXECUTION_DISABLED');" : ''}
if(register)args.shift();
const option=name=>{const i=args.indexOf(name);return i<0?undefined:args[i+1];};
let body={request_id:option('--request-id')||crypto.randomUUID(),case_id:args[0],entry:args[1]};
if(finish){
 const task=JSON.parse(await readFile(new URL('./current-task.json',import.meta.url),'utf8'));
 body={batch_number:task.batch_number};
}else if(register){
 const task=JSON.parse(await readFile(new URL('./current-task.json',import.meta.url),'utf8'));
 const item=task.cases.find(row=>row.case_id===args[0]||row.external_id===args[0]);
 if(!item)throw Error('NATIVE_DSH_CASE_NOT_IN_TASK');
 const code=option('--blocked-code');
 body={...body,case_id:item.case_id,case_version:item.case_version,content_sha256:item.content_sha256,draft_status:code?'BLOCKED_PRECONDITION':'UNEXECUTED',...(code?{blocker:{code,summary:option('--reason')}}:{})};
}else body.purpose=args[2]==='--diagnostic'?'diagnostic':args[2]||'case';
const url=${JSON.stringify(endpoint)}+(finish?'/finish':register?'/drafts':'/execute');
const headers={'Content-Type':'application/json','Authorization':${JSON.stringify('Bearer ' + token)}};
const timeout=register||finish?30_000:(${JSON.stringify(manualTimeouts)}[body.case_id]??${EXECUTE_RESPONSE_TIMEOUT_MS});
// A long execution can outlast the default HTTP header wait. Never retry a mutation.
const {request}=await import('node:http');
const response=await new Promise((resolve,reject)=>{
  const req=request(url,{method:'POST',headers},resolve);
  const timer=setTimeout(()=>req.destroy(Error('MANUAL_EXECUTION_RESPONSE_TIMEOUT')),timeout);
  req.on('close',()=>clearTimeout(timer));
  req.on('error',reject);
  req.end(JSON.stringify(body));
});
let text='';
for await(const chunk of response.setEncoding('utf8'))text+=chunk;
const result=JSON.parse(text);console.log(JSON.stringify(result,null,2));
const ok=response.statusCode>=200&&response.statusCode<300;
process.exit(ok&&(finish?result.operation==='BATCH_FINISHED':register?result.operation==='REGISTER_DRAFT'&&result.execution_status==='NOT_RUN':result.status==='PASSED')?0:1);
`;
}
