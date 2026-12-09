import { describeError, errorCode, errorDetailsHtml, renderErrorBox } from './error-messages.js';
import { api } from './api.js';
import { batchReasons, esc, stateLabel } from './workflow.js';

const label = scope => ({ project_latest:'全项目（每条用例最新一次）', batch:'测试批次', run:'单用例运行', native_task:'指定前端测试任务' })[scope] || '未知范围';
const resultLabel = value => ({ PASSED:'通过', FAILED:'失败', TIMEDOUT:'超时', TIMED_OUT:'超时', ERROR:'执行异常', CANCELLED:'已取消', INTERRUPTED:'已中断', BLOCKED:'已阻塞', RUNNING:'执行中', QUEUED:'排队中', PREPARING:'准备中', STARTING:'启动中', STOPPING:'正在停止', STOP_UNCONFIRMED:'停止未确认', COMPLETED:'已完成', PARTIAL:'部分完成', NOT_RUN:'未执行', CURRENT_VERSION_NOT_RUN:'当前版本未执行', INCOMPLETE:'证据不完整' })[value] || value || '未记录';
const evidenceLabel = value => ({ COMPLETE:'完整', INCOMPLETE:'不完整', NOT_COLLECTED:'未采集', HTTP_REQUEST_RESPONSE_ASSERTIONS:'HTTP 请求、响应与断言' })[value] || known(value);
const known = value => value === null || value === undefined || value === '' ? '未记录' : String(value);
export function formatReportTime(value) {
  if(value===null||value===undefined||value==='')return '时间未记录';
  if(value instanceof Date&&Number.isNaN(value.valueOf()))return '时间无效';
  const text=value instanceof Date?value.toISOString():String(value).trim();
  if(!text)return '时间未记录';
  const zoned=/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text),dateOnly=/^\d{4}-\d{2}-\d{2}$/.test(text),naive=/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(text);
  if(!zoned&&!dateOnly&&!naive)return '时间无效';
  const datePart=text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if(datePart){const [,year,month,day]=datePart.map(Number),calendar=new Date(Date.UTC(year,month-1,day));if(calendar.getUTCFullYear()!==year||calendar.getUTCMonth()!==month-1||calendar.getUTCDate()!==day)return '时间无效';}
  if(!zoned)return `${text}（时区未记录）`;
  const time=new Date(text);
  if(Number.isNaN(time.valueOf()))return '时间无效';
  return `${time.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,hourCycle:'h23'})}（北京时间）`;
}
const reportCreatedTime=value=>{
  if(value===null||value===undefined||value==='')return null;
  if(value instanceof Date&&Number.isNaN(value.valueOf()))return null;
  const text=value instanceof Date?value.toISOString():String(value).trim();
  if(!text)return null;
  const zoned=/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text),dateOnly=/^\d{4}-\d{2}-\d{2}$/.test(text),naive=/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(text);
  if(!zoned&&!dateOnly&&!naive)return null;
  const datePart=text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if(datePart){const [,year,month,day]=datePart.map(Number),calendar=new Date(Date.UTC(year,month-1,day));if(calendar.getUTCFullYear()!==year||calendar.getUTCMonth()!==month-1||calendar.getUTCDate()!==day)return null;}
  const time=Date.parse(text);
  return Number.isFinite(time)?time:null;
};
const n = (obj, key) => Number(obj?.[key] || 0);
const scopeTitle = scope => [known(scope?.environment_name),scope?.target_url,scope?.role&&`角色 ${scope.role}`,scope?.software_version&&`软件版本 ${scope.software_version}`].filter(Boolean).join(' · ');
export const scopeOptionTitle = scope => {
  const period=scope?.tested_from?`测试 ${formatReportTime(scope.tested_from)}${scope.tested_to&&scope.tested_to!==scope.tested_from?' 至 '+formatReportTime(scope.tested_to):''}`:'测试时间未记录';
  const config=scope?.configuration_sha256?`配置版本 ${scope.configuration_sha256.slice(0,12)}`:'配置版本未记录';
  const identity=scope?.environment_id?`登记 ${scope.environment_id.replace(/^env-/, '').slice(0,8)}`:'登记未记录';
  return `${scopeTitle(scope)} · ${period} · ${config} · ${identity}`;
};
const groupTitle = group => group?.group_key === 'group-unexecuted' ? '当前版本未执行' : scopeTitle(group?.scope);
const reasonLabel = value => {
  if (!value) return '未记录说明';
  return ({ CURRENT_VERSION_NOT_RUN:'当前用例版本尚无正式执行记录', NO_FORMAL_RUN:'当前用例尚无正式执行记录', ...batchReasons })[value] ||
    describeError(value);
};
const reportErrorMessages = {
  REPORT_TASK_NOT_FINISHED:'前端测试任务尚未结束，不能生成固定快照。请等待任务结束后再试。',
  REPORT_RUN_NOT_FINISHED:'所选运行尚未结束，不能生成固定快照。请等待运行结束后再试。',
  REPORT_BATCH_NOT_FINISHED:'所选测试批次尚未结束，不能生成固定快照。请等待批次结束后再试。',
  REPORT_TASK_NOT_IN_PROJECT:'前端测试任务不属于当前项目或已不存在。请返回当前项目的报告列表，重新选择任务。',
  REPORT_RUN_NOT_IN_PROJECT:'所选运行不属于当前项目或已不存在。请刷新运行列表后重新选择。',
  REPORT_TASK_NOT_FOUND:'指定前端测试任务不存在。请刷新任务列表后重新选择。',
  NATIVE_TASK_NOT_FOUND:'指定前端测试任务不存在。请刷新任务列表后重新选择。',
  NATIVE_DSH_TASK_NOT_FOUND:'前端测试任务不存在，请刷新任务列表后重新选择。',
  REPORT_NOT_FOUND:'报告不存在或已不可用。请返回报告列表重新选择。',
  REPORT_UNAVAILABLE:'报告暂不可用。请稍后重试，或返回报告列表重新选择。',
  REPORT_NATIVE_TASK_UNAVAILABLE:'前端测试任务报告暂不可用。请检查前端测试服务是否可用、任务记录是否可读取，再刷新任务列表，重新选择任务并重试生成。',
  REPORT_PROJECT_MISMATCH:'报告不属于当前项目。请返回当前项目的报告列表重新打开。',
  REPORT_RUN_IDENTITY_MISMATCH:'运行与用例版本无法对应，报告未生成。请刷新记录后重新选择。',
  REPORT_SCOPE_INVALID:'报告范围或选择无效，本次未生成。请重新选择范围后再试。',
  REPORT_REQUEST_CONFLICT:'相同请求已用于其他报告选择，本次未生成。请更改选择后重试或刷新页面。',
  REPORT_ATTACHMENT_SIZE_LIMIT_80MB:'附件超过 80 MB，报告未生成。请取消视频或 Trace 后重试。',
  REPORT_ID_INVALID:'报告编号无效。请返回报告列表重新打开。',
  CASE_PROJECT_NOT_FOUND:'当前项目不存在或已不可用。请返回项目列表重新进入。',
  REPORT_READ_TIMEOUT:'读取报告资料超时。请检查工作台服务后重试；已保存的报告不会被删除。',
  REPORT_READ_INVALID:'读取到的报告资料不完整。请重试；已保存的报告不会被删除。',
};
const reportErrorMessage = (error,action) => {
  const code=errorCode(error);
  if(reportErrorMessages[code])return reportErrorMessages[code];
  return `${action}失败：${describeError(error)}`;
};
const target = scope => `被测系统：${esc(known(scope?.environment_name))} · 地址：${esc(known(scope?.target_url))} · 角色：${esc(known(scope?.role))} · 软件版本：${esc(known(scope?.software_version))}<details><summary>查看被测范围技术依据</summary><p>配置 ID：${esc(known(scope?.environment_id))} · 配置摘要：${esc(known(scope?.configuration_sha256))}</p></details>`;
const counts = value => `用例 ${n(value,'requested')} · 通过 ${n(value,'passed')} · 失败 ${n(value,'failed')} · 未执行 ${n(value,'not_run')} · 执行中 ${n(value,'running')} · 证据不完整 ${n(value,'incomplete')} · 取消 ${n(value,'cancelled')} · 中断 ${n(value,'interrupted')} · 阻塞 ${n(value,'blocked')}`;

const reportableRun = (project,row) => row?.project_id===project.project_id && row.purpose==='case' && row.recorded_counts_for_case===true && ['CURRENT','HISTORICAL'].includes(row.binding_status) && row.run_id;
export function nativeReportRunRecords(project,data) {
  if(!data || (data.project_id && data.project_id!==project.project_id))return [];
  return (data.records || []).filter(row=>reportableRun(project,row))
    .map(row=>({...row,native_dsh:true,evidence_status:row.counts_for_case===false?'INCOMPLETE':row.evidence_status}));
}
export function nativeReportTasks(project,data) {
  if(!data || (data.project_id && data.project_id!==project.project_id))return [];
  return (data.tasks || []).filter(task=>task.task_id&&(!task.project_id||task.project_id===project.project_id))
    .sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||'')));
}
const nativeTaskOption = (task,selectedTaskId) => {
  const kind=task.kind==='FROZEN_SCRIPT_RERUN'||task.execution_kind==='FROZEN_SCRIPT_RERUN'?'原脚本复跑':task.kind==='REGISTER_EXISTING_DRAFT'?'仅登记现有稿件':'生成脚本并自测';
  return `<option value="${esc(task.task_id)}" ${selectedTaskId===task.task_id?'selected':''}>${esc(formatReportTime(task.created_at))} · ${kind} · ${esc(resultLabel(task.status))} · ${task.items?.length||0} 条 · ${esc(task.task_id)}</option>`;
};
const runOption = (row,selectedRunId) => {
  const evidence=row.counts_for_case===false?'INCOMPLETE':row.evidence_status;
  const status=row.counts_for_case===false&&row.status==='PASSED'?'INCOMPLETE':row.status;
  return `<option value="${esc(row.run_id)}" ${selectedRunId===row.run_id?'selected':''}>${esc(known(row.executed_external_id||row.external_id))} v${esc(known(row.executed_case_version||row.case_version))} · ${esc(formatReportTime(row.started_at))} · ${esc(resultLabel(status))}${row.native_dsh?' · 前端 DSH':''} · 证据 ${esc(evidenceLabel(evidence))}</option>`;
};

export function bindReportFrame({frame,status,retry,url,isCurrent=()=>true,setTimer=setTimeout,clearTimer=clearTimeout,fetchReport=fetch}) {
  let timer,disposed=false,controller=null,generation=0;
  let resizeObserver=null,mutationObserver=null,previewDocument=null,previewWindow=null,popoverSheet=null,positionViewport=null,popoverCss='';
  const live=()=>!disposed&&isCurrent();
  const resize=()=>{
    if(!live()||!previewDocument)return;
    const body=previewDocument.body,root=previewDocument.documentElement;
    if(!body||!root)return;
    // documentElement.scrollHeight is at least the iframe's current viewport
    // height, so using it would prevent the frame shrinking when details close.
    const rect=body.getBoundingClientRect(),view=previewWindow;
    const margin=element=>element&&view?.getComputedStyle ? parseFloat(view.getComputedStyle(element).marginBottom)||0 : 0;
    const height=Math.ceil(Math.max(body.scrollHeight,body.offsetHeight,rect.height)+rect.top+(view?.scrollY||0)+Math.max(0,margin(body),margin(body.lastElementChild)));
    if(height>0){const value=`${height}px`;if(frame.style.height!==value)frame.style.height=value;}
  };
  const canScroll=(element,x,y)=>{
    const style=previewWindow?.getComputedStyle?.(element);
    if(!style)return false;
    const xScroll=/(auto|scroll|overlay)/.test(style.overflowX)&&element.scrollWidth>element.clientWidth;
    const yScroll=/(auto|scroll|overlay)/.test(style.overflowY)&&element.scrollHeight>element.clientHeight;
    return x!==0&&xScroll&&(x<0?element.scrollLeft>0:element.scrollLeft+element.clientWidth<element.scrollWidth-1)
      ||y!==0&&yScroll&&(y<0?element.scrollTop>0:element.scrollTop+element.clientHeight<element.scrollHeight-1);
  };
  const onPreviewWheel=event=>{
    if(!live()||event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey)return;
    let x=event.deltaX,y=event.deltaY;
    if(event.shiftKey&&!x){x=y;y=0;}
    if(!x&&!y)return;
    let element=event.target?.nodeType===1?event.target:event.target?.parentElement;
    while(element){
      if(canScroll(element,x,y))return;
      if(element===previewDocument?.documentElement)break;
      element=element.parentElement;
    }
    const outer=frame.ownerDocument?.defaultView||globalThis;
    if(!event.cancelable||!outer?.scrollBy)return;
    const root=previewDocument?.documentElement;
    const line=parseFloat(previewWindow?.getComputedStyle?.(root)?.lineHeight)||16;
    const xUnit=event.deltaMode===1?line:event.deltaMode===2?(outer.innerWidth||globalThis.innerWidth):1;
    const yUnit=event.deltaMode===1?line:event.deltaMode===2?(outer.innerHeight||globalThis.innerHeight):1;
    event.preventDefault();
    outer.scrollBy({left:x*xUnit,top:y*yUnit,behavior:'instant'});
  };
  const onAnchorClick=event=>{
    const doc=previewDocument;if(!doc)return;
    // A popover opens as the click's default action; position it first so it
    // is already visible even before the later toggle/scroll events arrive.
    if(event.target.closest?.('.shot-preview')){resize();positionPopover();}
    const link=event.target.closest?.('a[href^="#"]');if(!link)return;
    const target=doc.getElementById(link.getAttribute('href').slice(1));if(target){
      event.preventDefault();
      const outer=frame.ownerDocument?.defaultView||globalThis;
      const viewport=visibleViewport(),clearance=navigationClearance(viewport.top,viewport.bottom);
      const targetBox=target.getBoundingClientRect(),frameBox=frame.getBoundingClientRect();
      // Scroll only the outer document: both rectangles are viewport-relative,
      // so their tops plus the current outer offset locate the target absolutely.
      outer.scrollTo({top:outer.scrollY+frameBox.top+targetBox.top-clearance,behavior:'instant'});
    }
  };
  const visibleViewport=()=>{
    const view=frame.ownerDocument?.defaultView||globalThis,viewport=view?.visualViewport;
    const top=Number.isFinite(viewport?.offsetTop)?viewport.offsetTop:0;
    const height=viewport?.height||view?.innerHeight||globalThis.innerHeight||0;
    return {top,bottom:top+height,height};
  };
  const navigationClearance=(viewportTop,viewportBottom)=>{
    const doc=frame.ownerDocument,view=doc?.defaultView||globalThis;
    let clearance=viewportTop;
    for(const nav of doc?.querySelectorAll?.('.sidebar,.topbar')||[]){
      const style=view?.getComputedStyle?.(nav),box=nav.getBoundingClientRect?.();
      if(!style||!box||!['fixed','sticky'].includes(style.position)||style.display==='none'||style.visibility==='hidden'||box.top>viewportTop||box.bottom<=viewportTop)continue;
      clearance=Math.max(clearance,Math.min(viewportBottom,box.bottom));
    }
    return clearance;
  };
  const positionPopover=()=>{
    if(!live()||!popoverSheet||!frame.getBoundingClientRect)return;
    const viewport=visibleViewport();if(viewport.height<=0)return;
    const box=frame.getBoundingClientRect(),visibleTop=Math.max(viewport.top,navigationClearance(viewport.top,viewport.bottom),box.top);
    const visibleBottom=Math.min(viewport.bottom,box.bottom);
    const visibleHeight=visibleBottom-visibleTop;if(visibleHeight<=0)return;
    const height=Math.floor(visibleHeight*.94),top=Math.max(0,Math.round(visibleTop-box.top+(visibleHeight-height)/2));
    const css=`.shot-viewer:popover-open{top:${top}px;bottom:auto;height:${height}px;max-height:${height}px;margin:0 auto}`;
    if(css!==popoverCss){popoverSheet.replaceSync(css);popoverCss=css;}
  };
  const onToggle=()=>{resize();positionPopover();};
  const unwatch=()=>{
    resizeObserver?.disconnect();mutationObserver?.disconnect();
    resizeObserver=null;mutationObserver=null;
    if(previewDocument){
      previewDocument.removeEventListener('click',onAnchorClick);
      previewDocument.removeEventListener('toggle',onToggle,true);
      previewDocument.removeEventListener('wheel',onPreviewWheel);
      previewDocument.removeEventListener('load',resize,true);
      previewDocument.removeEventListener('error',resize,true);
    }
    previewWindow?.removeEventListener('resize',resize);
    const view=frame.ownerDocument?.defaultView||globalThis;
    view.removeEventListener?.('scroll',positionPopover,true);
    view.removeEventListener?.('resize',positionPopover);
    positionViewport?.removeEventListener('scroll',positionPopover);
    positionViewport?.removeEventListener('resize',positionPopover);
    positionViewport=null;
    previewDocument=null;previewWindow=null;popoverSheet=null;popoverCss='';
  };
  const failed=()=>{if(live()){status.textContent='预览加载失败，请重试或在新标签页打开报告。';retry.hidden=false;}};
  const load=async()=>{
    if(!live())return;
    clearTimer(timer);controller?.abort();const token=++generation;controller=new AbortController();
    unwatch();
    status.classList?.remove('sr-only');status.textContent='正在加载报告预览…';retry.hidden=true;
    timer=setTimer(()=>{if(live()&&token===generation){++generation;controller.abort();failed();}},30000);
    try {
      const response=await fetchReport(url,{signal:controller.signal});
      if(!response.ok)throw Error(`HTTP ${response.status}`);
      const html=await response.text();
      if(!live()||token!==generation)return;
      const doc=frame.contentDocument;if(!doc)throw Error('REPORT_FRAME_UNAVAILABLE');
      // Saved report-layout snapshots use plain <style> blocks (optionally media).
      // Extract only that fixed markup before any document parsing; even a detached
      // DOMParser applies the inherited CSP. Keep all other snapshot bytes intact.
      const template=doc.createElement('template'),styles=[];
      const previewHtml=html.replace(/<style(?: media="[^"]*")?>[\s\S]*?<\/style>/g,markup=>{
        template.innerHTML=markup;const style=template.content.firstElementChild;
        styles.push({css:style.textContent,media:style.media});return '';
      });
      doc.open();doc.write(previewHtml);doc.close();
      if(!doc.body?.childElementCount)throw Error('REPORT_FRAME_EMPTY');
      doc.adoptedStyleSheets=styles.map(({css,media})=>{
        const sheet=new frame.contentWindow.CSSStyleSheet({media});sheet.replaceSync(css);return sheet;
      });
      previewDocument=doc;previewWindow=frame.contentWindow;
      // The expanded iframe has a much taller viewport than the visible browser.
      // Keep the report's existing screenshot popover inside the visible region.
      if(doc.querySelector('.shot-viewer[popover]')){
        popoverSheet=new previewWindow.CSSStyleSheet();
        doc.adoptedStyleSheets=[...doc.adoptedStyleSheets,popoverSheet];
        const view=frame.ownerDocument?.defaultView||globalThis;
        view.addEventListener?.('scroll',positionPopover,true);
        view.addEventListener?.('resize',positionPopover);
        positionViewport=view?.visualViewport||null;
        positionViewport?.addEventListener('scroll',positionPopover);
        positionViewport?.addEventListener('resize',positionPopover);
      }
      doc.addEventListener('click',onAnchorClick);
      doc.addEventListener('toggle',onToggle,true);
      doc.addEventListener('wheel',onPreviewWheel,{passive:false});
      doc.addEventListener('load',resize,true);
      doc.addEventListener('error',resize,true);
      previewWindow?.addEventListener('resize',resize);
      const ResizeObserverClass=previewWindow?.ResizeObserver||globalThis.ResizeObserver;
      if(ResizeObserverClass){resizeObserver=new ResizeObserverClass(resize);resizeObserver.observe(doc.body);}
      const MutationObserverClass=previewWindow?.MutationObserver||globalThis.MutationObserver;
      if(MutationObserverClass){mutationObserver=new MutationObserverClass(resize);mutationObserver.observe(doc.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open','hidden','src','srcset']});}
      resize();positionPopover();
      clearTimer(timer);status.classList?.add('sr-only');status.textContent='报告预览已加载';retry.hidden=true;
    } catch(error) {if(error.name!=='AbortError'&&token===generation){clearTimer(timer);unwatch();failed();}}
  };
  retry.addEventListener('click',load);load();
  return ()=>{disposed=true;++generation;controller?.abort();clearTimer(timer);unwatch();retry.removeEventListener('click',load);};
}

function table(entries) {
  if (!entries?.length) return '<p class="notice">此被测范围没有可预览的项目用例。</p>';
  return [['UI','前端 UI 用例'],['BACKEND','后端用例'],['UNCLASSIFIED','未分类旧用例']].map(([kind,title]) => {
    const rows=entries.filter(e=>(e.case_type||'UNCLASSIFIED')===kind);
    if (!rows.length) return '';
    return `<h4>${title} · ${rows.length} 条</h4><div class="table-wrap"><table><thead><tr><th>当前用例</th><th>最近结果</th><th>执行时间</th><th>复测</th><th>说明</th></tr></thead><tbody>${rows.map(e=>`<tr><td><strong>${esc(known(e.external_id))}</strong><small>${esc(known(e.title))} · 当前 v${esc(known(e.case_version))}</small></td><td><strong>${esc(resultLabel(e.state))}</strong><small>原始执行：${esc(resultLabel(e.result))} · 证据：${esc(evidenceLabel(e.evidence_status))}</small></td><td>${esc(formatReportTime(e.started_at))}<small>结束：${esc(formatReportTime(e.finished_at))}</small></td><td>${n(e,'retest_count')} 次</td><td>${esc(reasonLabel(e.reason))}<details><summary>查看运行依据</summary><p>本次运行：${esc(known(e.run_id))} · 上次运行：${esc(known(e.previous_run_id))} · 原始原因：${esc(known(e.reason))}</p></details></td></tr>`).join('')}</tbody></table></div>`;
  }).join('');
}

export function renderLatestPreview(preview) {
  if (!preview || !Array.isArray(preview.groups)) return '<p class="notice danger">预览资料不完整，请重试加载。</p>';
  const head=preview.group_key==='latest_per_case'
    ? `<p class="notice">项目当前 ${n(preview,'case_count')} 条用例，每条只展示最新一次，共 ${n(preview,'entry_count')} 行，按实际被测范围分为 ${preview.groups.length} 组。可能来自不同时间、系统、角色或软件版本，不能当作同一版本的一轮全量验证。预览截止：${esc(formatReportTime(preview.cutoff_at))}。</p><p>${counts(preview.counts)}</p>`
    : preview.group_key==='all'
      ? `<p class="notice">历史范围展开：项目当前 ${n(preview,'case_count')} 条不同用例，${n(preview,'entry_count')} 条用例与范围组合，${preview.groups.length} 个被测范围。同一用例可能出现多组，各组数量不能相加。预览截止：${esc(formatReportTime(preview.cutoff_at))}。</p>`
      : `<p class="notice">${counts(preview.counts)} · 预览截止：${esc(formatReportTime(preview.cutoff_at))}。</p>`;
  if (!preview.groups.length) return head+'<p class="notice warning">当前项目没有可展示的用例或被测范围。</p>';
  const rule=preview.group_key==='latest_per_case'
    ? '每条当前用例只取最新一次正式结果，再按该次记录的真实被测范围分组；未测用例单独成组。最新失败不会被旧通过覆盖。'
    : '每条用例采用当前用例版本在该范围内最近一次结果；最新失败不会被旧通过覆盖。';
  return head+`<p>${rule}当前版本未复测及证据不完整如实保留。</p>`+
    preview.groups.map((g,index)=>`<section class="panel"><div class="panel-body"><h3>被测范围 ${index+1} · ${esc(groupTitle(g))}</h3><div>${target(g.scope)}</div><p>${counts(g.counts)}</p>${table(g.entries)}</div></section>`).join('');
}

const unresolvedReportRequests=new Map();
export function createReportRequestTracker(makeId=()=>`report-${crypto.randomUUID()}`,projectId=null) {
  const storageKey=projectId===null?null:`workbench:report-requests:${projectId}`;
  let entries=storageKey?unresolvedReportRequests.get(storageKey):null;
  if (!entries) {
    entries=new Map();
    if (storageKey) {
      try {const stored=JSON.parse(globalThis.sessionStorage?.getItem(storageKey)||'[]');if(Array.isArray(stored))entries=new Map(stored.filter(row=>Array.isArray(row)&&row.length===2&&typeof row[0]==='string'&&typeof row[1]==='string'));} catch { /* Storage may be unavailable. */ }
      unresolvedReportRequests.set(storageKey,entries);
    }
  }
  let current=null,storageWritable=false;
  const persist=()=>{storageWritable=false;if(storageKey)try{const value=JSON.stringify([...entries]);globalThis.sessionStorage?.setItem(storageKey,value);storageWritable=globalThis.sessionStorage?.getItem(storageKey)===value;}catch{/* Keep the in-memory copy. */}};
  return {
    forPayload(payload) { const key=JSON.stringify(payload);if(!entries.has(key))entries.set(key,makeId());persist();current={key,id:entries.get(key)};return current.id; },
    get activeId() { return current?.id||null; },
    get hasUnresolved() { return entries.size>0; },
    get hasPersistentRecovery() { return storageWritable; },
    reset() { if(current){entries.delete(current.key);persist();}current=null; },
  };
}

// Bound read-only requests even when a response or JSON body never settles.
// The POST request and its idempotency recovery use their own lifecycle.
export async function readReportWithTimeout(path, timeoutMs=15000, signal) {
  const controller=new AbortController(); let timer, abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => { controller.abort(); reject(signal.reason); };
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, {once:true});
  });
  try {
    return await Promise.race([
      api(path,{signal:controller.signal}), cancelled,
      new Promise((_,reject)=>{timer=setTimeout(()=>{reject(Error('REPORT_READ_TIMEOUT'));controller.abort();},timeoutMs);}),
    ]);
  } finally {clearTimeout(timer); signal?.removeEventListener('abort', abort);}
}

function uploadAction(report, detail = false) {
  const upload = report.codegate_upload;
  if (upload?.eligible) return `<button class="button ${detail ? 'primary' : 'small cg-upload-inline'}" type="button" data-cg="report" data-value="${esc(report.report_id)}" data-build="${esc(upload.build_label)}" data-env="${esc(upload.environment)}">上传到 CodeGate</button>`;
  const reason = upload?.reason || '上传资格暂未取得';
  return `<span class="cg-local" title="${esc(reason)}">${!detail && report.scope==='project_latest' ? '本地汇总' : esc(reason)}</span>`;
}

export async function renderReports({project,signal,query,showPage,go,isCurrent=()=>true,readTimeoutMs=15000}) {
  let disposed=false;
  const controller = new AbortController();
  const readSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const dispose=()=>{disposed=true;controller.abort();};
  const readPage = path => readReportWithTimeout(path, readTimeoutMs, readSignal);
  const live=()=>!disposed&&!readSignal.aborted&&isCurrent();
  const base=`/api/case-library/projects/${encodeURIComponent(project.project_id)}/reports`, reportId=query.get('report_id');
  if (!live()) return dispose;
  showPage(`<div class="page-heading"><h1>${reportId?'测试报告预览':'报告'}</h1></div><p class="notice" role="status">正在读取报告资料，最多等待 ${Math.ceil(readTimeoutMs/1000)} 秒；如未完成，将显示可重试的提示。</p>`);
  if (reportId) {
    let r;
    try {r=await readPage(`${base}/${encodeURIComponent(reportId)}`);if(!r||r.report_id!==reportId)throw Error('REPORT_READ_INVALID');}
    catch(error){
      if(!live())return dispose;
      const root=`#/projects/${encodeURIComponent(project.project_id)}/reports`;
      showPage(`<div class="page-heading"><h1>测试报告预览</h1></div><p class="notice danger" role="alert">${esc(reportErrorMessage(error,'读取报告'))}</p>${errorDetailsHtml(error)}<a class="button" data-nav href="${root}?report_id=${encodeURIComponent(reportId)}">重试读取报告</a> <a data-nav href="${root}">返回报告列表</a>`);
      return dispose;
    }
    if(!live())return dispose;
    const scopeDetail=r.scope==='project_latest'
      ? ` · ${esc(r.group_key==='latest_per_case'?'每条用例最新一次':r.group_key==='all'?'所有历史范围展开（含重复用例）':scopeTitle(r.groups?.[0]?.scope))} · 截止 ${esc(formatReportTime(r.cutoff_at))}`
      : ` · ${esc(r.batch_id||r.run_id||r.task_id)}`;
    const countNote=r.scope==='project_latest'&&r.group_key==='latest_per_case'
      ? `项目不同用例 ${n(r,'case_count')} 条，每条只展示一次，按实际被测范围分为 ${r.groups?.length||0} 组；这些结果可能来自不同系统、时间和软件版本，不能当作同版本一轮验证。`
      : r.scope==='project_latest'&&r.group_key==='all'
        ? `项目不同用例 ${n(r,'case_count')} 条，历史范围展开 ${n(r,'entry_count')} 行；各范围分别统计，不能将组数相加。`
        : r.scope==='native_task'
          ? `任务覆盖 ${n(r.counts,'requested')} 条用例，未执行 ${n(r.counts,'not_run')} 条；这是任务范围快照，不是指定用例的单次运行。`
        : `请求 ${n(r.counts,'requested')} 条，未执行 ${n(r.counts,'not_run')} 条。`;
    const htmlUrl=`${base}/${encodeURIComponent(r.report_id)}/html`;
    showPage(`<div class="page-heading report-preview-heading">
      <div><h1>测试报告预览</h1><p>固定快照 · ${label(r.scope)}${scopeDetail} · 创建 ${esc(formatReportTime(r.created_at))}</p></div>
      <div class="actions">${uploadAction(r,true)}<a id="report-download" class="button" href="${htmlUrl}?download=1" download>下载 HTML</a><a class="button" href="${base}/${encodeURIComponent(r.report_id)}/json" download>导出 JSON</a></div>
    </div><p id="report-download-status" class="report-download-status" role="status" aria-live="polite"></p><p class="notice">这是已保存快照；后续复测不更新此报告。${countNote}未携带的媒体会在报告中明确列出。</p>
    <nav class="actions report-preview-links" aria-label="报告预览导航"><a class="text-link" data-nav href="#/projects/${encodeURIComponent(project.project_id)}/reports">返回报告列表</a><a class="text-link" href="${htmlUrl}" target="_blank" rel="noopener noreferrer">在新标签页打开完整报告</a></nav>
    <p id="report-frame-status" role="status" aria-live="polite">正在加载报告预览…</p><button id="report-frame-retry" class="button" type="button" hidden>重试加载预览</button><div class="report-frame-shell"><iframe class="report-preview" title="固定快照报告预览" sandbox="allow-same-origin allow-downloads"></iframe></div>`);
    const frame=document.querySelector('.report-preview'),status=document.querySelector('#report-frame-status'),retry=document.querySelector('#report-frame-retry'),download=document.querySelector('#report-download'),downloadStatus=document.querySelector('#report-download-status');
    const onDownload=()=>{if(live()&&downloadStatus)downloadStatus.textContent='已发起下载，请查看浏览器下载列表';};
    download?.addEventListener('click',onDownload);
    const unbind=frame&&status&&retry?bindReportFrame({frame,status,retry,url:htmlUrl,isCurrent:live}):()=>{};
    return ()=>{dispose();unbind();download?.removeEventListener('click',onDownload);};
  }
  const read=path=>readPage(path).then(value=>({value}),error=>({error}));
  const [savedResult,batchResult,recordResult,latest]=await Promise.all([
    read(base), read(`/api/case-library/projects/${encodeURIComponent(project.project_id)}/batches`),
    read(`/api/case-library/projects/${encodeURIComponent(project.project_id)}/execution-records`),
    read(`${base}/latest-preview?group_key=latest_per_case`),
  ]);
  if(!live())return dispose;
  const nativeData = { error: latest.error, value: { project_id: latest.value?.project_id,
    records: latest.value?.native_records, tasks: latest.value?.native_tasks } };
  // An incomplete response is unknown, not an empty result or evidence that a
  // previously selected batch/run/task no longer exists.
  for (const [result,key] of [[savedResult,'reports'],[batchResult,'batches'],[recordResult,'records']]) {
    if (!result.error&&!Array.isArray(result.value?.[key])) result.error=Error('REPORT_READ_INVALID');
  }
  if (!nativeData.error&&(!nativeData.value||nativeData.value.project_id&&nativeData.value.project_id!==project.project_id||!Array.isArray(nativeData.value.records)||!Array.isArray(nativeData.value.tasks))) nativeData.error=Error('REPORT_READ_INVALID');
  const savedData=savedResult.error?{reports:[]}:savedResult.value;
  const batchData=batchResult.error?{batches:[]}:batchResult.value;
  const recordData=recordResult.error?{records:[]}:recordResult.value;
  const savedReports=(savedData.reports||[]).map((report,index)=>({report,index,created:reportCreatedTime(report.created_at)})).sort((a,b)=>{
    const aInvalid=a.created===null,bInvalid=b.created===null;
    if(aInvalid||bInvalid)return aInvalid&&bInvalid?a.index-b.index:aInvalid?1:-1;
    return b.created-a.created||a.index-b.index;
  }).map(({report})=>report);
  const saved={...savedData,reports:savedReports};
  const batches=batchData.batches||[], runId=query.get('run_id'), batchId=query.get('batch_id'), nativeTaskId=query.get('native_task');
  const nativeRecords=!nativeData.error&&nativeData.value?nativeReportRunRecords(project,nativeData.value):[], nativeTasks=!nativeData.error&&nativeData.value?nativeReportTasks(project,nativeData.value):[];
  const records=[...new Map([...nativeRecords,...(recordData.records||[]).filter(row=>row.project_id===project.project_id)].map(row=>[row.run_id,row])).values()].sort((a,b)=>String(b.started_at||'').localeCompare(String(a.started_at||'')));
  const missingRun=runId&&!records.some(r=>r.run_id===runId), missingBatch=batchId&&!batches.some(b=>b.batch_id===batchId), missingTask=nativeTaskId&&!nativeTasks.some(task=>task.task_id===nativeTaskId);
  const unknownRun=missingRun&&(recordResult.error||nativeData.error), unknownBatch=missingBatch&&batchResult.error, unknownTask=missingTask&&nativeData.error;
  if ((missingRun&&!unknownRun)||(missingBatch&&!unknownBatch)||(missingTask&&!unknownTask)) throw Error('指定报告对象不属于当前项目、不存在或不符合正式记录条件。请返回报告列表，刷新后重新选择。');
  const reportHome=`#/projects/${encodeURIComponent(project.project_id)}/reports`;
  const retryLink=`<a data-nav href="${reportHome}">重新加载报告列表</a>`;
  const unavailableSelection=unknownRun||unknownBatch||unknownTask
    ? `<p class="notice danger" role="status">指定范围的记录暂未读取，无法确认是否存在，也不会自动替换其他范围。${retryLink}</p>` : '';
  const savedContent=()=>savedResult.error
    ? `<p class="notice danger">已保存报告暂未读取。${retryLink}</p>`
     : saved.reports.length ? `<div class="table-wrap"><table><thead><tr><th scope="col">生成时间 / 范围</th><th scope="col">用例数量</th><th scope="col">操作</th></tr></thead><tbody>${saved.reports.map(r=>`<tr><td>${esc(formatReportTime(r.created_at))}<small>${label(r.scope)}${r.scope==='project_latest'?` · ${esc(r.group_key==='latest_per_case'?'每条用例最新一次':r.group_key==='all'?'所有历史范围展开（含重复用例）':scopeTitle(r.groups?.[0]?.scope))}`:''}</small></td><td>${r.scope==='project_latest'&&r.group_key==='all'?`${n(r,'case_count')} 条不同用例 / ${n(r,'entry_count')} 行`:`${n(r,'entry_count')} 条`}</td><td><a data-nav href="${reportHome}?report_id=${encodeURIComponent(r.report_id)}">预览报告</a> ${uploadAction(r)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="history-empty"><h3>尚未保存测试报告</h3><p>选择左侧范围，生成报告后即可预览和下载。</p></div>';
  const options=(latest.value?.group_options||[]).filter(o=>!['all','latest_per_case'].includes(o.group_key)), initialGroup='latest_per_case';
  const targetControl=`<details><summary>高级筛选：按被测范围或展开历史范围</summary><label class="field">结果选择<select id="report-group"><option value="latest_per_case" selected>全项目（每条用例最新一次）</option>${options.map((o,index)=>`<option value="${esc(o.group_key)}">仅范围 ${index+1} · ${esc(scopeOptionTitle(o.scope))}</option>`).join('')}<option value="all">所有历史范围展开（含重复用例）</option></select><small>测试时间和配置版本帮助区分同地址的历史范围；不同登记、配置、角色和软件版本仍分别保留。展开历史范围会重复列出用例，分组计数不能相加。</small></label></details>`;
  const latestControl=latest.error
    ? `<p class="notice danger">${esc(reportErrorMessage(latest.error,'读取全项目最新结果'))}</p>${errorDetailsHtml(latest.error)}<button class="button" id="report-reload-preview" type="button">重试加载预览</button>`
    : targetControl;
  showPage(`<div class="page-heading report-heading"><div><h1>测试报告</h1><p>选择测试范围，保存可预览、可导出的结果快照。</p></div><a class="button" data-nav href="#/projects/${encodeURIComponent(project.project_id)}/batches">查看测试记录</a></div>${unavailableSelection}<div class="report-layout"><section class="panel"><div class="panel-body"><h2>创建固定快照报告</h2><label class="field">报告范围<select id="report-scope"><option value="project_latest" ${runId||batchId||nativeTaskId?'':'selected'}>全项目（每条用例最新一次，仅本地报告）</option><option value="batch" ${batchId?'selected':''}>指定测试批次（可回传 CodeGate）</option><option value="run" ${runId?'selected':''}>单用例指定运行（可回传 CodeGate）</option><option value="native_task" ${nativeTaskId?'selected':''}>指定前端测试任务（可回传 CodeGate）</option></select></label><div id="report-latest-controls"><p>默认每条当前用例只展示最新一次结果；结果可能来自不同时间、被测系统、角色或软件版本，不能当作同一版本的一轮全量验证。</p>${latestControl}</div><label class="field" id="report-batch-field">测试批次<select id="report-batch"><option value="">请选择</option>${batches.filter(b=>['FINISHED','CANCELLED','INTERRUPTED'].includes(b.state)).map(b=>`<option value="${esc(b.batch_id)}" ${batchId===b.batch_id?'selected':''}>${esc(formatReportTime(b.created_at))} · ${esc(b.software_version||'版本未提供')} · ${b.items.length} 条 · ${esc(stateLabel(b.state))}</option>`).join('')}</select>${batchResult.error?`<small>测试批次暂未读取，不能选择或生成该范围。${retryLink}</small>`:''}</label><label class="field" id="report-run-field">具体运行<select id="report-run"><option value="">请选择</option>${records.map(row=>runOption(row,runId)).join('')}</select>${recordResult.error?`<small>普通运行暂未读取；已读取的前端运行仍可选择。${retryLink}</small>`:''}${nativeData.error?`<small>前端 DSH 运行暂未读取；已读取的普通运行仍可选择。${retryLink}</small>`:''}</label><label class="field" id="report-native-task-field">前端测试任务<select id="report-native-task"><option value="">请选择</option>${nativeTasks.map(task=>nativeTaskOption(task,nativeTaskId)).join('')}</select><small>这是前端测试任务范围，不是普通测试批次；请选择已结束的任务；如无法生成，请根据提示核对任务状态后重试。</small>${nativeData.error?`<small>前端任务列表暂未读取，不能选择或替代任务。${retryLink}</small>`:''}</label><details class="workflow-details"><summary>附件选项：视频与 Trace</summary><p>截图默认内嵌；可选择原始录像、中文回放和 Trace。附件合计上限 80 MB；超限或缺失项明确标记，不输出本机链接冒充离线附件。</p><label><input type="checkbox" id="report-video">携带视频（可能较大）</label><label><input type="checkbox" id="report-trace">携带 Trace（请确认无敏感业务资料）</label></details><div id="report-message" role="status" aria-live="polite"></div><div class="report-create-actions"><button class="button primary" id="report-create" type="button">生成快照并预览</button><button class="button" id="report-upload" type="button" aria-describedby="report-upload-reason" disabled>生成并上传到 CodeGate</button><button class="button" id="report-cancel" type="button" hidden>取消生成</button></div><small class="muted" id="report-upload-reason"></small></div></section><section class="panel report-saved"><div class="panel-header"><h2>已保存报告</h2></div><div id="report-saved-list">${savedContent()}</div></section></div><section class="panel" id="report-latest-panel"><div class="panel-body"><h2>全项目最新结果预览</h2><div id="report-latest-preview" aria-live="polite"><p class="notice">正在加载每条用例的最新结果…</p></div></div></section>`);
  if(!live())return dispose;
  // Capture this page's controls so a late reply cannot select another page's DOM.
  const controls=new Map(['scope','group','message','create','upload','upload-reason','saved-list','cancel','latest-controls','latest-panel','batch-field','run-field','native-task-field','latest-preview','reload-preview','video','trace','batch','run','native-task'].map(id=>[`#report-${id}`,document.querySelector(`#report-${id}`)]));
  const $=selector=>controls.get(selector), message=$('#report-message'), button=$('#report-create'), cancel=$('#report-cancel');
  const upload=$('#report-upload'), uploadReason=$('#report-upload-reason');
  const bindingReason=savedResult.error?'未能读取 CodeGate 关联状态':savedData.codegate_upload_blocker;
  const livePage=()=>live()&&Boolean($('#report-scope'))&&$('#report-scope').isConnected!==false;
  const tracker=createReportRequestTracker(undefined,project.project_id); let sending=false,ready=false,sequence=0,pendingId=null;
  const recoveryNotice=()=>tracker.hasUnresolved?'有未确认的报告生成请求；用原范围和附件重试可核对原请求，也可查看已保存报告。':'';
  message.textContent=recoveryNotice();
  const lockable=['scope','group','video','trace','batch','run','native-task'].map(id=>$(`#report-${id}`)).filter(Boolean);
  let previousDisabled=null;
  const lockForm=()=>{previousDisabled=lockable.map(control=>control.disabled);lockable.forEach(control=>{control.disabled=true;});};
  const unlockForm=()=>{if(previousDisabled){lockable.forEach((control,index)=>{control.disabled=previousDisabled[index];});previousDisabled=null;}};
  const selectedGroup=()=>$('#report-group')?.value||initialGroup;
  const scope=()=>$('#report-scope').value;
  const toggle=()=>{ if(!livePage())return; $('#report-latest-controls').hidden=scope()!=='project_latest'; $('#report-latest-panel').hidden=scope()!=='project_latest'; $('#report-batch-field').hidden=scope()!=='batch'; $('#report-run-field').hidden=scope()!=='run'; $('#report-native-task-field').hidden=scope()!=='native_task'; button.disabled=sending||scope()==='project_latest'&&(!ready||!selectedGroup())||scope()==='batch'&&Boolean(batchResult.error)||scope()==='native_task'&&Boolean(nativeData.error)||scope()==='run'&&records.length===0&&Boolean(recordResult.error||nativeData.error);
    const projectLatest = scope() === 'project_latest';
    upload.hidden = false;
    upload.disabled = projectLatest || button.disabled || Boolean(bindingReason);
    upload.classList.toggle('primary', !projectLatest);
    uploadReason.textContent = bindingReason || (projectLatest ? '全项目汇总仅限本地查看；将上方报告范围切为指定前端测试任务、测试批次或单次运行即可生成并上传到 CodeGate。' : '');
    button.classList.toggle('primary', projectLatest);
    button.textContent = projectLatest ? '生成快照并预览' : '仅生成预览';
  };
  const load=async (group, initialPreview)=>{
    if(!livePage())return;
    const token=++sequence;ready=false;toggle();
    if (!group) { $('#report-latest-preview').innerHTML='<p class="notice">请选择被测范围以查看最新结果。</p>'; return; }
    $('#report-latest-preview').innerHTML='<p class="notice">正在加载最新结果…</p>';
    try {
      const preview=initialPreview ?? await readPage(`${base}/latest-preview?group_key=${encodeURIComponent(group)}`);
      if (!livePage()||token!==sequence) return;
      $('#report-latest-preview').innerHTML=renderLatestPreview(preview);
      ready=preview.group_key===group&&n(preview,'case_count')>0;
      if(!sending&&scope()==='project_latest')message.textContent=ready?recoveryNotice():n(preview,'case_count')?'预览范围与所选范围不一致，请重新加载。':'项目当前没有用例，无法生成全项目最新结果报告。';
    } catch (error) {
      if (!livePage()||token!==sequence) return;
      $('#report-latest-preview').innerHTML=`<p class="notice danger">${esc(reportErrorMessage(error,'读取最新结果预览'))}</p>${errorDetailsHtml(error)}<button class="button" type="button" id="report-preview-retry">重试加载预览</button>`;
      if(!sending&&scope()==='project_latest')message.textContent='未取得最新结果预览，暂不能生成报告。';
    }
    toggle();
  };
  $('#report-scope').onchange=()=>{if(!livePage()||sending)return;message.textContent=recoveryNotice();toggle();};
  $('#report-group')?.addEventListener('change',event=>{if(!livePage()||sending)return;message.textContent=recoveryNotice();load(event.target.value);});
  $('#report-latest-preview').addEventListener('click',event=>{if(livePage()&&!sending&&event.target.closest('#report-preview-retry'))load(selectedGroup());});
  $('#report-reload-preview')?.addEventListener('click',()=>{if(livePage())go(`#/projects/${encodeURIComponent(project.project_id)}/reports`);});
  if (!latest.error) load(initialGroup, latest.value);
  else $('#report-latest-preview').innerHTML='<p class="notice danger">暂时无法取得全项目最新结果；请点击上方“重试加载预览”。</p>';
  toggle();
  cancel.onclick=async()=>{
    if (!livePage()||!pendingId||cancel.disabled) return;
    cancel.disabled=true;const cancellingId=pendingId;
    try {const result=await api(base+'/cancel',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({request_id:cancellingId})});if(!livePage()||pendingId!==cancellingId)return;message.textContent=result.state==='FINISHED'?'快照已先完成，保留已生成结果。':result.state==='CANCEL_REQUESTED'?'已请求取消，等待服务端确认。':'未找到待取消的生成请求。请核对已保存报告列表；不会据此新建快照。';}
    catch(error){if(!livePage()||pendingId!==cancellingId)return;renderErrorBox(message, error, { message: reportErrorMessage(error,'取消生成') });cancel.disabled=false;}
  };
  const generate=async(withUpload)=>{
    if (!livePage()||sending) return;
    const kind=scope(), payload={scope:kind,include_video:$('#report-video').checked,include_trace:$('#report-trace').checked};
    if (kind==='batch'&&batchResult.error||kind==='native_task'&&nativeData.error||kind==='run'&&!records.some(row=>row.run_id===$('#report-run').value)) {message.textContent='所选范围尚未读取或未选择，请重新加载并选择已取得的记录。';return;}
    if (kind==='project_latest') {payload.group_key=selectedGroup();if (!ready||!payload.group_key) {message.textContent='请先选择被测范围并完成预览。';return;}}
    else {const key=kind==='batch'?'batch_id':kind==='native_task'?'task_id':'run_id',selector=kind==='batch'?'#report-batch':kind==='native_task'?'#report-native-task':'#report-run';payload[key]=$(selector).value;if (!payload[key]) {message.textContent='请先选择固定报告范围。';return;}}
    payload.request_id=tracker.forPayload(payload);
    pendingId=payload.request_id;
    const storageWarning=()=>tracker.hasPersistentRecovery?'':'当前浏览器无法在刷新后保留请求，请勿刷新；如需离开，请先查看已保存报告。';
    sending=true;lockForm();toggle();cancel.hidden=false;cancel.disabled=false;message.textContent=`正在核对证据并保存快照；范围和附件暂不可更改。${storageWarning()}`;
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),120000);
    try {const report=await api(base,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:controller.signal});if(!report?.report_id)throw Error('REPORT_RESPONSE_INCOMPLETE');if(!livePage())return;tracker.reset();pendingId=null;
      if(withUpload && report.codegate_upload.eligible){
        saved.reports=[{...report,entry_count:report.entry_count ?? report.entries.length},...saved.reports.filter(r=>r.report_id!==report.report_id)];
        $('#report-saved-list').innerHTML=savedContent();
        sending=false;cancel.hidden=true;unlockForm();toggle();message.textContent='固定快照已保存。';
        try {
          const {reportDialog}=await import('./codegate.js');
          if(livePage()) await reportDialog(project.project_id, report.report_id, report.codegate_upload.build_label, report.codegate_upload.environment);
        } catch(error) { if(livePage()) renderErrorBox(message,error,{message:'报告已保存，上传窗口未能打开。可从已保存报告重试。'}); }
        return;
      }
      go(`#/projects/${encodeURIComponent(project.project_id)}/reports?report_id=${encodeURIComponent(report.report_id)}`);}
    catch(error){if(!livePage())return;const code=errorCode(error),cancelled=code==='REPORT_CANCELLED',preSaveRejections=new Set(['REPORT_SCOPE_INVALID','REPORT_TASK_NOT_IN_PROJECT','REPORT_TASK_NOT_FINISHED','REPORT_BATCH_NOT_FINISHED','REPORT_RUN_NOT_IN_PROJECT','REPORT_RUN_IDENTITY_MISMATCH','REPORT_RUN_NOT_FINISHED','NATIVE_DSH_TASK_NOT_FOUND']);
      const definite=Number.isInteger(error.status)&&error.status>=400&&error.status<500&&preSaveRejections.has(code);
      renderErrorBox(message, error, { message: definite?reportErrorMessage(error,'生成报告'):`${cancelled?'本次请求已取消。':'生成结果暂未确认。'}报告可能已保存；请先查看已保存报告，或用相同范围和附件重试：已有报告会返回，未保存时会继续生成。${storageWarning()}${error.status>=500?`（${reportErrorMessage(error,'生成报告')}）`:''}` });
      if(definite)tracker.reset();pendingId=null;sending=false;cancel.hidden=true;unlockForm();toggle();}
    finally {clearTimeout(timer);}
  };
  button.onclick=()=>generate(false);
  upload.onclick=()=>generate(true);
  return dispose;
}
