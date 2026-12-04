import { describeError, errorDetailsHtml } from './error-messages.js';
import { esc } from './workflow.js';

const categories = {
  MISSING_AUTHORIZED_TEST_DATA: ['缺少测试数据', '在测试环境准备原因中列出的数据和关联关系。'],
  LOGIN_REQUIRED: ['缺少可用账号', '在测试准备区登录所需账号，核对租户和身份。'],
  TEST_DATA_UNVERIFIED: ['测试数据尚未核实', '请核对查询范围、访问权限或用例缺少的具体条件。'],
  TARGET_UNAVAILABLE: ['测试环境不可用', '检查被测系统入口和服务状态。'],
  OTHER_PRECONDITION: ['其他前置条件', '按用例前置条件核对环境。'],
};

export function testBlockersHtml(task, projectId, { detailed = false } = {}) {
  if (!task) return '';
  const drafts = new Map((task.drafts || []).map(row => [row.case_id, row]));
  const groups = new Map();
  const latestRuns = new Map((task.runs || []).filter(r => r.purpose === 'case' && r.counts_for_case).map(r => [r.case_id,r]));
  const dataFailures = (task.items || []).filter(item => {
    const run = latestRuns.get(item.case_id) || item;
    return run.status === 'FAILED' && run.failure_category === 'MISSING_TEST_DATA';
  });
  for (const item of task.items || []) {
    if (item.status !== 'NOT_RUN') continue;
    const draft = item.draft_status ? item : drafts.get(item.case_id);
    if (draft?.draft_status !== 'BLOCKED_PRECONDITION') continue;
    const code = Object.hasOwn(categories, draft.blocker?.code) ? draft.blocker.code : 'OTHER_PRECONDITION';
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push({ ...item, reason: draft.blocker?.summary ? describeError(draft.blocker.summary) : '本条未记录具体原因，请核对用例前置条件。' });
  }
  const base = '#/projects/' + encodeURIComponent(projectId);
  const taskId = task.task_id || task.id;
  const total = [...groups.values()].reduce((count, rows) => count + rows.length, 0);
  const failedHtml = dataFailures.length ? `<section class="test-blockers" aria-label="测试数据缺失"><h2>${dataFailures.length} 条用例不通过 · 缺少必需测试数据</h2><p>查看失败步骤，核对所需数据和本次实际查询结果。</p><div class="actions">${dataFailures.map(item => {
    const runId = latestRuns.get(item.case_id)?.id || item.run_id;
    return `<a data-nav href="${base}/cases/${encodeURIComponent(item.case_id)}?version=${encodeURIComponent(item.case_version)}&amp;tab=results${runId?'&amp;native_run='+encodeURIComponent(runId):''}">${esc(item.external_id || item.case_id)}</a>`;
  }).join(' ')}</div></section>` : '';
  if (!total && task.status !== 'BLOCKED' && !(task.status === 'PARTIAL' && task.error)) return failedHtml;
  const heading = total ? `本次有 ${total} 条用例因前置条件未执行` : task.status === 'PARTIAL' ? '本次测试任务部分完成' : '本次测试任务已阻塞';
  return failedHtml + `<section class="test-blockers" aria-label="测试阻塞原因"><h2>${heading}</h2>
    ${task.error ? `<p>${esc(describeError(task.error, { disk_budget: task.disk_budget }))}</p>${errorDetailsHtml(task.error)}` : !total ? '<p>任务未记录逐条原因，请查看任务详情和诊断。</p>' : ''}
    ${[...groups].map(([code, rows]) => {
      const [label, action] = categories[code];
      return `<div class="test-blocker-group"><h3>${label} · ${rows.length} 条</h3><p>${action}</p>
        ${detailed ? `<ul>${rows.map(row => `<li><a data-nav href="${base}/cases/${encodeURIComponent(row.case_id)}?version=${encodeURIComponent(row.case_version)}">${esc(row.external_id || row.case_id)}</a> · ${esc(row.reason)}</li>`).join('')}</ul>` : `<p><strong>${esc(rows[0].external_id)}</strong> · ${esc(rows[0].reason)}</p>`}</div>`;
    }).join('')}
    ${total ? '<p class="muted">原因来自本次测试任务的观察，尚未独立核验。</p>' : ''}
    ${!detailed && taskId ? `<a class="button" data-nav href="${base}/batches?native_task=${encodeURIComponent(taskId)}">查看全部阻塞原因</a>` : ''}
    ${groups.has('LOGIN_REQUIRED') && detailed ? `<a class="button" data-nav href="${base}/native-dsh">准备测试账号</a>` : ''}</section>`;
}
