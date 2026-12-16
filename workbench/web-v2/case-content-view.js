import { esc } from './workflow.js';

export function stripLeadingStepNumber(text, order) {
  const value = String(text ?? '');
  const firstLine = value.split(/[\r\n]/, 1)[0];
  const prefix = /^[^\S\r\n]*(?:[（(]([0-9０-９]+)[)）]|([0-9０-９]+)(?:[、)）]|[.．](?![0-9０-９]))|(?:步骤\s*|step\s+)([0-9０-９]+)(?:[:：、]|[.．](?![0-9０-９])|(?=\s|$)))/i.exec(firstLine);
  if (!prefix) return value;
  const number = (prefix[1] ?? prefix[2] ?? prefix[3])
    .replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10)).replace(/^0+/, '');
  if (!number || number !== String(order)) return value;
  return value.slice(prefix[0].length).replace(/^[^\S\r\n]+/, '');
}

export function finalExpectedHtml(steps, source) {
  if (source?.expected_mode !== 'FINAL' || steps?.length !== 1 || !steps[0].expected?.trim()) return '';
  const { action, expected } = steps[0];
  return `<div class="step-pair final-expected"><div><small>操作步骤 · 按顺序执行</small><p>${esc(action)}</p></div><div><small>最终预期 · 完成后核对一次</small><p>${esc(expected)}</p></div></div>`;
}

export function designBadges(content) {
  return [content?.scenario_type, content?.priority].filter(Boolean).map(value => `<span class="badge">${esc(value)}</span>`).join(' ');
}
export function designFields(content) {
  return [['scenario_type','场景类型',['主流程','边界值','异常拒绝','状态流转','幂等','权限']], ['priority','优先级',['P0','P1','P2']]].map(([key,label,values]) =>
    `<label class="field"><span>${label}</span><select name="${key}"><option value="">未指定</option>${values.map(v => `<option${content[key] === v ? ' selected' : ''}>${v}</option>`).join('')}</select></label>`).join('');
}

export function caseReturnContext(project,query) {
  const projectBase=`#/projects/${encodeURIComponent(project.project_id)}`;
  const fallback=`${projectBase}/cases`;
  const requested=query.get('return')||'';
  const returnPath=requested.split('?')[0];
  const fromProject=returnPath===projectBase;
  const fromAutomation=returnPath===`${projectBase}/automation`;
  const fromNative=returnPath===`${projectBase}/native-dsh`;
  const casesBase=`${projectBase}/cases`;
  const caseSuffix=returnPath.startsWith(`${casesBase}/`)?returnPath.slice(casesBase.length+1):'';
  const fromCases=returnPath===casesBase||/^[A-Za-z0-9_-]+$/.test(caseSuffix);
  return {back:fromProject||fromAutomation||fromNative||fromCases?requested:fallback,
    backLabel:fromProject?'返回项目':fromAutomation?'返回脚本与运行':fromNative?'返回前端测试':'返回用例'};
}

// Reading a confirmed version does not require execution history or readiness.
// Keep these requests on the pages where their results are actually used.
export function renderCaseContent({project,item,version,query,showPage,go,statusText,sourceHtml='',onEdit,onDelete}) {
  const content=version.content,base=`#/projects/${encodeURIComponent(project.project_id)}/cases/${encodeURIComponent(item.case_id)}`;
  const href=tab=>{const next=new URLSearchParams(query);next.set('version',version.version);next.set('tab',tab);return `${base}?${next}`;};
  const reviewHref=`#/projects/${encodeURIComponent(project.project_id)}/cases?${new URLSearchParams({selected:item.case_id,review:'all',return:href('content')})}`;
  const reviewLink=version.version===item.current_version&&content.status!=='CONFIRMED'?`<a class="button" data-nav href="${esc(reviewHref)}">核对并确认此用例</a>`:'';
  const {back,backLabel}=caseReturnContext(project,query);
  showPage(`<div class="page-heading case-heading"><div><a data-nav href="${esc(back)}">← ${esc(backLabel)}</a><h1>${esc(content.external_id)} · ${esc(content.title)}</h1><p>${esc(content.module||'未填写模块')} · 用例 v${version.version}</p></div><div class="actions">${reviewLink}<a class="button" data-nav href="${esc(href('scripts'))}">脚本与运行</a></div></div>
    <label>用例版本 <select id="content-version">${[...item.versions].reverse().map(v=>`<option value="${v.version}" ${v.version===version.version?'selected':''}>v${v.version}${v.version===item.current_version?' · 当前':' · 历史只读'}</option>`).join('')}</select></label>
    <nav class="case-tabs" aria-label="用例详情页签">${[['results','结果与证据'],['content','用例内容'],['scripts','自动化脚本'],['history','历史结果']].map(([tab,label])=>`<a data-nav href="${esc(href(tab))}" ${tab==='content'?'aria-current="page" class="active"':''}>${label}</a>`).join('')}</nav>
    <section class="panel"><div class="panel-header"><h2>原始用例正文</h2>${version.version===item.current_version?`<div class="actions"><button class="button" id="edit-case">${content.requirements_origin?'创建用例修订稿':'编辑当前版本'}</button>${onDelete?'<button type="button" class="button danger" id="delete-current-case">删除用例</button>':''}</div>`:'<span>历史正文只读</span>'}</div><div class="panel-body"><p>内容状态：${esc(statusText(content.status))} · 用例类型：${content.case_type==='BACKEND'?'后端':content.case_type==='UI'?'前端 UI':'未分类'}</p>${designBadges(content)}${!content.case_type&&version.version===item.current_version?'<p class="notice warning">此用例尚未分类。点击“编辑当前版本”，在“用例类型”中选择前端 UI 或后端后保存。</p>':''}<h3>前置条件</h3><p class="preserve-text">${esc(content.preconditions||'未填写')}</p><h3>测试数据</h3><p class="preserve-text">${esc(content.test_data||'未填写')}</p>${finalExpectedHtml(content.steps, item.root_source) || content.steps.map(step=>`<article class="step-pair"><strong class="case-step-order">${esc(step.order)}</strong><div><small>动作</small><p>${esc(stripLeadingStepNumber(step.action, step.order))}</p></div><div><small>原预期</small><p>${esc(stripLeadingStepNumber(step.expected, step.order)||'缺失，待确认')}</p></div></article>`).join('')}${sourceHtml}<details><summary>来源物理行列与版本身份</summary><pre>${esc(JSON.stringify({source:item.root_source,source_location:version.source_location||item.source_location,content_sha256:version.content_sha256,lineage:item.lineage},null,2))}</pre></details></div></section>`);
  document.querySelector('#edit-case')?.addEventListener('click',onEdit);
  document.querySelector('#delete-current-case')?.addEventListener('click',onDelete);
  document.querySelector('#content-version').onchange=event=>{
    const next=new URLSearchParams(query);next.set('version',event.target.value);next.set('tab','content');
    for(const key of ['run_id','native_run','batch_id','script_task','candidate'])next.delete(key);
    go(`${base}?${next}`);
  };
}

export async function loadCaseExecutionContext({project,item,version,query,api,loadNativeConsole}) {
  const endpoint=`/api/case-library/projects/${project.project_id}`;
  const native=loadNativeConsole(project,api,{caseId:item.case_id,caseVersion:version.version});
  const nativeResult=native.then(data=>{
    const ownsHistory=data.records?.some(row=>row.project_id===project.project_id&&row.case_id===item.case_id&&Number(row.case_version)===Number(version.version)&&String(row.content_sha256).toLowerCase()===String(version.content_sha256).toLowerCase());
    // Explicit legacy links and uncertain/missing native history retain the
    // original lookup. Never replace a failed lookup with a false empty result.
    return ownsHistory&&!data.load_error&&(query.get('tab')||'results')==='results'&&!query.has('run_id')&&!query.has('batch_id');
  });
  // Native result actions navigate to the scripts page for selection/readiness.
  // Legacy candidates and admission are still freshly read there and on legacy links.
  const automation=nativeResult.then(nativeOnly=>nativeOnly?{candidates:[],deferred:true}:api(`${endpoint}/cases/${item.case_id}/automation?version=${version.version}`));
  const records=nativeResult.then(nativeOnly=>nativeOnly?{records:[]}:api(`${endpoint}/execution-records`));
  return Promise.all([automation,native,records]);
}
