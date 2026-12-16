import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { api, ApiError, onApiMutation } from '../web-v2/api.js';
import { nativeDshConsole } from '../server/native-dsh/console.mjs';
import { ReportSnapshots, structuredReportSnapshot } from '../server/report-snapshots.mjs';

const source = await readFile(new URL('../web-v2/error-messages.js', import.meta.url));
const {
  describeError, errorCode, errorDetailsHtml, errorNoticeHtml, formatBytes, isErrorCode, renderErrorBox,
} = await import(`data:text/javascript;base64,${source.toString('base64')}`);
const chinese = /[\u4e00-\u9fff]/;

test('all literal server and probe error codes have readable Chinese descriptions', async t => {
  const codes = new Set();
  for (const root of ['../server/', '../../harness-probe/src/']) {
    const directory = new URL(root, import.meta.url);
    for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue;
      const contents = await readFile(join(entry.parentPath, entry.name), 'utf8');
      const pattern = /(?:\b(?:Error|fail)\s*\(\s*|\b(?:error|reason)['"]?\s*:\s*)(['"`])([A-Z][A-Z0-9_]{2,120})\1/g;
      for (const [, , code] of contents.matchAll(pattern)) codes.add(code);
    }
  }
  for (const code of ['PROJECT_TARGET_WORKBENCH_FORBIDDEN', 'NATIVE_DSH_BUSY', 'WORKSPACE_EPOCH_CONFLICT']) {
    assert.ok(codes.has(code), code);
  }
  for (const code of codes) {
    const text = describeError(code);
    assert.match(text, chinese, code);
    assert.ok(!text.includes(code), `${code}: ${text}`);
    assert.ok(!isErrorCode(text), code);
  }
  t.diagnostic(`Checked ${codes.size} distinct server and probe codes`);
});

test('extracts codes from strings, errors and API payloads, and preserves Chinese messages', () => {
  assert.equal(isErrorCode(' HTTP_404 '), true);
  assert.equal(isErrorCode('A'), false);
  assert.equal(isErrorCode('a_code'), false);
  assert.equal(isErrorCode(404), false);
  assert.equal(errorCode(' HTTP_404 '), 'HTTP_404');
  assert.equal(errorCode(Error('WINDOW_BAR_INVALID')), 'WINDOW_BAR_INVALID');
  assert.equal(errorCode({ code: 'explicit-code', error_code: 'SECONDARY_CODE' }), 'explicit-code');
  assert.equal(errorCode({ error_code: 'RAW_CODE', error: '错误' }), 'RAW_CODE');
  assert.equal(errorCode({ error: 'RAW_CODE', message: '错误' }), 'RAW_CODE');
  assert.equal(errorCode({ error: '无效', message: 'RAW_CODE' }), 'RAW_CODE');
  assert.equal(errorCode(Error('network disconnected')), '');
  const humanMessage = ' 资料已更新，请重新打开。 ';
  assert.equal(describeError(humanMessage), humanMessage);
  assert.equal(describeError('操作失败：EACCES <img>'), describeError('EACCES'));
  assert.equal(describeError('导入 JSON 后重试。'), '导入 JSON 后重试。');
  assert.match(describeError(Error('network disconnected')), chinese);
});

test('exact messages provide the next step for common failures', () => {
  assert.equal(describeError('PROJECT_TARGET_WORKBENCH_FORBIDDEN'),
    '测试目标地址不能填写工作台自身地址（127.0.0.1:4322 / localhost:4322），请改填您要测试的业务系统网址。');
  for (const code of ['WORKSPACE_EPOCH_CONFLICT', 'CASE_PROJECT_REVISION_CONFLICT', 'PROJECT_ENVIRONMENT_REVISION_CONFLICT']) {
    assert.match(describeError(code), /其他页面.*刷新.*重试/);
  }
  assert.match(describeError('REQUIREMENT_LOCAL_SELECTION_TIMEOUT'), /选择.*5 分钟.*重新选择/);
  assert.match(describeError('REQUIREMENT_LOCAL_PYTHON_TIMEOUT'), /读取超时.*30 秒.*重试/);
  assert.match(describeError('BACKEND_ENVIRONMENT_AUTH_REQUIRED'), /非生产.*授权.*核对人/);
  assert.match(describeError('NATIVE_DSH_BUSY'), /任务.*等待/);
  assert.match(describeError('EACCES'), /权限.*重试/);
  assert.match(describeError('SAVE_MODEL_STAGE'), /保存模型阶段.*磁盘空间/);
});

test('Native DSH explains turn reasons and only displays a short error identifier', () => {
  const turn = (turn_reason_kind, turn_error_code) => describeError('NATIVE_DSH_TURN_FAILED', {turn_reason_kind, turn_error_code});
  const failed = '模型请求或工具调用异常结束，已保留此前运行记录。';
  assert.equal(turn('error', 'rate_limit-429'), failed + '错误码：rate_limit-429。');
  assert.equal(turn('error', '<img onerror="alert()">'), failed);
  assert.equal(turn('error'), failed);
  assert.equal(turn('max-tokens'), '本轮生成达到模型输出上限，已保留此前运行记录。');
  assert.equal(turn('blocked'), '本轮执行前被运行策略或前置检查拦截，已保留此前运行记录。');
  assert.equal(turn('UNKNOWN'), '原生 DSH 执行轮次异常结束，已保留此前运行记录。');
  assert.equal(describeError('NATIVE_DSH_TURN_FAILED'), turn('UNKNOWN'));
});

test('Native DSH distinguishes case, turn, task and closeout limits', () => {
  assert.equal(describeError('NATIVE_CASE_TIMED_OUT'), '单条用例执行达到 240 秒超时上限。');
  assert.match(describeError('NATIVE_DSH_APPROVAL_TIMEOUT'), /审批超时.*打开 DSH/);
  assert.match(describeError('NATIVE_DSH_SYSTEM_CIRCUIT_OPEN'), /停止派发.*保留.*续跑/);
  assert.equal(describeError('NATIVE_DSH_CASE_TIMEOUT_LIMIT'), '该用例连续 2 次执行超时，已自动止损并跳过继续修复。');
  assert.equal(describeError('NATIVE_DSH_NO_PROGRESS_TIMEOUT'), '原生 DSH 长时间没有执行进展，本轮已停止。');
  assert.equal(describeError('NATIVE_DSH_TASK_DEADLINE_EXCEEDED'), '整个测试任务已达到总时限，已停止并保留已有结果。');
  for (const code of ['NATIVE_DSH_CLOSEOUT_TOOL_LIMIT', 'NATIVE_DSH_CLOSEOUT_STALLED']) {
    assert.equal(describeError(code), '本批用例已执行完毕，但收尾阶段超出限制，已保留此前结果。');
  }
});

test('local reader ownership and disk budget use the latest supplied context', () => {
  const code = 'REQUIREMENT_LOCAL_READER_BUSY';
  const other = '其他项目正在选择或读取本机文档，请先完成或取消另一项目的读取窗口后再试。';
  const same = '当前项目已有本机文档读取窗口处于打开状态，请先完成选择或点击取消。';
  const input = { code, reader_owner: 'THIS_PROJECT', details: { reader_owner: 'OTHER_PROJECT' } };
  assert.equal(describeError({ code, details: input.details }), other);
  assert.equal(describeError(input), same);
  assert.equal(describeError(input, { reader_owner: 'OTHER_PROJECT' }), other);

  const mb = 1024 ** 2;
  const diskBudget = { free_bytes: 320 * mb, required_bytes: 1280 * mb };
  const detailed = '磁盘可用空间不足（当前剩余 320 MB，至少需要 1.25 GB），请清理磁盘空间后重试。';
  const generic = '磁盘可用空间不足，请清理磁盘空间后重试。';
  assert.equal(formatBytes(320 * mb), '320 MB');
  assert.equal(formatBytes(1280 * mb), '1.25 GB');
  assert.equal(describeError('LOW_DISK'), generic);
  assert.equal(describeError('LOW_DISK', { disk_budget: { ...diskBudget, required_bytes: '1280' } }), generic);
  assert.equal(describeError('LOW_DISK', { disk_budget: diskBudget }), detailed);
  assert.equal(describeError({ error: 'LOW_DISK', disk_budget: diskBudget }), detailed);
  assert.equal(describeError({ code: 'LOW_DISK', details: { disk_budget: diskBudget } }), detailed);
  assert.equal(describeError({ error: 'LOW_DISK', disk_budget: { free_bytes: 0 } }, { disk_budget: diskBudget }), detailed);
});

test('unknown codes combine the affected area and fault without exposing the identifier', () => {
  assert.match(describeError('BACKEND_FOO_TIMEOUT'), /^后端测试.*超时.*重试/);
  assert.match(describeError('WINDOW_BAR_INVALID'), /^测试窗口.*无效.*核对/);
  assert.match(describeError('AUTH01_BAZ_CONFLICT'), /^登录验证试跑.*不一致.*刷新/);
  assert.match(describeError('FRONTEND_HANDOFF_FOO_NOT_FOUND'), /^前端资料包.*缺少/);
  assert.match(describeError('UNKNOWN_COMPONENT_ISSUE'), /^本次操作.*重试/);
});

test('technical details and notices escape untrusted text and only show details when requested', () => {
  const script = '<script>alert("x")</script>';
  const input = { code: script, details: { secret: 'private value' } };
  const escaped = '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;';
  assert.equal(errorDetailsHtml('文件读取失败'), '');
  assert.equal(errorDetailsHtml('文件读取失败', { detail: script }),
    `<details class="error-tech-details"><summary>查看技术详情</summary><div class="error-tech-body"><p><code>${escaped}</code></p></div></details>`);
  const details = errorDetailsHtml(input, { summary: script, detail: script });
  assert.equal(details.split(escaped).length - 1, 3);
  assert.doesNotMatch(details, /<script>|private value/);
  const notice = errorNoticeHtml('LOW_DISK', { prefix: script, tone: '" onclick="', includeDetails: false });
  assert.ok(notice.includes(`<div class="notice &quot; onclick=&quot;" role="alert"><p>${escaped}`));
  assert.doesNotMatch(notice, /LOW_DISK|<details|<script>/);
});

test('renderErrorBox preserves escaped details for DOM elements and plain text for mocks', () => {
  const input = { code: '<script>CODE</script>' };
  const detail = '<script>detail</script>';
  const mock = {};
  const dom = {
    nodeType: 1,
    set textContent(_) { assert.fail('textContent would replace the rendered DOM children'); },
  };
  const options = { prefix: '保存失败：', tone: 'danger', detail };
  const plain = renderErrorBox(dom, input, options);
  assert.equal(renderErrorBox(mock, input, options), plain);
  assert.equal(mock.textContent, plain);
  assert.equal(mock.innerHTML, dom.innerHTML);
  assert.match(dom.innerHTML, /^<div class="notice danger"><span class="error-primary-text">保存失败：/);
  assert.match(dom.innerHTML, /&lt;script&gt;CODE&lt;\/script&gt;.*&lt;script&gt;detail&lt;\/script&gt;/);
  assert.doesNotMatch(dom.innerHTML, /<script>/);
  assert.equal(renderErrorBox(mock, 'LOW_DISK', { includeDetails: false }),
    '磁盘可用空间不足，请清理磁盘空间后重试。');
  assert.doesNotMatch(mock.innerHTML, /<details/);
  assert.equal(renderErrorBox(dom, null), '');
  assert.equal(dom.innerHTML, '');
  assert.equal(renderErrorBox(mock, null), '');
  assert.deepEqual(mock, { innerHTML: '', textContent: '' });
  assert.equal(renderErrorBox(null, input), '');
});

test('ApiError keeps raw codes and forwards structured details to its Chinese message', () => {
  const details = {
    reader_owner: 'OTHER_PROJECT', read_id: 'read-1', current_revision: 3, current_epoch: 2,
    blocking_task: { id: 'task-1' }, error_code: 'RAW_SECONDARY',
    disk_budget: { free_bytes: 0, required_bytes: 1280 * 1024 ** 2 },
  };
  const error = new ApiError('LOW_DISK', 409, details);
  assert.equal(error.code, 'LOW_DISK');
  assert.equal(error.status, 409);
  assert.equal(error.details, details);
  for (const [key, value] of Object.entries(details)) assert.equal(error[key], value);
  assert.match(error.message, /当前剩余 0 MB，至少需要 1.25 GB/);
  assert.equal(errorCode(error), 'LOW_DISK');
  assert.match(new ApiError('REQUIREMENT_LOCAL_READER_BUSY', 409, details).message, /^其他项目/);
  assert.equal(new ApiError(undefined, 404).code, 'HTTP_404');
  assert.match(new ApiError(undefined, 404).message, chinese);
});

test('API mutations notify subscribers after successful, rejected and disconnected writes', async t => {
  t.mock.method(globalThis, 'fetch', async path => {
    if (path === '/offline') throw Error('offline');
    if (path === '/rejected') return Response.json({ error: 'LOW_DISK', disk_budget: { free_bytes: 0, required_bytes: 1024 ** 2 } }, { status: 409 });
    return new Response(null, { status: 204 });
  });
  const mutations = [];
  const unsubscribe = onApiMutation(event => mutations.push(event));
  t.after(unsubscribe);
  await api('/get');
  await api('/head', { method: 'HEAD' });
  await api('/ok', { method: 'post' });
  await assert.rejects(api('/rejected', { method: 'PATCH' }), error =>
    error instanceof ApiError && error.code === 'LOW_DISK' && /至少需要 1 MB/.test(error.message));
  await assert.rejects(api('/offline', { method: 'DELETE' }), { code: 'WORKBENCH_UNREACHABLE' });
  unsubscribe();
  await api('/after-unsubscribe', { method: 'PUT' });
  assert.deepEqual(mutations, [
    { path: '/ok', method: 'POST' },
    { path: '/rejected', method: 'PATCH' },
    { path: '/offline', method: 'DELETE' },
  ]);
});

test('structured report retains AIcode report fields and strips inline media without mutating the snapshot', () => {
  const png = 'data:image/png;base64,UE5H';
  const entry = {
    case_id: 'case-internal', external_id: 'TC-001', state: 'INCOMPLETE', result: 'PASSED',
    evidence_status: 'INCOMPLETE', title: '查询项目',
    content: { preconditions: '账号已登录', test_data: '测试项目', steps: [{ action: '打开项目', expected: '可查看详情' }] },
    environment: { environment_id: 'env-test', environment_name: '测试环境' },
    software_version: '1.2', candidate_version: 3,
  };
  const metadata = { file_id: 'screen-1', name: '截图.png', kind: 'image', sha256: 'abc', bytes: 3, included: true };
  const snapshot = {
    schema: 'workbench/report-snapshot-v1', scope: 'project_latest',
    cutoff_at: '2026-12-01T00:00:00Z', created_at: '2026-12-01T01:00:00Z',
    counts: { requested: 3, passed: 0, failed: 1, not_run: 1, incomplete: 1 },
    entries: [
      { ...entry, media: [{ ...metadata, data_url: png }], observation: { [png]: true, artifacts: [png, 'DATA:video/webm;x=y;BASE64,VklE', new Uint8Array([0, 1, 2])] } },
      { case_id: 'TC-002', state: 'FAILED', environment: { name: '测试环境' }, candidate_version: 3 },
      { case_id: 'TC-003', state: 'NOT_RUN', environment: { environment_id: 'env-legacy' } },
    ],
  };
  const result = structuredReportSnapshot(snapshot);
  assert.deepEqual(result, {
    ...snapshot,
    entries: [
      { ...entry, media: [{ ...metadata, included: false }], observation: { artifacts: [null, null, null] } },
      ...snapshot.entries.slice(1),
    ],
  });
  assert.notEqual(result.counts, snapshot.counts);
  assert.notEqual(result.entries[0].content, snapshot.entries[0].content);
  assert.equal(snapshot.entries[0].media[0].data_url, png);
  assert.equal(snapshot.entries[0].media[0].included, true);
  assert.doesNotMatch(JSON.stringify(result), /;base64,/i);
  assert.deepEqual(new ReportSnapshots({}).structuredJson(snapshot), result);
});

test('blocked and partial rerun tasks expose their raw disk error and budget', async () => {
  const projectId = 'project-a';
  const diskBudget = { free_bytes: 0, required_bytes: 1024 ** 2, completed_count: 1, pending_count: 1 };
  const tasks = [
    ...['BLOCKED', 'PARTIAL'].map(status => ({
      id: status, kind: 'FROZEN_SCRIPT_RERUN', status, items: [], error: 'LOW_DISK', disk_budget: diskBudget,
    })),
    { id: 'complete', status: 'COMPLETED', items: [] },
  ];
  const manager = {
    caseStore: { getProject: async () => ({ project_id: projectId, cases: [] }) },
    load: async () => ({ project_id: projectId, tasks }),
    projectResults: async (_projectId, task) => task,
  };
  const console = await nativeDshConsole(manager, projectId);
  for (const task of console.tasks.filter(task => task.task_id !== 'complete')) {
    assert.equal(task.status, task.task_id);
    assert.equal(task.error, 'LOW_DISK');
    assert.deepEqual(task.disk_budget, diskBudget);
  }
  const complete = console.tasks.find(task => task.task_id === 'complete');
  assert.equal(complete.error, null);
  assert.ok(!Object.hasOwn(complete, 'disk_budget'));
});
