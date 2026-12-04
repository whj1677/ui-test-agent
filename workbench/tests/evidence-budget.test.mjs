import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { ContinuousRecording } from '../server/native-dsh/continuous-recording.mjs';
import { renderStepReplay } from '../server/build/step-replay.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { checkDiskPreflight, estimateReplayDurationMs, startCaseEvidenceMonitor,
  DEFAULT_DISK_RESERVE_BYTES as reserve, DEFAULT_CASE_EVIDENCE_BYTES as caseBytes,
  DEFAULT_REPLAY_MAX_BYTES, DEFAULT_RECORDER_MAX_BYTES } from '../server/build/evidence-budget.mjs';

test('admission requires the reserve and one full case on both volumes', async () => {
  const required = reserve + caseBytes;
  for (const low of ['run', 'temp', null]) {
    const disk = await checkDiskPreflight(['run', 'temp'], {
      statfs: async dir => ({ bavail: required - Number(dir === low), bsize: 1 }),
    });
    assert.deepEqual(disk, { ok: !low, code: low ? 'LOW_DISK' : null,
      required_bytes: 1280 * 1024 ** 2, free_bytes: required - Number(Boolean(low)) });
  }
  assert.equal(DEFAULT_REPLAY_MAX_BYTES, 64 * 1024 ** 2);
  assert.equal(DEFAULT_RECORDER_MAX_BYTES, 192 * 1024 ** 2);
});

test('40 executed steps fit exactly, one extra failed assertion skips replay', () => {
  const steps = Array.from({ length: 40 }, () => ({ execution_status: 'PASSED' }));
  steps.push({ execution_status: 'NOT_EXECUTED' });
  assert.deepEqual(estimateReplayDurationMs(steps), { estimatedMs: 120000, skip: false, deadlineMs: 150000 });
  steps[0] = { execution_status: 'FAILED', attributed_assertions: [{ status: 'FAILED' }, { status: 'FAILED' }] };
  assert.deepEqual(estimateReplayDurationMs(steps), { estimatedMs: 121800, skip: true, deadlineMs: 150000 });
  assert.equal(estimateReplayDurationMs([]).deadlineMs, 30000);
});

for (const reason of ['CASE_EVIDENCE_SIZE_LIMIT', 'LOW_DISK']) {
  test('case monitor checks both directory deltas and volume floors: ' + reason, { timeout: 5000 }, async t => {
    let growth = 0, free = reserve;
    const events = [];
    const monitor = await startCaseEvidenceMonitor({ dirs: ['run', 'temp'], volumePaths: ['run', 'temp'],
      scanDirectory: async dir => 12345 + (dir === 'run' ? Math.floor(growth / 2) : Math.ceil(growth / 2)),
      statfs: async dir => ({ bavail: dir === 'temp' ? free : 2 * reserve, bsize: 1 }),
      onBudgetExceeded: event => events.push(event),
    });
    t.after(() => monitor.stop());
    growth = caseBytes;
    await delay(1100);
    assert.equal(events.length, 0);
    if (reason === 'LOW_DISK') free--;
    else growth++;
    await delay(2050);
    assert.deepEqual(events, [{ code: reason, reason, bytes: growth, free_bytes: free }]);
  });
}

test('a synchronous MediaRecorder stop at 64 MiB plus one byte needs no completed chapter', async t => {
  const runDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'replay-bytes-'));
  t.after(() => fs.rm(runDirectory, { recursive: true, force: true }));
  const dir = path.join(runDirectory, 'artifacts', 'step-evidence');
  await fs.mkdir(dir, { recursive: true });
  const step = { step_id: 'CASE_STEP_1', order: 1, observed: true, execution_status: 'PASSED', raw_title: 'CASE_STEP_1' };
  await fs.writeFile(path.join(dir, 'step-observations.ndjson'), JSON.stringify({ ...step, schema: 'workbench/step-observation-v1',
    run_id: 'r', candidate_sha256: 'hash', executed_external_id: 'C', executed_case_version: 1, status: 'PASSED' }));
  let stops = 0;
  class Recorder extends EventTarget {
    start() {
      this.state = 'recording';
      this.ondataavailable({ data: { size: DEFAULT_REPLAY_MAX_BYTES } });
      assert.equal(this.state, 'recording');
      this.ondataavailable({ data: { size: 1 } });
    }
    stop() { stops++; this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
  }
  const canvas = { getContext: () => ({ fillRect() {}, fillText() {}, measureText: () => ({ width: 1 }) }),
    captureStream: () => ({ getTracks: () => [] }) };
  const page = { setContent: async () => {}, evaluate: (fn, args) => vm.runInNewContext('(' + fn + ')(args)', {
    args, document: { querySelector: () => canvas }, MediaRecorder: Recorder, performance,
    setInterval, clearInterval, setTimeout: setImmediate,
  }) };
  const { replay, videoPath } = await renderStepReplay({ page, runDirectory, runId: 'r', candidateSha256: 'hash',
    executedExternalId: 'C', executedCaseVersion: 1, coverage: { items: [step] } });
  assert.equal(stops, 1);
  assert.equal(videoPath, null);
  assert.equal(replay.reason, 'REPLAY_SIZE_LIMIT_EXCEEDED');
  assert.equal(replay.truncated, true);
});

test('continuous recorder stops its encoder at 192 MiB and returns the same truncated result at teardown', { timeout: 5000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'continuous-bytes-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const child = new EventEmitter();
  child.stdin = new PassThrough(); child.stdin.resume();
  child.stderr = new PassThrough();
  const closed = new Promise(resolve => child.stdin.once('finish', () => { child.emit('exit', 0); resolve(); }));
  const client = { detach: async () => {}, send: async method => method === 'Page.getLayoutMetrics'
    ? { visualViewport: { pageX: 0, pageY: 0, clientWidth: 2, clientHeight: 2, scale: 1 } } : { data: 'AAAA' } };
  const recorder = new ContinuousRecording(directory, { width: 2, height: 2 }, { sizeIntervalMs: 5, spawnProcess: () => child });
  await recorder.start({ context: () => ({ newCDPSession: async () => client }), evaluate: async () => 1 });
  try {
    await fs.writeFile(recorder.output, '');
    await fs.truncate(recorder.output, DEFAULT_RECORDER_MAX_BYTES);
    await closed;
    const result = await recorder.stop();
    assert.equal(result.truncated, true);
    assert.equal(result.truncate_reason, 'RECORDING_SIZE_LIMIT');
    assert.equal(await recorder.stop(), result);
  } finally { await recorder.stop(); }
});

test('a transiently locked profile does not cancel the case or hide a low volume', async t => {
  let scans = 0, free = reserve;
  const exceeded = Promise.withResolvers();
  const monitor = await startCaseEvidenceMonitor({ dirs: ['run', 'profile'], volumePaths: ['run'], intervalMs: 5,
    statfs: async () => ({ bavail: free, bsize: 1 }),
    scanDirectory: async dir => {
      if (dir === 'profile' && ++scans === 2) throw Object.assign(Error('profile in use'), { code: 'EBUSY' });
      if (scans >= 3) free = 0;
      return 100;
    }, onBudgetExceeded: exceeded.resolve });
  t.after(() => monitor.stop());
  const breach = await exceeded.promise;
  assert.equal(breach.code, 'LOW_DISK');
  assert.ok(scans >= 3);
});
