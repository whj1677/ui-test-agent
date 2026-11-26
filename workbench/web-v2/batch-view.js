import {esc, stateLabel, batchReasons, remedyHtml} from './workflow.js';
import {loadNativeConsole,nativeTasksHtml,bindNativeConsole} from './native-console-view.js';
import {nativeHistoryEntries,historyListHtml,nativeHistoryDetailHtml,historyDuration,historyDate} from './test-history.js';

export function batchItemOutcome(item) {
  if(item.state==='RUNNING')return 'running';
  if(['CANCELLED','INTERRUPTED'].includes(item.state))return 'interrupted';
  if(item.state==='BLOCKED')return 'blocked';
  if(['NOT_RUN','QUEUED'].includes(item.state))return 'notStarted';
  if(item.state==='FINISHED' && item.result==='PASSED')return 'passed';
  if(item.state==='FINISHED' && ['FAILED','TIMEDOUT','TIMED_OUT','ERROR'].includes(item.result))return 'failed';
  return 'unknown';
}
export function batchSummary(batch) {
  const counts={total:batch.items.length,passed:0,failed:0,interrupted:0,blocked:0,notStarted:0,running:0,unknown:0};
  for(const item of batch.items)counts[batchItemOutcome(item)]++;
  counts.processed=counts.total-counts.notStarted-counts.running;
  return counts;
}
export function batchRemainingItems(batch) {
  return batch.items.filter(item=>['interrupted','notStarted'].includes(batchItemOutcome(item)));
}
// A retry must keep every original frozen execution identity; a partial list
// would let preflight select a different current candidate for the missing one.
function invalidRerunIdentity(item,projectId) {
  const required=['content_sha256','source_task_id','bundle_sha256','environment_id'];
  const s=item?.selection;
  return !s || typeof s!=='object' || s.project_id!==projectId || s.case_id!==item.case_id ||
    s.case_version!==item.case_version || !Number.isSafeInteger(s.candidate_version) || s.candidate_version<1 ||
    required.some(key=>typeof s[key]!=='string'||!s[key].trim());
}
export function batchRerunRequest(items,projectId) {
  if(!items.length || items.some(item=>invalidRerunIdentity(item,projectId)))return null;
  return {ids:items.map(item=>item.case_id),selections:items.map(item=>item.selection)};
}
const active=batch=>['QUEUED','RUNNING','STOPPING'].includes(batch.state);
const terminalStates=['COMPLETED','PARTIAL','FAILED','CANCELLED','TIMED_OUT','TIMEDOUT','INTERRUPTED','BLOCKED'];
const labels={passed:'运行通过',failed:'失败',interrupted:'已中止',blocked:'未执行 · 需处理',notStarted:'未开始',running:'执行中',unknown:'结果待核对'};
const itemLabel=(item,outcome)=>outcome==='failed'&&['TIMEDOUT','TIMED_OUT'].includes(item.result)?'执行超时（失败）':outcome==='failed'&&item.result==='ERROR'?'执行异常（失败）':item.state==='QUEUED'?'排队中':labels[outcome];
const formatDate=value=>value?new Date(value).toLocaleString('zh-CN',{hour12:false}):'未记录';
const resultHref=(base,item,batch)=>`${base}/cases/${encodeURIComponent(item.case_id)}?version=${item.case_version}&tab=results&batch_id=${encodeURIComponent(batch.batch_id)}${item.run_id?'&run_id='+encodeURIComponent(item.run_id):''}`;
// Keep only the last project's displayed rows, never executable plans or media.
let recentHistory = null;

export function batchDetailHtml(batch, project, filter='all') {
  const base=`#/projects/${encodeURIComponent(project.project_id)}`,counts=batchSummary(batch),running=active(batch),remaining=batchRemainingItems(batch);
  const title=batch.state==='STOPPING'?'正在停止测试':running?'测试进行中':batch.state==='CANCELLED'?'本次测试已停止':batch.state==='INTERRUPTED'?'本次测试已中断':'本次测试已结束';
  const metric=(key,label)=>`<div class="${key}"><strong>${counts[key]}</strong><span>${label}</span></div>`;
  const omitted=project.cases.filter(item=>!batch.items.some(row=>row.case_id===item.case_id)).length;
  const rows=batch.items.filter(item=>filter==='all'||batchItemOutcome(item)===filter);
  return `<div class="page-heading"><div><h1>${title}</h1><p>${esc(formatDate(batch.created_at))} · 测试版本 ${esc(batch.software_version||'未填写')}</p></div><a class="button" data-nav href="${base}">返回工作台</a></div>
    ${running?`<section class="batch-progress" aria-live="polite"><h2>${batch.state==='STOPPING'?'正在等待当前用例停止，已完成结果会保留':`已处理 ${counts.processed} / ${counts.total} 条`}</h2><progress value="${counts.processed}" max="${counts.total||1}" aria-label="本次运行进度"></progress><p>${batch.state==='STOPPING'?'停止请求已提交，不再启动后续用例；当前用例结果以实际返回为准。':'离开后可从测试记录返回查看，不会重新启动。'}</p></section>`:''}
    <p class="batch-selected-note">本次范围 ${counts.total} 条${omitted?` · 项目另外 ${omitted} 条未选入本次`:''}。以下统计仅包含本次用例，表示脚本运行结果。</p>
    <dl class="history-facts history-surface"><div><dt>开始时间</dt><dd>${esc(historyDate(batch.started_at))}</dd></div><div><dt>结束时间</dt><dd>${running?'尚未结束':esc(historyDate(batch.finished_at))}</dd></div><div><dt>总耗时</dt><dd>${esc(historyDuration(batch.started_at,batch.finished_at,running))}</dd></div></dl><section class="batch-run-summary" aria-label="本次运行统计">${metric('passed','运行通过')}${metric('failed','失败')}${counts.interrupted?metric('interrupted','已中止'):''}${metric('notStarted',running?'等待开始':'未开始')}${counts.running?metric('running','执行中'):''}${counts.blocked?metric('blocked','未执行 · 需处理'):''}${counts.unknown?metric('unknown','结果待核对'):''}</section>
    <section class="panel"><div class="panel-header"><h2>本次用例</h2><label><span class="sr-only">筛选本次结果</span><select id="batch-state-filter">${[['all','全部结果'],['passed','运行通过'],['failed','失败'],['interrupted','已中止'],['notStarted','未开始'],['blocked','需处理']].map(([value,label])=>`<option value="${value}" ${value===filter?'selected':''}>${label}</option>`).join('')}</select></label></div><div class="batch-run-table"><table><thead><tr><th>测试用例</th><th>类型</th><th>本次状态</th><th>执行耗时</th><th>说明</th><th>操作</th></tr></thead><tbody>${rows.map(item=>{const outcome=batchItemOutcome(item),link=resultHref(base,item,batch);return `<tr><td><strong>${esc(item.title||item.external_id)}</strong><small>${esc(item.external_id)} · 用例 v${item.case_version}</small></td><td>${item.selection?.kind==='HTTP_JSON'||project.cases.find(c=>c.case_id===item.case_id)?.versions?.find(v=>v.version===item.case_version)?.content?.case_type==='BACKEND'?'后端':'前端'}</td><td><span class="badge ${outcome==='passed'?'success':outcome==='failed'?'danger':'warning'}">${itemLabel(item,outcome)}</span>${outcome==='passed' && item.qualification==='LIMITED_TECHNICAL_TRIAL_NOT_APPROVED' ? '<small>脚本要求待核对</small>' : ''}</td><td class="history-duration">${esc(item.run_id?historyDuration(item.execution_timing?.started_at,item.execution_timing?.finished_at,item.state==='RUNNING'):'—')}</td><td>${esc(item.reason==='BATCH_CANCELLED'?'本次停止后未开始':batchReasons[item.reason]||item.reason||'—')}</td><td><div class="batch-case-actions">${item.run_id?`<a data-nav href="${link}">${outcome==='failed'?'查看失败原因':'查看结果'}</a>`:remedyHtml(item,project.project_id)||'—'}</div></td></tr>`;}).join('')||'<tr><td colspan="6">当前筛选没有用例</td></tr>'}</tbody></table></div><div class="panel-body actions">${running?`<button class="button" id="cancel-batch" ${batch.state==='STOPPING'?'disabled':''}>${batch.state==='STOPPING'?'正在停止…':'停止测试'}</button>`:`${counts.failed?'<button class="button" id="rerun-failed">选择本次失败用例复跑</button>':''}${remaining.length?`<button class="button primary" id="rerun-remaining">选择本次未完成的 ${remaining.length} 条</button>`:''}<a class="button" data-nav href="${base}/reports?batch_id=${encodeURIComponent(batch.batch_id)}">导出本次报告</a>`}<a data-nav href="${base}/batches">全部测试记录</a></div></section>
    <p class="batch-selected-note">每次复跑会创建新的测试记录；本次结果与原用例内容保持保留。</p><p id="batch-action-error" role="alert"></p><details class="batch-technical"><summary>高级：脚本版本与运行详情</summary><pre>${esc(JSON.stringify(batch,null,2))}</pre></details>`;
}

export async function renderBatchPage({project,query,showPage,api,mutate,jsonOptions,launchBatch,isCurrent=()=>true,readTimeoutMs=15000}) {
  const base=`#/projects/${encodeURIComponent(project.project_id)}`,endpoint=`/api/case-library/projects/${encodeURIComponent(project.project_id)}/batches`,id=query.get('batch_id'),nativeTaskId=query.get('native_task');
  let disposed=false,timer,filter='all',stopPending=false,refreshSequence=0,readController;
  let historySearch='',historyStatus='all',historyPage=1;
  const listPage=!id&&!nativeTaskId;
  let shownHistory=listPage&&recentHistory?.projectId===project.project_id?recentHistory:null;
  let historyEntries=shownHistory?.entries||[],historyRead={loading:!shownHistory,updating:Boolean(shownHistory),updatedAt:shownHistory?.updatedAt};
  const live=()=>!disposed&&isCurrent();
  const dispose=()=>{disposed=true;clearTimeout(timer);readController?.abort();window.removeEventListener('hashchange',dispose);};
  window.addEventListener('hashchange',dispose);
  const paintHistory=()=>{
    if(!live())return;
    const focused=document.activeElement?.closest?.('#history-filter')?document.activeElement:null;
    const field=focused?.name,selection=field==='search'?[focused.selectionStart,focused.selectionEnd]:null;
    if(field==='search')historySearch=focused.value;
    if(field==='status')historyStatus=focused.value;
    showPage(historyListHtml(project,historyEntries,{search:historySearch,status:historyStatus,page:historyPage,...historyRead}));
    const form=document.querySelector('#history-filter');
    form?.addEventListener('submit',event=>{event.preventDefault();historySearch=form.elements.search.value;historyStatus=form.elements.status.value;historyPage=1;paintHistory();});
    document.querySelector('#history-reset')?.addEventListener('click',()=>{historySearch='';historyStatus='all';historyPage=1;paintHistory();});
    document.querySelector('#history-prev')?.addEventListener('click',()=>{historyPage--;paintHistory();});
    document.querySelector('#history-next')?.addEventListener('click',()=>{historyPage++;paintHistory();});
    document.querySelector('#history-retry')?.addEventListener('click',()=>void refresh());
    const replacement=field&&form?.elements[field];
    replacement?.focus({preventScroll:true});
    if(selection)replacement?.setSelectionRange(...selection);
  };
  const paintBatch=batch=>{
    if(!live())return;
        showPage(batchDetailHtml(batch,project,filter));
        if(stopPending && batch.state!=='STOPPING'){const button=document.querySelector('#cancel-batch');if(button){button.disabled=true;button.textContent='正在提交停止请求…';}}
        document.querySelector('#batch-state-filter').onchange=event=>{filter=event.target.value;paintBatch(batch);};
        document.querySelector('#cancel-batch')?.addEventListener('click',async event=>{
          if(stopPending)return;stopPending=true;event.target.disabled=true;event.target.textContent='正在提交停止请求…';
          try{await mutate(`${endpoint}/${encodeURIComponent(batch.batch_id)}/stop`,jsonOptions({}));if(live())await refresh();}
          catch(error){if(live()){document.querySelector('#batch-action-error').textContent=`停止未确认：${error.message}。请重试。`;const button=document.querySelector('#cancel-batch');if(button){button.disabled=false;button.textContent='停止测试';}}}
          finally{stopPending=false;}
        });
        const rerun=items=>{
          const request=batchRerunRequest(items,project.project_id);
          if(!request){const invalid=items.filter(item=>invalidRerunIdentity(item,project.project_id));const names=invalid.map(item=>`${item?.external_id || item?.case_id || '编号未记录'}${item?.title && item.title!==item.external_id ? `（${item.title}）` : ''}`).join('、');document.querySelector('#batch-action-error').textContent=`${names ? `以下用例的` : '原记录的'}冻结脚本或计划身份缺失或不匹配${names ? `：${names}` : ''}，本次未启动复跑。请将本页筛选切换为“全部结果”，逐条查看并核对原记录；如需复跑其他用例，请点击“全部测试记录”→“按用例查看”，选择本次批次并手动勾选记录后复跑。`;return;}
          document.querySelector('#batch-action-error').textContent='';
          return launchBatch(project,'selected',request.ids,request.selections);
        };
        document.querySelector('#rerun-failed')?.addEventListener('click',()=>void rerun(batch.items.filter(item=>batchItemOutcome(item)==='failed')));
        document.querySelector('#rerun-remaining')?.addEventListener('click',()=>void rerun(batchRemainingItems(batch)));
  };
  const refresh=async()=>{
    if(!live())return;
    if(document.activeElement?.closest?.('#history-filter')){clearTimeout(timer);timer=setTimeout(()=>void refresh(),4000);return;}
    const sequence=++refreshSequence;
    readController?.abort();readController=new AbortController();
    const signal=AbortSignal.any([readController.signal,AbortSignal.timeout(readTimeoutMs)]);
    if(listPage){historyRead={loading:!shownHistory,updating:Boolean(shownHistory),updatedAt:shownHistory?.updatedAt};paintHistory();}
    try{
      const [{batches},nativeData]=await Promise.all([api(endpoint,{signal}),id?Promise.resolve(null):loadNativeConsole(project,api,{signal})]);if(!live()||sequence!==refreshSequence)return;
      if(signal.aborted)throw Error('读取超时');
      const batch=id?batches.find(item=>item.batch_id===id):null;
      if(id&&!batch){showPage('<section class="empty"><h1>未找到本次测试</h1><p>记录不存在或不属于当前项目。</p></section>');return;}
      if(batch){
        const execution=await api(`/api/case-library/projects/${encodeURIComponent(project.project_id)}/execution-records`,{signal}).catch(()=>null);
        if(!live()||sequence!==refreshSequence)return;
        const timed={...batch,items:batch.items.map(item=>({...item,execution_timing:(execution?.records||[]).find(row=>row.project_id===project.project_id && row.batch_id===batch.batch_id && row.run_id===item.run_id)}))};
        paintBatch(timed);
        clearTimeout(timer);if(active(batch))timer=setTimeout(()=>void refresh(),1800);
      }else{
        const records=batches.filter(item=>item.state!=='PREVIEW');
        const nativeEntries=nativeHistoryEntries(project,nativeData);
        if(nativeTaskId){
          const entry=nativeEntries.find(row=>row.id===nativeTaskId);
          if(!entry){showPage(`<section class="empty"><h1>${nativeData.load_error?'暂时无法读取本次测试':'未找到本次测试'}</h1><p>${nativeData.load_error?'请刷新重试，当前未展示其他记录代替。':'记录不存在或不属于当前项目。'}</p><a data-nav href="${base}/batches">返回全部测试记录</a></section>`);return;}
          const paint=()=>{
            showPage(nativeHistoryDetailHtml(project,entry,{filter})+`<details class="history-technical"><summary>查看历次尝试、诊断与原始证据</summary>${nativeTasksHtml(project,nativeData,{taskId:nativeTaskId})}</details>`);
            document.querySelector('#history-case-filter').onchange=event=>{filter=event.target.value;paint();};
            bindNativeConsole();
          };
          paint();
        }else{
          const entries=[...nativeEntries,...records.map(item=>{const c=batchSummary(item);return {type:'batch',id:item.batch_id,created_at:item.started_at||item.created_at,active:active(item),label:stateLabel(item.state),kind:'普通测试批次',total:c.total,cases:item.items,passed:c.passed,failed:c.failed,notRun:c.notStarted+c.interrupted+c.blocked,running:c.running,unverified:c.unknown,elapsed:historyDuration(item.started_at,item.finished_at,active(item))};})];
          if(!nativeData.load_error){
            historyEntries=entries.map(entry=>({...entry,cases:entry.cases.map(({external_id,title})=>({external_id,title}))}));
            shownHistory=recentHistory={projectId:project.project_id,entries:historyEntries,updatedAt:new Date().toISOString()};
          }else if(!shownHistory)historyEntries=entries;
          historyRead={loadError:nativeData.load_error,updatedAt:shownHistory?.updatedAt};
          paintHistory();
        }
        clearTimeout(timer);if(records.some(active)||(nativeData.tasks||[]).some(task=>['CREATED','QUEUED','STARTING','PREPARING','PENDING','RUNNING','STOPPING','STOP_UNCONFIRMED'].includes(task.status)&&!terminalStates.includes(task.status)))timer=setTimeout(()=>void refresh(),4000);
      }
    }catch(error){if(live()&&sequence===refreshSequence){
      if(listPage){historyRead={loadError:signal.aborted?'读取超时':error.message,updatedAt:shownHistory?.updatedAt};paintHistory();}
      else{const area=document.querySelector('#batch-action-error');if(area)area.textContent=`记录暂未更新：${error.message}`;else showPage('<section class="empty"><h1>暂时无法读取测试记录</h1><p>请刷新后重试，已有测试不会重新启动。</p></section>');clearTimeout(timer);timer=setTimeout(()=>void refresh(),5000);}
    }}
  };
  await refresh();return dispose;
}
