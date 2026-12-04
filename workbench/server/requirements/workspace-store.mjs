import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { writeAtomicJsonLine } from '../atomic-json.mjs';

export function createWorkspaceQueue() {
  const pending = new Map();
  return (projectId, operation) => {
    const previous = pending.get(projectId) || Promise.resolve();
    const result = previous.then(operation, operation);
    pending.set(projectId, result);
    const release = () => { if (pending.get(projectId) === result) pending.delete(projectId); };
    result.then(release, release);
    return result;
  };
}

const now = () => new Date().toISOString();
const unique = ids => [...new Set(ids)];
function emptyWorkspace(projectId) {
  return { schema: 'workbench/project-workspace-v1', project_id: projectId, revision: 1, epoch: 1,
    updated_at: now(), conversation_id: null, current_design_id: null, active_design_ids: [], selected_source_ids: [],
    assistant: { input_text: '', pending_send: null, selected_turn_id: null, selected_draft_indices: [], draft_edits: {} },
    legacy: { stage: null, scope: '', quality_mode: 'STANDARD', upload_meta: {}, candidate_partition: null,
      selected_candidate_ids: [], candidate_edits: {}, issue_edits: {}, batch_plan: null }, local_read: null };
}
export function checkEpoch(workspace, epoch) {
  if (workspace.epoch !== epoch) throw Object.assign(Error('WORKSPACE_EPOCH_CONFLICT'), { current_epoch: workspace.epoch });
}
function checkVersion(workspace, input) {
  checkEpoch(workspace, input.epoch);
  if (workspace.revision !== input.expected_revision)
    throw Object.assign(Error('WORKSPACE_REVISION_CONFLICT'), { current_revision: workspace.revision });
}
export function attachSource(workspace, sourceId, replaces) {
  workspace.selected_source_ids = unique([...workspace.selected_source_ids.filter(id => id !== replaces), sourceId]);
}
export function clearMatchingEdit(edits, key, submitted) {
  if (isDeepStrictEqual(edits[key], submitted)) delete edits[key];
}
export function publicRead(read) {
  if (!read) return null;
  const { committing, request_hash, ...visible } = read;
  return visible;
}
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = value => Array.isArray(value) && value.every(id => typeof id === 'string');
const text = value => typeof value === 'string';
const nullable = validate => value => value === null || validate(value);
export const validBatchPlan = nullable(value => object(value) && Array.isArray(value.items) && value.items.every(object));
const fields = {
  assistant: { input_text: text, pending_send: nullable(object), selected_turn_id: nullable(text),
    selected_draft_indices: value => Array.isArray(value) && value.every(i => Number.isSafeInteger(i) && i >= 0), draft_edits: object },
  legacy: { stage: nullable(text), scope: text, quality_mode: value => ['STANDARD','CHECKED'].includes(value),
    upload_meta: object, candidate_partition: nullable(text), selected_candidate_ids: strings,
    candidate_edits: object, issue_edits: object, batch_plan: validBatchPlan }
};
function invalid() { throw Error('WORKSPACE_DRAFT_INVALID'); }

export class WorkspaceStore {
  constructor({ requirementsStore, assistantStore, workspaceQueue = createWorkspaceQueue(), activeGeneration = () => null, activeAssistant = () => null }) {
    Object.assign(this, { requirementsStore, assistantStore, workspaceQueue, activeGeneration, activeAssistant });
  }
  file(projectId) { return path.join(this.requirementsStore.projectRoot(projectId), 'workspace.json'); }
  async persisted(projectId) {
    try { return JSON.parse(await fs.readFile(this.file(projectId), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async load(projectId) {
    const saved = await this.persisted(projectId);
    if (saved) return { workspace: saved, initialized: true };
    const [conversations, { designs }, { sources }] = await Promise.all([this.assistantStore.list(projectId),
      this.requirementsStore.listDesigns(projectId, { migration: true }), this.requirementsStore.listSources(projectId)]);
    const assistant = this.activeAssistant(), generation = this.activeGeneration();
    const conversation = conversations.find(c => c.id === assistant?.conversationId) ??
      conversations.find(c => c.active_turn_id) ?? conversations[0];
    const design = designs.find(d => d.design_id === generation?.design_id) ??
      designs.find(d => d.status === 'RUNNING' || d.status === 'CONFIRMING') ?? designs[0];
    const workspace = emptyWorkspace(projectId);
    workspace.conversation_id = conversation?.id ?? null;
    workspace.current_design_id = design?.design_id ?? null;
    workspace.active_design_ids = unique([...(design ? [design.design_id] : []),
      ...designs.filter(d => d.revision_basis && d.status !== 'CONFIRMED').map(d => d.design_id)]);
    const existing = new Set(sources.map(s => s.snapshot_id));
    workspace.selected_source_ids = unique([...(conversation?.source_ids ?? []), ...(design?.source_refs ?? []).map(r => r.snapshot_id)]).filter(id => existing.has(id));
    return { workspace, initialized: false };
  }
  // All multi-store mutations acquire this queue before either record store's writer.
  mutate(projectId, operation, afterWrite) {
    return this.workspaceQueue(projectId, async () => {
      const { workspace, initialized } = await this.load(projectId);
      const before = JSON.stringify(workspace);
      const result = await operation(workspace);
      const changed = JSON.stringify(workspace) !== before;
      if (!initialized || changed) {
        if (changed) workspace.revision++;
        workspace.updated_at = now();
        await writeAtomicJsonLine(this.file(projectId), workspace);
      }
      afterWrite?.(result);
      return result;
    });
  }
  async view({ workspace, initialized }) {
    delete workspace.previous_reads;
    workspace.local_read = publicRead(workspace.local_read);
    for (const item of workspace.legacy.batch_plan?.items || []) {
      const id = item.design_id ?? item.designId;
      if (workspace.active_design_ids.includes(id)) {
        const design = await this.requirementsStore.getDesign(workspace.project_id, id);
        if (design) item.status = design.status;
      }
    }
    const generation = this.activeGeneration();
    return { initialized, workspace, generation: generation?.project_id === workspace.project_id ? generation : null, local_read: workspace.local_read };
  }
  #readView(projectId, open) {
    return this.workspaceQueue(projectId, async () => {
      const state = await this.load(projectId);
      if (open && !state.initialized) {
        await writeAtomicJsonLine(this.file(projectId), state.workspace);
        state.initialized = true;
      }
      return this.view(state);
    });
  }
  inspectWorkspace(projectId) { return this.#readView(projectId, false); }
  openWorkspace(projectId) { return this.#readView(projectId, true); }
  async patchDraft(projectId, input) {
    if (!object(input) || Object.keys(input).some(key => !['epoch','expected_revision','changes'].includes(key))) invalid();
    const workspace = await this.mutate(projectId, async workspace => {
      checkVersion(workspace, input);
      const { changes } = input;
      if (!object(changes)) invalid();
      for (const [key, value] of Object.entries(changes)) {
        if (Object.hasOwn(fields, key)) {
          if (!object(value)) invalid();
          for (const [field, data] of Object.entries(value)) {
            if (!Object.hasOwn(fields[key], field) || !fields[key][field](data)) invalid();
            workspace[key][field] = data;
          }
        } else if (!['selected_source_ids','add_source_ids','remove_source_ids'].includes(key) || !strings(value)) invalid();
      }
      if (['selected_source_ids','add_source_ids','remove_source_ids'].some(key => Object.hasOwn(changes, key))) {
        const existing = new Set((await this.requirementsStore.listSources(projectId)).sources.map(s => s.snapshot_id));
        const removed = new Set(changes.remove_source_ids);
        workspace.selected_source_ids = unique([...(changes.selected_source_ids ?? workspace.selected_source_ids),
          ...(changes.add_source_ids ?? [])]).filter(id => existing.has(id) && !removed.has(id));
      }
      return workspace;
    });
    const { epoch, revision, updated_at } = workspace;
    return { epoch, revision, updated_at };
  }
  async reset(projectId, input, synchronousRead = () => false) {
    if (input?.confirm !== true) invalid();
    const workspace = await this.mutate(projectId, async workspace => {
      const assistant = this.activeAssistant(), generation = this.activeGeneration();
      const { designs } = await this.requirementsStore.listDesigns(projectId);
      const blocking = assistant?.projectId === projectId ? assistant.turnId :
        generation?.project_id === projectId ? generation.task_id :
        designs.find(d => ['CONFIRMING','RUNNING'].includes(d.status))?.design_id ??
        (inProgress(workspace.local_read) ? workspace.local_read.read_id : synchronousRead() ? 'LOCAL_READ' : null);
      if (blocking) throw Object.assign(Error('WORKSPACE_TASK_BUSY'), { blocking_task: blocking });
      checkVersion(workspace, input);
      delete workspace.previous_reads;
      Object.assign(workspace, emptyWorkspace(projectId), { revision: workspace.revision, epoch: workspace.epoch + 1 });
      return workspace;
    });
    return { workspace };
  }
}
export const inProgress = read => ['WAITING_SELECTION','READING','CANCELLING','STOP_UNCONFIRMED'].includes(read?.phase);
