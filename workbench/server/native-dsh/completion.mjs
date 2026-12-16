import { runDidNotStartBusiness } from './summary.mjs';

// Receipts decide completion; model prose never establishes a case result.
export const ATTEMPT_LIMIT = 3; // Initial execution plus at most two repairs.
export const CONSECUTIVE_TIMEOUT_LIMIT = 2;
const timeoutLimit = runs => runs.length >= CONSECUTIVE_TIMEOUT_LIMIT &&
  runs.slice(-CONSECUTIVE_TIMEOUT_LIMIT).every(run => run.status === 'TIMED_OUT');

export function batchCoverage(task, ids) {
  return task.items.filter(item => ids.has(item.case_id)).map(item => {
    const history = task.runs.filter(run => run.case_id === item.case_id);
    const runs = history.filter(run => run.counts_for_case);
    const business_executed = runs.some(run => !runDidNotStartBusiness(run));
    const timed_out_limit = timeoutLimit(history);
    const draft = task.drafts?.findLast(row => row.case_id === item.case_id);
    return { case_id: item.case_id, status: item.status, attempts: runs.length, evidence_status: runs.at(-1)?.evidence_status || null,
      business_executed, timed_out_limit,
      handled: business_executed || draft?.draft_status === 'BLOCKED_PRECONDITION' || runs.length >= ATTEMPT_LIMIT || timed_out_limit };
  });
}
export function assertAttemptAllowed(task, item, classification) {
  const history = task.runs.filter(run => run.case_id === item.case_id);
  const latest = history.findLast(run => run.counts_for_case);
  if (classification.counts_for_case && item.status === 'PASSED' && latest?.evidence_status !== 'INCOMPLETE') throw Error('NATIVE_DSH_CASE_ALREADY_PASSED');
  if (timeoutLimit(history)) throw Error('NATIVE_DSH_CASE_TIMEOUT_LIMIT');
  if (history.filter(run => run.counts_for_case === classification.counts_for_case).length >= ATTEMPT_LIMIT)
    throw Error('NATIVE_DSH_ATTEMPT_LIMIT');
}
export function closeoutReason(active, currentTime = Date.now()) {
  if (!active.closeout || active.executePromise || active.draftPromise || active.batchClosed) return null;
  if (active.closeout.tools >= 12) return 'NATIVE_DSH_CLOSEOUT_TOOL_LIMIT';
  // This is a lack-of-progress guard after execution, not a task duration limit.
  if (currentTime - active.closeout.lastProgress > 120_000) return 'NATIVE_DSH_CLOSEOUT_STALLED';
  return null;
}
