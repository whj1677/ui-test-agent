import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { renderStepReplay } from '../server/build/step-replay.mjs';
import { chromium } from '@playwright/test';

// Isolated UI fixture: verifies the current frontend contract without adding a
// product run or modifying the real E2E-01 project.
const base = 'http://127.0.0.1:4322';
const { projects } = await (await fetch(base + '/api/case-library/projects')).json();
const projectId = projects[0].project_id;
const runId = 'run-engineering-replay-fixture';
const browserExecutable = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser = await chromium.launch({ headless: true, executablePath: browserExecutable });
const runDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'replay-integration-'));
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' });
  const page = await context.newPage();
  const directory = path.join(runDirectory, 'artifacts', 'step-evidence');
  await fs.mkdir(directory, { recursive: true });
  const steps = [1, 2, 3].map(order => ({ order, step_id: 'CASE_STEP_' + order, raw_title: 'CASE_STEP_' + order,
    observed: true, execution_status: 'PASSED', action: '工程动作' + order, expected: '工程预期' + order }));
  const observations = [];
  for (const step of steps) {
    const captures = [];
    for (const phase of ['before', 'after']) {
      const file_name = step.step_id.toLowerCase() + '-' + phase + '.png';
      await page.setContent('<h1>' + step.action + ' ' + phase + '</h1>');
      await page.screenshot({ path: path.join(directory, file_name) });
      captures.push({ file_name, phase });
    }
    observations.push({ ...step, captures, schema: 'workbench/step-observation-v1', run_id: runId,
      candidate_sha256: 'fixture', executed_external_id: 'TC-003', executed_case_version: 1, status: 'PASSED' });
  }
  await fs.writeFile(path.join(directory, 'step-observations.ndjson'), observations.map(o => JSON.stringify(o)).join('\n'));
  const options = { runDirectory, runId, candidateSha256: 'fixture', executedExternalId: 'TC-003',
    executedCaseVersion: 1, coverage: { items: steps }, caseContent: { steps }, browserExecutable };
  const limited = await renderStepReplay({ ...options, maxBytes: 1 });
  assert.equal(limited.replay.reason, 'REPLAY_SIZE_LIMIT_EXCEEDED');
  assert.equal(limited.replay.truncated, true);
  const timeout = await renderStepReplay({ ...options, deadlineMs: 1500 });
  assert.equal(timeout.replay.reason, 'STEP_REPLAY_TIMEOUT');
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 2000);
  try {
    assert.equal((await renderStepReplay({ ...options, signal: abort.signal })).replay.reason, 'STEP_REPLAY_CANCELLED');
  } finally { clearTimeout(timer); }
  const { replay, videoPath } = await renderStepReplay(options);
  assert.equal(replay.status, 'READY', replay.reason);
  assert.ok(replay.chapters.every(c => c.end_seconds - c.start_seconds >= 2.95));
  const video = await fs.readFile(videoPath);
  const fixture = { run_id: runId, source_build_task_id: 'fixture', executed_external_id: 'TC-003',
    executed_case_version: 1, status: 'PASSED', complete_pass: true, origin: 'INITIAL_INDEPENDENT_VALIDATION',
    step_replay: replay, files: [{ file_id: 'fixture-original', kind: 'normal_video', file_name: 'original.webm' },
      { file_id: 'fixture-replay-video', kind: 'normal_step_replay_video', file_name: 'step-replay-v1.webm' }] };
  fixture.step_replay.steps.push({ step_id: 'CASE_STEP_4', order: 4, action: '失败后不会执行的步骤', expected: '未执行',
    execution_status: 'NOT_EXECUTED', screenshot_phase: null });
  let variant = 'ready';
  await page.route(`**/api/case-library/projects/${projectId}/execution-records`, (route) => {
    const item = structuredClone(fixture);
    if (variant === 'missing-media' || variant === 'interrupted') {
      item.evidence_status = 'INCOMPLETE';
      item.evidence_error = 'ENGINEERING_MEDIA_MISSING';
      item.step_replay = { ...item.step_replay, status: 'UNAVAILABLE', reason: item.evidence_error };
      item.files = item.files.filter((file) => file.file_id !== 'fixture-replay-video');
    }
    if (variant === 'missing-screenshot') {
      item.step_replay.steps[0].screenshot_file_name = null;
      item.step_replay.steps[0].screenshot_error = 'CAPTURE_FAILED';
      item.step_replay.evidence_complete = false;
      item.step_replay.missing_captures = ['CASE_STEP_1'];
    }
    if (variant === 'interrupted') { item.status = 'INTERRUPTED'; item.complete_pass = false; }
    return route.fulfill({ json: { records: [item] } });
  });
  await page.route('**/api/build/tasks/fixture/media/*', (route) => {
    const match = String(route.request().headers().range || '').match(/^bytes=(\d+)-(\d*)$/);
    const start = match ? Number(match[1]) : 0;
    const end = match?.[2] ? Math.min(Number(match[2]), video.length - 1) : video.length - 1;
    return route.fulfill({ status: match ? 206 : 200, body: video.subarray(start, end + 1), contentType: 'video/webm',
      headers: { 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${video.length}`, 'content-length': String(end - start + 1) } });
  });
  await page.goto(`${base}/workspace/#/projects/${projectId}/execution-records?run_id=${runId}`);
  const detail = page.locator(`.execution-detail[data-run-id="${runId}"]`);
  await detail.waitFor();
  assert.match(await detail.innerText(), /非原始连续录像/);
  assert.equal(await page.locator('video').count(), 2);
  assert.equal(await page.locator('[data-step-seek]:not([disabled])').count(), 3);
  assert.equal(await page.locator('[data-step-seek="CASE_STEP_4"]').isEnabled(), false);
  const playback = page.getByTestId('execution-video');
  await playback.evaluate((element) => new Promise((resolve, reject) => {
    if (element.readyState >= 1) return resolve(); element.onloadedmetadata = resolve; element.onerror = reject;
  }));
  await page.locator('[data-step-seek="CASE_STEP_2"]').click();
  await playback.evaluate((element) => new Promise((resolve) => { if (element.currentTime >= 2.9) return resolve(); element.addEventListener('seeked', resolve, { once: true }); setTimeout(resolve, 1500); }));
  const seekSecond = await playback.evaluate((element) => element.currentTime);
  assert(seekSecond >= 2.9, `chapter click did not seek: ${seekSecond}; duration=${await playback.evaluate((element)=>element.duration)}; selected=${await page.locator('[data-step-id="CASE_STEP_2"]').getAttribute('class')}; ${await page.locator('#execution-video-message').innerText()}`);
  await playback.evaluate(async (element) => { await element.play(); await new Promise((resolve) => setTimeout(resolve, 250)); element.pause(); });
  assert.match(await page.locator('#execution-playing-step').innerText(), /步骤 2/);
  await page.reload(); await detail.waitFor();
  assert.equal(await page.getByTestId('execution-video').count(), 1);
  variant = 'missing-screenshot'; await page.reload(); await detail.waitFor();
  assert.match(await detail.innerText(), /CAPTURE_FAILED/);
  assert.match(await detail.innerText(), /截图采集不完整/);
  variant = 'missing-media'; await page.reload(); await detail.waitFor();
  assert.match(await page.locator('main').innerText(), /ENGINEERING_MEDIA_MISSING/);
  assert.equal(await page.locator('[data-step-seek]:not([disabled])').count(), 0);
  variant = 'interrupted'; await page.reload(); await detail.waitFor();
  assert.match(await detail.innerText(), /中断/);
  await page.goto(`${base}/workspace/#/projects/${projectId}/execution-records?run_id=not-found`);
  await page.getByTestId('run-record-not-found').waitFor();
  assert.equal(await page.locator('video').count(), 0);
} finally {
  await browser.close();
  await fs.rm(runDirectory, { recursive: true, force: true });
}
