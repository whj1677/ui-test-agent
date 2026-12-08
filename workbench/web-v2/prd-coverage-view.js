import {esc} from './workflow.js';
import {designBadges} from './case-content-view.js';

const reviewLabels = {not_run:'待预审', queued:'排队中', running:'预审中', passed:'预审通过', pending_review:'待人工复核',
  env_blocked:'环境受阻', model_unconfigured:'模型未配置', timeout:'预审超时', interrupted:'预审中断'};
export const reviewLabel = state => reviewLabels[state] ?? '待预审';
const coverageLabels = {covered:'已覆盖', partial:'部分覆盖', missing:'未覆盖'};
const reviewWarnings = ['pending_review', 'env_blocked', 'model_unconfigured', 'timeout', 'interrupted'];
const gapLabels = {missing_coverage:'漏测场景', weak_assertion:'断言薄弱', partial_coverage:'覆盖不全', evidence_check:'缺少步骤实证'};
const pill = (text, tone = '') => `<span class="badge${tone ? ` ${tone}` : ''}">${esc(text)}</span>`;
const coverageBadge = status => pill(coverageLabels[status] ?? '待预审', status === 'missing' || status === 'partial' ? 'warning' : '');

function gapList(gaps, showReqId = false) {
  return `<ul class="prd-gaps">${gaps.map(g => `<li>${showReqId ? pill(g.req_id) : ''}
    ${pill(gapLabels[g.kind] ?? '覆盖缺口', 'warning')} ${(g.case_ids ?? []).map(code => pill(code)).join(' ')}
    <small>${esc(g.summary)}</small></li>`).join('')}</ul>`;
}

export function caseViewSwitch(id, query) {
  return `<nav class="prd-switch" aria-label="用例视图">${[['list','用例列表'],['prd','按 PRD 条目覆盖视图']].map(([key,label]) => {
    const params = new URLSearchParams(query);
    params.set('view', key);
    const active = (query.get('view') || 'list') === key;
    return `<a data-nav class="button small${active ? ' primary' : ''}" ${active ? 'aria-current="page"' : ''} href="#/projects/${encodeURIComponent(id)}/cases?${esc(params)}">${label}</a>`;
  }).join('')}</nav>`;
}

export function coverageView(project, state) {
  const b = state.binding;
  if (!b || state.rebind_required) return `<p>${b ? 'CodeGate 地址已变更，请重新关联需求。' : '关联 CodeGate 需求后可查看 PRD 条目及验收条件。'}</p><button class="button" data-cg="bind">关联 CodeGate 需求</button>`;
  const review = state.design_review ?? state.watch.design_review;
  const dirty = state.design_review_local_dirty;
  const items = b.synced_items.filter(i => i.req_id !== 'PRD-GLOBAL' || i.acceptance_criteria?.length);
  const reviewGaps = review?.gaps ?? [];
  const cleanGaps = !dirty && !review?.stale && reviewGaps.length;
  const active = project.cases.filter(c => !c.deletion && c.status !== 'DEPRECATED' && state.cases[c.case_id]?.remote_sync_status !== 'deprecated');
  const groups = new Map(items.map(i => [i.req_id, []])), unlinked = [];
  for (const c of active) {
    const refs = state.cases[c.case_id]?.prd_refs ?? [];
    if (!refs.length) unlinked.push(c);
    for (const ref of new Set(refs)) groups.get(ref)?.push(c);
  }
  const mapped = [...groups.values()].filter(g => g.length).length;
  const content = c => c.versions.find(v => v.version === c.current_version).content;
  function caseRow(c, edit = false) {
    const v = content(c), meta = state.cases[c.case_id];
    const sync = meta?.pending_sync_error?.conflict ? '同步冲突' : meta?.pending_sync_error ? '同步失败' :
      meta?.last_synced_content_sha256 !== c.versions.find(x => x.version === c.current_version).content_sha256 ? '待同步' :
      ({aligned:'已对齐', needs_review:'PRD 已变更', unlinked:'未关联'}[meta?.remote_sync_status] ?? '待同步');
    return `<li><a data-nav href="#/projects/${encodeURIComponent(project.project_id)}/cases/${encodeURIComponent(c.case_id)}?tab=content">${esc(c.external_id)} · ${esc(c.title)}</a>
      ${pill(v.case_type ?? '未分类')} ${designBadges(v)} ${pill(v.status === 'CONFIRMED' ? '已确认' : '待确认')} ${pill(sync)}
      ${edit ? `<button class="button small" data-cg="edit-refs" data-value="${esc(c.case_id)}">关联 PRD 条目</button>` : ''}</li>`;
  }
  const cards = items.map(i => {
    const cases = groups.get(i.req_id), gaps = reviewGaps.filter(g => g.req_id === i.req_id);
    const mapping = review?.mappings?.find(m => m.req_id === i.req_id);
    const types = [...new Set(cases.map(c => content(c).scenario_type).filter(Boolean))];
    const criteria = (i.acceptance_criteria ?? []).map(criterion => {
      const match = (mapping?.criteria_results ?? mapping?.criteria ?? []).find(c => c.criterion === criterion);
      const matchingGaps = gaps.filter(g => g.missing_criteria?.includes(criterion));
      const codes = [...new Set([...(match?.case_ids ?? []), ...matchingGaps.flatMap(g => g.case_ids ?? [])])];
      const status = match?.status ?? (matchingGaps.length ? (codes.length ? 'partial' : 'missing') : undefined);
      const summary = match?.summary;
      const detail = summary && !matchingGaps.some(g => g.summary === summary) ? `<small>${esc(summary)}</small>` : '';
      return {status, html:`<li>${esc(criterion)} ${coverageBadge(status)} ${codes.map(code => pill(code)).join(' ')} ${detail}</li>`};
    });
    const open = criteria.some(c => c.status === 'missing' || c.status === 'partial');
    const covered = criteria.every(c => c.status === 'covered');
    return `<article class="prd-item"><header><h3>${esc(i.req_id)} · ${esc(i.title || i.text)}</h3>${pill(cases.length + ' 条用例', cases.length ? '' : 'warning')}
      ${types.map(t => pill(t)).join(' ')} ${coverageBadge(mapping?.status)} ${gaps.length ? pill(gaps.length + ' 项预审缺口', 'warning') : ''}</header>
      ${gaps.length ? gapList(gaps) : ''}
      ${criteria.length ? `<details class="prd-criteria"${open ? ' open' : ''}><summary>验收条件明细（${criteria.length} 条${covered ? ' · 全部已覆盖' : ''}）</summary>
        <ul>${criteria.map(c => c.html).join('')}</ul></details>` : ''}
      <ul>${cases.map(c => caseRow(c)).join('')}</ul><button class="button small" data-cg="addition" data-value="${esc(i.req_id)}" ${cleanGaps && gaps.length ? 'data-gap-source="design_review"' : ''}>${cleanGaps && gaps.length ? '补全此条目预审缺口' : '为此条目生成用例'}</button></article>`;
  });
  const remainingGaps = reviewGaps.filter(g => !groups.has(g.req_id));
  const reviewTone = review?.state === 'passed' ? 'success' : reviewWarnings.includes(review?.state) ? 'warning' : '';
  return `<div class="prd-summary"><strong>PRD v${esc(b.synced_prd_version)}</strong><span>本地有效用例 ${active.length}</span>
    <span>已关联条目 ${mapped} · 缺失条目 ${items.length - mapped}</span><span>未关联用例 ${unlinked.length}</span>
    ${pill(reviewLabel(review?.state), reviewTone)} ${dirty && review && review.state !== 'not_run' ? pill('本地有未同步修改', 'warning') : ''}
    <button class="button" data-cg="design-review">设计覆盖预审</button>
    ${cleanGaps ? '<button class="button primary" data-cg="addition-design-gaps">按预审缺口一键补全用例</button>' : ''}</div>
    ${cards.join('')}${remainingGaps.length ? `<section class="prd-item"><h3>未归入上述条目的预审缺口</h3>${gapList(remainingGaps, true)}</section>` : ''}
    <section class="prd-item"><h3>未关联 PRD 条目的用例 · ${unlinked.length}</h3>
    ${unlinked.length ? `<ul>${unlinked.map(c => caseRow(c, true)).join('')}</ul>` : '<p>暂无未关联用例</p>'}</section>`;
}
