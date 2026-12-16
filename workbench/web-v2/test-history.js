import {esc} from './workflow.js';

const pending = new Set(['CREATED','QUEUED','STARTING','PREPARING','PENDING','RUNNING','STOPPING','STOP_UNCONFIRMED']);
const failures = new Set(['FAILED','TIMEDOUT','TIMED_OUT','ERROR']);
const time = value => value ? Date.parse(value) : NaN;
const sha = value => String(value || '').toLowerCase();
export const historyDate = value => Number.isFinite(time(value)) ? new Date(value).toLocaleString('zh-CN',{hour12:false}) : '未记录';
export function historyDuration(start, end, running=false, now=Date.now()) {
  const a=time(start), b=end ? time(end) : running ? now : NaN;
  if(!Number.isFinite(a)||!Number.isFinite(b)||b<a)return '未记录';
  const seconds=Math.floor((b-a)/1000);
  if(seconds<1)return '不足 1 秒';
  if(seconds<60)return `${seconds} 秒`;
  const minutes=Math.floor(seconds/60),rest=seconds%60;
  return minutes<60 ? `${minutes} 分 ${rest} 秒` : `${Math.floor(minutes/60)} 小时 ${minutes%60} 分`;
}
const kindLabel = task => task.kind==='FROZEN_SCRIPT_RERUN'?'已有脚本复跑':task.kind==='REGISTER_EXISTING_DRAFT'?'登记脚本（未运行）':'生成脚本并测试';
const stateLabel = state => ({COMPLETED:'已结束',PARTIAL:'部分完成',FAILED:'执行失败',CANCELLED:'已取消',INTERRUPTED:'已中断',BLOCKED:'已阻塞',TIMED_OUT:'已超时',TIMEDOUT:'已超时',STOPPING:'正在停止',STOP_UNCONFIRMED:'停止待确认'}[state] || (pending.has(state)?'进行中':'状态待核对'));
const runTime = row => time(row.finished_at || row.started_at || row.created_at) || 0;
const startedBusiness = row => row.error!=='NATIVE_CASE_NOT_EXECUTED' && row.business_execution_started!==false && row.evidence_preflight?.business_execution_started!==false;
const outcomeLabel = outcome => ({passed:'通过',failed:'失败',notRun:'未执行',running:'进行中',unverified:'待核验'}[outcome]);
const tone = outcome => ({passed:'success',failed:'danger',running:'warning',unverified:'warning'}[outcome] || 'neutral');
const base = project => `#/projects/${encodeURIComponent(project.project_id)}`;
export const historyHref = (project, entry) => `${base(project)}/batches?${entry.type==='native'?'native_task':'batch_id'}=${encodeURIComponent(entry.id)}`;

// Each row is scoped to the submitted task, version and content. Never borrow a later rerun.
export function nativeHistoryEntries(project, data) {
  if(data.project_id!==project.project_id || data.load_error)return [];
  return (data.tasks||[]).filter(task=>task.task_id && (!task.project_id || task.project_id===project.project_id)).map(task=>{
    const active=pending.has(task.status);
    const own=(data.records||[]).filter(row=>row.project_id===project.project_id && row.task_id===task.task_id);
    const cases=(task.items||[]).map(item=>{
      const matching=own.filter(row=>row.case_id===item.case_id && Number(row.case_version)===Number(item.case_version) && sha(row.content_sha256)===sha(item.content_sha256));
      // The console sends newest first, including attempts with identical timestamps.
      const attempts=matching.filter(row=>row.purpose!=='diagnostic').sort((a,b)=>runTime(b)-runTime(a));
      const latest=attempts[0];
      const run=latest?.purpose==='case' && latest.counts_for_case===true &&
        ['CURRENT','HISTORICAL'].includes(latest.binding_status) && startedBusiness(latest) ? latest : null;
      const version=project.cases?.find(c=>c.case_id===item.case_id)?.versions?.find(v=>Number(v.version)===Number(item.case_version));
      const status=active && task.counts && !latest ? item.status : run?.status;
      let outcome='notRun';
      if (status==='PASSED') outcome='passed';
      else if (failures.has(status)) outcome='failed';
      else if (status==='RUNNING' || !latest && active && item.status==='RUNNING') outcome='running';
      else if (attempts.some(startedBusiness)) outcome='unverified';
      return {...item,run,outcome,title:run?.title||version?.content?.title||item.external_id,
        attempts:attempts.length,elapsed:run?historyDuration(run.started_at,run.finished_at,run.status==='RUNNING'):'—',
        note:run?.failure_category==='MISSING_TEST_DATA'?'缺少必需测试数据':outcome==='unverified'?'运行记录尚未核验':outcome==='notRun'?(active?'等待执行':item.status==='BLOCKED'?'前置条件未满足':'本次没有正式执行结果'):'',
        href:run?`${base(project)}/cases/${encodeURIComponent(item.case_id)}?version=${encodeURIComponent(item.case_version)}&tab=results&native_run=${encodeURIComponent(run.run_id)}`:null};
    });
    const counts={passed:0,failed:0,notRun:0,running:0,unverified:0};
    cases.forEach(row=>counts[row.outcome]++);
    return {type:'native',id:task.task_id,created_at:task.created_at,finished_at:task.finished_at,active,status:task.status,
      label:stateLabel(task.status),kind:kindLabel(task),total:cases.length,cases,...counts,
      resumable:task.resumable,remaining_case_ids:task.remaining_case_ids,
      elapsed:historyDuration(task.created_at,task.finished_at,active),diagnostics:own.filter(row=>row.purpose==='diagnostic').length};
  });
}

function resultCounts(entry) {
  return `<span class="history-count passed">${entry.passed} 通过</span><span class="history-count failed${entry.failed===0?' is-zero':''}">${entry.failed} 失败</span><span class="history-count">${entry.notRun} 未执行</span>${entry.running?`<span class="history-count">${entry.running} 进行中</span>`:''}${entry.unverified?`<span class="history-count">${entry.unverified} 待核验</span>`:''}`;
}
export function historyListHtml(project, entries, {search='',status='all',page=1,loadError='',loading=false,updating=false,updatedAt=null}={}) {
  const all=[...entries].sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||'')));
  const term=search.trim().toLocaleLowerCase();
  const selected=all.filter(row=>(status==='all'||status==='running'&&row.active||status==='failed'&&row.failed>0||status==='notRun'&&row.notRun>0) &&
    (!term||[row.kind,historyDate(row.created_at),...(row.cases||[]).flatMap(c=>[c.external_id,c.title])].join(' ').toLocaleLowerCase().includes(term)));
  const pageCount=Math.max(1,Math.ceil(selected.length/15)),current=Math.min(Math.max(page,1),pageCount);
  const rows=selected.slice((current-1)*15,current*15);
  return `<div class="test-history"><header class="page-heading"><div><h1>测试记录</h1><p>按次查看测试范围、耗时和结果。</p></div><a class="button" data-nav href="${base(project)}/reports">测试报告</a></header>
    <nav class="v2-history-tabs" aria-label="结果查看方式"><a class="active" aria-current="page" data-nav href="${base(project)}/batches">按次查看</a><a data-nav href="${base(project)}/execution-list">按用例查看</a></nav>
    <p id="history-read-status" class="history-help" role="status" ${loading||updating||loadError?'':'hidden'}>${loading?'正在读取测试记录并核验结果，最多等待 15 秒…':updating?`正在更新；先显示 ${esc(historyDate(updatedAt))} 已读取的记录。`:loadError?`${loadError==='读取超时'?'读取超过 15 秒，已停止等待。':''}${updatedAt?'更新失败，保留上次已读取的记录。':'前端测试记录暂未读取，当前列表不完整。'}请重试。`:''}${loadError?' <button class="button small" id="history-retry">重新读取</button>':''}</p>
    <section class="history-surface" aria-label="历次测试"><form id="history-filter" class="history-toolbar"><label class="history-search"><span class="sr-only">搜索测试记录</span><input name="search" type="search" value="${esc(search)}" placeholder="搜索用例编号、名称或测试日期"></label><label><span class="sr-only">筛选测试记录</span><select name="status">${[['all','全部测试'],['running','进行中'],['failed','包含失败'],['notRun','包含未执行']].map(([value,label])=>`<option value="${value}" ${status===value?'selected':''}>${label}</option>`).join('')}</select></label><button class="button" type="submit">筛选</button><span class="history-total" role="status">${loading?'正在读取':loadError&&!all.length?'数量待核对':`${selected.length} 次测试`}</span></form>
    <div class="history-table-wrap"><table class="history-table"><thead><tr><th scope="col">开始时间 / 执行方式</th><th scope="col">本次用例</th><th scope="col">总耗时</th><th scope="col">测试结果</th><th scope="col">操作</th></tr></thead><tbody>${rows.map(entry=>`<tr><td><a class="history-date" data-nav href="${historyHref(project,entry)}">${esc(historyDate(entry.created_at))}</a><small>${esc(entry.kind)} · ${esc(entry.label)}</small></td><td><strong>${entry.total} 条</strong><small class="history-scope">${esc((entry.cases||[]).slice(0,3).map(c=>c.external_id).join('、'))}${entry.total>3?' 等':''}</small></td><td class="history-duration">${esc(entry.elapsed)}${entry.active?'<small>计时中</small>':''}</td><td><div class="history-counts">${resultCounts(entry)}</div></td><td><a class="history-open" data-nav href="${historyHref(project,entry)}">查看本次<span class="sr-only"> ${esc(historyDate(entry.created_at))}</span></a></td></tr>`).join('')||`<tr><td colspan="5"><div class="history-empty"><h2>${loading?'正在读取测试记录':loadError?'测试记录暂未取得':all.length?'没有匹配的测试记录':'还没有测试记录'}</h2><p>${loading?'记录核验完成后会显示在这里，可以继续切换页面。':loadError?'读取失败不会改变已有测试结果，请重新读取。':all.length?'调整关键词或结果筛选，查看其他测试。':'从工作台选择用例并开始测试，记录会保存在这里。'}</p>${loading||loadError?'':all.length?'<button class="button" type="button" id="history-reset">清除筛选</button>':`<a class="button" data-nav href="${base(project)}/native-dsh">准备并运行</a>`}</div></td></tr>`}</tbody></table></div>
    <footer class="history-footer"><span>每次提交独立保留，复跑会新增记录。</span><div><button class="button small" id="history-prev" ${current===1?'disabled':''}>上一页</button><span>${current} / ${pageCount}</span><button class="button small" id="history-next" ${current===pageCount?'disabled':''}>下一页</button></div></footer></section>
    <p class="history-help">总耗时按任务开始至结束计算，包含脚本准备与执行；时间缺失时显示“未记录”。</p><details class="batch-technical"><summary>较早的独立执行记录</summary><a data-nav href="${base(project)}/execution-records">查看未归入批次的历史记录</a></details></div>`;
}

export function nativeHistoryDetailHtml(project,entry,{filter='all'}={}) {
  const rows=entry.cases.filter(row=>filter==='all'||row.outcome===filter);
  const resume=entry.resumable && entry.remaining_case_ids?.length
    ? `<a class="button primary" data-nav href="${base(project)}/native-dsh?resume_task=${encodeURIComponent(entry.id)}">继续未执行用例（剩余 ${entry.remaining_case_ids.length} 条）</a>` : '';
  return `<div class="test-history"><a class="history-back" data-nav href="${base(project)}/batches">返回全部测试记录</a><header class="page-heading"><div><h1>本次测试</h1><p>${esc(historyDate(entry.created_at))} · ${esc(entry.kind)}</p></div><div class="actions">${resume}<a class="button" data-nav href="${base(project)}/reports?native_task=${encodeURIComponent(entry.id)}">生成本次报告</a></div></header>
    <section class="history-surface"><dl class="history-facts"><div><dt>任务状态</dt><dd>${esc(entry.label)}</dd></div><div><dt>本次范围</dt><dd>${entry.total} 条用例</dd></div><div><dt>总耗时${entry.active?' · 计时中':''}</dt><dd>${esc(entry.elapsed)}</dd></div><div><dt>结束时间</dt><dd>${entry.active?'尚未结束':esc(historyDate(entry.finished_at))}</dd></div></dl><div class="history-result-line">${resultCounts(entry)}</div></section>
    <section class="history-surface"><header class="history-toolbar"><h2>本次用例</h2><label><span class="sr-only">筛选本次用例结果</span><select id="history-case-filter">${[['all','全部结果'],['failed','失败'],['passed','通过'],['notRun','未执行'],['running','进行中'],['unverified','待核验']].map(([value,label])=>`<option value="${value}" ${filter===value?'selected':''}>${label}</option>`).join('')}</select></label></header><div class="history-table-wrap"><table class="history-table history-cases"><thead><tr><th scope="col">测试用例</th><th scope="col">结果</th><th scope="col">执行耗时</th><th scope="col">说明</th><th scope="col">操作</th></tr></thead><tbody>${rows.map(row=>`<tr><td><span class="history-case-id">${esc(row.external_id)} · v${esc(row.case_version)}</span><strong>${esc(row.title)}</strong></td><td><span class="badge ${tone(row.outcome)}">${outcomeLabel(row.outcome)}</span></td><td class="history-duration">${esc(row.elapsed)}${row.attempts>1?`<small>本次尝试 ${row.attempts} 次</small>`:''}</td><td>${esc(row.note||'—')}</td><td>${row.href?`<a class="history-open" data-nav href="${row.href}">结果与录像<span class="sr-only"> ${esc(row.external_id)}</span></a>`:'—'}</td></tr>`).join('')||'<tr><td colspan="5"><div class="history-empty">本次没有此类结果。可切换为“全部结果”。</div></td></tr>'}</tbody></table></div></section>
    <p class="history-help">用例耗时取本次任务内最近一次正式执行；多次尝试与诊断记录保留在下方。任务结束不代表用例通过。</p><div id="batch-action-error" role="alert"></div></div>`;
}
