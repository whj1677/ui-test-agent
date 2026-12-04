import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import {
  nativeEvidenceHtml,
  nativeRecordsHtml,
  nativeRerunHtml,
  nativeRerunItems,
  nativeStepActualHtml,
  nativeTasksHtml,
} from '../web-v2/native-console-view.js';

// Only in-memory fixtures: no server, workbench, model or target system is started.
const H = 'a'.repeat(64), S = 'b'.repeat(64), B = 'c'.repeat(64);
const project = { project_id: 'p', cases: ['a', 'b'].map(case_id => ({
  case_id, current_version: 1,
  versions: [{ version: 1, content_sha256: H, content: {
    steps: [{ order: 1, action: '重置', expected: '结果数量为 2' }],
  } }],
})) };
const record = (case_id, status, extra = {}) => ({
  project_id: 'p', task_id: 'target-task', run_id: `run-${case_id}`,
  latest_run_id: `run-${case_id}`, case_id, case_version: 1,
  external_id: `TC-${case_id}`, content_sha256: H, script_sha256: S,
  bundle_sha256: B, status, purpose: 'case', counts_for_case: true,
  binding_status: 'CURRENT', source: { available: true },
  started_at: '2026-10-30T04:00:00.000Z', ...extra,
});
const groups = ['a', 'b'].map(case_id => ({
  external_id: `TC-${case_id}`, title: `用例 ${case_id}`,
  rows: [{ ...record(case_id, 'PASSED'), display_version: 'D1' }],
}));
function checkedFor(html, label) {
  const checkbox = [...html.matchAll(/<input\b[^>]*>/g)]
    .map(match => match[0])
    .find(tag => tag.includes(`aria-label="复跑 ${label}"`));
  assert.ok(checkbox, `missing checkbox for ${label}`);
  return /\bchecked(?:\s|=|\/?>)/.test(checkbox);
}

for (const kind of ['string', 'object']) test(`run ${kind} technical error is folded and safe without changing the real passed status`, () => {
  const message = '\u001b[31m保留原始记录 <script>alert("x")</script>&\u001b[0m\n第二行可供技术排查';
  const row = record('a', 'PASSED', { error: kind === 'string' ? message : { code: 'SAMPLE', message } });
  const before = structuredClone(row), model = { records: [row], cases: [row], latest: [row], excluded: [] };
  const html = nativeRecordsHtml(project, model, { caseDetail: true, selectedRunId: row.run_id });
  assert.deepEqual(row, before, 'presentation must not mutate stored error or status');
  const detail = html.match(/<details\b[^>]*class="native-run-error"[^>]*>([\s\S]*?)<\/details>/);
  assert.ok(detail, 'full technical error remains available');
  assert.doesNotMatch(detail[0].split('>')[0], /\bopen\b/, 'details start folded');
  assert.match(detail[1], /保留原始记录 &lt;script&gt;alert/);
  assert.match(detail[1], /第二行可供技术排查/);
  assert.doesNotMatch(html, /\u001b|<script>|\\u001b\[31m/i);
  const visible = html.replace(detail[0], '');
  assert.doesNotMatch(visible, /保留原始记录|第二行可供技术排查/);
  assert.match(visible, /本次执行结果<\/span><strong>(?:运行)?通过<\/strong>/);
  assert.doesNotMatch(visible, /本次运行(?:已)?失败/);
});

test('rerun selection respects the chosen cases and an empty scope does not broaden to all scripts', () => {
  let html = nativeRerunHtml(project, groups, { selectedCaseIds: new Set(['a']) });
  assert.equal(checkedFor(html, 'TC-a'), true);
  assert.equal(checkedFor(html, 'TC-b'), false);
  html = nativeRerunHtml(project, groups, { selectedCaseIds: new Set(['b']) });
  assert.equal(checkedFor(html, 'TC-a'), false);
  assert.equal(checkedFor(html, 'TC-b'), true);
  html = nativeRerunHtml(project, groups, { selectedCaseIds: new Set() });
  assert.equal(checkedFor(html, 'TC-a'), false);
  assert.equal(checkedFor(html, 'TC-b'), false);
  assert.throws(() => nativeRerunItems([]), /选择/);
  assert.throws(() => nativeRerunItems([record('a', 'PASSED'), record('a', 'PASSED')]), /同一用例/);
});

test('task headings expose failures and exclude diagnostic passes from business results', () => {
  const data = {
    tasks: [{ task_id: 'target-task', kind: 'FROZEN_SCRIPT_RERUN', status: 'PARTIAL', created_at: '2026-10-30T04:00:00Z',
      items: [
        { case_id: 'a', external_id: 'TC-a', case_version: 1, content_sha256: H, status: 'PASSED' },
        { case_id: 'b', external_id: 'TC-b', case_version: 1, content_sha256: H, status: 'FAILED' },
      ], run_ids: ['run-a', 'run-b', 'diagnostic'] }],
    records: [record('a', 'PASSED'), record('b', 'FAILED'),
      record('b', 'PASSED', { run_id: 'diagnostic', purpose: 'diagnostic', counts_for_case: false })],
  };
  const html = nativeTasksHtml(project, data);
  const summary = html.match(/<details\b[^>]*>\s*<summary>([\s\S]*?)<\/summary>/)?.[1];
  assert.ok(summary, 'task summary must be present before opening');
  assert.match(summary, /1\s*(?:最近运行)?通过/);
  assert.match(summary, /1\s*(?:最近运行)?失败/);
  assert.match(summary, /1\s*(?:诊断|未核验)/);
});

test('exact task links open the requested task and an unknown task is reported without substituting another', () => {
  const data = {
    tasks: [
      { task_id: 'target-task', kind: 'FROZEN_SCRIPT_RERUN', status: 'COMPLETED', created_at: '2026-10-30T04:00:00Z',
        items: [{ case_id: 'a', external_id: 'TC-a', case_version: 1, content_sha256: H, status: 'PASSED' }], run_ids: ['run-a'] },
      { task_id: 'other-task', kind: 'FROZEN_SCRIPT_RERUN', status: 'PARTIAL', created_at: '2026-10-29T04:00:00Z',
        items: [{ case_id: 'b', external_id: 'TC-b', case_version: 1, content_sha256: H, status: 'FAILED' }], run_ids: ['run-b'] },
    ],
    records: [record('a', 'PASSED'), record('b', 'FAILED', { task_id: 'other-task' })],
  };
  const html = nativeTasksHtml(project, data, { taskId: 'target-task' });
  const opened = [...html.matchAll(/<details\b[^>]*\bopen\b[^>]*>[\s\S]*?(?=<details\b|<\/details>)/g)].map(match => match[0]);
  assert.ok(opened.some(part => part.includes('target-task')), 'the exact requested task should be open');
  assert.ok(!opened.some(part => part.includes('other-task')), 'a different task must not be presented as the requested one');
  const missing = nativeTasksHtml(project, data, { taskId: 'unknown-task' });
  assert.match(missing, /(?:未找到|不存在|不属于|无法找到)/);
  assert.doesNotMatch(missing, /<details\b[^>]*\bopen\b/);
});

test('a failed numeric assertion is visible without expanding detail and untrusted values are not presented as observed', () => {
  const common = { matcher_name: 'toBe', expected_present: true, actual_present: true,
    actual_recorded: true, value_source: 'PLAYWRIGHT_MATCHER_RESULT' };
  const html = nativeStepActualHtml({ order: 1, assertions: [
    { ...common, message: '输入已清空', assertion_expected: '', actual: '', status: 'PASSED', value_source: 'PLAYWRIGHT_MATCHER_ARGUMENTS' },
    { ...common, message: '重置后数量', assertion_expected: 2, actual: 1, status: 'FAILED' },
  ] });
  const visible = html.split('<details')[0];
  assert.match(visible, /重置后数量/);
  assert.match(visible, />\s*2\s*<\/td>/);
  assert.match(visible, />\s*1\s*<\/td>/);
  assert.match(visible, /失败/);
  const untrusted = nativeStepActualHtml({ order: 1, assertions: [
    { ...common, message: '未验证值', assertion_expected: 2, actual: 19, status: 'FAILED', value_source: 'MODEL_SUMMARY' },
  ] });
  assert.doesNotMatch(untrusted, />\s*19\s*<\/td>/);
  assert.match(untrusted, /未采集|未取得|不完整/);
});

test('missing full-window video is distinguished from incomplete assertion evidence', () => {
  const assertion = { matcher_name: 'toBe', message: '核对结果', assertion_expected: 2,
    expected_present: true, actual: 1, actual_present: true, actual_recorded: true,
    value_source: 'PLAYWRIGHT_MATCHER_RESULT', status: 'FAILED' };
  const common = { ...record('a', 'FAILED'), evidence_mapping: { status: 'BOUND' },
    step_replay: { status: 'READY', steps: [{ order: 1, step_id: 'CASE_STEP_1',
      execution_status: 'FAILED', assertions: [assertion] }] },
    window_timeline: { status: 'UNAVAILABLE', reason: 'WINDOW_RECORDING_NOT_COMPLETE' } };
  const complete = nativeEvidenceHtml(project, { ...common, evidence_status: 'COMPLETE' });
  assert.match(complete, /整窗|录像/);
  const issues = complete.match(/<div class="notice warning native-evidence-issues"[^>]*>([\s\S]*?)<\/div>/)?.[1] || '';
  assert.doesNotMatch(issues, /证据不足原因[\s\S]*WINDOW_RECORDING_NOT_COMPLETE/);
  const incomplete = nativeEvidenceHtml(project, { ...common, evidence_status: 'INCOMPLETE',
    evidence_errors: ['CAPTURE_FAILED <unsafe>'] });
  assert.match(incomplete, /CAPTURE_FAILED &lt;unsafe&gt;/);
  assert.doesNotMatch(incomplete, /CAPTURE_FAILED <unsafe>/);
});

// Render the real component into an in-memory document. Every browser request
// is intercepted, and all API calls are answered by explicit fixtures.
// This is a component test, not another workbench or a target system.
async function mountWorkflow(t, { selected = ['a'], draftOnly = false, holdPreflight = false, preflightTimeout = false, startOutcome = 'success', taskState = 'COMPLETED', reorderPolling = false } = {}) {
  const browser = await chromium.launch({ headless: true,
    executablePath: process.env.WORKBENCH_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const base = new URL('../web-v2/', import.meta.url);
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://component.invalid') return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<main id="host"></main>' });
    const name = path.posix.basename(url.pathname);
    if (url.pathname !== `/${name}` || !name.endsWith('.js')) return route.abort();
    try { return await route.fulfill({ contentType: 'application/javascript', body: await fs.readFile(new URL(name, base)) }); }
    catch { return route.abort(); }
  });
  const page = await context.newPage();
  await page.goto(`https://component.invalid/#/projects/p/automation?selected=${selected.join(',')}`);
  const cases = ['a', 'b', 'c'].map(case_id => ({ case_id, current_version: 1, external_id: `TC-${case_id}`,
    versions: [{ version: 1, content_sha256: H, content: { case_type: case_id === 'c' ? 'BACKEND' : 'UI',
      status: 'CONFIRMED', external_id: `TC-${case_id}`, title: `用例 ${case_id}`, steps: [] } }] }));
  const scripts = ['a', 'b'].map(case_id => ({ ...record(case_id, 'PASSED'), script_id: `s-${case_id}`,
    created_at: '2026-10-30T04:00:00Z', updated_at: '2026-10-30T04:00:00Z', run_ids: [`run-${case_id}`] }));
  const draft = { ...record('a', 'NOT_RUN'), draft_id: 'draft-a', draft_status: 'BLOCKED_PRECONDITION',
    blocker: { code: 'MISSING_DATA', summary: '缺少测试数据' }, origin: 'NATIVE_DSH' };
  await page.evaluate(async ({ cases, scripts, draft, draftOnly, holdPreflight, preflightTimeout, startOutcome, taskState, reorderPolling }) => {
    window.fixtureRequests = [];
    window.fixtureStarted = false;
    window.fixturePollCount = 0;
    window.fixtureTaskState = taskState;
    window.fixturePollFail = false;
    window.fixtureCases = cases;
    window.fetch = async (url, options = {}) => {
      const target = String(url), body = options.body ? JSON.parse(options.body) : null;
      window.fixtureRequests.push({ target, method: options.method || 'GET', body });
      let data = {};
      if (target.split('?')[0].endsWith('/environment')) data = { ui: { id: 'ui', ready: true, auth_required: false }, ui_environment_id: 'ui', backend: { id: 'be', ready: true } };
      else if (target.endsWith('/native-dsh')) data = { available: true, project_id: 'p', tasks: [] };
      else if (target.includes('/native-dsh/console')) {
        data = { project_id: 'p', scripts: draftOnly ? [] : scripts, records: [], tasks: [], drafts: draftOnly ? [draft] : [] };
      }
      else if (target.endsWith('/native-dsh/tasks/mock-task?view=progress')) {
        if (window.fixturePollFail) throw Error('模拟进度读取失败');
        let status = window.fixtureTaskState;
        if (reorderPolling) {
          const poll = ++window.fixturePollCount;
          if (poll === 2) await new Promise(resolve => { window.releaseOldPoll = resolve; });
          status = poll <= 2 ? 'RUNNING' : 'COMPLETED';
        }
        data = { project_id:'p', id:'mock-task', status, model_calls:0, counts:{passed:0,failed:0}, completed:0 };
      }
      else if (target.endsWith('/native-dsh/reruns/preflight')) {
        if (preflightTimeout) await new Promise((resolve, reject) => {
          if (!options.signal) return reject(Error('missing abort signal'));
          if (options.signal.aborted) return reject(options.signal.reason);
          options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        });
        if (holdPreflight) await new Promise(resolve => { window.releasePreflight = resolve; });
        const items=body.scope==='project'?scripts.map(row=>({source_task_id:row.task_id,source_run_id:row.latest_run_id,case_id:row.case_id,
          case_version:row.case_version,content_sha256:row.content_sha256,script_sha256:row.script_sha256,bundle_sha256:row.bundle_sha256})):body.items;
        data = { project_id: 'p', model_calls: 0, allowed: true, items, selection_sha256:'scope-digest',
          environment_identity:{environment_id:'ui',configuration_sha256:'e'.repeat(64)} };
      }
      else if (target.includes('/native-dsh/requests/')) {
        const status=window.receiptStatus || 'STARTING';
        if(status==='FOUND')window.fixtureStarted=true;
        data={status,task:status==='FOUND'?{id:'mock-task'}:null};
      }
      else if (target.endsWith('/native-dsh/reruns')) {
        if(startOutcome==='reject')return {ok:false,status:409,json:async()=>({error:'NATIVE_DSH_CASE_CHANGED'})};
        if (startOutcome === 'unknown') throw Error('模拟网络中断，结果未知');
        if (startOutcome === 'timeout') await new Promise((resolve, reject) => {
          if (!options.signal) return reject(Error('missing abort signal'));
          if (options.signal.aborted) return reject(options.signal.reason);
          options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        });
        window.fixtureStarted = true;
        data = { task_id: 'mock-task' };
      }
      else if (target.endsWith('/native-dsh/tasks/mock-task/stop')) data = {};
      else if (target.endsWith('/batches/preflight')) data = { items: cases.map(item => ({ case_id: item.case_id, case_version: 1, state: 'QUEUED' })) };
      else if (target.endsWith('/script-operations/preflight')) data = { items: body.items.map(item => ({ ...item, state: 'QUEUED' })) };
      else if (target.includes('/preparation')) data = { items: [], protocols: [] };
      else if (target.endsWith('/generation-batches')) data = { batches: [] };
      else if (target.endsWith('/script-operations')) data = { operations: [] };
      else if (target.endsWith('/backend')) data = { plans: [] };
      else throw Error(`Unexpected fixture request: ${target}`);
      return { ok: true, status: 200, json: async () => data };
    };
    const { renderProjectWorkflow } = await import('/project-workflow.js');
    window.disposeFixture = await renderProjectWorkflow({ project: { project_id: 'p', name: '合成项目', cases },
      showPage: html => { document.querySelector('#host').innerHTML = html; }, go() {}, launchBatch() {} });
  }, { cases, scripts, draft, draftOnly, holdPreflight, preflightTimeout, startOutcome, taskState, reorderPolling });
  return page;
}

test('opening the inline rerun picker inherits the latest shared selection', async t => {
  const page = await mountWorkflow(t);
  await page.locator('.native-rerun-selection > summary').click();
  assert.equal(await page.getByLabel('复跑 TC-a').isChecked(), true);
  assert.equal(await page.getByLabel('复跑 TC-b').isChecked(), false);
  await page.locator('.native-rerun-selection > summary').click();
  await page.locator('#pw-case-picker > summary').click();
  await page.getByLabel('选择 TC-a').uncheck();
  await page.getByLabel('选择 TC-b').check();
  await page.locator('.native-rerun-selection > summary').click();
  assert.equal(await page.getByLabel('复跑 TC-a').isChecked(), false);
  assert.equal(await page.getByLabel('复跑 TC-b').isChecked(), true);
});

test('changing a rerun selection after preflight cannot start the former selection', async t => {
  const page = await mountWorkflow(t);
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  const review = page.locator('[data-native-rerun-review]');
  await review.waitFor({ state: 'visible' });
  const a = page.getByLabel('复跑 TC-a'), b = page.getByLabel('复跑 TC-b');
  if (await a.isEnabled() && await b.isEnabled()) {
    await a.uncheck(); await b.check();
    const start = page.locator('[data-native-rerun-start]');
    if (await start.isVisible() && await start.isEnabled()) await start.click();
    const requests = await page.evaluate(() => window.fixtureRequests);
    const calls = requests.filter(r => r.target.endsWith('/native-dsh/reruns'));
    if (calls.length) {
      assert.deepEqual(calls.at(-1).body.items.map(item => item.case_id), ['b']);
      assert.ok(requests.some(r => r.target.endsWith('/native-dsh/reruns/preflight') && r.body.items.map(item => item.case_id).join(',') === 'b'),
        'the changed scope must receive its own preflight');
    }
    else assert.ok(!(await start.isVisible()) || !(await start.isEnabled()), 'changed scope must require another preflight');
  } else {
    assert.equal(await a.isDisabled(), true);
    assert.equal(await b.isDisabled(), true);
  }
});

test('a mixed frontend and backend selection clearly explains what rerun excludes', async t => {
  const page = await mountWorkflow(t, { selected: ['a', 'c'] });
  const text = await page.locator('#pw-selection-summary').innerText();
  assert.match(text, /后端/);
  assert.match(text, /单独|分别|不包含|不参与|另行|分开/);
});

test('a non-rerunnable blocked draft does not direct the user to a disabled rerun entry', async t => {
  const page = await mountWorkflow(t, { selected: ['a'], draftOnly: true });
  assert.equal(await page.locator('#pw-native-existing').isDisabled(), true);
  const text = await page.locator('#pw-selection-summary').innerText();
  assert.match(text, /稿件|阻塞|未执行/);
  assert.doesNotMatch(text, /请使用上方.{0,15}(复跑|运行已有脚本)/);
});

test('rerun scope stays locked while preflight is pending and cancellation unlocks it', async t => {
  const page = await mountWorkflow(t, { holdPreflight: true });
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  await page.waitForFunction(() => typeof window.releasePreflight === 'function');
  for (const selector of ['[data-native-rerun-case]', '[data-native-rerun-version]', '[data-native-rerun-select-all]', '[data-native-rerun-clear]', '[data-native-rerun-preview]']) {
    assert.equal(await page.locator(selector).first().isDisabled(), true, `${selector} must be locked`);
  }
  await page.evaluate(() => window.releasePreflight());
  const review = page.locator('[data-native-rerun-review]');
  await review.waitFor({ state: 'visible' });
  assert.equal(await page.getByLabel('复跑 TC-a').isDisabled(), true);
  await page.locator('[data-native-rerun-close]').click();
  assert.equal(await review.isVisible(), false);
  assert.equal(await page.getByLabel('复跑 TC-a').isEnabled(), true);
  assert.equal(await page.locator('[data-native-rerun-preview]').isEnabled(), true);
  const requests = await page.evaluate(() => window.fixtureRequests);
  assert.equal(requests.filter(request => request.target.endsWith('/native-dsh/reruns')).length, 0);
});

test('a scope changed during preflight cannot expose the stale confirmation', async t => {
  const page = await mountWorkflow(t, { holdPreflight: true });
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  await page.waitForFunction(() => typeof window.releasePreflight === 'function');
  await page.evaluate(() => {
    const checkboxes = document.querySelectorAll('[data-native-rerun-case]');
    checkboxes[0].checked = false;
    checkboxes[1].checked = true;
    window.releasePreflight();
  });
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-notice]').textContent.includes('范围已变化'));
  assert.equal(await page.locator('[data-native-rerun-review]').isVisible(), false);
  assert.equal(await page.locator('[data-native-rerun-preview]').isEnabled(), true);
  const requests = await page.evaluate(() => window.fixtureRequests);
  assert.equal(requests.filter(request => request.target.endsWith('/native-dsh/reruns')).length, 0);
});

test('a stalled preflight times out, reports that nothing started and unlocks the scope', async t => {
  const page = await mountWorkflow(t, { preflightTimeout: true });
  await page.evaluate(() => {
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = ms => realTimeout(Math.min(ms, 1000));
  });
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  assert.equal(await page.getByLabel('复跑 TC-a').isDisabled(), true);
  assert.match(await page.locator('[data-native-rerun-notice]').innerText(), /正在核对/);
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-notice]').textContent.includes('超时'));
  assert.match(await page.locator('[data-native-rerun-notice]').innerText(), /未启动/);
  assert.equal(await page.getByLabel('复跑 TC-a').isEnabled(), true);
  assert.equal(await page.locator('[data-native-rerun-preview]').isEnabled(), true);
  assert.equal(await page.locator('[data-native-rerun-review]').isVisible(), false);
  const requests = await page.evaluate(() => window.fixtureRequests);
  assert.equal(requests.filter(request => request.target.endsWith('/native-dsh/reruns')).length, 0);
});

test('an unknown start result keeps the scope locked and does not automatically retry', async t => {
  const page = await mountWorkflow(t, { startOutcome: 'unknown' });
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  await page.locator('[data-native-rerun-review]').waitFor({ state: 'visible' });
  await page.locator('[data-native-rerun-start]').click();
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-progress]').textContent.includes('启动回执待确认'));
  assert.equal(await page.getByLabel('复跑 TC-a').isDisabled(), true);
  assert.equal(await page.locator('[data-native-rerun-version]').first().isDisabled(), true);
  assert.equal(await page.locator('[data-native-rerun-preview]').isDisabled(), true);
  assert.equal(await page.getByRole('button',{name:'核对启动结果'}).isEnabled(), true);
  assert.equal(await page.getByRole('button',{name:'离开页面'}).isEnabled(), true);
  await page.getByRole('button',{name:'核对启动结果'}).click();
  await page.getByText('服务仍在准备，请稍后核对。').waitFor();
  await page.evaluate(()=>{window.receiptStatus='NOT_FOUND';});
  await page.getByRole('button',{name:'核对启动结果'}).click();
  await page.getByRole('button',{name:'按原范围重试'}).click();
  await page.evaluate(()=>{window.receiptStatus='FOUND';});
  await page.getByRole('button',{name:'核对启动结果'}).click();
  await page.getByText('本次复跑已结束',{exact:true}).waitFor();
  const requests=await page.evaluate(()=>window.fixtureRequests);
  const posts=requests.filter(r=>r.target.endsWith('/native-dsh/reruns'));
  assert.equal(posts.length,2);assert.deepEqual(posts[0].body,posts[1].body);
  assert.ok(requests.filter(r=>r.target.includes('/requests/')).every(r=>r.method==='GET' && r.target.endsWith(posts[0].body.request_id)));
});

test('a definite native start rejection releases the selection and can be dismissed',async t=>{
  const page=await mountWorkflow(t,{startOutcome:'reject'});
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  await page.locator('[data-native-rerun-start]').click();
  await page.getByRole('button',{name:'关闭',exact:true}).last().click();
  assert.equal(await page.locator('[data-native-rerun-preview]').isEnabled(),true);
  assert.equal(await page.getByLabel('复跑 TC-a').isEnabled(),true);
});

test('a stalled start reports an unknown outcome, stays locked and is never retried automatically', async t => {
  const page = await mountWorkflow(t, { startOutcome: 'timeout' });
  await page.evaluate(() => {
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = ms => realTimeout(Math.min(ms, 1000));
  });
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  await page.locator('[data-native-rerun-review]').waitFor({ state: 'visible' });
  await page.locator('[data-native-rerun-start]').click();
  assert.equal(await page.getByLabel('复跑 TC-a').isDisabled(), true);
  assert.match(await page.locator('[data-native-rerun-progress]').innerText(), /正在启动|正在创建/);
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-progress]').textContent.includes('超时'));
  assert.match(await page.locator('[data-native-rerun-progress]').innerText(), /待确认|测试记录/);
  assert.equal(await page.getByLabel('复跑 TC-a').isDisabled(), true);
  assert.equal(await page.locator('[data-native-rerun-preview]').isDisabled(), true);
  assert.equal(await page.getByRole('button',{name:'核对启动结果'}).isEnabled(), true);
  assert.equal(await page.getByRole('button',{name:'离开页面'}).isEnabled(), true);
  const requests = await page.evaluate(() => window.fixtureRequests);
  assert.equal(requests.filter(request => request.target.endsWith('/native-dsh/reruns')).length, 1);
});

test('a terminal rerun unlocks the scope while stop-unconfirmed keeps it locked', async t => {
  for (const [taskState, expectedText, locked] of [['COMPLETED', '已结束', false], ['STOP_UNCONFIRMED', '停止未确认', true]]) {
    const page = await mountWorkflow(t, { taskState });
    await page.locator('#pw-native-existing').click();
    await page.locator('[data-native-rerun-preview]').click();
    await page.locator('[data-native-rerun-review]').waitFor({ state: 'visible' });
    await page.locator('[data-native-rerun-start]').click();
    await page.waitForFunction(text => document.querySelector('.native-review-heading .badge')?.textContent.includes(text), expectedText);
    assert.equal(await page.getByLabel('复跑 TC-a').isDisabled(), locked, taskState);
    assert.equal(await page.locator('[data-native-rerun-preview]').isDisabled(), locked, taskState);
    assert.equal(await page.locator('[data-native-rerun-start]').isHidden(), true);
  }
});

test('a programmatically changed scope cannot start using an earlier confirmation', async t => {
  const page = await mountWorkflow(t);
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  await page.locator('[data-native-rerun-review]').waitFor({ state: 'visible' });
  await page.evaluate(() => {
    const checkboxes = document.querySelectorAll('[data-native-rerun-case]');
    checkboxes[0].checked = false;
    checkboxes[1].checked = true;
  });
  await page.locator('[data-native-rerun-start]').click();
  assert.equal(await page.locator('[data-native-rerun-review]').isVisible(), false);
  assert.match(await page.locator('[data-native-rerun-notice]').innerText(), /范围已变化/);
  assert.equal(await page.locator('[data-native-rerun-preview]').isEnabled(), true);
  const requests = await page.evaluate(() => window.fixtureRequests);
  assert.equal(requests.filter(request => request.target.endsWith('/native-dsh/reruns')).length, 0);
});

test('workspace selection changes invalidate an in-flight preflight', async t => {
  const page = await mountWorkflow(t, { holdPreflight: true });
  await page.locator('#pw-case-picker > summary').click();
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  await page.waitForFunction(() => typeof window.releasePreflight === 'function');
  await page.getByLabel('选择 TC-a').uncheck();
  await page.getByLabel('选择 TC-b').check();
  assert.match(await page.locator('[data-native-rerun-notice]').innerText(), /工作台选择已变化/);
  await page.evaluate(() => window.releasePreflight());
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-notice]').textContent.includes('范围已变化'));
  assert.equal(await page.locator('[data-native-rerun-review]').isVisible(), false);
  assert.equal(await page.locator('[data-native-rerun-preview]').isEnabled(), true);
  const requests = await page.evaluate(() => window.fixtureRequests);
  assert.equal(requests.filter(request => request.target.endsWith('/native-dsh/reruns')).length, 0);
});

test('workspace selection changes invalidate a confirmed scope before start', async t => {
  const page = await mountWorkflow(t);
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  const review = page.locator('[data-native-rerun-review]');
  await review.waitFor({ state: 'visible' });
  assert.match(await review.innerText(), /本次范围：TC-a/);
  await page.locator('#pw-case-picker > summary').click();
  await page.getByLabel('选择 TC-a').uncheck();
  await page.getByLabel('选择 TC-b').check();
  assert.equal(await review.isVisible(), false);
  assert.equal(await page.locator('[data-native-rerun-preview]').isEnabled(), true);
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  await review.waitFor({ state: 'visible' });
  assert.match(await review.innerText(), /本次范围：TC-b/);
  const requests = await page.evaluate(() => window.fixtureRequests);
  assert.deepEqual(requests.filter(request => request.target.endsWith('/native-dsh/reruns/preflight')).map(request => request.body.items.map(item => item.case_id)), [['a'], ['b']]);
  assert.equal(requests.filter(request => request.target.endsWith('/native-dsh/reruns')).length, 0);
});

test('running rerun preserves progress and actual scope when workspace selection changes', async t => {
  const page = await mountWorkflow(t, { taskState: 'RUNNING' });
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  const review = page.locator('[data-native-rerun-review]');
  await review.waitFor({ state: 'visible' });
  await page.locator('[data-native-rerun-start]').click();
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-progress]').textContent.includes('正在执行'));
  await page.locator('#pw-case-picker > summary').click();
  await page.getByLabel('选择 TC-a').uncheck();
  await page.getByLabel('选择 TC-b').check();
  assert.equal(await review.isVisible(), true);
  assert.match(await review.innerText(), /本次范围：TC-a/);
  assert.match(await page.locator('[data-native-rerun-progress]').innerText(), /正在执行/);
  assert.match(await page.locator('[data-native-rerun-notice]').innerText(), /本次任务仍使用已确认的范围/);
  assert.equal(await page.getByLabel('复跑 TC-a').isDisabled(), true);
  const requests = await page.evaluate(() => window.fixtureRequests);
  assert.equal(requests.filter(request => request.target.endsWith('/native-dsh/reruns')).length, 1);
});

test('only an observed terminal state synchronizes the latest of repeated workspace changes', async t => {
  const page = await mountWorkflow(t, { taskState: 'RUNNING' });
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  await page.locator('[data-native-rerun-review]').waitFor({ state: 'visible' });
  await page.locator('[data-native-rerun-start]').click();
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-progress]').textContent.includes('正在执行'));
  await page.locator('#pw-case-picker > summary').click();
  await page.getByLabel('选择 TC-a').uncheck();
  await page.getByLabel('选择 TC-b').check();
  await page.getByLabel('选择 TC-a').check();
  await page.getByLabel('选择 TC-b').uncheck();
  await page.getByLabel('选择 TC-b').check();
  await page.getByLabel('选择 TC-a').uncheck();
  assert.equal(await page.getByLabel('复跑 TC-a').isChecked(), true, 'running task still displays its frozen scope');
  assert.equal(await page.getByLabel('复跑 TC-b').isChecked(), false);
  assert.equal(await page.getByLabel('复跑 TC-a').isDisabled(), true);
  await page.evaluate(() => { window.fixtureTaskState = 'COMPLETED'; });
  await page.locator('[data-native-rerun-stop]').click(); // fixture stop triggers a fresh task-status read
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-notice]').textContent.includes('已同步'));
  assert.equal(await page.getByLabel('复跑 TC-a').isChecked(), false);
  assert.equal(await page.getByLabel('复跑 TC-b').isChecked(), true);
  assert.equal(await page.getByLabel('复跑 TC-b').isEnabled(), true);
  assert.match(await page.locator('[data-native-rerun-notice]').innerText(), /重新核对/);
  const calls = (await page.evaluate(() => window.fixtureRequests)).filter(r => r.target.endsWith('/native-dsh/reruns'));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.items.map(item => item.case_id), ['a']);
  await page.locator('[data-native-rerun-preview]').click();
  assert.match(await page.locator('[data-native-rerun-review]').innerText(), /本次范围：TC-b/);
});

for (const state of ['STOP_UNCONFIRMED', 'UNKNOWN_FUTURE_STATE']) test(`${state} cannot sync or unlock changed workspace scope`, async t => {
  const page = await mountWorkflow(t, { taskState: state });
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  await page.locator('[data-native-rerun-review]').waitFor({ state: 'visible' });
  await page.locator('[data-native-rerun-start]').click();
  await page.waitForFunction(() => /停止(?:状态)?尚未确认|结果未知/.test(document.querySelector('[data-native-rerun-progress]').textContent));
  await page.locator('#pw-case-picker > summary').click();
  await page.getByLabel('选择 TC-a').uncheck();
  await page.getByLabel('选择 TC-b').check();
  assert.equal(await page.getByLabel('复跑 TC-a').isChecked(), true);
  assert.equal(await page.getByLabel('复跑 TC-b').isChecked(), false);
  assert.equal(await page.getByLabel('复跑 TC-a').isDisabled(), true);
  assert.equal(await page.locator('[data-native-rerun-preview]').isDisabled(), true);
  assert.doesNotMatch(await page.locator('[data-native-rerun-notice]').innerText(), /已同步/);
});

test('failed progress read cannot synchronize pending selection or unlock the submitted scope', async t => {
  const page = await mountWorkflow(t, { taskState: 'RUNNING' });
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  await page.locator('[data-native-rerun-review]').waitFor({ state: 'visible' });
  await page.locator('[data-native-rerun-start]').click();
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-progress]').textContent.includes('正在执行'));
  await page.locator('#pw-case-picker > summary').click();
  await page.getByLabel('选择 TC-a').uncheck();
  await page.getByLabel('选择 TC-b').check();
  await page.evaluate(() => { window.fixturePollFail = true; });
  await page.locator('[data-native-rerun-stop]').click();
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-progress]').textContent.includes('读取失败'));
  assert.equal(await page.getByLabel('复跑 TC-a').isChecked(), true);
  assert.equal(await page.getByLabel('复跑 TC-b').isChecked(), false);
  assert.equal(await page.getByLabel('复跑 TC-a').isDisabled(), true);
  assert.equal(await page.locator('[data-native-rerun-preview]').isDisabled(), true);
});

test('unconfirmed task creation cannot apply changed workspace scope', async t => {
  const page = await mountWorkflow(t, { startOutcome: 'unknown' });
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  await page.locator('[data-native-rerun-review]').waitFor({ state: 'visible' });
  await page.locator('[data-native-rerun-start]').click();
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-progress]').textContent.includes('启动回执待确认'));
  await page.locator('#pw-case-picker > summary').click();
  await page.getByLabel('选择 TC-a').uncheck();
  await page.getByLabel('选择 TC-b').check();
  assert.equal(await page.getByLabel('复跑 TC-a').isChecked(), true);
  assert.equal(await page.getByLabel('复跑 TC-b').isChecked(), false);
  assert.equal(await page.getByLabel('复跑 TC-a').isDisabled(), true);
  assert.equal(await page.locator('[data-native-rerun-preview]').isDisabled(), true);
  assert.equal((await page.evaluate(() => window.fixtureRequests)).filter(r => r.target.endsWith('/native-dsh/reruns')).length, 1);
});

test('front-end readiness displays both candidates and selected count as selection changes', async t => {
  const page = await mountWorkflow(t);
  await page.evaluate(async () => {
    window.disposeFixture();
    const { renderNativeDsh } = await import('/native-dsh.js');
    window.disposeFixture = await renderNativeDsh({ project: { project_id: 'p', cases: window.fixtureCases },
      query: new URLSearchParams('selected=a'), showPage: html => { document.querySelector('#host').innerHTML = html; } });
  });
  const ready = page.locator('#native-ready');
  assert.match(await ready.innerText(), /候选\s*2\s*条.*勾选\s*1\s*条/);
  assert.match(await page.locator('#native-start').innerText(), /1\s*条/);
  await page.locator('#native-select-none').click();
  assert.match(await ready.innerText(), /候选\s*2\s*条.*勾选\s*0\s*条/);
  assert.equal(await page.locator('#native-start').isDisabled(), true);
  await page.getByLabel('选择 TC-b').check();
  assert.match(await ready.innerText(), /候选\s*2\s*条.*勾选\s*1\s*条/);
});

test('out-of-order running poll cannot overwrite terminal status or a new preflight', async t => {
  const page = await mountWorkflow(t, { reorderPolling: true });
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  const review = page.locator('[data-native-rerun-review]');
  await review.waitFor({ state: 'visible' });
  await page.locator('[data-native-rerun-start]').click();
  await page.waitForFunction(() => typeof window.releaseOldPoll === 'function');
  await page.locator('[data-native-rerun-stop]').click();
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-progress]').textContent.includes('本次复跑已结束'));
  assert.equal(await page.getByLabel('复跑 TC-a').isEnabled(), true);
  await page.getByLabel('复跑 TC-a').uncheck();
  await page.getByLabel('复跑 TC-b').check();
  await page.locator('[data-native-rerun-preview]').click();
  await page.waitForFunction(() => document.querySelector('[data-native-rerun-review]').textContent.includes('本次范围：TC-b'));
  await page.evaluate(async () => { window.releaseOldPoll(); await new Promise(resolve => setTimeout(resolve, 100)); });
  assert.match(await review.innerText(), /本次范围：TC-b/);
  assert.match(await review.innerText(), /可以开始/);
  assert.doesNotMatch(await page.locator('[data-native-rerun-progress]').innerText(), /正在执行|本次复跑已结束/);
  assert.equal(await page.locator('[data-native-rerun-start]').isEnabled(), true);
  const requests = await page.evaluate(() => window.fixtureRequests);
  assert.equal(requests.filter(request => request.target.endsWith('/native-dsh/reruns')).length, 1);
  assert.equal(requests.filter(request => request.target.endsWith('/native-dsh/tasks/mock-task/stop')).length, 1);
});

test('review and submit all runnable project cases with a shared identity and the reviewed scope digest',async t=>{
  const page=await mountWorkflow(t,{selected:['a','b','c']});
  await page.locator('#pw-native-existing').click();
  await page.locator('[data-native-rerun-preview]').click();
  const review=page.locator('[data-native-rerun-review]');
  await review.waitFor({state:'visible'});
  assert.match(await review.innerText(),/已选 2 条，将逐条运行/);
  assert.match(await review.innerText(),/已跳过.*1 条后端用例/);
  await page.locator('[data-native-rerun-start]').click();
  const requests=await page.evaluate(()=>window.fixtureRequests);
  const preflight=requests.find(r=>r.target.endsWith('/reruns/preflight')).body;
  const start=requests.find(r=>r.target.endsWith('/native-dsh/reruns')).body;
  assert.deepEqual(preflight,{scope:'project'});
  assert.equal(start.scope,'project');assert.equal(start.items,undefined);assert.equal(start.selection_sha256,'scope-digest');
  assert.equal(start.environment_identity.environment_id,'ui');
});
