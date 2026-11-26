
import { isDeepStrictEqual } from 'node:util';

const esc = v => String(v ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const json = v => JSON.stringify(v,null,2);
const text = v => typeof v === 'string' ? v : json(v);
const caseContentText = v => v===null||v===undefined||(typeof v==='string'&&!v.trim())?'未填写':text(v);
const labels = {UI:'前端 UI',BACKEND:'后端接口',UNCLASSIFIED:'未分类',FINISHED:'执行结束',NOT_EXECUTED:'未执行',RUNNING:'执行中',QUEUED:'排队中',STOPPING:'停止中',BLOCKED:'已阻塞',INTERRUPTED:'已中断',PASSED:'通过',FAILED:'失败',TIMEDOUT:'超时',TIMED_OUT:'超时',ERROR:'执行异常',CANCELLED:'已取消',HTTP_REQUEST_RESPONSE_ASSERTIONS:'HTTP 请求、响应与断言',NOT_RUN:'未执行',COMPLETE:'完整',INCOMPLETE:'不完整',NOT_COLLECTED:'未采集',NOT_APPROVED:'未批准',PENDING:'待核对',CONFIRMED_HTTP_PLAN_NOT_PRODUCT_APPROVAL:'已确认HTTP执行计划，非产品验收结论',LIMITED_TECHNICAL_TRIAL_NOT_APPROVED:'限定技术试跑，未批准',NO_APPLICABLE_SCRIPT:'没有适用脚本',REVIEWED_COMPLETE_FOR_THIS_CASE:'本次核查完整，未批准',BUSINESS_DIFFERENCE_RETAINED:'业务差异保留，待核对',NOT_ACCEPTED_ACTION_CHANGED:'动作或预期偏离，不采纳',BUSINESS_DIFFERENCE_WITH_COVERAGE_GAP:'覆盖不足，业务差异保留',FROZEN_CASE_INPUT_CONFLICT:'原用例输入矛盾，待澄清',REVIEW_REQUIRED_PRECONDITION_ADDED:'前置条件待确认'};
labels.NATIVE_EXECUTION_NOT_PRODUCT_APPROVAL = '原生脚本执行，人工首审未登记';
const label = v => labels[v] || v || '未记录';
const reasons = {CURRENT_VERSION_NOT_RUN:'当前用例版本尚未执行；旧版本结果仅供历史查看',NO_FORMAL_RUN:'当前范围没有正式执行记录',SCRIPT_MISSING:'脚本缺失',BATCH_CANCELLED:'批次已取消',NATIVE_RUN_CLASSIFICATION_UNAVAILABLE:'较新的记录缺少足够信息来确认是否正式，故不能用旧通过代替，请查看运行记录并核实证据',NATIVE_FORMAL_RUN_UNAVAILABLE:'正式记录无法核验，请查看本次记录及证据',NATIVE_TASK_CONTENT_UNAVAILABLE:'任务冻结用例内容无法核验，请查看任务与用例记录'};
const tone = s => s === 'PASSED' ? 'good' : ['FAILED','ERROR','TIMEDOUT','TIMED_OUT'].includes(s) ? 'bad' : ['RUNNING','QUEUED','STOPPING'].includes(s) ? 'info' : 'warn';
const badge = s => `<span class="badge ${tone(s)}">${esc(label(s))}</span>`;
const unverifiedOriginalResult = e => e.result==='INCOMPLETE' && (
  e.reason==='NATIVE_RUN_CLASSIFICATION_UNAVAILABLE' ||
  Object.hasOwn(e,'source_run_status')
);
const sourceStatusHtml = e => unverifiedOriginalResult(e)
  ? `<span class="sub">记录原始状态：<b>${esc(e.source_run_status?label(e.source_run_status):'未取得')}</b>（用途无法核验，仅供参考）</span>`
  : e.source_run_status?`<span class="sub">较新尝试的记录状态：<b>${esc(label(e.source_run_status))}</b>；只描述该次记录，不代替本报告当前结论。</span>`:'';
const statusOf = (e,r) => r.scope === 'project_latest' ? e.state : ['BLOCKED','CANCELLED','INTERRUPTED','INCOMPLETE'].includes(e.state) ? e.state : e.result;
const attention = (e,r) => statusOf(e,r) !== 'PASSED' || e.evidence_status === 'INCOMPLETE';
const time = v => {
  if(!v)return '未记录';
  const raw=String(v), value=raw.trim();
  const match=/^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(value);
  if(!match)return `${raw}（时间无法识别）`;
  const [,yearText,monthText,dayText,hourText='00',minuteText='00',secondText='00',fraction='',zone]=match;
  const year=Number(yearText), month=Number(monthText), day=Number(dayText);
  const hour=Number(hourText), minute=Number(minuteText), second=Number(secondText);
  const leap=year%4===0&&(year%100!==0||year%400===0);
  const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  if(month<1||month>12||day<1||day>days[month-1]||hour>23||minute>59||second>59)return `${raw}（时间无法识别）`;
  const offset=zone&&zone.toUpperCase()!=='Z'?/^[+-](\d{2}):?(\d{2})$/.exec(zone):null;
  if(offset&&(Number(offset[1])>23||Number(offset[2])>59))return `${raw}（时间无法识别）`;
  if(!zone)return `${raw}（时区未记录）`;
  const clock=`${hourText}:${minuteText}:${secondText}${fraction?`.${fraction}`:''}`;
  const normalizedZone=offset?`${zone[0]}${offset[1]}:${offset[2]}`:'Z';
  const d=new Date(`${yearText}-${monthText}-${dayText}T${clock}${normalizedZone}`);
  if(Number.isNaN(d.getTime()))return `${raw}（时间无法识别）`;
  return `${new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(d)}（北京时间）`;
};
const factText = v => {
  if(v===undefined)return '未记录';
  if(v===null)return 'null';
  if(typeof v==='string')return v===''?'""':v;
  if(Array.isArray(v)){
    if(!v.length)return '空数组（0 项）';
    const preview=v.slice(0,3).map((item,index)=>`${index+1}. ${factText(item)}`).join('\n');
    return `共 ${v.length} 项：\n${preview}${v.length>3?'\n其余项见技术详情':''}`;
  }
  if(typeof v==='object'){
    const entries=Object.entries(v);
    if(!entries.length)return '空对象（0 个字段）';
    const fields=entries.slice(0,8).map(([key,value])=>`${key}：${factText(value)}`).join('\n');
    return `共 ${entries.length} 个字段：\n${fields}${entries.length>8?'\n其余字段见技术详情':''}`;
  }
  return text(v);
};
const numberComparisons = {toBeLessThan:['小于','大于或等于'],toBeLessThanOrEqual:['小于或等于','大于'],toBeGreaterThan:['大于','小于或等于'],toBeGreaterThanOrEqual:['大于或等于','小于']};
const numberComparison = a => Object.hasOwn(numberComparisons,a?.matcher_name||a?.name) ? numberComparisons[a.matcher_name||a.name] : null;
const observationLabels = {toBeLessThan:'数值比较',toBeLessThanOrEqual:'数值比较',toBeGreaterThan:'数值比较',toBeGreaterThanOrEqual:'数值比较',toBe:'相等比较',toBeVisible:'可见性',toBeHidden:'隐藏状态',toHaveText:'文本',toContainText:'包含文本',toHaveValue:'输入值',toHaveAttribute:'属性值',toHaveCount:'元素数量',toBeChecked:'选中状态',toBeDisabled:'禁用状态',toBeEnabled:'启用状态',toHaveURL:'页面地址',toHaveTitle:'页面标题',toContain:'包含内容',toEqual:'相等比较'};
const observationName = a => {
  const matcher=a?.matcher_name||a?.name, rawTarget=a?.target_label||a?.target, kind=observationLabels[matcher];
  const target=rawTarget==='h1'?'页面一级标题':rawTarget==='p'?'页面段落':rawTarget;
  return kind?(target?`${target} · ${kind}`:kind):target||matcher||'页面观测';
};
const booleanObservationValues = {toBeVisible:['可见','不可见'],toBeHidden:['已隐藏','未隐藏'],toBeChecked:['已选中','未选中'],toBeDisabled:['已禁用','未禁用'],toBeEnabled:['已启用','未启用']};
const observationValue = (a,value) => {
  const values=booleanObservationValues[a?.matcher_name||a?.name];
  if(typeof value==='boolean'&&values)return value?values[0]:values[1];
  if(typeof value==='string'){
    const trimmed=value.trim();
    return trimmed===''||/^(?:true|false|null|[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)$/.test(trimmed)?JSON.stringify(value):value;
  }
  return factText(value);
};
const uniqueText = values => [...new Set(values)];
const environmentFor = (e,group) => group?.scope||e?.environment||{};
const environmentBinding = env => env?.console?.environment_binding||env?.environment_binding||{};
const environmentName = env => {
  const binding=environmentBinding(env);
  return env?.environment_name||env?.name||binding.name||env?.target_url||binding.base_url||env?.url||env?.base_url||'环境未记录';
};
const environmentUrl = env => {
  const binding=environmentBinding(env);
  return env?.target_url||env?.url||env?.base_url||binding.base_url||'未记录';
};
const trustedValue = value => ['PLAYWRIGHT_MATCHER_RESULT','PLAYWRIGHT_MATCHER_ARGUMENTS','PLAYWRIGHT_SOFT_MATCHER_ARGUMENTS','PLAYWRIGHT_LOCATOR_OBSERVATION','HUMAN_SELF_REPORTED'].includes(value?.value_source) && !value.value_unavailable_reason && value.actual_present!==false && value.actual_recorded!==false && Object.hasOwn(value,'actual') && value.actual!==undefined;
const observed = value => value?.error?.value_source ? {...value,...value.error} : value;
const assertionsFor = fact => {
  const values=fact?.assertions||fact?.attributed_assertions;
  return Array.isArray(values)?values.map(item=>observed(item?.assertion||item)):[];
};
const failedAssertion = a => ['FAILED','ERROR','TIMEDOUT','TIMED_OUT'].includes(a.status||a.execution_status);
const expectedFor = a => {
  if(a.expected_present===false)return {present:false};
  if(Object.hasOwn(a,'assertion_expected')&&a.assertion_expected!==undefined)return {present:true,value:a.assertion_expected};
  if(Object.hasOwn(a,'expected')&&a.expected!==undefined)return {present:true,value:a.expected};
  return {present:false};
};
const expectedText = a => {
  const expected=expectedFor(a);
  if(!expected.present)return '';
  const matcher=a.matcher_name||a.name, numeric=numberComparison(a);
  const comparison=numeric ? `预期${numeric[a.is_not===true?1:0]}` : a.is_not===true
    ? matcher==='toContain'?'预期不包含':'预期不匹配'
    :'预期';
  return `${comparison} ${observationValue(a,expected.value)}`;
};
const printable = value => factText(value);
const httpAssertionLabel = assertion => {
  const target=assertion.target==='status'?'HTTP 状态码':assertion.target==='header'?'响应类型 Content-Type':assertion.pointer||'JSON';
  const described=assertion.op==='array_some_field_equals'?`${target} 任一记录的字段 ${assertion.field} 等于`:target;
  if(assertion.status==='FAILED'){
    const expected=Object.hasOwn(assertion,'expected')?printable(assertion.expected):'未提供';
    const actual=assertion.actual_exists===false?'字段缺失':Object.hasOwn(assertion,'actual')?printable(assertion.actual):'实际值未记录';
    return `${described}：预期 ${expected}；实际 ${actual}`;
  }
  const actual=assertion.actual_exists===false?'字段缺失':Object.hasOwn(assertion,'actual')?printable(assertion.actual):'实际值未记录';
  return `${described}=${actual}`;
};
const backendActual = (entry,fact) => {
  if(!entry?.http_evidence||!fact||fact.order===undefined)return null;
  const matches=(entry.http_evidence.steps||[]).filter(step=>String(step.order)===String(fact.order));
  if(matches.length!==1)return null;
  const step=matches[0],assertions=(step.requests||[]).flatMap(request=>request.assertions||[]);
  if(step.status==='NOT_RUN')return '未执行';
  const failed=assertions.filter(assertion=>assertion.status==='FAILED');
  if(failed.length)return failed.map(assertion=>{
    const detail=httpAssertionLabel(assertion);
    return assertion.actual_exists!==false&&Object.hasOwn(assertion,'actual')&&assertion.actual!==undefined
      ? `${factText(assertion.actual)}（${detail}）`
      : detail;
  }).join('；');
  if(failedAssertion(fact)||failedAssertion(step)||!assertions.length)return null;
  const passed=assertions.filter(assertion=>assertion.status==='PASSED');
  if(!passed.length)return null;
  if(assertions.length===1){
    const assertion=passed[0];
    if(assertion.actual_exists===false)return '字段缺失';
    return Object.hasOwn(assertion,'actual')&&assertion.actual!==undefined?factText(assertion.actual):null;
  }
  return `${passed.length} 项断言通过；实际示例：${passed.slice(0,2).map(httpAssertionLabel).join('；')}`;
};
const matchesPassedExpectation = a => {
  const expected=expectedFor(a);
  return (a.status||a.execution_status)==='PASSED' && a.is_not!==true && !numberComparison(a) && expected.present && isDeepStrictEqual(a.actual,expected.value);
};
const actualCandidates = fact => {
  const assertions=assertionsFor(fact),failed=assertions.filter(failedAssertion),failedStep=failedAssertion(fact);
  const candidates=(failed.length?failed:failedStep?[]:assertions).filter(trustedValue);
  return {assertions,failedStep,candidates};
};
const assertionActualText = a => {
  const expected=expectedText(a);
  const matched=matchesPassedExpectation(a);
  return `${observationName(a)}：${label(a.status||a.execution_status)}；实际 ${observationValue(a,a.actual)}${matched?'；符合预期':expected?`；${expected}`:''}`;
};
const failureAssertionText = (a,includeName=false,allowDetailHint=true) => {
  const expected=expectedFor(a);
  const comparison=`${includeName?`${observationName(a)}：`:''}${expectedText(a)}，实际 ${observationValue(a,a.actual)}`;
  const hasExpandableActual=Array.isArray(a.actual)||(a.actual!==null&&typeof a.actual==='object');
  return allowDetailHint&&expected.present&&hasExpandableActual&&!isDeepStrictEqual(a.actual,expected.value)&&factText(a.actual)===factText(expected.value)
    ? `${comparison}；完整记录不同，请查看步骤展开详情`
    : comparison;
};
const actual = (fact,entry) => {
  if(!fact)return '实际值未采集';
  if(entry?.case_type==='BACKEND'||entry?.http_evidence){
    const summary=backendActual(entry,fact);
    return summary===null?'实际值未采集':summary;
  }
  const {assertions,failedStep,candidates}=actualCandidates(fact);
  if(candidates.length)return uniqueText(candidates.map(assertionActualText)).join('\n');
  if(failedStep&&assertions.length)return '实际值未采集';
  const direct=observed(fact);
  if((!failedStep||!assertions.length)&&trustedValue(direct))return observationValue(direct,direct.actual);
  return '实际值未采集';
};
const failureComparison = (fact,entry) => {
  if(!fact||entry?.case_type==='BACKEND'||entry?.http_evidence)return '';
  const assertions=assertionsFor(fact),failed=assertions.filter(failedAssertion),failedStep=failedAssertion(fact);
  const pairs=(failed.length?failed:failedStep?[]:assertions).filter(a=>{
    const expected=expectedFor(a);
    return trustedValue(a)&&expected.present;
  });
  if(pairs.length){
    const unique=[];
    for(const pair of pairs){
      if(!unique.some(other=>isDeepStrictEqual(pair,other)))unique.push(pair);
    }
    return unique.map(a=>failureAssertionText(a,unique.length>1)).join('\n');
  }
  if(failedStep&&assertions.length)return '';
  const direct=observed(fact),expected=expectedFor(direct);
  if((!failedStep||!assertions.length)&&trustedValue(direct)&&expected.present)return failureAssertionText(direct,false,false);
  return '';
};
const factFor = (e,s) => (e.steps||[]).find(f=>f.order===s.order||f.step_id===`CASE_STEP_${s.order}`||f.marker===`CASE_STEP_${s.order}`);
const noteFor = (e,r) => {
  if(e.reason)return reasons[e.reason]||e.reason;
  const f=(e.steps||[]).find(s=>['FAILED','ERROR','TIMEDOUT','TIMED_OUT'].includes(s.execution_status||s.status));
  if(f)return `步骤 ${f.order??f.step_id??f.marker}：${failureComparison(f,e)||actual(f,e)}`;
  if(e.error)return e.error.message||e.error.code||e.error.type||text(e.error);
  if(e.evidence_status==='INCOMPLETE')return '执行证据不完整，请查看缺失项。';
  return {PASSED:'本次执行通过',NOT_RUN:'此范围尚未执行',RUNNING:'生成报告时仍在执行',BLOCKED:'执行条件未满足',CANCELLED:'本次执行已取消',INTERRUPTED:'本次执行已中断'}[statusOf(e,r)]||'请展开用例查看本次记录';
};
const fold = (title,body,cls='') => `<details class="${cls}"><summary>${title}</summary><div class="detail-body">${body}</div></details>`;
const structuredObservation = value => {
  if(!Array.isArray(value)||!value.length)return null;
  const rows=value.every(row=>{
    if(!row||typeof row!=='object'||Array.isArray(row))return false;
    const prototype=Object.getPrototypeOf(row);
    return prototype===Object.prototype||prototype===null;
  })?value:null;
  if(!rows)return null;
  const fields=Object.keys(rows[0]);
  if(!fields.length)return null;
  if(!rows.every(row=>{
    const keys=Object.keys(row);
    return keys.length===fields.length&&fields.every((field,index)=>keys[index]===field);
  }))return null;
  if(!rows.every(row=>Object.values(row).every(value=>value===null||['string','number','boolean','undefined'].includes(typeof value))))return null;
  return {rows,fields};
};
const structuredOverview = data => {
  const omittedFields=Math.max(0,data.fields.length-8);
  const lines=data.rows.slice(0,3).map((row,index)=>{
    const values=data.fields.slice(0,8).map(field=>factText(row[field])).join(' · ');
    return `第${index+1}条：${values}${omittedFields?` · 另有 ${omittedFields} 个字段见展开区`:''}`;
  });
  const notes=['值按原记录字段顺序展示'];
  if(data.rows.length>3)notes.push(`共 ${data.rows.length} 项，概览仅列前 3 项；展开区列出全部 ${data.rows.length} 项`);
  if(omittedFields)notes.push('每条概览仅列前 8 个字段；展开区列出全部字段');
  return `<span>${esc(lines.join('\n'))}</span><span class="sub">${esc(notes.join('；'))}</span>`;
};
const recordFieldName = field => {
  if(field==='')return '空字段名（""）';
  return /^\s+$/.test(field)?`空白字段名（${JSON.stringify(field)}）`:field;
};
const completeRecordData = (title,value) => {
  const data=structuredObservation(value);
  if(!data){
    if(value&&typeof value==='object'&&!Array.isArray(value)){
      const entries=Object.entries(value);
      if(entries.length)return `<section><h5>${esc(title)}</h5><dl>${entries.map(([field,fieldValue])=>`<dt>${esc(recordFieldName(field))}</dt><dd><pre>${esc(fieldValue===undefined?'未记录':json(fieldValue))}</pre></dd>`).join('')}</dl></section>`;
    }
    return `<section><h5>${esc(title)}</h5><pre>${esc(json(value))}</pre></section>`;
  }
  return `<section><h5>${esc(title)}</h5>${data.rows.map((row,index)=>`<div><h6>第${index+1}条</h6><dl>${Object.entries(row).map(([field,fieldValue])=>`<dt>${esc(recordFieldName(field))}</dt><dd>${esc(fieldValue===undefined?'未记录':JSON.stringify(fieldValue))}</dd>`).join('')}</dl></div>`).join('')}</section>`;
};
const structuredValueHtml = (a,includeExpected=true) => {
  const data=structuredObservation(a.actual);
  if(!data&&(a.actual===null||typeof a.actual!=='object'))return null;
  const expected=includeExpected?expectedFor(a):{present:false},matched=includeExpected&&matchesPassedExpectation(a);
  const sameValue=expected.present&&isDeepStrictEqual(a.actual,expected.value);
  const samePreview=expected.present&&!sameValue&&factText(a.actual)===factText(expected.value);
  const warning=samePreview?'<p class="notice">概览相同，但完整记录不同；请展开逐项核对实测与预期。</p>':'';
  const body=`${matched?'<p class="muted">实测与预期完全相同，以下仅列实测，避免重复。</p>':''}${completeRecordData('实测（完整字段和值）',a.actual)}${expected.present&&!matched?completeRecordData('预期（完整字段和值）',expected.value):''}`;
  return {summary:data?structuredOverview(data):`<span>${esc(factText(a.actual))}</span>`,warning,details:fold('查看字段名称与原始数据',body,'record-details')};
};
const assertionActualHtml = a => {
  if(a.verification_source==='MANUAL')return `人工观察：${esc(label(a.status))}；${esc(a.actual||'未取得观察')}；确认人 ${esc(a.confirmed_by||'未填写')}，${esc(a.confirmed_at||'')}（人工填写身份，非浏览器观测）`;
  const structured=structuredValueHtml(a);
  if(!structured)return esc(assertionActualText(a));
  const expected=expectedText(a),matched=matchesPassedExpectation(a);
  return `<div class="step-observation">${esc(observationName(a))}：${esc(label(a.status||a.execution_status))}；实际 ${structured.summary}${matched?'；符合预期':expected?`；${esc(expected)}`:''}${structured.warning}${structured.details}</div>`;
};
const directActualHtml = a => {
  const structured=structuredValueHtml(a,false);
  return structured?`<div class="step-observation">${structured.summary}${structured.warning}${structured.details}</div>`:esc(observationValue(a,a.actual));
};
function actualHtml(fact,entry) {
  if(!fact||entry?.case_type==='BACKEND'||entry?.http_evidence)return esc(actual(fact,entry));
  const {assertions,failedStep,candidates}=actualCandidates(fact);
  if(candidates.length){
    const blocks=candidates.map(assertion=>({
      assertion,
      text:assertionActualText(assertion),
      html:assertionActualHtml(assertion),
    }));
    const unique=[];
    for(const block of blocks){
      const duplicate=unique.some(other=>other.text===block.text
        &&isDeepStrictEqual(block.assertion.actual,other.assertion.actual)
        &&isDeepStrictEqual(expectedFor(block.assertion),expectedFor(other.assertion)));
      if(!duplicate)unique.push(block);
    }
    return unique.map(block=>`<div class="assertion-actual">${block.html}</div>`).join('');
  }
  if(failedStep&&assertions.length)return esc('实际值未采集');
  const direct=observed(fact);
  if((!failedStep||!assertions.length)&&trustedValue(direct))return directActualHtml(direct);
  return esc(actual(fact,entry));
}
const scopeName = r => r.scope==='project_latest' ? r.group_key==='latest_per_case'?'每个用例最新结果':r.group_key==='all'?'所有历史范围（含重复用例）':'指定环境范围的最新结果':r.scope==='batch'?'指定测试批次':r.scope==='native_task'?'指定测试任务':'指定用例的指定运行';
const scopeNote = r => r.scope==='batch'?'范围为选定批次的全部条目，包含未能开始执行的用例；后续复测不改变此快照。':r.scope==='native_task'?'范围为选定测试任务覆盖的全部用例，包含未能开始执行的用例；统计单位为用例条目，不是指定用例的单次运行。后续复测不改变此快照。':r.scope==='run'?'仅包含选定用例的这一次运行；后续复测不改变此快照。':r.group_key==='latest_per_case'?'每个当前版本用例只列最新一条正式记录。结果来自不同测试范围与时间，不代表同一配置或软件版本的一轮全量验证。':r.group_key==='all'?'同一用例可能在多个范围重复出现。统计单位为“用例×范围条目”，不能把各组相加当作独立用例数。不同目标、角色或软件版本的结果不合并。':'仅展示指定范围内当前版本用例的最新正式记录。最新失败、阻塞或执行中不会被前次通过替代。';

function stepsHtml(e) {
  return `<div class="table-wrap"><table class="steps"><thead><tr><th>步骤</th><th>操作</th><th>预期结果</th><th>本次实际</th></tr></thead><tbody>${(e.content?.steps||[]).map(s=>{
    const f=factFor(e,s), status=f?.execution_status||f?.status||'未取得';
    return `<tr class="${tone(status)}"><td data-label="步骤">${esc(s.order)}</td><td data-label="操作">${esc(s.action)}</td><td data-label="预期结果">${esc(s.expected)}</td><td data-label="本次实际"><div class="step-fact">${esc(label(status))} / ${actualHtml(f,e)}</div></td></tr>`;
  }).join('')||'<tr><td colspan="4">未记录用例步骤</td></tr>'}</tbody></table></div>`;
}
function httpHtml(evidence) {
  const rows=[];
  for(const phase of ['setup','steps','cleanup'])for(const step of evidence[phase]||[]){
    for(const item of phase==='steps'?step.requests||[]:[step]){
      const a=item.assertions||[], req=item.request;
      rows.push(`<tr><td>${phase==='setup'?'准备数据':phase==='cleanup'?'清理数据':`步骤 ${esc(step.order)}`}</td><td>${esc(req?.kind==='response-reference'?`复用响应 ${req.source_request_id}`:`${req?.method||''} ${req?.url||item.request_id||'未记录'}`)}</td><td>${badge(item.status)}<span class="sub">HTTP ${esc(item.response?.status??'未记录')} · 断言 ${a.filter(x=>x.status==='PASSED').length} / ${a.length} 通过</span></td></tr>`);
    }
  }
  return fold('接口请求与清理记录',`<div class="table-wrap"><table><thead><tr><th>阶段</th><th>请求</th><th>结果</th></tr></thead><tbody>${rows.join('')||'<tr><td colspan="3">未记录请求</td></tr>'}</tbody></table></div>${fold('查看完整请求、响应与断言',`<pre>${esc(json(evidence))}</pre>`,'technical')}`);
}

const embeddedUrl = (media,prefix) => {
  if (!media?.included || typeof media.data_url !== 'string' || !media.data_url.startsWith(prefix)) return null;
  const payload=media.data_url.slice(prefix.length);
  const padding=payload.endsWith('==')?2:payload.endsWith('=')?1:0;
  // A repeated capture over a full video can exhaust the regexp stack.
  return payload.length && payload.length%4===0 && !/[^A-Za-z0-9+/]/.test(payload.slice(0,payload.length-padding)) ? media.data_url : null;
};
const imageUrl = media => embeddedUrl(media,'data:image/png;base64,');
const videoUrl = media => embeddedUrl(media,'data:video/webm;base64,');
const fileUrl = media => embeddedUrl(media,'data:application/zip;base64,');
const attachmentUrl = media => media?.kind==='image'?imageUrl(media):media?.kind==='video'?videoUrl(media):fileUrl(media);
const uniqueFactFor = (entry, step) => {
  const facts=(entry.steps||[]).filter(f=>f.order===step.order||f.step_id===`CASE_STEP_${step.order}`||f.marker===`CASE_STEP_${step.order}`);
  return facts.length===1?facts[0]:null;
};
function screenshotFigure(entry, media, title, id, message) {
  const url=imageUrl(media);
  if(!url)return `<figure class="shot-card missing"><figcaption>${esc(title)}</figcaption><p>${esc(message||media?.reason||(media?.included?'截图已记录，但内容缺失或格式不受支持，无法打开':media?'对应截图未携带':'未记录对应截图'))}</p></figure>`;
  return `<figure class="shot-card"><figcaption>${esc(title)}<span>点击放大</span></figcaption><button type="button" class="shot-preview" popovertarget="${id}" aria-label="放大：${esc(entry.external_id)} · ${esc(title)}"><img loading="lazy" src="${esc(url)}" alt="${esc(entry.external_id)} · ${esc(title)}"></button>
  <div popover id="${id}" class="shot-viewer" aria-label="${esc(entry.external_id)} · ${esc(title)}"><header><div><strong>${esc(entry.external_id)} · ${esc(title)}</strong><p>完整原图 · 可滚动查看</p></div><button type="button" popovertarget="${id}" popovertargetaction="hide" class="shot-close">关闭 <span>Esc</span></button></header><div class="shot-original"><img loading="lazy" src="${esc(url)}" alt="${esc(entry.external_id)} · ${esc(title)} 完整原图"></div><footer><a class="button" download="${esc(media.name)}" href="${esc(url)}">下载原图</a><span>${esc(media.name)}</span></footer></div></figure>`;
}
function mediaHtml(entry, entryIndex) {
  const media=entry.media||[], images=media.filter(m=>m.kind==='image'), used=new Set(), openable=media.filter(m=>attachmentUrl(m)).length;
  const resolve=name=>{
    if(!name)return {message:'未记录对应截图'};
    const matches=images.filter(m=>m.name===name);
    if(matches.length!==1)return {message:matches.length?'截图名称重复，无法确定对应文件':'对应截图未携带'};
    used.add(matches[0]);return {media:matches[0]};
  };
  const stepCards=[...(entry.content?.steps||[])].sort((a,b)=>a.order-b.order).map((step,index)=>{
    const fact=uniqueFactFor(entry,step);
    if(!fact?.before_screenshot_file_name&&!fact?.screenshot_file_name)return '';
    const before=resolve(fact.before_screenshot_file_name), after=resolve(fact.screenshot_file_name);
    const phase=fact.screenshot_phase==='failure-after'?'失败后页面':fact.screenshot_phase==='after'?'步骤结束后页面':'记录的页面截图';
    const prefix=`shot-${entryIndex}-step-${index}`;
    return `<section class="shot-step"><div class="shot-step-heading"><h5>步骤 ${esc(step.order)}</h5>${badge(fact.execution_status||fact.status||'未记录')}</div><p class="shot-action">${esc(step.action)}</p><div class="shot-pair">${screenshotFigure(entry,before.media,`步骤 ${step.order} · 执行前页面`,prefix+'-before',before.message)}${screenshotFigure(entry,after.media,`步骤 ${step.order} · ${phase}`,prefix+'-after',after.message)}</div></section>`;
  }).join('');
  const other=images.filter(m=>!used.has(m));
  const otherHtml=other.length?fold(`其他截图（${other.length}）`,`<p class="muted">保留结束截图和未能明确关联步骤的截图。</p><div class="other-shots">${other.map((m,i)=>screenshotFigure(entry,m,m.name,`shot-${entryIndex}-other-${i}`)).join('')}</div>`,'other-screenshots'):'';
  const videos=media.filter(m=>m.kind==='video');
  const videosHtml=videos.length?fold(`录像回放（${videos.length}）`,videos.map(m=>{
    const name=m.name?.includes('step-replay')?'步骤证据回放（非连续录像）':m.name?.includes('browser-window')?'浏览器窗口录像':'页面录像';
    const valid=videoUrl(m);
    return fold(name,valid?`<video controls preload="none" src="${esc(valid)}" aria-label="${name}"></video><a class="button" download="${esc(m.name)}" href="${esc(valid)}">下载视频</a>`:`<p class="muted">${m.included?'已记录但无法打开':'未携带'}：${esc(m.reason||(m.included?'内容缺失或格式不受支持':'附件不可用'))}</p>`,'recording');
  }).join(''),'recordings'):'';
  const files=media.filter(m=>!['image','video'].includes(m.kind));
  const filesHtml=files.length?fold(`其他附件（${files.length}）`,files.map(m=>{
    const valid=fileUrl(m);
    return `<p>${esc(m.name)}</p>${valid?`<a class="button" download="${esc(m.name)}" href="${esc(valid)}">下载 Trace</a>`:`<p class="muted">${m.included?'已记录但无法打开':'未携带'}：${esc(m.reason||(m.included?'内容缺失或格式不受支持':'附件不可用'))}</p>`}`;
  }).join('')):'';
  const inventory=media.length?fold('附件来源与校验信息',`<div class="table-wrap"><table><thead><tr><th>文件</th><th>携带情况</th><th>大小 / SHA256</th></tr></thead><tbody>${media.map(m=>`<tr><td>${esc(m.name)}</td><td>${attachmentUrl(m)?'已携带并嵌入':m.included?`已标记携带，但内容缺失或格式不受支持：${esc(m.reason||'附件不可用')}`:`未携带：${esc(m.reason||'未记录原因')}`}</td><td>${esc(m.bytes)} 字节<span class="sub">${esc(m.sha256)}</span></td></tr>`).join('')}</tbody></table></div>`,'technical'):'';
  const gallery=stepCards?`<div class="screenshot-gallery"><h4>按步骤查看截图</h4><p class="muted">左侧为执行前，右侧为步骤结束后的页面；截图不代替实际断言结果。</p>${stepCards}</div>`:'';
  return fold(`截图、录像与附件 <span class="muted">附件记录 ${media.length} 项，已携带并嵌入 ${openable} 项 · 截图 ${images.length} 张（已携带 ${images.filter(imageUrl).length}）· 录像 ${videos.length} 段（已携带 ${videos.filter(videoUrl).length}）</span>`,gallery+otherHtml+videosHtml+filesHtml+inventory||'<p class="muted">无本次可用媒体，不使用其他记录素材。</p>','media');
}


function entryHtml(e,index,r,group) {
  const status=statusOf(e,r), hasRun=e.run_id!==null&&e.run_id!==undefined&&e.run_id!=='', env=(hasRun||r.scope==='native_task')?environmentFor(e,group):e.environment||{};
  const environmentLabel=hasRun?'本次运行环境':r.scope==='native_task'?'任务配置环境（未取得正式运行）':'环境记录（未关联运行）';
  const technical={case_id:e.case_id,run_id:e.run_id,batch_id:e.batch_id||r.batch_id,previous_run_id:e.previous_run_id||null,content_sha256:e.content_sha256,bundle_sha256:e.bundle_sha256,service_identity:e.service_identity||null,failure_category:e.failure_category||null,fidelity_review:e.fidelity_review||null};
  return `<article class="case"><details id="case-${index}" class="case-detail"${attention(e,r)||r.entries.length===1?' open':''}><summary><span class="case-summary">${badge(status)}<span><strong>${esc(e.external_id)} · ${esc(e.title)}</strong><span class="sub">${esc(label(e.case_type||e.content?.case_type))} · 用例 v${esc(e.case_version)} · ${esc(environmentName(env))} · ${esc(e.software_version||env.software_version||'软件版本未记录')}</span></span><span class="detail-hint detail-hint-closed">查看详情 ＋</span><span class="detail-hint detail-hint-open">收起详情 −</span></span></summary><div class="detail-body">
    <div class="case-verdict"><div>当前结果：<strong>${esc(label(status))}</strong><span class="sub">${unverifiedOriginalResult(e)?'':`原始执行：<b>${esc(label(e.result))}</b> · `}要求核对：${esc(label(e.review?.requirements_status||'未核对'))} · 脚本资格：${esc(label(e.qualification))}</span>${sourceStatusHtml(e)}</div><div>执行证据：${esc(label(e.evidence_status))}</div></div>
    ${e.result === 'FAILED' && e.failure_category === 'MISSING_TEST_DATA' ? '<p class="notice">不通过 · 缺少必需测试数据。查询结果见失败步骤的期望值与实际值。</p>' : ''}
    ${e.blocker ? `<p class="notice">前置阻塞（任务记录，未经独立核验）：${esc(e.blocker.summary || '未记录具体原因')}</p>` : ''}
    ${e.prepared_accounts?.length ? `<p>本条准备的账号：${e.prepared_accounts.map(a=>esc(a.account)+'（'+(a.confirmation==='MANUAL'?'人工确认身份':'系统核验身份')+'）').join('、')}</p>` : ''}
    <p class="muted">${environmentLabel}：${esc(environmentName(env))} · 地址：${esc(environmentUrl(env))}${!hasRun&&r.scope!=='native_task'?' · 未关联运行；缺失的环境保持未记录，不使用当前配置补充':''}</p>
    ${attention(e,r)?`<p class="notice">${esc(noteFor(e,r))}</p>`:''}${e.review?.finding?`<p class="notice">要求核对说明：${esc(e.review.finding)}</p>`:''}
    <div class="context-grid"><div><h4>前置条件</h4><p>${esc(caseContentText(e.content?.preconditions))}</p></div><div><h4>测试数据</h4><p>${esc(caseContentText(e.content?.test_data))}</p></div></div>
    ${e.manual_checks?.length?`<h4>人工观察记录（现场人员填写）</h4><p>浏览器录像只证明软件操作；实物反馈由人员判断。</p><table><thead><tr><th>步骤</th><th>阶段 / 结论</th><th>预期 / 实际观察</th><th>确认人 / 时间</th></tr></thead><tbody>${e.manual_checks.map(c=>`<tr><td>${esc(c.order)}</td><td>${c.phase==='READY'?'操作前准备':'实物反馈'} / ${esc(({READY:'已准备',PASSED:'符合预期',FAILED:'不符合预期',UNABLE:'无法确认',TIMED_OUT:'等待超时',INTERRUPTED:'服务中断',CANCELLED:'取消'})[c.status]||c.status)}</td><td>${esc(c.expected)}<br>${esc(c.actual||'未取得观察')}</td><td>${esc(c.actor||'无人提交')}<br>${esc(time(c.finished_at))}</td></tr>`).join('')}</tbody></table>`:''}
    <h4>步骤与实际结果</h4>${stepsHtml(e)}${e.http_evidence?httpHtml(e.http_evidence):''}${mediaHtml(e,index)}
    ${fold('技术详情与来源记录',`<p>脚本版本：${esc(e.script_version||'历史未编号')} · 候选版本：${esc(e.candidate_version||'未记录')}</p><p>开始：${esc(time(e.started_at))} · 结束：${esc(time(e.finished_at))} · 复测次数：${esc(e.retest_count??'未记录')}</p><h4>原始错误</h4><pre>${esc(e.error?json(e.error):'未记录错误；实际值以步骤及本次证据为准，不从预期推测')}</pre><h4>环境与角色依据</h4><pre>${esc(json(env))}</pre><h4>原始步骤、页面观测与断言</h4><pre>${esc(json(e.steps||[]))}</pre><h4>固定身份</h4><pre>${esc(json(technical))}</pre>`,'technical')}
    <a href="#case-index" class="back-link">返回用例清单 ↑</a>
  </div></details></article>`;
}
const css=`
html .case-detail .detail-hint:after,html .case-detail[open] .detail-hint:after{content:none}
html .case-detail .detail-hint-open{display:none}
html .case-detail[open] .detail-hint-closed{display:none}
html .case-detail[open] .detail-hint-open{display:inline}
@media(max-width:760px){html .case-detail .detail-hint,html .case-detail[open] .detail-hint-open{display:none}}
.screenshot-gallery>h4{margin-top:12px}.shot-step{border:1px solid var(--line);border-radius:9px;padding:16px;margin:16px 0;background:#fafcfd}.shot-step-heading{display:flex;align-items:center;gap:12px;margin-bottom:6px}.shot-step-heading h5{font-size:15px;margin:0}.shot-action{font-size:14px;margin-bottom:14px}.shot-pair,.other-shots{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px}.shot-card{margin:0;min-width:0;background:white;border:1px solid var(--line);border-radius:7px;overflow:hidden}.shot-card figcaption{font-weight:600;font-size:13px;padding:10px 12px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;border-bottom:1px solid var(--line)}.shot-card figcaption span{color:var(--teal);font-size:12px;font-weight:400}.shot-preview{display:block;cursor:zoom-in;width:100%;border:0;padding:10px;background:#edf2f5;border-radius:0}.shot-preview img{width:100%;height:200px;object-fit:contain;display:block}.shot-preview:hover{background:#e2eeeb}.shot-preview:focus-visible,.shot-close:focus-visible{outline:3px solid #007fbc;outline-offset:-3px}.shot-card.missing p{padding:22px 12px;color:var(--muted);font-size:13px;min-height:100px}.other-shots{margin:12px 0}.recording video{width:100%;max-height:600px;background:#101e27;display:block;margin:12px auto;object-fit:contain}.recordings .recording{padding:0 12px;background:#f5f8fa;border-radius:6px;margin:8px 0}.shot-viewer{position:fixed;inset:0;margin:auto;width:min(1500px,96vw);max-width:96vw;height:94vh;max-height:94vh;padding:0;border:1px solid #c3d1db;border-radius:10px;background:#fff;color:var(--ink);box-shadow:0 15px 80px #0006;overflow:hidden}.shot-viewer:popover-open{display:flex;flex-direction:column}.shot-viewer::backdrop{background:#101e27b8}.shot-viewer header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 20px;border-bottom:1px solid var(--line);flex-shrink:0}.shot-viewer header p{font-size:12px;color:var(--muted)}.shot-close{font:inherit;cursor:pointer;border:1px solid var(--line);border-radius:6px;padding:8px 14px;background:#f4f7f9;white-space:nowrap}.shot-close span{font-size:12px;color:var(--muted);margin-left:8px}.shot-original{min-height:0;overflow:auto;flex:1;background:#e6edf1;text-align:center;padding:16px}.shot-original img{display:block;max-width:100%;height:auto;margin:0 auto}.shot-viewer footer{display:flex;align-items:center;gap:16px;padding:12px 20px;border-top:1px solid var(--line);flex-shrink:0}.shot-viewer footer span{font-size:12px;color:var(--muted);overflow-wrap:anywhere}
@media(max-width:760px){.shot-pair,.other-shots{grid-template-columns:1fr}.shot-step{padding:12px}.shot-preview img{height:180px}.shot-viewer header{padding:10px}.shot-viewer header strong{font-size:14px}.shot-viewer footer{padding:10px}.shot-viewer footer span{display:none}.shot-original{padding:6px}}
@media print{.shot-viewer{display:none!important}}


:root{color-scheme:light;--ink:#183243;--muted:#5e7080;--line:#dce5eb;--teal:#087e70;--bg:#f3f6f8}
*{box-sizing:border-box}html{scroll-padding-top:80px}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.7 "Segoe UI","Microsoft YaHei",sans-serif}main{max-width:1240px;margin:32px auto;padding:0 28px 48px}
a{color:#066e63;text-underline-offset:3px}a:hover{text-decoration-thickness:2px}a:focus-visible,summary:focus-visible{outline:3px solid #007fbc;outline-offset:4px}h1,h2,h3,h4,p{margin:0}h1{font-size:30px;line-height:1.4;margin:12px 0 18px;overflow-wrap:anywhere}h2{font-size:21px}h4{font-size:15px;margin:0 0 8px}p{white-space:pre-wrap;overflow-wrap:anywhere}pre{font:13px/1.6 Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f6f8;padding:16px;border-radius:8px;max-height:440px;overflow:auto}
.cover{background:white;border:1px solid var(--line);border-top:5px solid var(--teal);border-radius:12px;padding:28px 32px}.eyebrow{color:var(--teal);font-weight:700;font-size:13px;letter-spacing:2px}.meta{display:flex;gap:12px 28px;flex-wrap:wrap;color:var(--muted);font-size:14px}.metrics{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin:24px 0 16px}.metric{background:#f5f8fa;border:1px solid var(--line);border-radius:9px;padding:14px 18px}.metric span{display:block;color:var(--muted);font-size:13px}.metric strong{font-size:30px;font-weight:650;line-height:1.4}.metric.good strong{color:#08705c}.metric.bad strong{color:#b13838}.metric.warn strong{color:#986218}.count-detail{font-size:13px;color:var(--muted)}.notice{border-left:3px solid #d8a14c;background:#fff9ed;border-radius:0 6px 6px 0;padding:12px 16px;margin-top:16px;font-size:14px}.scope-note{color:var(--muted);font-size:13px;margin-top:10px}.muted,.sub{color:var(--muted);font-size:13px}.sub{display:block;margin-top:4px}
.report-nav{position:sticky;top:0;z-index:2;display:flex;gap:8px;padding:10px 0;background:var(--bg);border-bottom:1px solid var(--line);margin:14px 0 24px}.report-nav a{padding:8px 14px;border-radius:7px;text-decoration:none;font-size:14px;font-weight:600}.report-nav a:hover{background:#e3efed}.panel{background:white;border:1px solid var(--line);border-radius:10px;margin:20px 0;padding:24px}.section-heading{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:18px}.section-heading p{color:var(--muted);font-size:13px}
.table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;table-layout:fixed}th{text-align:left;background:#f2f6f8;color:#506879;font-size:13px;font-weight:600;padding:12px 14px}td{padding:14px;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere;white-space:pre-wrap}td a{font-weight:600}.index-table th:first-child{width:30%}.index-table th:nth-child(2){width:13%}.index-table th:nth-child(3){width:23%}.index-table th:last-child{width:34%}.case-id{display:block;font-size:12px;color:var(--muted);font-weight:500}
.badge{display:inline-block;border-radius:5px;padding:3px 9px;font-size:12px;font-weight:650;white-space:nowrap;background:#edf2f5;color:#526677}.badge.good{background:#e5f4ee;color:#09644f}.badge.bad{background:#fdecec;color:#ab2929}.badge.warn{background:#fff3dd;color:#865915}.badge.info{background:#eaf1fd;color:#2f5c99}.issue-list{list-style:none;padding:0;margin:0}.issue-list li{display:grid;grid-template-columns:minmax(180px,1fr) auto 2fr;gap:18px;padding:14px 0;border-bottom:1px solid var(--line)}.issue-list li:last-child{border:0}.issue-list p{font-size:14px}.empty{background:#f0f7f4;padding:16px;border-radius:8px;color:#226451}
.case{border:1px solid var(--line);border-radius:9px;margin:12px 0;overflow:clip;background:white}.case-detail>summary{list-style:none;padding:18px 20px}.case-detail>summary::-webkit-details-marker{display:none}.case-summary{display:flex;align-items:center;gap:14px}.case-summary>span:nth-child(2){flex:1;min-width:0}.case-summary strong{font-size:16px;overflow-wrap:anywhere}.detail-hint{font-size:12px;color:var(--teal);white-space:nowrap}.detail-hint:after{content:" ＋"}.case-detail[open] .detail-hint:after{content:" −"}summary{cursor:pointer;font-weight:600;padding:12px 0;overflow-wrap:anywhere}summary .muted{font-weight:400;margin-left:8px}details+details{border-top:1px solid var(--line)}.detail-body{padding:8px 0 16px}.case-detail>.detail-body{padding:0 22px 22px}.case-detail[open]>summary{border-bottom:1px solid var(--line);margin-bottom:16px}.case-verdict{display:flex;justify-content:space-between;gap:20px;font-size:14px}.context-grid{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin:20px 0}.context-grid>div{background:#f5f8fa;padding:16px;border-radius:7px}.context-grid p{font-size:14px}
.steps{font-size:14px}.steps th:first-child{width:7%}.steps th:nth-child(2){width:28%}.steps th:nth-child(3){width:32%}.steps th:nth-child(4){width:33%}.steps tr.bad td:last-child{background:#fff1f1;color:#9b2828}.technical{font-size:13px;color:var(--muted)}.technical h4{color:var(--ink)}.attachment{border-top:1px solid var(--line);padding:16px 0}.attachment img,.attachment video{display:block;max-width:100%;max-height:620px;object-fit:contain;margin:14px auto;background:#101e27;border-radius:6px}.button{display:inline-block;padding:7px 14px;border:1px solid var(--line);border-radius:6px;text-decoration:none;font-size:13px}.back-link{display:inline-block;margin-top:12px;font-size:13px}.scope-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px}.scope-card{border:1px solid var(--line);border-radius:7px;padding:18px}.scope-card p{font-size:13px;margin:6px 0}.scope-card h3{font-size:16px;overflow-wrap:anywhere}.footer{color:var(--muted);font-size:12px;margin-top:28px;overflow-wrap:anywhere}:target{scroll-margin-top:80px;outline:2px solid #087e70;outline-offset:3px}
@media(max-width:760px){main{padding:0 14px 28px;margin:16px auto}.cover,.panel{padding:20px 16px}h1{font-size:24px}.metrics{grid-template-columns:repeat(3,1fr);gap:8px}.metric{padding:10px}.metric strong{font-size:26px}.report-nav{gap:0;flex-wrap:wrap}.report-nav a{padding:8px;font-size:13px}.section-heading,.case-verdict{display:block}.index-table{min-width:720px}.issue-list li{grid-template-columns:1fr auto;gap:8px}.issue-list p{grid-column:1/-1}.context-grid{grid-template-columns:1fr}.case-summary{align-items:flex-start;flex-wrap:wrap}.detail-hint{display:none}.case-detail>.detail-body{padding:0 14px 18px}.steps thead{display:none}.steps tr,.steps td{display:block;width:100%}.steps tr{border-bottom:2px solid var(--line);padding:10px 0}.steps td{border:0;padding:7px}.steps td:before{content:attr(data-label);display:block;font-size:12px;color:var(--muted)}}
@media print{body{background:white;font-size:10pt}main{max-width:none;padding:0;margin:0}.cover,.panel,.case{box-shadow:none;border-radius:0}.cover{padding:16px}.panel{padding:14px 0;border:0}.report-nav,.back-link,.detail-hint,.media,.technical{display:none!important}.metrics{gap:6px;margin:12px 0}.metric{padding:8px}.metric strong{font-size:22px}h1{font-size:23px}h2{font-size:17px}.case-detail::details-content{content-visibility:visible!important;display:block!important}.case-detail>.detail-body{display:block!important}.case-detail>summary{padding:12px 0}.case-detail>.detail-body{padding:0 10px 12px}.context-grid{gap:10px;margin:10px 0}tr,img,.metric,.scope-card{break-inside:avoid}h2,h3,h4,summary{break-after:avoid}.table-wrap{overflow:visible}thead{display:table-header-group}pre{max-height:none}.badge{border:1px solid currentColor}a{color:inherit;text-decoration:none}.notice{margin-top:10px}.footer{margin-top:14px}}
`;
export function renderReport(r) {
  const entries=r.entries||[], c=r.counts||{}, groups=r.groups||[];
  const indexed=entries.map((e,i)=>({e,i,g:groups.find(g=>g.group_key===e.group_key)}));
  const issues=indexed.filter(({e})=>attention(e,r));
  const ordered=[...indexed].sort((a,b)=>Number(attention(b.e,r))-Number(attention(a.e,r)));
  const unit=r.scope==='batch'?'批次条目':r.scope==='native_task'?'用例条目':r.scope==='run'?'本次运行':r.group_key==='all'?'用例×范围条目':'当前用例';
  const metric=(name,n,cls='')=>`<div class="metric ${cls}"><span>${name}</span><strong>${esc(n??0)}</strong></div>`;
  const summary=`${unit} ${c.requested??0} · 已执行 ${c.executed??0} · 通过 ${c.passed??0} · 失败 ${c.failed??0} · 未执行 ${c.not_run??0}`;
  const extra=[['running','执行中'],['incomplete','证据不完整'],['blocked','阻塞'],['cancelled','取消'],['interrupted','中断']].filter(([k])=>c[k]).map(([k,n])=>`${n} ${c[k]}`).join(' · ');
  const pending=entries.filter(e=>!e.review?.requirements_status||e.review.requirements_status==='PENDING').length;
  const scopeCards=groups.length?groups.map((g,i)=>`<div class="scope-card"><h3>范围 ${i+1} · ${esc(environmentName(g.scope))}</h3><p>地址：${esc(environmentUrl(g.scope))}</p><p>角色：${esc(g.scope?.role||'未记录')} · 软件版本：${esc(g.scope?.software_version||'未记录')}</p><p>本组 ${esc(g.counts?.requested)} 条 · 通过 ${esc(g.counts?.passed)} · 失败 ${esc(g.counts?.failed)} · 未执行 ${esc(g.counts?.not_run)}</p>${!g.scope?.configuration_sha256?'<p class="muted">配置版本未记录，无法证明历史记录使用同一配置。</p>':''}${fold('范围身份与完整统计',`<pre>${esc(json({group_key:g.group_key,scope:g.scope,counts:g.counts}))}</pre>`,'technical')}</div>`).join(''):'<p class="muted">环境依据保存在各用例的技术详情中。</p>';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src data:; base-uri 'none'"><title>${esc(r.project.name)} · ${r.scope==='project_latest'?'全项目最新测试结果':'测试报告'}</title><style>${css}</style></head><body><main id="overview">
<header class="cover"><div class="eyebrow">测试执行报告</div><h1>${esc(r.project.name)}</h1><div class="meta"><span>范围：${scopeName(r)}</span><span>生成：${esc(time(r.created_at))}</span></div><div class="metrics">${metric(unit,c.requested)}${metric('已执行',c.executed)}${metric('执行通过',c.passed,'good')}${metric('执行未通过',c.failed,c.failed?'bad':'')}${metric('未执行',c.not_run,c.not_run?'warn':'')}</div><p class="count-detail">${esc(summary)}${extra?` · ${esc(extra)}`:''}</p><p class="scope-note">${scopeNote(r)}${r.scope==='batch'?' 未开始的阻塞、取消项计入未执行；超时、执行异常或执行后取消计入执行未通过。':''}${c.incomplete?' 证据不完整可能与执行失败重叠，不参与加总。':''}</p><p class="notice">执行结果与业务验收分别核对。正文确认请在用例页核对；要求核对及人工首审需查项目相关记录，报告仅展示已有信息，其他事项按实际情况线下核对，未登记或未核对都不表示通过。本报告不提供这些核对入口。${pending?`本报告有 ${pending} 条要求尚未核对。`:'要求核对状态见各用例。'}后续复测不会改变这份固定报告。</p></header>
<nav class="report-nav" aria-label="报告目录"><a href="#overview">结果概览</a><a href="#attention">需关注项 ${issues.length}</a><a href="#case-index">用例清单</a><a href="#cases">步骤与证据</a><a href="#scopes">测试范围</a></nav>
<section class="panel" id="attention"><div class="section-heading"><h2>需关注项</h2><p>优先查看失败、未执行与证据缺失</p></div>${issues.length?`<ul class="issue-list">${issues.map(({e,i})=>`<li><a href="#case-${i}"><span class="case-id">${esc(e.external_id)}</span>${esc(e.title)}</a><div>${badge(statusOf(e,r))}</div><p>${esc(noteFor(e,r))}</p></li>`).join('')}</ul>`:'<p class="empty">本报告未发现执行失败、未执行或证据不完整的条目；要求核对状态请看用例清单。</p>'}</section>
<section class="panel" id="case-index"><div class="section-heading"><h2>用例清单</h2><p>点击名称定位详情；需关注的用例排在前面</p></div><div class="table-wrap"><table class="index-table"><thead><tr><th>测试用例</th><th>执行结果</th><th>范围 / 要求核对</th><th>本次说明</th></tr></thead><tbody>${ordered.map(({e,i,g})=>`<tr><td><a href="#case-${i}"><span class="case-id">${esc(e.external_id)} · v${esc(e.case_version)} · ${esc(label(e.case_type||e.content?.case_type))}</span>${esc(e.title)}</a></td><td>${badge(statusOf(e,r))}${statusOf(e,r)!==e.result&&!unverifiedOriginalResult(e)?`<span class="sub">原始执行：${esc(label(e.result))}</span>`:''}${sourceStatusHtml(e)}</td><td>${g?`范围 ${groups.indexOf(g)+1}`:esc(e.software_version||'软件版本未记录')}<span class="sub">要求核对：${esc(label(e.review?.requirements_status||'未核对'))}</span></td><td>${esc(noteFor(e,r))}</td></tr>`).join('')||'<tr><td colspan="4">此范围没有用例</td></tr>'}</tbody></table></div></section>
<section id="cases"><div class="section-heading"><h2>步骤与证据</h2><p>点击用例标题可展开或收起详情</p></div>${ordered.map(({e,i,g})=>entryHtml(e,i,r,g)).join('')}</section>
<section class="panel" id="scopes"><div class="section-heading"><h2>测试范围</h2><p>各范围保留自己的环境、角色与版本</p></div><div class="scope-cards">${scopeCards}</div></section>
<footer class="footer"><p>固定快照 · ${esc(r.report_id)} · 选取截止 ${esc(time(r.cutoff_at||r.created_at))}</p><p>已携带的截图、录像和附件可离线查看；未携带项在用例证据中列明。运行通过不等于产品验收通过。</p>${fold('报告生成服务身份',`<pre>${esc(json({report_service_identity:r.report_service_identity||null,scope:r.scope,group_key:r.group_key,batch_id:r.batch_id,run_id:r.run_id,counts:r.counts}))}</pre>`,'technical')}</footer>
</main></body></html>`;
}

