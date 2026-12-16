export const DEFAULT_MAX_BATCH_SIZE = 20;
export const COLD_START_BATCH_SIZE = 5;
export const MISSING_FACTS_MAX_BATCH_SIZE = 10;
export const MAX_BATCH_RETRIES = 2;

export function planNextBatchSize({ remainingCount, hasPageFacts, currentMaxBatch, batchIndex, isGenerationTask }) {
  if (!isGenerationTask) return Math.min(DEFAULT_MAX_BATCH_SIZE, remainingCount);
  if (!hasPageFacts && batchIndex === 0 && remainingCount > COLD_START_BATCH_SIZE) return COLD_START_BATCH_SIZE;
  if (!hasPageFacts && batchIndex > 0) return Math.min(currentMaxBatch, MISSING_FACTS_MAX_BATCH_SIZE, remainingCount);
  return Math.min(currentMaxBatch, remainingCount);
}

const fatalCode = /^(?:AUTH$|AUTH_|QUOTA$|QUOTA_|PERMISSION$|PERMISSION_|FORBIDDEN$|UNAUTHORIZED$|INVALID_API_KEY$|INSUFFICIENT_BALANCE$)/i;
const systemCode = /(?:5(?:\d\d|XX)|429|RATE_LIMIT|OVERLOADED|UNAVAILABLE|TIMEOUT|NETWORK|UPSTREAM)/i;
const hasCode = (result, pattern) => pattern.test(result.turn_error_code) || pattern.test(result.remote_code);

function blocked(result) {
  return result.busy || result.stop_confirmed === false || hasCode(result, fatalCode) ||
    (result.error === 'NATIVE_DSH_TURN_FAILED' && ['cancelled', 'blocked'].includes(result.turn_reason_kind));
}

export function isSystemError(result) {
  return result.error === 'NATIVE_DSH_CONNECTION_FAILED' || hasCode(result, systemCode);
}

export function isRetryableTurnError(result) {
  if (blocked(result)) return false;
  return ['NATIVE_DSH_NO_PROGRESS_TIMEOUT', 'NATIVE_DSH_APPROVAL_TIMEOUT', 'NATIVE_DSH_TURN_FAILED',
    'NATIVE_DSH_CONNECTION_FAILED'].includes(result.error) ||
    (result.error === 'NATIVE_DSH_REMOTE_ERROR' && isSystemError(result));
}

export function decideBatchFollowup({ batch, result, uncovered, batchRetriesUsed, consecutiveSessionFailures, unconfirmed }) {
  if (unconfirmed || blocked(result)) return { action: 'stop' };
  if (!uncovered.length && ['NATIVE_DSH_CLOSEOUT_TOOL_LIMIT', 'NATIVE_DSH_CLOSEOUT_STALLED'].includes(result.error))
    return { action: 'closeout_continue' };
  if (result.error && !isRetryableTurnError(result)) return { action: 'stop' };
  if (!uncovered.length) return { action: 'next' };

  // A split never spends a child's independent retry allowance.
  const single = uncovered.length === 1;
  const retries = batch.length === 1 ? batchRetriesUsed : 0;
  const resetSession = result.turn_reason_kind === 'max-tokens' || consecutiveSessionFailures >= 2;
  if (single && retries >= MAX_BATCH_RETRIES) return { action: 'isolate', resetSession };
  return { action: result.error ? 'shrink_retry' : 'gap_fill',
    nextBatchSize: Math.ceil(uncovered.length / 2), resetSession: resetSession || (single && retries === 1) };
}
