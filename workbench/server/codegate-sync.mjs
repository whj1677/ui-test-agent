import fs from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {createHash, randomUUID} from 'node:crypto';
import {writeAtomicJson} from './atomic-json.mjs';
import {CodeGateError} from './codegate-client.mjs';
import {structuredReportSnapshot} from './report-snapshots.mjs';

const blank = () => ({binding: null, watch: {last_checked_at: null, remote_state: null,
  dismissed: null, unread_alert: false}, cases: {}});
const basis = b => ({reviewed_prd_id: b.synced_prd_id, reviewed_prd_content_sha256: b.synced_content_sha256});
const versionOf = c => c.versions.find(v => v.version === c.current_version);
const fail = message => { throw new CodeGateError(409, message); };
const conflict = row => ({message: '本地与云端用例均有修改', conflict: {
  sync_key: row.sync_key, server_revision: row.server_revision, server_case: row,
}});
const identity = (b, key = randomUUID()) => ({sync_key: key, base_server_revision: 0, prd_refs: [],
  prd_sync_basis: basis(b), remote_sync_status: 'unlinked', impact_reason: null,
  last_synced_content_sha256: null, pending_sync_error: null});

export function segmentIndex(markdown, source, items) {
  const known = new Set(items.map(item => item.req_id));
  let owner = null;
  const owners = markdown.split(/\r\n?|\n/).map(line => {
    const heading = /^##\s+(\S+)(?:\s|$)/.exec(line);
    if (heading || /^#\s/.test(line)) owner = known.has(heading?.[1]) ? heading[1] : null;
    return owner;
  });
  return Object.fromEntries(source.segments.filter(s => owners[s.location.line - 1])
    .map(s => [s.segment_id, owners[s.location.line - 1]]));
}
function inferredRefs(item, b) {
  const refs = [];
  function visit(ref, sourceId) {
    if (!ref || typeof ref !== 'object' || ref.validity === 'INVALID') return;
    const source = ref.snapshot_id ?? ref.source_id ?? sourceId;
    if ((!source || source === b.synced_source_id) && b.segment_to_req_id[ref.segment_id]) refs.push(b.segment_to_req_id[ref.segment_id]);
    for (const child of Object.values(ref)) if (typeof child === 'object') visit(child, source);
  }
  visit(item.root_source);
  return [...new Set(refs)];
}
function remoteContent(row) {
  const {requirements_origin, requirements_review, source_refs, ...content} = row.content_json;
  content.steps = content.steps.map(({source_refs, ...step}) => step);
  content.external_id ??= row.case_code;
  content.title ??= row.title;
  if (row.case_type === 'UNCLASSIFIED') delete content.case_type;
  else content.case_type = row.case_type;
  return content;
}

const activeCases = (state, cases) => cases.filter(c => !c.deletion && c.status !== 'DEPRECATED' && state.cases[c.case_id]?.remote_sync_status !== 'deprecated');
export function localCasesDigest(state, cases) {
  const rows = activeCases(state, cases).map(c => [c.case_id, versionOf(c).content_sha256, [...(state.cases[c.case_id]?.prd_refs ?? [])].sort()]);
  rows.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}
function hasUnsynced(state, cases) {
  return activeCases(state, cases).some(c => {
    const meta = state.cases[c.case_id];
    return !meta?.sync_key || meta.pending_sync_error || meta.last_synced_content_sha256 !== versionOf(c).content_sha256;
  });
}
export function designReviewDirty(state, cases) {
  const review = state.watch.design_review;
  let reason = null;
  if (!state.binding || !prdCurrent(state) || review && review.prd_id !== state.binding.synced_prd_id) reason = 'prd_changed';
  else if (review?.stale) reason = review.stale_reason || 'cases_changed';
  else if (!review || review.local_cases_digest !== localCasesDigest(state, cases) || hasUnsynced(state, cases)) reason = 'cases_changed';
  return {local_dirty: Boolean(reason), reason};
}
const designGapWarning = '本地用例或 PRD 自上次设计预审后已有变更，请先执行「同步并重新预审」刷新缺口后再一键补全';
const staleDesignDraft = () => {
  throw new CodeGateError(409, 'CODEGATE_DESIGN_REVIEW_STALE', '设计预审或本地用例已变更，请重新预审并核对缺口，生成新草稿后再转入用例库。');
};

function draftRevision(local, candidate, expectedVersion, rationale) {
  const draft = candidate.root_source;
  const content = {...candidate.content, external_id: local.external_id};
  const previous = versionOf(local).content;
  content.steps = content.steps.map(step => {
    const old = previous.steps[step.order - 1];
    if (old?.action !== step.action || old.expected !== step.expected) return step;
    return {...step, ...(old.verification_mode && {verification_mode:old.verification_mode}),
      ...(old.manual_expected && {manual_expected:old.manual_expected})};
  });
  return {content, expected_version:expectedVersion, rationale,
    root_source_update:{assistant_revision_id:draft.stable_id, step_sources:draft.step_sources}};
}

function missingReqIds(state, cases) {
  const covered = new Set(activeCases(state, cases).flatMap(({case_id}) => state.cases[case_id]?.prd_refs ?? []));
  return state.binding.synced_items.map(item => item.req_id).filter(ref => ref !== 'PRD-GLOBAL' && !covered.has(ref));
}
function prdCurrent(state) {
  const latest = state.watch.remote_state?.latest_confirmed_prd;
  return !latest || latest.id === state.binding.synced_prd_id && latest.content_sha256 === state.binding.synced_content_sha256;
}
function alertChanges(state, localCases) {
  const local = localCases.map(c => state.cases[c.case_id]).filter(Boolean);
  const affected = local.filter(m => m.remote_sync_status === 'needs_review')
    .map(m => [m.sync_key, m.review_revision ?? m.base_server_revision]);
  const known = new Set(Object.values(state.cases).map(m => m.sync_key));
  for (const pair of state.watch.remote_affected ?? []) if (!known.has(pair[0])) affected.push(pair);
  const conflicts = local.filter(m => m.pending_sync_error?.conflict)
    .map(m => [m.sync_key, m.pending_sync_error.conflict.server_revision]);
  return {latest_prd_id:state.watch.remote_state?.latest_confirmed_prd?.id ?? state.binding.synced_prd_id,
    affected_signature:affected.map(pair => JSON.stringify(pair)).sort(),
    conflict_signature:conflicts.map(pair => JSON.stringify(pair)).sort()};
}

function reconcileUnreadAlert(state, cases) {
  const changes = alertChanges(state, cases), dismissed = state.watch.dismissed;
  state.watch.unread_alert = Boolean(!prdCurrent(state) && changes.latest_prd_id !== dismissed?.latest_prd_id ||
    ['affected_signature','conflict_signature'].some(key => changes[key].some(value => !dismissed?.[key].includes(value))));
  if (state.watch.remote_state) state.watch.remote_state.case_summary.needs_review = changes.affected_signature.length;
  if (prdCurrent(state) && !changes.affected_signature.length && !changes.conflict_signature.length) delete state.watch.dismissed;
  return changes;
}

export function reportUploadEligibility(snapshot, binding = null, reason = '尚未关联 CodeGate 需求') {
  const deny = reason => ({eligible:false, reason});
  if (!['run','batch','native_task'].includes(snapshot.scope)) return deny('全项目最新汇总仅限本地预览，请从固定任务/批次上传');
  if (snapshot.codegate_mixed_prd) return deny('该快照跨 PRD 版本，请改选单次运行上传');
  if (reason) return deny(reason);
  const context = snapshot.codegate_context;
  if (!context || context.requirement_id !== binding.requirement_id || snapshot.codegate_server_url !== binding.server_url)
    return deny('该快照缺少当前需求的冻结上下文，请重新执行后上传');
  return {eligible:true, reason:null, build_label:context.build_label || '', environment:context.environment || ''};
}

export class CodeGateSync {
  constructor({client, caseManager, requirementsManager, reportSnapshots, onError = console.error}) {
    Object.assign(this, {client, caseManager, requirementsManager, reportSnapshots, onError});
    this.store = caseManager.store;
    this.queues = new Map();
  }
  file(id) { return path.join(this.store.projectDirectory(id), 'codegate-sync.json'); }
  async read(id) {
    try { return JSON.parse(await fs.readFile(this.file(id), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return blank(); throw error; }
  }
  save(id, state) { return writeAtomicJson(this.file(id), state); }
  serial(id, operation) {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => operation(await this.read(id)));
    this.queues.set(id, next);
    const remove = () => { if (this.queues.get(id) === next) this.queues.delete(id); };
    next.then(remove, remove);
    return next;
  }
  bound(state) {
    if (!state.binding) fail('请先关联 CodeGate 需求');
    if (state.binding.server_url !== this.client.config.base_url) fail('CodeGate 地址已变更，请重新关联需求');
    return state.binding;
  }
  async missingReqIds(id, state) {
    if (!state.binding) return [];
    const {cases} = await this.store.getProject(id);
    return missingReqIds(state, cases);
  }
  async status(id) {
    const state = await this.read(id);
    const cases = state.binding ? (await this.store.getProject(id)).cases : [];
    return {...state, missing_req_ids: state.binding ? missingReqIds(state, cases) : [],
      design_review: state.watch.design_review ?? null, design_review_local_dirty: designReviewDirty(state, cases).local_dirty,
      rebind_required: Boolean(state.binding && state.binding.server_url !== this.client.config.base_url)};
  }
  async pullPrd(id, {requirement_id, rebind = false} = {}) {
    const old = await this.read(id);
    const req = requirement_id ?? this.bound(old).requirement_id;
    const url = this.client.config.base_url;
    const same = old.binding?.server_url === url && old.binding.requirement_id === req;
    if (!same && old.binding && !rebind) fail('请确认重新关联需求');
    const pkg = await this.client.fetchPrdPackage(req);
    const prd = pkg.latest_confirmed_prd;
    if (!prd) fail('该需求尚无已确认的 PRD');
    const changed = !same || old.binding.synced_prd_id !== prd.id || old.binding.synced_content_sha256 !== prd.content_sha256;
    const source = changed && await this.requirementsManager.upload(id, {kind: 'PRD', fileName: 'CodeGate-' + req + '.md',
      attach_to_workspace: true, workspace_epoch: (await this.requirementsManager.workspace(id)).workspace.epoch,
      documentVersion: 'v' + prd.version, documentStatus: 'CONFIRMED', body: Buffer.from(pkg.markdown, 'utf8')});
    return this.serial(id, async current => {
      if (url !== this.client.config.base_url || current.binding?.synced_source_id !== old.binding?.synced_source_id) fail('连接或 PRD 已变更，请重试');
      const state = same ? current : blank();
      state.binding = {...state.binding, server_url: url, project_id: pkg.project_id, project_name: pkg.project_name,
        requirement_id: pkg.requirement_id, requirement_title: pkg.requirement_title, synced_prd_id: prd.id,
        synced_prd_version: prd.version, synced_content_sha256: prd.content_sha256, synced_items: prd.items,
        synced_source_id: source ? source.snapshot_id : state.binding.synced_source_id,
        segment_to_req_id: source ? segmentIndex(pkg.markdown, source, prd.items) : state.binding.segment_to_req_id,
        auto_sync_cases: state.binding?.auto_sync_cases ?? true};
      if (!same) {
        for (const [caseId, meta] of Object.entries(current.cases))
          state.cases[caseId] = {...identity(state.binding, meta.sync_key), refs_explicit: true};
      }
      state.watch.prd_diff = state.watch.remote_state?.prd_diff?.to_prd_id === prd.id
        ? state.watch.remote_state.prd_diff : prd.diff;
      const remote = state.watch.remote_state;
      if (remote && (!remote.latest_confirmed_prd || remote.latest_confirmed_prd.version <= prd.version)) remote.latest_confirmed_prd = prd;
      state.watch.uncovered_gaps = pkg.uncovered_gaps;
      reconcileUnreadAlert(state, (await this.store.getProject(id)).cases);
      await this.save(id, state);
      return state;
    });
  }
  async applyRemote(id, state, local, row, meta) {
    const content = remoteContent(row);
    if (!local) {
      const b = state.binding;
      local = await this.caseManager.createCase(id, {content, silent: true,
        root_source: {type: 'codegate-sync', stable_id: ['codegate', b.server_url, b.requirement_id, row.sync_key].join(':'),
          sync_key: row.sync_key, server_url: b.server_url, requirement_id: b.requirement_id}});
    } else if (!isDeepStrictEqual(versionOf(local).content, content)) {
      local = await this.caseManager.reviseCaseFromAssistant(id, local.case_id, {content, silent: true,
        expected_version: local.current_version, rationale: 'CODEGATE_PULL'});
    }
    state.cases[local.case_id] = {...meta, sync_key: row.sync_key, base_server_revision: row.server_revision,
      prd_refs: row.prd_item_ids, refs_explicit: true, prd_sync_basis: {reviewed_prd_id: row.prd_id, reviewed_prd_content_sha256: row.prd_content_sha256},
      remote_sync_status: row.sync_status, impact_reason: row.impact_reason, requested_status: null, pending_request: null, pending_sync_error: null,
      last_synced_content_sha256: versionOf(local).content_sha256, remote_content_sha256: row.content_sha256};
    reconcileUnreadAlert(state, (await this.store.getProject(id)).cases);
    await this.save(id, state);
  }
  pullCases(id) {
    return this.serial(id, async state => {
      const b = this.bound(state);
      const {cases} = await this.client.listTestCases(b.requirement_id);
      const project = await this.store.getProject(id);
      for (const row of cases) {
        const entry = Object.entries(state.cases).find(([, value]) => value.sync_key === row.sync_key);
        const local = entry ? project.cases.find(item => item.case_id === entry[0]) : project.cases.find(item =>
          item.root_source.sync_key === row.sync_key && item.root_source.server_url === b.server_url && item.root_source.requirement_id === b.requirement_id);
        if (entry && !local) continue;
        const meta = entry?.[1] ?? identity(b, row.sync_key);
        if (entry && row.server_revision <= meta.base_server_revision) continue;
        if (entry && (meta.pending_sync_error || meta.last_synced_content_sha256 !== versionOf(local).content_sha256)) {
          meta.pending_sync_error = conflict(row);
          await this.save(id, state);
        } else await this.applyRemote(id, state, local, row, meta);
      }
      reconcileUnreadAlert(state, (await this.store.getProject(id)).cases);
      await this.save(id, state);
      return state;
    });
  }
  async push(id, state, ids, mode, {deprecate = false, alignPrd = false} = {}) {
    const b = this.bound(state);
    const project = await this.store.getProject(id);
    const selected = ids ? ids.map(key => project.cases.find(item => item.case_id === key)) : project.cases;
    if (selected.includes(undefined)) throw Error('CASE_NOT_FOUND');
    const cases = selected.map(item => {
      const meta = state.cases[item.case_id] ??= identity(b);
      if (meta.pending_sync_error?.conflict) fail('请先解决用例同步冲突');
      if (!meta.prd_refs.length && !meta.refs_explicit) meta.prd_refs = inferredRefs(item, b);
      const version = versionOf(item);
      if (deprecate) meta.requested_status = 'deprecated';
      return {sync_key: meta.sync_key, base_server_revision: meta.base_server_revision, case_code: item.external_id,
        title: item.title, case_type: version.content.case_type || 'UNCLASSIFIED', content_json: version.content,
        content_sha256: version.content_sha256.toLowerCase(), prd_item_ids: meta.prd_refs, ...(alignPrd ? basis(b) : meta.prd_sync_basis),
        status: meta.requested_status ?? (meta.remote_sync_status === 'deprecated' ? 'deprecated' : 'active')};
    });
    const fingerprint = createHash('sha256').update(JSON.stringify([mode, cases])).digest('hex');
    const prior = selected.length && state.cases[selected[0].case_id].pending_request;
    const request = prior?.fingerprint === fingerprint ? prior : {fingerprint, request_id: randomUUID()};
    for (const item of selected) state.cases[item.case_id].pending_request = request;
    await this.save(id, state);
    try {
      this.bound(state);
      const {receipts, conflicts} = await this.client.syncTestCases(b.requirement_id, {request_id: request.request_id, mode, cases});
      if (conflicts?.length) throw new CodeGateError(409, '请先解决用例同步冲突', {conflicts});
      const byKey = new Map(selected.map(item => [state.cases[item.case_id].sync_key, item]));
      if (!Array.isArray(receipts) || receipts.length !== selected.length || new Set(receipts.map(r => r?.sync_key)).size !== receipts.length ||
          receipts.some(r => !byKey.has(r?.sync_key) || !Number.isInteger(r.server_revision) || !r.sync_status))
        throw new CodeGateError(502, 'CodeGate 用例同步回执不完整，请重试');
      const rejected = receipts.filter(r => r.sync_status === 'conflict');
      if (rejected.length) throw new CodeGateError(409, '请先解决用例同步冲突', {conflicts:rejected});
      for (const receipt of receipts) {
        const item = byKey.get(receipt.sync_key);
        Object.assign(state.cases[item.case_id], {base_server_revision: receipt.server_revision, remote_sync_status: receipt.sync_status,
          last_synced_content_sha256: versionOf(item).content_sha256, remote_content_sha256: versionOf(item).content_sha256.toLowerCase(),
          ...(receipt.sync_status === 'aligned' && {impact_reason: null, ...(alignPrd && {prd_sync_basis: basis(b)})}), requested_status: null, pending_request: null, pending_sync_error: null});
      }
    } catch (error) {
      for (const item of selected) {
        const meta = state.cases[item.case_id];
        const clash = error.detail?.conflicts?.find(row => row.sync_key === meta.sync_key);
        meta.pending_sync_error = {message: error.message, ...(clash && {conflict: clash})};
      }
      reconcileUnreadAlert(state, project.cases);
      await this.save(id, state);
      throw error;
    }
    reconcileUnreadAlert(state, project.cases);
    await this.save(id, state);
    return state;
  }
  syncCases(id, ids = null) { return this.serial(id, state => this.push(id, state, ids, ids ? 'upsert' : 'full')); }
  triggerDesignReview(id, {force = false, sync_first = true} = {}) {
    return this.serial(id, async state => {
      this.bound(state);
      if (!prdCurrent(state)) fail('请先同步新版 PRD');
      const {cases} = await this.store.getProject(id);
      if (sync_first) await this.push(id, state, null, 'full');
      if (hasUnsynced(state, cases)) fail('请先同步本地用例');
      const review = await this.client.startDesignReview(this.bound(state).requirement_id, {force});
      state.watch.design_review = {...review, local_cases_digest: localCasesDigest(state, cases)};
      await this.save(id, state);
      return {...state.watch.design_review, ...designReviewDirty(state, (await this.store.getProject(id)).cases)};
    });
  }
  getDesignReview(id) {
    return this.serial(id, async state => {
      const remote = await this.client.designReview(this.bound(state).requirement_id);
      const cached = state.watch.design_review, {cases} = await this.store.getProject(id);
      const same = cached && cached.review_id === remote.review_id && cached.fingerprint === remote.fingerprint;
      const digest = same && cached.local_cases_digest ? cached.local_cases_digest :
        !remote.stale && !hasUnsynced(state, cases) ? localCasesDigest(state, cases) : null;
      state.watch.design_review = {...remote, local_cases_digest: digest};
      await this.save(id, state);
      return {...state.watch.design_review, ...designReviewDirty(state, cases)};
    });
  }
  onCaseMutated(id, caseId) {
    return this.serial(id, state => {
      if (state.binding?.auto_sync_cases && state.binding.server_url === this.client.config.base_url)
        return this.push(id, state, [caseId], 'upsert');
    }).catch(error => this.onError(error.message));
  }
  update(id, action, input) {
    return this.serial(id, async state => {
      const b = this.bound(state);
      if (action === 'dismiss') {
        state.watch.dismissed = alertChanges(state, (await this.store.getProject(id)).cases);
        state.watch.unread_alert = false;
      }
      else if (action === 'acknowledge' || action === 'acknowledge-all') {
        if (!prdCurrent(state)) fail('请先同步新版 PRD');
        const {cases} = await this.store.getProject(id);
        const ids = cases.map(c => c.case_id).filter(key => {
          const meta = state.cases[key];
          return meta?.remote_sync_status === 'needs_review' && !meta.pending_sync_error?.conflict && meta.requested_status !== 'deprecated';
        });
        if (action === 'acknowledge' && !ids.includes(input.case_id)) fail('该用例当前不可确认');
        return ids.length ? this.push(id, state, action === 'acknowledge' ? [input.case_id] : ids, 'upsert', {alignPrd: true}) : state;
      }
      else if (action === 'auto-sync') b.auto_sync_cases = input.enabled === true;
      else {
        const local = (await this.store.getProject(id)).cases.find(c => c.case_id === input.case_id);
        if (!local) throw Error('CASE_NOT_FOUND');
        const meta = state.cases[local.case_id] ??= identity(b);
        if (action === 'refs') {
          if (!Array.isArray(input.prd_refs) || input.prd_refs.some(ref => !b.synced_items.some(item => item.req_id === ref)))
            throw new CodeGateError(400, '请选择当前 PRD 条目');
          Object.assign(meta, {prd_refs: [...new Set(input.prd_refs)], refs_explicit: true});
          if (!meta.prd_sync_basis.reviewed_prd_id && meta.remote_sync_status !== 'needs_review') meta.prd_sync_basis = basis(b);
        } else if (action === 'resolve') {
          const clash = meta.pending_sync_error?.conflict;
          if (!clash || input.server_revision !== clash.server_revision) fail('冲突已变化，请重新核对');
          if (input.choice === 'cloud') {
            if (!clash.server_case) fail('云端没有此用例');
            await this.applyRemote(id, state, local, clash.server_case, meta);
            return state;
          }
          if (input.choice !== 'local') throw new CodeGateError(400, '请选择冲突解决方式');
          meta.base_server_revision = clash.server_revision;
          meta.pending_sync_error = null;
        }
        return this.push(id, state, [local.case_id], 'upsert', {deprecate: action === 'deprecate'});
      }
      await this.save(id, state);
      return state;
    });
  }
  async bindings() {
    if (!this.client.config.base_url) return [];
    const entries = await fs.readdir(this.store.projectsRoot, {withFileTypes: true});
    const states = await Promise.all(entries.filter(e => e.isDirectory() && /^project-[a-z0-9-]{8,80}$/.test(e.name))
      .map(async e => [e.name, await this.read(e.name)]));
    return states.filter(([, s]) => s.binding && s.binding.server_url === this.client.config.base_url);
  }
  async alerts() {
    const alerts = [];
    for (const [project_id] of await this.bindings()) {
      await this.serial(project_id, async state => {
        const unread = state.watch.unread_alert;
        const changes = reconcileUnreadAlert(state, (await this.store.getProject(project_id)).cases);
        if (unread !== state.watch.unread_alert) await this.save(project_id, state);
        if (!state.watch.unread_alert) return;
        const prd_updated = !prdCurrent(state), needs_review_count = changes.affected_signature.length,
          conflict_count = changes.conflict_signature.length;
        const summary = [prd_updated && '云端确认版 PRD 已更新', needs_review_count && needs_review_count + ' 条用例待复核',
          conflict_count && conflict_count + ' 个同步冲突待解决'].filter(Boolean).join('，');
        alerts.push({project_id, title:state.binding.requirement_title, summary, prd_updated, needs_review_count, conflict_count});
      });
    }
    return alerts;
  }
  poll() {
    this.polling ??= this.checkBindings().finally(() => { this.polling = null; });
    return this.polling;
  }
  async checkBindings() {
    const bound = await this.bindings();
    if (!bound.length) return;
    const config = this.client.config;
    const rows = await this.client.watchPrds(bound.map(([, {binding: b}]) => ({requirement_id: b.requirement_id,
      known_prd_id: b.synced_prd_id, known_content_sha256: b.synced_content_sha256})));
    for (const [i, [id, before]] of bound.entries()) await this.serial(id, async state => {
      const row = rows[i], b = state.binding;
      if (this.client.config !== config || b?.synced_source_id !== before.binding.synced_source_id || row.requirement_id !== b.requirement_id) return;
      const watch = state.watch;
      const affected = [];
      if (row.changed || row.case_summary.needs_review || watch.remote_state?.case_summary.needs_review) {
        const remote = await this.client.listTestCases(b.requirement_id);
        for (const item of remote.cases) {
          if (item.sync_status === 'needs_review') affected.push([item.sync_key, item.server_revision]);
          const meta = Object.values(state.cases).find(m => m.sync_key === item.sync_key);
          if (!meta) continue;
          Object.assign(meta, {remote_sync_status: item.sync_status, review_revision:item.server_revision, impact_reason: item.impact_reason});
          if (meta.remote_content_sha256 === item.content_sha256 && !meta.pending_sync_error &&
              JSON.stringify(meta.prd_refs) === JSON.stringify(item.prd_item_ids)) {
            meta.base_server_revision = item.server_revision;
            meta.prd_sync_basis = {reviewed_prd_id: item.prd_id, reviewed_prd_content_sha256: item.prd_content_sha256};
          }
        }
      }
      Object.assign(watch, {remote_state:row, remote_affected:affected, last_checked_at:new Date().toISOString(), uncovered_gaps:row.uncovered_gaps});
      if (row.prd_diff) watch.prd_diff = row.prd_diff;
      reconcileUnreadAlert(state, (await this.store.getProject(id)).cases);
      await this.save(id, state);
    });
  }
  start() {
    if (this.running) return;
    this.running = true;
    const schedule = () => {
      if (!this.running) return;
      this.timer = setTimeout(async () => {
        try { await this.poll(); } catch (error) { this.onError(error.message); }
        schedule();
      }, this.client.config.poll_interval_seconds * 1000);
      this.timer.unref();
    };
    schedule();
  }
  get active() { return Boolean(this.polling || this.queues.size); }
  stop() { this.running = false; clearTimeout(this.timer); }
  async shutdown() {
    this.stop();
    await Promise.allSettled([this.polling, ...this.queues.values()]);
  }
  async assistantContext(id, input) {
    const state = await this.read(id), b = this.bound(state);
    if (input.mode === 'prd_gap_addition' && input.gap_source === 'design_review') {
      const {cases} = await this.store.getProject(id), review = state.watch.design_review;
      if (input.source_id !== b.synced_source_id || !review?.gaps?.length || designReviewDirty(state, cases).local_dirty) fail(designGapWarning);
      if (input.target_req_ids != null && !Array.isArray(input.target_req_ids)) fail('请选择当前 PRD 中的条目');
      const items = b.synced_items.filter(i => !input.target_req_ids?.length || input.target_req_ids.includes(i.req_id));
      if (input.gap_index !== undefined && input.fingerprint !== review.fingerprint) fail(designGapWarning);
      const gaps = review.gaps.filter((g,index) => (input.gap_index === undefined || input.gap_index === index) && items.some(i => i.req_id === g.req_id));
      const refs = [...new Set(gaps.map(g => g.req_id))];
      if (!refs.length) fail('所选条目没有预审缺口');
      const weakCodes = new Set(gaps.filter(g => g.kind === 'weak_assertion').flatMap(g => [...(g.case_ids ?? []), g.case_code].filter(Boolean)));
      const existing_cases = [], weak_cases = [];
      for (const c of activeCases(state, cases)) {
        const meta = state.cases[c.case_id], content = versionOf(c).content;
        const {case_id, external_id, title} = c, prd_refs = meta?.prd_refs ?? [];
        if (prd_refs.some(ref => refs.includes(ref))) existing_cases.push({case_id, external_id, title, prd_refs,
          case_type: content.case_type, scenario_type: content.scenario_type, priority: content.priority});
        if ([case_id, external_id, meta?.sync_key].some(key => weakCodes.has(key))) weak_cases.push({case_id, external_id, prd_refs, content, version: c.current_version});
      }
      return {mode: input.mode, source_id: b.synced_source_id, gap_source: 'design_review', target_req_ids: refs,
        design_review_snapshot: {fingerprint:review.fingerprint, local_cases_digest:review.local_cases_digest},
        items: items.filter(i => refs.includes(i.req_id)), gaps, existing_cases, weak_cases,
        weak_case_map: Object.fromEntries(weak_cases.flatMap(c => [[c.case_id, c.case_id], [c.external_id, c.case_id]]))};
    }
    if (!['prd_diff_revision', 'prd_gap_addition'].includes(input.mode) || input.source_id !== b.synced_source_id ||
        state.watch.remote_state?.latest_confirmed_prd?.version > b.synced_prd_version) fail('请先同步新版 PRD');
    const revision = input.mode === 'prd_diff_revision';
    const target = revision && (await this.store.getProject(id)).cases.find(item => item.case_id === input.target_case_id);
    if (revision && !target) throw Error('CASE_NOT_FOUND');
    let refs = input.target_req_ids ?? (state.cases[target?.case_id]?.prd_refs ?? []).filter(ref => b.synced_items.some(item => item.req_id === ref));
    if (!Array.isArray(refs) || refs.some(ref => !b.synced_items.some(item => item.req_id === ref))) fail('请选择当前 PRD 中的条目');
    if (!revision && !refs.length) {
      refs = await this.missingReqIds(id, state);
      if (!refs.length) fail('当前 PRD 条目均已关联测试用例');
    }
    return {mode: input.mode, source_id: b.synced_source_id, target_case_id: target?.case_id,
      target_version: target?.current_version, old_content: target ? versionOf(target).content : null,
      target_req_ids: refs, prd_diff: input.prd_diff ?? state.watch.prd_diff,
      items: b.synced_items.filter(item => refs.includes(item.req_id)),
      gaps: (state.watch.uncovered_gaps ?? []).filter(item => refs.includes(item.req_id))};
  }
  async reviseDraft(id, local, candidate, expectedVersion, rationale) {
    if (local.root_source.assistant_revision_id === candidate.root_source.stable_id) return;
    await this.caseManager.reviseCaseFromAssistant(id, local.case_id,
      {...draftRevision(local, candidate, expectedVersion, rationale), silent:true});
  }
  transfer(id, context, batchId, candidates) {
    return this.serial(id, async state => {
      const b = this.bound(state);
      if (b.synced_source_id !== context.source_id || state.watch.remote_state?.latest_confirmed_prd?.version > b.synced_prd_version)
        fail('草稿对应的 PRD 已变更，请重新修订');
      let result;
      if (context.gap_source === 'design_review') return this.transferDesignGaps(id, state, context, batchId, candidates);
      if (context.target_case_id) {
        if (candidates.length !== 1) fail('原地修订每次只能确认一份草稿');
        const candidate = candidates[0];
        const local = (await this.store.getProject(id)).cases.find(c => c.case_id === context.target_case_id);
        const draftId = candidate.root_source.stable_id;
        if (local.root_source.assistant_revision_id === draftId && state.cases[local.case_id]?.last_transfer === batchId)
          return {batch_id: batchId, added: 0, imported_case_ids: [], matched_case_ids: [local.case_id]};
        await this.reviseDraft(id, local, candidate, context.target_version, 'PRD_DIFF_REVISION');
        result = {batch_id: batchId, added: 0, imported_case_ids: [], matched_case_ids: [local.case_id]};
      } else result = await this.caseManager.transferAssistantCases(id, batchId, candidates, {silent: true});
      const ids = [...result.imported_case_ids, ...result.matched_case_ids];
      const locals = !context.target_case_id && context.mode === 'prd_gap_addition' && context.target_req_ids.length > 1
        ? new Map((await this.store.getProject(id)).cases.map(item => [item.case_id, item])) : null;
      for (const key of ids) {
        const meta = state.cases[key] ??= identity(b);
        const local = locals?.get(key);
        const refs = local ? inferredRefs(local, b).filter(ref => context.target_req_ids.includes(ref)) : [];
        Object.assign(meta, {prd_refs: refs.length ? refs : context.target_req_ids, refs_explicit: true, prd_sync_basis: basis(b), last_transfer: batchId});
      }
      await this.save(id, state);
      if (b.auto_sync_cases && ids.length) void this.syncCases(id, ids).catch(error => this.onError(error.message));
      return result;
    });
  }
  async transferDesignGaps(id, state, context, batchId, candidates) {
    const project = await this.store.getProject(id), {cases} = project, b = state.binding;
    const snapshot = context.design_review_snapshot;
    const validate = snapshot?.local_cases_digest ? ({cases}) => {
      if (localCasesDigest(state, cases) !== snapshot.local_cases_digest) staleDesignDraft();
    } : undefined;
    const committed = project.imports.some(item => item.preview_id === batchId);
    if (snapshot && !committed) {
      validate?.(project);
      const review = await this.client.designReview(b.requirement_id);
      if (review.stale || review.fingerprint !== snapshot.fingerprint) staleDesignDraft();
    }
    const revisions = new Map(), additions = [], refsByDraft = new Map();
    const missing = [...new Set(context.gaps.filter(g => g.kind !== 'weak_assertion').map(g => g.req_id))];
    const resolveWeak = key => Object.hasOwn(context.weak_case_map, key) ? context.weak_case_map[key] : null;
    for (const candidate of candidates) {
      const {external_id} = candidate.content;
      const explicit = resolveWeak(candidate.target_case_id), byCode = resolveWeak(external_id);
      const target = explicit || byCode;
      if ((candidate.target_case_id && !target) || (explicit && byCode && explicit !== byCode) || revisions.has(target)) fail('原地修订的目标用例不一致');
      let refs = inferredRefs(candidate, b).filter(ref => context.target_req_ids.includes(ref));
      if (target) {
        const local = cases.find(c => c.case_id === target), frozen = context.weak_cases.find(c => c.case_id === target);
        if (!local || (local.current_version !== frozen.version && local.root_source.assistant_revision_id !== candidate.root_source.stable_id)) fail('目标用例已变更，请重新预审');
        const codes = [target, local.external_id, state.cases[target]?.sync_key];
        refs = [...new Set([...refs, ...context.gaps.filter(g => g.kind === 'weak_assertion' &&
          [...(g.case_ids ?? []), g.case_code].some(code => code && codes.includes(code))).map(g => g.req_id)])];
        revisions.set(target, {candidate, local});
      } else {
        if (cases.some(c => c.external_id === external_id && c.root_source.stable_id !== candidate.root_source.stable_id)) throw Error('CASE_ASSISTANT_EXTERNAL_ID_CONFLICT');
        refs = refs.filter(ref => missing.includes(ref));
        if (!refs.length) {
          if (missing.length !== 1) fail('请在新增用例的步骤中引用对应缺口的 PRD 条目');
          refs = missing;
        }
        additions.push(candidate);
      }
      refsByDraft.set(candidate.root_source.stable_id, refs);
    }
    function link(caseId, draftId) {
      const meta = state.cases[caseId] ??= identity(b);
      Object.assign(meta, {prd_refs: [...new Set([...meta.prd_refs, ...refsByDraft.get(draftId)])],
        refs_explicit: true, prd_sync_basis: basis(b), last_transfer: batchId});
    }
    const changes = [];
    for (const [caseId, {candidate, local}] of revisions) {
      if (local.root_source.assistant_revision_id !== candidate.root_source.stable_id)
        changes.push([caseId, draftRevision(local, candidate, local.current_version, 'DESIGN_REVIEW_WEAK_ASSERTION')]);
    }
    const receipt = await this.caseManager.transferAssistantCases(id, batchId, additions, {silent:true, revisions:changes, validate});
    const result = {...receipt, matched_case_ids:[...new Set([...receipt.matched_case_ids, ...revisions.keys()])]};
    const ids = [...result.imported_case_ids, ...result.matched_case_ids];
    for (const local of (await this.store.getProject(id)).cases.filter(c => ids.includes(c.case_id))) {
      const draftId = revisions.get(local.case_id)?.candidate.root_source.stable_id ?? local.root_source.stable_id;
      link(local.case_id, draftId);
    }
    await this.save(id, state);
    if (b.auto_sync_cases && ids.length) void this.syncCases(id, ids).catch(error => this.onError(error.message));
    return result;
  }
  async freezeBuildRecords(previous, next) {
    if (!next.source?.project_id) return;
    const runs = task => [
      ...(task.development?.self_tests ?? []).map(r => ({...r, run_id: task.task_id + '-dev-' + r.number})),
      ...(task.development?.independent_validations ?? []).map(r => ({...r, run_id: task.task_id + '-independent-' + r.number})),
      ...(task.candidates ?? []).flatMap(c => c.trial_runs ?? []),
    ];
    const existing = new Set(runs(previous).map(r => r.run_id));
    for (const run of runs(next)) {
      if (!run.run_id || !run.started_at || existing.has(run.run_id)) continue;
      const frozen = await this.freeze(next.source.project_id, [{case_id: run.executed_case_id ?? next.source.case_id,
        external_id: run.executed_external_id ?? next.source.external_id}], {build_label: run.software_version,
        environment: run.environment_id ?? next.environment_ref?.environment_id, executed_at: new Date(run.started_at).toISOString()});
      if (frozen) (next.codegate_runs ??= {})[run.run_id] = frozen;
      existing.add(run.run_id);
    }
  }
  async freeze(id, items, {build_label, environment, executed_at}) {
    const state = await this.read(id), b = state.binding;
    if (!b || b.server_url !== this.client.config.base_url) return null;
    return {codegate_server_url: b.server_url, codegate_context: {requirement_id: b.requirement_id, prd_id: b.synced_prd_id,
      prd_version: b.synced_prd_version, prd_content_sha256: b.synced_content_sha256,
      build_label: build_label || null, environment: environment || null, executed_at},
      entries: items.map(item => {
        const meta = state.cases[item.case_id];
        return {sync_key: meta?.sync_key ?? null, server_revision: meta?.base_server_revision ?? 0,
          prd_refs: meta?.prd_refs ?? [], case_code: item.external_id, actual_executed_at: executed_at};
      })};
  }
  uploadBindingReason(binding) {
    if (binding && binding.server_url !== this.client.config.base_url) return 'CodeGate 服务地址已变更，请重新关联需求';
    return binding && this.client.publicConfig().authenticated ? null : '尚未关联 CodeGate 需求';
  }
  async uploadEligibility(id, snapshot, state) {
    const {binding} = state ?? await this.read(id);
    return reportUploadEligibility(snapshot, binding, this.uploadBindingReason(binding));
  }
  async pushReport(id, input) {
    const snapshot = await this.reportSnapshots.get(input.report_id, id);
    return this.serial(id, async state => {
      const eligibility = await this.uploadEligibility(id, snapshot, state);
      if (!eligibility.eligible) fail(eligibility.reason);
      const b = state.binding;
      const pkg = await this.client.fetchPrdPackage(b.requirement_id);
      let batchId = input.batch_id;
      if (this.client.config.base_url !== b.server_url) fail('CodeGate 地址已变更');
      if (input.create_batch) batchId = (await this.client.createBatch(b.requirement_id, {build_label: input.build_label, environment: input.environment})).id;
      else if (!pkg.batches.some(batch => batch.id === batchId)) fail('请选择此需求的批次');
      if (this.client.config.base_url !== b.server_url) fail('CodeGate 地址已变更');
      const report = structuredReportSnapshot(snapshot);
      delete report.codegate_server_url;
      try {
        const result = await this.client.uploadReport(batchId, report);
        return {batch_id: batchId, result};
      } catch (error) {
        if (error instanceof CodeGateError) error.batch_id = batchId;
        throw error;
      }
    });
  }
}

