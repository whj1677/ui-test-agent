import { describeError, isErrorCode } from './error-messages.js';
import {loadNativeConsole,nativeConsoleModel,nativeRecordsHtml,bindNativeConsole} from './native-console-view.js';
import { executionSteps, displayFailureStep } from './execution-media.js';
import { esc, stateLabel, batchReasons, bindTableRows } from './workflow.js';

const abnormal = row => row.kind !== 'passed' && !['QUEUED', 'RUNNING'].includes(row.state);
const backendRun = run => run?.runner_kind === 'HTTP_JSON' || run?.selection?.kind === 'HTTP_JSON' || run?.schema === 'workbench/backend-run-v1';
export function executionIndexMeta(run, projectId) {
  if (!backendRun(run)) return {
    source: `${run.source_external_id} · v${run.source_case_version}`,
    origin: run.origin === 'EXPLICIT_CANDIDATE_TRIAL' ? '本次显式试跑' : run.origin === 'DEVELOPMENT_SELF_TEST' ? '开发自测' : '首次独立验证',
    taskHref: `#/history?task_id=${encodeURIComponent(run.source_build_task_id)}`,
    taskLabel: '查看任务',
    batchHref: null,
  };
  const planVersion = run.script_version ?? run.candidate_version;
  const caseVersion = run.executed_case_version ?? run.case_version;
  const planId = run.source_build_task_id;
  const caseId = run.executed_case_id ?? run.case_id;
  const source = `HTTP 计划${planVersion == null ? '' : ` P${planVersion}`} · 用例${caseVersion == null ? '版本未记录' : ` v${caseVersion}`}`;
  const planHref = typeof planId === 'string' && planId.startsWith('plan-') && typeof caseId === 'string' && caseId && Number.isSafeInteger(caseVersion)
    ? `#/projects/${encodeURIComponent(projectId)}/cases/${encodeURIComponent(caseId)}?version=${caseVersion}&tab=scripts&plan_id=${encodeURIComponent(planId)}` : null;
  return {
    source,
    origin: run.batch_id ? '批次技术执行' : '后端计划技术执行',
    taskHref: planHref,
    taskLabel: '查看 HTTP 计划',
    batchHref: run.batch_id ? `#/projects/${encodeURIComponent(projectId)}/batches?batch_id=${encodeURIComponent(run.batch_id)}` : null,
  };
}
const failedStatuses = ['FAILED', 'TIMEDOUT', 'TIMED_OUT', 'ERROR'];
const failureCategories = {
  SCRIPT_ERROR: '脚本实现问题', ENVIRONMENT_BLOCKED: '环境阻塞',
  BUSINESS_DIFFERENCE: '疑似产品差异', NEEDS_ANALYSIS: '待分析', NO_FAILURE: '无失败',
};
export function failureFeedbackForRun(run) {
  const feedback = run?.failure_feedback;
  const identity = feedback?.identity;
  if (feedback?.schema !== 'workbench/failure-feedback-v1' || !identity ||
      identity.run_id !== run.run_id || identity.project_id !== run.project_id ||
      identity.case_id !== run.executed_case_id || identity.case_version !== run.executed_case_version ||
      identity.source_task_id !== run.source_build_task_id ||
      String(identity.candidate_version) !== String(run.candidate_version) ||
      identity.bundle_sha256 !== run.bundle_sha256 ||
      identity.environment_id !== (run.environment_id || run.selection?.environment_id) ||
      !Object.hasOwn(failureCategories, feedback.classification?.category)) return null;
  return feedback;
}
export function failureCategoryForRun(run) {
  const category = failureFeedbackForRun(run)?.classification.category;
  return category === 'NO_FAILURE' && failedStatuses.includes(run?.status) ? 'NEEDS_ANALYSIS' : category || 'NEEDS_ANALYSIS';
}
export function failureFeedbackHtml(run) {
  const feedback = failureFeedbackForRun(run);
  const category = failureCategoryForRun(run);
  const steps = Array.isArray(feedback?.steps) ? feedback.steps : [];
  const failed = steps.filter(step => step && (step.status === 'FAILED' || step.execution_status === 'FAILED')).slice(0, 3);
  const next = feedback?.classification?.next_action;
  return `<div class="execution-feedback-summary"><strong>系统分类：${esc(failureCategories[category])}</strong>${failed.map(step=>`<small>步骤 ${esc(step.order ?? step.step_id ?? '未编号')} · 原预期：${esc(visibleValue(step.expected))} · 可信实际：${esc(step.actual_recorded === true && hasRecordedActual(step) ? recordedValue(step.actual) : '未采集')}</small>`).join('')}${run?.run_id?`<small>证据：原运行 ${esc(run.run_id)} 的步骤记录与媒体；先核对记录身份。</small>`:''}${next ? `<small>下一步：${esc(brief(next, 180))}</small>` : '<small>下一步：核对原运行证据；原因未确认前不要改变业务预期。</small>'}</div>`;
}
const valueText = value => value != null && typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
const brief = (value, limit = 110) => {
  const text = valueText(value).replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
};
const hasRecordedActual = record => Boolean(record && record.actual_present !== false &&
  record.actual_recorded !== false && !record.value_unavailable_reason &&
  Object.hasOwn(record, 'actual') && record.actual !== undefined);
const recordedValue = value => value === null ? 'null' : value === '' ? '""（空字符串）' : brief(value);
const visibleValue = value => value == null ? '未单独采集' : recordedValue(value);
const visibleActual = row => row.actual_recorded !== true
  ? row.actual_exists === true ? '字段存在，实际值未记录' : '未记录'
  : row.actual_exists === false ? '字段不存在'
  : recordedValue(row.actual);
const rowId = (batchId, item, run) => `${batchId || 'history'}:${item?.case_id || run?.executed_case_id}:${item?.case_version || run?.executed_case_version}:${run?.run_id || 'no-run'}`;
const runBelongsToItem = (run, item, batch, projectId) => Boolean(run &&
  run.project_id === projectId && run.batch_id === batch.batch_id &&
  run.executed_case_id === item.case_id && run.executed_case_version === item.case_version && item.selection &&
  run.source_build_task_id === item.selection.source_task_id && run.candidate_version === item.selection.candidate_version &&
  Boolean(item.selection.bundle_sha256) && run.bundle_sha256 === item.selection.bundle_sha256);

function resultDetails(run) {
  if (!run) return { failureStep: null, expected: null, actual: null };
  if (backendRun(run)) {
    const evidence = run.http_evidence || run;
    const requests = [
      ...(evidence.setup || []).map(request => ({ request, phase: 'setup', step: null })),
      ...(evidence.steps || []).flatMap(step => (step.requests || []).map(request => ({ request, phase: 'step', step }))),
      ...(evidence.cleanup || []).map(request => ({ request, phase: 'cleanup', step: null })),
    ];
    const first = requests.find(({ request }) => failedStatuses.includes(request.status) || request.status === 'CANCELLED' || request.assertions?.some(assertion => assertion.status === 'FAILED'));
    if (!first) return { failureStep: null, expected: null, actual: run.technical_error?.code || null, actualRecorded: false, actualTechnical: Boolean(run.technical_error?.code) };
    const { request, phase, step } = first;
    const assertion = request.assertions?.find(item => item.status === 'FAILED');
    const path = request.request?.path || request.request?.url || null;
    let groupPath = path;
    if (groupPath) {
      try { const url = new URL(groupPath); groupPath = url.pathname + url.search; } catch { /* Stored relative paths remain relative. */ }
      if (run.namespace_id) groupPath = groupPath.split(encodeURIComponent(run.namespace_id)).join('{{runId}}');
    }
    const hasActual = Boolean(assertion && (hasRecordedActual(assertion) ||
      assertion.actual_exists === false && !Object.hasOwn(assertion, 'actual') &&
      assertion.actual_recorded !== false && assertion.actual_present !== false &&
      !assertion.value_unavailable_reason));
    const fallbackActual = request.response?.status == null ? null : `HTTP ${request.response.status}`;
    const technicalActual = assertion ? null : request.error?.code || null;
    return {
      failureStep: phase === 'step' ? `CASE_STEP_${step.order}` : phase === 'setup' ? 'HTTP_SETUP' : 'HTTP_CLEANUP',
      expected: assertion && Object.hasOwn(assertion, 'expected') ? assertion.expected : step?.expected ?? null,
      actual: assertion ? hasActual ? assertion.actual : null : fallbackActual ?? technicalActual,
      actualExists: assertion && Object.hasOwn(assertion, 'actual_exists') ? assertion.actual_exists : null,
      actualRecorded: assertion ? hasActual : fallbackActual !== null,
      actualTechnical: !assertion && fallbackActual === null && technicalActual !== null,
      requestId: request.request_id || null, requestMethod: request.request?.method || null, requestPath: path, requestGroupPath: groupPath,
      requestPhase: phase, requestErrorCode: request.error?.code || null, assertionTarget: assertion?.target || null, assertionPointer: assertion?.pointer ?? null,
    };
  }
  const steps = executionSteps(run);
  const marker = displayFailureStep(run);
  const failed = steps.find(step => step.execution_status === 'FAILED') ||
    steps.find(step => marker && (step.step_id === marker || `CASE_STEP_${step.order}` === marker));
  const actualSource = ['PLAYWRIGHT_MATCHER_RESULT', 'PLAYWRIGHT_SOFT_MATCHER_ARGUMENTS'].includes(failed?.value_source) &&
    hasRecordedActual(failed) ? failed : null;
  return {
    failureStep: marker || failed?.step_id || null,
    expected: failed?.expected ?? run.frozen_case_content?.steps?.find(step => `CASE_STEP_${step.order}` === marker)?.expected ?? null,
    actual: actualSource ? actualSource.actual : null,
    actualExists: null,
    actualRecorded: Boolean(actualSource),
  };
}

function makeRow(project, item, run, batch = null) {
  const details = resultDetails(run);
  const caseId = item?.case_id || run?.executed_case_id;
  const version = item?.case_version ?? run?.executed_case_version;
  const knownCase = project.cases.find(entry => entry.case_id === caseId);
  const title = item?.title || knownCase?.versions?.find(entry => entry.version === version)?.content?.title || run?.frozen_case_content?.title || '标题未取得';
  const state = item?.state || run?.execution_status || 'UNKNOWN';
  const status = item?.result || run?.status || null;
  const runMissing = Boolean(item?.run_id && !run);
  const isBackend = backendRun(run) || item?.selection?.kind === 'HTTP_JSON';
  const reason = runMissing ? 'RUN_RECORD_NOT_AVAILABLE' : item?.reason || run?.technical_error?.code || null;
  const kind = runMissing ? 'evidence' : state === 'BLOCKED' ? 'blocked' : (state === 'CANCELLED' || status === 'CANCELLED') ? 'cancelled' : ['NOT_RUN', 'QUEUED'].includes(state) ? 'not-run'
    : run?.evidence_status === 'INCOMPLETE' ? 'evidence'
    : failedStatuses.includes(status) ? 'failed' : status === 'PASSED' ? 'passed' : 'other';
  const identity = item?.selection || (isBackend ? run?.selection : null) || null;
  return {
    id: rowId(batch?.batch_id, item, run), project_id: project.project_id, batch_id: batch?.batch_id || run?.batch_id || null,
    case_id: caseId, case_version: version, external_id: item?.external_id || run?.executed_external_id || knownCase?.external_id || caseId,
    title, state, status, kind, reason, run_id: run?.run_id || item?.run_id || null,
    record_available: Boolean(run),
    source_task_id: identity?.source_task_id || run?.source_build_task_id || null,
    candidate_version: identity?.candidate_version ?? run?.candidate_version ?? null,
    bundle_sha256: identity?.bundle_sha256 || run?.bundle_sha256 || null,
    candidate_sha256: run?.candidate_sha256 || null,
    selection: identity, script_version: item?.script_version || run?.script_version || null,
    software_version: batch?.software_version || run?.software_version || null,
    origin: run?.origin || null, failure_step: details.failureStep, expected: details.expected, actual: details.actual,
    actual_exists: details.actualExists, actual_recorded: details.actualRecorded,
    actual_technical: details.actualTechnical === true,
    runner_kind: isBackend ? 'HTTP_JSON' : run?.runner_kind || null,
    model_calls: Number.isSafeInteger(run?.model_calls) && run.model_calls >= 0 ? run.model_calls : null,
    request_attempts: Number.isSafeInteger(run?.requests_sent) && run.requests_sent >= 0 ? run.requests_sent : null,
    failure_request_id: details.requestId || null, failure_request_method: details.requestMethod || null, failure_request_path: details.requestPath || null,
    failure_group_path: details.requestGroupPath || null, failure_phase: details.requestPhase || null,
    assertion_target: details.assertionTarget || null, assertion_pointer: details.assertionPointer ?? null,
    error_type: run?.error?.type || null, error_message: run?.error?.message || null,
    technical_error_code: run?.technical_error?.code || details.requestErrorCode || null, evidence_status: run?.evidence_status || null,
    failure_category: run && failedStatuses.includes(status) ? failureCategoryForRun(run) : null,
    failure_feedback: run && failedStatuses.includes(status) ? failureFeedbackForRun(run) : null,
    eligible_to_rerun: Boolean(batch && item?.selection && !runMissing && item?.state !== 'RUNNING' && item?.state !== 'QUEUED'),
    eligible_to_revise: Boolean((isBackend ? identity?.kind === 'HTTP_JSON' && identity.source_task_id === run?.source_build_task_id && identity.bundle_sha256 === run?.bundle_sha256 : batch && item?.selection) && run?.run_id && run.finished_at &&
      (run.execution_status === 'FINISHED' || run.execution_status == null) && failedStatuses.includes(status)),
  };
}

export function symptomFor(row) {
  if (!abnormal(row)) return null;
  if (row.failure_category === 'ENVIRONMENT_BLOCKED') return { key: 'classification:ENVIRONMENT_BLOCKED', label: '环境阻塞：先恢复共用环境，再复跑原脚本' };
  if (row.failure_category === 'BUSINESS_DIFFERENCE') return { key: 'classification:BUSINESS_DIFFERENCE', label: '疑似产品差异：保留失败，核对原预期与实际结果' };
  if (row.failure_category === 'SCRIPT_ERROR') return { key: 'classification:SCRIPT_ERROR', label: '脚本实现问题：核对原运行后反馈修订' };
  if (row.kind === 'blocked') return { key: `blocked:${row.reason || 'unknown'}`, label: `阻塞：${row.reason ? batchReasons[row.reason] || describeError(row.reason) : '原因未登记'}` };
  if (row.kind === 'not-run') return { key: `not-run:${row.reason || row.state}`, label: `${row.state === 'QUEUED' ? '排队中' : '未执行'}：${row.reason ? batchReasons[row.reason] || describeError(row.reason) : stateLabel(row.state)}` };
  if (row.kind === 'cancelled') return { key: `cancelled:${row.failure_phase || 'unknown'}:${row.failure_group_path || 'unknown'}`, label: `已取消：${row.failure_request_method ? `${row.failure_request_method} ${row.failure_group_path || ''}` : '请核对已发生的请求与清理证据'}` };
  if (row.runner_kind === 'HTTP_JSON' && row.kind === 'failed' && row.failure_request_id) {
    const context = `${row.failure_request_method || ''} ${row.failure_group_path || row.failure_request_id}`.trim();
    const observed = brief(row.technical_error_code ? describeError(row.technical_error_code) : visibleActual(row), 100);
    const target = row.assertion_target === 'status' ? 'HTTP 状态' : row.assertion_pointer || '';
    return { key: `http:${row.failure_phase}:${row.failure_step}:${context}:${target}:${valueText(row.expected)}:${row.actual_exists}:${row.actual_recorded}:${valueText(row.actual)}:${row.technical_error_code || ''}`,
      label: `HTTP ${row.failure_phase === 'cleanup' ? '清理失败' : row.failure_phase === 'setup' ? '初始化失败' : '请求失败'}：${context}${target ? ` · ${target}` : ''}${observed ? ` · ${observed}` : ''}` };
  }
  if (row.technical_error_code) return { key: `technical:${row.technical_error_code}`, label: `技术错误：${describeError(row.technical_error_code)}` };
  if (row.kind === 'evidence') return { key: `evidence:${row.reason || row.evidence_status}`, label: row.reason === 'RUN_RECORD_NOT_AVAILABLE' ? '批次所指运行记录未取得或身份不匹配' : '执行证据不完整' };
  if (row.kind === 'failed') {
    const observed = brief(row.error_message || row.actual || '', 160);
    const key = `failure:${row.failure_step || 'unknown'}:${row.error_type || 'unknown'}:${observed || 'unobserved'}`;
    return { key, label: observed ? `同一步骤 / 报错：${isErrorCode(observed) ? describeError(observed) : brief(observed, 80)}` : `执行失败：${row.failure_step || '失败步骤未取得'}` };
  }
  return { key: `other:${row.state}:${row.status}`, label: `其他状态：${stateLabel(row.state)} / ${stateLabel(row.status || 'UNKNOWN')}` };
}

export function buildExecutionListModel({ project, records = [], batches = [], query = new URLSearchParams() }) {
  const params = query instanceof URLSearchParams ? query : new URLSearchParams(query);
  const ownBatches = batches.filter(batch => batch.project_id === project.project_id && batch.state !== 'PREVIEW')
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const ownRecords = records.filter(run => run.project_id === project.project_id);
  const history = params.get('view') === 'history';
  const requestedId = params.get('batch_id');
  const batch = history ? null : requestedId ? ownBatches.find(entry => entry.batch_id === requestedId) || null : ownBatches[0] || null;
  const invalidBatch = Boolean(requestedId && !history && !batch);
  const byId = new Map(ownRecords.map(run => [run.run_id, run]));
  const rows = invalidBatch ? [] : batch ? batch.items.map(item => {
    const match = item.run_id && byId.get(item.run_id);
    return makeRow(project, item, runBelongsToItem(match, item, batch, project.project_id) ? match : null, batch);
  }) : ownRecords.map(run => makeRow(project, null, run));
  const totals = { requested: rows.length, passed: 0, failed: 0, blocked: 0, evidence: 0, notRun: 0, cancelled: 0, other: 0 };
  for (const row of rows) {
    if (row.kind === 'passed') totals.passed++;
    else if (row.kind === 'failed') totals.failed++;
    else if (row.kind === 'blocked') totals.blocked++;
    else if (row.kind === 'evidence') totals.evidence++;
    else if (row.kind === 'not-run') totals.notRun++;
    else if (row.kind === 'cancelled') totals.cancelled++;
    else totals.other++;
  }
  return { project_id: project.project_id, history: history || !batch && !invalidBatch, invalidBatch, batch, batches: ownBatches, rows, totals };
}

export function filterExecutionRows(rows, { search = '', status = 'all', issue = 'all' } = {}) {
  const term = String(search).trim().toLocaleLowerCase();
  return rows.filter(row => {
    if (status !== 'all' && row.kind !== status) return false;
    if (issue === 'abnormal' && !abnormal(row)) return false;
    if (issue === 'with-actual' && row.actual_recorded !== true) return false;
    return !term || [row.external_id, row.title, row.failure_step, row.expected, visibleActual(row), row.reason, row.failure_request_id, row.failure_request_path, row.technical_error_code]
      .some(value => valueText(value).toLocaleLowerCase().includes(term));
  });
}

export function groupExecutionSymptoms(rows) {
  const groups = new Map();
  for (const row of rows) {
    const symptom = symptomFor(row);
    if (!symptom) continue;
    if (!groups.has(symptom.key)) groups.set(symptom.key, { ...symptom, rows: [] });
    groups.get(symptom.key).rows.push(row);
  }
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length || a.label.localeCompare(b.label, 'zh-CN'));
}

const baseFor = projectId => `#/projects/${encodeURIComponent(projectId)}`;
const detailLink = (row, projectId) => `${baseFor(projectId)}/execution-records?run_id=${encodeURIComponent(row.run_id)}`;
export const executionRowStatusLabel = row => row.status==='INCOMPLETE'?'未完成 · 人工未确认': row.kind === 'passed' ? '通过' : row.kind === 'failed' ? (['TIMEDOUT', 'TIMED_OUT'].includes(row.status) ? '执行超时（失败）' : row.status === 'ERROR' ? '执行异常（失败）' : '失败')
  : row.kind === 'blocked' ? '阻塞' : row.kind === 'evidence' ? '证据不完整'
  : row.kind === 'cancelled' ? '已取消'
  : row.kind === 'not-run' ? (row.state === 'QUEUED' ? '排队中' : '未执行') : stateLabel(row.status || row.state);

export function executionRowSummaryHtml(row) {
  const request = row.failure_request_id ? `<small>${esc(row.failure_request_method || '请求')} ${esc(row.failure_request_path || '路径未采集')}</small><small>请求 ${esc(row.failure_request_id)}${row.assertion_target ? ` · ${esc(row.assertion_target === 'status' ? 'HTTP 状态' : row.assertion_pointer || 'JSON 根对象')}` : ''}</small>` : '';
  const failure = ['failed', 'evidence', 'cancelled'].includes(row.kind);
  const category = row.failure_category ? `<small><strong>系统分类：${esc(failureCategories[row.failure_category])}</strong></small>${row.failure_feedback?.classification?.next_action ? `<small>建议：${esc(brief(row.failure_feedback.classification.next_action, 160))}</small>` : ''}` : '';
  const evidence = row.run_id && row.record_available ? `<small><a data-nav href="${detailLink(row,row.project_id)}">核对原运行与媒体证据</a></small>` : '';
  const rawError = row.error_message || row.technical_error_code;
  const technical = rawError ? `<details><summary>技术报错</summary><pre>${esc(brief(rawError, 1600))}</pre></details>` : '';
  const observation = row.actual_technical
    ? `<small>请求错误：${esc(describeError(row.actual))}</small>`
    : `<small>可信实际：${esc(visibleActual(row))}</small>`;
  return `${category}${row.failure_step ? `<strong>${esc(row.failure_step)}</strong>` : ''}${request}${failure ? `<small>原预期：${esc(visibleValue(row.expected))}</small>${observation}${evidence}${technical}` : technical || '<small>—</small>'}`;
}

export function executionRowActivityHtml(row) {
  if (row.runner_kind !== 'HTTP_JSON') return '';
  return `<small>模型调用 ${row.model_calls === null ? '未记录' : esc(row.model_calls)} · HTTP 请求尝试 ${row.request_attempts === null ? '未记录' : esc(row.request_attempts)}</small>${row.kind === 'cancelled' ? '<small>取消不代表请求从未发生；请核对清理结果。</small>' : ''}`;
}

export function executionRevisionAvailability(rows) {
  const backend = rows.some(row => row.runner_kind === 'HTTP_JSON' || row.selection?.kind === 'HTTP_JSON');
  if (backend && rows.some(row => row.runner_kind !== 'HTTP_JSON' && row.selection?.kind !== 'HTTP_JSON')) return { enabled: false, reason: '请分别选择前端或后端失败记录，保留各自的执行身份。' };
  if (!backend && rows.some(row => !row.batch_id || row.origin === 'DEVELOPMENT_SELF_TEST')) return { enabled: false, reason: '跨历史记录或开发自测请先进入原运行核对来源；这里仅受理当前批次的正式 UI 失败反馈。' };
  if (rows.length && new Set(rows.map(row => row.case_id)).size !== rows.length) return { enabled: false, reason: '同一用例不能同时选择多条运行。' };
  if (rows.some(row => !row.eligible_to_revise)) return { enabled: false, reason: '仅已结束且有精确脚本或HTTP计划身份的失败运行可在此绑定反馈。' };
  return { enabled: rows.length > 0, reason: '' };
}

export function executionArtifactLabel(row) {
  const backend = row.runner_kind === 'HTTP_JSON';
  if (row.script_version) return `${backend ? '计划 P' : '脚本 S'}${row.script_version}`;
  if (row.candidate_version) return `${backend ? '计划 P' : '候选 v'}${row.candidate_version}`;
  return backend ? '计划版本未取得' : '脚本版本未取得';
}

// Refresh is explicit so a reader can choose when results change. Never apply
// a delayed response after navigation or over an open feedback draft.
export function createExecutionRefresh({ read, apply, isCurrent, isEditing, status }) {
  let pending = false;
  return async () => {
    if (pending || !isCurrent()) return;
    if (isEditing()) { status('请先完成或取消当前反馈，再刷新结果；已输入内容会保留。'); return; }
    pending = true;
    status('正在刷新结果…');
    try {
      const data = await read();
      if (!isCurrent()) return;
      if (isEditing()) { status('刷新期间打开了反馈，请先完成或取消反馈；当前结果和输入已保留。'); return; }
      if (data[2]?.load_error) throw Error('native results unavailable');
      const removed = apply(data);
      status(removed ? `结果已刷新；${removed} 条已选记录发生变化，请重新核对选择。` : '结果已刷新；此页不会自动更新。');
    } catch {
      if (isCurrent()) status('刷新失败，仍显示上次读取的结果；请检查连接后重试。');
    } finally { pending = false; }
  };
}

export function executionRefreshScope(query, model) {
  const scope = new URLSearchParams(query);
  if (!scope.has('view') && !scope.has('batch_id')) {
    if (model.batch) scope.set('batch_id', model.batch.batch_id);
    else scope.set('view', 'history');
  }
  return scope;
}

// Keep the draft bound to its original selection until the user finishes it.
export function createExecutionFeedbackLock(body, scope) {
  let previous = null;
  return editing => {
    if (editing && !previous) {
      const controls = [...body.querySelectorAll('#execution-search, #execution-status, #execution-issue, [data-select-row], [data-select-group], #execution-clear, #execution-rerun, #execution-revise'), scope].filter(Boolean);
      previous = controls.map(control => [control, control.disabled]);
      for (const [control] of previous) control.disabled = true;
    } else if (!editing && previous) {
      for (const [control, disabled] of previous) control.disabled = disabled;
      previous = null;
    }
  };
}

export function hasExecutionFeedbackDraft(doc = document) {
  const form = doc.querySelector('#execution-revision-form');
  return Boolean(form && !form.hidden && form.querySelector('#execution-feedback')?.value.trim());
}

export async function renderExecutionList({ project, query, showPage, go, api, signal: routeSignal, onRerun, onRevise }) {
  const expectedHash = location.hash;
  const validPage = () => !routeSignal?.aborted && location.hash === expectedHash && location.hash.startsWith(`${baseFor(project.project_id)}/execution-list`);
  const id = encodeURIComponent(project.project_id);
  showPage(`<div class="page-heading"><h1>${esc(project.name)} · 执行结果</h1></div><p role="status">正在读取执行记录…</p>`);
  const readResults = () => {
    const signal = AbortSignal.any([routeSignal, AbortSignal.timeout(20000)].filter(Boolean));
    return Promise.all([
      api(`/api/case-library/projects/${id}/execution-records`, { signal }),
      api(`/api/case-library/projects/${id}/batches`, { signal }),
      loadNativeConsole(project,api,{ signal }),
    ]);
  };
  let [{ records }, { batches }, nativeData] = await readResults();
  if (!validPage()) return;
  let model = buildExecutionListModel({ project, records, batches, query });
  // A refresh must not silently jump from the batch the user is viewing to a
  // newer batch, even when the original URL used the default scope.
  const refreshQuery = executionRefreshScope(query, model);
  const legacyVisible = () => Boolean(query.get('batch_id') || model.rows.length || !nativeData.records?.length);
  const selected = new Set();
  const filter = { search: '', status: 'all', issue: 'all' };
  const root = baseFor(project.project_id);
  const batchOptions = model.batches.map(batch => `<option value="${esc(batch.batch_id)}" ${model.batch?.batch_id === batch.batch_id ? 'selected' : ''}>${esc(batch.created_at)} · ${esc(batch.software_version || '软件版本未提供')} · ${batch.items.length} 条</option>`).join('');
  showPage(`<section class="execution-list" data-project-id="${esc(project.project_id)}">
    <div class="page-heading"><div><p class="eyebrow">项目执行</p><h1>${esc(project.name)} · 执行结果</h1><p>逐条查看当前范围的结果和失败摘要；相同现象仅供筛查，根因仍需核对。</p></div></div>
    <div class="execution-refresh"><button type="button" id="execution-refresh">刷新结果</button><span id="execution-refresh-status" role="status">此页不会自动更新；运行结束后请点击刷新结果。</span></div>
    <div id="execution-native-records">${!query.get('batch_id')?nativeRecordsHtml(project,nativeConsoleModel(project,nativeData),{selectedRunId:query.get('native_run')}):''}</div>
    <section class="execution-other-results" ${legacyVisible()?'':'hidden'}>${nativeData.records?.length?'<h2>其他运行记录</h2><p class="muted">本节统计常规运行入口保存的记录；DSH 自测结果单独列示。</p>':''}<div class="execution-list-scope"><label>结果范围<select id="execution-scope"><option value="history" ${model.history ? 'selected' : ''}>跨批次历史（各次运行独立）</option>${batchOptions}</select></label><span id="execution-scope-description">${model.invalidBatch ? '指定批次不存在或不属于当前项目；没有替换其他批次。' : model.batch ? `当前批次 ${esc(model.batch.batch_id)} · ${esc(model.batch.software_version || '软件版本未提供')}（用户标签）` : '跨批次历史，不能汇总为一次回归'}</span></div>
    <p class="muted">选择同类失败记录后提交反馈，系统冻结原用例版本、脚本或HTTP计划及实际失败证据。后端可批量载入反馈待办，再逐条审阅并明确启动DSH修订；前端保留当前批次修订流程。开发自测先进入原记录核对。原运行和业务预期保持。</p>
    <div id="execution-list-body"></div></section></section>`);
  bindNativeConsole();
  const host = document.querySelector('.execution-list');
  if (!host || !validPage()) return;
  host.querySelector('#execution-scope').addEventListener('change', event => {
    if (!validPage()) return;
    const value = event.target.value;
    go(value === 'history' ? `${root}/execution-list?view=history` : `${root}/execution-list?batch_id=${encodeURIComponent(value)}`);
  });
  const body = host.querySelector('#execution-list-body');
  let page = 1, visible = [], groups = [], revisionRows = [];
  const pageSize = 25;
  const selectable = () => Boolean(model.batch && !model.invalidBatch);
  const chosenRows = () => visible.filter(row => selected.has(row.id));
  const rerunnable = rows => rows.length > 0 && new Set(rows.map(row => row.case_id)).size === rows.length && rows.every(row => row.eligible_to_rerun);
  const metrics = () => `<div class="execution-list-metrics" aria-label="当前范围统计"><span>请求 / 记录 <strong>${model.totals.requested}</strong></span><span>通过 <strong>${model.totals.passed}</strong></span><span>失败 <strong>${model.totals.failed}</strong></span><span>阻塞 <strong>${model.totals.blocked}</strong></span><span>证据不完整 <strong>${model.totals.evidence}</strong></span><span>未执行（含排队） <strong>${model.totals.notRun}</strong></span><span>已取消 <strong>${model.totals.cancelled}</strong></span><span>其他 <strong>${model.totals.other}</strong></span></div>`;
  body.innerHTML = `<div id="execution-metrics">${metrics()}</div>
    <div class="execution-list-filters"><label>搜索<input id="execution-search" value="${esc(filter.search)}" placeholder="用例、请求路径、失败步骤、预期或实际"></label><label>状态<select id="execution-status"><option value="all">全部状态</option>${[['passed','通过'],['failed','失败'],['blocked','阻塞'],['evidence','证据不完整'],['not-run','未执行 / 排队中'],['cancelled','已取消'],['other','其他']].map(([value,label])=>`<option value="${value}" ${filter.status===value?'selected':''}>${label}</option>`).join('')}</select></label><label>异常筛选<select id="execution-issue"><option value="all">全部</option><option value="abnormal" ${filter.issue==='abnormal'?'selected':''}>只看需处理（异常与未执行）</option><option value="with-actual" ${filter.issue==='with-actual'?'selected':''}>有实际值</option></select></label><span id="execution-visible"></span></div>
    <p id="execution-invalid" role="alert" hidden>请选择本项目其他批次或切换跨批次历史。</p>
    <div id="execution-groups"></div>
    <div class="execution-list-table-wrap"><table><thead><tr><th id="execution-select-heading">选择</th><th>用例 / 版本</th><th>本次结果</th><th>失败摘要</th><th>原始记录</th></tr></thead><tbody></tbody></table><p class="execution-list-empty" hidden>当前范围和筛选下没有记录。</p></div>
    <div class="pagination"><span id="execution-page" role="status"></span><div><button type="button" class="button small" id="execution-prev">上一页</button><button type="button" class="button small" id="execution-next">下一页</button></div></div>
    <div class="execution-list-actions"><span id="execution-chosen"></span><button type="button" id="execution-rerun">复跑选中记录</button><button type="button" id="execution-revise">反馈问题并修订</button><span id="execution-reason" role="status"></span><button type="button" id="execution-clear">清空选择</button></div>
    <div id="execution-revision-form" hidden><div class="execution-feedback-summary" role="status"></div><label>实际观察（用户补充）<textarea id="execution-feedback" rows="4" placeholder="只补充你实际观察到的现象；系统已绑定原运行与版本，不修改原用例预期"></textarea></label><label><input type="checkbox" id="execution-revision-ack">我已核对原运行证据；原用例动作和预期保持不变。</label><button type="button" id="execution-revision-submit" disabled>带反馈进入修订确认</button><button type="button" id="execution-revision-cancel">取消反馈</button></div>`;
  const find = selector => body.querySelector(selector);
  const form = find('#execution-revision-form'), feedback = find('#execution-feedback'), ack = find('#execution-revision-ack');
  const tbody = find('tbody'), updateRows = bindTableRows(tbody);
  const pageCount = () => Math.max(1, Math.ceil(visible.length / pageSize));
  const updatePagination = () => {
    find('#execution-prev').disabled = !form.hidden || page <= 1;
    find('#execution-next').disabled = !form.hidden || page >= pageCount();
    find('#execution-page').textContent = `第 ${page} / ${pageCount()} 页`;
  };
  const updateSelection = () => {
    const chosen = chosenRows();
    const duplicateCases = new Set(chosen.map(row => row.case_id)).size !== chosen.length;
    const revision = executionRevisionAvailability(chosen);
    find('#execution-chosen').textContent = `已选 ${chosen.length} 条${duplicateCases?'；同一用例重复，请只保留一次':''}`;
    find('#execution-rerun').disabled = !rerunnable(chosen);
    find('#execution-revise').disabled = !revision.enabled;
    find('#execution-reason').textContent = revision.reason || '';
    find('#execution-clear').disabled = !chosen.length;
  };
  const syncChecks = () => {
    for (const box of tbody.querySelectorAll('[data-select-row]')) box.checked = selected.has(box.dataset.selectRow);
  };
  const rowHtml = row => `<tr data-row-id="${esc(row.id)}">${selectable()?`<td><input type="checkbox" data-select-row="${esc(row.id)}" aria-label="选择 ${esc(row.external_id)} v${row.case_version}"></td>`:''}<td><strong>${esc(row.external_id)}</strong> v${esc(row.case_version)}<small>${esc(row.title)}</small><small>${esc(executionArtifactLabel(row))} · ${row.software_version?esc(row.software_version):'软件版本未提供'}</small></td><td><span class="execution-list-badge ${esc(row.kind)}">${esc(executionRowStatusLabel(row))}</span><small>${esc(row.reason ? batchReasons[row.reason] || describeError(row.reason) : '')}</small></td><td>${executionRowSummaryHtml(row)}</td><td>${row.record_available?`<a data-nav href="${detailLink(row,project.project_id)}">查看详情</a>`:row.run_id?'记录未取得或身份不匹配':'无运行记录'}${executionRowActivityHtml(row)}<details><summary>身份</summary><code>run ${esc(row.run_id || '无')}<br>candidate ${esc(row.candidate_sha256 || row.bundle_sha256 || '无')}<br>build ${esc(row.source_task_id || '无')}</code></details></td></tr>`;
  function renderPage() {
    page = Math.min(page, pageCount());
    const start = (page - 1) * pageSize;
    updateRows(visible.slice(start, start + pageSize).map(row => [row.id, rowHtml(row)]));
    syncChecks();
    updatePagination();
  }
  function renderRows() {
    if (!validPage() || !body.isConnected) return;
    visible = filterExecutionRows(model.rows, filter);
    const visibleIds = new Set(visible.map(row => row.id));
    for (const id of selected) if (!visibleIds.has(id)) selected.delete(id);
    groups = groupExecutionSymptoms(visible);
    find('#execution-visible').textContent = `当前显示 ${visible.length} / ${model.rows.length} 条`;
    find('#execution-groups').innerHTML = groups.length ? `<section class="execution-symptoms"><h2>相同现象 · 待核对</h2><p>按已记录的状态或报错归组，不判定共同根因，也不自动修改用例预期。</p>${groups.map((group,index)=>`<div class="execution-symptom"><span>${esc(group.label)} · ${group.rows.length} 条</span>${selectable()?`<button type="button" data-select-group="${index}">选择本组当前显示的 ${group.rows.length} 条</button>`:''}</div>`).join('')}</section>` : '';
    find('#execution-invalid').hidden = !model.invalidBatch;
    find('.execution-list-empty').hidden = Boolean(visible.length);
    find('#execution-select-heading').hidden = !selectable();
    find('.execution-list-actions').hidden = !selectable();
    renderPage();
    updateSelection();
  }
  for (const [name,event] of [['search','input'],['status','change'],['issue','change']]) {
    find('#execution-'+name).addEventListener(event, e => {
      filter[name] = e.target.value;
      selected.clear(); page = 1; renderRows();
    });
  }
  tbody.addEventListener('change', event => {
    const {selectRow} = event.target.dataset;
    if (!form.hidden || selectRow === undefined) return;
    event.target.checked ? selected.add(selectRow) : selected.delete(selectRow);
    updateSelection();
  });
  find('#execution-groups').addEventListener('click', event => {
    const button = event.target.closest('[data-select-group]');
    if (!button) return;
    for (const row of groups[Number(button.dataset.selectGroup)].rows) selected.add(row.id);
    syncChecks(); updateSelection();
  });
  find('#execution-clear').addEventListener('click', () => { selected.clear(); syncChecks(); updateSelection(); });
  find('#execution-prev').addEventListener('click', () => { if (form.hidden && page > 1) {page--; renderPage();} });
  find('#execution-next').addEventListener('click', () => { if (form.hidden && page < pageCount()) {page++; renderPage();} });
  find('#execution-rerun').addEventListener('click', () => {
    const chosen = chosenRows();
    if (validPage() && rerunnable(chosen)) onRerun(chosen);
  });
  const lockControls = createExecutionFeedbackLock(body, host.querySelector('#execution-scope'));
  const lockFeedback = editing => { lockControls(editing); updatePagination(); };
  find('#execution-revise').addEventListener('click', () => {
    const chosen = chosenRows();
    if (!validPage() || !executionRevisionAvailability(chosen).enabled) return;
    revisionRows = chosen;
    feedback.value = ''; ack.checked = false; find('#execution-revision-submit').disabled = true;
    feedback.maxLength = chosen.some(row => row.runner_kind === 'HTTP_JSON') ? 3000 : 6000;
    find('.execution-feedback-summary').innerHTML = `<strong>系统已绑定 ${chosen.length} 条原运行</strong><small>填写反馈期间暂不能更改结果范围、筛选或选择；完成或取消反馈后可继续操作。</small>${chosen.map(row=>`<small>${esc(row.external_id)} v${esc(row.case_version)} · ${esc(executionArtifactLabel(row))} · ${esc(row.run_id)} · ${esc(failureCategories[row.failure_category] || '待分析')}</small>`).join('')}${chosen.some(row=>row.failure_category==='ENVIRONMENT_BLOCKED')?'<small>存在共用环境阻塞：先恢复环境并复跑；无需仅因环境失败改脚本。</small>':''}${chosen.some(row=>row.failure_category==='BUSINESS_DIFFERENCE')?'<small>疑似产品差异保留原失败，请核对业务预期与实际结果。</small>':''}`;
    form.hidden = false; lockFeedback(true); feedback.focus();
  });
  form.querySelector('#execution-revision-cancel').addEventListener('click', () => { form.hidden = true; lockFeedback(false); host.querySelector('#execution-refresh-status').textContent = '已取消反馈，现在可以筛选、更改选择或刷新结果。'; body.querySelector('#execution-revise')?.focus(); });
  const updateFeedback = () => { find('#execution-revision-submit').disabled = !feedback.value.trim() || !ack.checked; };
  feedback.addEventListener('input', updateFeedback);
  ack.addEventListener('change', updateFeedback);
  find('#execution-revision-submit').addEventListener('click', () => {
    if (!form.hidden && feedback.value.trim() && ack.checked && validPage()) onRevise(revisionRows, feedback.value.trim());
  });
  renderRows();
  const nativeHost = host.querySelector('#execution-native-records');
  const refreshStatus = host.querySelector('#execution-refresh-status');
  const refreshButton = host.querySelector('#execution-refresh');
  const editing = () => {
    const form = body.querySelector('#execution-revision-form');
    return Boolean(form && !form.hidden);
  };
  const refresh = createExecutionRefresh({
    read: readResults,
    isCurrent: () => validPage() && host.isConnected,
    isEditing: editing,
    status: text => { refreshStatus.textContent = text; },
    apply: ([recordData, batchData, nativeResult]) => {
      const oldSelected = selected.size;
      const nextModel = buildExecutionListModel({ project, records: recordData.records, batches: batchData.batches, query: refreshQuery });
      const nextNativeHtml = !query.get('batch_id') ? nativeRecordsHtml(project, nativeConsoleModel(project, nativeResult), { selectedRunId: query.get('native_run') }) : '';
      records = recordData.records; batches = batchData.batches; nativeData = nativeResult; model = nextModel;
      nativeHost.innerHTML = nextNativeHtml;
      bindNativeConsole(nativeHost);
      host.querySelector('.execution-other-results').hidden = !legacyVisible();
      const scope = host.querySelector('#execution-scope');
      scope.innerHTML = `<option value="history" ${model.history ? 'selected' : ''}>跨批次历史（各次运行独立）</option>${model.batches.map(batch => `<option value="${esc(batch.batch_id)}" ${model.batch?.batch_id === batch.batch_id ? 'selected' : ''}>${esc(batch.created_at)} · ${esc(batch.software_version || '软件版本未提供')} · ${batch.items.length} 条</option>`).join('')}`;
      host.querySelector('#execution-scope-description').textContent = model.invalidBatch ? '指定批次不存在或不属于当前项目；没有替换其他批次。' : model.batch ? `当前批次 ${model.batch.batch_id} · ${model.batch.software_version || '软件版本未提供'}（用户标签）` : '跨批次历史，不能汇总为一次回归';
      find('#execution-metrics').innerHTML = metrics();
      renderRows();
      return oldSelected - selected.size;
    },
  });
  refreshButton.addEventListener('click', () => void refresh());
}
