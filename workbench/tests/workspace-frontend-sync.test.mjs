import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { fixture } from './fixtures/workspace-backend.mjs';
import { requirementsApi as api } from '../web-v2/requirements-api.js';
import { caseAssistantApi } from '../web-v2/case-assistant-api.js';
import { createWorkspaceSync, getProjectWorkspaceSync, localReadBanner, mountWorkspacePanel } from '../web-v2/workspace-sync.js';
import { renderCaseAssistant, assistantResultHtml } from '../web-v2/case-assistant.js';
import { renderRequirements } from '../web-v2/requirements.js';
import { createWorkbenchServer } from '../server/app.mjs';

class Storage {
  getItem(key) { return this[key] ?? null; }
  setItem(key, value) { this[key] = value; }
  removeItem(key) { delete this[key]; }
}
async function backend(t, options) {
  const f = await fixture(t, options);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (path, opts = {}) => {
    const method = opts.method || 'GET';
    const route = path.slice(('/api/case-library/projects/' + f.id).length);
    const body = opts.headers?.['content-type'] === 'application/octet-stream' ? Buffer.from(opts.body) : JSON.parse(opts.body || '{}');
    const { status, data } = await f.request(method, route, body, opts.headers);
    calls.push({ method, route, status, headers: opts.headers });
    return Response.json(data, { status });
  });
  return { ...f, calls };
}
function dom() {
  const nodes = new Map();
  return { nodes, isConnected: true, querySelectorAll: () => [], addEventListener() {},
    querySelector(selector) {
      if (['[data-ca-edit-form]', '[data-ca-transfer]'].includes(selector)) return null;
      if (!nodes.has(selector)) nodes.set(selector, { dataset: {}, value: '', innerHTML: '', events: {},
        focus() {}, addEventListener(type, fn) { this.events[type] = fn; } });
      return nodes.get(selector);
    } };
}
function deps() { return { api, storage: new Storage(), session: new Storage() }; }

test('VT-0042-03 AI disposal drains the in-flight PATCH before the legacy view opens', async t => {
  const f = await backend(t), root = dom(), gate = Promise.withResolvers(), started = Promise.withResolvers();
  const source = await f.upload();
  const facade = { ...api, patchWorkspaceDraft: async (...args) => { started.resolve(); await gate.promise; return api.patchWorkspaceDraft(...args); } };
  const sync = getProjectWorkspaceSync(f.id, { ...deps(), api: facade });
  const leave = await renderCaseAssistant({ project: { project_id: f.id }, requirementsApi: facade,
    assistantApi: caseAssistantApi, root, showPage() {} });
  const text = root.querySelector('[data-ca-text]');
  text.value = '立即切页'; text.events.input({ target: text });
  sync.change({ selected_source_ids: [source.snapshot_id] }, true);
  await started.promise;
  const old = globalThis.document;
  globalThis.document = { querySelector: () => root };
  t.after(() => { globalThis.document = old; });
  let html;
  const navigation = leave().then(() => renderRequirements({ project: { project_id: f.id }, query: new URLSearchParams('view=legacy'),
    requirementsApi: api, showPage: value => { html = value; } }));
  assert.equal(html, undefined); gate.resolve();
  const dispose = await navigation;
  assert.match(html, /本轮采用的资料 · 1/);
  assert.equal(sync.workspace.assistant.input_text, '立即切页');
  assert.deepEqual((await f.workspace()).selected_source_ids, [source.snapshot_id]);
  assert.equal(f.calls.filter(c => c.status === 409).length, 0);
  await dispose();
});

test('VT-0042-03 immediate reload replays the outbox, and HTTP 202 never refills the sent input', async t => {
  const f = await backend(t, { client: { available: true, generate: async () => ({ reply: 'ok', cases: [], questions: [] }) } });
  const chat = await caseAssistantApi.create(f.id), d = deps();
  const first = createWorkspaceSync(f.id, d);
  await first.open();
  first.change({ assistant: { input_text: '马上刷新' } });
  assert.equal((await f.workspace()).assistant.input_text, '');
  assert.equal(Object.keys(d.storage).length, 1);
  const reload = createWorkspaceSync(f.id, d);
  await reload.open();
  assert.equal(reload.workspace.assistant.input_text, '马上刷新');
  await first.flush(); // A late keepalive is also safe after replay.
  const request_id = crypto.randomUUID();
  reload.change({ assistant: { pending_send: { request_id } } });
  await reload.flush();
  await reload.sendMessage('马上刷新', request_id, () => caseAssistantApi.send(f.id, chat.id, { request_id, text: '马上刷新', source_ids: [] }));
  assert.equal(f.calls.find(c => c.route.endsWith('/messages')).status, 202);
  const again = createWorkspaceSync(f.id, d); await again.open();
  assert.equal(again.workspace.assistant.input_text, ''); assert.equal(again.workspace.assistant.pending_send, null);
  assert.deepEqual(Object.keys(d.storage), []);
});

test('VT-0042-03 two tabs merge independent fields and offer both choices on a text collision', async t => {
  const f = await backend(t), a = createWorkspaceSync(f.id, deps()), b = createWorkspaceSync(f.id, deps());
  await a.open(); await b.open();
  a.change({ assistant: { input_text: 'A' } }); b.change({ legacy: { scope: '范围' } });
  await a.flush(); await b.flush();
  assert.equal(b.workspace.assistant.input_text, 'A'); assert.equal(b.workspace.legacy.scope, '范围');
  for (const keep of [false, true]) {
    await a.refresh(); await b.refresh();
    const mine = '本页' + keep, theirs = '其他标签' + keep;
    b.change({ assistant: { input_text: mine } }); a.change({ assistant: { input_text: theirs } });
    await a.flush(); await b.flush();
    assert.deepEqual(b.conflicts, ['assistant.input_text']); assert.equal(b.workspace.assistant.input_text, mine);
    const root = dom(), panel = mountWorkspacePanel(b, root, {});
    const node = root.querySelector('[data-workspace-panel]');
    assert.match(node.innerHTML, /保留本页修改/); assert.match(node.innerHTML, /采用最新服务端版本/);
    assert.match(node.innerHTML, /class="button small" data-ws-keep="assistant\.input_text"/);
    assert.match(node.innerHTML, /class="button small" data-ws-latest="assistant\.input_text"/);
    await node.events.click({ target: { closest: () => ({ dataset: { [keep ? 'wsKeep' : 'wsLatest']: 'assistant.input_text' } }) } });
    assert.equal((await f.workspace()).assistant.input_text, keep ? mine : theirs); panel.dispose();
  }
});

test('VT-0042-03 stale epoch discards the old outbox and notifies reset without retrying the write', async t => {
  const f = await backend(t), d = deps(), a = createWorkspaceSync(f.id, d), b = createWorkspaceSync(f.id, deps());
  await a.open(); await b.open(); a.change({ legacy: { scope: '旧输入' } });
  await b.reset(); await a.flush();
  assert.match(a.notice, /工作台已重置/); assert.equal(a.workspace.epoch, 2);
  assert.equal((await f.workspace()).legacy.scope, ''); assert.deepEqual(Object.keys(d.storage), []);
  assert.equal(f.calls.filter(c => c.method === 'PATCH').length, 1);
});

for (const status of [409, 503]) test('VT-0042-03 opening a busy workspace renders the GET projection read-only (' + status + ')', async t => {
  const f = await backend(t);
  f.nativeDshManager.active = true;
  const facade = status === 503 ? { ...api, openWorkspace: async () => { throw Object.assign(Error('offline'), { status }); } } : api;
  const root = dom(); let html;
  const dispose = await renderCaseAssistant({ project: { project_id: f.id }, root, requirementsApi: facade,
    showPage: value => { html = value; } });
  assert.equal(f.calls[0].route, '/workspace');
  assert.match(html, /AI 用例助手/); assert.equal(root.querySelector('[data-ca-text]').readOnly, true);
  assert.match(root.querySelector('[data-workspace-panel]').innerHTML, /暂时只读/);
  assert.equal(root.querySelector('[data-ca-upload]').disabled, true); await dispose();
});

test('VT-0042-03 atomic upload headers really attach and structured HTTP conflicts survive decoding', async t => {
  const f = await backend(t); await api.openWorkspace(f.id);
  const request_id = crypto.randomUUID();
  const source = await api.upload(f.id, { kind: 'PRD', body: 'source', fileName: '需求.md', attach_to_workspace: true, epoch: 1, request_id });
  assert.deepEqual((await f.workspace()).selected_source_ids, [source.snapshot_id]);
  const { headers, status } = f.calls.at(-1);
  assert.equal(status, 201); assert.equal(headers['x-workspace-attach'], '1');
  assert.equal(headers['x-workspace-request-id'], request_id); assert.equal(headers['x-workspace-epoch'], '1');
  await assert.rejects(api.patchWorkspaceDraft(f.id, { epoch: 0, expected_revision: 1, changes: {} }),
    { code: 'WORKSPACE_EPOCH_CONFLICT', current_epoch: 1, status: 409 });
});

test('VT-0042-03 picker phases, cancel ownership, escaped filename and retry', () => {
  const banner = (phase, reader_owner = 'THIS_PROJECT') => localReadBanner({ reader_owner, read: { phase, file_name: '<原件>', error: 'READ_ERROR' } });
  assert.match(banner('WAITING_SELECTION'), /正在等待本机选择 Word\/Excel.*取消本次读取/);
  assert.match(banner('READING'), /正在读取并校验文档原件.*取消本次读取/);
  assert.match(banner('CANCELLING'), /正在取消并关闭原生选择窗口….*disabled/);
  assert.match(banner('WAITING_SELECTION'), /桌面或任务栏.*测试 Agent · 读取本机文档/);
  assert.match(banner('STOP_UNCONFIRMED'), /正在核实读取窗口是否已关闭/);
  assert.doesNotMatch(banner('STOP_UNCONFIRMED'), /data-ws-cancel/);
  assert.match(banner('COMPLETED'), /&lt;原件&gt; 已自动加入本项目已选资料/);
  for (const phase of ['FAILED', 'INTERRUPTED']) assert.match(banner(phase), /处理失败.*重新选择/);
  for (const [owner, label] of [['OTHER_PROJECT','另一项目'], ['CASE_IMPORT','用例导入']]) {
    assert.match(banner('READING', owner), new RegExp(label)); assert.doesNotMatch(banner('READING', owner), /button/);
  }
});

test('VT-0042-03 legacy migration is project/conversation scoped, and pagehide uses bounded keepalive', async t => {
  const f = await backend(t), d = deps(), calls = [];
  const chat = await caseAssistantApi.create(f.id);
  d.session.setItem('case-assistant-draft:' + f.id + ':' + chat.id, JSON.stringify({ text: '旧输入' }));
  d.session.setItem('case-assistant-draft:another:new', 'untouched');
  const sync = createWorkspaceSync(f.id, { ...d, fetcher: async (...args) => { calls.push(args); } });
  await sync.open();
  assert.equal(sync.workspace.assistant.input_text, '旧输入'); assert.equal(d.session.getItem('case-assistant-draft:another:new'), 'untouched');
  assert.equal(d.session.getItem('case-assistant-draft:' + f.id + ':' + chat.id), null);
  sync.change({ legacy: { scope: '小改动' } }); sync.pagehide();
  assert.equal(calls[0][1].keepalive, true); assert.equal(calls[0][1].method, 'PATCH');
  await sync.flush();
  sync.change({ legacy: { scope: '改'.repeat(22000) } }); sync.pagehide(); assert.equal(calls.length, 1); await sync.flush();
});

test('VT-0042-03 route cleanup, failure details and real static module delivery', async () => {
  const read = name => fs.readFile(new URL('../web-v2/' + name, import.meta.url), 'utf8');
  const [assistant, legacy, app] = await Promise.all(['case-assistant.js','requirements.js','app.js'].map(read));
  assert.doesNotMatch(assistant, /data-ca-new|\?new=|query\.has\('new'\)/);
  assert.match(legacy.slice(legacy.indexOf('await requirementsApi.createBindingRevision')), /requirements\?view=legacy&design=/);
  assert.match(app, /installProjectPage\(ui.renderRequirements/);
  assert.match(assistantResultHtml({ status: 'FAILED', error: 'CASE_ASSISTANT_DSH_FAILED', execution: { process: { provider_error: 'QUOTA' } } }),
    /查看原因[\s\S]*模型账户余额或配额不足/);
  const req = Object.assign(Readable.from([]), { method: 'GET', url: '/workspace/workspace-sync.js', headers: { host: '127.0.0.1:4322' } });
  const response = new EventEmitter();
  let status;
  response.writeHead = value => { status = value; };
  const delivered = new Promise(resolve => { response.end = data => { response.emit('finish'); resolve(String(data)); }; });
  createWorkbenchServer().emit('request', req, response);
  assert.equal(await delivered, await read('workspace-sync.js')); assert.equal(status, 200);
});


test('shared picker polls until attachment, cancels only the owned read, and disposes before another poll', async t => {
  const f = await backend(t), sync = createWorkspaceSync(f.id, deps()), root = dom();
  await sync.open();
  let phase = 'WAITING_SELECTION', polls = 0, completions = 0, cancelBody;
  const read = () => ({ read: { read_id: 'owned', epoch: 1, phase, file_name: '材料.docx' }, reader_owner: phase === 'COMPLETED' ? null : 'THIS_PROJECT' });
  t.mock.method(sync.api, 'startLocalRead', async () => { phase = 'WAITING_SELECTION'; return read(); });
  t.mock.method(sync.api, 'getCurrentLocalRead', async () => { polls++; return read(); });
  t.mock.method(sync.api, 'cancelLocalRead', async (...args) => { cancelBody = args; phase = 'CANCELLED'; return { status: 200, read: read().read }; });
  const done = Promise.withResolvers();
  const panel = mountWorkspacePanel(sync, root, { onCompleted: () => { completions++; done.resolve(); } });
  t.after(() => panel.dispose());
  const node = root.querySelector('[data-workspace-panel]');
  await panel.start({ kind: 'PRD' });
  assert.match(node.innerHTML, /data-ws-reset disabled/);
  await node.events.click({ target: { closest: () => ({ dataset: { wsCancel: '' } }) } });
  assert.deepEqual(cancelBody, [f.id, 'owned', { epoch: 1 }]);
  assert.match(node.innerHTML, /已取消本次读取/);
  await panel.start({ kind: 'PRD' });
  const source = await f.upload();
  await f.patch({ selected_source_ids: [source.snapshot_id] });
  phase = 'COMPLETED';
  await done.promise;
  assert.deepEqual(sync.workspace.selected_source_ids, [source.snapshot_id]);
  assert.equal(completions, 1);
  await panel.start({ kind: 'PRD' });
  panel.dispose(); const stopped = polls;
  await new Promise(resolve => setTimeout(resolve, 850)); assert.equal(polls, stopped);
});

test('reset requires both clicks and clears drafts from both views while keeping project sources', async t => {
  const f = await backend(t), root = dom(), sync = createWorkspaceSync(f.id, deps());
  await sync.open();
  const source = await f.upload();
  sync.change({ selected_source_ids: [source.snapshot_id], assistant: { input_text: '清理' }, legacy: { scope: '旧范围' } });
  await sync.flush();
  let blockingTask = 'generation-1';
  const panel = mountWorkspacePanel(sync, root, {
    blocker: () => blockingTask,
    taskAction: () => ({ label: '查看任务' }),
  });
  const node = root.querySelector('[data-workspace-panel]');
  assert.match(node.innerHTML, /class="workspace-task-label" title="generation-1">进行中的任务：generation-1/);
  assert.match(node.innerHTML, /class="button small" data-ws-task>查看任务/);
  blockingTask = '';
  panel.paint();
  const click = key => node.events.click({ target: { closest: () => ({ dataset: { [key]: '' } }) } });
  await click('wsReset');
  assert.match(node.innerHTML, /class="workspace-reset-confirmation"><p>[^<]+<\/p><button type="button" class="button small danger" data-ws-confirm/);
  assert.match(node.innerHTML, /class="button small" data-ws-back/);
  assert.match(node.innerHTML, /两个视图.*历史对话与设计/); assert.equal((await f.workspace()).epoch, 1);
  await click('wsConfirm');
  const ws = await f.workspace();
  assert.equal(ws.epoch, 2); assert.equal(ws.assistant.input_text, ''); assert.equal(ws.legacy.scope, '');
  assert.deepEqual(ws.selected_source_ids, []); assert.equal((await api.listSources(f.id)).sources[0].snapshot_id, source.snapshot_id);
  panel.dispose();
});

for (const failure of ['refresh', 'onCompleted']) {
  test('dropped file settles once when ' + failure + ' fails after completion', {timeout:5000}, async t => {
    const f = await backend(t), sync = createWorkspaceSync(f.id, deps()), root = dom();
    await sync.open();
    let polls = 0, callbacks = 0;
    const state = phase => ({read:{epoch:1, read_id:'dropped', phase}, reader_owner:'THIS_PROJECT'});
    t.mock.method(sync.api, 'getCurrentLocalRead', async () => { polls++; return state('COMPLETED'); });
    t.mock.method(sync, 'refresh', async () => { if (failure === 'refresh') throw Error('offline'); });
    const panel = mountWorkspacePanel(sync, root, {onCompleted() { callbacks++; throw Error('list unavailable'); }});
    t.after(() => panel.dispose());
    const result = await panel.start({}, async () => state('STOP_UNCONFIRMED'));
    assert.equal(result.phase, 'COMPLETED');
    assert.equal(polls, 1);
    assert.equal(callbacks, failure === 'refresh' ? 0 : 1);
    assert.match(root.querySelector('[data-workspace-panel]').innerHTML, /文档已读取.*刷新页面重试/);
  });
}

test('historical assistant and design deep links remain readable while a restored batch makes no model request', async t => {
  const f = await backend(t), source = await f.upload();
  const chat = await caseAssistantApi.create(f.id);
  const design = await api.createDesign(f.id, { sourceIds: [source.snapshot_id], scope: { mode: 'ALL', description: '' } });
  await api.resetWorkspace(f.id, { ...await f.version(), confirm: true });
  await f.patch({ legacy: { batch_plan: { confirmed: true, items: [{ designId: design.design_id, status: 'PREPARED', scope: '测试' }] } } });
  const project = { project_id: f.id }, root = dom();
  const old = globalThis.document;
  globalThis.document = { querySelector: () => root }; t.after(() => { globalThis.document = old; });
  let html;
  const showPage = value => { html = value; };
  const assistant = await renderCaseAssistant({ project, query: new URLSearchParams({ conversation: chat.id }), root, showPage });
  assert.match(html, /历史对话.*返回当前工作台/); assert.equal(root.querySelector('[data-ca-text]').readOnly, true); await assistant();
  const legacy = await renderRequirements({ project, query: new URLSearchParams({ view: 'legacy', design: design.design_id }),
    requirementsApi: api, showPage });
  assert.match(html, /历史设计.*返回当前工作台/); await legacy();
  const current = await renderRequirements({ project, query: new URLSearchParams('view=legacy'), requirementsApi: api, showPage });
  assert.doesNotMatch(html, /历史设计 · 只读/); assert.match(html, /继续已确认的串行计划/); await current();
  assert.equal(f.calls.filter(c => c.method === 'POST' && /\/(generate|messages)$/.test(c.route)).length, 0);
});


test('legacy batch creation checkpoints both active design ids; returning to the plan never dispatches again', async t => {
  const f = await backend(t, { modelClient: { generate: ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true });
  }) } });
  const source = await f.upload();
  await f.patch({ selected_source_ids: [source.snapshot_id], legacy: { batch_plan: { confirmed: false,
    sourceIds: [source.snapshot_id], qualityMode: 'STANDARD', allowModelText: true, allowModelImages: false,
    items: ['登录', '退出'].map(scope => ({ scope, status: 'PLANNED' })) } } });
  const old = globalThis.document;
  let root, draws = 0, notifyDraw, failures = [];
  globalThis.document = { querySelector: () => root }; t.after(() => { globalThis.document = old; });
  const options = { project: { project_id: f.id }, query: new URLSearchParams('view=legacy'), requirementsApi: api,
    toast: (message, kind) => { if (kind === 'error') failures.push(message); },
    showPage() {
      if (root) root.isConnected = false;
      root = dom(); root.events = {}; root.addEventListener = (type, fn) => { root.events[type] = fn; };
      draws++; notifyDraw?.();
    } };
  const leave = await renderRequirements(options);
  assert.equal(draws, 2, 'loading shell followed by interactive workspace');
  const submitted = Promise.withResolvers(); notifyDraw = submitted.resolve;
  root.events.click({ target: { closest: () => ({ dataset: { reqStartPlan: '' } }) } });
  const timeout = setTimeout(() => submitted.reject(Error('Batch did not start: ' + failures.join(', '))), 6000);
  try { await submitted.promise; } finally { clearTimeout(timeout); }
  assert.equal(draws, 3, 'one redraw after submission'); assert.deepEqual(failures, []);
  const workspace = await f.workspace();
  assert.equal(workspace.active_design_ids.length, 2);
  assert.ok(workspace.legacy.batch_plan.currentTaskId);
  assert.ok(workspace.legacy.batch_plan.items.every(item => workspace.active_design_ids.includes(item.designId)));
  await leave();
  const revisit = await renderRequirements(options);
  assert.equal(f.calls.filter(c => c.route.endsWith('/generate')).length, 1);
  await revisit();
});


test('a failed GET after 202 keeps the acceptance and the newer input typed during submission', async t => {
  const f = await backend(t, { client: { available: true, generate: async () => ({ reply: 'ok', cases: [], questions: [] }) } });
  const chat = await caseAssistantApi.create(f.id), d = deps(), entered = Promise.withResolvers(), release = Promise.withResolvers();
  let offline = false;
  const facade = { ...api, getWorkspace: id => {
    if (offline) throw Error('WORKBENCH_UNREACHABLE');
    return api.getWorkspace(id);
  } };
  const sync = createWorkspaceSync(f.id, { ...d, api: facade }); await sync.open();
  const text = '已提交', request_id = crypto.randomUUID();
  sync.change({ assistant: { input_text: text, pending_send: { request_id } } });
  const sent = sync.sendMessage(text, request_id, async () => {
    entered.resolve(); await release.promise;
    const result = await caseAssistantApi.send(f.id, chat.id, { request_id, text, source_ids: [] });
    offline = true; return result;
  });
  await entered.promise; sync.change({ assistant: { input_text: '下一轮补充' } }); release.resolve();
  assert.equal((await sent).id, chat.id);
  assert.equal(sync.workspace.assistant.input_text, '下一轮补充'); assert.equal(sync.workspace.assistant.pending_send, null);
  offline = false;
  const fresh = createWorkspaceSync(f.id, { ...d, session: new Storage() }); await fresh.open();
  assert.equal(fresh.workspace.assistant.input_text, '下一轮补充'); assert.deepEqual(fresh.conflicts, []);
  assert.deepEqual(Object.keys(d.storage), []); await sync.flush();
});

