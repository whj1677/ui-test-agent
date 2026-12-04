// Browser-view tests use the same projection and optimistic-write contract as the HTTP API.
export function workspaceFacade(overrides = {}) {
  const projects = new Map();
  function state(id) {
    if (!projects.has(id)) projects.set(id, { project_id: id, epoch: 1, revision: 1, conversation_id: null,
      current_design_id: null, active_design_ids: [], selected_source_ids: [], local_read: null,
      assistant: { input_text: '', pending_send: null, selected_turn_id: null, selected_draft_indices: [], draft_edits: {} },
      legacy: { stage: null, scope: '', quality_mode: 'STANDARD', upload_meta: {}, candidate_partition: null,
        selected_candidate_ids: [], candidate_edits: {}, issue_edits: {}, batch_plan: null }, ...structuredClone(overrides) });
    return projects.get(id);
  }
  const materials = new Map();
  function completed(id, source) {
    materials.set(id, [...(materials.get(id) || []), source]);
    const workspace = state(id);
    workspace.selected_source_ids.push(source.snapshot_id);
    workspace.revision++;
    workspace.local_read = { read_id: crypto.randomUUID(), epoch: workspace.epoch, phase: 'COMPLETED', file_name: source.file_name, source_id: source.snapshot_id };
    return { read: workspace.local_read, reader_owner: null };
  }
  return { state, completed, listDesigns: async () => ({ designs: [] }),
    listSources: async id => ({ sources: materials.get(id) || [] }),
    upload: async (id, input) => {
      const source = { snapshot_id: crypto.randomUUID(), file_name: input.fileName };
      materials.set(id, [...(materials.get(id) || []), source]); state(id).selected_source_ids.push(source.snapshot_id);
      state(id).revision++; return source;
    },
    getWorkspace: async id => ({ initialized: true, workspace: structuredClone(state(id)), local_read: state(id).local_read }),
    patchWorkspaceDraft: async (id, { epoch, expected_revision, changes }) => {
      const ws = state(id);
      const code = ws.epoch !== epoch ? 'WORKSPACE_EPOCH_CONFLICT' : ws.revision !== expected_revision ? 'WORKSPACE_REVISION_CONFLICT' : null;
      if (code) throw Object.assign(Error(code), { code, status: 409 });
      for (const [key, value] of Object.entries(structuredClone(changes))) {
        if (key === 'assistant' || key === 'legacy') Object.assign(ws[key], value); else ws[key] = value;
      }
      return { revision: ++ws.revision, epoch: ws.epoch };
    },
  };
}

