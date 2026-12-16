import { describeError, errorCode, isErrorCode, renderErrorBox } from './error-messages.js';
import { testBlockersHtml } from './test-blockers.js';
import { caseAccountPlan, selectedAccountPlan } from './test-accounts.js';
import { projectCaseSelection } from './case-selection.js';
import { api } from './api.js';
import { esc } from './workflow.js';

const activeStates = new Set(['QUEUED', 'PREPARING', 'RUNNING', 'STOPPING', 'STOP_UNCONFIRMED']);
const labels = { INCOMPLETE: '未完成 · 人工未确认', QUEUED: '待开始', PREPARING: '准备中', RUNNING: '执行中', STOPPING: '正在停止', STOP_UNCONFIRMED: '停止尚未确认', COMPLETED: '任务结束', PARTIAL: '部分完成', FINISHED: '任务结束', PASSED: '通过', FAILED: '失败', BLOCKED: '阻塞', CANCELLED: '已取消', INTERRUPTED: '服务中断', NOT_RUN: '未运行', ERROR: '执行异常', TIMED_OUT: '达到时间上限' };
const errors = {
  NATIVE_DSH_PERMISSION_SWITCH_FAILED: '会话权限切换失败，任务尚未派发。请核对模型与执行设置。',
  NATIVE_DSH_PERMISSION_NOT_CONFIRMED: '未能确认会话权限，任务尚未派发。请检查 DSH 会话后重试。',
  NATIVE_DSH_UNAVAILABLE: '原生 dsh 运行环境尚未就绪，请检查工作台运行配置。',
  NATIVE_DSH_RUNTIME_UNAVAILABLE: '原生 dsh 运行环境尚未就绪，请检查工作台运行配置。',
  NATIVE_DSH_ACCOUNT_IDENTITIES_OVERLAP: '同一用例要求两种身份，请分别核对各自账号。',
  NATIVE_DSH_ACCOUNTS_REQUIRED: '所选用例要求的账号尚未全部确认，请重新检查账号列表。',
  NATIVE_DSH_ACCOUNT_LOGIN_REQUIRED: '测试账号会话已变化，请核对身份并重新确认。',
  NATIVE_DSH_LOGIN_REQUIRED: '请先到环境设置完成登录，再返回提交。',
  NATIVE_DSH_BUSY: '已有任务正在执行，请等待结束或先停止该任务。',
  WORKBENCH_BUSY: '工作台有其他任务正在执行，请等待结束后再提交。',
  AUTH_SESSION_REQUIRED: '请先到环境设置完成登录，再返回提交。',
  AUTH_SESSION_NOT_VALID: '登录会话已失效，请到环境设置重新登录。',
  PROJECT_ENVIRONMENT_NOT_CONFIGURED: '请先配置本项目的前端测试环境。',
  PROJECT_ENVIRONMENT_CONFIGURATION_CHANGED: '项目环境已变化，请重新载入后核对。',
  NATIVE_DSH_ATTEMPT_LIMIT: '本条已达到首次执行加两次修复的上限，请保留结果并继续其他用例。',
  NATIVE_DSH_CASE_ALREADY_PASSED: '本条已通过，本批不再重复执行。',
  NATIVE_DSH_PAGE_FACTS_REQUIRED: '请先保存本批定位经验，再提交完成回执。',
  NATIVE_DSH_CASE_CHANGED: '用例版本已变化，请重新载入本页后选择。',
  NATIVE_DSH_EXISTING_SOURCE_CHANGED: '现有稿件副本已变化，未登记。请保留原稿后重新提交。',
  NATIVE_ENTRY_NOT_IN_SOURCE_BUNDLE: '所选用例尚无现有正式脚本；仅登记模式不会生成新稿。',
  NATIVE_DSH_REGISTER_ONE_CASE_REQUIRED: '仅登记模式每次请选择一条现有脚本。',
  NATIVE_DSH_EXECUTION_DISABLED: '本任务仅允许登记现有稿件，已禁止执行脚本。',
  WORKBENCH_UNREACHABLE: '暂时无法连接工作台。已提交的任务不会因本页重试而重复创建。',
};
const post = value => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
const errorMessage = error => errors[errorCode(error)] || describeError(error);
const duration = value => { const seconds = Math.max(0, Math.floor(Number(value || 0) / 1000)); return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`; };
const statusLabel = value => labels[value] || value || '未运行';
const taskStage = (task, fallback) => isErrorCode(task.stage)
  ? describeError(task.stage, task) : task.stage || fallback;
const countsForCase = run => run.purpose === 'case' && run.counts_for_case === true;
const elapsed = task => task?.elapsed_ms ?? (activeStates.has(task?.status) && Number.isFinite(Date.parse(task.created_at)) ? Date.now() - Date.parse(task.created_at) : 0);
const eventLabels = { 'turn/start': '开始处理', 'turn/end': '本轮处理结束', 'tool/call': '工具动作', 'tool/result': '工具结果', progress: '过程说明', 'approval/asked': '等待权限', 'approval/decided': '权限已处理' };
const publicText = value => typeof value === 'string' ? value.slice(0, 1200) : '';
const eventTime = value => {
  const text = publicText(value).trim();
  if (!text) return '时间未登记';
  if (!validTimestamp(text)) return `${text}（时间无效）`;
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text);
  const date = new Date(text);
  if (hasTimezone && Number.isFinite(date.getTime())) return `北京时间 ${date.toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}`;
  return `${text}（${hasTimezone ? '时间无效' : '时区未记录'}）`;
};
const validTimestamp = text => {
  const parts=/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(text);
  if(!parts)return false;
  const [,y,m,d,h='0',minute='0',s='0']=parts,calendar=new Date(Date.UTC(+y,+m-1,+d));
  return calendar.getUTCFullYear()===+y&&calendar.getUTCMonth()===+m-1&&calendar.getUTCDate()===+d&&+h<24&&+minute<60&&+s<60;
};
const formatTimestamp = value => {
  const text=String(value ?? '').trim();
  if(!text)return '时间未登记';
  if(!validTimestamp(text))return `${text}（时间无效）`;
  const hasTimezone=/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text),date=new Date(text);
  if(hasTimezone&&Number.isFinite(date.getTime()))return `北京时间 ${date.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'})}`;
  return `${text}（${hasTimezone?'时间无效':'时区未记录'}）`;
};
const authSessionValid = session => {
  if(session?.status!=='VALID')return false;
  if(session.expires_at==null)return true;
  const expires=typeof session.expires_at==='string'&&validTimestamp(session.expires_at)&&/(?:Z|[+-]\d{2}:?\d{2})$/i.test(session.expires_at)?Date.parse(session.expires_at):NaN;
  return Number.isFinite(expires)&&expires>Date.now();
};
const nativeAuthDescription = session => {
  if(!session)return '尚未取得已保存环境的有效登录检查结论。检查时间：未提供；账号未单独核验；角色未单独核验。';
  const checked=session.checked_at?formatTimestamp(session.checked_at):'未提供';
  const account=session.account_verified===true?'账号已单独核验':'账号未单独核验';
  const role=session.role_verified===true?'角色已单独核验':'角色未单独核验';
  if(!authSessionValid(session))return `受保护页面访问尚未确认有效，可能未检查、检查失败或已经过期；检查时间：${checked}；${account}；${role}。`;
  const scope=session.verification_mode==='browser-page'
    ? '检查范围：受保护页面可访问（浏览器页面检查），仅此不代表账号或角色已经核验'
    : '会话状态有效，但具体检查范围未登记';
  return `${scope}；检查时间：${checked}；${account}；${role}。`;
};
const modelCostNotice = '将调用外部模型，可能进行多轮请求并产生费用；Token 与金额上限目前未知。';

export function nativeDshPublicEvents(task) {
  return (Array.isArray(task.events) ? task.events : []).filter(event => Object.hasOwn(eventLabels, event?.type)).slice(-500)
    .map(event => ({ type: event.type, seq: event.seq, at: publicText(event.at), tool_name: publicText(event.tool_name),
      summary: task.kind === 'REGISTER_EXISTING_DRAFT' && event.type === 'turn/start' && event.summary === '原生 dsh 开始编写与自测'
        ? '原生 dsh 开始登记现有稿件（未运行）' : publicText(event.summary),
      is_error: typeof event.is_error === 'boolean' ? event.is_error : null }));
}

export function nativeDshRevisionCount(task) {
  const hashes = new Map(); let count = 0;
  for (const run of task.runs || []) {
    if (!countsForCase(run)) continue;
    const identity = run.bundle_sha256 || run.script_sha256;
    if (!identity || !run.case_id) continue;
    if (hashes.has(run.case_id) && hashes.get(run.case_id) !== identity) count++;
    hashes.set(run.case_id, identity);
  }
  return count;
}

export function nativeDshProcessHtml(task, { historyOpen = false } = {}) {
  if(task.kind==='FROZEN_SCRIPT_RERUN')return `<h3>执行过程</h3><p role="status"><strong>当前阶段：</strong>${esc(taskStage(task, statusLabel(task.status)))}</p><p>本次仅执行冻结脚本，模型调用 ${task.model_calls===0?'0':'未登记'}；不生成、修订脚本，也不产生 DSH 工具过程。</p>`;
  const events = nativeDshPublicEvents(task), recent = events.slice(-20), earlier = events.slice(0, -20);
  const toolErrors = task.runtime?.tool_exit_code_tracking !== true || events.some(event => event.type === 'tool/result' && typeof event.is_error !== 'boolean')
    ? '工具错误：旧记录未完整采集' : `工具错误 ${events.filter(event => event.type === 'tool/result' && event.is_error).length} 次`;
  const approvals = (Array.isArray(task.pending_approvals) ? task.pending_approvals : []).map(item => ({
    id: publicText(item.id || item.approval_id), tool_name: publicText(item.tool_name), purpose: publicText(item.purpose),
  }));
  const rows = values => values.map(event => `<li class="${event.is_error ? 'notice danger' : event.type === 'approval/asked' ? 'notice warning' : ''}"><p><time datetime="${esc(event.at)}">${esc(eventTime(event.at))}</time> · <strong>${esc(event.is_error ? '工具错误' : eventLabels[event.type])}</strong>${event.tool_name ? ` · ${esc(event.tool_name)}` : ''}</p>${event.summary ? `<p class="preserve-text">${esc(event.is_error || isErrorCode(event.summary) ? describeError(event.summary) : event.summary)}</p>` : ''}</li>`).join('');
  return `<h3>执行过程</h3><p role="status"><strong>当前阶段：</strong>${esc(taskStage(task, activeStates.has(task.status) ? '等待运行进度' : statusLabel(task.status)))}</p>
    ${approvals.length ? `<aside class="notice warning" role="status"><strong>等待权限操作（${approvals.length} 项）</strong>${approvals.map(item => `<p>${esc(item.tool_name || '工具操作')} · ${esc(item.purpose || '需要你确认后继续')}</p>`).join('')}<button type="button" class="button primary" data-native-approval title="在原生 dsh 窗口处理本次审批">打开 DSH 处理审批</button></aside>` : ''}
    <p class="muted">工具动作 ${events.filter(event => event.type === 'tool/call').length} 次 · ${toolErrors} · 脚本修订后自测 ${nativeDshRevisionCount(task)} 次</p>
    ${recent.length ? `<ol aria-label="最近执行过程">${rows(recent)}</ol>` : '<p class="muted">尚未收到过程记录。</p>'}
    ${earlier.length ? `<details data-native-events-history${historyOpen ? ' open' : ''}><summary>展开更早过程（${earlier.length} 条）</summary><ol aria-label="更早执行过程">${rows(earlier)}</ol></details>` : ''}
    <p class="muted">展示公开过程说明和工具执行摘要，最多保留最近 500 条。脚本修订次数只按计入用例结果的自测脚本快照变化计算。</p>`;
}

export function nativeDshHistoryFingerprint(tasks) {
  return JSON.stringify(tasks.map(({ elapsed_ms, stage, events, pending_approvals, ...task }) => task));
}

export function updateNativeDshProcess(container, task) {
  const fingerprint = JSON.stringify({ stage: task.stage, status: task.status, events: nativeDshPublicEvents(task), approvals: task.pending_approvals || [], revisions: nativeDshRevisionCount(task), tool_exit_code_tracking: task.runtime?.tool_exit_code_tracking === true });
  if (container.nativeProcessFingerprint === fingerprint) return;
  const historyOpen = container.querySelector?.('[data-native-events-history]')?.open === true;
  container.innerHTML = nativeDshProcessHtml(task, { historyOpen });
  container.nativeProcessFingerprint = fingerprint;
}

export function nativeDshCaseItems(project) {
  return (project.cases || []).flatMap(item => {
    const version = item.versions?.find(row => Number(row.version) === Number(item.current_version));
    return version?.content?.status === 'CONFIRMED' && version.content.case_type === 'UI' && /^[a-f0-9]{64}$/i.test(version.content_sha256 || '')
      ? [{ case_id: item.case_id, case_version: version.version, content_sha256: version.content_sha256,
        external_id: version.content.external_id || item.external_id, title: version.content.title || item.title, content: version.content }] : [];
  });
}

export function nativeDshTaskInput({ items, selected, environmentId, requestId, revisionNotes = '', softwareVersion = '', executionMode = 'BACKGROUND', kind = 'DSH_GENERATION_SELF_TEST' }) {
  if (!['DSH_GENERATION_SELF_TEST', 'REGISTER_EXISTING_DRAFT'].includes(kind)) throw Error('任务模式无效。');
  if (!['BACKGROUND','FOREGROUND'].includes(executionMode)) throw Error('请选择后台或前台执行。');
  const registrationOnly = kind === 'REGISTER_EXISTING_DRAFT';
  const scope = items.filter(item => selected.has(item.case_id));
  if (scope.length !== selected.size) throw Error(`已选 ${selected.size} 条，其中 ${selected.size-scope.length} 条不是已确认的前端用例；请返回用例库核对范围。`);
  if (!scope.length) throw Error('请至少选择一条已确认的前端用例。');
  if (scope.length > 200) throw Error('本次最多选择 200 条用例。');
  if (registrationOnly && scope.length !== 1) throw Error('仅登记模式每次请选择一条现有脚本。');
  if (!registrationOnly && !environmentId) throw Error('请先配置本项目的前端测试环境。');
  if (typeof revisionNotes !== 'string') throw Error('本批修订说明应为文本。');
  const notes = revisionNotes.trim();
  if (notes.length > 8000) throw Error('本批修订说明最多 8000 字符。');
  return { request_id: requestId, items: scope.map(({ case_id, case_version, content_sha256 }) => ({ case_id, case_version, content_sha256 })),
    ...(registrationOnly ? { kind, allow_execution: false } : { environment_id: environmentId, allow_execution: true }), allow_model: true, execution_mode: executionMode,
    ...(softwareVersion.trim() && {software_version: softwareVersion.trim()}),
    ...(notes ? { revision_notes: notes } : {}) };
}

/**
 * 前置预检结果展示。
 *
 * 边界：预检**不阻塞**任务，因此这里只做"提前告知"，不得写成"已阻止""不通过"这类判定语。
 * 没有档案时如实说明是"未启用预检"，不要显示成"检查通过"。
 */
const PREFLIGHT_LABEL = { PASS: '检查通过', WARN: '有提示项', FAIL: '发现问题', SKIPPED: '未启用预检', UNKNOWN: '部分无法判定' };
const PREFLIGHT_CHECK_LABEL = {
  reachability: '目标可达性',
  session: '登录状态',
  targets: '档案目标复核',
};

export function nativeDshPreflightHtml(preflight) {
  if (!preflight) return '';
  if (preflight.static?.status === 'SKIPPED' && !preflight.runtime) {
    return '<p class="muted">本项目尚未提供 <code>module-profile.json</code>，本轮未启用前置预检（不影响任务执行）。</p>';
  }
  const rows = [];
  const staticResult = preflight.static;
  if (staticResult) {
    const detail = staticResult.status === 'SKIPPED'
      ? '未提供模块档案'
      : `档案条目 ${esc(staticResult.targets ?? 0)} 条`;
    rows.push(`<li><span class="badge${staticResult.status === 'FAIL' ? ' warning' : ''}">档案准入：${esc(PREFLIGHT_LABEL[staticResult.status] || staticResult.status)}</span> ${detail}</li>`);
  }
  for (const check of preflight.runtime?.checks ?? []) {
    const label = PREFLIGHT_CHECK_LABEL[check.name] || check.name;
    const extra = check.mismatched?.length ? `（对不上的目标：${esc(check.mismatched.map(m => `${m.name}=${m.matched}`).join('、'))}）` : '';
    rows.push(`<li><span class="badge${check.status === 'FAIL' ? ' warning' : ''}">${esc(label)}：${esc(PREFLIGHT_LABEL[check.status] || check.status)}</span>${extra}</li>`);
  }
  const issues = [...(staticResult?.errors ?? []), ...(preflight.runtime?.errors ?? [])];
  const warnings = [...(staticResult?.warnings ?? []), ...(preflight.runtime?.warnings ?? [])];
  const head = `<p class="muted">前置预检：<strong>${esc(PREFLIGHT_LABEL[preflight.status] || preflight.status)}</strong> · 此处检查环境和页面，测试数据是否满足用例前置条件须另行核对。</p>`;
  const blocks = [];
  if (rows.length) blocks.push(`<ul>${rows.join('')}</ul>`);
  if (issues.length) blocks.push(`<p class="notice danger">需处理：${esc(issues.map(i => describeError(i.detail || i.code)).join('；'))}</p>`);
  if (warnings.length) blocks.push(`<details data-native-preflight-warnings><summary>提示项（${warnings.length}）</summary><ul>${warnings.map(w => `<li><code>${esc(w.code)}</code> ${esc(w.detail ?? '')}</li>`).join('')}</ul></details>`);
  return `${head}${blocks.join('')}`;
}

export const nativeDshArtifactUrl = (projectId, taskId, artifactId) => `/api/case-library/projects/${encodeURIComponent(projectId)}/native-dsh/tasks/${encodeURIComponent(taskId)}/files/${encodeURIComponent(artifactId)}`;

/**
 * 只读对话视图的渲染。
 *
 * 边界：只显示服务端已脱敏并白名单过滤过的条目；思考块不会出现在输入里
 * （服务端在构建阶段就丢弃），这里也不做任何"补全"。
 * 读不到时明确说明原因，绝不用空列表冒充"没有对话"。
 */
const transcriptReasonText = reason => ({
  NATIVE_DSH_NO_PROJECT_SESSION: '本项目尚未建立 dsh 会话，暂时没有可查看的对话。',
  NATIVE_DSH_TRANSCRIPT_NOT_FOUND: '找不到该会话的日志文件；会话可能尚未落盘或已被清理。',
  NATIVE_DSH_TRANSCRIPT_UNSUPPORTED: '该会话日志的存储格式当前无法读取。',
  NATIVE_DSH_TRANSCRIPT_UNREADABLE: '该会话日志存在但读取失败，未展示任何内容。',
  NATIVE_DSH_TRANSCRIPT_UNAVAILABLE: '当前无法读取会话日志存储。',
}[reason] || '当前无法读取该会话的对话记录。');

const TRANSCRIPT_LABEL = { user: '编排方输入', assistant: 'dsh 回复', tool_call: '工具调用', tool_result: '工具结果', turn_start: '回合开始', turn_end: '回合结束' };

// Only construct fixed, local markup from escaped public text. Links, images and
// raw HTML remain text: reading a model reply must not load external resources.
const transcriptInline = value => String(value).split(/(`[^`\n]*`)/g).map(part => part.startsWith('`') && part.endsWith('`')
  ? `<code>${esc(part.slice(1,-1))}</code>` : esc(part).replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>')).join('');
const transcriptCells = line => {
  const cells=[];let cell='',code=false;
  for(let i=0;i<line.length;i++){
    if(line[i]==='\\'&&line[i+1]==='|'){cell+='|';i++;continue;}
    if(line[i]==='`')code=!code;
    if(line[i]==='|'&&!code){cells.push(cell.trim());cell='';}else cell+=line[i];
  }
  cells.push(cell.trim());if(line.trim().startsWith('|'))cells.shift();if(line.trim().endsWith('|'))cells.pop();return cells;
};
const transcriptTableStart = (lines,i) => {
  if(i+1>=lines.length||!lines[i].includes('|'))return false;
  const head=transcriptCells(lines[i]),rule=transcriptCells(lines[i+1]);
  return head.length>1&&head.length===rule.length&&rule.every(cell=>/^:?-{3,}:?$/.test(cell));
};
function transcriptBody(text) {
  const lines=String(text).replace(/\r\n?/g,'\n').split('\n'),html=[];let i=0;
  while(i<lines.length){
    if(!lines[i].trim()){i++;continue;}
    if(/^\s*```/.test(lines[i])){
      const code=[];i++;while(i<lines.length&&!/^\s*```\s*$/.test(lines[i]))code.push(lines[i++]);if(i<lines.length)i++;
      html.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);continue;
    }
    if(transcriptTableStart(lines,i)){
      const head=transcriptCells(lines[i]);i+=2;const rows=[];
      while(i<lines.length&&lines[i].trim()&&lines[i].includes('|')){
        const row=transcriptCells(lines[i]);if(row.length!==head.length)break;
        rows.push(`<tr>${row.map(cell=>`<td>${transcriptInline(cell)}</td>`).join('')}</tr>`);i++;
      }
      html.push(`<div class="native-transcript-table" role="region" aria-label="回复表格，可横向滚动" tabindex="0"><table><thead><tr>${head.map(cell=>`<th scope="col">${transcriptInline(cell)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`);continue;
    }
    const heading=/^\s{0,3}(#{1,6})\s+(.+)$/.exec(lines[i]);
    if(heading){const level=Math.min(6,heading[1].length+2);html.push(`<h${level}>${transcriptInline(heading[2])}</h${level}>`);i++;continue;}
    const list=/^\s*(?:([-+*])\s+|(\d+)\.\s+)(.+)$/.exec(lines[i]);
    if(list){
      const ordered=Boolean(list[2]),tag=ordered?'ol':'ul',items=[];
      while(i<lines.length){const row=/^\s*(?:([-+*])\s+|(\d+)\.\s+)(.+)$/.exec(lines[i]);if(!row||Boolean(row[2])!==ordered)break;items.push(`<li>${transcriptInline(row[3])}</li>`);i++;}
      const start=ordered&&Number(list[2])>1?` start="${Math.min(Number(list[2]),2147483647)}"`:'';html.push(`<${tag}${start}>${items.join('')}</${tag}>`);continue;
    }
    const paragraph=[lines[i++]];
    while(i<lines.length&&lines[i].trim()&&!/^\s*(?:```|#{1,6}\s|[-+*]\s|\d+\.\s)/.test(lines[i])&&!transcriptTableStart(lines,i))paragraph.push(lines[i++]);
    html.push(`<p>${paragraph.map(transcriptInline).join('<br>')}</p>`);
  }
  return `<div class="native-transcript-body">${html.join('')}</div>`;
}
const transcriptWhen = turn => {
  if (turn.at == null || turn.at === '') return '';
  const numeric = typeof turn.at === 'number' || (typeof turn.at === 'string' && /^-?\d+(?:\.\d+)?$/.test(turn.at.trim()));
  const date = numeric ? new Date(Number(turn.at)) : null;
  if (date && Number.isFinite(date.getTime())) return `<small class="muted">北京时间 ${esc(date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }))}</small>`;
  return `<small class="muted">${esc(formatTimestamp(turn.at))}</small>`;
};
const transcriptReply = turn => `${transcriptBody(turn.text)}<details class="native-transcript-raw"><summary>查看原始回复</summary><pre class="preserve-text">${esc(turn.text)}</pre></details>`;

export function nativeDshTranscriptHtml(transcript) {
  if (!transcript || transcript.available !== true) {
    return `<p class="notice">${esc(transcriptReasonText(transcript?.reason))}</p>`;
  }
  const turns = Array.isArray(transcript.turns) ? transcript.turns : [];
  const integrity = transcript.integrity || {};
  const truncated = integrity.truncated === true;
  const head = `<p class="muted">会话 <code>${esc(transcript.session_id || '未知')}</code> · 共 ${turns.length} 条可展示记录 · 读取 ${esc(integrity.framesDecoded ?? 0)}/${esc(integrity.frames ?? 0)} 帧` +
    `${truncated ? ` · <strong>日志未完整解出（${esc(integrity.reason ? describeError(integrity.reason) : '未知原因')}），以下内容可能不完整</strong>` : ''}</p>`;
  if (!turns.length) return `${head}<p class="muted">该会话没有可展示的对话记录。</p>`;
  const rows = turns.map(turn => {
    const label = TRANSCRIPT_LABEL[turn.role] || turn.type;
    const when = transcriptWhen(turn);
    if (turn.role === 'tool_call') {
      return `<details class="native-transcript-technical" data-native-transcript-entry="${esc(turn.seq)}"><summary><span class="badge">${esc(label)}</span> ${esc(turn.tool || '未命名工具')} ${when}</summary><pre class="preserve-text">${esc(turn.arguments_preview || '')}</pre></details>`;
    }
    if (turn.role === 'tool_result') {
      return `<details class="native-transcript-technical" data-native-transcript-entry="${esc(turn.seq)}"><summary><span class="badge${turn.is_error ? ' warning' : ''}">${esc(label)}${turn.is_error ? '（错误）' : ''}</span> ${esc(turn.tool || '')} ${when}</summary><pre class="preserve-text">${esc(turn.result_preview || '')}</pre></details>`;
    }
    if (turn.role === 'assistant') {
      if (!turn.text) return `<p class="muted">${esc(label)} ${when}</p>`;
      return `<article class="transcript-entry"><p><span class="badge">${esc(label)}</span> ${when}</p>${transcriptReply(turn)}</article>`;
    }
    return `<details class="native-transcript-technical" data-native-transcript-entry="${esc(turn.seq)}"><summary><span class="badge">${esc(label)}</span> ${when}</summary>${turn.text?`<pre class="preserve-text">${esc(turn.text)}</pre>`:'<p class="muted">此记录没有文本内容。</p>'}</details>`;
  });
  const historyRows=[];let technical=[];
  const flushTechnical=()=>{if(technical.length){historyRows.push(`<details class="native-transcript-technical-group"><summary>技术记录（${technical.length} 条）</summary>${technical.join('')}</details>`);technical=[];}};
  turns.forEach((turn,index)=>{if(turn.role==='assistant'){flushTechnical();historyRows.push(rows[index]);}else technical.push(rows[index]);});
  flushTechnical();
  const latestIndex=turns.findLastIndex(turn=>turn.role==='assistant'&&typeof turn.text==='string'&&turn.text.trim());
  const input=latestIndex<0?null:turns.slice(0,latestIndex).findLast(turn=>turn.role==='user'&&turn.text);
  const latest=latestIndex<0?'<p class="notice">本次读取尚无可展示的 dsh 回复，可在下方会话记录中核对输入和工具记录。</p>':
    `<section class="native-transcript-latest" data-native-transcript-latest tabindex="-1" aria-label="本次读取的最新 dsh 回复"><h3>本次读取的最新 dsh 回复</h3><p>${transcriptWhen(turns[latestIndex])}</p>`+
    `${input?`<details class="native-transcript-input"><summary>查看对应输入</summary><pre class="preserve-text">${esc(input.text)}</pre></details>`:''}${transcriptReply(turns[latestIndex])}</section>`;
  return `${head}${latestIndex<0?'':'<p><button type="button" class="button small" data-native-transcript-jump>跳到最新回复</button></p>'}${latest}`+
    `<details class="native-transcript-history" open><summary>会话记录（${turns.length} 条，按原始时间顺序）</summary>`+
    `<p class="muted">dsh 回复默认展开；编排输入、工具调用与回合事件按原顺序收在技术记录中。</p><div class="native-transcript-history-body" tabindex="0" role="region" aria-label="DSH 会话记录">${historyRows.join('')}</div></details>`;
}

function errorHtml(error, context) {
  if (!error) return '';
  const text = String(typeof error === 'string' ? error : error.message || error.code || JSON.stringify(error))
    .replace(/\u001b\][\s\S]*?(?:\u0007|\u001b\\)/g, '').replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g, '').replace(/\u001b[@-_]/g, '').trim();
  const code = errorCode(error);
  const summary = text.split(/\r?\n/).find(line => line.trim())?.trim() || '未知错误';
  return `<p class="notice danger">${esc(errors[summary] || describeError(code || summary, context))}</p><details data-native-error-detail><summary>完整错误</summary><pre class="preserve-text">${esc(code && !text.includes(code) ? code + '\n' + text : text)}</pre></details>`;
}

export function nativeDshDiagnosticsHtml(task, projectId, { compact = false } = {}) {
  const taskId = task.id || task.task_id;
  if (task.project_id && task.project_id !== projectId) return '';
  const token = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,119}$/.test(value) ? value : null;
  const entries = (Array.isArray(task.diagnostics) ? task.diagnostics : []).filter(item =>
    item?.schema === 'workbench/native-dsh-task-diagnostic-v1' && item.project_id === projectId &&
    item.task_id === taskId && token(item.phase) && typeof item.summary === 'string').slice(-20).map(item => ({
      at: typeof item.at === 'string' ? item.at.slice(0, 80) : '', phase: item.phase,
      update_phase: ['LOAD', 'CHANGE', 'SAVE', 'CLONE'].includes(item.update_phase) ? item.update_phase : null,
      code: token(item.code) || token(item.summary), summary: item.summary.slice(0, 1200),
    }));
  const latest = entries.at(-1);
  if (compact && (task.error || latest)) {
    const cause = task.error || latest.code || latest.phase;
    return `<span data-native-diagnostic-summary>${esc(describeError(cause, { disk_budget: task.disk_budget }))}</span>`;
  }
  if (!latest) return '';
  const detail = item => `<p>阶段：<code>${esc(item.phase)}</code>${item.update_phase ? ` · 更新环节：<code>${esc(item.update_phase)}</code>` : ''} · 错误码：<code>${esc(item.code || '未登记')}</code></p><p class="preserve-text">${esc(item.summary)}</p>${item.at ? `<p class="muted"><time datetime="${esc(item.at)}">${esc(formatTimestamp(item.at))}</time></p>` : ''}`;
  return `<aside class="notice danger" data-native-task-diagnostics><strong>任务故障诊断</strong>${detail(latest)}${entries.length > 1 ? `<h4>更早诊断（${entries.length - 1} 条）</h4>${entries.slice(0, -1).reverse().map(detail).join('')}` : ''}</aside>`;
}

function artifactsHtml(projectId, taskId, artifacts = [], scriptSha256) {
  const mainScript = scriptSha256 ? artifacts.find(item => item.kind === 'script' && item.sha256 === scriptSha256) : null;
  const primary = artifacts.filter(item => /screenshot|image|video/i.test(item.kind || '') || item === mainScript);
  const visible = primary.map(item => {
    const url = nativeDshArtifactUrl(projectId, taskId, item.id), name = esc(item.name || item.kind || '运行文件');
    if (/video/i.test(item.kind || '')) return `<div class="execution-media"><video controls preload="metadata" src="${url}" aria-label="${name}"></video><a href="${url}" target="_blank" rel="noreferrer">${name}</a></div>`;
    if (/screenshot|image/i.test(item.kind || '')) return `<a href="${url}" target="_blank" rel="noreferrer">查看截图：${name}</a>`;
    return `<a href="${url}" target="_blank" rel="noreferrer">主测试脚本：${name}</a>`;
  }).join(' · ');
  const allFiles = artifacts.map(item => `<li><a href="${nativeDshArtifactUrl(projectId, taskId, item.id)}" target="_blank" rel="noreferrer">${esc(item.relative_path || item.name || item.kind || '运行文件')}</a></li>`).join('');
  return `${visible ? `<div class="actions">${visible}</div>` : ''}${artifacts.length ? `<details data-native-all-files><summary>全部文件（${artifacts.length}）</summary><ul>${allFiles}</ul></details>` : ''}`;
}

function runHtml(run, task, projectId) {
  const counted = countsForCase(run);
  const purpose = run.purpose === 'diagnostic' ? '诊断执行（不计用例结果）'
    : run.purpose === 'case' ? counted ? '用例执行' : '用例执行（不计用例结果）'
      : '未归类执行（不计用例结果）';
  const badge = run.status === 'PASSED' ? counted ? ' success' : '' : ' warning';
  return `<article class="preview-item"><header><strong>${esc(run.external_id || task.items?.find(item => item.case_id === run.case_id)?.external_id || run.case_id || run.id)}</strong><span class="badge${badge}">${counted ? '' : '执行状态：'}${esc(statusLabel(run.status))}</span></header>
    <p><strong>${purpose}</strong></p>${errorHtml(run.error)}<p class="muted">运行 ${esc(run.id)} · ${task.kind==='FROZEN_SCRIPT_RERUN' || run.execution_kind==='FROZEN_SCRIPT_RERUN'?'原脚本复跑（无模型）':'生成期自测'}${run.entry ? ` · 入口：<code>${esc(run.entry)}</code>` : ''}</p>${artifactsHtml(projectId, task.id, run.artifacts, run.script_sha256)}</article>`;
}

export function nativeDshResultSummary(task) {
  const selectedItems=Array.isArray(task.items)?task.items:[];
  if(!selectedItems.length)return '本任务所选用例范围未取得，无法生成结果摘要。';
  const selectedIds=new Set(selectedItems.map(item=>item.case_id)),taskId=task.id||task.task_id,attemptsByCase=new Map();
  for(const run of Array.isArray(task.runs)?task.runs:[]){
    if(run?.purpose==='diagnostic'||!selectedIds.has(run.case_id))continue;
    if(run?.task_id!=null&&taskId!=null&&String(run.task_id)!==String(taskId))continue;
    if(!attemptsByCase.has(run.case_id))attemptsByCase.set(run.case_id,[]);
    attemptsByCase.get(run.case_id).push(run);
  }
  const runTime=run=>{
    const value=run?.finished_at||run?.started_at||run?.created_at;
    const text=typeof value==='string'?value.trim():'';
    if(!text||!validTimestamp(text)||!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text))return null;
    const time=Date.parse(text);
    return Number.isFinite(time)?time:null;
  };
  const counts=new Map(), evidence=new Map();
  for(const item of selectedItems){
    const attempts=attemptsByCase.get(item.case_id)||[],times=attempts.map(runTime);
    const ordered=times.every(Number.isFinite)
      ? attempts.map((run,index)=>({run,index,time:times[index]})).sort((a,b)=>a.time-b.time||a.index-b.index).map(entry=>entry.run)
      : attempts;
    const run=ordered.at(-1),formal=run&&countsForCase(run);
    const label=!run?'结果未取得':!formal?'未核验/结果待核实':labels[run.status]?statusLabel(run.status):'结果未取得';
    counts.set(label,(counts.get(label)||0)+1);
    const state=!run?'未取得':!formal?'待核验':run.evidence_status==='COMPLETE'?'完整':run.evidence_status==='INCOMPLETE'?'不完整':'未取得';
    evidence.set(state,(evidence.get(state)||0)+1);
  }
  return `本任务所选 ${selectedItems.length} 条，记录的执行结果：${[...counts].map(([label,count])=>`${label} ${count} 条`).join('、')}；记录的证据状态：${[...evidence].map(([label,count])=>`${label} ${count} 条`).join('、')}。记录状态尚需结合实际证据核对，请查看测试记录。`;
}

export function nativeDshTaskHtml(task, projectId, { open = false } = {}) {
  const active = activeStates.has(task.status), id = esc(task.id), runs = task.runs || [];
  const registrationOnly = task.kind === 'REGISTER_EXISTING_DRAFT';
  const handled = (task.items || []).filter(item => runs.some(run=>run.case_id===item.case_id && run.counts_for_case) || (task.drafts || []).some(draft=>draft.case_id===item.case_id && draft.draft_status==='BLOCKED_PRECONDITION')).length;
  return `<details class="panel" data-native-task="${id}"${open ? ' open' : ''}><summary>${esc(formatTimestamp(task.created_at))} · ${esc(registrationOnly && task.status === 'COMPLETED' ? '登记完成 · 未运行' : statusLabel(task.status))} · ${(task.items || []).length} 条用例 · <span data-native-elapsed="${id}">${duration(elapsed(task))}</span></summary><div class="panel-body">
    ${registrationOnly ? '<p class="notice">仅登记已有脚本，未运行不计通过。独立登记会话只使用现有源包副本；登记仍会调用外部模型核对稿件。本次没有执行证据，已有运行结果保留。</p>' : ''}
    ${!registrationOnly ? `<p>执行方式：${task.execution_mode === 'BACKGROUND' ? '后台 · 页面录像' : '前台 · 整窗录像'}</p>` : ''}
    ${task.batch_progress ? `<p role="status"><strong>自动分批进度：第 ${esc(task.batch_progress.current)} / ${esc(task.batch_progress.total)} 批</strong> · 总计 ${esc(task.batch_progress.submitted_cases)} 条 · 完成后自动结束</p>` : ''}
    ${!registrationOnly ? `<p role="status">用例处理进度：${handled}/${(task.items || []).length} 条 · ${esc(taskStage(task, statusLabel(task.status)))}</p>` : ''}
    <p><strong>结果摘要：</strong>${esc(nativeDshResultSummary(task))}</p><p class="muted">按本任务所选用例的最新非诊断执行记录汇总；未归类或不能确认计入结果的较新记录标为“未核验/结果待核实”，不回退采用较早结果。记录状态与证据状态分别展示。</p>
    ${errorHtml(task.error, task)}${nativeDshDiagnosticsHtml(task, projectId)}
    ${typeof task.revision_notes === 'string' && task.revision_notes ? `<details data-native-revision-notes><summary>本批修订说明（提交时记录）</summary><pre class="preserve-text">${esc(task.revision_notes)}</pre></details>` : ''}
    ${task.preflight ? `<details data-native-preflight><summary>前置预检（不阻塞执行）</summary>${nativeDshPreflightHtml(task.preflight)}</details>` : ''}
    ${task.status === 'STOP_UNCONFIRMED' ? '<p class="notice warning">尚未确认运行进程已停止，暂不能启动新任务或重启工作台。已有结果与证据仍可查看。</p>' : ''}
    ${active ? `<button type="button" class="button" data-native-stop="${id}" ${['STOPPING', 'STOP_UNCONFIRMED'].includes(task.status) ? 'disabled' : ''}>${task.status === 'STOP_UNCONFIRMED' ? '等待停止确认' : task.status === 'STOPPING' ? '正在停止…' : '停止本批'}</button>` : ''}
    <section data-native-process="${id}">${nativeDshProcessHtml(task)}</section>
    <p class="muted">${(task.items || []).map(item => `${esc(item.external_id || item.case_id)}：${esc(statusLabel(item.status))}`).join(' · ')}</p>
    ${(task.drafts || []).filter(draft => draft.schema === 'workbench/native-dsh-draft-v1' && draft.project_id === projectId && draft.task_id === task.id).map(draft => `<details data-native-draft="${esc(draft.id)}"><summary>${esc(draft.external_id)} · ${draft.draft_status === 'BLOCKED_PRECONDITION' ? '前置阻塞 · 未执行' : '稿件已登记 · 未执行'}</summary><p>仅保存稿件；未执行、不计通过，没有执行证据，人工首审未登记。</p>${draft.blocker ? `<p class="notice warning">DSH 报告（未独立核验）：${esc(describeError(draft.blocker.summary || draft.blocker.code))}</p>` : ''}<p>脚本 SHA-256：<code>${esc(draft.script_sha256)}</code></p><p>文件包 SHA-256：<code>${esc(draft.bundle_sha256)}</code></p>${artifactsHtml(projectId, task.id, draft.artifacts, draft.script_sha256)}</details>`).join('')}
    ${runs.length ? runs.map(run => runHtml(run, task, projectId)).join('') : '<p class="muted">尚未收到程序执行记录。</p>'}
    ${task.artifacts?.length ? `<div>任务文件：${artifactsHtml(projectId, task.id, task.artifacts)}</div>` : ''}
    ${(task.completion_receipts || []).length ? `<details><summary>收尾与证据保存记录</summary>${task.completion_receipts.map(receipt=>`<p>第 ${esc(receipt.batch_number)} 批 · 已保存 ${esc(formatTimestamp(receipt.finished_at))}${receipt.artifact ? ` · <a href="${nativeDshArtifactUrl(projectId,task.id,receipt.artifact.id)}" target="_blank" rel="noreferrer">本批定位经验</a>` : ''}</p>`).join('')}</details>` : ''}
    ${task.reply ? `<details><summary>dsh 任务说明</summary><pre class="preserve-text">${esc(task.reply)}</pre></details>` : ''}
    <details><summary>任务与会话编号</summary><p>任务：${id}<br>${registrationOnly ? '独立登记会话' : '项目会话'}：${esc(task.session_id || '尚未建立')}</p></details>
  </div></details>`;
}

export async function renderNativeDsh({ project, signal, query = new URLSearchParams(), showPage, isCurrent = () => true }) {
  const projectId = project.project_id, base = `#/projects/${encodeURIComponent(projectId)}`, endpoint = `/api/case-library/projects/${encodeURIComponent(projectId)}`;
  const items = nativeDshCaseItems(project), selected = projectCaseSelection(project.project_id, project.cases, query);
  const resumeTaskId = query.get('resume_task');
  let resumeLoading = Boolean(resumeTaskId), resumeApplied = false, resumeBanner = null;
  if (resumeLoading) selected.clear();
  let disposed = false, sending = false, data = null, environment = null, authSession = null, preparationState = 'loading', requestIdentity = null, ambiguousIdentity = null, confirmedIdentity = null, historyFingerprint = '', stateRevision = 0;
  let timer, refreshing = false, refreshAgain = null, retryDelay = 0, refreshNotice = '';
  const controllers = new Set(), live = () => !disposed && !signal?.aborted && isCurrent();
  const dispose = () => { disposed = true; clearTimeout(timer); for (const controller of controllers) controller.abort(); controllers.clear(); };
  signal?.addEventListener('abort', dispose, { once: true });
  const request = async (url, options = {}, timeout = 20000) => {
    if (!['GET','HEAD'].includes((options.method || 'GET').toUpperCase())) return api(url, { ...options, signal: AbortSignal.timeout(timeout) });
    const controller = new AbortController(); controllers.add(controller);
    try { return await api(url, { ...options, signal: AbortSignal.any([controller.signal, signal, AbortSignal.timeout(timeout)].filter(Boolean)) }); }
    finally { controllers.delete(controller); }
  };
  showPage(`<div class="page-heading native-launch-heading"><div><h1>开始前端测试</h1><p>选择用例并确认执行方式，再开始生成脚本和自测。本入口与普通脚本生成分别检查服务条件；下方准备状态仅反映本入口的当前检查，实际启动时仍需校验。</p></div><div class="actions"><a class="button" data-nav href="${base}">返回工作台</a><a class="button" data-nav href="${base}/batches">测试记录</a></div></div>
    <section id="native-current" aria-label="当前测试进度" aria-live="polite"></section>
    <section class="panel native-test-toolbar" aria-label="测试准备状态"><div class="panel-body"><div class="native-readiness"><div><span>准备状态</span><p id="native-ready" role="status">正在检查测试准备…</p></div><div class="actions"><button class="button small" id="native-refresh" type="button">重新检查</button><a class="button small" data-nav href="${base}/auth">环境与登录</a></div></div><div class="actions native-login-actions"><button class="button" id="native-login-open" hidden>打开登录窗口</button><button class="button" id="native-login-check" hidden>我已登录，检查状态</button></div><p id="native-auth-detail" class="muted" role="status" aria-live="polite" hidden></p><div id="native-error" role="alert"></div></div></section>
    <p id="native-resume-notice" class="notice" role="status" hidden></p>
    <p id="native-fresh-notice" class="notice warning" hidden></p>
    <section class="panel" id="native-account-panel" hidden aria-label="用例需要的账号"><div class="panel-header"><h2>用例需要的账号</h2></div><div class="panel-body"><p>根据所选用例中的登录和切换步骤准备。请在各账号的专用窗口登录，核对账号和租户后确认。</p><div id="native-account-list"></div><p id="native-account-notice" role="status"></p></div></section>
    <section class="panel native-launch-panel"><div class="panel-body">
      <section class="native-context" aria-label="本次测试上下文"><div><span>测试环境</span><p id="native-environment">正在读取…</p></div><div><span>项目会话</span><p id="native-session" role="status">正在读取…</p></div></section>
      <section class="native-launch-section" aria-labelledby="native-scope-title"><div class="native-section-heading"><div><span>1</span><h2 id="native-scope-title">选择测试范围</h2></div><strong id="native-selection-count">符合条件 ${items.length} 条 · 本次所选 ${selected.size} 条</strong></div><p id="native-mode-description">生成或修订脚本，并在真实浏览器中自测。</p><div class="actions native-scope-actions"><button class="button small" id="native-select-all" type="button">选择全部（${items.length}）</button><button class="button small" id="native-select-none" type="button">清空选择</button></div>
      <p id="native-scope-warning" class="notice warning" hidden></p><details class="native-case-selector" open><summary>已确认的前端用例（${items.length} 条）</summary><div class="table-wrap"><table class="pw-table"><thead><tr><th>选择</th><th>测试用例</th><th>版本</th></tr></thead><tbody>${items.map(item => `<tr><td><input type="checkbox" data-native-case="${esc(item.case_id)}" aria-label="选择 ${esc(item.external_id || item.title)}"${selected.has(item.case_id) ? ' checked' : ''}></td><td><small>${esc(item.external_id)}</small><strong>${esc(item.title)}</strong></td><td>v${esc(item.case_version)}</td></tr>`).join('')}</tbody></table></div></details>
      ${items.length ? '' : '<p>暂无已确认的前端用例。请先导入并确认用例正文。</p>'}</section>
      <section class="native-launch-section native-execution-section" aria-labelledby="native-execution-title"><div class="native-section-heading"><div><span>2</span><h2 id="native-execution-title">确认执行方式</h2></div></div><div class="native-execution-options"><label class="field"><span>浏览器执行方式</span><select id="native-execution-mode"><option value="BACKGROUND" selected>后台执行（推荐）</option><option value="FOREGROUND">前台执行（可观看浏览器）</option></select></label><label class="field">被测版本（可选，回传 CodeGate 作为构建号）<input id="native-software-version" maxlength="160"></label><p>后台尝试保存页面录像；前台尝试保存整窗录像。录像采集可能失败，实际状态以结果页面为准。任务完成后自动结束。</p></div><details class="native-advanced-options"><summary>高级设置</summary><label class="field"><span>任务模式</span><select id="native-task-kind"><option value="DSH_GENERATION_SELF_TEST">生成脚本并自测</option><option value="REGISTER_EXISTING_DRAFT">仅登记现有稿件</option></select></label><label class="field"><span>本批修订说明（可选）</span><textarea id="native-revision-notes" rows="4" maxlength="8000" placeholder="写明本批需要修订的用例与要求"></textarea></label><p class="muted">修订说明最多 8000 字符，将随本批任务保存。</p><p class="muted">整批任务不设总时限。单条用例执行、等待审批或长时间没有执行进展时仍可能超时。</p></details></section>
      <div id="native-data-reminder" class="notice warning" hidden></div>
      <section class="native-launch-section" aria-labelledby="native-confirm-title"><div class="native-section-heading"><div><span>3</span><h2 id="native-confirm-title">提交前审阅</h2></div></div><p id="native-submit-review">请核对所选范围与执行方式。</p><label class="setup-consent"><input type="checkbox" id="native-submit-confirm"> 我已核对所选范围、执行方式与模型费用提示，确认提交。</label></section>
    </div><footer class="native-launch-footer"><div><strong id="native-start-summary">已选择 ${selected.size} 条用例</strong><p id="native-start-blocker" class="native-start-blocker" role="status" hidden></p><button type="button" class="button small" id="native-fix-account" hidden>去处理待准备账号</button><span id="native-start-note">开始后${modelCostNotice}随后访问已配置的测试环境执行自测。</span></div><button class="button primary" id="native-start" aria-describedby="native-start-blocker native-start-note" disabled>开始测试</button><button class="button" id="native-start-all" disabled hidden>全部开始</button></footer></section>
    <details class="panel"><summary>历史任务与故障诊断（保留原始结果）</summary><p class="muted">用例结果、脚本与证据集中在<a data-nav href="${base}/batches">测试记录</a>；以下为历史任务的原始过程，诊断不计用例通过。</p><div id="native-history"></div></details>
    <details class="panel"><summary>DSH 会话与公开对话</summary><button type="button" class="button" id="native-open-session" disabled>在 dsh 中打开此会话</button><p class="muted">只读展示实际输入与公开回复，不会调用模型或新建会话。</p>
    <div class="actions"><button class="button" id="native-transcript-load" type="button" disabled>查看对话</button></div>
    <div id="native-transcript"><p class="muted">点击“查看对话”读取本项目会话记录。</p></div></details>`);
  if (!live()) return dispose;
  const node = selector => document.querySelector(selector);
  const taskKind = () => node('#native-task-kind').value || 'DSH_GENERATION_SELF_TEST';
  const sessionForEnvironment = (session,env) => session?.project_id===projectId&&session?.environment_id===env?.ui_environment_id&&session?.role===env?.ui?.auth_role?session:null;
  const active = () => Boolean(data?.active_task_id) || (data?.tasks || []).some(task => activeStates.has(task.status));
  const busy = () => active() || data?.runtime_busy === true;
  let accountSessions = [], accountFingerprint = '', accountPending = false;
  const bindings = new Map();
  const selectedItems = () => items.filter(item => selected.has(item.case_id));
  const plan = () => selectedAccountPlan(selectedItems());
  const accountName = slot => slot.account || (bindings.get(slot.key) || '').trim();
  const preparedAccounts = () => plan().map(slot => {
    const account = accountName(slot), session = accountSessions.find(s => s.account === account);
    return { key: slot.key, account, session_version: session?.status === 'VALID' ? session.session_version : null };
  });
  const paintAccounts = (slots, visible) => {
    const panel = node('#native-account-panel');
    if (!panel) return;
    panel.hidden = !visible;
    const fingerprint = JSON.stringify([slots, accountSessions, accountPending, slots.map(slot=>{
      const name = accountName(slot);
      return name ? accountSessions.find(s=>s.account===name)?.account || '未登录' : null;
    })]);
    if (!visible || fingerprint === accountFingerprint) return;
    accountFingerprint = fingerprint;
    const focused = document.activeElement;
    const editingIndex = focused?.dataset?.accountName;
    const caret = editingIndex === undefined ? null : [focused.selectionStart, focused.selectionEnd];
    node('#native-account-list').innerHTML = slots.map((slot, index) => {
      const name = accountName(slot), s = accountSessions.find(value => value.account === name);
      const valid = s?.status === 'VALID';
      const status = valid ? (s.identity_confirmation === 'MANUAL' ? '人工确认身份' : '已核验身份') : s?.status === 'AWAITING_LOGIN' ? '等待登录确认' : s ? '需要重新登录' : '待登录';
      return `<div class="test-account-row" data-account-slot="${index}"><div><strong>${esc(slot.label)}</strong><p>${esc(slot.cases.join('、'))} · ${esc(name ? status : '待指定账号')}</p></div>${slot.account ? '' : `<label>此身份的账号 <input data-account-name="${index}" list="native-known-accounts" maxlength="80" value="${esc(name)}" placeholder="选择已登录账号或填写账号"></label>`}<div class="actions"><button type="button" class="button small" data-account-op="focus" data-index="${index}" ${accountPending?'disabled':''}>打开登录窗口</button><button type="button" class="button small" data-account-op="check" data-index="${index}" ${accountPending||!s?'disabled':''}>我已核对账号与租户</button></div></div>`;
    }).join('') + `<datalist id="native-known-accounts">${accountSessions.filter(s=>s.status==='VALID').map(s=>`<option value="${esc(s.account)}"></option>`).join('')}</datalist>`;
    if (caret) {
      const input = node(`[data-account-name="${editingIndex}"]`);
      input?.focus({preventScroll:true});
      input?.setSelectionRange(...caret);
    }
  };
  const reviewIdentity = () => JSON.stringify({
    accountBindings: taskKind() === 'REGISTER_EXISTING_DRAFT' || !environment?.ui?.auth_required ? [] : preparedAccounts(),
    selected:[...selected].sort(),
    scope:items.filter(item=>selected.has(item.case_id)).map(({case_id,case_version,content_sha256})=>({case_id,case_version,content_sha256})),
    environment,
    softwareVersion:node('#native-software-version').value,
    executionMode:node('#native-execution-mode').value || 'BACKGROUND',
    kind:taskKind(),
    revisionNotes:node('#native-revision-notes').value,
  });
  const update = () => {
    if (!live()) return;
    if (resumeTaskId) {
      const notice = node('#native-resume-notice');
      notice.hidden = false;
      notice.className = resumeBanner?.warning ? 'notice warning' : 'notice';
      notice.textContent = resumeLoading ? '正在核对上次任务的未执行用例…' : resumeBanner.text;
    }
    const registrationOnly = taskKind() === 'REGISTER_EXISTING_DRAFT';
    const registrationScopeInvalid = registrationOnly && selected.size !== 1;
    const needsLogin = !registrationOnly && environment?.ui?.auth_required === true;
    const chosenItems = selectedItems();
    const dataReminder = node('#native-data-reminder');
    if (dataReminder) {
      const prior = new Map();
      for (const task of [...(data?.tasks || [])].sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)))) {
        if (task.kind === 'REGISTER_EXISTING_DRAFT' || task.environment_id !== environment?.ui_environment_id) continue;
        const drafts = new Map((task.drafts || []).map(draft=>[draft.case_id,draft]));
        const runs = new Map((task.runs || []).filter(r=>r.purpose==='case' && r.counts_for_case).map(r=>[r.case_id,r]));
        for (const item of task.items || []) {
          const key = item.case_id + ':' + item.content_sha256;
          if (prior.has(key)) continue;
          const run = runs.get(item.case_id);
          const failedData = run?.status==='FAILED' && run.failure_category==='MISSING_TEST_DATA';
          prior.set(key,failedData ? {code:'MISSING_AUTHORIZED_TEST_DATA',summary:'上次正式断言未取得必需数据，详见该用例的失败步骤。'} : item.status === 'NOT_RUN' ? drafts.get(item.case_id)?.blocker : null);
        }
      }
      const missing = chosenItems.filter(item=>prior.get(item.case_id+':'+item.content_sha256)?.code === 'MISSING_AUTHORIZED_TEST_DATA');
      dataReminder.hidden = registrationOnly || !missing.length;
      dataReminder.textContent = missing.length ? '上次测试记录显示，所选用例中有 '+missing.length+' 条缺少测试数据（'+missing.map(row=>row.external_id).join('、')+'）。请在提交前核对。'+prior.get(missing[0].case_id+':'+missing[0].content_sha256).summary : '';
    }
    const freshCases = needsLogin ? chosenItems.filter(item => caseAccountPlan(item.content).fresh.length) : [];
    const freshNotice = node('#native-fresh-notice');
    if (freshNotice) {
      freshNotice.hidden = !freshCases.length;
      freshNotice.textContent = freshCases.length ? '需现场验证登录：' + freshCases.map(item => item.external_id).join('、') + '。预先登录不能验证这些步骤的预期结果。' : '';
    }
    const slots = needsLogin ? plan() : [];
    const fallbackLogin = needsLogin && selectedItems().some(item => !caseAccountPlan(item.content).slots.length && !caseAccountPlan(item.content).fresh.length);
    const pendingAccounts = slots.map((slot,index) => {
      const account = accountName(slot);
      const session = accountSessions.find(s=>s.account===account);
      if (session?.status === 'VALID' && session.session_version) return null;
      const hint = !account ? `请为“${slot.label}”指定账号` : session?.status === 'AWAITING_LOGIN' ? `${account} 等待登录确认` : `${account} 需要登录并确认`;
      return {index, hint:slot.cases.join('、')+' · '+hint};
    }).filter(Boolean);
    const namedReady = !pendingAccounts.length;
    const loginReady = !needsLogin || (namedReady && (!fallbackLogin || authSessionValid(authSession)) && (selected.size > 0 || authSessionValid(authSession)));
    paintAccounts(slots, slots.length > 0);
    const targetAvailable = (environment?.ui_environment_id || environment?.ui?.id) &&
      (environment?.ui?.ready !== false || environment.ui.readiness_deferred);
    const ready = preparationState === 'ready' && data?.available === true && loginReady && (registrationOnly || targetAvailable);
    const identity=reviewIdentity(),confirmation=node('#native-submit-confirm');
    if(confirmedIdentity!==null&&confirmedIdentity!==identity){
      confirmedIdentity=null;
      confirmation.checked=false;
    }
    if(registrationScopeInvalid){confirmedIdentity=null;confirmation.checked=false;}
    const confirmed=confirmation.checked&&confirmedIdentity===identity;
    const transcriptButton = node('#native-transcript-load');
    if (transcriptButton) {
      // 读取对话不需要 Host 在线（直接读日志），因此只以"有没有会话"为条件。
      transcriptButton.disabled = !data?.session_id;
      transcriptButton.title = data?.session_id ? '读取本项目会话的输入与回复' : '本项目尚未建立 dsh 会话';
    }
    const unavailable = [...selected].filter(id=>!items.some(item=>item.case_id===id)).length;
    const environmentName=preparationState==='loading'?'正在读取':!environment?'状态未取得':environment.ui?.name || '当前已保存前端环境';
    node('#native-submit-review').textContent=registrationOnly
      ? registrationScopeInvalid
        ? `仅登记模式每次只能选择 1 条用例；当前已选 ${selected.size} 条。请${selected.size ? '取消多余选择，仅保留一条' : '选择一条'}后再审阅确认；确认和提交已停用。`
        : '本次登记 1 条用例；执行方式：仅登记现有稿件，不执行，浏览器后台/前台设置不适用。登记仍会调用外部模型核对稿件。'
      : `本次所选 ${selected.size} 条用例；执行方式：${node('#native-execution-mode').value==='FOREGROUND'?'前台执行（整窗录像）':'后台执行（页面录像）'}；测试环境：${environmentName}。`;
    confirmation.disabled=sending||busy()||!selected.size||Boolean(unavailable)||registrationScopeInvalid;
    node('#native-scope-warning').hidden = !unavailable;
    node('#native-scope-warning').textContent = `已保留所选 ${selected.size} 条，其中 ${unavailable} 条尚不是已确认的前端用例。请返回用例库核对，或明确改选全部可测试用例。`;
    node('#native-start').disabled = resumeLoading || sending || !ready || busy() || !selected.size || !!unavailable || registrationScopeInvalid || !confirmed;
    node('#native-start').textContent = sending ? '正在提交…' : `${registrationOnly ? '登记现有稿件' : '开始测试'}${selected.size ? `（${selected.size} 条）` : ''}`;
    node('#native-start-all').hidden = true;
    node('#native-start-all').disabled = resumeLoading || sending || !ready || busy() || !items.length;
    node('#native-start-all').textContent = `全部开始（${items.length} 条）`;
    node('#native-selection-count').textContent = `符合条件 ${items.length} 条 · 本次所选 ${selected.size} 条`;
    node('#native-start-summary').textContent = busy() ? '已有任务正在执行' : selected.size ? `本次所选 ${selected.size} 条用例` : '请先选择要测试的用例';
    node('#native-start-note').textContent = registrationOnly ? `仅登记现有稿件；不登录、不访问测试目标，不执行、不计通过。登记仍${modelCostNotice}` : `开始后${modelCostNotice}随后生成或修订脚本，并访问已配置的测试环境执行自测。`;
    node('#native-ready').textContent = preparationState === 'loading' ? '正在读取环境并检查执行器，请稍候。' : preparationState === 'failed' ? '环境或执行器状态读取失败，请重新检查。' : needsLogin && !loginReady ? (slots.length && !namedReady ? '所选用例有账号待准备，请在下方逐个登录并确认。' : '需要先完成本项目登录，登录后再检查状态。') : !ready ? '环境或执行器尚未就绪，请重新检查。' : busy() ? '测试正在执行，进度显示在下方。' : !registrationOnly && environment?.ui?.readiness_deferred ? '配置已保存 · 未探测（点击重新检查或运行时自动核验）' : registrationScopeInvalid ? `仅登记模式需选择 1 条用例，当前已选 ${selected.size} 条；请调整选择。` : unavailable ? `${registrationOnly?'执行器':'环境和执行器'}已就绪，但所选 ${selected.size} 条中有 ${unavailable} 条不符合条件，暂不能提交。请返回用例库核对，或重新选择。` : !selected.size ? `环境和执行器已就绪：候选 ${items.length} 条用例，当前勾选 0 条；请先选择本次测试范围。` : `准备就绪：候选 ${items.length} 条用例，当前勾选 ${selected.size} 条，本次仅处理勾选用例。`;
    const accountBlocked = preparationState==='ready' && !busy() && pendingAccounts.length>0;
    const blocker = node('#native-start-blocker');
    blocker.hidden = sending || !node('#native-start').disabled;
    blocker.textContent = accountBlocked ? pendingAccounts.map(row=>row.hint).join('\n')
      : busy() ? '已有任务正在执行，请查看当前测试进度。'
      : ready && selected.size && !registrationScopeInvalid && !unavailable && !confirmed ? '请勾选上方的提交确认。' : node('#native-ready').textContent;
    const fixAccount = node('#native-fix-account');
    fixAccount.hidden = !accountBlocked || sending;
    fixAccount.onclick = () => {
      const row = node(`[data-account-slot="${pendingAccounts[0].index}"]`);
      row.scrollIntoView({block:'center'});
      row.querySelector('input, button:enabled')?.focus({preventScroll:true});
    };
    node('#native-login-open').hidden = !needsLogin || (slots.length > 0 && !fallbackLogin) || loginReady;
    node('#native-login-check').hidden = !needsLogin || (slots.length > 0 && !fallbackLogin);
    node('#native-login-check').textContent = loginReady ? '重新检查登录状态' : '我已登录，检查状态';
    node('#native-auth-detail').hidden = !needsLogin || (slots.length > 0 && !fallbackLogin);
    node('#native-auth-detail').textContent = nativeAuthDescription(authSession);
    node('#native-task-kind').disabled = resumeLoading || sending || busy();
    node('#native-mode-description').textContent = registrationOnly ? '仅登记已有脚本，不登录、不访问测试目标，不执行、不计通过；每次选择一条，由 DSH 在独立会话核对冻结副本。' : '将调用模型生成或修订脚本，并访问已配置的测试环境执行自测；超过 20 条会自动连续分批。用例所需数据经查询确认缺失时，该条记为不通过。';
    node('#native-execution-mode').disabled = resumeLoading || sending || busy();
    node('#native-software-version').disabled = resumeLoading || sending || busy();
    node('#native-revision-notes').disabled = sending;
    node('#native-select-all').disabled = resumeLoading || sending; node('#native-select-none').disabled = resumeLoading || sending;
    document.querySelectorAll('[data-native-case]').forEach(input => { input.checked = selected.has(input.dataset.nativeCase); input.disabled = resumeLoading || sending; });
    node('#native-session').textContent = !data && retryDelay ? '项目会话状态读取失败，正在自动重试。' : registrationOnly && data?.available ? '本次使用独立登记会话，不读取项目主会话。' : !data ? '正在读取项目会话' : !data.available ? errors.NATIVE_DSH_UNAVAILABLE : data.tasks?.some(task => task.status === 'STOP_UNCONFIRMED') ? '停止尚未确认，当前执行器仍保留占用；已有证据可继续查看。' : active() ? '本项目任务正在执行，离开页面后仍会继续。' : data.runtime_busy ? '其他项目正在使用执行器，结束后可提交本批。' : data.session_id ? '复用本项目已有的脚本与探索记录。' : '创建新项目会话，后续任务继续复用。';
    node('#native-environment').textContent = preparationState === 'loading' ? '正在读取测试环境…' : !environment ? '测试环境状态未取得，请重新检查。' : environment.ui ? `${environment.ui.name || environment.ui.id || environment.ui_environment_id} · ${environment.ui.entry_url || environment.ui.normal_url || environment.ui.base_url || ''}` : '尚未配置，请先到“环境与登录”完成配置。';
  };
  const renderHistory = () => {
    if (!live()) return;
    node('#native-open-session').disabled = !data?.session_id || data?.can_open_session !== true || data?.available !== true;
    node('#native-open-session').title = data?.session_id
      ? (data?.can_open_session === true && data?.available === true
        ? '在新标签打开本项目的原生 dsh 会话'
        : '原生 dsh 运行时当前不可用，暂时无法打开会话')
      : '本项目尚未建立 dsh 会话';
    const tasks = [...(data?.tasks || [])].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))), fingerprint = nativeDshHistoryFingerprint(tasks);
    const updateProcess = () => {
      document.querySelectorAll('[data-native-elapsed]').forEach(element => { element.textContent = duration(elapsed(tasks.find(task => task.id === element.dataset.nativeElapsed))); });
      document.querySelectorAll('[data-native-process]').forEach(element => {
        const task = tasks.find(item => item.id === element.dataset.nativeProcess);
        if (task) updateNativeDshProcess(element, task);
      });
    };
    if (fingerprint === historyFingerprint) {
      updateProcess();
      return;
    }
    historyFingerprint = fingerprint;
    const openIds = new Set([...document.querySelectorAll('[data-native-task][open]')].map(element => element.dataset.nativeTask));
    const current = tasks.find(task => activeStates.has(task.status)), recentTaskId = tasks.length ? tasks[0].id || tasks[0].task_id || '' : '';
    node('#native-current').innerHTML = current ? `<h2>当前测试进度</h2>${nativeDshTaskHtml(current, projectId, { open: true })}` : tasks.length ? `${testBlockersHtml(tasks[0], projectId)}<p class="notice">最近任务：${esc(statusLabel(tasks[0].status))} · ${tasks[0].items?.length || 0} 条。${esc(nativeDshResultSummary(tasks[0]))} ${recentTaskId ? `<a data-nav href="${base}/batches?native_task=${encodeURIComponent(recentTaskId)}">查看测试结果与证据</a>` : '缺少实际任务 ID，无法打开对应记录；不会用其他任务代替。'}</p>` : '';
    node('#native-history').innerHTML = tasks.length ? tasks.filter(task => task !== current).map(task => nativeDshTaskHtml(task, projectId, { open: openIds.has(task.id) })).join('') : '<p class="muted">暂无历史任务。</p>';
    document.querySelectorAll('[data-native-stop]').forEach(button => { button.onclick = async () => {
      if (button.disabled || !live()) return; button.disabled = true; button.textContent = '正在停止…'; stateRevision++;
      try { const task = await request(`${endpoint}/native-dsh/tasks/${encodeURIComponent(button.dataset.nativeStop)}/stop`, post({})); if (!live()) return; data.tasks = data.tasks.map(item => item.id === task.id ? task : item); if (!activeStates.has(task.status) && data.active_task_id === task.id) data.active_task_id = null; renderHistory(); update(); await refresh(); }
      catch (error) { if (live()) { renderErrorBox(node('#native-error'), error, { message: errorMessage(error) }); button.disabled = false; button.textContent = '停止本批'; } }
    }; });
    updateProcess();
  };
  const applyResume = src => {
    if (src?.project_id !== projectId) return { warning: true, text: '无法续跑：本项目中未找到源任务，已清空选择。' };
    if ((src.kind ?? 'DSH_GENERATION_SELF_TEST') !== 'DSH_GENERATION_SELF_TEST') {
      return { warning: true, text: '无法续跑：该任务类型不支持续跑，已清空选择。' };
    }
    const remaining = new Set(src.remaining_case_ids);
    const current = new Map(items.map(item => [item.case_id, item]));
    let skippedCompletedCount = 0, changedCount = 0, missingOrUnconfirmedCount = 0;
    for (const item of src.items || []) {
      if (!remaining.has(item.case_id)) { skippedCompletedCount++; continue; }
      const match = current.get(item.case_id);
      if (!match) missingOrUnconfirmedCount++;
      else if (match.case_version !== item.case_version || match.content_sha256.toLowerCase() !== item.content_sha256?.toLowerCase()) changedCount++;
      else selected.add(item.case_id);
    }
    if (['BACKGROUND', 'FOREGROUND'].includes(src.execution_mode)) node('#native-execution-mode').value = src.execution_mode;
    if (src.software_version) node('#native-software-version').value = src.software_version;
    const matchedCount = selected.size;
    const skipped = `已跳过 ${skippedCompletedCount} 条已有结果、${changedCount} 条内容变更、${missingOrUnconfirmedCount} 条已删除/未确认`;
    return matchedCount
      ? { text: `续跑模式：已自动选中 ${matchedCount} 条未执行用例，${skipped}。请核对环境和登录后开始测试。` }
      : { warning: true, text: `没有可续跑的未执行用例，已清空选择。${skipped}。` };
  };
  const loadResume = async () => {
    let result;
    try { result = await request(`${endpoint}/native-dsh/console?view=summary&task_id=${encodeURIComponent(resumeTaskId)}`); }
    catch (error) { resumeBanner = { warning: true, text: `未能读取续跑任务，已清空选择。${errorMessage(error)}` }; }
    if (!live()) return;
    if (!resumeBanner) resumeBanner = applyResume(result?.tasks?.find(task => task.task_id === resumeTaskId));
    confirmedIdentity = null;
    node('#native-submit-confirm').checked = false;
    resumeApplied = true;
    resumeLoading = false;
    update();
  };
  const refresh = async ({ withEnvironment = false } = {}) => {
    if (!live()) return;
    if (withEnvironment || !environment) { preparationState = 'loading'; authSession = null; update(); }
    if (refreshing) {
      refreshAgain = { withEnvironment: withEnvironment || refreshAgain?.withEnvironment };
      stateRevision++;
      return;
    }
    refreshing = true; clearTimeout(timer); const revision = stateRevision;
    const resume = resumeTaskId && !resumeApplied ? loadResume() : null;
    try {
      const [snapshot, check] = await Promise.allSettled([
        request(`${endpoint}/native-dsh`),
        withEnvironment || !environment ? request(`${endpoint}/environment?${withEnvironment ? 'refresh=1' : 'probe=0'}`) : environment,
      ]);
      if (!live() || revision !== stateRevision) return;
      if (snapshot.status === 'fulfilled') {
        retryDelay = 0;
        data = snapshot.value;
        renderHistory();
      } else {
        retryDelay = retryDelay ? Math.min(15000, retryDelay * 2) : 4000;
      }
      const env = check.value;
      let session=null, sessions=[], authError=null;
      if(env?.ui?.auth_required&&env.ui_environment_id){
        try { const auth=await request(`${endpoint}/auth?environment_id=${encodeURIComponent(env.ui_environment_id)}&role=${encodeURIComponent(env.ui.auth_role || '')}`); session=auth.session || null; sessions=auth.accounts || []; }
        catch(error){authError=error;}
      }
      if (!live() || revision !== stateRevision) return;
      if (environment && environment.ui_environment_id !== env?.ui_environment_id) bindings.clear();
      accountSessions = sessions; environment = env; authSession = sessionForEnvironment(session,env);
      preparationState = check.status === 'rejected' || retryDelay ? 'failed' : 'ready';
      update();
      const box = node('#native-error');
      const messages = [];
      if (retryDelay) messages.push(`任务状态暂时刷新失败，${data ? '已保留上次进度，' : ''}${retryDelay / 1000} 秒后自动重试。`);
      if (check.status === 'rejected') messages.push('测试环境读取失败，请重新检查。');
      if (authError) messages.push('登录状态未取得，请重新检查。');
      if (messages.length) {
        renderErrorBox(box, snapshot.reason || check.reason || authError, { message: messages.join('') });
        refreshNotice = box.textContent;
      } else if (refreshNotice && box.textContent === refreshNotice) {
        renderErrorBox(box, null);
        refreshNotice = '';
      }
    } finally {
      if (resume) await resume;
      refreshing = false;
      if (live() && refreshAgain) {
        const next = refreshAgain;
        refreshAgain = null;
        void refresh(next);
      } else if (live() && (retryDelay || busy())) timer = setTimeout(() => void refresh(), retryDelay || 2500);
    }
  };
  document.querySelectorAll('[data-native-case]').forEach(input => { input.onchange = () => { input.checked ? selected.add(input.dataset.nativeCase) : selected.delete(input.dataset.nativeCase); update(); }; });
  node('#native-select-all').onclick = () => { selected.clear(); for (const item of items) selected.add(item.case_id); update(); };
  node('#native-select-none').onclick = () => { selected.clear(); update(); };
  node('#native-task-kind').onchange = () => update();
  node('#native-software-version').oninput = () => update();
  node('#native-execution-mode').onchange = () => update();
  node('#native-revision-notes').oninput = () => update();
  node('#native-account-list').oninput = event => {
    if (!event.target.matches('[data-account-name]')) return;
    const slot = plan()[Number(event.target.dataset.accountName)];
    if (slot) { bindings.set(slot.key, event.target.value); update(); }
  };
  node('#native-account-list').onclick = async event => {
    const button = event.target.closest('[data-account-op]');
    if (!button || accountPending || sending || busy()) return;
    const slot = plan()[Number(button.dataset.index)], account = slot && accountName(slot);
    const notice = node('#native-account-notice');
    if (!account || !/^[\p{L}\p{N}_.@-]{1,80}$/u.test(account)) { notice.textContent='请填写此身份在被测系统里的账号。'; return; }
    const operation = button.dataset.accountOp, scope = { environment_id: environment.ui_environment_id, role: environment.ui.auth_role, account };
    accountPending = true; update();
    try {
      await request(`${endpoint}/auth/${operation}`, post({ ...scope, ...(operation === 'check' ? { confirm_login:true, confirmed_account:account } : {}) }));
      if (!live()) return;
      notice.textContent = operation === 'check' ? '已检查，请核对该账号显示的状态。' : '请在专用窗口登录并核对账号与租户，然后返回确认。';
      await refresh();
    } catch(error) { if (live()) notice.textContent=errorMessage(error); }
    finally { accountPending=false; if(live()) update(); }
  };
  node('#native-submit-confirm').onchange = () => {
    confirmedIdentity=node('#native-submit-confirm').checked?reviewIdentity():null;
    update();
  };
  node('#native-refresh').onclick = () => { node('#native-error').textContent = ''; return refresh({ withEnvironment: true }); };
  for (const [selector, operation] of [['#native-login-open', 'open'], ['#native-login-check', 'check']]) node(selector).onclick = async () => {
    const button = node(selector); if (button.disabled || sending || busy()) return;
    const captured=JSON.stringify(environment);button.disabled = true;
    try { const result=await request(`${endpoint}/auth/${operation}`, post({ environment_id: environment.ui_environment_id, role: environment.ui.auth_role, ...(operation === 'check' ? { confirm_login: true } : {}) }));if(!live()||captured!==JSON.stringify(environment))return;authSession=sessionForEnvironment(result?.session || result,environment);await refresh({withEnvironment:true}); }
    catch (error) { if(live())renderErrorBox(node('#native-error'), error, { message: errorMessage(error) }); }
    finally { if (live()) button.disabled = false; }
  };
  /**
   * 打开项目的原生 dsh 会话。
   *
   * 两条实测走过的弯路（都不要再走）：
   *   1) 原生表单提交 —— 被工作台页面的 `Content-Security-Policy: … form-action 'none'` 静默拦掉；
   *      而且 form-action 逐跳校验，重定向终点是另一个源的 dsh Host，放宽到 'self' 也没用。
   *   2) 前端 fetch 跟随重定向 —— 跨源跳转需要 CORS，Host 不返回 CORS 头，直接 Failed to fetch。
   * 因此改为：由同源服务端解析出目标地址（服务端不受上述两条限制），前端只负责导航。
   * 真正的跳转与一次性 cookie 仍由浏览器完成。
   */
  node('#native-current').onclick = event => {
    if (event.target.closest('[data-native-approval]')) node('#native-open-session').click();
  };
  node('#native-open-session').onclick = async () => {
    const button = node('#native-open-session');
    if (button.disabled || !live()) return;
    button.disabled = true;
    const previous = button.textContent;
    button.textContent = '正在打开…';
    let target = null;
    try {
      // 先开占位窗口，避免等响应回来再开窗被当成非用户手势而拦截；失败即关掉，不留白页。
      target = window.open('about:blank', '_blank');
      if (!target) throw Object.assign(new Error('POPUP_BLOCKED'), {code: 'POPUP_BLOCKED'});
      const resolved = await request(`${endpoint}/native-dsh/session-url`, { method: 'POST' });
      const url = resolved?.url;
      if (!url || !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\//.test(url)) {
        throw Object.assign(new Error('BAD_TARGET'), {code: 'BAD_TARGET'});
      }
      target.location.replace(url);
    } catch (error) {
      if (target) { try { target.close(); } catch { /* 关闭失败无需处理 */ } }
      const code = errorCode(error);
      renderErrorBox(node('#native-error'), error, { message: code === 'POPUP_BLOCKED'
        ? '浏览器拦截了新窗口。请允许本站弹出窗口后重试。'
        : describeError(error) });
    } finally {
      if (live()) { button.disabled = false; button.textContent = previous; }
    }
  };
  node('#native-transcript-load').onclick = async () => {
    const button = node('#native-transcript-load'), target = node('#native-transcript');
    if (button.disabled || !live()) return;
    button.disabled = true; button.textContent = '正在读取…';
    try {
      const transcript = await request(`${endpoint}/native-dsh/transcript`);
      if (!live()) return;
      target.innerHTML = nativeDshTranscriptHtml(transcript);
      const jump=target.querySelector('[data-native-transcript-jump]');
      if(jump)jump.onclick=()=>{
        const latest=target.querySelector('[data-native-transcript-latest]');
        if(!latest)return;
        // Account for the pinned test controls so the reply heading stays visible.
        const toolbar=node('.native-test-toolbar');
        latest.style.scrollMarginTop=`${Math.max(90,Math.ceil(toolbar?.getBoundingClientRect().bottom||0)+16)}px`;
        latest.focus({preventScroll:true});latest.scrollIntoView({block:'start',behavior:'auto'});
      };
    } catch (error) { if (live()) target.innerHTML = `<p class="notice">读取对话失败：${esc(errorMessage(error))}</p>`; }
    finally { if (live()) { button.disabled = !data?.session_id; button.textContent = '重新读取对话'; } }
  };
  const createTask = async input => {
    try { return await request(`${endpoint}/native-dsh/tasks`, post(input), 60000); }
    catch (error) {
      if (!requestIdentity?.requestId || (Number.isInteger(error?.status) && error.status !== 0)) throw error;
      ambiguousIdentity = requestIdentity.identity;
      const url = `${endpoint}/native-dsh/requests/${encodeURIComponent(requestIdentity.requestId)}`;
      for (let attempt = 0; attempt < 3 && live(); attempt++) {
        const receipt = await request(url, {}, 5000);
        if (receipt?.status === 'FOUND' && receipt.task?.project_id === projectId) {
          const task = receipt.task;
          return activeStates.has(task.status) ? task : { ...task, results_unverified: true };
        }
        if (receipt?.status !== 'STARTING') break;
        if (attempt < 2 && live()) await new Promise(resolve => setTimeout(resolve, 2000));
      }
      throw error;
    }
  };
  node('#native-start').onclick = async () => {
    if (sending || busy() || !live()) return;
    update();
    if(node('#native-start').disabled){node('#native-error').textContent='请先检查登录与环境，并确认当前范围和执行方式。';return;}
    let input;
    try {
      input = nativeDshTaskInput({ items, selected, environmentId: environment?.ui_environment_id || environment?.ui?.id, requestId: '', softwareVersion: node('#native-software-version').value, revisionNotes: node('#native-revision-notes').value, executionMode: node('#native-execution-mode').value || 'BACKGROUND', kind: taskKind() });
      if (taskKind() !== 'REGISTER_EXISTING_DRAFT' && environment?.ui?.auth_required && plan().length) input.accounts=preparedAccounts();
      if(!node('#native-submit-confirm').checked||confirmedIdentity!==reviewIdentity()){
        confirmedIdentity=null;node('#native-submit-confirm').checked=false;
        node('#native-error').textContent='所选范围、环境或执行说明已经变化，请重新审阅并确认后再提交。';
        update();return;
      }
      const identity = JSON.stringify(input);
      if(ambiguousIdentity && ambiguousIdentity!==identity){
        node('#native-error').textContent='上次提交结果尚未确认，可能已创建任务。请恢复上次范围与设置并重试，以原请求编号核对结果；不要另建任务。';
        return;
      }
      if (requestIdentity?.identity !== identity) requestIdentity = { identity, requestId: `native-${crypto.randomUUID()}` };
      input.request_id = requestIdentity.requestId;
    } catch (error) { renderErrorBox(node('#native-error'), error, { message: errorMessage(error) }); return; }
    sending = true; stateRevision++; node('#native-error').textContent = ''; update();
    try {
      const task = await createTask(input);
      if (!live()) return;
      if (task.kind !== 'REGISTER_EXISTING_DRAFT') globalThis.window?.dispatchEvent?.(new CustomEvent('workbench-test-started',{detail:{projectId,record:task}}));
      requestIdentity = null; ambiguousIdentity = null; data = { ...data, active_task_id: activeStates.has(task.status) ? task.id : null, tasks: [task, ...(data?.tasks || []).filter(item => item.id !== task.id)] };
      confirmedIdentity=null;node('#native-submit-confirm').checked=false;node('#native-revision-notes').value = ''; renderHistory(); await refresh();
    } catch (error) { if (live()) {
      if(!ambiguousIdentity&&(!Number.isInteger(error?.status)||error.status===0||error.status>=500))ambiguousIdentity=requestIdentity?.identity || null;
      renderErrorBox(node('#native-error'), error, { message: ambiguousIdentity?'提交结果尚未确认，可能已创建任务。请保留当前范围与设置并重试，系统会使用原请求编号。':errorMessage(error) });
    } }
    finally { sending = false; update(); }
  };
  node('#native-start-all').onclick = async () => { if (node('#native-start-all').disabled) return; selected.clear(); for (const item of items) selected.add(item.case_id); update(); await node('#native-start').onclick(); };
  await refresh();
  return dispose;
}
