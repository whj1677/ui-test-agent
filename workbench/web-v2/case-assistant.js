import {designBadges, designFields} from './case-content-view.js';
import { describeError, errorCode, isErrorCode } from './error-messages.js';
import { getProjectWorkspaceSync, workspacePanel, mountWorkspacePanel } from './workspace-sync.js';
import { caseAssistantApi } from './case-assistant-api.js';
import { requirementsApi as sourceApi } from './requirements-api.js';
import { xlsxCoverageMessages, xlsxErrorMessage } from './xlsx-coverage.js';
import { localDocumentErrorMessage } from './local-document.js';
import { openWorkbenchWindow } from './api.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const rows = value => Array.isArray(value) ? value : [];
const sourceId = source => source.snapshot_id || source.source_id;
const sourceName = source => (source.file_name || source.fileName || sourceId(source)) + (source.reading_method === 'python-local-path' ? ' · 本机 Python 读取' : source.reading_method === 'local-office' ? ` · ${source.reading?.provider === 'wps' ? 'WPS' : 'Word'} 部分读取` : '');

const activeStatus = status => ['RUNNING', 'QUEUED', 'CANCEL_REQUESTED'].includes(status);
const pathFor = projectId => `#/projects/${encodeURIComponent(projectId)}/requirements`;
const issueText = issue => {
  const text = typeof issue === 'string' ? issue : issue?.message || issue?.question || issue?.text || issue?.code || '待补充';
  return isErrorCode(text) ? describeError(text) : text;
};
export function assistantLocalWordPath(text) {
  const value=String(text || '').trim().replace(/^"([^"\r\n]+)"$/,'$1');
  return /^[a-z]:[\\/][^\r\n\0]*\.(docx|xlsx)$/i.test(value) && value.length<=2000 ? value : null;
}

export function activeAssistantConversation(listing, projectId) {
  const capability = listing?.capabilities;
  if (capability?.project_id === projectId && capability.active_turn_id && capability.conversation_id) return capability.conversation_id;
  return rows(listing?.conversations).find(item => item.active_turn_id)?.id || '';
}

export function assistantErrorText(error) {
  const code = errorCode(error);
  return xlsxErrorMessage(code) || ({
    WORKBENCH_UNREACHABLE: '暂时无法连接工作台，输入和已上传资料已保留。请恢复连接后重试。',
    CASE_ASSISTANT_UNAVAILABLE: 'AI 用例助手尚未启用。请先配置模型密钥，等任务结束后正常停止工作台，再运行“启用模型工作台.cmd”。当前可先添加资料，启用后再发送。',
    CASE_ASSISTANT_MODEL_UNAVAILABLE: 'AI 用例助手尚未启用。请先配置模型密钥，再用“启用模型工作台.cmd”启动；已运行时请先正常停止。',
    CASE_ASSISTANT_DSH_UNAVAILABLE: 'AI 用例助手运行环境不完整，请重新运行安装与环境检查，并用“启用模型工作台.cmd”启动。',
    CASE_ASSISTANT_CREDENTIALS_UNAVAILABLE: '模型连接配置尚未完成，请联系工作台管理员。',
    CASE_ASSISTANT_DSH_CONFIG_INVALID: '模型连接配置不可用，请联系工作台管理员检查。',
    CASE_ASSISTANT_DSH_FAILED: '用例助手未能完成本轮生成。请展开“查看原因”了解详情。',
    CASE_ASSISTANT_TIMED_OUT: '本轮处理超时，资料和对话已保留。请缩小测试范围后继续。',
    CASE_ASSISTANT_SOURCE_LIMIT: '所选资料超过本轮处理上限，请分成不同对话处理。',
    CASE_ASSISTANT_SOURCES_INVALID: '请核对所选来源，每次最多发送 20 个。',
    CASE_ASSISTANT_INPUT_LIMIT_EXCEEDED: '对话或资料超过处理上限，请缩小范围，或使用“重置当前工作台”。',
    CASE_ASSISTANT_CONVERSATION_LIMIT: '这段对话已达到处理上限，请使用“重置当前工作台”后重新选取资料。',
    CASE_ASSISTANT_SERVICE_STOPPING: '工作台正在重启或暂停接收任务，请稍后再发送。',
    CASE_ASSISTANT_INTERRUPTED: '工作台重启中断了本轮处理，资料和对话已保留，可以继续。',
    CASE_ASSISTANT_BUSY: '这段对话仍在处理中，请等本轮结束后再补充。',
    CASE_ASSISTANT_TURN_ACTIVE: '这段对话仍在处理中，请等本轮结束后再补充。',
    CASE_ASSISTANT_CONVERSATION_NOT_FOUND: '未找到这段对话。请从历史对话重新选择。',
    CASE_ASSISTANT_OUTPUT_INVALID: 'AI 返回的内容未通过格式检查。请在对话中补充说明并重试。',
    CASE_ASSISTANT_TOOL_JSON_INVALID: '模型返回的用例数据格式仍不正确，本轮未完成。资料、对话和之前已完成的草稿已保留，可缩小范围后继续。',
    CASE_ASSISTANT_EXPORT_EMPTY: '本轮还没有格式合格的用例草稿，请让助手修正格式后再下载。',
    CASE_ASSISTANT_EXPORT_RESPONSE_INVALID: '下载内容不是 Excel 文件，请重试或联系管理员。',
    CASE_ASSISTANT_DRAFT_REVISION_CONFLICT: '这轮草稿已在其他页面更新。请保留当前输入，重新打开对话核对最新内容。',
    CASE_ASSISTANT_DRAFT_TRANSFERRED_CONFLICT: '这条草稿已转入用例库。请在用例库查看和编辑。',
    CASE_ASSISTANT_DRAFT_INVALID: '部分字段超出长度或步骤数量限制，请精简后保存。',
    CASE_ASSISTANT_DRAFT_NOT_READY: '所选用例仍有必填内容待补充，请查看各条用例的检查提示。',
    CASE_ASSISTANT_EXTERNAL_ID_CONFLICT: '所选用例中有编号已存在于当前项目。请修改冲突编号后重试。',
    REQUIREMENT_FILE_TYPE_UNSUPPORTED: '请上传 Word（.docx）、Excel（.xlsx）、Markdown 或 PNG/JPEG 截图。旧版 .xls 请另存为 .xlsx。',
    REQUIREMENT_PYTHON_RUNTIME_MISSING: '本机文档读取组件缺失或无法启动，资料未导入。请联系工作台管理员修复安装后重试。',
    REQUIREMENT_PYTHON_READ_FAILED: '文档读取失败，资料未导入。请重试；仍失败时联系工作台管理员排查。',
    REQUIREMENT_PYTHON_READ_TIMEOUT: '文档读取超时，资料未导入。请重试，或拆分文档后再次上传。',
    REQUIREMENT_PYTHON_READ_CANCELLED: '已取消文档读取，资料未导入。',
    REQUIREMENT_PYTHON_OUTPUT_LIMIT: '文档读取结果超过处理上限，资料未导入。请拆分文档后再次上传。',
    REQUIREMENT_PYTHON_SEMANTIC_MISMATCH: '文档读取结果未通过一致性检查，资料未导入。请联系工作台管理员排查。',
    REQUIREMENT_OFFICE_REQUIRED: '未找到可用的本机 Word/WPS 文字自动化接口。请确认已安装并激活相应软件，且企业允许本机读取。',
    REQUIREMENT_OFFICE_BUSY: '未能创建独立且空闲的 Word/WPS 读取实例，请稍后重试。可导出诊断日志协助排查。',
    REQUIREMENT_OFFICE_SAFE_MODE_UNSUPPORTED: '本机 Word/WPS 无法确认已禁用宏或外链更新，尚未打开资料。请导出诊断日志协助排查。',
    REQUIREMENT_OFFICE_UNSAVED: '这份原件在 WPS 中有未保存修改，请保存后重试，以确保引用内容与原件一致。',
    REQUIREMENT_OFFICE_PERMISSION_DENIED: '本机 Word/WPS 未获准读取这份文档，请确认企业文档权限。原文件未修改。',
    REQUIREMENT_OFFICE_OPEN_FAILED: '旧版文档读取失败。请点击“添加本机 Word/Excel”，重新选择本机原件。',
    REQUIREMENT_OFFICE_PATH_INVALID: '请点击“添加本机 Word/Excel”，在文件选择器中选择本机原件。',
    REQUIREMENT_OFFICE_TIMEOUT: '本机文档读取超时，请检查 Word/WPS 的登录或权限提示后重试。',
    REQUIREMENT_OFFICE_CANCELLED: '已取消本机文档读取，原文件与已有资料保留。',
    REQUIREMENT_OFFICE_EMPTY: 'Word 已打开文件，但没有提取到正文或表格；图片等对象尚未读取。',
    REQUIREMENT_OFFICE_LIMIT: '这份 Word 的可提取内容超过本轮读取上限，请拆分资料。',
    REQUIREMENT_FILE_TOO_LARGE: '资料文件过大，请拆分资料后重新上传。',
    HTTP_404: '当前服务尚未加载 AI 用例助手，请联系管理员更新工作台。',
  })[code] || localDocumentErrorMessage(error);
}

export function assistantFailureReason(turn) {
  const process = turn.execution?.process || {};
  const provider = process.provider_error;
  const reasons = [
    [/^(QUOTA|HTTP_402)$/, '模型账户余额或配额不足，请检查账户额度。'],
    [/^(AUTH|AUTHENTICATION|MISSING_CREDENTIAL|PERMISSION|HTTP_40[13])$/, '模型密钥缺失、无效或权限不足，请检查密钥与授权。'],
    [/^CONTEXT_WINDOW_EXCEEDED$/, '对话和资料超出模型上下文长度，请减少本轮资料。'],
    [/^(RATE_LIMIT|HTTP_429)$/, '模型请求达到频率限制，请稍后重试。'],
    [/^(TRANSPORT|TIMEOUT|HTTP_408|HTTP_504)$/, '模型连接失败或超时，请检查网络后重试。'],
    [/^(SERVER|SERVER_ERROR|HTTP_5\d{2})$/, '模型服务端发生错误，请稍后重试。'],
    [/^(INVALID_REQUEST|HTTP_4\d{2})$/, '模型服务拒绝了本轮请求。'],
    [/^(EMPTY_RESPONSE|MALFORMED_RESPONSE)$/, '模型返回了空响应或格式无效的响应。'],
    [/^ABORTED$/, '模型请求已中止。'],
  ];
  const reason = reasons.find(([pattern]) => pattern.test(provider))?.[1];
  if (reason) return `${reason}（${provider}）`;
  const spawn = process.spawn_error_code;
  if (['ENOENT', 'EACCES', 'EPERM', 'ENAMETOOLONG', 'EPIPE', 'ENOMEM', 'EMFILE'].includes(spawn)) {
    return `原生 DSH 进程启动或通信失败，请检查工作台运行环境。（${spawn}）`;
  }
  const error = turn.error?.code || turn.error?.message || turn.error;
  const code = /^CASE_ASSISTANT_[A-Z0-9_]{1,100}$/.test(error) ? error : 'CASE_ASSISTANT_GENERATION_FAILED';
  const details = [];
  if (process.startup_error_seen === true) details.push('原生 DSH 启动失败');
  if (Number.isInteger(process.exit_code)) details.push(`进程退出码 ${process.exit_code}`);
  const endings = new Map([['completed', '已结束'], ['aborted', '已中止'], ['error', '发生错误'], ['cancelled', '已取消']]);
  if (endings.has(process.turn_end_reason)) details.push(`本轮${endings.get(process.turn_end_reason)}`);
  return [...details, code].join(' · ');
}

export function assistantProgressHtml(turn, now = Date.now()) {
  if (!turn || !activeStatus(turn.status)) return '';
  const stage = ({ PREPARING: '正在整理资料与对话', STARTING: '正在连接用例助手', THINKING: '正在分析资料与业务规则', REPAIRING_FORMAT: '正在修正数据格式，已暂存用例保留', READING: '正在阅读资料', READING_MATERIALS: '正在阅读需求文档', READING_IMAGES: '正在查看原型截图', GENERATING: '正在设计测试用例', CHECKING: '正在检查步骤、预期和文件格式', CHECKING_DRAFT: '正在检查用例草稿', EXPORTING: '正在准备 Excel', CANCELLING: '正在停止本轮处理' })[turn.stage] || '正在阅读资料、整理问题与测试用例';
  const start = Date.parse(turn.created_at || '');
  const seconds = Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 1000)) : null;
  return `<strong>${esc(turn.status === 'CANCEL_REQUESTED' ? '正在停止' : stage)}</strong><p>${seconds === null ? '' : `已用 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒 · `}${turn.progress ? esc(turn.progress) + ' · ' : ''}状态自动更新，离开页面后仍会继续。</p><progress aria-label="AI 正在处理，尚无可计算的完成百分比"></progress><div class="actions"><button class="button small" type="button" data-ca-cancel ${turn.status === 'CANCEL_REQUESTED' ? 'disabled' : ''}>停止本轮</button></div>`;
}

function contentWarningCount(item) {
  const count = item.checks?.content_warning_count;
  return Number.isInteger(count) && count >= 0 ? count : rows(item.checks?.issues).filter(issue => issue?.severity === 'WARNING').length || rows(item.pending_questions).length;
}

function transferable(item) {
  return item.checks?.ready === true && !rows(item.checks.issues).some(issue => issue.code === 'STEP_EXPECTED_UNRESOLVED') && !item.transferred_case_id;
}

function casePreviewHtml(item) {
  return `<dl><dt>模块</dt><dd>${esc(item.module || '未提供')}</dd><dt>前置条件</dt><dd>${esc(item.preconditions || '未提供')}</dd><dt>测试数据</dt><dd>${esc(item.test_data || '未提供')}</dd></dl>
    ${rows(item.steps).map(step => `<div class="ca-step">
      <span class="ca-step-number"><span class="ca-sr-only">步骤 </span>${esc(step.order)}</span>
      <div><strong>操作步骤</strong><p>${esc(step.action)}</p></div>
      <div><strong>预期结果</strong><p>${esc(step.expected || '待补充')}</p></div>
    </div>`).join('')}
    ${rows(item.checks?.issues).length ? `<ul>${item.checks.issues.map(issue => `<li>${issue.step_order ? `步骤 ${esc(issue.step_order)} · ` : ''}${esc(issueText(issue))}</li>`).join('')}</ul>` : ''}`;
}

function caseStepEditor(step, index) {
  return `<fieldset class="ca-step" data-ca-edit-step data-source-order="${Number(step.source_order ?? step.order ?? index + 1)}"><legend>步骤 ${index + 1}</legend>
    <label class="field"><span>操作</span><input name="action" maxlength="3000" value="${esc(step.action)}"></label>
    <label class="field"><span>预期结果</span><input name="expected" maxlength="3000" value="${esc(step.expected)}"></label>
    <button class="button small" type="button" data-ca-remove-step>移除步骤</button></fieldset>`;
}

function caseDraftEditor(item) {
  return `<form data-ca-edit-form>
    <div class="form-grid">
      <label class="field"><span>用例编号</span><input name="external_id" maxlength="200" value="${esc(item.external_id)}"></label>
      <label class="field"><span>标题</span><input name="title" maxlength="500" value="${esc(item.title)}"></label>
      <label class="field"><span>类型</span><select name="case_type"><option value="">选择类型</option><option value="UI" ${item.case_type === 'UI' ? 'selected' : ''}>前端</option><option value="BACKEND" ${item.case_type === 'BACKEND' ? 'selected' : ''}>后端</option></select></label>
      ${designFields(item)}<label class="field"><span>模块</span><input name="module" maxlength="500" value="${esc(item.module)}"></label>
      <label class="field"><span>前置条件</span><textarea name="preconditions" maxlength="5000" rows="2">${esc(item.preconditions)}</textarea></label>
      <label class="field"><span>测试数据</span><textarea name="test_data" maxlength="5000" rows="2">${esc(item.test_data)}</textarea></label>
    </div>
    <div data-ca-edit-steps>${rows(item.steps).map(caseStepEditor).join('')}</div>
    <div class="actions"><button class="button" type="button" data-ca-add-step>添加步骤</button>
    <button class="button primary" type="submit">保存草稿</button><button class="button" type="button" data-ca-cancel-edit>取消编辑</button></div>
    <p class="ca-result-note" data-ca-edit-status role="status"></p>
  </form>`;
}

function caseHtml(item, index, { editable, editing, selected, open, projectId }) {
  const ready = transferable(item);
  const label = item.external_id || item.title || item.case_id;
  const status = item.transferred_deleted ? '已从用例库删除' : item.transferred_case_id ? '已转入' : ready ? '内容待核对' : item.checks?.ready ? '预期待补充' : '格式待修正';
  return `<div class="ca-case">
    ${editable ? `<input type="checkbox" class="checkbox" data-ca-select="${index}" aria-label="选择 ${esc(label)}" ${selected ? 'checked' : ''} ${!ready || editing != null ? 'disabled' : ''}>` : ''}
    <details data-ca-preview="${index}" ${open || editing === index ? 'open' : ''}>
      <summary><strong>${esc(label)} · ${esc(item.title)}</strong><span class="ca-case-badges">${designBadges(item)}<span class="badge">${item.case_type === 'BACKEND' ? '后端' : item.case_type === 'UI' ? '前端' : '未分类'}</span><span class="badge ${ready || item.transferred_case_id ? '' : 'warning'}">${status}</span></span></summary>
      <div class="ca-case-content">
        ${editing === index ? caseDraftEditor(item) : casePreviewHtml(item)}
        ${editable && editing == null && !item.transferred_case_id ? `<button class="button" type="button" data-ca-edit="${index}">编辑</button>` : ''}
        ${item.transferred_case_id && !item.transferred_deleted ? `<a class="button" data-nav href="#/projects/${encodeURIComponent(projectId)}/cases/${encodeURIComponent(item.transferred_case_id)}?tab=content">查看已转入用例</a>` : ''}
        ${item.original && editing !== index ? `<details class="ca-checks" data-ca-detail="original-${index}"><summary>查看原始生成稿</summary><p>${esc(item.original.external_id)} · ${esc(item.original.title)}</p>${casePreviewHtml(item.original)}</details>` : ''}
      </div>
    </details></div>`;
}

export function assistantSourceFilesHtml({ selectedIds = [], files = [], sources = [], conversationSourceIds = [], disabled = false }) {
  const existing = new Map(sources.map(source => [sourceId(source), source]));
  const retained = new Set(conversationSourceIds);
  return selectedIds.map(id => {
    const source = existing.get(id) || { source_id: id }, name = sourceName(source), gaps = xlsxCoverageMessages(source);
    return `<span class="ca-file"><span>${esc(name)}${retained.has(id) ? ' · 已在本对话' : ''}${gaps.length ? `<small>部分读取：${esc(gaps.join(' '))}</small>` : ''}</span><button type="button" data-ca-remove-source="${esc(id)}" aria-label="移除资料 ${esc(name)}" ${disabled ? 'disabled' : ''}>×</button></span>`;
  }).join('') + files.map((file, i) => `<span class="ca-file"><span>${esc(file.name)} · 待上传</span><button type="button" data-ca-remove-file="${i}" aria-label="移除文件 ${esc(file.name)}" ${disabled ? 'disabled' : ''}>×</button></span>`).join('');
}

export function assistantSourcePickerHtml({ sources = [], selectedIds = [], conversationSourceIds = [], disabled = false }) {
  const selected = new Set(selectedIds), retained = new Set(conversationSourceIds);
  return sources.length ? sources.map(source => {
    const id = sourceId(source), inConversation = retained.has(id);
    const gaps = xlsxCoverageMessages(source);
    return `<label class="ca-source-option"><input type="checkbox" data-ca-source="${esc(id)}" ${selected.has(id) ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span>${esc(sourceName(source))}${inConversation ? ' · 已在本对话' : ''}${gaps.length ? `<small>部分读取：${esc(gaps.join(' '))}</small>` : ''}</span></label>`;
  }).join('') : '<p class="muted">还没有已上传资料。</p>';
}

function imageObservationsHtml(turn) {
  const images = rows(turn.image_observations);
  if (!images.length) return '';
  return `<details class="ca-checks" data-ca-detail="images"><summary>查看截图读取情况（${images.length} 张）</summary><p class="ca-result-note">以下是图片中的可见内容，不能代替业务规则。</p>${images.map((image, i) => `<h3>截图 ${i + 1}</h3><ul>${rows(image.observations).map(item => `<li>${esc(typeof item === 'string' ? item : item?.description)}${item?.location ? `（${esc(item.location)}）` : ''}</li>`).join('')}</ul>${rows(image.uncertainties).length ? `<strong>截图无法确认</strong><ul>${image.uncertainties.map(item => `<li>${esc(issueText(item))}</li>`).join('')}</ul>` : ''}`).join('')}</details>`;
}

export function assistantResultContext(conversation, selectedTurnId) {
  const turns = rows(conversation?.turns);
  const index = turns.findIndex(turn => turn.id === selectedTurnId);
  if (index < 0) return { heading: '用例结果', notice: '' };
  const current = turns.at(-1), selected = turns[index];
  const running = activeStatus(current?.status);
  const previousCompleted = turns.filter(turn => turn.status === 'COMPLETED').at(-1);
  const suffix = current.id === selected.id ? '' : running && previousCompleted?.id === selected.id ? '（上一轮已完成）' : '（历史结果）';
  return { heading: `第 ${index + 1} 轮用例${suffix}`, notice: running ? `本轮正在处理，以下为第 ${index + 1} 轮已保存结果。` : '' };
}

export function assistantResultHtml(turn, { heading = '本轮用例', notice = '', turnPicker = '', allowEdit = true, editing = null, selected = new Set(), opened = new Set(), projectId = '' } = {}) {
  if (!turn) return '';
  const cases = rows(turn.cases);
  const ui = cases.filter(item => item.case_type === 'UI' && item.checks?.ready === true).length;
  const backend = cases.filter(item => item.case_type === 'BACKEND' && item.checks?.ready === true).length;
  const issues = rows(turn.checks?.issues);
  const pending = cases.filter(item => item.checks?.ready !== true).length;
  const contentWarnings = cases.filter(item => contentWarningCount(item) > 0).length;
  const failed = ['FAILED', 'INTERRUPTED', 'CANCELLED'].includes(turn.status);
  const terminalNotice = failed ? `<div class="notice warning"><strong>${turn.status === 'CANCELLED' ? '本轮已停止' : turn.status === 'INTERRUPTED' ? '本轮处理已中断' : '本轮未完成'}</strong><p>${esc(turn.status === 'CANCELLED' ? '已保存的对话和资料保留，可以继续补充。' : assistantErrorText(turn.error))}</p>${turn.partial_draft ? `<p>已保留 ${cases.length} 条暂存草稿，可核对后转入。</p>` : ''}${allowEdit && turn.status !== 'CANCELLED' ? '<button class="button" type="button" data-ca-retry-turn>重试本轮</button>' : ''}${turn.error ? `<details><summary>查看原因</summary><p>${esc(assistantFailureReason(turn))}</p></details>` : ''}</div>` : '';
  const imageWarnings = rows(turn.execution?.image_warnings).map(message => `<p class="notice warning">${esc(message)}</p>`).join('');
  if (!cases.length && !issues.length) return turnPicker + terminalNotice + imageWarnings;
  const canExport = turn.status === 'COMPLETED' || turn.partial_draft;
  const editable = allowEdit && canExport;
  const eligible = cases.filter(transferable).length;
  return `<div class="ca-result-header">${turnPicker}
      ${turnPicker ? `<h2 class="ca-sr-only">${esc(heading)}</h2>` : `<h2>${esc(heading)}</h2>`}
      <p>可下载草稿 ${ui + backend} 条${pending ? ` · 格式待修正 ${pending} 条` : ''}${contentWarnings ? ` · 含内容提示 ${contentWarnings} 条` : ''}</p>
    </div>
    ${notice ? `<p class="ca-result-note">${esc(notice)}</p>` : ''}${terminalNotice}${imageWarnings}
    ${editable && cases.length ? `<div class="ca-transfer-actions">
      <button class="button primary" type="button" data-ca-transfer disabled>转入用例库（${selected.size}）</button>
      <button class="button" type="button" data-ca-select-ready ${!eligible || editing != null ? 'disabled' : ''}>选择可转入（${eligible}）</button>
    </div>` : ''}
    <div class="ca-downloads">
      <button class="button" type="button" data-ca-export="UI" data-turn-id="${esc(turn.id)}" ${!ui || !canExport || editing != null ? 'disabled' : ''}>下载前端 Excel 草稿（${ui}）</button>
      <button class="button" type="button" data-ca-export="BACKEND" data-turn-id="${esc(turn.id)}" ${!backend || !canExport || editing != null ? 'disabled' : ''}>下载后端 Excel 草稿（${backend}）</button>
    </div>
    <p class="ca-result-note">转入后的用例为待确认、未执行。格式检查通过后，仍需在用例库核对业务内容。</p>
    <p class="ca-result-note" data-ca-result-status role="status"></p>
    ${issues.length ? `<details class="ca-checks" data-ca-detail="issues"><summary>检查提示（${issues.length} 项）</summary><ul>${issues.map(issue => `<li>${issue.case_id ? `${esc(issue.case_id)}：` : ''}${esc(issueText(issue))}</li>`).join('')}</ul></details>` : ''}
    ${imageObservationsHtml(turn)}${cases.map((item, index) => caseHtml(item, index, { editable, editing, selected: selected.has(index), open: opened.has(index), projectId })).join('')}`;
}

const assistantMark = '<span class="ca-sparkle" aria-hidden="true">✦</span>';

export function assistantMessagesHtml(conversation) {
  const turns = rows(conversation?.turns);
  const messages = rows(conversation?.messages);
  if (!messages.length) return `<div class="ca-empty">${assistantMark}<h2>从资料开始设计用例</h2><p>上传 PRD、业务说明或截图，并说明测试范围，助手会整理成可核对的 Excel 草稿。</p></div>`;
  return messages.map(message => {
    const assistant = message.role === 'assistant';
    const turn = turns.find(item => item.user_message_id === message.id);
    const responseAlreadySaved = turn && messages.some(item => item.role === 'assistant' && (item.turn_id === turn.id || (turn.reply && item.text === turn.reply)));
    const response = turn && !responseAlreadySaved && turn.reply ? `<article class="ca-message ca-message-assistant"><header>${assistantMark}<strong>用例助手</strong></header><p>${esc(turn.reply)}</p></article>` : '';
    const questionTurn = assistant ? turns.find(item => item.id === message.turn_id) : responseAlreadySaved ? null : turn;
    const latestQuestions = questionTurn?.id === turns.at(-1)?.id && questionTurn?.status === 'COMPLETED';
    const questionList = questionTurn && rows(questionTurn.questions).length ? `<ol>${questionTurn.questions.map(q => `<li>${esc(issueText(q))}</li>`).join('')}</ol>` : '';
    const questions = !questionList ? '' : latestQuestions
      ? `<div class="ca-questions"><h3>待核对的业务信息</h3>${questionList}<p>可在下方补充，也可在 Excel 草稿中修改。</p></div>`
      : `<details class="ca-history-questions"><summary>第 ${turns.indexOf(questionTurn) + 1} 轮当时的待补充问题（${questionTurn.questions.length} 项）</summary>${questionList}</details>`;
    return `<article class="ca-message ca-message-${assistant ? 'assistant' : 'user'}"><header>${assistant ? `${assistantMark}<strong>用例助手</strong>` : '<strong>你</strong>'}</header><p>${esc(message.text)}</p></article>${response}${questions}`;
  }).join('');
}

// One in-flight read; a stopped or replaced page never paints an old response.
export function createAssistantPoller({ read, apply, onError, isCurrent = () => true, intervalMs = 2000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let stopped = false, timer = null;
  async function poll() {
    timer = null;
    if (stopped || !isCurrent()) return;
    let again = true;
    try {
      const conversation = await read();
      if (stopped || !isCurrent()) return;
      apply(conversation);
      again = Boolean(conversation.active_turn_id) || rows(conversation.turns).some(turn => activeStatus(turn.status));
    } catch (error) { if (!stopped && isCurrent()) onError(error); }
    if (again && !stopped && isCurrent()) timer = setTimer(poll, intervalMs);
  }
  timer = setTimer(poll, intervalMs);
  return () => { stopped = true; clearTimer(timer); timer = null; };
}

export async function renderCaseAssistant({ project, query = new URLSearchParams(), showPage, go, toast, isCurrent = () => true, assistantApi = caseAssistantApi, requirementsApi = sourceApi, root = globalThis.document, localDocuments, openWorkbench = openWorkbenchWindow }) {
  const projectId = project.project_id;
  const route = pathFor(projectId);
  const sync = getProjectWorkspaceSync(projectId, { api: requirementsApi });
  try { await sync.open(); }
  catch (error) {
    if (!isCurrent()) return;
    showPage(`<section class="panel"><div class="panel-body"><h1>AI 用例助手</h1><p role="alert">${esc(describeError(error))}</p><button type="button" class="button" data-ca-reload>重新加载</button></div></section>`);
    let childDispose, disposed = false;
    root.querySelector('[data-ca-reload]').onclick = async event => {
      event.currentTarget.disabled = true;
      childDispose = await renderCaseAssistant({project, query, showPage, go, toast, isCurrent:() => !disposed && isCurrent(), assistantApi, requirementsApi, root, localDocuments, openWorkbench});
      if (disposed) await childDispose?.();
    };
    return () => { disposed = true; return childDispose?.(); };
  }
  if (!isCurrent()) return;
  let loading = true, alive = true, conversation = null, index = [], sources = [], capability = true, busy = false, stopPolling = null, panel;
  const ws = sync.workspace;
  const requestedConversation = query.get('conversation');
  let conversationId = requestedConversation || ws.conversation_id;
  let refreshSeq = 0, lastSyncedTurnId = ws.assistant.selected_turn_id;
  let lastMessagesHtml, lastProgressHtml, lastResultHtml, lastMessageCount = 0;
  let lastFilesHtml, lastPickerHtml;
  const historical = Boolean(requestedConversation && conversationId !== ws.conversation_id);
  const readOnly = historical || sync.readonly;
  let selectedTurnId = historical ? '' : ws.assistant.selected_turn_id;
  let paintedTurnId = selectedTurnId, editingCase = null, confirmingDesign;
  const selectedDrafts = new Set(historical ? [] : ws.assistant.selected_draft_indices);
  const draft = { text: historical ? '' : ws.assistant.input_text, sourceIds: new Set(historical ? [] : ws.selected_source_ids),
    files: [], localFiles: [], request: ws.assistant.pending_send };
  const current = () => alive && isCurrent();
  const find = selector => root.querySelector(selector);
  const all = selector => root.querySelectorAll(selector);
  const saveSources = () => sync.change({ selected_source_ids: [...draft.sourceIds] }, true);
  const saveSelection = () => sync.change({ assistant: { selected_turn_id: selectedTurnId, selected_draft_indices: [...selectedDrafts] } }, true);
  const setError = error => { if (!current()) return; const node = find('[data-ca-error]'); if (node) node.innerHTML = error ? `<div class="notice warning" role="alert"><p>${esc(assistantErrorText(error))}</p><details><summary>查看原因</summary><p>${esc(error.code || error.message || issueText(error))}</p></details></div>` : ''; };
  const activeTurn = () => rows(conversation?.turns).find(turn => turn.id === conversation?.active_turn_id) || rows(conversation?.turns).find(turn => activeStatus(turn.status));
  const materialsDisabled = () => loading || readOnly || busy || Boolean(activeTurn()) || panel?.active;
  let localNotice = '';
  const localBridge = () => localDocuments || root?.defaultView?.workbenchLocalDocuments || globalThis.workbenchLocalDocuments;
  const hasLocalBridge = () => typeof localBridge()?.importFile === 'function';

  function paintLocalFiles(message) {
    if (!current()) return;
    if (message !== undefined) localNotice = message;
    const status = find('[data-ca-local-status]');
    if (status) status.textContent = localNotice;
    const list = find('[data-ca-local-files]');
    if (list) list.innerHTML = draft.localFiles.map(item => `<div class="ca-local-file${item.error ? ' ca-local-file-error' : ''}"><strong>${esc(item.file.name)}</strong><span>${esc(item.state === 'READING' ? '正在读取本机原件…' : item.error ? `未读取：${assistantErrorText(item.error)}` : '等待读取本机原件…')}</span></div>`).join('') + (draft.localFiles.length ? '<p class="ca-upload-help">未读取文件仅暂存在当前页面，刷新后需重新拖入。</p>' : '');
    const retry = find('[data-ca-retry-local]');
    if (retry) { retry.hidden = !draft.localFiles.length; retry.disabled = materialsDisabled() || !hasLocalBridge(); }
    const remove = find('[data-ca-remove-local]');
    if (remove) { remove.hidden = !draft.localFiles.length; remove.disabled = materialsDisabled(); }
    const open = find('[data-ca-open-workbench]');
    if (open) { open.hidden = hasLocalBridge() || !draft.localFiles.length; open.disabled = materialsDisabled(); }
  }

  async function readLocalFiles() {
    if (!current() || materialsDisabled()) {
      paintLocalFiles('当前正在处理，请完成后再拖入或重试资料。'); return;
    }
    if (!hasLocalBridge()) {
      paintLocalFiles('请使用程序工作台窗口直接拖入 Word/Excel；普通浏览器不能把原件路径交给 Python。待处理文件已保留。'); return;
    }
    const pending = [...draft.localFiles];
    let completed = 0, failed = 0;
    busy = true; paintControls();
    try {
      for (let index = 0; index < pending.length && current(); index++) {
        const item = pending[index];
        item.state = 'READING'; item.error = null;
        paintLocalFiles(`正在读取 ${index + 1}/${pending.length}：${item.file.name}。原件保留，读取不会发送给模型。`);
        try {
          if (!Number.isSafeInteger(item.file.size) || item.file.size < 1 || item.file.size > 10 * 1024 * 1024) throw new Error('REQUIREMENT_SOURCE_SIZE_INVALID');
          const read = await panel.start({ kind: 'PRD' }, payload => localBridge().importFile(item.file, { projectId, ...payload }));
          if (!current()) return;
          if (read?.phase !== 'COMPLETED') throw Error(read?.error || 'REQUIREMENT_PYTHON_READ_CANCELLED');
          draft.localFiles.splice(draft.localFiles.indexOf(item), 1); completed++;
        } catch (error) {
          item.state = 'FAILED'; item.error = errorCode(error) || describeError(error); failed++;
        }
        if (current()) { paintFiles(); paintLocalFiles(); }
      }
    } finally {
      busy = false;
      if (current()) {
        paintControls(); paintFiles();
        paintLocalFiles(completed > 0
          ? `本次已读取 ${completed} 份${failed ? `，${failed} 份未读取，可重试或移除` : ''}。已读取的资料已加入当前对话；继续输入测试范围后再发送。`
          : '本次尚未读取成功，请重试或移除未读取资料。已输入的测试范围和已读取资料保留。');
      }
    }
  }

  function paintFiles() {
    if (!current()) return;
    if (draft.files.length || draft.sourceIds.size) find('[data-ca-compose-hint]').textContent = '';
    const options = { sources, selectedIds: [...draft.sourceIds], conversationSourceIds: rows(conversation?.source_ids), disabled: materialsDisabled() };
    const list = find('[data-ca-files]');
    const filesHtml = assistantSourceFilesHtml({ ...options, files: draft.files });
    if (list && filesHtml !== lastFilesHtml) {
      list.innerHTML = filesHtml;
      lastFilesHtml = filesHtml;
      for (const node of all('[data-ca-remove-source]')) node.addEventListener('click', () => { draft.sourceIds.delete(node.dataset.caRemoveSource); saveSources(); paintFiles(); });
      for (const node of all('[data-ca-remove-file]')) node.addEventListener('click', () => { draft.files.splice(Number(node.dataset.caRemoveFile), 1); paintFiles(); });
    }
    const picker = find('[data-ca-source-list]');
    const pickerHtml = assistantSourcePickerHtml(options);
    if (picker && pickerHtml !== lastPickerHtml) {
      const scrollTop = picker.scrollTop;
      picker.innerHTML = pickerHtml;
      picker.scrollTop = scrollTop;
      lastPickerHtml = pickerHtml;
      for (const node of all('[data-ca-source]')) node.addEventListener('change', () => { if (node.checked) draft.sourceIds.add(node.dataset.caSource); else draft.sourceIds.delete(node.dataset.caSource); saveSources(); paintFiles(); });
    }
    paintLocalFiles();
    paintControls();
  }

  function paintControls() {
    if (!current()) return;
    const atLimit = rows(conversation?.turns).length >= 40;
    if (atLimit && !historical) find('[data-ca-compose-hint]').textContent = assistantErrorText('CASE_ASSISTANT_CONVERSATION_LIMIT');
    const count = draft.sourceIds.size;
    if (count > 20) find('[data-ca-compose-hint]').textContent = `已选 ${count}/20 个来源，请移除 ${count - 20} 个后发送`;
    const send = find('[data-ca-send]');
    if (send) { send.disabled = count > 20 || atLimit || materialsDisabled() || editingCase != null || draft.localFiles.length > 0 || (!capability && !assistantLocalWordPath(draft.text)); send.textContent = busy ? '正在提交…' : activeTurn() ? '正在处理…' : '发送'; }
    const upload = find('[data-ca-upload]'); if (upload) upload.disabled = materialsDisabled();
    const local = find('[data-ca-local]'); if (local) local.disabled = materialsDisabled();
    find('[data-ca-text]').readOnly = readOnly || loading;
    panel?.paint();
  }

  function paintConversation() {
    if (!current()) return;
    const feed = find('.ca-feed');
    const messages = find('[data-ca-messages]');
    const atBottom = feed && messages.firstElementChild && feed.scrollHeight - feed.clientHeight - feed.scrollTop < 32;
    const nextMessagesHtml = assistantMessagesHtml(conversation);
    const nextMessageCount = rows(conversation?.messages).length;
    if (nextMessagesHtml !== lastMessagesHtml) {
      const opened = [...all('.ca-history-questions')].map(node => node.open);
      messages.innerHTML = nextMessagesHtml;
      all('.ca-history-questions').forEach((node, i) => { if (opened[i]) node.open = true; });
      lastMessagesHtml = nextMessagesHtml;
    }
    const nextProgressHtml = assistantProgressHtml(activeTurn());
    if (nextProgressHtml !== lastProgressHtml) {
      find('[data-ca-progress]').innerHTML = nextProgressHtml;
      lastProgressHtml = nextProgressHtml;
      if (!readOnly) find('[data-ca-cancel]')?.addEventListener('click', async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try { await cancelTurn(); }
        catch (error) { setError(error); button.disabled = false; }
      });
    }
    if (!historical && atBottom && nextMessageCount > lastMessageCount) feed.scrollTop = feed.scrollHeight;
    lastMessageCount = nextMessageCount;
    const turns = rows(conversation?.turns).filter(turn => !activeStatus(turn.status));
    if (!turns.some(turn => turn.id === selectedTurnId)) selectedTurnId = turns.at(-1)?.id || '';
    const savedEdits = sync.workspace.assistant.draft_edits;
    const original = turns.find(turn => turn.id === selectedTurnId);
    const selected = original && { ...original, cases: rows(original.cases).map((item, i) =>
      ({ ...item, ...(!readOnly && savedEdits[selectedTurnId + ':' + i]) })) };
    const resultNode = find('[data-ca-results]');
    const sameTurn = paintedTurnId === selectedTurnId;
    if (!sameTurn) {
      selectedDrafts.clear();
      editingCase = null;
      paintedTurnId = selectedTurnId;
    }
    if (!readOnly && editingCase == null && selected) {
      const i = selected.cases.findIndex((item, i) => !item.transferred_case_id && savedEdits[selectedTurnId + ':' + i]);
      if (i >= 0) editingCase = i;
    }
    resultNode.hidden = !selected;
    const turnPicker = turns.length > 1 ? `<label class="ca-turn-select"><span class="ca-sr-only">查看结果</span><select data-ca-turn ${editingCase != null ? 'disabled' : ''}>${turns.map((turn, i) => `<option value="${esc(turn.id)}" ${turn.id === selectedTurnId ? 'selected' : ''}>第 ${rows(conversation.turns).indexOf(turn) + 1} 轮${i === turns.length - 1 ? '（最新记录）' : ''}</option>`).join('')}</select></label>` : '';
    const nextResultHtml = assistantResultHtml(selected, {
      ...assistantResultContext(conversation, selectedTurnId), turnPicker, allowEdit: !readOnly && !activeTurn(), editing: editingCase, projectId,
    });
    if (nextResultHtml !== lastResultHtml) {
      // Editing a case removes its nested original, shifting subsequent details.
      const detailKey = node => node.dataset.caPreview ?? node.dataset.caDetail ?? 'error';
      const opened = new Set(sameTurn ? [...all('[data-ca-results] details[open]')].map(detailKey) : []);
      resultNode.innerHTML = nextResultHtml;
      lastResultHtml = nextResultHtml;
      for (const node of all('[data-ca-results] details')) {
        if (opened.has(detailKey(node))) node.open = true;
      }
      bindResultActions(selected, resultNode);
    }
    updateSelection();
    paintControls();
  }

  function bindResultActions(selected, resultNode) {
    find('[data-ca-turn]')?.addEventListener('change', event => { selectedTurnId = event.target.value; selectedDrafts.clear(); if (!readOnly) saveSelection(); paintConversation(); });
    find('[data-ca-retry-turn]')?.addEventListener('click', event => send(event, selected));
    if ((selected?.status === 'COMPLETED' || selected?.partial_draft) && !activeTurn() && !readOnly) bindDraftActions(selected, resultNode);
    for (const button of all('[data-ca-export]')) button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const file = await assistantApi.export(projectId, conversationId, button.dataset.turnId, button.dataset.caExport);
        if (!current()) return;
        const url = URL.createObjectURL(file.blob);
        const anchor = root.createElement('a'); anchor.href = url; anchor.download = file.name; anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (error) { setError(error); }
      finally { if (current()) button.disabled = false; }
    });
  }

  function updateSelection() {
    const transfer = find('[data-ca-transfer]');
    if (!transfer) return;
    for (const checkbox of all('[data-ca-select]')) checkbox.checked = selectedDrafts.has(Number(checkbox.dataset.caSelect));
    transfer.disabled = !selectedDrafts.size || editingCase != null;
    const label = `转入用例库（${selectedDrafts.size}）`;
    if (transfer.textContent !== label) transfer.textContent = label;
  }

  function bindDraftActions(turn, resultNode) {
    const transfer = find('[data-ca-transfer]');
    const status = find('[data-ca-result-status]');
    const checks = [...all('[data-ca-select]')];
    const singleSelection = turn.codegate?.mode === 'prd_diff_revision';
    for (const checkbox of checks) checkbox.addEventListener('change', () => {
      const index = Number(checkbox.dataset.caSelect);
      if (checkbox.checked) {
        if (singleSelection) selectedDrafts.clear();
        selectedDrafts.add(index);
      }
      else selectedDrafts.delete(index);
      updateSelection(); saveSelection();
    });
    find('[data-ca-select-ready]')?.addEventListener('click', () => {
      const ready = checks.filter(node => !node.disabled).map(node => Number(node.dataset.caSelect));
      if (singleSelection) {
        const targetId = turn.codegate.old_content?.external_id;
        const target = ready.find(index => turn.cases[index].external_id === targetId) ?? ready[0];
        selectedDrafts.clear();
        if (target !== undefined) selectedDrafts.add(target);
      } else for (const index of ready) selectedDrafts.add(index);
      updateSelection(); saveSelection();
    });

    async function submitDraft(node, pending, action) {
      if (busy) return;
      busy = true;
      const controls = [...resultNode.querySelectorAll('button:enabled, input:enabled, select:enabled, textarea:enabled')];
      for (const control of controls) control.disabled = true;
      node.textContent = pending;
      paintControls();
      try {
        await sync.beforeMutation();
        const data = await action();
        if (current()) return data;
      } catch (error) {
        if (current()) node.textContent = assistantErrorText(error);
      } finally {
        busy = false;
        if (current()) {
          for (const control of controls) control.disabled = false;
          paintControls();
        }
      }
    }

    if (transfer) {
      transfer.addEventListener('click', async () => {
        const receipt = await submitDraft(status, '正在转入用例，请稍候…', () =>
          assistantApi.transferDrafts(projectId, conversationId, turn.id, { revision: turn.draft_revision, indices: [...selectedDrafts] }));
        if (!receipt?.batch_id) return;
        const matched = receipt.matched_case_ids.length;
        status.textContent = [receipt.added && `已转入 ${receipt.added} 条新增用例`,
          matched && ((turn.codegate?.mode === 'prd_diff_revision' || turn.codegate?.gap_source === 'design_review') ? `已原地修订 ${matched} 条` : `已有 ${matched} 条用例`)].filter(Boolean).join('，');
        toast?.(status.textContent);
        const query = turn.codegate?.gap_source === 'design_review'
          ? new URLSearchParams({selected:[...receipt.imported_case_ids, ...receipt.matched_case_ids].join(',')})
          : new URLSearchParams({assistant_import:receipt.batch_id});
        go(`#/projects/${encodeURIComponent(projectId)}/cases?${query}`);
      });
    }
    for (const button of all('[data-ca-edit]')) button.addEventListener('click', () => {
      editingCase = Number(button.dataset.caEdit);
      paintConversation();
      find('[data-ca-edit-form] [name="external_id"]').focus({ preventScroll: true });
    });
    const form = find('[data-ca-edit-form]');
    if (!form) return;
    const list = form.querySelector('[data-ca-edit-steps]');
    const addStep = form.querySelector('[data-ca-add-step]');
    const updateSteps = () => {
      const steps = [...list.querySelectorAll('[data-ca-edit-step]')];
      steps.forEach((step, index) => { step.querySelector('legend').textContent = `步骤 ${index + 1}`; });
      addStep.disabled = steps.length >= 100;
    };
    const key = turn.id + ':' + editingCase;
    const baseRevision = sync.workspace.assistant.draft_edits[key]?.base_draft_revision ?? turn.draft_revision;
    const collect = () => {
      const data = new FormData(form);
      const content = Object.fromEntries(['case_type', 'scenario_type', 'priority', 'external_id', 'title', 'module', 'preconditions', 'test_data'].map(key => [key, data.get(key)]));
      content.steps = [...list.querySelectorAll('[data-ca-edit-step]')].map(step => ({
        source_order: Number(step.dataset.sourceOrder), action: step.querySelector('[name="action"]').value, expected: step.querySelector('[name="expected"]').value,
      }));
      return content;
    };
    const stash = immediate => sync.change({ assistant: { draft_edits: { ...sync.workspace.assistant.draft_edits,
      [key]: { ...collect(), base_draft_revision: baseRevision } } } }, immediate);
    form.addEventListener('input', () => stash(false));
    addStep.addEventListener('click', () => {
      list.insertAdjacentHTML('beforeend', caseStepEditor({source_order:0}, list.children.length));
      updateSteps(); stash(true);
      list.lastElementChild.querySelector('[name="action"]').focus({ preventScroll: true });
    });
    list.addEventListener('click', event => {
      const remove = event.target.closest('[data-ca-remove-step]');
      if (!remove) return;
      remove.closest('[data-ca-edit-step]').remove();
      updateSteps(); stash(true);
      addStep.focus({ preventScroll: true });
    });
    updateSteps();
    const finish = () => {
      const edits = { ...sync.workspace.assistant.draft_edits };
      delete edits[key];
      sync.change({ assistant: { draft_edits: edits } }, true);
      const index = editingCase;
      editingCase = null;
      paintConversation();
      find(`[data-ca-edit="${index}"]`)?.focus({ preventScroll: true });
    };
    form.querySelector('[data-ca-cancel-edit]').addEventListener('click', finish);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const content = { ...collect(), base_draft_revision: baseRevision };
      const next = await submitDraft(form.querySelector('[data-ca-edit-status]'), '正在保存草稿…', () =>
        assistantApi.saveDraft(projectId, conversationId, turn.id, { revision: baseRevision, index: editingCase, content }));
      if (!next) return;
      refreshSeq++;
      conversation = next;
      await sync.refresh();
      if (!current()) return;
      const saved = next.turns.find(item => item.id === turn.id).cases[editingCase];
      if (!transferable(saved)) { selectedDrafts.delete(editingCase); saveSelection(); }
      editingCase = null; paintConversation();
      find('[data-ca-result-status]').textContent = '草稿已保存。';
    });
  }

  function applyConversation(next) {
    const wasActive = activeTurn();
    conversation = next;
    const finished = wasActive && !activeTurn();
    if (finished) {
      selectedTurnId = '';
      selectedDrafts.clear();
    }
    paintConversation();
    if (finished && !readOnly) saveSelection();
  }

  async function cancelTurn() {
    const next = await assistantApi.cancel(projectId, conversationId);
    if (!current()) return;
    refreshSeq++;
    applyConversation(next);
    paintFiles(); poll();
  }

  function poll() {
    stopPolling?.(); stopPolling = null;
    if (!activeTurn() || !conversationId) return;
    const expectedId = conversationId;
    stopPolling = createAssistantPoller({
      read: () => { refreshSeq++; return assistantApi.get(projectId, expectedId); },
      isCurrent: () => current() && conversationId === expectedId,
      apply: next => { setError(null); applyConversation(next); if (!activeTurn()) paintFiles(); },
      onError: setError,
    });
  }

  async function send(event, retryTurn = null) {
    event.preventDefault();
    if (!current() || materialsDisabled() || draft.sourceIds.size > 20 || editingCase != null || rows(conversation?.turns).length >= 40) return;
    if (draft.files.length) { paintLocalFiles('尚有未上传资料，请移除并重新选择。'); return; }
    if (draft.localFiles.length) { paintLocalFiles('还有未读取的 Word/Excel，请先重试或移除后再发送；已输入的测试范围和已读取资料保留。'); return; }
    draft.text = find('[data-ca-text]').value;
    const originalPath=assistantLocalWordPath(draft.text);
    if (originalPath) { setError(new Error('REQUIREMENT_LOCAL_SELECTION_REQUIRED')); return; }
    if (!capability) { setError(new Error('CASE_ASSISTANT_UNAVAILABLE')); return; }
    if (!retryTurn && !draft.text.trim() && !draft.files.length && !draft.sourceIds.size) { find('[data-ca-compose-hint]').textContent = '请先输入测试范围或添加资料，再发送。'; find('[data-ca-text]').focus(); return; }
    find('[data-ca-compose-hint]').textContent = '';
    const text = retryTurn ? retryTurn.user_instruction ?? conversation.messages.find(m => m.id === retryTurn.user_message_id).text : draft.text;
    const source_ids = retryTurn ? retryTurn.source_ids : [...draft.sourceIds].sort();
    const link = retryTurn?.codegate;
    const linkage = link ? {mode:link.mode, source_id:link.source_id, target_req_ids:link.target_req_ids, target_case_id:link.target_case_id} : {};
    busy = true; setError(null); paintControls(); paintFiles();
    try {
      await sync.beforeMutation();
      if (!conversationId) {
        conversation = await assistantApi.create(projectId, {});
        conversationId = conversation.id;
        if (!current()) return;
        if (conversation.active_turn_id) {
          go?.(`${route}?conversation=${encodeURIComponent(conversationId)}`);
          paintConversation(); poll(); return;
        }
        await sync.refresh();
      }
      const fingerprint = JSON.stringify({ text, source_ids, ...linkage });
      if (draft.request?.fingerprint !== fingerprint) draft.request = { fingerprint, request_id: crypto.randomUUID() };
      const requestId = draft.request.request_id;
      sync.change({ assistant: { pending_send: draft.request } });
      if (!current()) return;
      conversation = await sync.sendMessage(text, requestId, () => assistantApi.send(projectId, conversationId,
        { request_id: requestId, text, source_ids, ...linkage }));
      refreshSeq++;
      draft.text = sync.workspace.assistant.input_text;
      draft.request = null;
      selectedTurnId = '';
      if (!current()) return;
      if (go && requestedConversation && requestedConversation !== conversationId) { go(`${route}?conversation=${encodeURIComponent(conversationId)}`); return; }
      find('[data-ca-text]').value = draft.text;
      paintConversation(); poll();
    } catch (error) {
      setError(error);
      // A lost response may follow an accepted POST. Read its status, never
      // resend automatically or invent a completed state.
      if (conversationId && current()) {
        try {
          const next = await assistantApi.get(projectId, conversationId);
          if (current()) { refreshSeq++; conversation = next; paintConversation(); poll(); }
        } catch { /* Keep the original submission error and draft. */ }
      }
    }
    finally { busy = false; if (current()) { paintControls(); paintFiles(); } }
  }

  async function addLocalDocument() {
    if (!current() || materialsDisabled()) return;
    try { await panel.start({ kind: 'PRD' }); }
    catch (err) { setError(err); }
    paintControls();
  }

  showPage(`<div class="case-assistant">
    <header class="ca-topbar">
      <h1>AI 用例助手</h1>
      <p class="ca-subtitle">整理测试需求，生成可核对的 Excel 草稿。</p>
      <details class="ca-history">
        <summary class="button small" aria-label="历史对话与旧版资料">历史对话</summary>
        <div class="ca-history-menu">
          <div data-ca-history class="ca-history-list"></div>
          <p class="ca-history-link"><a data-nav href="${route}?view=legacy">查看旧版资料与用例设计记录</a></p>
        </div>
      </details>
      ${workspacePanel}
      <a class="button small ca-back" data-nav href="#/projects/${encodeURIComponent(projectId)}/cases">返回用例库</a>
    </header>
    ${historical ? `<p class="ca-readonly">历史对话 · 只读 <a class="button small" data-nav href="${route}">返回当前工作台</a></p>` : ''}
    <div data-ca-error class="ca-inline-error"></div>
    <div class="ca-layout">
      <section class="ca-chat-pane">
        <div class="ca-feed" role="region" aria-label="对话记录">
          <div data-ca-messages></div>
          <div data-ca-progress class="ca-progress" role="status" aria-live="polite"></div>
        </div>
        <form class="ca-composer" data-ca-form>
          <div class="ca-composer-box">
            <div data-ca-files class="ca-file-list"></div>
            <label class="ca-text-field">
              <span class="ca-sr-only">告诉助手测试范围，或回答问题、提出修改意见</span>
              <textarea data-ca-text placeholder="描述测试范围、补充业务规则或提出修改意见…" maxlength="12000"></textarea>
            </label>
            <p data-ca-compose-hint role="alert" class="ca-compose-hint"></p>
            <section class="ca-local-drop" aria-label="本机文档读取">
              <p data-ca-local-status role="status" aria-live="polite"></p>
              <div data-ca-local-files class="ca-local-files"></div>
              <div class="actions">
                <button class="button small" type="button" data-ca-open-workbench hidden>打开程序工作台窗口</button>
                <button class="button small" type="button" data-ca-retry-local hidden>重试未读取资料</button>
                <button class="button small" type="button" data-ca-remove-local hidden>移除未读取资料</button>
              </div>
            </section>
            <div class="ca-compose-actions">
              <div class="ca-compose-tools">
                <button class="button small" type="button" data-ca-local aria-label="添加本机 Word/Excel">+ Word/Excel</button>
                <label class="button small ca-upload-button">+ Markdown/截图<input data-ca-upload type="file" multiple accept=".md,.markdown,.png,.jpg,.jpeg" aria-label="添加 Markdown 或截图资料"></label>
                <details class="ca-materials">
                  <summary class="button small" aria-label="选择项目里已上传的资料">已上传资料</summary>
                  <div data-ca-source-list class="ca-source-list"></div>
                </details>
              </div>
              <button class="button small primary" data-ca-send type="submit" disabled>读取对话中…</button>
            </div>
          </div>
          <details class="ca-upload-help-toggle">
            <summary>支持格式与拖拽说明</summary>
            <p class="ca-upload-help">将 Word（.docx）、Excel（.xlsx）原件直接拖到对话输入区即可读取，适用于企业加密文档；每次最多 10 份，单份不超过 10 MiB。普通浏览器请先打开程序工作台窗口。Markdown、PNG/JPEG 可粘贴或拖入。旧版 .xls 请另存为 .xlsx。</p>
          </details>
        </form>
      </section>
      <div class="ca-draft-pane"><section data-ca-results hidden></section></div>
    </div>
  </div>`);
  paintControls();
  find('[data-ca-text]').value = draft.text;
  find('[data-ca-text]').addEventListener('input', event => { draft.text = event.target.value; find('[data-ca-compose-hint]').textContent = ''; sync.change({ assistant: { input_text: draft.text } }); paintControls(); });
  find('[data-ca-form]').addEventListener('submit', send);
  find('[data-ca-local]').addEventListener('click', addLocalDocument);
  async function addFiles(chosen) {
    if (materialsDisabled()) { paintLocalFiles('当前正在处理，请完成后再拖入资料。此次拖入未加入队列，已有输入和资料保留。'); return; }
    if (chosen.length > 10) { paintLocalFiles('一次最多拖入 10 个文件，请分批添加。此次拖入未加入队列。'); return; }
    if (chosen.some(file => !/\.(docx|xlsx|md|markdown|png|jpe?g)$/i.test(file.name))) { paintLocalFiles(assistantErrorText(new Error('REQUIREMENT_FILE_TYPE_UNSUPPORTED'))); return; }
    const documents = chosen.filter(file => /\.(docx|xlsx)$/i.test(file.name));
    if (draft.localFiles.length + documents.length > 10) { paintLocalFiles('未读取的 Word/Excel 最多保留 10 份，请先重试或移除后再添加。此次拖入未加入队列。'); return; }
    draft.files.push(...chosen.filter(file => !/\.(docx|xlsx)$/i.test(file.name)));
    draft.localFiles.push(...documents.map(file => ({file, state:'PENDING', error:hasLocalBridge() ? null : 'WORKBENCH_WINDOW_REQUIRED'})));
    setError(capability ? null : new Error('CASE_ASSISTANT_UNAVAILABLE')); paintFiles(); paintControls();
    if (draft.files.length) {
      busy = true; paintControls();
      try {
        await sync.beforeMutation();
        while (draft.files.length && current()) {
          const file = draft.files[0];
          await requirementsApi.upload(projectId, { kind: /\.(png|jpe?g)$/i.test(file.name) ? 'IMAGE' : 'PRD',
            fileName: file.name, body: file, attach_to_workspace: true, epoch: sync.workspace.epoch, request_id: crypto.randomUUID() });
          draft.files.shift();
          await sync.refresh(); await reloadSources();
        }
      } catch (error) { setError(error); }
      finally { busy = false; paintFiles(); paintControls(); }
    }
    if (documents.length) await readLocalFiles();
  }
  find('[data-ca-upload]').addEventListener('change', async event => {
    const reading = addFiles([...event.target.files]);
    event.target.value = '';
    await reading;
  });
  find('[data-ca-form]').addEventListener('dragover', event => { if ([...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault(); });
  find('[data-ca-form]').addEventListener('drop', async event => { const files=[...(event.dataTransfer?.files || [])]; if(files.length){event.preventDefault();await addFiles(files);} });
  find('[data-ca-text]').addEventListener('paste', async event => { const files=[...(event.clipboardData?.files || [])]; if(files.length){event.preventDefault();await addFiles(files);} });
  find('[data-ca-retry-local]').addEventListener('click', readLocalFiles);
  find('[data-ca-remove-local]').addEventListener('click', () => {
    if (materialsDisabled()) return;
    draft.localFiles = []; saveSources(); paintFiles(); paintControls();
    paintLocalFiles('未读取的资料已移除；已输入的测试范围和已读取资料保留。');
  });
  find('[data-ca-open-workbench]').addEventListener('click', async () => {
    if (materialsDisabled()) return;
    busy = true; paintControls(); paintLocalFiles('正在打开程序工作台窗口…');
    try {
      await openWorkbench({route:conversationId ? `${route}?conversation=${encodeURIComponent(conversationId)}` : route});
      paintLocalFiles('程序工作台窗口已打开，请把原件直接拖入新窗口的聊天输入区。当前文本和待处理文件仍保留在此页。');
    } catch (error) { paintLocalFiles(assistantErrorText(error)); }
    finally { busy = false; if (current()) {paintControls(); paintLocalFiles();} }
  });
  async function reloadSources() {
    const result = await requirementsApi.listSources(projectId);
    if (current()) { sources = rows(result.sources); paintFiles(); paintControls(); }
  }
  async function refreshActivity() {
    const seq = ++refreshSeq;
    const id = conversationId;
    const [designs, material, next] = await Promise.all([requirementsApi.listDesigns(projectId),
      requirementsApi.listSources(projectId), id && assistantApi.get(projectId, id)]);
    if (!current() || id !== conversationId || seq !== refreshSeq) return;
    confirmingDesign = designs.designs.find(d => ['CONFIRMING','RUNNING'].includes(d.status))?.design_id;
    sources = material.sources;
    if (next && !busy) applyConversation(next);
    paintFiles(); poll();
  }
  let displayedEdits = ws.assistant.draft_edits;
  const dispose = () => { alive = false; stopPolling?.(); panel?.dispose(); return sync.flush(); };
  panel = mountWorkspacePanel(sync, root, { historical, onRetry: addLocalDocument, onRead: paintControls, onCompleted: reloadSources, onFocus: refreshActivity,
    blocker: () => activeTurn()?.id || confirmingDesign,
    taskAction: () => {
      if (activeTurn()) return { label: '停止本轮生成', run: cancelTurn };
      const task = sync.view.generation;
      if (task) return { label: '停止旧版生成', run: async () => {
        await requirementsApi.cancelGeneration(projectId, task.task_id); await sync.refresh(); await refreshActivity();
      } };
      if (confirmingDesign) return { label: '查看设计', run: () => go(route + '?view=legacy&design=' + encodeURIComponent(confirmingDesign)) };
    },
    onReset: () => go?.(route, true),
    onWorkspace: () => {
      if (!current() || historical || loading) return;
      const next = sync.workspace;
      if (next.conversation_id !== conversationId && !busy) { go?.(route, true); return; }
      draft.sourceIds = new Set(next.selected_source_ids); draft.text = next.assistant.input_text;
      const input = find('[data-ca-text]');
      if (input.value !== draft.text) input.value = draft.text;
      draft.request = next.assistant.pending_send;
      if (!busy) {
        if (next.assistant.selected_turn_id !== lastSyncedTurnId) {
          lastSyncedTurnId = next.assistant.selected_turn_id;
          selectedTurnId = lastSyncedTurnId;
        }
        if (next.assistant.selected_turn_id === selectedTurnId) {
          selectedDrafts.clear();
          for (const index of next.assistant.selected_draft_indices) selectedDrafts.add(index);
        }
        if (JSON.stringify(displayedEdits) !== JSON.stringify(next.assistant.draft_edits)) editingCase = null;
        displayedEdits = next.assistant.draft_edits;
        paintConversation();
      }
      paintFiles(); paintControls();
    },
  });
  let readingInitial = false;
  async function loadInitial() {
    if (!current() || readingInitial) return;
    readingInitial = true;
    setError(null);
    try {
      const [listing, material, designs] = await Promise.all([assistantApi.list(projectId), requirementsApi.listSources(projectId), requirementsApi.listDesigns(projectId)]);
      if (!current()) return dispose;
      index = rows(listing.conversations); capability = listing.capabilities?.available !== false;
      sources = rows(material.sources);
      confirmingDesign = designs.designs.find(d => ['CONFIRMING','RUNNING'].includes(d.status))?.design_id;
      if (conversationId) conversation = await assistantApi.get(projectId, conversationId);
      if (!current()) return dispose;
      if (conversation) {
        for (const source of rows(conversation.sources)) if (!sources.some(row => sourceId(row) === sourceId(source))) sources.push(source);
        if (historical) draft.sourceIds = new Set(conversation.source_ids);
      }
      loading = false;
      find('[data-ca-history]').innerHTML = index.length ? index.map(item => `<a class="button small" data-nav href="${route}?conversation=${encodeURIComponent(item.id)}">${esc(item.title || '未命名对话')}</a>`).join('') : '<span>还没有历史对话。</span>';
      if (!capability) setError(new Error('CASE_ASSISTANT_UNAVAILABLE'));
      paintConversation(); paintFiles(); poll();
    } catch (error) {
      if (current()) {
        loading = true;
        paintControls();
        find('[data-ca-error]').innerHTML = `<p class="notice warning" role="alert">${esc(describeError(error))}</p><button type="button" class="button" data-ca-reload>重新加载</button>`;
        find('[data-ca-reload]').addEventListener('click', loadInitial);
      }
    } finally { readingInitial = false; }
  }
  await loadInitial();
  return dispose;
}
