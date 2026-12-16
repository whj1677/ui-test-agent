import { errorCode, renderErrorBox } from './error-messages.js';
import { api } from './api.js';
import { esc, bindModalFocus } from './workflow.js';
import { finalExpectedHtml, stripLeadingStepNumber } from './case-content-view.js';

export function codegateCaseBadge(caseId, script = false) {
  return `<span class="cg-case" data-cg-case="${esc(caseId)}" ${script ? 'data-cg-script' : ''} hidden></span>`;
}

export function pendingReviewItems(project, ids = null) {
  const selected = ids ? new Set(ids) : null;
  return (project.cases || []).flatMap(item => {
    const version = item.versions.find(row => row.version === item.current_version);
    if (!version || version.content.status === 'CONFIRMED' || selected && !selected.has(item.case_id)) return [];
    const content = version.content;
    const issue = content.requirements_origin ? '请先在用例助手核对设计草案' :
      !['UI','BACKEND'].includes(content.case_type) ? '用例类型未分类，请先编辑' :
      !content.external_id?.trim() || !content.title?.trim() || !content.steps?.length ||
      content.steps.some((step, index) => step.order !== index + 1 || !step.action?.trim() || !step.expected?.trim()) ? '步骤或预期不完整，请先编辑补充' : '';
    return [{ ...item, content, case_version: version.version, content_sha256: version.content_sha256, issue }];
  });
}

const errors = {
  CASE_PROJECT_REVISION_CONFLICT: '项目已在其他页面修改。本次没有确认任何用例，请关闭后刷新再核对。',
  CASE_CONTENT_REVIEW_CONFLICT: '用例版本已变化。本次没有确认任何用例，请关闭后刷新再核对。',
  CASE_CONTENT_REVIEW_INCOMPLETE: '有用例的步骤或预期不完整，请先补充。',
  CASE_DESIGN_REVIEW_REQUIRED: '设计草案需先在用例助手中核对。',
  CASE_CONTENT_ALREADY_CONFIRMED: '有用例已在其他页面确认，请刷新后重新选择。',
  CASE_CONTENT_CONFIRMATION_INVALID: '确认信息不完整，请刷新页面后重新核对。',
  CASE_CONTENT_REVIEWER_REQUIRED: '请填写核对人姓名（不超过 100 字）。',
};

// A request can commit even if the response is lost. Keep its project locked
// for this page lifetime, including after navigating away and back.
const unresolvedProjects = new Set();
const unknownMessage = '确认结果暂时未知，可能已生效。请刷新页面查看用例状态，确认仍待确认后再操作。';

export function isConfirmedReviewResponse(result, project, reviewed, reviewer) {
  if (!result || result.project_id !== project.project_id || result.revision !== project.revision + 1 || !Array.isArray(result.cases)) return false;
  return reviewed.every(item => {
    const matches = result.cases.filter(row => row?.case_id === item.case_id);
    if (matches.length !== 1) return false;
    const row = matches[0];
    if (row.status !== 'CONFIRMED' || row.current_version !== item.case_version + 1 || !Array.isArray(row.versions)) return false;
    const versions = row.versions.filter(version => version?.version === row.current_version);
    return versions.length === 1 && versions[0].content?.status === 'CONFIRMED' &&
      versions[0].source === 'MANUAL_CONFIRMATION' && versions[0].reviewed_by === reviewer;
  });
}

async function boundedApi(path, options, timeoutMs) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      api(path, { ...options, signal: controller.signal }),
      new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(Error('REQUEST_TIMEOUT')); }, timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

export async function openCaseContentReview({ project, ids, onConfirmed, onError = () => {}, isCurrent = () => true, environmentTimeoutMs = 5000, requestTimeoutMs = 30000 }) {
  if (unresolvedProjects.has(project.project_id)) { onError(Error(unknownMessage)); return; }
  const items = pendingReviewItems(project, ids);
  if (!items.length) { onError(Error('当前范围没有待确认用例。')); return; }
  const review = items.filter(item => !item.issue).slice(0, 200), blocked = items.filter(item => item.issue);
  const reviewer = globalThis.localStorage?.getItem('workbench.caseReviewer') || '';
  if (!isCurrent()) return;
  const root = document.querySelector('#modal-root');
  root.innerHTML = `<div class="modal-backdrop"><section class="modal case-review-dialog" role="dialog" aria-modal="true" aria-label="批量核对用例正文"><header><h2>批量核对用例正文</h2><button class="icon-button" data-review-close aria-label="关闭">×</button></header><div class="modal-body"><p>所选 ${items.length} 条 · 可确认 ${review.length} 条${blocked.length ? ` · ${blocked.length} 条需先补充` : ''}。确认后可返回工作台批量生成脚本。</p>${items.length - blocked.length > 200 ? '<p class="notice warning">单次核对前 200 条，其余保持待确认。</p>' : ''}${blocked.map(item => `<p class="notice warning">${esc(item.content.external_id)}：${esc(item.issue)} · <a data-nav href="#/projects/${project.project_id}/cases/${item.case_id}?tab=content">编辑用例</a></p>`).join('')}<div class="case-review-list">${review.map(item => `<details><summary>${esc(item.content.external_id)} · ${esc(item.content.title)} · v${item.case_version}</summary><p><strong>前置条件：</strong>${esc(item.content.preconditions || '无')}</p><p><strong>测试数据：</strong>${esc(item.content.test_data || '无')}</p>${finalExpectedHtml(item.content.steps, item.root_source) || `<ol>${item.content.steps.map(step => `<li><strong>操作：</strong>${esc(stripLeadingStepNumber(step.action, step.order))}<br><strong>预期：</strong>${esc(stripLeadingStepNumber(step.expected, step.order))}</li>`).join('')}</ol>`}</details>`).join('')}</div><label class="field"><span>核对人（必填）</span><input data-review-person maxlength="100" required aria-required="true" aria-describedby="case-review-submit-help" value="${esc(reviewer)}"></label><label class="backend-check"><input type="checkbox" data-review-ack aria-describedby="case-review-submit-help"> 我已核对本次 ${review.length} 条用例的步骤与预期，确认作为测试依据。</label><p class="muted" id="case-review-submit-help" data-review-submit-help role="status" aria-live="polite" aria-atomic="true"></p><p class="muted">确认仅更新内容状态并保留旧版本，不生成脚本、不运行测试。</p><div role="alert" data-review-error></div><button type="button" class="button" data-review-refresh hidden>刷新核对状态</button></div><footer><button class="button" data-review-close>取消</button><button class="button primary" data-review-submit disabled aria-describedby="case-review-submit-help">确认 ${review.length} 条用例</button></footer></section></div>`;
  const dialog = root.firstElementChild, find = selector => dialog.querySelector(selector);
  let sending = false, closed = false, unknown = false, reviewerTouched = false;
  const dispose = (restoreFocus = true) => { closed = true; window.removeEventListener('hashchange', navigated); focus.dispose({ restoreFocus }); dialog.remove(); };
  const navigated = () => dispose(false);
  const close = () => { if (!sending) dispose(); };
  const focus = bindModalFocus(dialog, { onEscape: close, isBusy: () => sending });
  const live = () => !closed && dialog.isConnected && isCurrent();
  window.addEventListener('hashchange', navigated);
  dialog.querySelectorAll('[data-review-close]').forEach(button => button.onclick = close);
  find('[data-review-refresh]').onclick = () => location.reload();
  const valid = () => Boolean(review.length && find('[data-review-person]').value.trim() && find('[data-review-ack]').checked);
  const update = () => {
    const hasReviewer = Boolean(find('[data-review-person]').value.trim());
    const acknowledged = find('[data-review-ack]').checked;
    const submit = find('[data-review-submit]');
    const help = find('[data-review-submit-help]');
    find('[data-review-refresh]').hidden = !unknown;
    submit.disabled = sending || unknown || !valid();
    help.textContent = sending ? '正在确认用例，请稍候。' :
      unknown ? unknownMessage :
      valid() ? `核对人姓名和核对确认均已完成，可以确认 ${review.length} 条用例。` :
      !review.length ? '暂不能确认：当前没有可确认的用例。' :
      `暂不能确认：${[!hasReviewer ? '请输入核对人姓名' : '', !acknowledged ? '请勾选核对确认' : ''].filter(Boolean).join('；')}。`;
  };
  find('[data-review-person]').oninput = () => { reviewerTouched = true; update(); };
  find('[data-review-ack]').onchange = update; update();
  // Open the dialog immediately even if environment settings are unavailable.
  // Never overwrite a name the user started entering while the lookup ran.
  void boundedApi(`/api/case-library/projects/${project.project_id}/environment`, {}, environmentTimeoutMs).then(environment => {
    if (!live() || sending || reviewerTouched || find('[data-review-person]').value) return;
    find('[data-review-person]').value = environment.ui?.operator || '';
    update();
  }).catch(() => {});
  find('[data-review-submit]').onclick = async () => {
    if (sending || unknown || unresolvedProjects.has(project.project_id) || !valid() || !live()) return;
    sending = true; dialog.querySelectorAll('input,button').forEach(control => control.disabled = true); focus.ensureFocus();
    unresolvedProjects.add(project.project_id);
    update();
    let updated, confirmed = false;
    const submittedReviewer = find('[data-review-person]').value.trim();
    globalThis.localStorage?.setItem('workbench.caseReviewer', submittedReviewer);
    try {
      updated = await boundedApi(`/api/case-library/projects/${project.project_id}/cases/confirm-content`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        revision: project.revision, reviewer: submittedReviewer, confirm_content: true,
        items: review.map(({ case_id, case_version, content_sha256 }) => ({ case_id, case_version, content_sha256 })),
      }) }, requestTimeoutMs);
      if (!isConfirmedReviewResponse(updated, project, review, submittedReviewer)) throw Error('CASE_CONTENT_CONFIRMATION_RESPONSE_INVALID');
      confirmed = live();
      if (confirmed) unresolvedProjects.delete(project.project_id);
    } catch (error) {
      const code = errorCode(error);
      // Only these documented validation errors prove no case was changed.
      const rejected = error.status >= 400 && error.status < 500 && Object.hasOwn(errors, code);
      if (rejected) unresolvedProjects.delete(project.project_id);
      else unknown = true;
      if (live()) renderErrorBox(find('[data-review-error]'), error, { message: rejected ? errors[code] : unknownMessage });
    } finally {
      sending = false; if (live()) { dialog.querySelectorAll('input,button').forEach(control => control.disabled = false); update(); focus.ensureFocus(); }
    }
    if (confirmed) { dispose(); if (isCurrent()) await onConfirmed?.(updated); }
  };
}
