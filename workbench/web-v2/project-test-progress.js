import { describeError, isErrorCode } from './error-messages.js';
import {historyHref} from './test-history.js';
import {manualCheckController} from './manual-check-ui.js';
import { renderTestProgress, openTestProgress, updateTestProgress, closeTestProgress } from './test-progress.js';

const activeStates = new Set(['CREATED','PENDING','QUEUED','STARTING','PREPARING','RUNNING','STOPPING','STOP_UNCONFIRMED']);
const terminalStates = new Set(['FINISHED','COMPLETED','PARTIAL','BLOCKED','FAILED','CANCELLED','INTERRUPTED','TIMED_OUT','TIMEDOUT','NOT_RUN']);
const failures = new Set(['FAILED','ERROR','TIMED_OUT','TIMEDOUT']);
const publicEvents = new Set(['progress','tool/call','tool/result','approval/asked','approval/decided','turn/start','turn/end']);
const status = row => row.state || row.status;
const id = row => row.batch_id || row.task_id || row.id;
const active = row => activeStates.has(status(row));
const date = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN',{hour12:false}) : '';
const latestFirst = (a,b) => (Date.parse(b.started_at || b.created_at) || 0) - (Date.parse(a.started_at || a.created_at) || 0);

export function chooseTestRecord(tasks, batches) {
  const list = [...tasks, ...batches.filter(batch => batch.state !== 'PREVIEW')].sort(latestFirst);
  return list.find(active) || list[0] || null;
}

function progressTone(state, {running,registered,batch,total,passed,failed,blocked,summary}) {
  if (state==='STOP_UNCONFIRMED') return 'unknown';
  if (running) return 'running';
  if (['FAILED','TIMED_OUT','TIMEDOUT'].includes(state)) return 'failed';
  if (state==='BLOCKED' || (total>0 && blocked===total)) return 'blocked';
  if (['PARTIAL','CANCELLED','INTERRUPTED'].includes(state)) return 'partial';
  if (registered && state==='COMPLETED') return 'done';
  if (batch && ['FINISHED','COMPLETED'].includes(state)) {
    return total>0 && failed===0 && passed===total ? 'done' : 'partial';
  }
  if (state==='COMPLETED') {
    if (!summary) return 'unverified';
    return total>0 && passed===total && summary.unverified_count===0 ? 'done' : 'partial';
  }
  return 'unknown';
}

export function testProgressView(row, incomplete=false, verified=null) {
  const unknown = {tone:'unknown', headline:'测试状态暂未取得', stage:'正在核对项目记录', activity:'', currentCase:'', source:'项目测试',
    total:null,executed:null,passed:null,failed:null,blocked:null,started:'',ended:'',updated:'',notes:''};
  if (!row) return incomplete ? unknown : {...unknown,tone:'idle',headline:'本项目还没有测试任务',stage:'尚未开始',activity:'开始测试后，这里会显示当前阶段和用例进展。'};
  const batch = Boolean(row.batch_id), state=status(row), running=active(row), registered=row.kind==='REGISTER_EXISTING_DRAFT';
  const diagnostic=batch && row.mode==='diagnostic';
  const source = batch ? (row.mode==='diagnostic'?'诊断批次':'普通测试批次') : registered ? '稿件登记' : row.kind==='FROZEN_SCRIPT_RERUN' ? '脚本复跑' : '前端测试';
  if (!running && (incomplete || !terminalStates.has(state))) return {...unknown, stage:'部分状态尚未确认', activity:'等待取得完整的项目测试记录。'};
  const rows=Array.isArray(row.items)?row.items:null;
  const drafts=new Map((row.drafts || []).map(d => [d.case_id,d]));
  const hasRuns=Array.isArray(row.runs), lastRuns=new Map();
  for (const r of row.runs || []) if (r.purpose !== 'diagnostic') lastRuns.set(r.case_id,r);
  let passed=0,failed=0,blocked=0,unverified=0;
  for (const item of rows || []) {
    let result;
    if (batch) result=item.state==='FINISHED'?item.result:null;
    else if (hasRuns) {
      const r=lastRuns.get(item.case_id);
      result=r?.purpose==='case' && r.counts_for_case===true && r.evidence_preflight?.business_execution_started!==false ? r.status : null;
    } else result=item.status;
    if (!registered && !diagnostic && result==='PASSED') passed++;
    else if (!registered && !diagnostic && failures.has(result)) failed++;
    else if (!batch && result==='INCOMPLETE') unverified++;
    else if (batch ? item.state==='BLOCKED' : item.status==='NOT_RUN' && (item.draft_status || drafts.get(item.case_id)?.draft_status)==='BLOCKED_PRECONDITION') blocked++;
  }
  const executionOverview=row.execution_overview || null;
  const summary=verified?.state==='verified' ? verified.summary : null;
  const total=summary?.selected_count ?? executionOverview?.selected_count ?? rows?.length ?? null;
  let executed=null, notRun=null;
  if (summary) {
    ({formal_executed_count:executed, passed_count:passed, failed_count:failed,
      blocked_count:blocked, not_run_count:notRun, unverified_count:unverified}=summary);
  } else if (!rows || (!running && row.results_unverified) || verified) {
    passed=failed=unverified=null;
    if (!rows) blocked=null;
  } else {
    executed=passed+failed;
    notRun=total-executed-blocked-unverified;
  }
  const tone=progressTone(state,{running,registered,batch,total,passed,failed,blocked,summary});
  const toneLabel=({TIMEDOUT:'已超时',TIMED_OUT:'已超时',CANCELLED:'已取消',INTERRUPTED:'已中断'})[state]
    || (tone==='done' && !registered ? '全部通过' : '');
  const label={STOP_UNCONFIRMED:'停止尚未确认',STOPPING:'正在停止测试',QUEUED:'测试已排队',PENDING:'测试等待开始',PREPARING:'正在准备测试',CANCELLED:'上次测试已取消',INTERRUPTED:'上次测试已中断',FAILED:'上次测试失败',TIMED_OUT:'上次测试已超时',TIMEDOUT:'上次测试已超时',PARTIAL:'上次测试部分完成',NOT_RUN:'上次测试未执行'};
  const headline=registered?(running?'正在登记稿件 · 未执行测试':'上次稿件登记已结束'):label[state] || (running?'正在测试':tone==='blocked'?'上次测试已阻塞':failed?'上次测试已结束，有失败用例':'上次测试已结束');
  const current=rows?.find(i=>(i.state||i.status)==='RUNNING');
  const event=(row.events||[]).filter(e=>publicEvents.has(e.type) && typeof e.summary==='string' && e.summary.trim()).at(-1);
  const context={disk_budget:row.disk_budget,turn_reason_kind:row.turn_reason_kind,turn_error_code:row.turn_error_code};
  const message=event?.summary.trim();
  const latestActivity=(event?.is_error || isErrorCode(message) ? describeError(message,context) : message)?.slice(0,320);
  const genericStage=running?(current?'执行用例':'等待执行进展'):tone==='blocked'?'前置条件未满足':'任务已结束';
  const reportedStage = isErrorCode(row.stage) ? describeError(row.stage,context) : row.stage;
  const stage=state==='STOP_UNCONFIRMED'?'正在核对进程是否已停止':reportedStage || ({QUEUED:'等待执行器',STOPPING:'等待当前操作停止',PENDING:'等待开始',PREPARING:'准备运行环境',CANCELLED:'已取消',INTERRUPTED:'已中断'}[state] || genericStage);
  const batchText=row.batch_progress?.total ? `第 ${row.batch_progress.current}/${row.batch_progress.total} 批` : '';
  const action=running ? (row.pending_approvals?.length?'正在等待权限确认。':latestActivity || (current?'执行所示用例，等待下一次结果。':'等待执行器报告具体动作。'))
    : tone==='blocked' && blocked ? `有 ${blocked} 条用例缺少执行条件，可在测试记录中查看逐条原因。` : '';
  const activity=[batchText,row.error && describeError(row.error,context),action].filter(Boolean).join(' · ');
  const verificationState=verified?.state ?? null;
  const notes=[
    incomplete && '另一路测试状态暂未取得。',
    diagnostic && '本批执行诊断，结果计数只统计正式测试。',
    verificationState==='loading' && '正在核验正式执行结果与冻结脚本…',
    verificationState==='error' && '正式结果暂未核验完成，请打开测试记录查看权威计数。',
    !verificationState && !running && row.results_unverified && !registered && '历史结果尚未核验，请打开测试记录查看正式计数。',
  ].filter(Boolean).join(' ');
  const remaining=summary ? verified.remaining_case_ids : row.remaining_case_ids;
  const linkable=row.project_id && id(row);
  const waiting=row.manual_checks?.some(check=>check.status==='WAITING');
  return {manualTask:waiting?{project_id:row.project_id,id:id(row),manual_checks:row.manual_checks}:null,tone:waiting?'blocked':tone,toneLabel,headline:waiting?'等待人工确认':!running && !registered ? '当前未在测试 · '+headline : headline,source,stage,activity,currentCase:running&&current?[current.external_id||current.case_id,current.title||current.content?.title].filter(Boolean).join(' · '):'',
    scopeLabel: !batch && !registered && (executionOverview || row.results_unverified) ? '已选' : (running ? '本次' : '上次') + (registered ? '登记' : '测试'),
    total,executed,passed,failed,blocked,notRun,unverified,executionOverview,verificationState,batchText,notes,
    historyHref:linkable && historyHref(row,{type:batch?'batch':'native',id:id(row)}),
    resumeHref:linkable && !batch && `#/projects/${encodeURIComponent(row.project_id)}/native-dsh?resume_task=${encodeURIComponent(id(row))}`,
    resumable:summary ? verified.resumable : row.resumable, remainingCount:remaining?.length,
    started:date(row.started_at||row.created_at),ended:date(row.finished_at),updated:date(row.finished_at||event?.at||row.updated_at)};
}

export function workbenchProgressView(health) {
  const base={...testProgressView(null,true),source:'整个工作台'};
  if (!health || health.native_dsh?.state_unconfirmed || health.run_storage_error) return {...base,stage:'等待确认运行状态'};
  if (health.native_dsh?.active_task_id) return {...base,tone:'running',headline:'前端任务进行中',stage:'正在读取任务进展'};
  if (health.active_batch_id || health.active_run_id || health.backend?.run_id) return {...base,tone:'running',headline:'正在测试',stage:health.active_batch_id?'正在执行测试批次':'正在执行测试用例',activity:'进入对应项目可查看该次测试的记录。'};
  if (health.active_build_task_id || health.active_script_operation_id || health.active_backend_generation_batch_id) return {...base,headline:'正在处理测试脚本',stage:'脚本任务进行中',activity:'当前尚未取得该任务的用例执行进度。'};
  if (health.native_dsh?.starting || health.preparing) return {...base,headline:'正在准备任务',stage:'等待执行器确认任务类型'};
  if (health.status!=='ready') return {...base,stage:'服务状态待确认'};
  return {...base,tone:'idle',headline:'当前没有测试在运行',stage:'执行器空闲',activity:'打开项目可查看上次测试结果或开始测试。'};
}

// Keep the progress dialog independent of the app's page redraws and the submission confirmation dialog.
export function trackProjectTests(host, api) {
  const manual=manualCheckController(api);
  let project=null, scope, timer, sequence=0, current, view, fingerprint='', lastHealth=null, healthKey='', readingGlobal=false;
  let pendingStop=null, stopFailure=null, waiting=false;
  const taskPath = record => '/api/case-library/projects/'+encodeURIComponent(record.project_id)+'/'+
    (record.batch_id?'batches/':'native-dsh/tasks/')+encodeURIComponent(id(record));
  const verifiedCache=new Map();
  let dialogScope, incomplete=false;

  function currentView() {
    return testProgressView(current,incomplete,current && verifiedCache.get(taskPath(current)));
  }
  async function maybeVerifyOpenDialog() {
    if (!document.getElementById('test-progress-dialog')?.open || !dialogScope || !current || current.batch_id || active(current) || !current.results_unverified ||
        current.kind==='REGISTER_EXISTING_DRAFT') return;
    const path=taskPath(current);
    if (verifiedCache.has(path)) return;
    const {signal}=dialogScope, projectId=current.project_id, taskId=id(current);
    verifiedCache.set(path,{state:'loading'});
    let data;
    try {
      data=await api(`/api/case-library/projects/${encodeURIComponent(projectId)}/native-dsh/console?view=summary&task_id=${encodeURIComponent(taskId)}`,
        {signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])});
    } catch {
      // Show the same retryable state for a transport failure or an incomplete response.
      data=null;
    }
    if (signal.aborted) return;
    const task=data?.project_id===projectId && data.tasks?.find(t=>t.task_id===taskId && (!t.project_id || t.project_id===projectId));
    if (task?.summary) {
      const {summary,remaining_case_ids,resumable}=task;
      verifiedCache.set(path,{state:'verified',summary,remaining_case_ids,resumable});
    } else verifiedCache.delete(path);
    if (current && taskPath(current)===path) {
      paintView(testProgressView(current,incomplete,verifiedCache.get(path) || {state:'error'}));
    }
  }
  function paintCurrent(partial=false,pollFailed=false,manualTask) {
    incomplete=partial;
    void maybeVerifyOpenDialog();
    paint(currentView(),pollFailed,manualTask);
  }
  const paint=(next, pollFailed=false, manualTask=next.manualTask)=>{
    waiting=manual.update(manualTask,pollFailed);
    if(waiting)closeTestProgress();
    paintView(next);
  };
  const paintView=next=>{
    const path=current?.project_id && taskPath(current);
    const canStop=Boolean(path && active(current) && /^(native-|batch-)/.test(id(current)) && current.kind!=='REGISTER_EXISTING_DRAFT');
    view={...next,canStop,stopDisabled:pendingStop===path || ['STOPPING','STOP_UNCONFIRMED'].includes(current && status(current)),
      stopError:stopFailure?.path===path ? stopFailure?.message : ''};
    const key=JSON.stringify([view,waiting]);
    if (key===fingerprint) return;
    fingerprint=key;
    const focused=host.contains(document.activeElement);
    host.innerHTML=renderTestProgress(next)+(waiting?'<button class="button primary manual-open" data-open-manual-check>处理人工确认</button>':'');
    if(focused)host.querySelector('[data-open-test-progress]')?.focus({preventScroll:true});
    if(document.getElementById('test-progress-dialog')?.open)updateTestProgress(view);
  };
  function showProgress() {
    dialogScope ??= new AbortController();
    openTestProgress(view,{onStop,onClose:({restoreFocus})=>{
      dialogScope.abort();
      dialogScope=null;
      verifiedCache.clear();
      if (current) paintView(currentView());
      if(restoreFocus && !host.hidden && document.activeElement===document.body)host.querySelector('[data-open-test-progress]')?.focus({preventScroll:true});
    }});
    void maybeVerifyOpenDialog();
    if (current) paintView(currentView());
  }
  host.onclick=event=>{
    if(event.target.closest('[data-open-manual-check]')){manual.open();return;}
    if (event.target.closest('[data-open-test-progress]') && view) showProgress();
  };
  function observeTransition(record) {
    if (record && current && active(current) && id(record) === id(current) && terminalStates.has(status(record))) {
      window.dispatchEvent(new CustomEvent('workbench-test-finished', {
        detail:{projectId:record.project_id, taskId:id(record), status:status(record)},
      }));
    }
  }
  async function onStop() {
    const record=current;
    if (!view?.canStop || view.stopDisabled || !record) return;
    const path=taskPath(record), lifetime=scope;
    const sameTask=()=>scope===lifetime && current?.project_id===record.project_id && id(current)===id(record);
    pendingStop=path;stopFailure=null;paintView(view);
    try {
      await api(path+'/stop',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
    } catch(error) {
      if(sameTask()){
        stopFailure={path,message:'停止未确认：'+describeError(error)};
        paintView(view);
      }
    } finally {
      if(sameTask())await refresh(true);
      if(scope===lifetime && pendingStop===path) {
        pendingStop=null;
        if(sameTask())paintView(view);
      }
    }
  }
  async function refresh(lookupOnly=false) {
    if (!project) return;
    clearTimeout(timer);
    const request=++sequence, base='/api/case-library/projects/'+encodeURIComponent(project);
    const options={signal:AbortSignal.any([scope.signal,AbortSignal.timeout(12000)])};
    let delay=45000;
    try {
      if(lookupOnly && current) {
        const record=current;
        const response=await api(taskPath(record)+(record.batch_id?'':'?view=progress'),options);
        if(request!==sequence)return;
        const fresh=response?.batch || response;
        if(fresh?.project_id!==record.project_id || id(fresh)!==id(record))throw Error('PROGRESS_SCOPE_MISMATCH');
        observeTransition(fresh);
        current=fresh;paintCurrent();delay=active(fresh)?2500:4000;
      } else {
        const [native,ordinary]=await Promise.allSettled([api(base+'/native-dsh/tasks?view=summary',options),api(base+'/batches',options)]);
        if(request!==sequence)return;
        const okNative=native.status==='fulfilled'&&native.value.project_id===project&&Array.isArray(native.value.tasks);
        const okOrdinary=ordinary.status==='fulfilled'&&Array.isArray(ordinary.value.batches);
        const tasks=okNative?native.value.tasks:[], batches=okOrdinary?ordinary.value.batches.filter(b=>b.project_id===project):[];
        if (current && active(current)) observeTransition((current.batch_id?batches:tasks).find(row=>id(row)===id(current)));
        const waitingTask=tasks.find(task=>task.manual_checks?.some(check=>check.status==='WAITING'));
        current=waitingTask || (!okNative && waiting ? current : chooseTestRecord(tasks,batches));
        paintCurrent(!okNative||!okOrdinary,!okNative,waitingTask);
        if(!okNative)delay=3500;else if(current&&active(current))delay=120;
      }
    } catch { if(request===sequence)paintCurrent(true,true);delay=3500; }
    finally {if(request===sequence && project && project!=='@workbench')timer=setTimeout(()=>void refresh(Boolean(current&&active(current))),delay);}
  }
  window.addEventListener('workbench-manual-check-settled',()=>{if(project && project!=='@workbench')void refresh(true);else void health(lastHealth);});
  window.addEventListener('workbench-test-started',event=>{
    const {projectId,record}=event.detail||{};
    if(!project || projectId!==project || !record || record.project_id!==project || !id(record))return;
    if(waiting){void refresh();return;}
    clearTimeout(timer);sequence++;current=record;paintCurrent();
    if(!waiting)showProgress();
    void refresh(true);
  });
  async function health(value) {
    lastHealth=value;
    if (!project) return;
    const native=value?.native_dsh;
    if (project !== '@workbench') {
      const key=JSON.stringify([native?.project_id===project?native.active_task_id:null,value?.active_batch_id,Boolean(value)]);
      if (key!==healthKey) {
        const previous=healthKey; healthKey=key;
        if (previous) void refresh();
      }
      return;
    }
    const fallback=workbenchProgressView(value);
    const nativeId=!native?.state_unconfirmed && native?.project_id && native.active_task_id;
    const record=nativeId ? {project_id:native.project_id,id:nativeId}
      : value?.active_batch_project_id && value.active_batch_id ? {project_id:value.active_batch_project_id,batch_id:value.active_batch_id} : null;
    if(waiting && current && (!record || taskPath(current)!==taskPath(record)))return refresh(true);
    if (!record) {
      sequence++;current=null;paint(fallback,true);return;
    }
    if(readingGlobal)return;
    readingGlobal=true;
    const request=++sequence;
    try {
      const task=await api(taskPath(record)+(record.batch_id?'':'?view=progress'),
        {signal:AbortSignal.any([scope.signal,AbortSignal.timeout(10000)])});
      if(request!==sequence)return;
      if(task?.project_id!==record.project_id || id(task)!==id(record))throw Error('PROGRESS_SCOPE_MISMATCH');
      current=task;paintCurrent();
    } catch {
      if(request===sequence){
        if(current && taskPath(current)!==taskPath(record))current=null;
        if (current) paintCurrent(true,true); else paint(fallback,true);
      }
    }
    finally {readingGlobal=false;}
  }
  const enter=next=>{
    if(next===project) return;
    sequence++; clearTimeout(timer);scope?.abort();closeTestProgress({restoreFocus:false});
    manual.update(null);pendingStop=null;stopFailure=null;project=next;current=null;fingerprint='';healthKey='';host.hidden=!project;
    if(project){scope=new AbortController();paint(testProgressView(null,true));if(project==='@workbench')void health(lastHealth);else void refresh();}
    else {host.replaceChildren();view=null;}
  };
  return {enter, health};
}
