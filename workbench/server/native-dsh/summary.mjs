export const FAILED_STATUSES = new Set(['FAILED', 'TIMED_OUT', 'TIMEDOUT', 'ERROR']);
export const TERMINAL_TASK_STATUSES = new Set(['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'INTERRUPTED', 'BLOCKED']);

export function runDidNotStartBusiness(run) {
  return run?.evidence_preflight?.business_execution_started === false ||
    run?.business_execution_started === false || run?.error === 'NATIVE_CASE_NOT_EXECUTED';
}

export function selectLatestCaseAttempt(runs) {
  // A trailing undated legacy run must still shadow any older pass. Walking
  // backwards also makes the last recorded attempt win timestamp ties.
  let latest, latestTime, everStartedBusiness = false;
  for (let index = runs.length - 1; index >= 0; index--) {
    const run = runs[index];
    if (run.purpose === 'diagnostic') continue;
    if (!runDidNotStartBusiness(run)) everStartedBusiness = true;
    const time = Date.parse(run.finished_at || run.started_at || run.created_at);
    if (!latest || time > latestTime) {
      latest = run;
      latestTime = time;
    }
  }
  return { latest, everStartedBusiness };
}

export function classifyTaskCase(item, runs, draft, { verified = false } = {}) {
  const { latest, everStartedBusiness } = selectLatestCaseAttempt(runs);
  let outcome = 'unverified';
  if (!everStartedBusiness) {
    outcome = draft?.draft_status === 'BLOCKED_PRECONDITION' ? 'blocked' : 'not_run';
  } else if (!runDidNotStartBusiness(latest) && latest.purpose === 'case' && latest.counts_for_case === true &&
      (!verified || ['CURRENT', 'HISTORICAL'].includes(latest.binding_status))) {
    if (latest.status === 'PASSED') outcome = 'passed';
    else if (FAILED_STATUSES.has(latest.status)) outcome = 'failed';
  }
  const status = item.status === 'RUNNING' ? 'RUNNING' : !everStartedBusiness ? 'NOT_RUN'
    : outcome === 'unverified' ? 'INCOMPLETE' : latest.status;
  return { outcome, status, latest, everStartedBusiness, draft };
}

export function summarizeNativeTask(task, records = task.runs || [], drafts = task.drafts || [], { verified = false } = {}) {
  const runsByCase = Map.groupBy(records, run => run.case_id);
  const latestDrafts = new Map(drafts.map(draft => [draft.case_id, draft]));
  const summary = {
    selected_count: task.items.length, attempted_case_count: 0, attempt_count: records.length, formal_executed_count: 0,
    passed_count: 0, failed_count: 0, diagnostic_count: records.filter(run => run.purpose === 'diagnostic').length,
    blocked_count: 0, unverified_count: 0, not_run_count: 0,
  };
  const remaining_case_ids = [];
  const cases = task.items.map(item => {
    const runs = runsByCase.get(item.case_id) || [];
    if (runs.length) summary.attempted_case_count++;
    const result = classifyTaskCase(item, runs, latestDrafts.get(item.case_id), { verified });
    summary[`${result.outcome}_count`]++;
    if (result.outcome === 'not_run') remaining_case_ids.push(item.case_id);
    return result;
  });
  summary.formal_executed_count = summary.passed_count + summary.failed_count;
  const { selected_count, attempted_case_count, attempt_count, diagnostic_count } = summary;
  const execution_overview = { selected_count, attempted_case_count, attempt_count,
    formal_case_count: summary.formal_executed_count, diagnostic_count,
    unattempted_case_count: selected_count - attempted_case_count, remaining_case_count: remaining_case_ids.length };
  const resumable = (task.kind ?? 'DSH_GENERATION_SELF_TEST') === 'DSH_GENERATION_SELF_TEST' &&
    TERMINAL_TASK_STATUSES.has(task.status) && remaining_case_ids.length > 0;
  return { summary, execution_overview, remaining_case_ids, resumable, cases };
}
