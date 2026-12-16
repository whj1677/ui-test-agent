import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createWorkbenchServer } from '../server/app.mjs';
import { diagnostics } from '../server/diagnostics.mjs';
import { NativeDshManager } from '../server/native-dsh/manager.mjs';
import { planNextBatchSize, isRetryableTurnError, decideBatchFollowup } from '../server/native-dsh/batch-scheduler.mjs';
import { batchCoverage, assertAttemptAllowed } from '../server/native-dsh/completion.mjs';
import { summarizeNativeTask } from '../server/native-dsh/summary.mjs';

const failed = { error: 'NATIVE_DSH_TURN_FAILED', turn_reason_kind: 'error', turn_error_code: 'MODEL_ERROR' };
const formal = { purpose: 'case', counts_for_case: true };
const diagnostic = { purpose: 'diagnostic', counts_for_case: false };

test('batch sizing respects warmup, missing facts, reductions and registration', () => {
  const plan = options => planNextBatchSize({ remainingCount: 41, currentMaxBatch: 20, batchIndex: 0, isGenerationTask: true, ...options });
  assert.equal(plan({}), 5);
  assert.equal(plan({ remainingCount: 3 }), 3);
  assert.equal(plan({ batchIndex: 1 }), 10);
  assert.equal(plan({ batchIndex: 2, currentMaxBatch: 5 }), 5);
  assert.equal(plan({ hasPageFacts: true }), 20);
  assert.equal(plan({ isGenerationTask: false }), 20);
});

test('only confirmed stopped turns recover, independent of task-wide recovery count', () => {
  const decide = changes => decideBatchFollowup({ batch: [1, 2], uncovered: [1], result: failed, batchRetriesUsed: 0,
    consecutiveSessionFailures: 0, ...changes });
  assert.deepEqual(decide({}), { action: 'shrink_retry', nextBatchSize: 1, resetSession: false });
  assert.equal(isRetryableTurnError({ ...failed, turn_reason_kind: 'cancelled' }), false);
  assert.equal(isRetryableTurnError({ error: 'NATIVE_DSH_APPROVAL_TIMEOUT', turn_reason_kind: 'cancelled', stop_confirmed: true }), true);
  for (const code of ['AUTH_DENIED', 'QUOTA', 'permission', 'PERMISSION_FAILED', 'FORBIDDEN', 'UNAUTHORIZED', 'INVALID_API_KEY', 'INSUFFICIENT_BALANCE']) {
    for (const key of ['turn_error_code', 'remote_code']) {
      const result = { ...failed, [key]: code };
      assert.equal(isRetryableTurnError(result), false);
      assert.equal(decide({ result, uncovered: [] }).action, 'stop');
    }
  }
  for (const error of ['CANCELLED', 'STOP_UNCONFIRMED', 'NATIVE_DSH_SESSION_BUSY', 'NATIVE_DSH_CANCEL_NOT_CONFIRMED',
    'LOW_DISK', 'NATIVE_DSH_ENVIRONMENT_CHANGED', 'NATIVE_DSH_INTERRUPTED'])
    assert.equal(decide({ result: {error} }).action, 'stop');
  for (const changes of [{ result: { ...failed, busy: true } }, { result: { ...failed, stop_confirmed: false } }, { unconfirmed: true }])
    assert.equal(decide(changes).action, 'stop');
  assert.equal(decide({ result: {}, uncovered: [1, 2] }).action, 'gap_fill');
  assert.equal(decide({ result: {}, batch: [1], batchRetriesUsed: 2 }).action, 'isolate');
  assert.equal(decide({ taskRecoveriesUsed: 50 }).action, 'shrink_retry');
  assert.equal(decide({ uncovered: [] }).action, 'next');
  assert.equal(decide({ result: { error: 'NATIVE_DSH_CLOSEOUT_TOOL_LIMIT' }, uncovered: [] }).action, 'closeout_continue');
});

test('auth, quota and blocked turns stop batch recovery', () => {
  for (const failure of [{ turn_error_code: 'AUTH' }, { turn_error_code: 'QUOTA' },
    { turn_error_code: 'QUOTA_EXCEEDED' }, { turn_reason_kind: 'blocked' }]) {
    assert.deepEqual(decideBatchFollowup({ batch: [1, 2], uncovered: [1, 2], result: { ...failed, ...failure },
      batchRetriesUsed: 0, taskRecoveriesUsed: 0, currentMaxBatch: 10, consecutiveSessionFailures: 0 }),
    { action: 'stop' }, JSON.stringify(failure));
  }
});

async function fixture(t, count, { warm = false, execute = async () => ({ status: 'PASSED' }) } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-recovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const projectId = 'project-' + randomUUID(), workspace = path.join(root, projectId, 'workspace');
  await fs.mkdir(workspace, { recursive: true });
  if (warm) await fs.writeFile(path.join(workspace, 'page-facts.md'), 'verified');
  const ids = Array.from({ length: count }, (_, i) => 'case-' + i);
  const items = ids.map(case_id => ({ case_id, case_version: 1, content_sha256: 'a'.repeat(64) }));
  const cases = items.map(({ case_id, content_sha256 }) => ({ case_id, current_version: 1, versions: [
    { version: 1, content_sha256, content: { external_id: case_id, case_type: 'UI', status: 'CONFIRMED', steps: [] } },
  ] }));
  const calls = [], client = { available: true, identity: {} };
  const manager = new NativeDshManager({ root, client, execute, caseStore: { getProject: async () => ({ project_id: projectId, cases }) },
    projectEnvironments: { assert: async () => ({ ui_identity: { environment_id: 'env' } }) },
    buildManager: { developmentEnvironments: [{ id: 'env' }] } });
  const invoke = (case_id, purpose = 'case') => manager.executeRequest(projectId, manager.active.taskId, {
    case_id, purpose, entry: purpose === 'case' ? 'specs/' + case_id + '.spec.mjs' : 'probe.spec.mjs', request_id: randomUUID(),
  }, 'Bearer ' + manager.active.token);
  // Save a batch of receipts in one write, replacing active.task as the execution bridge does.
  const pass = selected => manager.update(projectId, manager.active.taskId, task => {
    for (const case_id of selected) {
      task.items.find(row => row.case_id === case_id).status = 'PASSED';
      task.runs.push({ ...formal, case_id, entry: 'specs/' + case_id + '.spec.mjs', status: 'PASSED' });
    }
  });
  const run = async respond => {
    client.run = async args => {
      const current = JSON.parse(await fs.readFile(path.join(workspace, 'current-task.json'), 'utf8'));
      const call = { ...args, ids: current.cases.map(row => row.case_id), number: current.batch_number };
      calls.push(call);
      return { session_id: args.sessionId || 'session-' + randomUUID(), ...await respond(call) };
    };
    const task = await manager.create(projectId, { items, request_id: randomUUID(), allow_model: true, allow_execution: true,
      environment_id: 'env', software_version: 'v1' });
    await manager.completion;
    const saved = (await manager.loadSession(projectId)).tasks.find(row => row.id === task.id);
    assert.equal(saved.diagnostics, undefined, JSON.stringify(saved.diagnostics));
    return saved;
  };
  return { manager, projectId, ids, run, calls, invoke, pass };
}

test('cold start dispatches 5 then 10 until page facts arrive, without a task deadline', async t => {
  const f = await fixture(t, 36);
  const task = await f.run(async call => {
    await f.pass(call.ids);
    if (call.number === 2) await fs.writeFile(path.join(call.workspace, 'page-facts.md'), 'verified');
  });
  assert.deepEqual(f.calls.map(c => c.ids.length), [5, 10, 20, 1]);
  assert.ok(f.calls.every(c => !('deadline' in c)));
  assert.deepEqual(task.remaining_case_ids, []);
});

test('warm batches dispatch 20/20/1 and continue past covered closeout stalls without empty retries', async t => {
  const f = await fixture(t, 41, { warm: true });
  const task = await f.run(async call => {
    await f.pass(call.ids);
    return { error: 'NATIVE_DSH_CLOSEOUT_STALLED' };
  });
  assert.deepEqual(f.calls.map(c => c.ids.length), [20, 20, 1]);
  assert.deepEqual(task.remaining_case_ids, []);
  assert.equal(task.error, null);
  assert.equal(task.status, 'COMPLETED');
  assert.equal(task.batches.at(-1).error, 'NATIVE_DSH_CLOSEOUT_STALLED');
  assert.equal(task.recovery_summary.closeout_continues, 2);
});

test('partial coverage clears failure streaks and keeps both smaller batches ordered', async t => {
  const f = await fixture(t, 20, { warm: true });
  const task = await f.run(async ({ number, ids }) => {
    if (number < 3) { await f.pass(ids.slice(0, 1)); return failed; }
    await f.pass(ids);
  });
  assert.deepEqual(f.calls.map(c => c.ids.length), [20, 10, 5, 4, 9]);
  assert.deepEqual(task.batches.map(b => b.parent_batch_number), [null, 1, 2, 2, 1]);
  assert.deepEqual(task.batches.map(b => b.attempt), [1, 2, 3, 3, 2]);
  assert.equal(task.batches[0].turn_error_code, 'MODEL_ERROR');
  assert.equal(task.batches[0].turn_reason_kind, 'error');
  assert.equal(task.recovery_summary.session_restarts, 0);
  assert.equal(task.status, 'COMPLETED');
  assert.deepEqual(task.runs.map(row => row.case_id), f.ids);
});

test('200 cases isolate a single poisonous first case without losing either half or the tail', async t => {
  const f = await fixture(t, 200, { warm: true });
  const task = await f.run(async ({ ids }) => {
    if (ids.includes(f.ids[0])) return failed;
    await f.pass(ids);
  });
  assert.deepEqual(f.calls.slice(0, 8).map(c => c.ids.length), [20, 10, 5, 3, 2, 1, 1, 1]);
  assert.equal(f.calls[7].sessionId, null);
  assert.equal(task.status, 'PARTIAL');
  assert.equal(task.items[0].status, 'NOT_RUN');
  assert.equal(task.items[0].reason, failed.error);
  assert.deepEqual(task.remaining_case_ids, [f.ids[0]]);
  assert.deepEqual(task.runs.map(r => r.case_id), f.ids.slice(1));
  assert.ok(task.recovery_summary.shrink_retries > 5);
  assert.equal((await f.manager.progress(f.projectId, task.id)).resumable, true);
});

test('zero-coverage normal turns reset sessions and stop only after three different exhausted singles', async t => {
  const f = await fixture(t, 20, { warm: true });
  const task = await f.run(() => ({}));
  assert.equal(f.calls[2].sessionId, null);
  assert.deepEqual(f.calls.filter(c => c.ids.length === 1).map(c => c.ids[0]), f.ids.slice(0, 3).flatMap(id => [id, id, id]));
  assert.equal(task.error, 'NATIVE_DSH_SYSTEM_CIRCUIT_OPEN');
  assert.deepEqual(task.remaining_case_ids, f.ids);
  assert.equal(task.status, 'FAILED');
});

test('six confirmed provider failures after resets open the circuit, a receipt clears both streaks', async t => {
  const f = await fixture(t, 41, { warm: true });
  const task = await f.run(async ({ ids, number }) => {
    if (number === 3) await f.pass(ids.slice(0, 1));
    return number % 2 ? { ...failed, remote_code: 'HTTP_503' } : { error: 'NATIVE_DSH_CONNECTION_FAILED', stop_confirmed: true };
  });
  assert.equal(f.calls.length, 9);
  assert.ok(task.recovery_summary.session_restarts >= 3);
  assert.equal(task.error, 'NATIVE_DSH_SYSTEM_CIRCUIT_OPEN');
  assert.equal(task.status, 'PARTIAL');
  assert.deepEqual(task.remaining_case_ids, f.ids.slice(1));
});

test('a partial normal turn splits gaps and retries a singleton twice, including approval and idle timeouts', async t => {
  const f = await fixture(t, 4);
  const task = await f.run(async ({ ids, number }) => {
    if (number <= 2) await f.pass(ids.slice(0, 1));
    else if (number === 3) return { error: 'NATIVE_DSH_APPROVAL_TIMEOUT' };
    else if (number === 4) return { error: 'NATIVE_DSH_NO_PROGRESS_TIMEOUT' };
    else await f.pass(ids);
  });
  assert.deepEqual(f.calls.map(c => c.ids), [f.ids, f.ids.slice(1,3), [f.ids[2]], [f.ids[2]], [f.ids[3]]]);
  assert.equal(f.calls[3].sessionId, null);
  assert.deepEqual(task.remaining_case_ids, [f.ids[2]]);
  assert.equal(task.items[2].reason, 'NATIVE_DSH_NO_PROGRESS_TIMEOUT');
  assert.equal(task.status, 'PARTIAL');
  assert.equal(task.error, null);
});

test('disk preflight blocks with no runs or preserves a completed batch, without dispatching more', async t => {
  for (const completed of [0, 20]) {
    const f = await fixture(t, 21, { warm: true });
    f.manager.diskPreflight = async () => f.calls.length * 20 < completed ? { ok: true } : { ok: false, code: 'LOW_DISK', free_bytes: 42 };
    const task = await f.run(async ({ ids }) => { await f.pass(ids); });
    assert.equal(task.status, completed ? 'PARTIAL' : 'BLOCKED');
    assert.equal(task.error, 'LOW_DISK');
    assert.equal(task.disk_budget.completed_count, completed);
    assert.equal(task.disk_budget.pending_count, 21 - completed);
    assert.equal(f.calls.length, completed / 20);
    assert.deepEqual(task.remaining_case_ids, f.ids.slice(completed));
  }
});

test('mid-batch disk exhaustion cancels host work and retains the triggering receipt', async t => {
  const f = await fixture(t, 41, { warm: true, execute: async () => ({ status: 'ERROR', evidence_budget: { code: 'LOW_DISK' } }) });
  const task = await f.run(async () => { await f.invoke(f.ids[0]); });
  assert.equal(f.calls[0].completionSignal.aborted, true);
  assert.equal(f.calls.length, 1);
  assert.equal(task.error, 'LOW_DISK');
  assert.equal(task.status, 'PARTIAL');
  assert.equal(task.disk_budget.pending_count, 40);
});

test('version drift removes only changed cases even when it empties a whole batch', async t => {
  const f = await fixture(t, 42, { warm: true });
  const task = await f.run(async ({ ids, number }) => {
    await f.pass(ids);
    if (number === 1) {
      const project = await f.manager.caseStore.getProject(f.projectId);
      for (const item of project.cases.slice(20,41)) item.current_version = 2;
    }
  });
  assert.deepEqual(f.calls.map(c => c.ids), [f.ids.slice(0,20), [f.ids[41]]]);
  assert.equal(task.status, 'PARTIAL');
  assert.ok(task.items.slice(20,41).every(i => i.reason === 'NATIVE_DSH_CASE_CHANGED'));
  assert.deepEqual(task.remaining_case_ids, f.ids.slice(20,41));
});

test('max-tokens starts a new session immediately and auth errors stop recovery', async t => {
  const f = await fixture(t, 1);
  const task = await f.run(({ number }) => number === 1 ? { ...failed, turn_reason_kind: 'max-tokens' } :
    { ...failed, turn_error_code: 'AUTH_DENIED' });
  assert.deepEqual(f.calls.map(c => c.sessionId), [null, null]);
  assert.equal(task.session_history.length, 1);
  assert.notEqual(task.session_history[0], task.session_id);
  assert.equal(task.turn_error_code, 'AUTH_DENIED');
  assert.equal(task.turn_reason_kind, 'error');
  assert.equal(task.error, failed.error);
});

test('remote permission failure stops even a fully covered batch, unconfirmed stop retains the lock', async t => {
  for (const result of [{ ...failed, remote_code: 'PERMISSION' }, { error: 'STOP_UNCONFIRMED' }]) {
    const f = await fixture(t, 21, { warm: true });
    const task = await f.run(async ({ ids }) => { await f.pass(ids); return result; });
    assert.equal(f.calls.length, 1);
    assert.deepEqual(task.remaining_case_ids, [f.ids[20]]);
    assert.equal(task.error, result.error);
    assert.equal(task.status, result.remote_code ? 'FAILED' : 'STOP_UNCONFIRMED');
    assert.equal(f.manager.storageFault, !result.remote_code);
  }
});

test('two consecutive timeouts across purposes stop only that case, preflight retries are bounded', async t => {
  const flags = [];
  const f = await fixture(t, 2, { execute: async args => {
    flags.push(args.countsForCase);
    return { status: 'TIMED_OUT', business_execution_started: false };
  } });
  let rejected;
  const task = await f.run(async () => {
    await f.invoke(f.ids[0], 'diagnostic');
    await f.invoke(f.ids[0]);
    try { await f.invoke(f.ids[0]); } catch (error) { rejected = error.message; }
    await f.pass(f.ids.slice(1));
  });
  assert.equal(rejected, 'NATIVE_DSH_CASE_TIMEOUT_LIMIT');
  assert.deepEqual(flags, [false, true]);
  assert.equal(f.calls.length, 1);
  const [first, second] = batchCoverage(task, new Set(f.ids));
  assert.deepEqual([first.handled, first.business_executed, first.timed_out_limit], [true, false, true]);
  assert.equal(second.business_executed, true);
  const item = task.items[0], run = { case_id: item.case_id, ...formal, status: 'ERROR', error: 'NATIVE_CASE_NOT_EXECUTED' };
  const history = { items: [item], runs: [run, run] };
  assert.equal(batchCoverage(history, new Set(f.ids))[0].handled, false);
  history.runs.push(run);
  assert.equal(batchCoverage(history, new Set(f.ids))[0].handled, true);
  assert.throws(() => assertAttemptAllowed(history, item, formal), /ATTEMPT_LIMIT/);
});

test('preflight and environment failures are explicitly unstarted, retaining the technical error', async t => {
  const f = await fixture(t, 2, { execute: async () => ({ status: 'ERROR', error: 'NATIVE_EVIDENCE_CONTRACT_UNBOUND',
    evidence_preflight: { business_execution_started: false } }) });
  const task = await f.run(async () => {
    await f.invoke(f.ids[0]);
    f.manager.projectEnvironments.assert = async () => { throw Error('NATIVE_DSH_ENVIRONMENT_CHANGED'); };
    await f.invoke(f.ids[1]);
  });
  assert.equal(task.runs[0].evidence_preflight.business_execution_started, false);
  assert.equal(task.runs[1].business_execution_started, false);
  assert.equal(task.runs[1].error, 'NATIVE_DSH_ENVIRONMENT_CHANGED');
  assert.deepEqual(task.remaining_case_ids, f.ids);
  const progress = await f.manager.progress(f.projectId, task.id);
  assert.equal(progress.items[0].error, task.runs[0].error);
  assert.equal(progress.execution_overview.formal_case_count, 0);
});

test('old tasks recompute remaining IDs from all attempts and ignore contradictory stored results', async t => {
  const f = await fixture(t, 6);
  const [a, b, c, d, e, g] = f.ids;
  const pass = { ...formal, case_id: a, status: 'PASSED', binding_status: 'CURRENT' };
  const unstarted = { ...formal, case_id: a, status: 'ERROR', evidence_preflight: { business_execution_started: false } };
  const task = { id: 'native-' + randomUUID(), status: 'FAILED', items: f.ids.map(case_id => ({ case_id })),
    drafts: [{ case_id: e, draft_status: 'BLOCKED_PRECONDITION' }],
    runs: [pass, unstarted, { ...unstarted, case_id: b }, { ...diagnostic, case_id: c, status: 'PASSED' },
      { ...pass, case_id: d }, { ...pass, case_id: d, purpose: 'unclassified', counts_for_case: false }] };
  const rerun = { ...task, id: 'native-' + randomUUID(), kind: 'FROZEN_SCRIPT_RERUN', remaining_case_ids: [a] };
  await f.manager.save({ project_id: f.projectId, tasks: [task, rerun] });
  const reads = [], original = fs.readFile;
  t.mock.method(fs, 'readFile', (file, ...args) => { reads.push(path.basename(file)); return original(file, ...args); });
  t.mock.method(f.manager.caseStore, 'getProject', () => assert.fail('project read on progress path'));
  const { tasks } = await f.manager.taskSummaries(f.projectId);
  const progress = await f.manager.progress(f.projectId, task.id);
  assert.deepEqual(reads, []);
  assert.deepEqual(progress, tasks[0]);
  assert.equal(progress.results_unverified, true);
  assert.deepEqual(progress.execution_overview, { selected_count: 6, attempted_case_count: 4, attempt_count: 6,
    formal_case_count: 0, diagnostic_count: 1, unattempted_case_count: 2, remaining_case_count: 3 });
  for (const row of tasks) assert.deepEqual(row.remaining_case_ids, [b, c, g]);
  assert.deepEqual(tasks.map(row => row.resumable), [true, false]);
  const verified = summarizeNativeTask(task, task.runs, task.drafts, { verified: true });
  assert.deepEqual(verified.cases.map(row => row.outcome), ['unverified', 'not_run', 'not_run', 'unverified', 'blocked', 'not_run']);
  assert.deepEqual(verified.remaining_case_ids, [b, c, g]);
});

test('concurrent console?task_id reads do not share work or inspect unrelated tasks', async t => {
  const f = await fixture(t, 3);
  const tasks = f.ids.map(case_id => ({ id: 'native-' + randomUUID(), status: 'FAILED', runs: [], items: [{ case_id }] }));
  await f.manager.save({ project_id: f.projectId, tasks });
  const visited = [], projectResults = f.manager.projectResults.bind(f.manager);
  t.mock.method(f.manager, 'projectResults', (id, task) => { visited.push(task.id); return projectResults(id, task); });
  const responses = await Promise.all(tasks.slice(0, 2).map(({ id }) => f.manager.console(f.projectId, { taskId: id, summary: true })));
  assert.deepEqual(responses.map(result => result.tasks.map(row => row.task_id)), [[tasks[0].id], [tasks[1].id]]);
  assert.deepEqual(new Set(visited), new Set(tasks.slice(0, 2).map(task => task.id)));
  assert.equal(responses[0].tasks[0].resumable, true);
  assert.deepEqual(responses[1].tasks[0].remaining_case_ids, [f.ids[1]]);
});

test('create.phases and native turn diagnostics include the submission and dispatch sizes', async t => {
  const events = [];
  t.mock.method(diagnostics, 'record', (component, event, data) => { events.push({ component, event, data }); });
  const f = await fixture(t, 2);
  const task = await f.run(async ({ onEvent }) => {
    await onEvent({ type: 'event', event_type: 'turn/start' });
    await onEvent({ type: 'event', event_type: 'turn/end', turn_reason_kind: 'completed' });
  });
  const phases = events.find(row => row.component === 'native.task' && row.event === 'create.phases').data;
  assert.equal(phases.task_id, task.id);
  assert.equal(phases.item_count, 2);
  for (const key of ['env_ms', 'freeze_ms', 'auth_ms', 'persist_ms', 'total_ms']) assert.ok(phases[key] >= 0);
  for (const event of ['turn/start', 'turn/end']) {
    const row = events.find(row => row.component === 'native.task' && row.event === event);
    assert.equal(row.data.batch_size, 2);
    assert.equal(row.data.batch_number, 1);
  }
});

test('request.aborted logs only early close and omits the query string', async () => {
  const events = [];
  const journal = { context: (_, fn) => fn(), record: (...args) => events.push(args) };
  const handle = createWorkbenchServer({ diagnostics: journal, nativeDshManager: { permissionStatus: async () => ({}) } }).listeners('request')[0];
  for (const state of ['aborted', 'finished', 'ended']) {
    const response = Object.assign(new EventEmitter(), { writeHead() {}, end() {} });
    const request = { method: 'GET', url: '/api/dsh-settings?secret=private', headers: { host: '127.0.0.1:4322' } };
    const pending = handle(request, response);
    if (state === 'finished') response.emit('finish');
    if (state === 'ended') response.writableEnded = true;
    response.emit('close');
    await pending;
  }
  const aborted = events.filter(([, event]) => event === 'request.aborted');
  assert.equal(aborted.length, 1);
  const [[component, , data, level]] = aborted;
  assert.deepEqual([component, data.method, data.route, level], ['http', 'GET', '/api/dsh-settings', 'warn']);
  assert.ok(data.elapsed_ms >= 0);
});
