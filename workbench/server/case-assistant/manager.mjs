import { randomUUID, createHash } from 'node:crypto';
import { clearMatchingEdit } from '../requirements/workspace-store.mjs';
import { CaseAssistantStore } from './store.mjs';
import { checkAssistantOutput, exportAssistantWorkbook } from './output.mjs';

const now = () => new Date().toISOString();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function linkageMessage(linkage, text) {
  const {old_content, target_req_ids, items, prd_diff} = linkage;
  const action = linkage.mode === 'prd_diff_revision' ? `修订 ${old_content.external_id}` : '按 PRD 生成用例';
  const title = action + (target_req_ids.length ? `（${target_req_ids.join('、')}）` : '');
  const targets = items.map(item => [item.req_id, item.title || item.text].filter(Boolean).join(' · '));
  const changes = (prd_diff?.modified ?? []).filter(item => target_req_ids.includes(item.req_id)).flatMap(item =>
    [['rules_added', '新增规则'], ['rules_removed', '移除规则'], ['criteria_added', '新增验收条件'], ['criteria_removed', '移除验收条件']]
      .filter(([field]) => item[field]?.length)
      .map(([field, label]) => `${item.req_id} ${label} ${item[field].length} 项：${item[field][0]}${item[field].length > 1 ? '等' : ''}`));
  return {title, text: [old_content?.title ? `${action}《${old_content.title}》` : action,
    ...targets, prd_diff?.summary, ...changes,
    ...(linkage.gaps ?? []).map(g => [g.req_id, g.kind, g.summary, ...(g.missing_criteria ?? [])].filter(Boolean).join(' · ')),
    linkage.existing_cases?.length && '已关联：' + linkage.existing_cases.map(c => c.external_id + ' ' + c.title).join('、'),
    linkage.weak_cases?.length && '原地补强：' + linkage.weak_cases.map(c => c.external_id).join('、'), text.trim()].filter(Boolean).join('\n')};
}
function effectiveTurn(turn) {
  return { ...turn, cases: (turn.cases ?? []).map((item, index) => turn.edited_cases?.[index] ?? item) };
}
function checkedTurn(value, turn) {
  const end = value.messages.findIndex(message => message.id === turn.user_message_id);
  return checkAssistantOutput(effectiveTurn(turn), { sources: turn.source_snapshots, messages: value.messages.slice(0, end + 1) });
}
const draftSourceId = (id, turnId, index) => `case-assistant:${id}:${turnId}:${index}`;
const publicConversation = (value, project) => ({ ...value, sources: value.sources.map(({ segments, ...source }) => source),
  turns: value.turns.map(turn => {
    const { source_snapshots, edited_cases, ...visible } = turn;
    // Recheck older drafts with today's export rules without overwriting their history.
    if (turn.status === 'COMPLETED' || turn.partial_draft) {
      const checked = checkedTurn(value, turn);
      const imported = new Map();
      for (const item of [...project?.cases ?? [], ...project?.deleted_cases ?? []]) {
        if (item.root_source?.type === 'case-assistant') imported.set(item.root_source.stable_id, item);
        if (item.root_source?.assistant_revision_id) imported.set(item.root_source.assistant_revision_id, item);
      }
      visible.cases = checked.cases.map((item, index) => {
        const draftId = draftSourceId(value.id, turn.id, index);
        const entry = imported.get(draftId);
        return { ...item, ...(edited_cases?.[index] ? { original: turn.cases[index] } : {}),
          ...(entry ? { transferred_case_id: entry.case_id, transferred_deleted: Boolean(entry.deletion) } : {}) };
      });
      visible.draft_revision = turn.draft_revision ?? 0;
      visible.checks = checked.checks;
    }
    return visible;
  }) });
const safeError = error => /^CASE_ASSISTANT_[A-Z0-9_]{1,100}$/.test(error?.message || '')
  ? error.message : 'CASE_ASSISTANT_GENERATION_FAILED';

function completedTurn(value, turnId, revision) {
  const turn = value.turns.find(item => item.id === turnId);
  if (!turn) throw Error('CASE_ASSISTANT_TURN_NOT_FOUND');
  if (turn.status !== 'COMPLETED' && !turn.partial_draft) throw Error('CASE_ASSISTANT_DRAFT_NOT_READY');
  if (!Number.isSafeInteger(revision) || revision !== (turn.draft_revision ?? 0)) throw Error('CASE_ASSISTANT_DRAFT_REVISION_CONFLICT');
  return turn;
}

function editCase(original, input, caseId) {
  const fields = { case_type: 30, external_id: 200, title: 500, module: 500, preconditions: 5000, test_data: 5000 };
  const field = (value, max) => {
    if (typeof value !== 'string' || value.length > max) throw Error('CASE_ASSISTANT_DRAFT_INVALID');
    return value.trim();
  };
  if (!input || !Array.isArray(input.steps) || input.steps.length > 100) throw Error('CASE_ASSISTANT_DRAFT_INVALID');
  const content = Object.fromEntries(Object.entries(fields).map(([key, max]) => [key, field(input[key], max)]));
  for (const key of ['scenario_type', 'priority']) {
    const value = field(input[key] === undefined ? original[key] ?? '' : input[key], 30);
    if (value) content[key] = value;
  }
  if (original.target_case_id) content.target_case_id = original.target_case_id;
  const steps = input.steps.map((step, index) => {
    const action = field(step?.action, 3000), expected = field(step?.expected, 3000);
    const old = original.steps[step.source_order === undefined ? index : step.source_order - 1];
    const source_refs = old?.source_refs ?? [];
    return { order: index + 1, action, expected, source_refs };
  });
  return { ...content, case_id: caseId, steps, pending_questions: original.pending_questions ?? [] };
}

export class CaseAssistantManager {
  constructor({ root, store, workspaceStore, workspaceQueue = workspaceStore?.workspaceQueue, projectStore, caseLibrary, sourceStore, client, accepting = () => true, otherActive = () => false }) {
    this.store = store ?? workspaceStore?.assistantStore ?? new CaseAssistantStore(root);
    Object.assign(this, { workspaceStore, workspaceQueue });
    Object.assign(this, { projectStore, caseLibrary, sourceStore, client, accepting, otherActive });
    this.active = null;
    this.starting = false;
    this.shutdownRequested = false;
  }
  async init() { await this.store.init(this.workspaceQueue); }
  #serial(projectId, operation) { return this.workspaceQueue ? this.workspaceQueue(projectId, operation) : operation(); }
  async project(id) {
    const project = await this.projectStore.getProject(id);
    if (!project) throw Error('CASE_ASSISTANT_PROJECT_NOT_FOUND');
    return project;
  }
  diagnostics() {
    return { available: this.client?.available === true, active_turn_id: this.active?.turnId || null,
      conversation_id: this.active?.conversationId || null, project_id: this.active?.projectId || null,
      starting: this.starting, storage_fault: Boolean(this.storageFault) };
  }
  async list(projectId) {
    await this.project(projectId);
    return { capabilities: this.diagnostics(), conversations: (await this.#serial(projectId, () => this.store.list(projectId))).map(value => ({
      id: value.id, title: value.title, updated_at: value.updated_at, active_turn_id: value.active_turn_id,
    })) };
  }
  #write(projectId, conversationId, operation) {
    if (!this.workspaceStore) return this.store.serial(() => operation(null));
    return this.workspaceStore.mutate(projectId, workspace => {
      if (conversationId && conversationId !== workspace.conversation_id) throw Error('WORKSPACE_HISTORY_READ_ONLY');
      return this.store.serial(() => operation(workspace));
    });
  }
  #updateTurn(projectId, operation) {
    return this.#serial(projectId, () => this.store.serial(operation));
  }
  async create(projectId, { title = '新用例对话' } = {}) {
    await this.project(projectId);
    if (typeof title !== 'string' || !title.trim() || title.length > 120) throw Error('CASE_ASSISTANT_TITLE_INVALID');
    return this.#write(projectId, null, async workspace => {
      if (workspace?.conversation_id) return this.#get(projectId, workspace.conversation_id);
      if (this.active?.projectId === projectId) {
        const running = await this.store.get(projectId, this.active.conversationId);
        if (running.active_turn_id) {
          if (workspace) workspace.conversation_id = running.id;
          return publicConversation(running);
        }
      }
      const value = { schema: 'case-assistant/v1', id: `conversation-${randomUUID()}`, project_id: projectId,
        title: title.trim(), source_ids: [], sources: [], messages: [], turns: [], active_turn_id: null, created_at: now(), updated_at: now() };
      await this.store.write(value);
      if (workspace) workspace.conversation_id = value.id;
      return publicConversation(value);
    });
  }
  get(projectId, id) { return this.#serial(projectId, () => this.#get(projectId, id)); }
  async #get(projectId, id) {
    const project = await this.project(projectId);
    return publicConversation(await this.store.get(projectId, id), project);
  }
  async saveDraft(projectId, id, turnId, { revision, index, content } = {}) {
    return this.#write(projectId, id, async workspace => {
      if (!this.accepting() || this.shutdownRequested) throw Error('CASE_ASSISTANT_SERVICE_STOPPING');
      const project = await this.project(projectId);
      const value = await this.store.get(projectId, id);
      const turn = completedTurn(value, turnId, revision);
      const original = Number.isSafeInteger(index) ? turn.cases[index] : null;
      if (!original) throw Error('CASE_ASSISTANT_DRAFT_NOT_FOUND');
      const stableId = draftSourceId(id, turnId, index);
      if ([...project.cases, ...project.deleted_cases ?? []].some(item => item.root_source?.stable_id === stableId || item.root_source?.assistant_revision_id === stableId))
        throw Error('CASE_ASSISTANT_DRAFT_TRANSFERRED_CONFLICT');
      const edited = editCase(turn.edited_cases?.[index] ?? original, content, `${turnId}-case-${index + 1}`);
      turn.edited_cases = { ...turn.edited_cases, [index]: edited };
      turn.draft_revision = revision + 1;
      value.updated_at = now();
      const visible = publicConversation(value, project);
      await this.store.write(value);
      if (workspace) clearMatchingEdit(workspace.assistant.draft_edits, `${turnId}:${index}`, content);
      return visible;
    });
  }
  async transferDrafts(projectId, id, turnId, { revision, indices } = {}) {
    return this.#write(projectId, id, async () => {
      if (!Array.isArray(indices) || !indices.length || indices.length > 200 ||
          indices.some(index => !Number.isSafeInteger(index) || index < 0) || new Set(indices).size !== indices.length)
        throw Error('CASE_ASSISTANT_DRAFT_SELECTION_INVALID');
      if (!this.accepting() || this.shutdownRequested) throw Error('CASE_ASSISTANT_SERVICE_STOPPING');
      await this.project(projectId);
      const value = await this.store.get(projectId, id);
      const turn = completedTurn(value, turnId, revision);
      const checked = checkedTurn(value, turn);
      const selection = [...indices].sort((a, b) => a - b);
      const candidates = selection.map(index => {
        const draft = checked.cases[index];
        if (!draft?.checks.ready || draft.checks.issues.some(issue => issue.code === 'STEP_EXPECTED_UNRESOLVED'))
          throw Error('CASE_ASSISTANT_DRAFT_NOT_READY');
        const { case_type, external_id, title, module, preconditions, test_data, steps } = draft;
        return {
          ...(draft.target_case_id && {target_case_id: draft.target_case_id}),
          content: { ...(draft.scenario_type && {scenario_type: draft.scenario_type}), ...(draft.priority && {priority: draft.priority}), case_type, external_id, title, module, preconditions, test_data, status: 'PENDING_CONFIRMATION',
            steps: steps.map(({ order, action, expected }) => ({ order, action, expected })) },
          root_source: { type: 'case-assistant', stable_id: draftSourceId(id, turnId, index),
            conversation_id: id, turn_id: turnId, draft_index: index,
            step_sources: steps.map(({ order, source_refs }) => ({ order, source_refs })),
            review_notes: draft.checks.issues },
        };
      });
      const batchId = `assistant-${digest([id, turnId, selection])}`;
      if (turn.codegate) {
        if (turn.transfers?.[batchId]) return turn.transfers[batchId];
        const receipt = await this.codegate.transfer(projectId, turn.codegate, batchId, candidates);
        (turn.transfers ??= {})[batchId] = receipt;
        await this.store.write(value);
        return receipt;
      }
      return this.caseLibrary.transferAssistantCases(projectId, batchId, candidates);
    });
  }
  async send(projectId, id, input) {
    await this.project(projectId);
    return this.#write(projectId, id, async workspace => {
      const { request_id: requestId, text = '' } = input || {};
      let {source_ids: sourceIds = []} = input || {};
      if (input?.mode) sourceIds = [input.source_id];
      if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{8,100}$/.test(requestId)) throw Error('CASE_ASSISTANT_REQUEST_ID_INVALID');
      if (!Array.isArray(sourceIds) || sourceIds.length > 20 || sourceIds.some(id => typeof id !== 'string' || !/^source-[a-f0-9-]{36}$/.test(id))) throw Error('CASE_ASSISTANT_SOURCES_INVALID');
      if (typeof text !== 'string' || text.length > 12000 || (!text.trim() && !sourceIds.length)) throw Error('CASE_ASSISTANT_MESSAGE_INVALID');
      const value = await this.store.get(projectId, id);
      const requestHash = digest({ text, source_ids: [...new Set(sourceIds)].sort(), ...(input.mode && {linkage: input}) });
      const old = value.turns.find(turn => turn.request_id === requestId);
      if (old) {
        if (old.request_sha256 !== requestHash) throw Error('CASE_ASSISTANT_REQUEST_CONFLICT');
        if (workspace?.assistant.pending_send?.request_id === requestId) {
          workspace.assistant.pending_send = null;
          if (workspace.assistant.input_text === text) workspace.assistant.input_text = '';
        }
        return publicConversation(value);
      }
      if (!this.accepting() || this.shutdownRequested || this.storageFault) throw Error('CASE_ASSISTANT_SERVICE_STOPPING');
      if (this.active || this.starting || this.otherActive()) throw Error('CASE_ASSISTANT_BUSY');
      if (!this.client?.available) throw Error('CASE_ASSISTANT_MODEL_UNAVAILABLE');
      if (value.turns.length >= 40 || value.messages.reduce((n, m) => n + m.text.length, 0) + text.length > 180000) throw Error('CASE_ASSISTANT_CONVERSATION_LIMIT');
      this.starting = true;
      try {
        const previous = value.turns.at(-1);
        const continuing = previous?.codegate && !previous.transfers &&
          (!sourceIds.length || sourceIds.includes(previous.codegate.source_id));
        const linkage = input.mode ? await this.codegate.assistantContext(projectId, input) : continuing ? previous.codegate : null;
        if (linkage) sourceIds = [...new Set([linkage.source_id, ...sourceIds])];
        const ids = [...new Set(sourceIds)];
        if (ids.length > 20) throw Error('CASE_ASSISTANT_SOURCE_LIMIT');
        const sources = [];
        let bytes = 0;
        for (const sourceId of ids) {
          const source = await this.sourceStore.getSource(projectId, sourceId);
          if (!source || source.project_id !== projectId) throw Error('CASE_ASSISTANT_SOURCE_NOT_FOUND');
          bytes += source.bytes;
          if (bytes > 60 * 1024 * 1024) throw Error('CASE_ASSISTANT_SOURCE_LIMIT');
          sources.push({ ...source, body: await this.sourceStore.getSourceBytes(projectId, sourceId) });
        }
        if (!this.accepting() || this.shutdownRequested || this.otherActive()) throw Error('CASE_ASSISTANT_BUSY');
        const linked = linkage && linkageMessage(linkage, text);
        const message = { id: `message-${randomUUID()}`, role: 'user', text: linked?.text || text.trim() || '请结合本轮资料，帮助我设计测试用例。',
          source_ids: [...sourceIds], created_at: now() };
        const turn = { id: `turn-${randomUUID()}`, request_id: requestId, request_sha256: requestHash,
          ...(linkage && {codegate: linkage, user_instruction: text}), user_message_id: message.id, status: 'RUNNING', stage: '正在读取资料并准备对话', source_ids: ids,
          source_snapshots: sources.map(({ body, ...source }) => source),
          created_at: now(), reply: '', questions: [], cases: [], checks: { issues: [], ready_count: 0, pending_count: 0 } };
        value.messages.push(message);
        value.source_ids = ids;
        value.sources = sources.map(({ body, ...source }) => source);
        value.turns.push(turn);
        value.active_turn_id = turn.id;
        value.updated_at = now();
        if (value.turns.length === 1 && value.title === '新用例对话') value.title = (linked?.title || message.text).slice(0, 45);
        await this.store.write(value);
        if (workspace) {
          workspace.assistant.pending_send = null;
          if (workspace.assistant.input_text === text) workspace.assistant.input_text = '';
        }
        const active = { projectId, conversationId: id, turnId: turn.id, controller: new AbortController() };
        this.active = active;
        this.completion = this.process(active, structuredClone(value), sources).finally(() => { if (this.active === active) this.active = null; });
        // The request has been durably accepted; polling never sends it again.
        this.completion.catch(() => {});
        return publicConversation(value);
      } finally { this.starting = false; }
    });
  }
  async process(active, frozen, sources) {
    let lastStage = '';
    try {
      const currentTurn = frozen.turns.at(-1);
      const previousTurn = currentTurn?.codegate ? null : frozen.turns.slice(0, -1).findLast(turn => turn.status === 'COMPLETED');
      const previous = previousTurn ? checkedTurn(frozen, previousTurn) : null;
      const result = await this.client.generate({ taskId: active.turnId, projectId: active.projectId, turnId: active.turnId,
        messages: frozen.messages, sources, previous, codegateContext: currentTurn?.codegate ?? null, signal: active.controller.signal,
        onProgress: event => {
          const stage = typeof event === 'string' ? event : event?.stage;
          const progress = event?.source_segments_total != null ? `已读 ${event.source_segments_read}/${event.source_segments_total} 段 · 已暂存 ${event.staged_case_count} 条草稿` : '';
          if (typeof stage !== 'string' || stage + progress === lastStage) return;
          lastStage = stage + progress;
          void this.#updateTurn(active.projectId, async () => {
            const value = await this.store.get(active.projectId, active.conversationId);
            const turn = value.turns.find(turn => turn.id === active.turnId);
            if (turn.status !== 'RUNNING') return;
            turn.stage = stage.slice(0, 160);
            if (progress) turn.progress = progress;
            await this.store.write(value);
          }).catch(() => { this.storageFault = true; active.controller.abort(); });
        } });
      const checked = checkAssistantOutput(result, { sources: frozen.sources, messages: frozen.messages });
      await this.#updateTurn(active.projectId, async () => {
        const value = await this.store.get(active.projectId, active.conversationId);
        const turn = value.turns.find(turn => turn.id === active.turnId);
        if (active.controller.signal.aborted) Object.assign(turn, { status: 'CANCELLED', stage: '本轮已停止' });
        else {
          Object.assign(turn, checked, { status: 'COMPLETED', stage: '本轮已完成', execution: result.execution || null });
          value.messages.push({ id: `message-${randomUUID()}`, role: 'assistant', text: checked.reply || '已整理本轮用例，请查看检查结果。', turn_id: turn.id, created_at: now() });
        }
        turn.finished_at = now();
        value.active_turn_id = null;
        value.updated_at = now();
        await this.store.write(value);
      });
    } catch (error) {
      await this.#updateTurn(active.projectId, async () => {
        const value = await this.store.get(active.projectId, active.conversationId);
        const turn = value.turns.find(turn => turn.id === active.turnId);
        if (error.stagedCases?.length) {
          const partial = checkAssistantOutput({cases: error.stagedCases, questions: [], reply: ''}, {sources: frozen.sources, messages: frozen.messages});
          const cases = partial.cases.filter(item => item.checks.ready);
          if (cases.length) Object.assign(turn, {cases, partial_draft: true});
        }
        Object.assign(turn, { status: active.controller.signal.aborted ? 'CANCELLED' : 'FAILED',
          stage: active.controller.signal.aborted ? '本轮已停止' : '本轮未完成，资料和对话已保留',
          error: safeError(error), execution: error.execution || null, finished_at: now() });
        value.active_turn_id = null;
        value.updated_at = now();
        await this.store.write(value);
      }).catch(() => { this.storageFault = true; });
    }
  }
  async cancel(projectId, id) {
    await this.project(projectId);
    const value = await this.#serial(projectId, () => this.store.get(projectId, id));
    if (this.active?.projectId === projectId && this.active.conversationId === id) this.active.controller.abort();
    return publicConversation(value);
  }
  async export(projectId, id, turnId, caseType) {
    await this.project(projectId);
    const conversation = await this.#serial(projectId, () => this.store.get(projectId, id));
    const turn = conversation.turns.find(turn => turn.id === turnId);
    if (!turn) throw Error('CASE_ASSISTANT_TURN_NOT_FOUND');
    if (turn.status !== 'COMPLETED' && !turn.partial_draft) throw Error('CASE_ASSISTANT_EXPORT_NOT_READY');
    const lastMessage = conversation.messages.findIndex(message => message.id === turn.user_message_id);
    const frozen = { ...conversation, sources: turn.source_snapshots, messages: conversation.messages.slice(0, lastMessage + 1) };
    return exportAssistantWorkbook({ conversation: frozen, turn: effectiveTurn(turn), caseType });
  }
  async shutdown() {
    this.shutdownRequested = true;
    this.active?.controller.abort();
    await this.completion;
  }
}
