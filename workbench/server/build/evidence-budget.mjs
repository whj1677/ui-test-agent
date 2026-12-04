import fs from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_DISK_RESERVE_BYTES = 1024 * 1024 * 1024;
export const DEFAULT_CASE_EVIDENCE_BYTES = 256 * 1024 * 1024;
export const DEFAULT_REPLAY_MAX_BYTES = 64 * 1024 * 1024;
export const DEFAULT_RECORDER_MAX_BYTES = 192 * 1024 * 1024;
export const DEFAULT_REPLAY_SKIP_MS = 120_000;
export const DEFAULT_REPLAY_MAX_DEADLINE_MS = 150_000;

export async function checkDiskPreflight(paths, { reserveBytes = DEFAULT_DISK_RESERVE_BYTES,
  caseBytes = DEFAULT_CASE_EVIDENCE_BYTES, statfs = fs.statfs } = {}) {
  const free = await Promise.all(paths.map(async directory => {
    const { bavail, bsize } = await statfs(directory);
    return Number(bavail) * Number(bsize);
  }));
  const free_bytes = Math.min(...free), required_bytes = reserveBytes + caseBytes;
  const ok = free_bytes >= required_bytes;
  return { ok, code: ok ? null : 'LOW_DISK', free_bytes, required_bytes };
}

export function estimateReplayDurationMs(steps) {
  let estimatedMs = 0;
  for (const step of steps) {
    if (step.observed === false || ['NOT_EXECUTED', 'MISSING'].includes(step.execution_status)) continue;
    const assertions = step.assertions ?? step.attributed_assertions ?? [];
    estimatedMs += 1200 + 1800 * Math.max(1, assertions.filter(a => a.status === 'FAILED').length);
  }
  return { estimatedMs, skip: estimatedMs > DEFAULT_REPLAY_SKIP_MS,
    deadlineMs: Math.min(DEFAULT_REPLAY_MAX_DEADLINE_MS, estimatedMs + 30_000) };
}

async function directorySize(directory) {
  let bytes = 0;
  try {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) bytes += await directorySize(file);
      else if (entry.isFile()) bytes += (await fs.lstat(file).catch(ignoreMissing))?.size ?? 0;
    }
  } catch (error) { ignoreMissing(error); }
  return bytes;
}

function ignoreMissing(error) {
  if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
}

export async function startCaseEvidenceMonitor({ dirs, volumePaths, maxCaseBytes = DEFAULT_CASE_EVIDENCE_BYTES,
  minFreeBytes = DEFAULT_DISK_RESERVE_BYTES, intervalMs = 1000, onBudgetExceeded,
  statfs = fs.statfs, scanDirectory = directorySize, now = Date.now }) {
  const baseline = await Promise.all(dirs.map(dir => scanDirectory(dir)));
  const lastSize = [...baseline], retry = new Set();
  async function sampleSize(dir, index) {
    try {
      lastSize[index] = await scanDirectory(dir);
      retry.delete(dir);
    } catch (error) {
      // Windows can briefly lock a profile during rename or removal. Retry on
      // the next tick while continuing to check other roots and both volumes.
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code) || retry.has(dir)) throw error;
      retry.add(dir);
    }
    return lastSize[index];
  }
  let stopped = false, timer;
  function stop() { stopped = true; clearTimeout(timer); }
  async function sample() {
    const start = now();
    let breach;
    try {
      const [current, disk] = await Promise.all([Promise.all(dirs.map(sampleSize)),
        checkDiskPreflight(volumePaths, { reserveBytes: minFreeBytes, caseBytes: 0, statfs })]);
      const bytes = current.reduce((sum, size, i) => sum + Math.max(0, size - baseline[i]), 0);
      const code = !disk.ok ? 'LOW_DISK' : bytes > maxCaseBytes ? 'CASE_EVIDENCE_SIZE_LIMIT' : null;
      if (code) breach = { code, reason: code, bytes, free_bytes: disk.free_bytes };
    } catch (error) {
      breach = { code: 'EVIDENCE_MONITOR_FAILED', reason: error.message, bytes: null, free_bytes: null };
    }
    if (stopped) return;
    if (breach) { stop(); onBudgetExceeded(breach); }
    else timer = setTimeout(sample, Math.max(0, intervalMs - (now() - start)));
  }
  timer = setTimeout(sample, intervalMs);
  return { stop };
}

// Encoders may create the WebM only after receiving their first frames.
export function watchRecordingSize(file, maxBytes, onLimit, onError, intervalMs = 1000) {
  let timer, stopped = false;
  function stop() { stopped = true; clearTimeout(timer); }
  async function check() {
    let size;
    try { size = (await fs.stat(file)).size; }
    catch (error) {
      if (error.code !== 'ENOENT' && !stopped) { stop(); onError(error); }
    }
    if (stopped) return;
    if (size >= maxBytes) { stop(); onLimit(); }
    else timer = setTimeout(check, intervalMs);
  }
  timer = setTimeout(check, intervalMs);
  return stop;
}
