import { describeError, errorCode } from './error-messages.js';
import {manualStepSummary,manualRecordsHtml} from './manual-check-ui.js';
import { esc } from './workflow.js';
import { api } from './api.js';
import { stripLeadingStepNumber } from './case-content-view.js';
import { nativeDshDiagnosticsHtml } from './native-dsh.js';
import { executionSteps, stepResultLabel, stepOutcomeNotice, executionMediaFiles, executionMediaUrl, windowRecordingNoticeHtml, enhanceMedia } from './execution-media.js';

const date = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '时间未记录';
const result = value => ({ INCOMPLETE:'未完成 · 人工未确认', PASSED: '运行通过', COMPLETED: '已完成', FAILED: '失败', ERROR: '执行异常', TIMEDOUT: '超时', TIMED_OUT: '超时', RUNNING: '运行中', NOT_RUN: '未执行', CANCELLED: '已取消', INTERRUPTED: '已中断', PARTIAL:'部分完成', BLOCKED:'已阻塞', STOPPING:'正在停止', STOP_UNCONFIRMED:'停止未确认' }[value] || value || '结果未知');
const failedStatus = status => ['FAILED','TIMEDOUT','TIMED_OUT','ERROR'].includes(status);
const terminalTask = status => ['COMPLETED','PARTIAL','FAILED','CANCELLED','INTERRUPTED','TIMED_OUT','TIMEDOUT','BLOCKED'].includes(status);
const sha = value => String(value || '').toLowerCase();
const identity = row => `${row.case_id}:${row.case_version}:${sha(row.content_sha256)}`;
const formal = row => row.purpose === 'case' && row.counts_for_case === true && ['CURRENT', 'HISTORICAL'].includes(row.binding_status);
const latestFirst = (a, b) => String(b.finished_at || b.started_at || b.created_at || '').localeCompare(String(a.finished_at || a.started_at || a.created_at || ''));
const caseHref = (project, row, tab = 'results') => `#/projects/${encodeURIComponent(project.project_id)}/cases/${encodeURIComponent(row.case_id)}?version=${encodeURIComponent(row.case_version)}&tab=${tab}${tab === 'results' ? `&native_run=${encodeURIComponent(row.run_id || row.latest_run_id || '')}` : ''}`;
const executionName = row => row.kind === 'REGISTER_EXISTING_DRAFT' ? (row.status === 'COMPLETED' ? '登记完成 · 未运行' : '仅登记现有稿件') : row.execution_kind === 'FROZEN_SCRIPT_RERUN' || row.kind === 'FROZEN_SCRIPT_RERUN' ? '原脚本复跑' : '原生 DSH 自测';
const evidenceLabel = row => {
  const coverage=nativeAssertionCoverage(row);
  return row.evidence_status==='COMPLETE' && coverage.total && !coverage.missing ? '采集完整' : coverage.missing ? `断言实际 ${coverage.actual}/${coverage.total} · 采集不完整` : row.evidence_status==='INCOMPLETE'?'采集不完整':row.evidence_status?'断言覆盖待核验':'历史记录未登记步骤采集';
};

export async function loadNativeConsole(project, api, options = {}) {
  try {
    const {caseId, caseVersion, taskId, ...requestOptions} = options;
    const query = new URLSearchParams({view:'summary'});
    if(taskId)query.set('task_id',taskId);
    if(caseId)query.set('case_id',caseId);
    if(caseVersion != null)query.set('case_version',String(caseVersion));
    const data = await api(`/api/case-library/projects/${encodeURIComponent(project.project_id)}/native-dsh/console?${query}`, requestOptions);
    if (data?.project_id !== project.project_id) throw Error('DSH_PROJECT_MISMATCH');
    return data;
  } catch (error) {
    return { project_id: project.project_id, scripts: [], records: [], tasks: [], load_error: describeError(error) };
  }
}

// Version and content identity are both required. A later diagnostic can never replace a case result.
export function nativeConsoleModel(project, data, { caseId, version, currentOnly = false, taskId } = {}) {
  const owns = row => row.project_id === project.project_id;
  const matches = row => {
    if (!owns(row) || (taskId && row.task_id !== taskId && !row.task_ids?.includes(taskId))) return false;
    if (caseId && row.case_id !== caseId) return false;
    if (version && (Number(row.case_version) !== Number(version.version) || sha(row.content_sha256) !== sha(version.content_sha256))) return false;
    if (currentOnly) {
      const item = project.cases?.find(item => item.case_id === row.case_id);
      const current = item?.versions?.find(v => Number(v.version) === Number(item.current_version));
      if (!current || Number(row.case_version) !== Number(current.version) || sha(row.content_sha256) !== sha(current.content_sha256)) return false;
    }
    return true;
  };
  const allScripts = (data.scripts || []).filter(owns).filter(row => row.source?.available !== false && formal(row)).map(row => ({...row}));
  const versions = new Map();
  for (const row of [...allScripts].sort((a, b) => String(a.created_at || a.started_at).localeCompare(String(b.created_at || b.started_at)) || String(a.script_id).localeCompare(String(b.script_id)))) {
    const key = identity(row), number = (versions.get(key) || 0) + 1;
    versions.set(key, number); row.display_version = `D${number}`;
  }
  const scripts = allScripts.filter(matches);
  const records = (data.records || []).filter(matches).sort(latestFirst);
  const cases = records.filter(formal), excluded = records.filter(row => !formal(row));
  const latest = [...new Map(records.filter(row => row.purpose === 'case' && ['CURRENT','HISTORICAL'].includes(row.binding_status)).reverse().map(row => [identity(row), row])).values()].sort((a, b) => String(a.external_id).localeCompare(String(b.external_id)));
  const drafts = (data.drafts || []).filter(matches).sort(latestFirst);
  return { scripts, records, drafts, cases, excluded, latest, tasks: (data.tasks || []).filter(row => !taskId || (row.task_id === taskId && (!Object.prototype.hasOwnProperty.call(row, 'project_id') || String(row.project_id) === String(project.project_id)))), load_error: data.load_error, passed: latest.filter(row => formal(row) && row.status === 'PASSED').length, failed: latest.filter(row => formal(row) && failedStatus(row.status)).length };
}

export function nativeTaskProgress(task, records = []) {
  if (terminalTask(task.status) && task.results_unverified)
    return {terminal:true,locked:false,count:null,passed:null,failed:null};
  const own=records.filter(row=>row.task_id===(task.task_id||task.id) && formal(row));
  return {terminal:terminalTask(task.status),locked:task.status==='STOP_UNCONFIRMED',count:task.completed ?? own.length,
    passed:task.counts?.passed ?? own.filter(row=>row.status==='PASSED').length,failed:task.counts?.failed ?? own.filter(row=>failedStatus(row.status)).length};
}

function safeArtifactUrl(project, value) {
  const prefix = `/api/case-library/projects/${encodeURIComponent(project.project_id)}/native-dsh/tasks/`;
  const imported = `/api/case-library/projects/${encodeURIComponent(project.project_id)}/imported-scripts/`;
  if(typeof value==='string'&&value.startsWith(imported)&&/^[\w-]+\/\d+\/imported-script-[a-f0-9]{64}\/files\/(?:manifest|\d+)$/.test(value.slice(imported.length)))return value;
  return typeof value === 'string' && value.startsWith(prefix) && value.includes('/files/') && !/[<>"\s]/.test(value) ? value : '';
}
function artifactLink(project, artifact) {
  const url = safeArtifactUrl(project, artifact.url);
  return url ? `<a href="${esc(url)}" target="_blank" rel="noreferrer">${esc(artifact.name || artifact.kind || '证据文件')}</a>` : '<span>证据地址不可用</span>';
}
function sourceHtml(project, row) {
  const url = safeArtifactUrl(project, row.script_url || row.source?.script_url);
  if (!url || row.source?.available === false) return `<p class="notice warning">冻结脚本不可读取：${esc(row.source?.reason ? describeError(row.source.reason) : '没有可核验的脚本文件')}。${row.draft_id ? '稿件登记保留，未执行。' : '原运行状态保留，不计入可信用例通过。'}</p>`;
  return `<details class="native-script-source"><summary>查看冻结脚本内容</summary><p><button type="button" class="button small" data-native-source="${esc(url)}">载入脚本内容</button> <a href="${esc(url)}" target="_blank" rel="noreferrer">打开脚本文件</a></p><pre data-native-source-content tabindex="0">点击载入，读取${row.draft_id ? '登记时' : '本次运行'}冻结的脚本。</pre></details>`;
}
const valueText = value => typeof value === 'string' ? (value === '' ? '""' : value) : value === undefined ? '未单独采集可信实际值' : JSON.stringify(value, null, 2);
const trustedValue = value => ['PLAYWRIGHT_MATCHER_RESULT','PLAYWRIGHT_MATCHER_ARGUMENTS','PLAYWRIGHT_SOFT_MATCHER_ARGUMENTS','PLAYWRIGHT_LOCATOR_OBSERVATION','HUMAN_SELF_REPORTED'].includes(value?.value_source) && !value.value_unavailable_reason && value.actual_present !== false && value.actual_recorded !== false && Object.hasOwn(value,'actual') && value.actual !== undefined;
export function nativeAssertionCoverage(run) {
  if(run.evidence_deferred && run.assertion_coverage)return run.assertion_coverage;
  const assertions=(run.step_replay?.steps || []).flatMap(step=>step.assertions || []);
  const actual=assertions.filter(trustedValue).length;
  return {total:assertions.length,actual,missing:assertions.length-actual};
}
const unavailableReasonLabels = {
  SENSITIVE_OR_UNSUPPORTED_ATTRIBUTE_NOT_CAPTURED:'该属性不在安全采集范围；请检查测试断言或联系维护人员。',
  SENSITIVE_OR_UNSUPPORTED_URL_NOT_CAPTURED:'该地址不在安全采集范围；请检查测试断言或联系维护人员。',
  SENSITIVE_LOCATOR_VALUE_NOT_CAPTURED:'该定位结果不在安全采集范围；请检查测试断言或联系维护人员。',
  LOCATOR_VALUE_NOT_SAFE_OR_AVAILABLE:'页面值未能安全采集；请检查测试断言或联系维护人员。',
  LOCATOR_OBSERVATION_TIMEOUT:'页面值采集超时；请检查页面状态后重试。',
  LOCATOR_OBSERVATION_UNAVAILABLE:'页面值采集未完成；请检查页面状态或联系维护人员。',
  MATCHER_DID_NOT_EXPOSE_SAFE_ACTUAL:'断言未提供可安全采集的实际值；请检查测试断言或联系维护人员。',
  MATCHER_CAPTURE_SOURCE_UNVERIFIED:'未能核验实际值的采集来源；请检查原始运行记录。',
  MATCHER_VALUES_UNAVAILABLE:'断言未提供实际值；请检查测试断言或联系维护人员。',
  MATCHER_VALUES_REDACTED_OR_LIMITED:'实际值未能完整采集；请检查测试断言或联系维护人员。',
  UNSUPPORTED_MATCHER:'当前断言类型不支持实际值采集；请检查测试断言或联系维护人员。',
};
const unavailableActual = reason => {
  if(!reason)return '未单独采集可信实际值';
  const message=Object.hasOwn(unavailableReasonLabels,reason)?unavailableReasonLabels[reason]:'未单独采集可信实际值；请检查测试断言或联系维护人员。';
  const code=typeof reason==='string' && /^[A-Z][A-Z0-9_]{0,119}$/.test(reason) ? `<details><summary>技术原因（原始代码）</summary><code>${esc(reason)}</code></details>` : '';
  return `${esc(message)}${code}`;
};
const observationLabel = data => data.value_source==='HUMAN_SELF_REPORTED'?'人工观察实物':data.value_source==='PLAYWRIGHT_LOCATOR_OBSERVATION' ? '断言结束后 DOM 实测' : data.value_source==='PLAYWRIGHT_MATCHER_RESULT' ? '原断言返回值' : '原断言实参';
const propertyLabel = matcher => ({toHaveText:'显示文字',toHaveValue:'字段值',toHaveClass:'样式类',toHaveCount:'匹配元素数',toBeVisible:'是否可见',toBe:'值相等',toMatch:'文本匹配',toContain:'包含检查'}[matcher] || matcher);
const stateExpectations = {
  toBeVisible:'可见', toBeHidden:'不可见', toBeEnabled:'可用', toBeDisabled:'禁用',
  toBeTruthy:'为真', toBeFalsy:'为假', toBeDefined:'已定义', toBeUndefined:'未定义', toBeNull:'空值',
};
function expectedText(a) {
  if (a.matcher_name==='toBeVisible' && (a.assertion_expected?.visible===false || a.assertion_expected==='hidden')) return '不可见';
  if (a.matcher_name==='toBeEnabled' && a.assertion_expected?.enabled===false) return '禁用';
  return stateExpectations[a.matcher_name] || (a.expected_present !== false && Object.hasOwn(a,'assertion_expected') ? valueText(a.assertion_expected) : '预期值未采集');
}
const restrictedObservation = a => ['SENSITIVE_OR_UNSUPPORTED_ATTRIBUTE_NOT_CAPTURED','SENSITIVE_OR_UNSUPPORTED_URL_NOT_CAPTURED','SENSITIVE_LOCATOR_VALUE_NOT_CAPTURED'].includes(a.value_unavailable_reason);
const assertionData = a => a.error?.value_source ? {...a,...a.error} : a;
const failedAssertion = a => failedStatus(a.status || a.execution_status);

function namedLocator(text, caseText) {
  if (typeof text !== 'string') return '';
  const role = text.match(/^getByRole\(\s*['"](button|link|textbox|heading|checkbox|radio|tab)['"]\s*,\s*\{\s*name:\s*(['"])([^'"\\\n]{1,80})\2\s*(?:,\s*exact:\s*(?:true|false)\s*)?\}\s*\)$/);
  if (role && caseText.includes(role[3])) return '「'+role[3]+'」'+({button:'按钮',link:'链接',textbox:'输入框',heading:'标题',checkbox:'复选框',radio:'单选框',tab:'页签'}[role[1]]);
  const label = text.match(/^getBy(Placeholder|Label|Text)\(\s*(['"])([^'"\\\n]{1,80})\2\s*\)$/);
  return label && caseText.includes(label[3]) ? '「'+label[3]+'」'+(label[1]==='Placeholder'?'输入框':'') : '';
}

function failureCheckHtml(step, run) {
  const assertions=(step.assertions || []).map(assertionData);
  const failures=assertions.map((a,i)=>({a,i})).filter(({a})=>failedAssertion(a));
  if (!failures.length) {
    if(step.execution_status==='FAILED')return '<aside class="assertion-failure"><strong>步骤失败，未记录具体失败断言</strong><p>请核对本次运行错误和该步骤的录像。</p></aside>';
    const i=assertions.findIndex(a=>a.status==='PASSED' && a.recorded_clip && !restrictedObservation(a));
    return i>=0 ? `<button type="button" class="button small" data-locate-check="${i}">查看通过现场</button>` : '';
  }
  return '<aside class="assertion-failure" aria-label="失败断言">'+failures.map(({a,i})=>assertionArticle(step,run,a,i,true)).join('')+'</aside>';
}

function failureCopy(check) {
  if (!check) return {title:'步骤执行失败，未记录具体失败断言',actual:'这一步没有可用于判断原因的失败断言记录。'};
  if (restrictedObservation(check)) return {title:'检查未通过',actual:'该项的预期和实际值受采集限制。'};
  const known=trustedValue(check), value=check.actual, matcher=check.matcher_name || check.matcher;
  const expected=check.assertion_expected;
  const text=v=>typeof v==='string' ? (v===''?'空字符串':`「${v}」`) : valueText(v);
  const actual=!known?'未采集到实际值。':Array.isArray(value) && !value.length?'列表为空（0 项）':
    typeof value==='string' && /^[|｜]+$/.test(value)?`只读到分隔符「${value}」`:text(value);
  const target=text(expected);
  let title;
  if (known && check.expected_present!==false && typeof expected==='string' && ['toContain','toContainText','toContainEqual'].includes(matcher)) {
    title=check.is_not?`读到了不应出现的${target}`:Array.isArray(value)?`列表中没有${target}`:`未读到${target}`;
  } else if (known && typeof value==='number' && typeof expected==='number' && !check.is_not) {
    const comparison={toBeGreaterThan:'大于',toBeGreaterThanOrEqual:'大于等于',toBeLessThan:'小于',toBeLessThanOrEqual:'小于等于',toHaveCount:'等于',toBe:'等于',toEqual:'等于'}[matcher];
    if(comparison)title=`要求${comparison} ${expected}，实际为 ${value}`;
  }
  if(!title && matcher==='toBeVisible') {
    const visible=(expectedText(check)==='可见')!==Boolean(check.is_not);
    title=visible?'未通过可见性检查':'未通过隐藏状态检查';
  }
  if(!title && known && !check.is_not && matcher==='toBeTruthy' && value==='')title='检查需要有效值，实际读到空字符串';
  if(!title && known && !check.is_not && ['toEqual','toBe','toHaveText','toHaveValue'].includes(matcher) && typeof expected==='string')title=`期望值为${target}，实际值不符`;
  if(!title)title=check.failure_category==='MISSING_TEST_DATA'?'缺少用例要求的测试数据':'断言未通过';
  return {title,actual};
}

function scriptExpectation(a) {
    if(restrictedObservation(a))return '预期值未展示';
    const matcher=a.matcher_name || a.matcher;
    const comparison={toContain:'包含',toContainEqual:'包含',toContainText:'包含文字',toHaveText:'文字等于',toHaveValue:'值等于',toBe:'等于',toEqual:'等于',toStrictEqual:'等于',toBeGreaterThan:'大于',toBeGreaterThanOrEqual:'大于等于',toBeLessThan:'小于',toBeLessThanOrEqual:'小于等于',toHaveCount:'匹配元素数为'}[matcher];
    const expected=expectedText(a);
    return expected==='预期值未采集'?expected:(a.is_not?'不应':'应')+(comparison || (expected.startsWith('为')?'':'为'))+(comparison && typeof a.assertion_expected==='string'?'「'+expected+'」':expected);
}

function assertionArticle(step, run, a, i, linkToReplay=false) {
    const context=[step.action,step.expected].filter(Boolean).join(' ');
    const matcher=a.matcher_name || a.matcher || '', restricted=restrictedObservation(a);
    const target=restricted?'':namedLocator(a.target,context) || (trustedValue(a) && a.target_label && !/^(?:li|div|span|button|页面元素)$/i.test(a.target_label)?a.target_label:'');
    const l=a.location || a.source_location;
    const file=l && typeof l.file==='string' && Number.isSafeInteger(l.line) && l.line>0 ? l.file+':'+l.line : '';
    const canLookUp=!restricted && !target && run?.source?.available===true && l && l.file===run.entry &&
      Number.isSafeInteger(l.line) && l.line>0 && Number.isSafeInteger(l.column) && l.column>0 && !!stateExpectations[matcher];
    const ref=canLookUp?` data-failure-line="${l.line}" data-failure-column="${l.column}" data-failure-matcher="${esc(matcher)}"`:'';
    const expectation=scriptExpectation(a);
    let observed;
    if (restricted) observed='该观测不在安全采集范围。';
    else if (!trustedValue(a)) observed=matcher==='toBeVisible' || matcher==='toBeHidden'?'未采集到可见状态，无法确认控件是否缺失或被隐藏。':'未采集到可信实际值。';
    else if (matcher==='toBeVisible' && typeof a.actual==='boolean') observed=a.actual?'可见':a.node_count===0?'未匹配到元素（0 个）':'不可见';
    else if (Array.isArray(a.actual) && !a.actual.length) observed='空列表（0 项）';
    else observed=failedAssertion(a)?failureCopy(a).actual:valueText(a.actual);
    const action=linkToReplay?`<button type="button" class="button small" data-locate-check="${i}">定位这条失败断言</button>`:'';
    return `<article><strong>${failedAssertion(a)?'失败断言':esc(result(a.status || a.execution_status))} · 第 ${i+1}/${step.assertions.length} 条</strong><span class="assertion-target"${ref}>${esc(target || propertyLabel(matcher) || '断言')}</span><dl><dt>预期</dt><dd>${esc(expectation)}</dd><dt>${a.value_source==='PLAYWRIGHT_LOCATOR_OBSERVATION'?'断言后实测':'实际'}</dt><dd>${esc(observed)}</dd></dl><small>${esc(matcher)}${file?' · '+esc(file):''}</small>${action}</article>`;
}

function registeredCheckImage(run,record,viewport=false) {
  const check=record.check;
  if (!check || restrictedObservation(check)) return '';
  const capture=check.target_capture;
  // The live worker can name its frame before the workbench registers a public file ID.
  // Accept that exact name only when this run contains one matching registered PNG.
  const name=viewport?capture?.viewport_file_name:capture?.file_name;
  const id=viewport?capture?.viewport_file_id:capture?.file_id;
  if(viewport && (!capture?.file_name || name!==capture.file_name.replace(/\.png$/,'-viewport.png')))return '';
  const matches=capture?.phase==='AFTER_MATCHER' && typeof name==='string' &&
    name.startsWith(record.step.step_id.toLowerCase()+'-target-') && /^case_step_[1-9]\d*-target-[a-f\d-]{36}(-viewport)?\.png$/i.test(name)
    ? run.files.filter(f=>f.kind==='trial_screenshot' && f.file_name===name && f.file_id.startsWith(run.run_id+'-') &&
      (!id || f.file_id===id)) : [];
  return matches.length===1 ? executionMediaUrl(run,matches[0].file_id) : '';
}

function assertionRect(check) {
  const r=check?.target_capture?.viewport_rect;
  return r && [r.x,r.y,r.width,r.height,r.viewport_width,r.viewport_height].every(Number.isFinite) &&
    r.x>=0 && r.y>=0 && r.width>0 && r.height>0 &&
    r.x+r.width<=r.viewport_width && r.y+r.height<=r.viewport_height ? r : null;
}

function renderAssertionProof(container,run,record) {
  const check=record.check;
  container.replaceChildren();
  if (!check || restrictedObservation(check)) return;
  const url=registeredCheckImage(run,record);
  const location=check.location || check.source_location;
  const hasLine=location?.file===run.entry && Number.isInteger(location?.line) && location.line>0 && run.source?.available;
  const dataOnly=['PLAYWRIGHT_MATCHER_ARGUMENTS','PLAYWRIGHT_SOFT_MATCHER_ARGUMENTS'].includes(check.value_source);
  const rect=assertionRect(check);
  const minimap=url && rect?`<svg viewBox="0 0 ${rect.viewport_width} ${rect.viewport_height}" role="img" aria-label="目标在当时视窗中的位置示意"><rect width="100%" height="100%" fill="#f0f4f5"/><rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" fill="#ffd3cf" stroke="#bb2938" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`:'';
  container.innerHTML=url
    ? `<figure class="assertion-target-proof"><figcaption>断言结束后的目标${minimap?' · 视窗位置与控件原图':' · 控件原图'}</figcaption>${minimap}<a href="${esc(url)}" target="_blank" rel="noreferrer"><img src="${esc(url)}" alt="红框标出这一条失败断言检查的控件"></a></figure>`
    : `<p class="triage-proof-note">${dataOnly?'这条断言比较的是脚本取出的值，未记录对应的页面位置。':'本次没有这条断言的控件截图。'}</p>`;
  if(!hasLine)return;
  const source=document.createElement('details');
  source.className='triage-source';
  source.innerHTML=`<summary>对照脚本 · 第 ${location.line} 行</summary><pre tabindex="0"></pre>`;
  container.append(source);
  source.addEventListener('toggle',async()=>{
    if(!source.open || source.dataset.loaded)return;
    const pre=source.querySelector('pre');
    pre.textContent='正在核对运行时的脚本…';
    try {
      const lines=await verifiedReplaySource(run);
      if (!lines || location.line>lines.length) throw Error();
      const mark=document.createElement('mark');
      mark.textContent=location.line+'  '+lines[location.line-1];
      pre.replaceChildren(mark);
      source.dataset.loaded='true';
    } catch {pre.textContent='未能核验本次运行的脚本原文。';}
  });
}

function showFailureOverview(host, run, failures, openRecord) {
  const overview=host.closest('.native-case-results')?.querySelector('[data-failure-overview-for]');
  if (!overview || overview.dataset.failureOverviewFor!==run.run_id || !failures.length) return;
  const groups=new Map();
  failures.forEach((record,i)=>{
    if(!groups.has(record.step))groups.set(record.step,[]);
    groups.get(record.step).push(i);
  });
  const list=[...groups].map(([step,indices])=>`<li><strong>第 ${esc(step.order)} 步</strong> <span class="preserve-text">${esc(stripLeadingStepNumber(step.action, step.order))}</span>
    <ul>${indices.map(i=>{const r=failures[i];return `<li><button type="button" data-open-failure="${esc(i)}"><span>${r.check?'断言 '+esc(r.index+1):'步骤失败'}</span> ${esc(failureCopy(r.check).title)} <b aria-hidden="true">›</b></button></li>`;}).join('')}</ul></li>`).join('');
  overview.className='case-failure-overview';
  overview.innerHTML=`<header><b>本次未通过</b><span>${esc(groups.size)} 个步骤出现失败 · ${esc(date(run.started_at))}</span></header>
    <div class="failure-first" aria-live="polite"><small data-failure-position></small><h3 data-failure-title></h3>
    <p class="failure-step-action" data-failure-step></p>
    <dl><dt>用例要求</dt><dd data-failure-expected></dd><dt>脚本检查</dt><dd data-failure-script></dd><dt data-failure-actual-label></dt><dd data-failure-actual></dd></dl>
    <div data-assertion-proof></div>
    <div class="failure-overview-actions">
    ${failures.length>1?'<button type="button" class="button small" data-prev-failure>上一处失败</button><button type="button" class="button small" data-next-failure>下一处失败</button>':''}
    <button type="button" class="button primary small" data-locate-failure>查看这处回放</button></div></div>
    ${failures.length>1?`<details class="failure-directory"><summary>按步骤查看全部 ${esc(failures.length)} 处失败</summary><ol>${list}</ol></details>`:''}`;
  const position=overview.querySelector('[data-failure-position]'), title=overview.querySelector('[data-failure-title]');
  const step=overview.querySelector('[data-failure-step]'), expected=overview.querySelector('[data-failure-expected]');
  const actualLabel=overview.querySelector('[data-failure-actual-label]'), actual=overview.querySelector('[data-failure-actual]');
  const prev=overview.querySelector('[data-prev-failure]'), next=overview.querySelector('[data-next-failure]');
  let selectedIndex=0, returnFocus=null;
  const render=index=>{
    selectedIndex=index;
    const record=failures[index], copy=failureCopy(record.check);
    position.textContent=`第 ${index+1} 处 / 共 ${failures.length} 处 · 第 ${record.step.order} 步${record.check?' · 第 '+(record.index+1)+' 条断言':''}`;
    title.textContent=copy.title;
    step.textContent=stripLeadingStepNumber(record.step.action, record.step.order) || '步骤结果';
    expected.textContent=stripLeadingStepNumber(record.step.expected, record.step.order) || '未记录';
    overview.querySelector('[data-failure-script]').textContent=record.check?scriptExpectation(record.check):'本步没有已记录的失败断言';
    actualLabel.textContent=!record.check?'记录说明':record.check.value_source==='PLAYWRIGHT_LOCATOR_OBSERVATION'?'断言后实测':'脚本读到';
    actual.textContent=copy.actual;
    renderAssertionProof(overview.querySelector('[data-assertion-proof]'),run,record);
    if(prev)prev.disabled=index===0;
    if(next)next.disabled=index===failures.length-1;
    overview.querySelectorAll('[data-open-failure]').forEach(button=>{
      if(Number(button.dataset.openFailure)===index)button.setAttribute('aria-current','true');
      else button.removeAttribute('aria-current');
    });
  };
  overview.onclick=event=>{
    const button=event.target.closest('[data-open-failure], [data-prev-failure], [data-next-failure], [data-locate-failure]');
    if(!button || !overview.contains(button))return;
    if(button.hasAttribute('data-open-failure')){
      const index=Number(button.dataset.openFailure);
      if(!Number.isInteger(index) || !failures[index])return;
      render(index);
      openRecord(failures[index]);
      return;
    }
    if(button.hasAttribute('data-prev-failure') || button.hasAttribute('data-next-failure')){
      const direction=button.hasAttribute('data-prev-failure')?-1:1;
      render(selectedIndex+direction);
      openRecord(failures[selectedIndex]);
      return;
    }
    returnFocus=button;
    openRecord(failures[selectedIndex],true);
  };
  render(0);
  const stepsPane=host.querySelector('.execution-steps');
  const ledger=document.createElement('details');
  ledger.className='triage-step-ledger';
  ledger.innerHTML=`<summary>完整步骤与断言（${executionSteps(run).length} 步）</summary>`;
  ledger.append(...stepsPane.childNodes);
  stepsPane.append(overview,ledger);
  const layout=host.querySelector('.execution-evidence-layout');
  host.prepend(layout);
  host.querySelector(':scope > h4').textContent='录像与采集说明';
  const runDetails=host.closest('.native-run');
  runDetails.classList.add('native-inspection-run');
  const body=host.parentElement;
  const notes=document.createElement('details');
  notes.className='triage-technical';
  notes.innerHTML='<summary>运行信息与技术错误</summary>';
  for(const node of [...body.children]){
    if(node===host)break;
    notes.append(node);
  }
  host.after(notes);
  return {
    show(record){
      const index=failures.indexOf(record);
      if(index>=0 && index!==selectedIndex)render(index);
    },
    focus(){
      overview.scrollIntoView({block:'start'});
      const target=returnFocus?.isConnected?returnFocus:overview.querySelector('[data-locate-failure]');
      target.focus({preventScroll:true});
    }
  };
}

function bindAssertionReview(host, run, player) {
  if (!player || player.simple) return;
  const records=[];
  for (const step of executionSteps(run)) {
    const checks=(step.assertions || []).map(assertionData);
    if (step.execution_status==='FAILED' && !checks.some(failedAssertion)) {
      records.push({step, failed:true, label:`步骤 ${step.order} · 步骤失败（未记录失败断言）`,
        html:'<p>本步执行失败，未记录具体失败断言。请核对该步操作和运行错误。</p>'});
    }
    checks.forEach((check,i)=>records.push({step, check, index:i, failed:failedAssertion(check),
      label:`步骤 ${step.order} · 第 ${i+1} 条 · ${propertyLabel(check.matcher_name || check.matcher) || '断言'}`,
      html:assertionArticle(step,run,check,i)}));
  }
  if (!records.length) return;
  const failures=records.filter(r=>r.failed);
  const failedChecks=failures.filter(r=>r.check).length, otherFailures=failures.length-failedChecks;
  const summary=[failedChecks && failedChecks+' 条断言失败',otherFailures && otherFailures+' 步未记录失败断言'].filter(Boolean).join(' · ');
  const panel=document.createElement('section');
  panel.className='replay-assertion-review';
  const options=failed=>records.map((r,i)=>{
    const finding=r.failed && r.check ? failureCopy(r.check).title
      : typeof r.check?.assertion_expected==='string' ? r.check.assertion_expected.slice(0,60) : '';
    return r.failed===failed?`<option value="${i}">${esc(r.label)}${finding?' · '+esc(finding):''}</option>`:'';
  }).join('');
  panel.innerHTML=`<header><strong>回放断言</strong><span>${summary || '无已记录失败'}</span></header><div class="replay-check-controls"><select aria-label="选择回放断言">${failures.length?`<optgroup label="失败">${options(true)}</optgroup>`:''}<optgroup label="${records.every(r=>r.failed || r.check?.status==='PASSED')?'通过':'其他断言'}">${options(false)}</optgroup></select><button class="button small" type="button" data-review-seek>定位本步结果</button>${failures.length>1?'<button class="button small" type="button" data-prev-failure>上一处失败</button><button class="button small" type="button" data-next-failure>下一处失败</button>':''}<button class="button small" type="button" data-return-overview hidden>返回本次失败摘要</button></div><div class="replay-selected-check" aria-live="polite"></div><small data-review-note></small>`;
  host.querySelector('.media-selector').after(panel);
  const select=panel.querySelector('select'), detail=panel.querySelector('.replay-selected-check'), note=panel.querySelector('[data-review-note]');
  const viewport=host.querySelector('.media-video-viewport');
  const layer=document.createElement('div');
  layer.className='assertion-frame-layer';layer.hidden=true;
  layer.innerHTML='<div class="assertion-frame-canvas"><img class="assertion-frame-freeze" alt="断言结束时采集的页面"><span class="assertion-focus-box" aria-hidden="true"></span><strong class="assertion-focus-label"></strong></div>';
  const canvas=layer.firstElementChild, freeze=canvas.querySelector('img'), label=canvas.querySelector('strong');
  const caption=document.createElement('div');
  caption.className='assertion-frame-caption';caption.hidden=true;
  const endCard=document.createElement('div');
  endCard.className='assertion-replay-end';endCard.hidden=true;
  endCard.innerHTML='<strong>回放已结束</strong><button type="button" class="button small">返回第一处失败</button>';
  viewport.append(layer,caption,endCard);
  // The player's fullscreen button keeps the video and its evidence together.
  const videos=[...viewport.querySelectorAll('video')];
  for(const video of videos)video.controlsList?.add('nofullscreen');
  freeze.onload=()=>{if(wantedFrame===freeze.getAttribute('src'))layer.hidden=false;};
  freeze.onerror=()=>{layer.hidden=true;const hint=caption.querySelector('small');if(hint)hint.textContent='此断言的视口图未能载入';};
  let selected, overview, wantedFrame='';
  const updateFrame=(position,view)=>{
    const r=selected;
    const resultFrame=r?.failed && position?.step_id===r.step.step_id && position.phase==='result';
    const encoded=view==='replay' && Number.isInteger(position?.assertion_index);
    const rect=assertionRect(r?.check);
    const frame=resultFrame && view==='replay' && (!encoded || position.assertion_index===r.index) && rect && registeredCheckImage(run,r,true);
    // With no separate image an encoded cue already supplies its own caption.
    const visible=r?.failed && (view==='replay' || view==='window') && resultFrame && (!encoded || frame);
    caption.hidden=!visible;
    wantedFrame=frame || '';
    layer.hidden=true;
    if(frame){
      const {x,y,width,height,viewport_width:w,viewport_height:h}=rect;
      canvas.style.setProperty('--frame-ratio',String(w/h));
      canvas.style.setProperty('--target-x',100*x/w+'%');
      canvas.style.setProperty('--target-y',100*y/h+'%');
      canvas.style.setProperty('--target-w',100*width/w+'%');
      canvas.style.setProperty('--target-h',100*height/h+'%');
      canvas.classList.toggle('label-right',x+width/2>w/2);
      canvas.classList.toggle('label-below',y+height/2<h/2);
      label.textContent='✕  断言检查位置';
      if(freeze.getAttribute('src')!==frame)freeze.src=frame;
      else layer.hidden=!(freeze.complete && freeze.naturalWidth);
    }
    endCard.hidden=!(failures.length && view==='replay' && videos.some(v=>!v.hidden && v.ended));
    if(!visible)return;
    const check=r.check, dataOnly=['PLAYWRIGHT_MATCHER_ARGUMENTS','PLAYWRIGHT_SOFT_MATCHER_ARGUMENTS'].includes(check?.value_source);
    caption.classList.toggle('at-bottom',Boolean(frame && rect && rect.y<rect.viewport_height/2));
    const where=frame?'断言结束后的实拍位置':dataOnly?'数据断言 · 未记录控件坐标':'本步结果画面 · 未记录该断言的位置';
    caption.innerHTML=`<strong>第 ${esc(r.step.order)} 步${check?' · 第 '+(r.index+1)+' 条断言失败':' · 步骤失败'}</strong><small>${esc(where)}</small><b>${esc(stripLeadingStepNumber(r.step.action, r.step.order) || '步骤检查')}</b><span>${esc(check?'预期：'+scriptExpectation(check)+'　实际：'+failureCopy(check).actual:'本步未记录具体失败断言')}</span>`;
  };
  const prev=panel.querySelector('[data-prev-failure]'), next=panel.querySelector('[data-next-failure]');
  const show=record=>{
    if (selected===record) return;
    selected=record;
    select.value=String(records.indexOf(record));
    detail.dataset.stepId=record.step.step_id;
    detail.classList.toggle('failed',record.failed);
    detail.innerHTML=`<p class="replay-step-title">第 ${esc(record.step.order)} 步 · ${esc(stripLeadingStepNumber(record.step.action, record.step.order) || '步骤结果')}</p>${record.failed && record.check?`<strong class="replay-finding">${esc(failureCopy(record.check).title)}</strong>`:''}${record.html}`;
    note.textContent=record.step.action;
    // Resolve labels against the same verified script as the step cards.
    void resolveFailureTargets(detail,run);
    if(overview && record.failed)overview.show(record);
    const failureIndex=failures.indexOf(record);
    if(prev)prev.disabled=failureIndex===0;
    if(next)next.disabled=failureIndex===failures.length-1;
    updateFrame(player.position(),player.view());
  };
  const locate=()=>{
    const record=selected;
    const located=player.seekResult(record.step,record.check,record.index,Boolean(registeredCheckImage(run,record,true)));
    show(record);
    updateFrame(player.position(),player.view());
    note.textContent=located==='assertion-clip'?'已打开这条断言的网页实录。'
      : located==='assertion'?'已定位到浏览器录像中这条断言结束的附近。'
      : located==='assertion-replay'?'已定位到这条失败断言自己的录像片段。'
      : located==='step'?'已定位到本步结果画面。':'本步没有可定位的结果画面。';
    return located;
  };
  select.onchange=()=>{show(records[Number(select.value)]);locate();};
  panel.querySelector('[data-review-seek]').onclick=locate;
  host.querySelector('[data-testid="assertion-clip"]')?.addEventListener('error',()=>{
    if(selected && player.view()==='clip')locate();
  });
  endCard.querySelector('button').onclick=()=>{show(failures[0]);locate();};
  for(const video of videos)for(const event of ['ended','seeking','play'])
    video.addEventListener(event,()=>updateFrame(player.position(),player.view()));
  const moveFailure=direction=>{
    const current=failures.indexOf(selected);
    const index=current<0?(direction>0?0:failures.length-1):current+direction;
    if(index<0 || index>=failures.length)return;
    show(failures[index]);
    locate();
  };
  if(prev)prev.onclick=()=>moveFailure(-1);
  if(next)next.onclick=()=>moveFailure(1);
  player.onPlayback=(position,view)=>{
    if (position && (selected.step.step_id!==position.step_id || Number.isInteger(position.assertion_index) && selected.index!==position.assertion_index)) {
      const record=Number.isInteger(position.assertion_index)?records.find(r=>r.step.step_id===position.step_id && r.index===position.assertion_index)
        : failures.find(r=>r.step.step_id===position.step_id) || records.find(r=>r.step.step_id===position.step_id);
      if(record)show(record);
    }
    updateFrame(position,view);
    const message=!position?'当前画面没有可核验的步骤位置，上方显示所选断言。'
      : selected.step.step_id!==position.step_id?'当前步骤没有已记录的断言，上方保留所选检查。'
      : position.phase==='action'?'当前为步骤动作画面，上方显示该步的检查结果。':'当前为步骤结果画面。';
    if(note.textContent!==message)note.textContent=message;
  };
  show(failures[0] || records.find(r=>r.check?.recorded_clip) || records[0]);
  const openRecord=(record,shouldLocate=false)=>{
    show(record);
    const located=locate();
    if(shouldLocate || matchMedia('(max-width:1023px)').matches) {
      const target=located?host.querySelector('.media-video-viewport'):panel;
      target.scrollIntoView({block:'center'});
      (located?host.querySelector('.execution-media'):select).focus({preventScroll:true});
    }
  };
  host.querySelector('.execution-steps').addEventListener('click',event=>{
    const button=event.target.closest('[data-locate-check]');
    if(!button)return;
    const stepId=button.closest('[data-step-id]').dataset.stepId;
    const record=records.find(r=>r.step.step_id===stepId && r.index===Number(button.dataset.locateCheck));
    if(record)openRecord(record,true);
  });
  overview=showFailureOverview(host,run,failures,openRecord);
  if(!overview && selected.check?.recorded_clip)locate();
  const back=panel.querySelector('[data-return-overview]');
  if(overview){
    back.hidden=false;
    back.onclick=()=>overview.focus();
    host.querySelector('.player-controls').after(panel);
    if(failures.length)locate();
    const results=host.closest('.native-case-results'), app=results.closest('#app');
    const prep=app?.querySelector(':scope > .case-run-preparation');
    if(prep)results.after(prep);
    const menu=app?.querySelector('.case-heading .script-menu');
    if(menu){
      menu.querySelector('summary').textContent='运行操作';
      menu.querySelector('summary').after(...menu.parentElement.querySelectorAll(':scope > button'));
    }
    const params=new URLSearchParams(location.hash.split('?')[1]);
    if(params.get('tab')==='results' && params.get('native_run')===run.run_id && window.scrollY===0) {
      host.querySelector('.execution-evidence-layout').scrollIntoView({block:'start'});
    }
  }
}

// A missing DOM observation may still have an exact call site in this run's verified entry.
// Only quote a simple literal locator if its name also occurs in this case step.
const replaySources=new WeakMap();
async function verifiedReplaySource(run) {
  if(!/^[a-f0-9]{64}$/i.test(run.script_sha256 || ''))return null;
  const url=safeArtifactUrl({project_id:run.project_id},run.source?.script_url);
  const prefix=`/api/case-library/projects/${encodeURIComponent(run.project_id)}/native-dsh/tasks/${encodeURIComponent(run.task_id)}/files/${encodeURIComponent(run.run_id)}-`;
  if(!url.startsWith(prefix))return null;
    if(!replaySources.has(run))replaySources.set(run,(async()=>{
      const response=await fetch(url,{signal:AbortSignal.timeout(10000)});
      if (!response.ok)return null;
      const bytes=await response.arrayBuffer();
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
      return digest===run.script_sha256.toLowerCase()?new TextDecoder().decode(bytes).split(/\r?\n/):null;
    })());
  return replaySources.get(run);
}
async function resolveFailureTargets(host, run) {
  const nodes=host.querySelectorAll('[data-failure-line]');
  if(!nodes.length)return;
  try {
    const lines=await verifiedReplaySource(run);
    if (!lines || !host.isConnected)return;
    for(const node of nodes){
      const step=run.step_replay?.steps?.find(s=>s.step_id===node.closest('[data-step-id]')?.dataset.stepId);
      if (!step)continue;
      const line=lines[Number(node.dataset.failureLine)-1] || '';
      const call=line.slice(Number(node.dataset.failureColumn)-1).match(/^expect(?:\.soft)?\(\s*[\w$]+\.(getBy(?:Role|Placeholder|Label|Text)\([^()]*\))\s*\)\.(?:not\.)?(\w+)\(/);
      if(call && call[2]===node.dataset.failureMatcher) {
        const label=namedLocator(call[1],[step.action,step.expected].join(' '));
        if(label)node.textContent=label;
      }
    }
  } catch { /* The observed assertion and its source location remain available. */ }
}
function actualPairsHtml(assertions, caseText, allChecks) {
  return `<div class="native-observation-table"><table><thead><tr><th>页面 / 文本观测</th><th>断言预期</th><th>实际值</th><th>结果</th></tr></thead><tbody>${assertions.map(a=>`<tr><td>${esc(namedLocator(a.target,caseText) || a.target_label || a.message || propertyLabel(a.matcher_name))}<small>${esc(observationLabel(a))}</small></td><td>${esc(expectedText(a))}${a.is_not?'（不应匹配）':''}</td><td>${esc(a.matcher_name==='toBeVisible' && typeof a.actual==='boolean'?(a.actual?'可见':'不可见'):valueText(a.actual))}${a.display_value?`<small>显示：${esc(a.display_value)}</small>`:''}</td><td>${esc(result(a.status))}${a.status==='PASSED' && a.recorded_clip && !restrictedObservation(a)?` <button type="button" class="button small" data-locate-check="${allChecks.indexOf(a)}">查看通过现场</button>`:''}</td></tr>`).join('')}</tbody></table></div>`;
}
export function nativeStepActualHtml(step) {
  const assertions=(step.assertions || []).map(a=>a.error?.value_source?{...a,...a.error}:a),available=assertions.filter(trustedValue);
  const caseText=[step.action,step.expected].join(' ');
  const page=available.filter(a=>a.value_source==='PLAYWRIGHT_LOCATOR_OBSERVATION');
  const failed=available.filter(a=>failedStatus(a.status || a.execution_status));
  const main=[...failed,...available.filter(a=>!failed.includes(a) && (a.value_source==='PLAYWRIGHT_LOCATOR_OBSERVATION'?['toHaveText','toBeVisible'].includes(a.matcher_name):typeof a.actual==='string'))];
  const extra=page.filter(a=>!main.includes(a));
  const missing=assertions.length-available.length;
  return `<div class="native-step-actual"><h5>本步实际观测 <span>${available.length}/${assertions.length} 条断言有实际值</span></h5>${main.length?`<p class="muted">${failed.length?'失败断言优先显示；':'页面文字、文本实参与可见性。'}其余断言可展开明细核对。</p>${actualPairsHtml(main,caseText,assertions)}`:available.length?'<p>本步没有独立的页面文字观测，请核对下方数据断言；不使用任意一条值代表整步预期。</p>':'<p class="notice warning">本步未采集可信实际值。</p>'}${extra.length?`<details class="native-field-observations"><summary>字段、数量和属性观测（${extra.length}）</summary>${actualPairsHtml(extra,caseText,assertions)}</details>`:''}${missing?`<p class="notice warning">${missing} 条断言实际值未采集；步骤执行结论保留，证据不完整。</p>`:''}<p class="muted">DOM 值在原断言结束后只读采集，时点见明细；不用于重新判定断言。</p></div>`;
}
export function nativePrimaryActualLabel(step) {
  const count=step.assertions?.length || 0,index=step.primary_assertion_index,source=step.actual_source_assertion;
  if(!trustedValue(step))return `${count?`本步骤保留 ${count} 条断言明细；`:''}当前主值未取得可信实测来源。`;
  if(!source || !Number.isInteger(index) || index<0 || index>=count)return '主值与具体断言的关联未登记，请展开全部断言核对。';
  const assertion=step.assertions[index],matcher=`${assertion?.is_not?'not.':''}${source.matcher_name || assertion?.matcher_name || assertion?.matcher || '未记录'}`;
  return `主卡实际值来自第 ${index+1}/${count} 条断言：${matcher}${source.message?' · '+source.message:''}。其余断言请展开明细核对。`;
}
export function nativeAssertionDetails(step, run) {
  const coverage=run.step_coverage?.items?.find(item=>Number(item.order)===Number(step.order));
  const assertions=step.assertions || coverage?.assertions || coverage?.attributed_assertions?.map(item=>item.assertion || item) || [];
  if(!assertions.length)return '<p class="muted">本步骤未采集逐条断言明细；不以整例结果补充步骤覆盖。</p>';
  return `<details class="native-assertions"><summary>本步骤断言明细（${assertions.length}）</summary>${assertions.map((assertion,index)=>{
    const data=assertion.error?.value_source?{...assertion,...assertion.error}:assertion;
    const restricted=restrictedObservation(data);
    const location=data.location || data.source_location;
    const where=typeof location==='string'?location:location?`${location.file || ''}:${location.line || ''}:${location.column || ''}`:'未采集';
    const matcher=`${data.is_not?'not.':''}${data.matcher || data.matcher_name || '未记录'}`;
    const hasExpected=data.expected_present===true || data.expected_present!==false && (Object.hasOwn(data,'assertion_expected') || Object.hasOwn(data,'expected'));
    const expected=restricted?'该观测不在安全采集范围，预期值未展示。':stateExpectations[data.matcher_name]?expectedText(data)+(data.expected_present===false?'（无显式预期参数）':''):(hasExpected?valueText(Object.hasOwn(data,'assertion_expected')?data.assertion_expected:data.expected):data.expected_present===false?`匹配器语义 ${matcher}（无显式预期参数）`:'断言预期参数未采集');
    return `<article><strong>第 ${index+1} 条 · ${esc(restricted?matcher:(data.title || data.message || data.name || matcher || '原脚本断言'))}</strong><dl><dt>匹配器 / 状态</dt><dd>${esc(matcher)}${data.is_soft?' · soft':''} · ${esc(result(data.status || data.execution_status))}</dd><dt>脚本断言预期</dt><dd>${esc(expected)}</dd><dt>可信实际</dt><dd>${trustedValue(data)?esc(valueText(data.actual)):unavailableActual(data.value_unavailable_reason)}</dd><dt>采集来源</dt><dd>${esc(trustedValue(data)?observationLabel(data):'缺少可信实测来源')}${data.observed_at?` · ${esc(date(data.observed_at))}`:''}</dd>${!restricted && data.target?`<dt>观测定位器</dt><dd>${esc(data.target)}</dd>`:''}<dt>源码位置</dt><dd>${esc(where)}</dd></dl>${!restricted && data.status==='PASSED' && data.recorded_clip?`<button type="button" class="button small" data-locate-check="${index}">查看通过现场</button>`:''}</article>`;
  }).join('')}</details>`;
}
export function nativeMediaRun(project, row) {
  const fileKind = file => file.relative_path?.startsWith('manual-evidence/')?'manual_physical_evidence':file.kind?.endsWith('_video') || file.kind?.endsWith('_screenshot') || file.kind?.endsWith('_trace') ? file.kind
    : /screenshot|image\//.test(`${file.kind || ''} ${file.content_type || ''}`) || /\.(png|jpe?g)$/i.test(file.name || '') ? 'trial_screenshot'
      : /video\//.test(file.content_type || '') || /\.(webm|mp4)$/i.test(file.name || '') ? 'trial_video'
        : /trace/i.test(file.kind || file.name || '') ? 'trial_trace' : file.kind || 'artifact';
  const files = (row.files?.length ? row.files : row.artifacts || []).map(file => ({
    ...file, file_id: file.file_id || file.id, file_name: file.file_name || file.name, kind: fileKind(file),
    artifact_url: safeArtifactUrl(project, file.artifact_url || file.url),
  })).filter(file => file.file_id && file.artifact_url);
  const item = project.cases?.find(item => item.case_id === row.case_id);
  const original = item?.versions?.find(version => Number(version.version) === Number(row.case_version) && sha(version.content_sha256) === sha(row.content_sha256));
  const run = {...row, origin:'NATIVE_DSH',project_id:project.project_id,candidate_sha256:row.candidate_sha256 || row.script_sha256,files,
    unbound_observations:row.unbound_observations || row.unbound_assertions || row.step_replay?.unbound_assertions,
    frozen_case_content:row.frozen_case_content || original?.content};
  const collected = executionSteps(run);
  const originalSteps = run.frozen_case_content?.steps || [];
  const merged = originalSteps.length ? originalSteps.map(source => {
    const step = collected.find(step => Number(step.order) === Number(source.order));
    return step ? {...step,action:source.action,expected:source.expected} : {step_id:`CASE_STEP_${source.order}`,order:source.order,action:source.action,expected:source.expected,execution_status:'MISSING',actual:'未单独采集可信实际值',actual_recorded:false};
  }) : collected;
  // Preserve machine-captured source metadata; never promote whole-case PASS into step PASS.
  run.step_replay = {...run.step_replay,status:run.step_replay?.status || 'UNAVAILABLE',reason:run.step_replay?.reason || 'LEGACY_STEP_CAPTURES_UNAVAILABLE',steps:merged};
  return run;
}
function nativeEvidenceIssuesHtml(row) {
  const reasons = [
    row.evidence_mapping?.reason ? `步骤映射：${describeError(row.evidence_mapping.reason)}` : '',
    ...(row.evidence_errors || []).map(error => `采集错误：${describeError(error)}`),
    row.step_replay?.status !== 'READY' && row.step_replay?.reason ? `步骤回放：${describeError(row.step_replay.reason)}` : '',
  ].filter(Boolean);
  return reasons.length ? `<div class="notice warning native-evidence-issues" role="status"><strong>证据不足原因</strong><ul>${[...new Set(reasons)].map(reason => `<li>${esc(reason)}</li>`).join('')}</ul></div>` : row.evidence_mapping ? `<details class="native-evidence-mapping"><summary>步骤采集映射</summary><pre>${esc(JSON.stringify(row.evidence_mapping,null,2))}</pre></details>` : '';
}
export function nativeEvidenceHtml(project, row) {
  const run = nativeMediaRun(project,row), steps = executionSteps(run), files = executionMediaFiles(run);
  const replay = run.step_replay?.status === 'READY' ? files.replay : null;
  const trace = run.files.find(file=>file.kind.endsWith('_trace'));
  const outcome = stepOutcomeNotice(run,steps);
  const hasFailures=steps.some(step=>step.execution_status==='FAILED');
  const cards = steps.map(step=>{
    const collapse=hasFailures && ['PASSED','NOT_EXECUTED'].includes(step.execution_status);
    return `<li class="execution-step" data-step-id="${esc(step.step_id)}"><button type="button" class="execution-step-select" data-step-seek="${esc(step.step_id)}" disabled>${esc(step.order)}. ${esc(stripLeadingStepNumber(step.action, step.order))}</button><span class="badge ${step.execution_status==='PASSED'&&step.actual_recorded!==false?'success':step.execution_status==='FAILED'?'danger':'warning'}">${esc(step.execution_status==='PASSED'&&step.actual_recorded===false?'步骤执行通过 · 实际值未采集':stepResultLabel(step,run)||'步骤结论未核验')}</span>${failureCheckHtml(step,run)}${collapse?'<details><summary>查看本步预期与观测</summary>':''}<dl class="native-original-expected"><dt>原用例预期</dt><dd>${esc(stripLeadingStepNumber(step.expected, step.order)||'原步骤预期未取得')}</dd></dl>${step.execution_status==='FAILED' ? `<details class="native-other-observations"><summary>查看本步其他观测和采集情况</summary>${nativeStepActualHtml(step)}</details>` : nativeStepActualHtml(step)}${nativeAssertionDetails(step,run)}${collapse?'</details>':''}</li>`;
  }).join('');
  const mediaData = {...run,artifacts:undefined,error:undefined,source:row.source?.available===true ? {available:true,script_url:row.source.script_url} : undefined};
  if(files.continuous)return `<section class="native-run-evidence continuous-evidence" data-native-media="${esc(JSON.stringify(mediaData))}">
    <section class="continuous-step-results" aria-label="本次步骤结果">
      <header><h4>本次步骤结果</h4><p>共 ${steps.length} 步 · <span class="step-count-pass">通过 ${steps.filter(step=>step.execution_status==='PASSED').length}</span> · <span class="step-count-fail">失败 ${steps.filter(step=>step.execution_status==='FAILED').length}</span> · 未执行 ${steps.filter(step=>step.execution_status==='NOT_EXECUTED').length}${steps.some(step=>!['PASSED','FAILED','NOT_EXECUTED'].includes(step.execution_status))?` · 未核验 ${steps.filter(step=>!['PASSED','FAILED','NOT_EXECUTED'].includes(step.execution_status)).length}`:''}</p></header>
      <div class="continuous-step-table"><table><thead><tr><th scope="col">步骤</th><th scope="col">动作</th><th scope="col">对应预期</th><th scope="col">本次结果</th></tr></thead><tbody>${steps.map(step=>`<tr class="${step.execution_status==='FAILED'?'step-failed':''}"><th scope="row">${esc(step.order)}</th><td>${esc(stripLeadingStepNumber(step.action, step.order)||'原步骤动作未取得')}</td><td>${esc(stripLeadingStepNumber(step.expected, step.order)||'原步骤预期未取得')}</td><td><span class="badge ${step.execution_status==='PASSED'?'success':step.execution_status==='FAILED'?'danger':'warning'}">${esc(stepResultLabel(step,run)||'步骤结论未核验')}</span>${manualStepSummary(step,run)}</td></tr>`).join('')||'<tr><td colspan="4">此记录未取得可核对的原步骤与步骤采集。</td></tr>'}</tbody></table></div>
    </section>
    <div class="continuous-player" role="region" aria-label="测试录像">
      <header><strong>完整测试过程</strong><span class="continuous-legend"><i class="operation"></i>操作 <i class="passed"></i>断言通过 <i class="failed"></i>断言失败</span></header>
      <video data-testid="continuous-video" preload="metadata" playsinline src="${esc(executionMediaUrl(run,files.continuous.file_id))}" aria-label="自动显示步骤、预期与结果的连续测试录像"></video>
      <div class="continuous-controls"><button type="button" class="button primary" data-continuous-play>播放完整过程</button><input type="range" min="0" value="0" step="0.1" aria-label="录像播放进度" data-continuous-seek><span data-continuous-time>0:00 / —</span><button type="button" class="button" data-continuous-fullscreen>全屏观看</button></div>
      <p data-continuous-notice role="status"></p>
    </div>
    <details class="continuous-details"><summary>查看完整结果与原始证据</summary>${outcome?`<p class="notice danger">${esc(outcome)}</p>`:''}<ol>${steps.map(step=>`<li><h4 class="preserve-text">${esc(stripLeadingStepNumber(step.action, step.order))} · ${esc(stepResultLabel(step,run)||'未记录')}</h4><p class="preserve-text">预期：${esc(stripLeadingStepNumber(step.expected, step.order))}</p>${nativeStepActualHtml(step)}</li>`).join('')}</ol>${nativeEvidenceIssuesHtml(row)}<ul>${(row.artifacts||[]).map(file=>`<li>${artifactLink(project,file)}</li>`).join('')}</ul></details>
  </section>`;
  return `<section class="native-run-evidence execution-detail" data-native-media="${esc(JSON.stringify(mediaData))}"><h4>步骤结果与同步录像</h4>${hasFailures?`<details class="replay-evidence-notes"><summary>证据采集说明 · ${esc(evidenceLabel(run))}</summary>`:''}<p class="notice ${run.evidence_status==='COMPLETE'&&!nativeAssertionCoverage(run).missing?'':'warning'}">证据状态：${esc(evidenceLabel(run))}；${nativeAssertionCoverage(run).actual}/${nativeAssertionCoverage(run).total} 条断言有可信实际值。执行结果与证据完整性分别核对。</p>${nativeEvidenceIssuesHtml(row)}${windowRecordingNoticeHtml(run)}${outcome?`<p class="notice danger">${esc(outcome)}</p>`:''}${hasFailures?'</details>':''}<div class="execution-evidence-layout"><div class="execution-media" role="region" tabindex="0" aria-label="录像与截图"><h4>本次运行媒体</h4>${replay?`<video data-testid="execution-video" controls preload="metadata" src="${esc(executionMediaUrl(run,replay.file_id))}"></video>`:''}${!files.window&&!files.original&&!replay?'<p class="notice warning">此运行没有可用录像；不会补造历史录像或步骤时间。</p>':''}${trace?`<a href="${esc(executionMediaUrl(run,trace.file_id))}" target="_blank" rel="noreferrer">下载本次 Trace</a>`:'<p>Trace 未采集</p>'}</div><div class="execution-steps" role="region" tabindex="0" aria-label="步骤与失败对照"><h4>原用例步骤与本次实际</h4><p id="execution-playing-step">播放位置：尚未播放</p><ol>${cards||'<li>此记录未取得可核对的原步骤与步骤采集。</li>'}</ol></div></div>${run.unbound_observations?.length?`<details><summary>未绑定原步骤的观测（${run.unbound_observations.length}，不计步骤通过）</summary><pre>${esc(JSON.stringify(run.unbound_observations,null,2))}</pre></details>`:''}<details class="native-evidence"><summary>原始证据文件（${(row.artifacts||[]).length}）</summary>${row.evidence_errors?.length ? `<pre>${esc(JSON.stringify(row.evidence_errors, null, 2))}</pre>` : ''}<ul>${(row.artifacts||[]).map(file=>`<li>${artifactLink(project,file)}</li>`).join('')}</ul></details></section>`;
}
function runErrorHtml(error) {
  if(error==='MANUAL_ASSERTION_FAILED')return '<p class="notice danger">现场人员确认实物反馈不符合预期，详情见下方人工观察记录。</p>';
  if(error==='MANUAL_ASSERTION_NOT_CONFIRMED')return '<p class="notice warning">未取得人工判定，后续步骤未执行；请核对现场情况后再决定是否重新测试。</p>';
  const clean = text => text
    .replace(/\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-_])|\u009B[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060\u2066-\u2069\uFEFF]/g, '');
  const text = typeof error === 'string'
    ? clean(error)
    : JSON.stringify(error, (_key, value) => typeof value === 'string' ? clean(value) : value, 2);
  return `<p class="notice danger"><strong>${errorCode(error) ? esc(describeError(error)) : '本次运行有错误信息。'}</strong> 请结合下方步骤结果与证据核对；完整技术错误可展开查看。</p><details class="native-run-error"><summary>查看技术错误详情（已清除颜色与控制字符）</summary><pre>${esc(text)}</pre></details>`;
}

function runHtml(project, row, selectedRunId) {
  const counted = formal(row), label = counted ? `正式用例 · ${executionName(row)}` : row.purpose === 'diagnostic' ? '诊断执行 · 不计用例结果' : '未核验记录 · 不计用例结果';
  if(row.evidence_deferred){
    const endpoint=`/api/case-library/projects/${encodeURIComponent(project.project_id)}/native-dsh/console?run_id=${encodeURIComponent(row.run_id)}`;
    return `<details class="native-run" data-native-run="${esc(row.run_id)}" data-native-detail="${esc(endpoint)}" data-native-project="${esc(project.project_id)}" ${selectedRunId===row.run_id?'open':''}><summary><strong>${esc(row.external_id)} · ${esc(result(row.status))}</strong> · ${esc(date(row.started_at))} · ${label}</summary><div class="panel-body" data-native-detail-body><p>展开后读取本次完整步骤、实际值和同步录像，并重新核验冻结文件。</p><button type="button" class="button" data-native-detail-retry>载入本次证据</button></div></details>`;
  }
  return `<details class="native-run" data-native-run="${esc(row.run_id)}" ${selectedRunId === row.run_id ? 'open' : ''}><summary><strong>${esc(row.external_id)} · ${esc(result(row.status))}</strong> · ${esc(date(row.started_at))} · ${label}</summary><div class="panel-body"><p>用例 v${esc(row.case_version)} · ${esc(executionName(row))} · 人工首审未登记</p>${row.status==='INCOMPLETE'?'<p class="notice warning">人工检查未完成，未计通过。没有取得判断不代表设备没有反馈。</p>':''}${row.error ? runErrorHtml(row.error) : ''}${manualRecordsHtml(project,row)}${nativeEvidenceHtml(project,row)}<p><a data-nav href="${caseHref(project, row, 'scripts')}">查看此用例脚本</a></p>${sourceHtml(project, row)}<details><summary>运行与冻结版本身份</summary><dl><dt>运行</dt><dd><code>${esc(row.run_id)}</code></dd><dt>任务</dt><dd><code>${esc(row.task_id)}</code></dd><dt>用例内容 SHA-256</dt><dd><code>${esc(row.content_sha256)}</code></dd><dt>脚本 SHA-256</dt><dd><code>${esc(row.script_sha256)}</code></dd><dt>文件包 SHA-256</dt><dd><code>${esc(row.bundle_sha256)}</code></dd></dl></details></div></details>`;
}
export function nativeScriptAvailability(model) {
  const hasScripts = model.scripts.length > 0, hasHistory = model.records.length > 0, hasDrafts = Boolean(model.drafts?.length);
  return {
    hasScripts, hasHistory, hasDrafts, hasRerunnableScripts:nativeRerunGroups(model).length>0,
    label: hasScripts ? 'DSH 已有脚本（下方查看）' : model.load_error ? 'DSH 状态未取得' : hasDrafts ? 'DSH 已登记稿件 · 未执行' : hasHistory ? '已有历史记录 · 冻结脚本待核验' : '尚未生成',
    notice: hasDrafts ? 'DSH 已登记稿件，可查看冻结正文及前置阻塞原因；尚未执行，不计用例通过，也没有执行证据。' : hasHistory && !hasScripts ? '已有 DSH 历史记录，冻结脚本不可读取或尚待核验。原运行状态及失败记录保留，请在结果与证据中核对；这不表示脚本从未生成。' : '',
  };
}
export function nativeDraftsHtml(project, drafts = []) {
  if (!drafts.length) return '';
  return `<section class="panel native-console native-drafts"><div class="panel-header"><h2>DSH 已登记稿件</h2><span>${drafts.length} 个冻结稿件</span></div><div class="panel-body"><p>以下保留稿件登记时的状态，不代表执行或审核通过；后续复跑结果与证据见“DSH 结果与证据”。导入稿保留源文件与依赖，登记本身仍为未执行、未首审。前置阻塞原因来自 DSH 报告，尚未独立核验。</p>${drafts.map(row => `<details data-native-draft="${esc(row.draft_id)}"><summary>${esc(row.external_id)} · 用例 v${esc(row.case_version)} · ${row.origin === 'IMPORTED_SCRIPT' ? '导入脚本 · 登记时未执行' : row.draft_status === 'BLOCKED_PRECONDITION' ? '前置阻塞 · 未执行' : '稿件已登记 · 未执行'} · ${esc(date(row.created_at))}</summary><p>${esc(row.title || '')}</p>${row.blocker ? `<p class="notice warning">DSH 报告：${esc(describeError(row.blocker.summary || row.blocker.code))}</p>` : ''}${sourceHtml(project, row)}${row.origin==='IMPORTED_SCRIPT'?`<details class="imported-script-files"><summary>脚本与依赖（${row.artifacts.length} 个文件）</summary><ul>${row.artifacts.map(file=>`<li>${artifactLink(project,file)} · ${file.bytes} 字节</li>`).join('')}</ul></details>`:''}<details><summary>稿件冻结身份（历史只读）</summary><pre>${esc(JSON.stringify({draft_id:row.draft_id,task_id:row.task_id,blocker:row.blocker,entry:row.entry,content_sha256:row.content_sha256,script_sha256:row.script_sha256,bundle_sha256:row.bundle_sha256,provenance:row.provenance},null,2))}</pre></details></details>`).join('')}</div></section>`;
}
export function nativeRerunSelection(row) {
  if(row.origin==='IMPORTED_SCRIPT'||row.source_kind==='IMPORTED_SCRIPT'&&!row.run_id&&!row.latest_run_id)return {
    source_kind:'IMPORTED_SCRIPT',source_draft_id:row.draft_id||row.source_draft_id,case_id:row.case_id,case_version:row.case_version,
    content_sha256:row.content_sha256,script_sha256:row.script_sha256,bundle_sha256:row.bundle_sha256,
    ...(row.environment_identity?{environment_identity:row.environment_identity}:{})};
  return {source_task_id:row.task_id,source_run_id:row.latest_run_id || row.run_id,case_id:row.case_id,case_version:row.case_version,
    content_sha256:row.content_sha256,script_sha256:row.script_sha256,bundle_sha256:row.bundle_sha256};
}
export function nativeRerunItems(rows) {
  if (!rows.length) throw Error('请至少选择一条用例的已有冻结脚本。');
  const cases = new Set();
  return rows.map(row=>{
    const item = nativeRerunSelection(row);
    if ((item.source_kind==='IMPORTED_SCRIPT'?!/^imported-script-[a-f\d]{64}$/.test(item.source_draft_id||''):!item.source_task_id || !item.source_run_id) || !item.case_id || !Number.isInteger(Number(item.case_version)) || Number(item.case_version)<1 ||
      !['content_sha256','script_sha256','bundle_sha256'].every(key=>/^[a-f\d]{64}$/i.test(item[key] || ''))) throw Error('冻结脚本身份不完整，请刷新后核对。');
    if (cases.has(item.case_id)) throw Error('同一用例只能选择一个已有脚本版本。');
    cases.add(item.case_id); return item;
  });
}
function groupScripts(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = identity(row);
    if (!groups.has(key)) groups.set(key,{external_id:row.external_id,title:row.title,rows:[]});
    groups.get(key).rows.push(row);
  }
  return [...groups.values()].sort((a,b)=>String(a.external_id).localeCompare(String(b.external_id)));
}
export function nativeRerunGroups(model){
  const imported=(model.drafts||[]).filter(row=>row.origin==='IMPORTED_SCRIPT'&&row.binding_status==='CURRENT'&&row.source?.available===true)
    .map(row=>({...row,source_kind:'IMPORTED_SCRIPT',status:'NOT_RUN',display_version:`导入稿 ${String(row.script_sha256).slice(0,8)}`,updated_at:row.created_at}));
  return groupScripts([...model.scripts,...imported]);
}
export function nativeRerunHtml(project, groups, { open = false, selectedCaseIds = [], projectScope = false } = {}) {
  const current = groups.map(group=>({...group,rows:group.rows.filter(row=>row.binding_status==='CURRENT' && row.source?.available!==false)})).filter(group=>group.rows.length);
  if (!current.length) return '';
  const selected = new Set(selectedCaseIds);
  return `<details class="native-rerun-selection" data-native-rerun-project="${esc(project.project_id)}" data-project-scope="${projectScope}" ${open?'open':''}><summary><span>选择脚本并复跑</span><small>只执行已保存的脚本，不调用模型</small></summary><div class="native-rerun-body"><p>确认用例和脚本版本后，即可核对运行条件。</p><div class="actions"><button type="button" class="button" data-native-rerun-select-all>全选</button><button type="button" class="button" data-native-rerun-clear>清空</button></div><div class="table-wrap"><table><thead><tr><th>选择</th><th>用例</th><th>脚本版本</th></tr></thead><tbody>${current.map(group=>`<tr><td><input type="checkbox" data-native-rerun-case value="${esc(group.rows[0].case_id)}" ${selected.has(group.rows[0].case_id)?'checked':''} aria-label="复跑 ${esc(group.external_id)}"></td><td>${esc(group.external_id)}<small>${esc(group.title||'')}</small></td><td><select data-native-rerun-version aria-label="${esc(group.external_id)} 的冻结脚本版本">${group.rows.map(row=>`<option value="${esc(JSON.stringify({...nativeRerunSelection(row),task_id:row.task_id,latest_run_id:row.latest_run_id,external_id:row.external_id,title:row.title,entry:row.entry,display_version:row.display_version}))}">${esc(row.display_version)} · ${esc(date(row.updated_at||row.started_at))} · ${esc(result(row.status))}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div><button type="button" class="button primary" data-native-rerun-preview>${open?'核对运行条件':'核对并复跑所选脚本'}</button><p data-native-rerun-notice role="status"></p><section class="native-rerun-review" data-native-rerun-review aria-label="复跑确认与进度" hidden></section></div></details>`;
}
export function nativeScriptsHtml(project, model, { caseDetail = false } = {}) {
  if (model.load_error) return nativeLoadErrorHtml(model);
  const draftHtml = nativeDraftsHtml(project, model.drafts);
  const rerunGroups=nativeRerunGroups(model);
  if (!model.scripts.length) {
    const availability = nativeScriptAvailability(model);
    return draftHtml + (rerunGroups.length?`<section class="panel native-console native-scripts"><div class="panel-header"><h2>${caseDetail?'脚本与复跑':'运行导入脚本'}</h2></div><div class="panel-body"><p>导入稿尚未执行。核对当前项目环境后，按原文件包执行并采集新的结果与证据；不调用模型。</p>${nativeRerunHtml(project,rerunGroups,{open:caseDetail,projectScope:!caseDetail,selectedCaseIds:caseDetail?rerunGroups.flatMap(group=>group.rows.map(row=>row.case_id)):[]})}</div></section>`:'') + (availability.hasHistory ? `<section class="panel native-console native-scripts"><div class="panel-header"><h2>已有脚本待核验</h2></div><div class="panel-body"><p class="notice warning">${esc(availability.notice)}</p></div></section>` : '');
  }
  const groups = groupScripts(model.scripts);
  const versions=caseDetail?`<section class="native-script-versions" aria-label="已保存的脚本版本">${groups.flatMap(group=>group.rows).map(row=>`<article class="native-script-version"><header><div><span class="native-version-label">脚本 ${esc(row.display_version)}</span><span data-cg-case="${esc(row.case_id)}" data-cg-script hidden></span><h3>${esc(row.title || row.external_id)}</h3><p>用例 v${esc(row.case_version)} · ${esc(date(row.updated_at || row.started_at))}</p></div><span class="badge ${row.status==='PASSED'?'success':failedStatus(row.status)?'danger':'warning'}">${esc(result(row.status))}</span></header><p class="native-script-entry"><code>${esc(row.entry)}</code></p><div class="native-script-actions"><a class="button" data-nav href="${caseHref(project,{...row,run_id:row.latest_run_id})}">查看最近结果</a><span>保留 ${row.run_ids?.length || 1} 次运行</span></div>${sourceHtml(project,row)}<details class="native-technical"><summary>脚本与技术身份</summary><p>人工首审未登记。以下信息用于核对冻结版本，不影响运行结果。</p><pre>${esc(JSON.stringify({script_id:row.script_id,script_sha256:row.script_sha256,bundle_sha256:row.bundle_sha256,content_sha256:row.content_sha256},null,2))}</pre></details></article>`).join('')}</section>`:groups.map(group => `<details class="native-script-case"><summary><strong>${esc(group.external_id)} · ${esc(group.title || '')}</strong> · ${group.rows.length} 个脚本版本 <span data-cg-case="${esc(group.rows[0].case_id)}" data-cg-script hidden></span></summary>${group.rows.map(row => `<details class="native-script"><summary><strong>${esc(row.external_id)} · 脚本 ${esc(row.display_version)}</strong> · 用例 v${esc(row.case_version)} · ${esc(result(row.status))} · ${esc(date(row.updated_at || row.started_at))}</summary><div class="panel-body"><p>${esc(row.title || '')} · 人工首审未登记</p><p><code>${esc(row.entry)}</code></p>${sourceHtml(project, row)}<p><a data-nav href="${caseHref(project, { ...row, run_id: row.latest_run_id })}">查看该脚本最近结果与证据</a> · 保留 ${row.run_ids?.length || 1} 次运行</p><details><summary>冻结身份</summary><pre>${esc(JSON.stringify({script_id:row.script_id,script_sha256:row.script_sha256,bundle_sha256:row.bundle_sha256,content_sha256:row.content_sha256},null,2))}</pre></details></div></details>`).join('')}</details>`).join('');
  return draftHtml + `<section class="panel native-console native-scripts${caseDetail?' native-case-scripts':''}"><div class="panel-header"><h2>${caseDetail?'脚本与复跑':'已有脚本'}</h2><span>${caseDetail?`${model.scripts.length} 个已保存版本`:`${groups.length} 条用例 · ${model.scripts.length} 个冻结版本`}</span></div><div class="panel-body"><p>${caseDetail?'复跑只执行选中的已保存脚本，不重新生成，也不调用模型。':'以下脚本从已有运行的冻结文件读取。原生 DSH 自测与人工首审分开记录，尚未登记人工批准。'}</p>${nativeRerunHtml(project,rerunGroups,{open:caseDetail,projectScope:!caseDetail,selectedCaseIds:caseDetail?rerunGroups.flatMap(group=>group.rows.map(row=>row.case_id)):[]})}${versions}</div></section>`;
}
export function nativeLoadErrorHtml(model) { return `<section class="panel native-console"><div class="panel-body"><p role="alert">DSH 脚本和结果暂时读取失败：${esc(describeError(model.load_error))}。不能据此判断为尚未生成或尚未执行。</p></div></section>`; }
export function nativeRecordsHtml(project, model, { selectedRunId = '', compact = false, caseDetail = false, projectHistory = false } = {}) {
  if (model.load_error) return nativeLoadErrorHtml(model);
  if (!model.records.length) return '';
  const selectedMissing = selectedRunId && !model.records.some(row => row.run_id === selectedRunId);
  const scopeSummary=projectHistory?`项目内全部前端用例的历史结果：${model.latest.length} 个当前用例版本有正式运行记录，<strong>${model.passed} 运行通过</strong> · ${model.failed} 失败；保留 ${model.cases.length} 次正式运行、${model.excluded.length} 次诊断或未核验记录。`:`本范围 ${model.latest.length} 个用例版本最近正式运行：<strong>${model.passed} 运行通过</strong> · ${model.failed} 失败；保留 ${model.cases.length} 次正式运行、${model.excluded.length} 次诊断或未核验记录。`;
  if(caseDetail){
    const selected=selectedMissing?null:model.records.find(row=>row.run_id===selectedRunId)||model.latest[0]||model.records[0];
    if(!selected)return '<section class="panel native-console native-results"><div class="panel-body"><p class="notice warning">指定的运行记录不属于此用例，未用其他记录替代。</p></div></section>';
    const counted=formal(selected),tone=!counted?'warning':selected.status==='PASSED'?'success':failedStatus(selected.status)?'danger':'warning';
    const other=model.cases.filter(row=>row.run_id!==selected.run_id);
    return `<section class="panel native-console native-results native-case-results"><div class="panel-header"><h2>运行结果</h2><span>用例 v${esc(selected.case_version)}</span></div><div class="panel-body">${selectedMissing?'<p class="notice warning" role="alert">指定的运行记录不存在；当前显示最近一次结果，未替换原记录。</p>':''}<div class="native-result-hero ${tone}" ${counted && failedStatus(selected.status)?`data-failure-overview-for="${esc(selected.run_id)}"`: ''}><div><span>本次执行结果</span><strong>${esc(counted?result(selected.status):'证据未核验 · 不计通过')}</strong><p>${esc(date(selected.started_at))} · ${esc(executionName(selected))}</p></div><dl><div><dt>证据采集</dt><dd>${esc(evidenceLabel(selected))}</dd></div><div><dt>人工首审</dt><dd>未登记</dd></div></dl></div><p class="native-result-note">结果仅属于本次运行；执行结果与证据完整性分别核对。</p>${runHtml(project,selected,selected.run_id)}${other.length?`<details class="native-history"><summary>其他正式运行（${other.length}）</summary>${other.map(row=>runHtml(project,row,'')).join('')}</details>`:''}${model.excluded.length?`<details class="native-diagnostics"><summary>诊断与未核验记录（${model.excluded.length}，不计用例通过）</summary>${model.excluded.map(row=>runHtml(project,row,'')).join('')}</details>`:''}</div></section>`;
  }
  return `<section class="panel native-console native-results"><div class="panel-header"><h2>DSH 结果与证据</h2></div><div class="panel-body"><p>${scopeSummary}</p><p class="muted">这是各用例最近一次结果汇总，跨次运行不代表一次整组回归；人工首审、独立反例验证未登记。诊断执行不计用例通过。</p>${selectedMissing ? '<p role="alert">指定 DSH 运行不属于当前项目、用例版本或范围，未用其他运行替代。</p>' : ''}<div class="table-wrap"><table><thead><tr><th>用例 / 版本</th><th>最近正式运行</th><th>时间</th><th>操作</th></tr></thead><tbody>${model.latest.map(row => `<tr><td><strong>${esc(row.external_id)}</strong> v${esc(row.case_version)}<small>${esc(row.title || '')}</small></td><td><span class="badge ${!formal(row) ? 'warning' : row.status === 'PASSED' ? 'success' : failedStatus(row.status) ? 'danger' : 'warning'}">${esc(formal(row)?result(row.status):'证据未核验 · 不计通过')}</span><small>证据：${esc(evidenceLabel(row))}</small><small>人工首审未登记</small></td><td>${esc(date(row.started_at))}</td><td><a data-nav href="${caseHref(project, row)}">查看结果与证据</a> · <a data-nav href="${caseHref(project, row, 'scripts')}">脚本</a></td></tr>`).join('') || '<tr><td colspan="4">尚无可核验的正式用例结果。</td></tr>'}</tbody></table></div>${compact ? '' : `<details class="native-history" ${selectedRunId ? 'open' : ''}><summary>全部正式运行历史（${model.cases.length}，含失败记录）</summary>${model.cases.map(row => runHtml(project, row, selectedRunId)).join('')}</details><details class="native-diagnostics" ${model.excluded.some(row => row.run_id === selectedRunId) ? 'open' : ''}><summary>诊断与未核验记录（${model.excluded.length}，不计用例通过）</summary>${model.excluded.map(row => runHtml(project, row, selectedRunId)).join('')}</details>`}</div></section>`;
}
import { testBlockersHtml } from './test-blockers.js';
export function nativeTasksHtml(project, data, { taskId } = {}) {
  if (data.load_error) return nativeLoadErrorHtml(data);
  const model = nativeConsoleModel(project, data, { taskId });
  if (taskId && !model.tasks.length) return `<section class="panel native-console"><div class="panel-header"><h2>DSH 测试任务</h2></div><div class="panel-body"><p class="notice warning" role="alert">未找到本次任务 <code>${esc(taskId)}</code>，未显示其他任务代替。请核对任务是否属于当前项目。</p></div></section>`;
  if (!model.records.length && !model.tasks.length) return '';
  const featuredTask = taskId ? model.tasks.find(task => task.task_id === taskId) : [...model.tasks].sort((a,b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  return testBlockersHtml(featuredTask, project.project_id, { detailed: Boolean(taskId) }) + `<section class="panel native-console"><div class="panel-header"><h2>DSH 测试任务</h2></div><div class="panel-body"><p>按原任务保存正式自测、失败与诊断，任务完成不等于业务验收通过。</p>${model.tasks.map(task => { const scoped = nativeConsoleModel(project, data, { taskId: task.task_id });
    const code = errorCode(task.error);
    const diagnostic = typeof task.error === 'string' ? task.error : task.error?.message;
    const detail = [code, diagnostic !== code && diagnostic].filter(Boolean).join('\n');
    return `<details ${taskId ? 'open' : ''}><summary>${esc(date(task.created_at))} · ${scoped.latest.length ? `${scoped.latest.length} 个用例版本` : !terminalTask(task.status) ? '已保存结果数为 0，所选范围待加载' : '0 个用例版本'} · ${esc(executionName(task))} · ${scoped.passed} 最近运行通过 · ${scoped.failed} 最近运行失败 · ${scoped.excluded.length} 诊断或未核验 · ${scoped.drafts.length} 已登记稿件 ${nativeDshDiagnosticsHtml(task, project.project_id, { compact: true })}</summary>${detail ? `<p>任务错误：<code>${esc(detail)}</code></p>` : ''}<p>${esc(task.revision_notes || '')}</p><p>任务：<code>${esc(task.task_id)}</code> · ${esc(result(task.status))}</p>${nativeDshDiagnosticsHtml(task, project.project_id)}${task.kind==='FROZEN_SCRIPT_RERUN'&&!terminalTask(task.status)?`<p>${task.status==='STOP_UNCONFIRMED'?'停止未确认，运行仍锁定，不能开始下一轮。':''}<button type="button" class="button" data-native-task-stop="${esc(task.task_id)}" data-native-task-project="${esc(project.project_id)}" ${task.status==='STOPPING'?'disabled':''}>${task.status==='STOP_UNCONFIRMED'?'核对停止结果':'停止本次复跑'}</button></p>`:''}${nativeDraftsHtml(project, scoped.drafts)}${nativeRecordsHtml(project, scoped)}</details>`; }).join('')}</div></section>`;
}
const post = body => ({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const nativeRerunReason = code => describeError(code);
function bindNativeRerun(root) {
  root?.querySelectorAll?.('[data-native-rerun-select-all], [data-native-rerun-clear]').forEach(button=>{
    if(button.dataset.bound)return;button.dataset.bound='true';
    button.addEventListener('click',()=>{
      if(button.disabled)return;
      const scope=button.closest('[data-native-rerun-project]'),checked=button.hasAttribute('data-native-rerun-select-all');
      scope.querySelectorAll('[data-native-rerun-case]').forEach(input=>{input.checked=checked;});
    });
  });
  root?.querySelectorAll?.('[data-native-rerun-preview]').forEach(button=>{
    if(button.dataset.bound)return;button.dataset.bound='true';
    const scope=button.closest('[data-native-rerun-project]');
    const notice=scope.querySelector('[data-native-rerun-notice]'),review=scope.querySelector('[data-native-rerun-review]');
    const scopeControls=()=>scope.querySelectorAll('[data-native-rerun-case], [data-native-rerun-version], [data-native-rerun-select-all], [data-native-rerun-clear], [data-native-rerun-preview]');
    const setLocked=locked=>scopeControls().forEach(control=>{control.disabled=locked;});
    const fingerprint=()=>JSON.stringify([...scope.querySelectorAll('tbody tr')].map(row=>({checked:row.querySelector('[data-native-rerun-case]').checked,version:row.querySelector('[data-native-rerun-version]').value})));
    let phase='idle',workspaceRevision=0,runGeneration=0;
    let skippedReasons=[];
    const applyWorkspaceSelection=detail=>{
      const ids=new Set(detail.selectedCaseIds || []);let count=0;
      scope.querySelectorAll('[data-native-rerun-case]').forEach(input=>{input.checked=ids.has(input.value);if(input.checked)count++;});
      const excluded=[];
      if(detail.backendCaseIds?.length)excluded.push(`${detail.backendCaseIds.length} 条后端用例不包含在前端复跑中，请单独运行`);
      if(detail.unavailableCaseIds?.length)excluded.push(`${detail.unavailableCaseIds.length} 条前端用例没有可复跑脚本，未加入`);
      skippedReasons=excluded;
      return {count,excluded};
    };
    let pendingWorkspaceSelection=null;
    scope.addEventListener('native-workspace-selection-change',event=>{
      if(['running','unknown','receipt','retry'].includes(phase)){
        pendingWorkspaceSelection=event.detail || {};
        notice.textContent='工作台选择已变化；本次任务仍使用已确认的范围，核实任务结束后再同步最新选择。';
        return;
      }
      pendingWorkspaceSelection=null;
      workspaceRevision++;runGeneration++;phase='idle';review.hidden=true;setLocked(false);
      const {count,excluded}=applyWorkspaceSelection(event.detail || {});
      notice.textContent=`工作台选择已变化，复跑范围已变化；已同步 ${count} 条可复跑用例。${excluded.length?` ${excluded.join('；')}。`:''}${count?' 请重新核对运行条件。':' 请先选择有可复跑脚本的前端用例。'}`;
    });
    button.addEventListener('click',async()=>{
      if(button.disabled || phase!=='idle')return;
      const projectId=scope.dataset.nativeRerunProject;
      const currentHash=location.hash,endpoint=`/api/case-library/projects/${encodeURIComponent(projectId)}/native-dsh`;
      const originalScope=fingerprint(),originalRevision=workspaceRevision,generation=++runGeneration;let confirmed=false;
      const previewSignal=AbortSignal.timeout(30000);
      phase='checking';review.hidden=true;setLocked(true);notice.textContent='正在核对所选脚本与运行条件，范围暂时锁定（最长等待 30 秒）…';
      try {
        const selected=[...scope.querySelectorAll('tbody tr')].filter(row=>row.querySelector('[data-native-rerun-case]').checked).map(row=>JSON.parse(row.querySelector('[data-native-rerun-version]').value));
        const items=nativeRerunItems(selected).map(({environment_identity,...source})=>source);
        const rows=[...scope.querySelectorAll('tbody tr')];
        const all=scope.dataset.projectScope==='true' && rows.length===items.length &&
          rows.every(row=>row.querySelector('[data-native-rerun-version]').selectedIndex===0);
        let selection=all?{scope:'project'}:{items};
        const preflight=body=>api(`${endpoint}/reruns/preflight`,{...post(body),signal:previewSignal});
        let preview=await preflight(selection);
        if(all){
          const byCase=new Map(preview.items.map(item=>[item.case_id,item]));
          if(byCase.size!==items.length || !items.every(item=>{
            const resolved=byCase.get(item.case_id);
            return resolved && Object.entries(item).every(([key,value])=>key.endsWith('_sha256')
              ? sha(resolved[key])===sha(value) : resolved[key]===value);
          })){
            selection={items};
            preview=await preflight(selection);
          }else selection.selection_sha256=preview.selection_sha256;
        }
        if(!scope.isConnected || location.hash!==currentHash || generation!==runGeneration)return;
        if(fingerprint()!==originalScope || workspaceRevision!==originalRevision)throw Error('所选范围已变化，请重新核对');
        if(preview.project_id!==projectId || preview.model_calls!==0)throw Error('复跑预览身份或无模型执行声明不完整');
        selection.environment_identity=preview.environment_identity;
        const reasons=new Map(preview.items.map(item=>[item.case_id,item.reason]));
        review.hidden=false;
        review.innerHTML=`<header class="native-review-heading"><div><span>复跑确认</span><h3>已选 ${items.length} 条，将逐条运行</h3>${skippedReasons.length?`<p>已跳过：${esc(skippedReasons.join('；'))}</p>`:''}<p>本次范围：${selected.map(row=>esc(row.external_id || row.case_id)).join("、")}</p></div><span class="badge ${preview.allowed?'success':'warning'}">${preview.allowed?'可以开始':'暂不能运行'}</span></header><div class="native-run-feedback ${preview.allowed?'is-ready':'is-warning'}" data-native-rerun-progress role="status"><strong>${preview.allowed?'运行条件已核对':'当前不能开始'}</strong><p>${preview.allowed?'确认执行方式后开始复跑。全程不调用模型。':esc(nativeRerunReason(preview.reason))}</p></div>${preview.items?.some(item=>item.source_kind==='IMPORTED_SCRIPT')?`<p class="notice">本次使用当前项目环境：${esc(preview.items.find(item=>item.environment_url)?.environment_url||'尚未配置')}。不会复用导入时的环境和登录态。</p>`:''}<details class="native-rerun-scope"><summary>核对用例与冻结脚本（${items.length} 条）</summary>${selected.map((row,index)=>`<article><h4>${esc(row.external_id)} · ${esc(row.display_version)} · 用例 v${esc(row.case_version)}</h4><p><code>${esc(row.entry)}</code></p><dl><dt>${items[index].source_kind==='IMPORTED_SCRIPT'?'导入冻结稿':'原运行'}</dt><dd><code>${esc(items[index].source_draft_id||items[index].source_run_id)}</code></dd><dt>脚本 SHA-256</dt><dd><code>${esc(row.script_sha256)}</code></dd><dt>文件包 SHA-256</dt><dd><code>${esc(row.bundle_sha256)}</code></dd><dt>用例内容 SHA-256</dt><dd><code>${esc(row.content_sha256)}</code></dd></dl>${reasons.get(row.case_id)?`<p class="notice warning">${esc(nativeRerunReason(reasons.get(row.case_id)))}</p>`:''}</article>`).join('')}</details><div class="native-run-options"><label class="field"><span>被测版本（可选，回传 CodeGate 作为构建号）</span><input data-native-rerun-build maxlength="160"></label><label class="field"><span>浏览器执行方式</span><select data-native-rerun-mode><option value="BACKGROUND" selected>后台执行</option><option value="FOREGROUND">前台执行（可观看浏览器）</option></select></label><p>后台尝试采集页面录像、截图与 Trace；前台尝试采集整窗录像。采集可能失败，实际状态以结果页面为准。</p></div><div class="actions native-review-actions"><button type="button" class="button primary" data-native-rerun-start ${preview.allowed?'':'disabled'}>开始复跑 ${items.length} 条用例</button><button type="button" class="button" data-native-rerun-stop hidden>停止本次复跑</button><button type="button" class="button" data-native-rerun-close>取消</button><a class="button" data-nav href="#/projects/${encodeURIComponent(projectId)}/batches" data-native-rerun-result hidden>查看本次结果与证据</a></div>`;
        confirmed=true;phase='review';notice.textContent='待确认：运行条件已核对，请确认本次范围与执行方式。';review.scrollIntoView?.({block:'nearest',behavior:'smooth'});
        let timer=null,startedTask=null,pollSequence=0,finished=false;const requestId=`native-rerun-${crypto.randomUUID()}`;
        const cleanup=()=>clearTimeout(timer);window.addEventListener('hashchange',cleanup,{once:true});
        const close=review.querySelector('[data-native-rerun-close]');
        const dismiss=()=>{runGeneration++;phase='idle';review.hidden=true;setLocked(false);notice.textContent='已关闭本次复跑确认。';};
        close.onclick=dismiss;
        const progress=review.querySelector('[data-native-rerun-progress]');
        const updateBadge=status=>{
          const badge=review.querySelector('.native-review-heading .badge');
          const label=terminalTask(status)?'已结束':['CREATED','QUEUED','PREPARING','STARTING'].includes(status)?'启动中':status==='RUNNING'?'运行中':status==='STOPPING'?'正在停止':status==='STOP_UNCONFIRMED'?'停止未确认':'状态未知';
          const tone=['FAILED','TIMED_OUT','TIMEDOUT'].includes(status)?'danger':status==='COMPLETED'?'success':'warning';
          badge.className=`badge ${tone}`;
          badge.textContent=label;
        };
        const update=async()=>{
          if(!review.isConnected || !startedTask || finished || generation!==runGeneration)return;
          const poll=++pollSequence;
          try {
            const task=await api(`${endpoint}/tasks/${encodeURIComponent(startedTask)}?view=progress`,{signal:AbortSignal.timeout(15000)});
            if(!review.isConnected || finished || generation!==runGeneration || poll!==pollSequence)return;
            if(task.project_id!==projectId || task.id!==startedTask)throw Error('暂未取得本次任务记录');
            updateBadge(task.status);
            const state=nativeTaskProgress(task),ended=state.terminal,active=['CREATED','QUEUED','PREPARING','STARTING','RUNNING','STOPPING','STOP_UNCONFIRMED'].includes(task.status),unknown=!ended&&!active;
            phase=ended?'idle':unknown?'unknown':'running';
            const stop=review.querySelector('[data-native-rerun-stop]');stop.hidden=ended;stop.disabled=task.status==='STOPPING';stop.textContent=task.status==='STOP_UNCONFIRMED'?'核对停止结果':task.status==='STOPPING'?'正在停止…':'停止本次复跑';
            const title=state.locked?'停止状态尚未确认':ended?'本次复跑已结束':unknown?'本次运行结果未知':task.status==='STOPPING'?'正在停止复跑':task.status==='RUNNING'?'正在执行已保存的脚本':'正在启动复跑';
            progress.className=`native-run-feedback ${ended?'is-complete':unknown?'is-warning':'is-running'}`;
            progress.innerHTML=`<strong>${title}</strong><p>${state.count === null ? '本次结果尚未核验，请打开测试记录查看正式计数。' : `已保存 ${state.count} 条运行结果：<b>${state.passed} 条通过</b> · ${state.failed} 条失败。步骤与证据将分别核对。`}</p><small>模型调用 ${esc(task.model_calls??'未登记')} · 任务 ${esc(startedTask)}</small>`;
            notice.textContent=ended?'本次复跑已结束，可查看结果；当前工作台选择可用于下一次复跑。':unknown?'结果未知：请前往测试记录核实，已提交范围保持锁定。':state.locked?'停止未确认：任务仍保持锁定，不能开始新的复跑。':'运行中：本次任务使用已确认的范围，不受工作台后续选择影响。';
            review.querySelector('[data-native-rerun-result]').hidden=false;
            if(!ended)timer=setTimeout(update,2500);
            else {
              finished=true;pollSequence++;clearTimeout(timer);setLocked(false);
              if(pendingWorkspaceSelection){
                const {count,excluded}=applyWorkspaceSelection(pendingWorkspaceSelection);
                pendingWorkspaceSelection=null;
                notice.textContent=`本次复跑已结束，已同步工作台最新选择：${count} 条可复跑用例。${excluded.length?` ${excluded.join('；')}。`:''}${count?' 请重新核对运行条件后开始下一次复跑。':' 请先选择有可复跑脚本的前端用例。'}`;
              }
            }
          } catch(error) {if(review.isConnected && !finished && generation===runGeneration && poll===pollSequence){phase='unknown';updateBadge();notice.textContent='结果未知：暂时无法读取进度，已提交范围保持锁定，不会自动重新启动。';progress.innerHTML=`<strong>结果未知：进度暂时读取失败</strong><p>${esc(describeError(error))}。任务可能仍在运行，请稍后重试或前往测试记录核实。</p>`;timer=setTimeout(update,4000);}}
        };
        review.querySelector('[data-native-rerun-stop]').onclick=async event=>{
          if(finished || generation!==runGeneration)return;
          event.target.disabled=true;pollSequence++;clearTimeout(timer);
          try{await api(`${endpoint}/tasks/${encodeURIComponent(startedTask)}/stop`,{...post({}),signal:AbortSignal.timeout(15000)});clearTimeout(timer);await update();}
          catch(error){if(review.isConnected && !finished && generation===runGeneration){phase='unknown';notice.textContent='停止结果未知：已提交范围保持锁定，请核对实际任务状态。';progress.innerHTML=`<strong>停止请求未确认</strong><p>${esc(describeError(error))}。请保留任务并核对，不能据此认为已经停止。</p>`;event.target.disabled=false;timer=setTimeout(update,4000);}}
        };
        const startButton=review.querySelector('[data-native-rerun-start]');
        const mode=review.querySelector('[data-native-rerun-mode]');
        const current=()=>scope.isConnected && location.hash===currentHash && generation===runGeneration;
        let payload;
        const bindTask=async task=>{
          startedTask=task.id || task.task_id;
          if(!startedTask)throw Error('未获得本次任务 ID');
          globalThis.window?.dispatchEvent?.(new CustomEvent('workbench-test-started',{detail:{projectId,record:task}}));
          const resultLink=review.querySelector('[data-native-rerun-result]');
          resultLink.href=`#/projects/${encodeURIComponent(projectId)}/batches?native_task=${encodeURIComponent(startedTask)}`;
          resultLink.hidden=false;
          startButton.hidden=true;close.hidden=true;mode.disabled=true;phase='running';
          await update();
        };
        startButton.onclick=async()=>{
          if(startButton.disabled || !current())return;
          if(phase==='receipt'){
            startButton.disabled=true;
            try{
              const receipt=await api(`${endpoint}/requests/${encodeURIComponent(requestId)}`,{signal:AbortSignal.timeout(30000)});
              if(!current())return;
              if(receipt.status==='FOUND')return await bindTask(receipt.task);
              if(receipt.status==='NOT_FOUND'){phase='retry';startButton.textContent='按原范围重试';}
              progress.textContent=receipt.status==='STARTING'?'服务仍在准备，请稍后核对。':'尚无启动记录，可以使用原请求重试。';
            }catch(error){if(current())progress.textContent='核对失败：'+describeError(error);}
            finally{if(current())startButton.disabled=false;}
            return;
          }
          if(!['review','retry'].includes(phase))return;
          if(!payload && (fingerprint()!==originalScope || workspaceRevision!==originalRevision)){phase='idle';review.hidden=true;setLocked(false);notice.textContent='所选范围已变化，请重新核对。';return;}
          const build = review.querySelector('[data-native-rerun-build]');
          const version = build.value.trim();
          build.disabled = true;
          payload ||= {...selection,...(version && {software_version:version}),request_id:requestId,allow_execution:true,execution_mode:mode.value || 'BACKGROUND'};
          phase='running';startButton.disabled=true;close.disabled=true;mode.disabled=true;updateBadge('STARTING');
          notice.textContent=progress.textContent='正在启动复跑，最长等待 30 秒。';
          const startSignal=AbortSignal.timeout(30000);
          try {
            const task=await api(`${endpoint}/reruns`,{...post(payload),signal:startSignal});
            if(current())await bindTask(task.task || task);
          } catch(error) {
            if(!current())return;
            close.disabled=false;
            if(error.status>=400 && error.status<500 && error.status!==408){
              phase='idle';mode.disabled=false;setLocked(false);startButton.hidden=true;
              close.textContent='关闭';close.onclick=dismiss;updateBadge();
              notice.textContent=progress.textContent='启动被拒绝：'+nativeRerunReason(error);
            }else{
              phase='receipt';updateBadge();startButton.disabled=false;startButton.textContent='核对启动结果';
              notice.textContent=progress.textContent=(startSignal.aborted?'等待超时。':'')+'启动回执待确认，请核对本次请求。';
              close.textContent='离开页面';close.onclick=()=>{location.hash=`#/projects/${encodeURIComponent(projectId)}/batches`;};
            }
          }
        };
      } catch(error) {if(scope.isConnected && location.hash===currentHash && generation===runGeneration)notice.textContent=previewSignal.aborted?'核对运行条件超时，未启动任务。请检查工作台后重试。':`暂不能复跑：${describeError(error)}`;}
      finally {if(button.isConnected && !confirmed && generation===runGeneration){phase='idle';setLocked(false);}}
    });
  });
}
export function bindNativeConsole(root = document) {
  bindNativeRerun(root);
  root?.querySelectorAll?.('[data-native-detail]').forEach(details=>{
    if(details.dataset.detailBound)return;details.dataset.detailBound='true';
    const load=async()=>{
      if(!details.open || details.dataset.detailLoaded || details.dataset.detailLoading)return;
      details.dataset.detailLoading='true';
      const body=details.querySelector('[data-native-detail-body]');body.querySelector('p').textContent='正在读取本次证据并核验冻结文件…';
      try{
        const data=await api(details.dataset.nativeDetail),row=data.records?.find(row=>row.run_id===details.dataset.nativeRun && row.project_id===details.dataset.nativeProject);
        if(!row || data.project_id!==details.dataset.nativeProject)throw Error('运行身份不匹配');
        if(!details.isConnected)return;
        const template=document.createElement('template');template.innerHTML=runHtml({project_id:details.dataset.nativeProject},row,row.run_id);
        details.innerHTML=template.content.firstElementChild.innerHTML;details.dataset.detailLoaded='true';bindNativeConsole(details);
      }catch(error){if(details.isConnected)body.querySelector('p').textContent=`证据读取失败：${describeError(error)}。请重试；未据此改变运行成绩。`;}
      finally{delete details.dataset.detailLoading;}
    };
    details.addEventListener('toggle',()=>void load());details.querySelector('[data-native-detail-retry]')?.addEventListener('click',()=>void load());void load();
  });
  root?.querySelectorAll?.('[data-native-task-stop]').forEach(button=>button.addEventListener('click',async()=>{
    button.disabled=true;
    try{await api(`/api/case-library/projects/${encodeURIComponent(button.dataset.nativeTaskProject)}/native-dsh/tasks/${encodeURIComponent(button.dataset.nativeTaskStop)}/stop`,post({}));button.textContent='停止请求已提交，等待记录更新';}
    catch(error){button.textContent=`停止未确认：${describeError(error)}`;button.disabled=false;}
  }));
  root?.querySelectorAll?.('[data-native-media]').forEach(host=>{
    if(host.dataset.bound)return;host.dataset.bound='true';
    const initialize=()=>{
      if(host.dataset.initialized || !host.isConnected)return;
      const parent=host.closest('.native-run');if(parent && !parent.open)return;
      try {const run=JSON.parse(host.dataset.nativeMedia);void resolveFailureTargets(host,run);bindAssertionReview(host,run,enhanceMedia(host,run));host.dataset.initialized='true';}
      catch {const note=document.createElement('p');note.className='notice warning';note.textContent='此运行的媒体关联暂不可用；原始证据文件仍可读取，业务结果未改变。';host.prepend(note);}
    };
    host.closest('.native-run')?.addEventListener('toggle',initialize);initialize();
  });
  root?.querySelectorAll?.('[data-native-source]').forEach(button => button.addEventListener('click', async () => {
    const output = button.closest('.native-script-source').querySelector('[data-native-source-content]');
    button.disabled = true; output.textContent = '正在读取冻结脚本…';
    try {
      const response = await fetch(button.dataset.nativeSource, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      output.textContent = await response.text(); button.textContent = '已载入冻结脚本';
    } catch (error) { output.textContent = `冻结脚本读取失败：${describeError(error)}。原脚本与结果未改动。`; button.disabled = false; }
  }));
}
