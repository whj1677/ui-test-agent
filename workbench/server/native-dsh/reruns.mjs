import { protectTaskAccounts } from './task-accounts.mjs';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { freezeEnvironmentSnapshot } from './environment-snapshot.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { artifactsFor, bindingFor, frozenSource } from './console.mjs';
import { importedRerunSource } from './imported-source.mjs';

export function softwareVersion(input) {
  if (input === undefined) return null;
  if (typeof input !== 'string' || input.length > 160) throw Error('NATIVE_DSH_REQUEST_INVALID');
  return input.trim() || null;
}

const now = () => new Date().toISOString();
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sameSha = (a, b) => typeof a === 'string' && typeof b === 'string' && /^[a-f0-9]{64}$/i.test(a) && a.toLowerCase() === b.toLowerCase();
const safeError = error => /^[A-Z][A-Z0-9_]{3,120}$/.test(error?.message || '') ? error.message : 'NATIVE_DSH_RERUN_FAILED';
const unavailable = manager => !manager.accepting() || manager.shutdownRequested || manager.storageFault ? 'NATIVE_DSH_SERVICE_STOPPING'
  : manager.active || manager.starting || manager.otherActive() ? 'NATIVE_DSH_BUSY' : null;

// Index immutable run receipts once. Execution retains only the selected references
// and verifies their frozen bytes again immediately before dispatch.
function sourceGroups(stored, project, requested) {
  const groups = new Map();
  const requestedCases = requested && new Set(requested.map(row => row.case_id));
  for (const [index, current] of project.cases.entries()) {
    if (!requestedCases || requestedCases.has(current.case_id)) groups.set(current.case_id, {index, current, candidates: []});
  }
  const requestedRuns = requested && new Map(requested.map(row => [row.source_run_id, row.source_task_id]));
  const requestedTasks = requested && new Set(requestedRuns.values());
  for (const task of stored.tasks) {
    if (requestedTasks && !requestedTasks.has(task.id)) continue;
    if (task.project_id && task.project_id !== project.project_id) continue;
    const runs = (task.runs || []).filter(run => groups.has(run.case_id) && (!requestedRuns || requestedRuns.get(run.id) === task.id));
    if (!runs.length) continue;
    const items = new Map(task.items.map(item => [item.case_id, item]));
    for (const run of runs) {
      const group = groups.get(run.case_id), item = items.get(run.case_id);
      if (!item || !requested && (run.purpose === 'diagnostic' || item.case_version !== group.current.current_version)) continue;
      group.candidates.push({task, run, item, selection: {source_task_id: task.id, source_run_id: run.id,
        case_id: run.case_id, case_version: run.case_version ?? item.case_version,
        content_sha256: run.case_content_sha256 ?? item.content_sha256, script_sha256: run.script_sha256, bundle_sha256: run.bundle_sha256}});
    }
  }
  return groups;
}

async function verifySource(manager, project, current, selection, ref) {
  if (selection.source_kind === 'IMPORTED_SCRIPT') {
    if (selection.source_task_id != null || selection.source_run_id != null) throw Error('NATIVE_DSH_RERUN_SOURCE_INVALID');
    const source = importedRerunSource(project, selection, current);
    return {...source, external_id: source.content.external_id, title: source.content.title};
  }
  if (selection.source_kind !== undefined && selection.source_kind !== 'RUN') throw Error('NATIVE_DSH_RERUN_SOURCE_INVALID');
  if (!ref) throw Error('NATIVE_DSH_RERUN_SOURCE_NOT_FOUND');
  const {task, run, item} = ref;
  const classified = await manager.classifyRun(project.project_id, run, item);
  if (!classified.counts_for_case) throw Error('NATIVE_DSH_RERUN_FORMAL_SOURCE_REQUIRED');
  const binding = bindingFor(project, task, run, item, current);
  if (!binding.applies_to_current_version || binding.case_version !== selection.case_version ||
      !sameSha(binding.content_sha256, selection.content_sha256)) throw Error('NATIVE_DSH_CASE_CHANGED');
  if (!Array.isArray(binding.frozen_case_content?.steps)) throw Error('NATIVE_DSH_RERUN_CASE_SNAPSHOT_MISSING');
  if (!sameSha(run.script_sha256, selection.script_sha256) || !sameSha(run.bundle_sha256, selection.bundle_sha256)) throw Error('NATIVE_DSH_RERUN_SOURCE_CHANGED');
  const verified = await frozenSource(manager, project.project_id, {...run, ...classified, external_id: binding.external_id}, artifactsFor(project.project_id, task.id, run));
  if (!verified.available) throw Error(verified.reason);
  return {runDirectory: path.join(manager.directory(project.project_id), 'runs', run.id), entry: classified.entry,
    script_sha256: run.script_sha256, bundle_sha256: run.bundle_sha256, content: binding.frozen_case_content,
    external_id: binding.external_id, title: binding.title};
}

async function resolveSelection(manager, projectId, input, {project, stored, requireEnvironmentIdentity = false} = {}) {
  const all = input?.scope === 'project', requested = input?.items;
  if (all ? requested !== undefined : !Array.isArray(requested) || !requested.length ||
      requested.some(row => !row || typeof row.case_id !== 'string') || new Set(requested.map(row => row.case_id)).size !== requested.length)
    throw Error('NATIVE_DSH_CASES_INVALID');
  project ??= await manager.caseStore.getProject(projectId);
  if (!project) throw Error('NATIVE_DSH_PROJECT_NOT_FOUND');
  stored ??= await manager.loadSession(projectId);
  if (project.project_id !== projectId || stored.project_id !== projectId) throw Error('NATIVE_DSH_PROJECT_MISMATCH');
  const groups = sourceGroups(stored, project, requested);
  const jobs = all ? [...groups.values()].map(group => {
    group.candidates.sort((a,b) => String(b.run.finished_at || b.run.started_at || b.task.created_at).localeCompare(String(a.run.finished_at || a.run.started_at || a.task.created_at)) || b.run.id.localeCompare(a.run.id));
    const version = group.current.versions.find(v => v.version === group.current.current_version);
    for (const draft of [...(version?.imported_scripts || [])].reverse()) {
      group.candidates.push({selection: {source_kind: 'IMPORTED_SCRIPT', source_draft_id: draft.id, case_id: group.current.case_id,
        case_version: version.version, content_sha256: version.content_sha256, script_sha256: draft.package.script_sha256, bundle_sha256: draft.package.bundle_sha256}});
    }
    return {group, candidates: group.candidates};
  }) : requested.map(selection => {
    const group = groups.get(selection.case_id);
    const ref = group?.candidates.find(({task, run}) => task.id === selection.source_task_id && run.id === selection.source_run_id);
    return {group, candidates: [{...ref, selection}]};
  });
  const results = new Array(jobs.length);
  let cursor = 0;
  await Promise.all(Array.from({length: Math.min(8, jobs.length)}, async () => {
    while (cursor < jobs.length) {
      const index = cursor++, {group, candidates} = jobs[index];
      let reason = 'NATIVE_DSH_RERUN_SOURCE_NOT_FOUND';
      for (const ref of candidates) {
        try {
          if (!group) throw Error('NATIVE_DSH_RERUN_SOURCE_NOT_FOUND');
          const source = await verifySource(manager, project, group.current, ref.selection, ref.run && ref);
          const {content, external_id, title, entry} = source;
          results[index] = {selection: ref.selection, ref, source: {content, external_id, title, entry}, index: group.index};
          break;
        } catch (error) {
          if (safeError(error) !== error.message) throw error;
          reason = error.message;
        }
      }
      results[index] ??= {selection: all ? {case_id: group.current.case_id} : candidates[0].selection, reason};
    }
  }));
  const selected = all ? results.filter(row => row.source) : results;
  if (!selected.length) throw Error('NATIVE_DSH_CASES_INVALID');
  const skipped = all ? results.filter(row => row.reason).map(row => ({case_id: row.selection.case_id, reason: row.reason})) : [];
  const sessions = new Map();
  let environmentCheck, binding, environment, environmentSnapshot, defaultSession;
  async function loadEnvironment(sourceTask) {
    const id = sourceTask ? sourceTask.environment_id : (await manager.projectEnvironments.binding(projectId, project)).ui_environment_id;
    binding = await manager.projectEnvironments.assert(projectId, 'ui', id, project);
    environment = manager.buildManager.developmentEnvironments.find(e => e.id === id && (!e.user_registered_target || e.project_id === projectId));
    if (!environment) throw Error('NATIVE_DSH_ENVIRONMENT_NOT_FOUND');
    environmentSnapshot = freezeEnvironmentSnapshot(projectId, binding.ui_identity, environment);
    await checkRerunEnvironment(manager, environment);
  }
  const items = [];
  for (const row of selected) {
    const {selection, source, ref} = row;
    let reason = row.reason;
    if (source) {
      try {
        const imported = selection.source_kind === 'IMPORTED_SCRIPT';
        await (environmentCheck ??= loadEnvironment(ref.task));
        const environmentId = imported ? environment.id : ref.task.environment_id;
        if (environmentId !== binding.ui_identity.environment_id) throw Error('NATIVE_DSH_ENVIRONMENT_CHANGED');
        const confirmed = selection.environment_identity ?? input.environment_identity;
        if (imported && requireEnvironmentIdentity && !confirmed) throw Error('NATIVE_DSH_ENVIRONMENT_CONFIRMATION_REQUIRED');
        for (const expected of [selection.environment_identity, input.environment_identity, ref.task?.environment_identity]) {
          if (expected && hash(binding.ui_identity) !== hash(expected)) throw Error('NATIVE_DSH_ENVIRONMENT_CHANGED');
        }
        row.account_plan = ref.item?.account_plan && structuredClone(ref.item.account_plan);
        if (environment.auth_requirement) {
          for (const bound of row.account_plan ? row.account_plan.accounts : [null]) {
            const account = bound?.account;
            if (!sessions.has(account)) sessions.set(account, manager.buildManager.authSessions.check({project_id: projectId, ...environment.auth_requirement, ...(bound && {account})}));
            const session = await sessions.get(account);
            if (session.status !== 'VALID' || bound && !session.identity_confirmation) throw Error(bound ? 'NATIVE_DSH_ACCOUNT_LOGIN_REQUIRED' : 'NATIVE_DSH_LOGIN_REQUIRED');
            if (bound) Object.assign(bound, {session_version: session.session_version, confirmation: session.identity_confirmation});
            else defaultSession = session;
          }
        }
      } catch (error) {
        if (safeError(error) !== error.message) throw error;
        reason = error.message;
      }
    }
    items.push({...selection, external_id: source?.external_id, title: source?.title, entry: source?.entry,
      source_status: ref?.run?.status || 'NOT_RUN', environment_id: environment?.id,
      ...(selection.source_kind === 'IMPORTED_SCRIPT' && binding && {environment_identity: binding.ui_identity, environment_url: environment?.normal_url}),
      ready: !reason, reason: reason || null});
  }
  const reason = items.find(item => item.reason)?.reason || null;
  const selectionSha = hash(selected.map(row => row.selection));
  if (all && input.selection_sha256 && input.selection_sha256 !== selectionSha) throw Error('NATIVE_DSH_RERUN_SOURCE_CHANGED');
  return {preview: {project_id: projectId, kind: 'FROZEN_SCRIPT_RERUN', model_calls: 0, allowed: !reason, reason, items, skipped,
    environment_identity: binding?.ui_identity, selection_sha256: selectionSha}, selected, binding, environmentSnapshot, defaultSession};
}

function checkRerunEnvironment(manager, environment) {
  const target = manager.buildManager.candidateTrialEnvironments?.find(e => e.id === environment.id);
  return (target || environment).check?.();
}

export async function previewNativeRerun(manager, projectId, input) {
  const { preview } = await resolveSelection(manager, projectId, input);
  const reason = unavailable(manager) || preview.reason;
  return { ...preview, allowed: !reason, reason };
}

export async function assertNativeRerunSource(manager, projectId, item) {
  const {index, ref} = manager.active.sourceRefs.get(item.case_id);
  const project = await manager.caseStore.getProject(projectId);
  const current = project?.cases[index]?.case_id === item.case_id ? project.cases[index] : project?.cases.find(row => row.case_id === item.case_id);
  if (!current) throw Error('NATIVE_DSH_CASE_CHANGED');
  const environment = manager.active.environment;
  await checkRerunEnvironment(manager, environment);
  for (const bound of item.account_plan?.accounts || []) {
    const session = await manager.buildManager.authSessions.check({project_id: projectId, ...environment.auth_requirement, account: bound.account});
    if (session.status !== 'VALID' || !session.identity_confirmation || session.session_version !== bound.session_version)
      throw Error('NATIVE_DSH_ACCOUNT_LOGIN_REQUIRED');
  }
  return verifySource(manager, project, current, item.rerun_source, ref);
}

function markLowDisk(task, disk, completed) {
  task.status = completed ? 'PARTIAL' : 'BLOCKED';
  task.error = disk.code;
  task.stage = disk.code;
  task.disk_budget = { ...disk, completed_count: completed, pending_count: task.items.length - completed };
  for (const item of task.items.slice(completed)) item.reason = disk.code;
}

export function createNativeRerun(manager, projectId, input = {}) {
  return manager.startingRequests.track(projectId, input.request_id, manager.serial(async () => {
    if (!/^[a-zA-Z0-9-]{8,100}$/.test(input.request_id || '')) throw Error('NATIVE_DSH_REQUEST_INVALID');
    if (input.allow_execution !== true || input.allow_model === true) throw Error('NATIVE_DSH_EXECUTION_NOT_AUTHORIZED');
    const version = softwareVersion(input.software_version);
    const executionMode=input.execution_mode ?? 'BACKGROUND';
    if(!['BACKGROUND','FOREGROUND'].includes(executionMode))throw Error('NATIVE_DSH_EXECUTION_MODE_INVALID');
    const project = await manager.caseStore.getProject(projectId);
    if (!project) throw Error('NATIVE_DSH_PROJECT_NOT_FOUND');
    const stored = await manager.loadSession(projectId), requestSha = hash(input);
    const previous = stored.tasks.find(task => task.request_id === input.request_id);
    if (previous) {
      if (previous.kind !== 'FROZEN_SCRIPT_RERUN' || previous.request_sha256 !== requestSha) throw Error('NATIVE_DSH_REQUEST_CONFLICT');
      return manager.projectResults(projectId, previous);
    }
    const blocked = unavailable(manager);
    if (blocked) throw Error(blocked);
    manager.starting = true;
    try {
      const { preview, selected, binding, environmentSnapshot, defaultSession } = await resolveSelection(manager, projectId, input, {project, stored, requireEnvironmentIdentity:true});
      if (!preview.allowed) throw Error(preview.reason);
      const task = { id: `native-${randomUUID()}`, project_id: projectId, request_id: input.request_id, request_sha256: requestSha,
        kind: 'FROZEN_SCRIPT_RERUN', software_version: version, model_calls: 0, status: 'RUNNING', stage: '正在准备冻结脚本复跑（无模型）', created_at: now(),
        session_id: stored.session_id, environment_id: binding.ui_identity.environment_id, environment_identity: binding.ui_identity, completion_policy: 'FROZEN_RUNS_FINISHED', execution_mode: executionMode,
        environment_snapshot: environmentSnapshot,
        items: selected.map(({selection, source, account_plan}) => ({case_id: selection.case_id, case_version: selection.case_version,
          content_sha256: selection.content_sha256, external_id: source.external_id, formal_entry: source.entry, content: source.content,
          status: 'NOT_RUN', ...(account_plan && {account_plan}), rerun_source: selection})), runs: [], reply: '', revision_notes: '', runtime: { kind: 'FROZEN_SCRIPT_RUNNER', model: null } };
      const runRoot = path.join(manager.directory(projectId), 'runs');
      await fs.mkdir(runRoot, { recursive: true });
      const volumePaths = [runRoot, os.tmpdir()];
      const disk = await manager.diskPreflight(volumePaths);
      if (!disk.ok) { markLowDisk(task, disk, 0); task.finished_at = now(); }
      if (!await manager.acceptTask(stored, task) || !disk.ok) return structuredClone(task);
      const sourceRefs = new Map(selected.map(({selection, index, ref}) => [selection.case_id, {index, ref}]));
      const active = { projectId, taskId: task.id, task, sourceRefs, controller: new AbortController(), token: randomUUID() + randomUUID(), executePromise: null };
      manager.active = active;
      manager.completion = processNativeRerun(manager, active, task, volumePaths, defaultSession).finally(() => { if (manager.active === active && !active.unconfirmed) manager.active = null; });
      manager.completion.catch(() => {});
      return structuredClone(task);
    } finally { manager.starting = false; }
  }));
}

async function processNativeRerun(manager, active, task, volumePaths, defaultSession) {
  const started = Date.now();
  let release, failure = null, diskBudget;
  let dispatched = 0;
  try {
    const environment = manager.buildManager.developmentEnvironments.find(value => value.id === task.environment_id);
    if (!environment) throw Error('NATIVE_DSH_ENVIRONMENT_NOT_FOUND');
    active.environment = environment;
    if (environment.auth_requirement) {
      const scope = { project_id: active.projectId, ...environment.auth_requirement };
      const releaseNamed = protectTaskAccounts(manager.buildManager.authSessions, scope, task.items);
      release = releaseNamed;
      if (task.items.some(item => !item.account_plan)) {
        active.authScope = scope; active.authVersion = defaultSession.session_version;
        const releaseDefault = manager.buildManager.authSessions.beginTaskProtection(scope, defaultSession.session_version);
        release = () => { releaseDefault(); releaseNamed(); };
      }
    }
    for (const item of task.items) {
      if (!manager.acceptingWork() || active.stopRequested || active.controller.signal.aborted) break;
      const disk = await manager.diskPreflight(volumePaths);
      if (!disk.ok) {
        diskBudget = disk;
        failure = disk.code;
        break;
      }
      if (!manager.acceptingWork() || active.controller.signal.aborted) break;
      await manager.executeRequest(active.projectId, task.id, { request_id: randomUUID(), case_id: item.case_id, entry: item.formal_entry, purpose: 'case' }, `Bearer ${active.token}`);
      dispatched++;
      if (active.unconfirmed) break;
    }
  } catch (error) {
    failure = safeError(error);
  }
  try {
    await manager.update(active.projectId, task.id, value => {
      const latest = new Map(value.runs.filter(run => run.counts_for_case).map(run => [run.case_id, run]));
      const complete = value.items.every(item => item.status === 'PASSED' && latest.get(item.case_id)?.evidence_status !== 'INCOMPLETE');
      value.status = active.unconfirmed ? 'STOP_UNCONFIRMED' : !manager.acceptingWork() ? 'INTERRUPTED'
        : active.controller.signal.aborted ? active.controller.signal.reason === 'timeout' ? 'TIMED_OUT' : 'CANCELLED'
        : failure ? failure.includes('LOGIN') ? 'BLOCKED' : 'FAILED' : complete ? 'COMPLETED' : value.runs.length ? 'PARTIAL' : 'FAILED';
      value.error = failure;
      value.stage = active.unconfirmed ? '尚未确认复跑进程停止，保留运行锁' : failure || (value.status === 'COMPLETED' ? '冻结脚本复跑完成（无模型）' : '复跑已结束，保留实际结果与证据');
      if (diskBudget) markLowDisk(value, diskBudget, dispatched);
      if (!active.unconfirmed) value.finished_at = now();
      value.elapsed_ms = Date.now() - started;
    });
  } catch (error) {
    manager.storageFault = true;
    active.unconfirmed = true;
    await manager.recordDiagnostic(active.projectId, task.id, error, 'SAVE_TERMINAL_STATE');
    throw error;
  } finally {
    if (active.unconfirmed) active.release = release;
    else release?.();
  }
}

export function registeredRunEvidence(result, runId) {
  const idMap = new Map((result.artifacts || []).map(file => [file.id, `${runId}-${file.id}`]));
  const mapIds = (value, key = '') => {
    if (typeof value === 'string') return /(?:^|_)(?:file|artifact)_ids?$/.test(key) ? idMap.get(value) || value : value;
    if (Array.isArray(value)) return value.map(item => mapIds(item, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, mapIds(item, name)]));
    return value;
  };
  const registered = { ...result, artifacts: (result.artifacts || []).map(file => ({ ...file, id: idMap.get(file.id) })) };
  for (const key of ['files', 'page_recording', 'window_recording', 'window_timeline', 'step_replay', 'step_coverage', 'caption_timeline']) {
    if (result[key] != null) registered[key] = mapIds(result[key]);
  }
  return registered;
}
