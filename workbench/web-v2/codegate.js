import {reviewLabel} from './prd-coverage-view.js';
import {api} from './api.js';
import {describeError, isErrorCode} from './error-messages.js';
import {esc} from './workflow.js';
import {caseAssistantApi} from './case-assistant-api.js';

const root = '/api/codegate/';
const base = id => '/api/case-library/projects/' + encodeURIComponent(id) + '/codegate/';
const post = (url, input = {}) => api(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(input)});
const button = (key, title, value = '', disabled = false) => `<button type="button" class="button small" data-cg="${key}" data-value="${esc(value)}" ${disabled ? 'disabled title="请先同步新版 PRD"' : ''}>${esc(title)}</button>`;
const select = (name, rows, label) => `<label>${label}<select name="${name}">${rows.map(([key, name]) => `<option value="${esc(key)}">${esc(name)}</option>`).join('')}</select></label>`;
const statusLabels = {aligned: '已对齐', needs_review: 'PRD已变更·待复核', deprecated: '已停用', unlinked: '未关联'};
const label = meta => meta?.pending_sync_error?.conflict ? '同步冲突' : meta?.pending_sync_error ? '同步失败·待重试' : statusLabels[meta?.remote_sync_status] ?? '未关联';
function detail(error) {
  if (typeof error.details?.detail === 'string' && error.details.detail) return error.details.detail;
  if (isErrorCode(error.code) || isErrorCode(error.message)) return describeError(error);
  return error.details?.error || error.message;
}
const dialog = document.querySelector('#codegate-dialog');
const card = document.querySelector('#codegate-project');
const connection = document.querySelector('#codegate-connection');
let dialogProject, timer, dialogSequence = 0, refreshSequence = 0;
const currentProject = () => location.hash.match(/^#\/projects\/(project-[a-z0-9-]+)/)?.[1];
const notice = message => { document.querySelector('#codegate-message').textContent = message; };
const val = name => dialog.querySelector('[name="' + name + '"]').value;

function hideToast(message) {
  const node = document.querySelector('#toast');
  if (node?.textContent === message) node.className = 'toast';
}
function showToast(message, tone = '', persist = false) {
  const node = document.querySelector('#toast');
  if (!node) return false;
  node.textContent = message;
  node.className = `toast visible ${tone}`;
  clearTimeout(showToast.timer);
  if (!persist) showToast.timer = setTimeout(() => hideToast(message), tone === 'error' ? 6000 : 3600);
  return true;
}

function open(title, html, id) {
  clearTimeout(timer);
  dialogSequence++;
  dialogProject = id;
  dialog.innerHTML = `<header><h2>${esc(title)}</h2>${button('close', '关闭')}</header><p id="codegate-message" role="status"></p><section>${html}</section>`;
  if (!dialog.open) dialog.showModal();
}
async function loadDialog(title, id, read) {
  open(title, '<p class="cg-loading" role="status">正在读取…</p>', id);
  const seq = dialogSequence, hash = location.hash;
  const current = () => {
    if (!dialog.open || seq !== dialogSequence) return false;
    if (dialogProject === id && hash === location.hash) return true;
    dialog.close();
    return false;
  };
  try {
    const result = await read();
    if (current()) return result;
  } catch (error) {
    if (current()) {
      open(title, '', id);
      notice(detail(error));
    }
  }
}
dialog.addEventListener('close', () => {
  clearTimeout(timer);
  hideToast('正在读取…');
});
function decorate(state) {
  for (const node of document.querySelectorAll('[data-cg-case]')) {
    const key = node.dataset.cgCase, meta = state?.cases[key];
    node.hidden = !state?.binding || state.rebind_required;
    if (node.hidden) continue;
    node.classList.toggle('cg-review', meta?.remote_sync_status === 'needs_review');
    node.innerHTML = node.dataset.cgScript !== undefined
      ? meta?.remote_sync_status === 'needs_review' ? '关联 PRD 已变更，建议修订后重验' : ''
      : button('edit-refs', [label(meta), ...(meta?.prd_refs ?? [])].join(' · '), key);
  }
}
async function refresh() {
  const seq = ++refreshSequence, id = currentProject();
  const [config, alerts, state] = await Promise.all([api(root + 'config'), api(root + 'alerts'), id && api(base(id) + 'state')]);
  if (seq !== refreshSequence || id !== currentProject()) return;
  connection.title = '';
  const usable = Boolean(config.authenticated && state?.binding && !state.rebind_required);
  connection.hidden = usable;
  connection.textContent = config.authenticated ? 'CodeGate 账号' : '连接 CodeGate';
  const alert = document.querySelector('#codegate-alert');
  alert.hidden = !alerts.length;
  alert.innerHTML = alerts.map(a => `<div><strong>${esc(a.title)}</strong> · ${esc(a.summary)} ${button('impact','去处理变更影响',a.project_id)} ${button('dismiss','稍后提醒',a.project_id)}</div>`).join('');
  card.hidden = !id || !config.authenticated;
  if (!card.hidden) {
    const b = state.binding, expanded = card.dataset.project === id && card.querySelector('details')?.open;
    card.dataset.project = id;
    card.innerHTML = usable ? `<div class="cg-pill"><span title="${esc(b.requirement_title)}">CodeGate · ${esc(b.requirement_title)} v${esc(b.synced_prd_version)}</span>
      <details ${expanded ? 'open' : ''}><summary>同步 ▾</summary><div class="cg-menu">
      ${button('pull','拉取最新 PRD 与云端用例')}${button('sync','一键全量同步用例')}
      ${button('design-review','设计覆盖预审')}${button('check','检查 PRD 变更')}${button('impact','查看 PRD 变更影响',id)}${button('bind','切换关联需求')}
      <label><input type="checkbox" data-cg-auto ${b.auto_sync_cases ? 'checked' : ''}>确认后自动同步</label>
      ${button('settings','连接与账号设置')}</div></details></div>
      ${state.missing_req_ids.length ? button('addition-missing',`补全 ${state.missing_req_ids.length} 条缺失用例`) : ''}` : button('bind','关联 CodeGate 需求');
  }
  updatePending();
  decorate(state);
  if (document.querySelector('.prd-coverage')) document.dispatchEvent(new CustomEvent('codegate-coverage', {detail:{id, state}}));
}
async function settings(id) {
  const c = await loadDialog('CodeGate 连接设置', id, () => api(root + 'config'));
  if (!c) return;
  open('CodeGate 连接设置', `<label>服务地址<input name="url" placeholder="http://IP:端口" value="${esc(c.base_url)}"></label>
    <label>账号<input name="username" autocomplete="username" value="${esc(c.username)}"></label><label>密码<input name="password" type="password" autocomplete="current-password" placeholder="原连接可沿用已保存密码"></label>
    <label>检查间隔（秒）<input name="interval" type="number" min="1" value="${c.poll_interval_seconds}"></label>
    <div>${button('test','测试连接并登录')} ${button('save','保存并登录')} ${button('logout','退出连接')}</div>`, id);
}
async function binding(id) {
  const projects = await loadDialog('关联 CodeGate 需求', id, () => api(root + 'projects'));
  if (!projects) return;
  open('关联 CodeGate 需求', select('project', projects.map(p => [p.id, p.name]), '云端项目') + '<div id="cg-requirements"></div>' + button('bind-save','确认关联并拉取'), id);
  if (projects.length) await requirements(id);
}
async function requirements(id) {
  const project = val('project');
  const rows = await api(root + 'requirements?project_id=' + encodeURIComponent(project));
  if (dialog.open && dialogProject === id && dialog.querySelector('[name=project]')?.value === project)
    dialog.querySelector('#cg-requirements').innerHTML = select('requirement', rows.map(r => [r.id, r.title]), '需求');
}
function impactText(meta) {
  if (meta.pending_sync_error) return meta.pending_sync_error.message;
  const reason = meta.impact_reason;
  if (!reason || typeof reason === 'string') return reason || '';
  return (reason.versions ?? []).map(v => [v.from_prd_id + ' → ' + v.to_prd_id,
    ...(v.modified ?? []).map(i => '修改 ' + i.req_id), ...(v.removed ?? []).map(i => '移除 ' + i.req_id)].join(' · ')).join(' / ');
}
function itemText(item) { return item.title || item.summary || item.text || item.req_id; }
async function impact(id, message) {
  const result = await loadDialog('PRD 变更影响处理', id, () => Promise.all([api(base(id) + 'state'), api('/api/case-library/projects/' + id)]));
  if (!result) return;
  const [s, project] = result;
  const b = s.binding, diff = s.watch.prd_diff;
  const groups = [['added','新增'], ['modified','修改'], ['removed','移除']];
  const changes = groups.flatMap(([key, title]) => (diff?.[key] ?? []).map(item =>
    `<article><strong>${title} · ${esc(item.req_id)} ${esc(itemText(item))}</strong>
    ${['changed_fields','rules_added','rules_removed','criteria_added','criteria_removed'].map((field,i) => item[field]?.length ? `<p>${['变更字段','新增规则','移除规则','新增验收条件','移除验收条件'][i]} · ${esc(item[field].join(' / '))}</p>` : '').join('')}${item.flow_changed ? '<p>业务流程已变更</p>' : ''}
    ${key === 'added' ? button('addition','为新增条目生成用例',item.req_id) : ''}</article>`));
  const affected = project.cases.filter(c => {
    const m = s.cases[c.case_id]; return m?.remote_sync_status === 'needs_review' || m?.pending_sync_error;
  });
  const latest = s.watch.remote_state?.latest_confirmed_prd;
  const behind = latest && (latest.id !== b.synced_prd_id || latest.content_sha256 !== b.synced_content_sha256);
  const eligible = affected.filter(c => {
    const m = s.cases[c.case_id];
    return m.remote_sync_status === 'needs_review' && !m.pending_sync_error?.conflict && m.requested_status !== 'deprecated';
  });
  open('PRD 变更影响处理', `<p>${esc(b.requirement_title)} · 本地 v${b.synced_prd_version} ${behind ? '· 请先同步新版 PRD' : ''} ${button('pull-impact','同步新版 PRD')} ${button('design-review','设计覆盖预审')}</p>
    ${s.missing_req_ids?.length ? `<section><h3>尚未关联用例的 PRD 条目</h3>${button('addition-missing','为全部缺失条目生成用例')}
    ${b.synced_items.filter(item => s.missing_req_ids.includes(item.req_id)).map(item =>
      `<article><strong>${esc(item.req_id)} · ${esc(itemText(item))}</strong> ${button('addition','生成用例',item.req_id)}</article>`).join('')}</section>` : ''}
    <div class="cg-columns"><section><h3>PRD 条目差异</h3><p>${esc(diff?.summary || '暂无差异')}</p>${changes.join('')}
    ${(s.watch.uncovered_gaps ?? []).map(g => `<article><strong>缺口 · ${esc(g.req_id)}</strong><p>${esc(g.summary)}</p>${button('addition','为缺口条目生成用例',g.req_id)}</article>`).join('')}</section>
    <section><h3>受影响用例</h3>${eligible.length ? button('acknowledge-all', `批量确认全部无需修改（${eligible.length}）`, '', behind) : ''}${affected.map(c => {
      const m = s.cases[c.case_id], clash = m.pending_sync_error?.conflict;
      return `<article class="cg-review"><strong>${esc(c.external_id)} · ${esc(c.title)}</strong><p>${esc(label(m))} · ${esc(impactText(m))}</p>
      ${clash ? `<details><summary>云端修订 r${clash.server_revision}</summary><pre>${esc(JSON.stringify(clash.server_case?.content_json,null,2))}</pre></details><div data-revision="${clash.server_revision}">${button('cloud','采用云端',c.case_id)} ${button('local','保留本地重试',c.case_id)}</div>` :
      (eligible.includes(c) ? button('acknowledge','确认无需修改',c.case_id,behind) : '') + button('revision','用助手修订该用例',c.case_id) + button('deprecate','停用废弃用例',c.case_id) + button('retry','重试同步',c.case_id)}</article>`;
    }).join('') || '<p>暂无待处理用例</p>'}</section></div>`, id);
  if (message) notice(message);
}
const gapLabels = {missing_coverage:'漏测场景', partial_coverage:'覆盖不全', weak_assertion:'断言薄弱', evidence_check:'缺少步骤实证'};
async function designReview(id, force = false) {
  const hash = location.hash;
  open('设计覆盖预审', '<section data-design-review role="status">正在读取预审状态…</section>', id);
  const panel = dialog.querySelector('[data-design-review]');
  const visible = () => dialog.open && panel.isConnected && hash === location.hash;
  const url = base(id) + 'design-review';
  async function update(initial = false) {
    try {
      let r = initial && force ? await post(url, {force:true}) : await api(url);
      if (!visible()) return;
      if (initial && !force && r.state === 'not_run') r = await post(url);
      if (!visible()) return;
      const gaps = r.gaps ?? [], a = r.alignment, dirty = r.local_dirty || r.stale;
      panel.innerHTML = `<div class="prd-summary"><strong>${esc(reviewLabel(r.state))}</strong>
        ${a ? `<span>已覆盖 PRD 条目 ${esc(a.reqs_covered)} / ${esc(a.reqs_total)}</span><span>已覆盖验收条件 ${esc(a.criteria_covered)} / ${esc(a.criteria_total)}</span>` : ''}
        ${button('design-review-force','同步并重新预审')}</div>
        ${dirty ? '<p class="notice warning">本地用例或 PRD 已变更，请先点击「同步并重新预审」刷新缺口。</p>' : ''}
        ${r.detail ? `<p>${esc(r.detail)}</p>` : ''}
        ${gaps.map((g,index) => `<article class="prd-item"><h3>${esc(g.req_id)} <span class="badge">${esc(gapLabels[g.kind] ?? g.kind)}</span></h3><p>${esc(g.summary)}</p>
          <ul>${g.missing_criteria.map(c => `<li>${esc(c)}</li>`).join('')}</ul><p>${g.case_ids.map(esc).join(' · ')}</p>
          <button class="button small" data-cg="addition" data-gap-source="design_review" data-value="${esc(g.req_id)}" data-gap-index="${index}" data-fingerprint="${esc(r.fingerprint)}">补充此缺口</button></article>`).join('')}
        ${gaps.length ? `<button class="button primary" data-cg="addition-design-gaps">按预审缺口一键补全用例（${gaps.length} 项）</button>` : ''}`;
      if (['queued', 'running'].includes(r.state)) timer = setTimeout(() => update(), 2000);
      else reload();
    } catch (error) {
      if (visible()) {
        panel.innerHTML = button('design-review-force','同步并重新预审');
        notice(error.status === 404 ? '当前 CodeGate 服务未提供设计覆盖预审接口。' : detail(error));
      }
    }
  }
  await update(true);
}
async function editRefs(id, key) {
  const s = await loadDialog('关联 PRD 条目', id, () => api(base(id) + 'state'));
  if (!s) return;
  open('关联 PRD 条目', s.binding.synced_items.map(i => `<label><input type="checkbox" name="ref" value="${esc(i.req_id)}" ${s.cases[key]?.prd_refs.includes(i.req_id) ? 'checked' : ''}>${esc(i.req_id)} · ${esc(itemText(i))}</label>`).join('') + button('refs-save','确认关联',key), id);
}
export async function reportDialog(id, reportId, buildLabel, environment) {
  if (id !== currentProject()) return;
  const result = await loadDialog('上传到 CodeGate', id, () => Promise.all([api(base(id) + 'package'), api(base(id) + 'state')]));
  if (!result) return;
  const [pkg, s] = result;
  open('上传到 CodeGate', `${Object.values(s.cases).some(c => c.remote_sync_status === 'needs_review') ? '<p class="cg-review">仍有旧 PRD 用例待复核。报告将按执行时冻结的版本核验。</p>' : ''}
    ${select('batch', [...pkg.batches.filter(b => b.writable).map(b => [b.id,b.build_label + ' · ' + b.environment]), ['new','新建批次']], '目标批次')}
    <fieldset id="cg-new-batch"><label>构建号<input name="build" value="${esc(buildLabel || '')}"></label><label>环境<input name="environment" value="${esc(environment || '')}"></label></fieldset>
    ${button('upload','回传冻结报告',reportId).replace('class="button"','class="button primary"')}<pre id="cg-acceptance"></pre>`, id);
  dialog.querySelector('#cg-new-batch').hidden = val('batch') !== 'new';
}
async function reviewStatus(id, batchId, node) {
  if (!dialog.open || !node.isConnected) return;
  try {
    const state = await api(base(id) + 'acceptance?batch_id=' + batchId);
    const gaps = (state.coverage_findings ?? []).filter(g => g.status !== 'false_positive');
    node.textContent = ['覆盖审查 · ' + state.coverage_state, '待处理缺口 · ' + gaps.length,
      ...gaps.map(g => g.req_id + ' · ' + g.summary)].join('\n');
  } catch (error) { node.textContent = detail(error); }
  if (dialog.open && node.isConnected) timer = setTimeout(() => reviewStatus(id, batchId, node), 5000);
}
const pendingActions = new Map();
const creating = '正在创建 AI 用例助手任务…';
const progress = {
  pull:'正在拉取最新 PRD 与云端用例…', sync:'正在全量同步用例…', check:'正在检查 PRD 变更…',
  addition:creating, 'addition-missing':creating, 'addition-design-gaps':creating, revision:creating,
  dismiss:'正在关闭提醒…', auto:'正在保存自动同步设置…', 'refs-save':'正在保存 PRD 条目关联…',
  test:'正在测试连接…', save:'正在保存并登录…', logout:'正在退出连接…', 'bind-save':'正在关联并拉取…',
  'pull-impact':'正在同步新版 PRD…', acknowledge:'正在确认…', 'acknowledge-all':'正在批量确认…',
  deprecate:'正在停用用例…', retry:'正在重试同步…', local:'正在保留本地并重试…', cloud:'正在采用云端用例…',
  upload:'正在回传报告…'
};
const impactNotices = {
  'pull-impact':'已同步新版 PRD', check:'已完成 PRD 变更检查', acknowledge:'已确认无需修改',
  'acknowledge-all':'已批量确认无需修改', deprecate:'已停用用例', retry:'已重试同步',
  local:'已保留本地并重试同步', cloud:'已采用云端用例'
};
function updatePending() {
  const id = currentProject();
  const summary = document.querySelector('.cg-pill summary');
  if (summary) {
    const entry = [...pendingActions].find(([token]) => token.startsWith(id + ':'));
    summary.textContent = entry ? entry[1] : '同步 ▾';
  }
  for (const el of document.querySelectorAll('#codegate-project [data-cg], #codegate-alert [data-cg], [data-cg-auto]')) {
    el.disabled = pendingActions.has(`${el.dataset.value || id || ''}:${el.dataset.cg || 'auto'}`);
  }
}
async function act(el, key, id) {
  const value = el.dataset.value;
  if (key === 'settings') return settings(id);
  if (key === 'impact') return impact(id);
  if (key === 'dismiss') { await post(base(id) + 'dismiss'); return reload('已设为稍后提醒'); }
  if (key === 'auto') {
    const enabled = el.checked;
    await post(base(id) + 'auto-sync', {enabled});
    return reload(enabled ? '已开启确认后自动同步' : '已关闭确认后自动同步');
  }
  if (key === 'test' || key === 'save') {
    const address = val('url').trim();
    const config = {base_url: address.includes('://') ? address : 'http://' + address, username: val('username'), password: val('password'), poll_interval_seconds: Number(val('interval'))};
    const result = await post(root + 'test', config);
    if (key === 'test') return notice('登录成功 · ' + (result.name || config.username));
    await post(root + 'config', config); await api(root + 'projects');
    dialog.close(); showToast('已保存并登录'); location.reload(); return;
  }
  if (key === 'logout') { await post(root + 'logout'); dialog.close(); showToast('已退出连接'); location.reload(); return; }
  if (key === 'bind') return binding(id);
  if (key === 'edit-refs') return editRefs(id, value);
  if (key === 'design-review' || key === 'design-review-force') return designReview(id, key === 'design-review-force');
  if (key === 'report') return reportDialog(id, value, el.dataset.build, el.dataset.env);
  if (key === 'upload') {
    const create = val('batch') === 'new';
    if (create && (!val('build').trim() || !val('environment').trim())) throw Error('请填写构建号和环境');
    let result;
    try { result = await post(base(id) + 'push-report', {report_id:value, ...(create ? {create_batch:true,build_label:val('build'),environment:val('environment')} : {batch_id:Number(val('batch'))})}); }
    catch (error) {
      const batchId = error.details?.batch_id;
      if (create && batchId) {
        const option = new Option(val('build') + ' · ' + val('environment'), String(batchId), true, true);
        dialog.querySelector('[name=batch]').add(option);
        dialog.querySelector('#cg-new-batch').hidden = true;
      }
      throw error;
    }
    const report = result.result.report;
    notice(['回传成功', report?.verification_status || result.result.verification_status || result.result.status,
      report?.verification_reason].filter(Boolean).join(' · ')); el.hidden = true;
    return reviewStatus(id, result.batch_id, dialog.querySelector('#cg-acceptance'));
  }
  if (['revision','addition','addition-missing','addition-design-gaps'].includes(key)) {
    const s = await api(base(id) + 'state');
    const design = key === 'addition-design-gaps' || el.dataset.gapSource === 'design_review';
    const review = s.watch.design_review;
    if (design && (!review?.gaps?.length || review.stale || s.design_review_local_dirty ||
        el.dataset.fingerprint && el.dataset.fingerprint !== review.fingerprint)) {
      if (!dialog.open) open('设计覆盖预审', button('design-review-force','同步并重新预审'), id);
      return notice('请先点击「同步并重新预审」刷新缺口后再补全用例。');
    }
    if (s.watch.remote_state?.latest_confirmed_prd?.version > s.binding.synced_prd_version) throw Error('请先同步新版 PRD');
    if (key === 'addition-missing' && !s.missing_req_ids?.length) throw Error('当前 PRD 条目均已关联测试用例');
    const refs = key === 'addition-design-gaps' ? [...new Set(review.gaps.map(g => g.req_id))] : key === 'addition-missing' ? s.missing_req_ids : [value];
    const conversation = await caseAssistantApi.create(id);
    await caseAssistantApi.send(id, conversation.id, {request_id:crypto.randomUUID(), mode:key === 'revision' ? 'prd_diff_revision' : 'prd_gap_addition',
      source_id:s.binding.synced_source_id, ...(key === 'revision' ? {target_case_id:value} : {target_req_ids:refs}),
      ...(design && {gap_source:'design_review'}), ...(el.dataset.gapIndex !== undefined && {gap_index:Number(el.dataset.gapIndex), fingerprint:review.fingerprint})});
    dialog.close();
    showToast('已创建 AI 用例助手任务');
    const destination = '#/projects/' + id + '/requirements';
    if (location.hash === destination) location.reload();
    else location.hash = destination;
    return;
  }
  if (key === 'bind-save' || key === 'pull' || key === 'pull-impact') {
    if (key === 'bind-save' && !val('requirement')) throw Error('请选择需求');
    await post(base(id) + 'pull-prd', key === 'bind-save' ? {requirement_id:Number(val('requirement')), rebind:true} : {});
    if (key !== 'pull-impact') await post(base(id) + 'pull-cases');
  } else if (key === 'sync' || key === 'retry') await post(base(id) + 'sync-cases', value ? {case_id:value} : {});
  else if (key === 'check') await post(base(id) + 'check');
  else if (key === 'refs-save') await post(base(id) + 'refs', {case_id:value,prd_refs:[...dialog.querySelectorAll('[name=ref]:checked')].map(n => n.value)});
  else if (['deprecate','acknowledge','acknowledge-all'].includes(key)) await post(base(id) + key, {case_id:value});
  else if (key === 'local' || key === 'cloud') await post(base(id) + 'resolve', {case_id:value,choice:key,server_revision:Number(el.parentElement.dataset.revision)});
  if (key === 'sync') return reload('已完成全量同步用例');
  if (key === 'refs-save') { dialog.close(); return reload('已保存 PRD 条目关联'); }
  if (key === 'bind-save' || key === 'pull' || (key === 'cloud' && currentProject() === id)) {
    dialog.close();
    showToast(key === 'cloud' ? '已采用云端用例，正在刷新页面…' : '已完成同步，正在刷新页面…');
    location.reload();
    return;
  }
  if (impactNotices[key]) await impact(id, impactNotices[key]);
  await reload();
}
function showError(error) {
  const text = detail(error);
  if (dialog.open || !showToast(text, 'error')) {
    if (!dialog.open) open('CodeGate', '');
    notice(text);
  }
}
async function runAction(el, key) {
  const inside = dialog.contains(el);
  const id = inside ? dialogProject : ['impact','dismiss'].includes(key) ? el.dataset.value : currentProject();
  const token = `${id || ''}:${key}`;
  const message = progress[key] || '正在读取…';
  if (el.disabled || (!inside && pendingActions.has(token))) return;
  el.disabled = true;
  if (inside) {
    notice(message);
  } else {
    pendingActions.set(token, key === 'check' ? '检查中…' : ['pull','sync'].includes(key) ? '同步中…' : '处理中…');
    updatePending();
    showToast(message, '', true);
  }
  try { await act(el, key, id); }
  catch (error) {
    if (key === 'auto') el.checked = !el.checked;
    showError(error);
  } finally {
    el.disabled = false;
    if (!inside) {
      hideToast(message);
      pendingActions.delete(token);
      updatePending();
    }
  }
}
function closeMenu(focus = false) {
  const menu = document.querySelector('#codegate-project details[open]');
  if (menu) { menu.open = false; if (focus) menu.querySelector('summary').focus(); }
}
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenu(true); });
document.addEventListener('click', async event => {
  const el = event.target.closest('[data-cg]');
  if (el || !event.target.closest('.cg-pill')) closeMenu();
  if (!el) return;
  if (el.dataset.cg === 'close') return dialog.close();
  return runAction(el, el.dataset.cg);
});
document.addEventListener('change', async event => {
  const el = event.target;
  if (el.matches('[data-cg-auto]')) return runAction(el, 'auto');
  try {
    if (dialog.contains(el) && el.name === 'project') await requirements(dialogProject);
    if (dialog.contains(el) && el.name === 'batch') dialog.querySelector('#cg-new-batch').hidden = val('batch') !== 'new';
  } catch (error) { showError(error); }
});
async function reload(success) {
  if (success) showToast(success);
  try { await refresh(); }
  catch (error) {
    const message = detail(error);
    if (success || connection.title !== message) {
      showToast((success ? success + '。' : '') + 'CodeGate 状态刷新失败，' + message, 'error');
    }
    connection.title = message;
  }
}
document.addEventListener('codegate-page', () => reload());
window.addEventListener('hashchange', () => { if (dialog.open) dialog.close(); reload(); });
setInterval(reload, 30000);
reload();

