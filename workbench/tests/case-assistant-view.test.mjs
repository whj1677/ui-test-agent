import { workspaceFacade } from './fixtures/workspace-frontend.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { activeAssistantConversation, assistantLocalWordPath, assistantErrorText, assistantFailureReason, assistantMessagesHtml, assistantProgressHtml, assistantResultHtml, assistantResultContext, assistantSourceFilesHtml, assistantSourcePickerHtml, createAssistantPoller, renderCaseAssistant } from '../web-v2/case-assistant.js';
import { errorMessage as requirementsErrorMessage } from '../web-v2/requirements.js';

test('Python document reading errors explain the outcome and next step in both upload views', () => {
  const expected = {
    REQUIREMENT_PYTHON_RUNTIME_MISSING: /组件缺失或无法启动.*管理员/,
    REQUIREMENT_PYTHON_READ_FAILED: /读取失败.*管理员/,
    REQUIREMENT_PYTHON_READ_TIMEOUT: /读取超时.*重试/,
    REQUIREMENT_PYTHON_READ_CANCELLED: /取消.*未导入/,
    REQUIREMENT_PYTHON_OUTPUT_LIMIT: /超过处理上限.*拆分/,
    REQUIREMENT_PYTHON_SEMANTIC_MISMATCH: /一致性检查.*管理员/,
    REQUIREMENT_LOCAL_SELECTION_TIMEOUT: /等待选择.*5 分钟/,
    REQUIREMENT_LOCAL_PYTHON_TIMEOUT: /已选定.*读取超时.*30 秒/,
    REQUIREMENT_LOCAL_STOP_UNCONFIRMED: /正在核实读取窗口是否已关闭/,
  };
  for (const [code, message] of Object.entries(expected)) {
    const error = { code };
    assert.match(assistantErrorText(error), message);
    assert.match(requirementsErrorMessage(error), message);
    assert.equal(assistantErrorText(error), requirementsErrorMessage(error));
  }
});

test('native Python failure messages retain a clear outcome and diagnostic-log next step', () => {
  for (const code of ['REQUIREMENT_LOCAL_PYTHON_READ_FAILED', 'REQUIREMENT_LOCAL_PYTHON_TIMEOUT', 'REQUIREMENT_LOCAL_PERMISSION_DENIED', 'REQUIREMENT_LOCAL_SNAPSHOT_INVALID']) {
    assert.match(assistantErrorText(code), /读取.*失败|超时|未获准|未通过校验/);
    assert.match(assistantErrorText(code), /诊断日志/);
    assert.equal(assistantErrorText(code), requirementsErrorMessage({ code }));
  }
});

test('invalid Excel workbook names and rows have actionable messages in both views', () => {
  for (const [code, text] of [
    ['XLSX_SHEET_NAME_DUPLICATE', /名称相同.*工作表.*修改/],
    ['XLSX_SHEET_NAME_INVALID', /工作表名称无效.*检查/],
    ['XLSX_XML_INVALID', /格式无效.*检查/],
  ]) {
    assert.match(assistantErrorText({code}), text);
    assert.equal(assistantErrorText({code}), requirementsErrorMessage({code}));
  }
});
import { caseAssistantApi } from '../web-v2/case-assistant-api.js';

const goodCase = { case_id: 'c1', external_id: 'UI-01', case_type: 'UI', title: '新增电价', preconditions: '已登录', test_data: '值为 1', steps: [{ order: 1, action: '点击保存', expected: '列表出现新记录' }], checks: { ready: true, issues: [] } };
const tick = () => new Promise(resolve => setImmediate(resolve));

test('failed turn details translate safe process evidence without displaying raw provider or OS messages', () => {
  for (const [process, reason] of [
    [{ provider_error: 'QUOTA' }, /余额.*QUOTA/],
    [{ provider_error: 'AUTH' }, /密钥.*AUTH/],
    [{ provider_error: 'MISSING_CREDENTIAL' }, /密钥.*MISSING_CREDENTIAL/],
    [{ provider_error: 'HTTP_502' }, /服务端.*HTTP_502/],
    [{ provider_error: 'CONTEXT_WINDOW_EXCEEDED' }, /上下文.*CONTEXT_WINDOW_EXCEEDED/],
    [{ provider_error: 'INVALID_REQUEST' }, /拒绝.*INVALID_REQUEST/],
    [{ provider_error: 'RATE_LIMIT' }, /频率.*RATE_LIMIT/],
    [{ provider_error: 'TIMEOUT' }, /超时.*TIMEOUT/],
    [{ spawn_error_code: 'ENOENT' }, /原生 DSH.*ENOENT/],
    [{ startup_error_seen: true, exit_code: 1 }, /启动失败.*退出码 1/],
    [{ turn_end_reason: 'aborted' }, /本轮已中止/],
    [{ provider_error: 'private-provider', spawn_error_code: 'private-os', turn_end_reason: 'private-ending' }, /CASE_ASSISTANT_DSH_FAILED/],
  ]) {
    const turn = { status: 'FAILED', error: 'CASE_ASSISTANT_DSH_FAILED', execution: { process: { ...process, stderr: 'private-stderr' } } };
    assert.match(assistantFailureReason(turn), reason);
    const html = assistantResultHtml(turn);
    assert.match(html, /<details><summary>查看原因/);
    assert.match(html, reason);
    assert.doesNotMatch(html, /private-/);
  }
});

test('JSON format repair progress and exhaustion explain the actual condition', () => {
  const progress = assistantProgressHtml({ status: 'RUNNING', stage: 'REPAIRING_FORMAT', created_at: new Date().toISOString() });
  assert.match(progress, /正在修正数据格式，已暂存用例保留/);
  assert.match(progress, /data-ca-cancel/);
  const message = assistantErrorText('CASE_ASSISTANT_TOOL_JSON_INVALID');
  assert.match(message, /数据格式仍不正确/);
  assert.match(message, /之前已完成的草稿已保留/);
  assert.doesNotMatch(message, /业务规则不足|生成成功/);
});

test('model and source-derived text is escaped in chat, questions, cases, checks and errors', () => {
  const attack = '<img src=x onerror=alert(1)>';
  const chat = assistantMessagesHtml({ messages: [{ id: 'm', role: 'user', text: attack }], turns: [{ user_message_id: 'm', reply: attack, questions: [attack, { message: attack }] }] });
  const result = assistantResultHtml({ id: 't', status: 'FAILED', error: { message: attack }, cases: [{ ...goodCase, title: attack, preconditions: attack, steps: [{ action: attack, expected: attack }], pending_questions: [attack] }], checks: { issues: [{ case_id: attack, message: attack }] } });
  for (const html of [chat, result]) { assert.doesNotMatch(html, /<img|<script/); assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/); }
});

test('download counts use server ready flags and never infer readiness from a complete-looking case', () => {
  const html = assistantResultHtml({ id: 't', status: 'COMPLETED', cases: [goodCase, { ...goodCase, case_id: 'c2', case_type: 'BACKEND', checks: { ready: false } }, { ...goodCase, case_id: 'c3', checks: undefined }] });
  assert.match(html, /可下载草稿 1 条 · 格式待修正 2 条/);
  assert.match(html, /data-ca-export="UI"[^>]*>下载前端 Excel 草稿（1）/);
  assert.match(html, /data-ca-export="BACKEND"[^>]*disabled>下载后端 Excel 草稿（0）/);
  assert.match(html, /仍需在用例库核对业务内容/);
  assert.match(html, /内容待核对/);
  assert.match(html, /格式待修正/);
  assert.doesNotMatch(html, /确认入库|自动导入|审批/);
  assert.match(assistantResultHtml({ id: 't', status: 'FAILED', cases: [goodCase] }), /data-ca-export="UI"[^>]*disabled/);
});

test('draft results group the turn picker, counts, actions and step columns', () => {
  const turnPicker = '<select data-ca-turn><option>第 1 轮</option></select>';
  const html = assistantResultHtml({ id: 't', status: 'COMPLETED', cases: [{ ...goodCase, scenario_type: '主流程', priority: 'P1' }] }, { turnPicker });
  assert.match(html, /class="ca-result-header">.*data-ca-turn.*可下载草稿 1 条/s);
  assert.match(html, /class="ca-transfer-actions">[^]*data-ca-transfer[^]*data-ca-select-ready[^]*?<\/div>\s*<div class="ca-downloads">[^]*data-ca-export/);
  assert.match(html, /<summary><strong>[^<]+<\/strong><span class="ca-case-badges"><span class="badge">主流程<\/span> <span class="badge">P1<\/span><span class="badge">前端<\/span><span class="badge [^"]*">内容待核对<\/span><\/span><\/summary>/);
  assert.match(html, /class="ca-step-number">.*步骤 <\/span>1<\/span>\s*<div><strong>操作步骤<\/strong><p>点击保存<\/p><\/div>\s*<div><strong>预期结果<\/strong><p>列表出现新记录<\/p><\/div>/s);
});

test('content warnings leave format-valid drafts downloadable and keep engineer confirmation explicit', () => {
  const warning = { severity: 'WARNING', message: '请确认零电价规则' };
  const html = assistantResultHtml({ id: 't', status: 'COMPLETED', cases: [
    { ...goodCase, pending_questions: ['零电价是否允许'], checks: { ready: true, content_warning_count: 1, issues: [warning] } },
    { ...goodCase, case_id: 'c2', case_type: 'BACKEND', checks: { ready: true, issues: [warning] } },
  ], checks: { issues: [warning] } });
  assert.match(html, /可下载草稿 2 条 · 含内容提示 2 条/);
  assert.match(html, /data-ca-export="UI"[^>]*>下载前端 Excel 草稿（1）/);
  assert.match(html, /data-ca-export="BACKEND"[^>]*>下载后端 Excel 草稿（1）/);
  assert.doesNotMatch(html, /data-ca-export="(?:UI|BACKEND)"[^>]*disabled|格式待修正/);
  assert.match(html, /待确认、未执行/);
  assert.match(html, /data-ca-transfer[^>]*>转入用例库（0）/);
  assert.match(html, /data-ca-edit="0"/);
  assert.doesNotMatch(html, /请先回答|业务核对通过|已确认/);
  assert.match(assistantErrorText({ code: 'CASE_ASSISTANT_EXPORT_EMPTY' }), /修正格式后再下载/);
  assert.doesNotMatch(assistantErrorText({ code: 'CASE_ASSISTANT_EXPORT_EMPTY' }), /回答|业务/);
});

test('previously used materials remain optional for the next turn', () => {
  const sources = [{ snapshot_id: 'old', file_name: '原需求.docx' }, { snapshot_id: 'new', file_name: '补充.md' }];
  const input = { sources, conversationSourceIds: ['old'], selectedIds: ['new'], files: [{ name: '待上传.png' }] };
  const chips = assistantSourceFilesHtml(input);
  assert.doesNotMatch(chips, /原需求.docx/);
  assert.doesNotMatch(chips, /data-ca-remove-source="old"/);
  assert.match(chips, /data-ca-remove-source="new"/);
  assert.match(chips, /data-ca-remove-file="0"/);
  const picker = assistantSourcePickerHtml(input);
  assert.doesNotMatch(picker, /data-ca-source="old"[^>]*(?:checked|disabled)/);
  assert.match(picker, /data-ca-source="new" checked >/);
  const escaped = assistantSourceFilesHtml({ sources: [{ snapshot_id: 'old', file_name: '<img src=x>' }], selectedIds: ['old'] });
  assert.doesNotMatch(escaped, /<img/);
  assert.match(escaped, /&lt;img src=x&gt;/);
});

test('spreadsheet source gaps are visible and do not expose workbook markup', () => {
  const source = {snapshot_id:'sheet',file_name:'策略.xlsx',extension:'.xlsx',read_status:'PARTIAL',
    issues:[{code:'XLSX_FORMULA_UNEVALUATED'},{code:'XLSX_HIDDEN_ROWS_PRESENT'},{code:'XLSX_IMAGES_UNREAD'}]};
  const html = assistantSourceFilesHtml({sources:[source],selectedIds:['sheet']});
  assert.match(html,/公式未计算/); assert.match(html,/隐藏行未纳入/); assert.match(html,/图片未读取/);
  assert.match(assistantSourcePickerHtml({sources:[source]}),/部分读取/);
  assert.match(assistantErrorText({code:'XLSX_ENCRYPTED_UNSUPPORTED'}),/加密.*权限/);
});

test('ordinary browser keeps Excel pending and offers the program window beside the input',async()=>{
  const root=fakeRoot();let html='';
  const dispose=await renderCaseAssistant({project:{project_id:'xlsx-attachment'},showPage:value=>html=value,root,
    assistantApi:{list:async()=>({capabilities:{available:false},conversations:[]})},requirementsApi:materials});
  const upload=root.nodes.get('[data-ca-upload]');
  await upload.events.change({target:{files:[{name:'需求.xlsx',size:100}],value:'selected'}});
  assert.doesNotMatch(root.nodes.get('[data-ca-files]').innerHTML,/需求\.xlsx/);assert.match(html,/\.xlsx/);
  assert.match(root.nodes.get('[data-ca-local-status]').textContent,/程序工作台窗口/);
  assert.match(root.nodes.get('[data-ca-local-files]').innerHTML,/需求.xlsx/);
  assert.equal(root.nodes.get('[data-ca-open-workbench]').hidden,false);
  await upload.events.change({target:{files:[{name:'旧需求.xls',size:100}],value:'selected'}});
  assert.match(root.nodes.get('[data-ca-local-status]').textContent,/\.xls.*\.xlsx/);dispose();
});

test('repeated check details and image observations start folded without hiding pending counts', () => {
  const html = assistantResultHtml({ id: 't', status: 'COMPLETED', cases: [{ ...goodCase, checks: { ready: false } }],
    checks: { issues: [{ message: '请确认重复规则' }] }, image_observations: [{ observations: [{ description: '<script>visible</script>', location: '顶部' }], uncertainties: ['规则待明确'] }] });
  assert.match(html, /可下载草稿 0 条 · 格式待修正 1 条/);
  assert.match(html, /检查提示（1 项）/);
  assert.match(html, /查看截图读取情况（1 张）/);
  assert.doesNotMatch(html, /class="ca-checks" open|<script>/);
  assert.match(html, /&lt;script&gt;visible&lt;\/script&gt;/);
});

test('old clarification questions are historical while only the latest completed turn asks for current answers', () => {
  const conversation = { turns: [
    { id: 't1', status: 'COMPLETED', user_message_id: 'u1', questions: ['旧问题'] },
    { id: 't2', status: 'RUNNING', user_message_id: 'u2', questions: [] },
  ], messages: [{ id: 'u1', role: 'user', text: '设计' }, { id: 'a1', role: 'assistant', turn_id: 't1', text: '旧回复' }, { id: 'u2', role: 'user', text: '已回答' }] };
  const running = assistantMessagesHtml(conversation);
  assert.match(running, /<details class="ca-history-questions"><summary>第 1 轮当时的待补充问题/);
  assert.doesNotMatch(running, /待核对的业务信息|可在下方补充/);
  conversation.turns[1].status = 'COMPLETED'; conversation.turns[1].questions = ['新问题'];
  const completed = assistantMessagesHtml(conversation);
  assert.equal((completed.match(/待核对的业务信息/g) || []).length, 1);
  assert.match(completed, /也可在 Excel 草稿中修改/);
  assert.match(completed, /新问题/);
});

test('result headings distinguish latest saved round, historical selection and previous results while generating', () => {
  const conversation = { turns: [{ id: 't1', status: 'COMPLETED' }, { id: 't2', status: 'RUNNING' }] };
  assert.deepEqual(assistantResultContext(conversation, 't1'), { heading: '第 1 轮用例（上一轮已完成）', notice: '本轮正在处理，以下为第 1 轮已保存结果。' });
  conversation.turns[1].status = 'COMPLETED';
  assert.deepEqual(assistantResultContext(conversation, 't2'), { heading: '第 2 轮用例', notice: '' });
  assert.deepEqual(assistantResultContext(conversation, 't1'), { heading: '第 1 轮用例（历史结果）', notice: '' });
  const html = assistantResultHtml({ id: 't1', status: 'COMPLETED', cases: [goodCase] }, assistantResultContext(conversation, 't1'));
  assert.match(html, /<h2>第 1 轮用例（历史结果）<\/h2>/);
});

test('running progress is indeterminate, elapsed and stoppable; terminal state has no fake progress', () => {
  const html = assistantProgressHtml({ status: 'RUNNING', stage: 'CHECKING', created_at: '2026-10-10T00:00:00Z' }, Date.parse('2026-10-10T00:01:25Z'));
  assert.match(html, /1 分 25 秒/); assert.match(html, /检查步骤/); assert.match(html, /停止本轮/);
  assert.doesNotMatch(html, /<progress[^>]*value=/);
  assert.equal(assistantProgressHtml({ status: 'COMPLETED' }), '');
});

test('poller never paints an old response after disposal and never starts a model request', async () => {
  let callback, finish, reads = 0, paints = 0;
  const stop = createAssistantPoller({ read: () => { reads++; return new Promise(resolve => { finish = resolve; }); }, apply: () => paints++, onError: assert.fail, setTimer: fn => { callback = fn; return 1; }, clearTimer: () => {} });
  const running = callback(); stop(); finish({ active_turn_id: 't' }); await running;
  assert.equal(reads, 1); assert.equal(paints, 0);
});

test('poller retries only reads after connection errors and stops on terminal result', async () => {
  let callback, reads = 0, errors = 0, paints = 0, schedules = 0;
  const stop = createAssistantPoller({ read: async () => { if (++reads === 1) throw new Error('offline'); return { active_turn_id: null, turns: [{ status: 'COMPLETED' }] }; }, apply: () => paints++, onError: () => errors++, setTimer: fn => { callback = fn; schedules++; return schedules; }, clearTimer: () => {} });
  await callback(); await callback(); stop();
  assert.equal(reads, 2); assert.equal(errors, 1); assert.equal(paints, 1); assert.equal(schedules, 2);
});

function fakeRoot() {
  const nodes = new Map();
  for (const name of ['error', 'text', 'compose-hint', 'files', 'source-list', 'send', 'upload', 'local', 'messages', 'progress', 'results', 'form', 'history', 'local-status', 'local-files', 'retry-local', 'remove-local', 'open-workbench']) {
    nodes.set(`[data-ca-${name}]`, { innerHTML: '', value: '', disabled: false, hidden: false, events: {}, addEventListener(type, fn) { this.events[type] = fn; }, focus() {}, dataset: {} });
  }
  return { nodes, querySelector: selector => nodes.get(selector) || null, querySelectorAll: () => [] };
}
const materials = workspaceFacade();
const emptyConversation = id => ({ id, messages: [], turns: [], source_ids: [], active_turn_id: null });

test('empty assistant renders the composer inside the chat pane and keeps the draft pane hidden', async t => {
  const root = fakeRoot();
  let html;
  t.after(await renderCaseAssistant({ project: { project_id: 'split-pane' }, showPage: value => { html = value; }, root,
    assistantApi: { list: async () => ({ conversations: [] }) }, requirementsApi: materials }));
  assert.match(html, /class="ca-topbar">[^]*?<h1>AI 用例助手<\/h1>[^]*?data-ca-history[^]*?<\/header>/);
  assert.match(html, /class="ca-chat-pane">[^]*?class="ca-feed"[^]*?data-ca-messages[^]*?data-ca-progress[^]*?<form class="ca-composer" data-ca-form>/);
  assert.match(html, /class="ca-composer-box">[^]*?data-ca-files[^]*?data-ca-text[^]*?ca-local-drop[^]*?class="ca-compose-actions">[^]*?class="ca-materials">[^]*?data-ca-source-list[^]*?data-ca-send/);
  assert.match(html, /class="ca-upload-help-toggle">[^]*?<\/form>\s*<\/section>\s*<div class="ca-draft-pane"><section data-ca-results hidden>/);
  assert.equal(root.nodes.get('[data-ca-results]').hidden, true);
});

test('21 selected sources block click and form submission until one is removed', async t => {
  const ids = Array.from({length:21}, (_, i) => 'source-' + i);
  const root = fakeRoot(), requirementsApi = workspaceFacade({selected_source_ids:ids});
  const remove = {dataset:{caRemoveSource:ids[0]}, addEventListener(_, fn) { this.click = fn; }};
  root.querySelectorAll = selector => selector === '[data-ca-remove-source]' ? [remove] : [];
  let creates = 0;
  const dispose = await renderCaseAssistant({project:{project_id:'source-limit'}, showPage(){}, root, requirementsApi,
    assistantApi:{list:async () => ({conversations:[]}), create:async () => { creates++; }}});
  t.after(dispose);
  assert.equal(root.nodes.get('[data-ca-compose-hint]').textContent, '已选 21/20 个来源，请移除 1 个后发送');
  assert.equal(root.nodes.get('[data-ca-send]').disabled, true);
  await root.nodes.get('[data-ca-form]').events.submit({preventDefault(){}});
  assert.equal(creates, 0);
  remove.click();
  assert.equal(root.nodes.get('[data-ca-send]').disabled, false);
  assert.equal(root.nodes.get('[data-ca-compose-hint]').textContent, '');
  assert.match(assistantErrorText('CASE_ASSISTANT_SOURCES_INVALID'), /20/);
});

test('empty send explains what to add without making a model request', async () => {
  const root = fakeRoot();
  const dispose = await renderCaseAssistant({ project: { project_id: 'empty-compose-hint' }, showPage() {}, root,
    assistantApi: { list: async () => ({ conversations: [] }), create: () => assert.fail('empty send must not create a conversation') }, requirementsApi: materials });
  await root.nodes.get('[data-ca-form]').events.submit({ preventDefault() {} });
  assert.match(root.nodes.get('[data-ca-compose-hint]').textContent, /请先输入测试范围或添加资料/);
  const input = root.nodes.get('[data-ca-text]'); input.value = '测试范围'; input.events.input({ target: input });
  assert.equal(root.nodes.get('[data-ca-compose-hint]').textContent, '');
  dispose();
});

test('native Word/Excel selection adds a Python snapshot without a model and preserves the scope',async()=>{
  const root=fakeRoot(),calls=[];let html='';
  const dispose=await renderCaseAssistant({project:{project_id:'native-office-no-model'},showPage:value=>html=value,root,
    assistantApi:{list:async()=>({capabilities:{available:false},conversations:[]}),create:()=>assert.fail('no conversation'),send:()=>assert.fail('no generation')},
    requirementsApi:{...materials,startLocalRead:async(id,metadata)=>{calls.push([id,metadata]);return materials.completed(id,{snapshot_id:'native-source',file_name:'原始.docx',reading_method:'python-local-path',read_status:'PARTIAL'});}}});
  const input=root.nodes.get('[data-ca-text]');input.value='核对重复账号';input.events.input({target:input});
  assert.equal(root.nodes.get('[data-ca-send]').disabled,true);
  await root.nodes.get('[data-ca-local]').events.click();
  assert.equal(calls.length,1); assert.deepEqual(calls[0],['native-office-no-model',{kind:'PRD', epoch:1, request_id: calls[0][1].request_id}]); assert.ok(calls[0][1].request_id);
  assert.match(root.nodes.get('[data-ca-files]').innerHTML,/本机 Python 读取/);assert.equal(input.value,'核对重复账号');
  assert.equal(root.nodes.get('[data-ca-send]').disabled,true);assert.match(html,/data-ca-local/);assert.doesNotMatch(html,/粘贴原件的完整路径/);
  input.value='D:/需求/原始.docx';input.events.input({target:input});
  await root.nodes.get('[data-ca-form]').events.submit({preventDefault(){}});
  assert.equal(calls.length,1);assert.match(root.nodes.get('[data-ca-error]').innerHTML,/本机读取窗口/);dispose();
});

test('standalone Word/Excel paths can be recognized for native-picker guidance',()=>{
  assert.equal(assistantLocalWordPath(' "D:/需求/原始.docx" '),'D:/需求/原始.docx');
  assert.equal(assistantLocalWordPath('D:/需求/原始.xlsx'),'D:/需求/原始.xlsx');
  for(const text of ['请读取 D:/需求/原始.docx','D:/first.docx\nD:/second.docx','https://host/a.docx','D:/secret.txt'])assert.equal(assistantLocalWordPath(text),null);
});

test('pasted and dropped attachments use the same assistant input and preserve text',async()=>{
  const root=fakeRoot();const dispose=await renderCaseAssistant({project:{project_id:'paste-drop-office'},showPage(){},root,
    assistantApi:{list:async()=>({conversations:[]})},requirementsApi:materials});
  const input=root.nodes.get('[data-ca-text]');input.value='保留测试范围';input.events.input({target:input});
  let prevented=0;
  await input.events.paste({clipboardData:{files:[{name:'粘贴.docx'}]},preventDefault(){prevented++;}});
  await root.nodes.get('[data-ca-form]').events.drop({dataTransfer:{files:[{name:'拖入.md'}]},preventDefault(){prevented++;}});
  assert.doesNotMatch(root.nodes.get('[data-ca-files]').innerHTML,/粘贴.docx/);assert.match(root.nodes.get('[data-ca-files]').innerHTML,/拖入.md/);
  assert.equal(input.value,'保留测试范围');assert.equal(prevented,2);dispose();
});

test('chat drop reads Word and Excel sequentially through the original-file bridge without a model',async()=>{
  const root=fakeRoot(), calls=[];
  Object.assign(materials.state('direct-drop-sequence'), { conversation_id:'retained', selected_source_ids:['old-source'] });
  const files=[{name:'原件.docx',size:100},{name:'策略.xlsx',size:200}];
  let active=0,peak=0;
  const dispose=await renderCaseAssistant({project:{project_id:'direct-drop-sequence'},query:new URLSearchParams('conversation=retained'),showPage(){},root,
    assistantApi:{list:async()=>({conversations:[]}),get:async()=>({...emptyConversation('retained'),source_ids:['old-source']}),send:()=>assert.fail('no model from drop'),create:()=>assert.fail('no conversation from drop')},
    requirementsApi:{...materials,listSources:async id=>({sources:[{snapshot_id:'old-source',file_name:'原资料.md'},...(await materials.listSources(id)).sources]}),upload:()=>assert.fail('documents must not use byte upload')},
    localDocuments:{importFile:async(file,metadata)=>{calls.push({file,metadata});peak=Math.max(peak,++active);await tick();active--;return materials.completed(metadata.projectId,{snapshot_id:'direct-'+calls.length,file_name:file.name,reading_method:'python-local-path'});}}});
  const text=root.nodes.get('[data-ca-text]');text.value='保留原测试范围';text.events.input({target:text});
  let prevented=0;
  await root.nodes.get('[data-ca-form]').events.drop({dataTransfer:{files},preventDefault(){prevented++;}});
  assert.equal(prevented,1);assert.equal(peak,1);assert.equal(calls.length,2);
  assert.equal(calls[0].file,files[0]);assert.equal(calls[1].file,files[1]);
  assert.equal(calls[0].metadata.epoch,1); assert.equal(calls[0].metadata.projectId,'direct-drop-sequence'); assert.notEqual(calls[0].metadata.request_id,calls[1].metadata.request_id);
  assert.equal(text.value,'保留原测试范围');
  for(const name of ['原资料.md','原件.docx','策略.xlsx'])assert.ok(root.nodes.get('[data-ca-files]').innerHTML.includes(name));
  assert.match(root.nodes.get('[data-ca-local-status]').textContent,/本次已读取 2 份/);
  assert.equal(root.nodes.get('[data-ca-local-files]').innerHTML,'');dispose();
});

test('a failed original-file drop remains retryable and cannot silently become a byte upload',async()=>{
  const root=fakeRoot(),file={name:'失败原件.docx',size:100};let attempts=0;
  const dispose=await renderCaseAssistant({project:{project_id:'direct-drop-retry'},showPage(){},root,
    assistantApi:{list:async()=>({conversations:[]}),send:()=>assert.fail('failed source must not send'),create:()=>assert.fail('no generation')},
    requirementsApi:{...materials,upload:()=>assert.fail('no encrypted byte upload')},
    localDocuments:{importFile:async next=>{assert.equal(next,file);if(++attempts===1)throw Error('REQUIREMENT_LOCAL_PYTHON_READ_FAILED');return materials.completed('direct-drop-retry',{snapshot_id:'retried-source',file_name:file.name,reading_method:'python-local-path'});}}});
  const text=root.nodes.get('[data-ca-text]');text.value='保留范围';text.events.input({target:text});
  await root.nodes.get('[data-ca-form]').events.drop({dataTransfer:{files:[file]},preventDefault(){}});
  assert.match(root.nodes.get('[data-ca-local-files]').innerHTML,/失败原件.docx.*未读取/s);
  assert.match(root.nodes.get('[data-ca-local-status]').textContent,/本次尚未读取成功，请重试或移除/);
  assert.doesNotMatch(root.nodes.get('[data-ca-local-status]').textContent,/资料已加入当前对话/);
  assert.equal(root.nodes.get('[data-ca-send]').disabled,true);
  await root.nodes.get('[data-ca-form]').events.submit({preventDefault(){}});
  assert.match(root.nodes.get('[data-ca-local-status]').textContent,/先重试或移除/);
  await root.nodes.get('[data-ca-retry-local]').events.click();
  assert.equal(attempts,2);assert.equal(text.value,'保留范围');
  assert.match(root.nodes.get('[data-ca-local-status]').textContent,/本次已读取 1 份.*已读取的资料已加入当前对话/);
  assert.equal(root.nodes.get('[data-ca-local-files]').innerHTML,'');
  assert.match(root.nodes.get('[data-ca-files]').innerHTML,/失败原件.docx/);dispose();
});

test('busy reading and active generation explain rejected drops beside the chat input',async()=>{
  const root=fakeRoot();let finish,calls=0;
  const dispose=await renderCaseAssistant({project:{project_id:'drop-during-read'},showPage(){},root,
    assistantApi:{list:async()=>({conversations:[]})},requirementsApi:materials,
    localDocuments:{importFile:file=>{calls++;return new Promise(resolve=>{finish=()=>resolve(materials.completed('drop-during-read',{snapshot_id:'busy-source',file_name:file.name}));});}}});
  const drop=files=>root.nodes.get('[data-ca-form]').events.drop({dataTransfer:{files},preventDefault(){}});
  const first=drop([{name:'正在读取.docx',size:100}]);
  assert.match(root.nodes.get('[data-ca-local-status]').textContent,/正在读取 1\/1/);
  await drop([{name:'不应加入.xlsx',size:100}]);
  await tick(); assert.equal(calls,1);assert.match(root.nodes.get('[data-ca-local-status]').textContent,/此次拖入未加入队列/);
  await tick(); finish();await first;assert.doesNotMatch(root.nodes.get('[data-ca-files]').innerHTML,/不应加入/);dispose();
  materials.state('drop-during-generation').conversation_id='running';
  const runningRoot=fakeRoot();
  const active=await renderCaseAssistant({project:{project_id:'drop-during-generation'},query:new URLSearchParams('conversation=running'),showPage(){},root:runningRoot,
    assistantApi:{list:async()=>({conversations:[]}),get:async()=>({...emptyConversation('running'),active_turn_id:'turn',turns:[{id:'turn',status:'RUNNING'}]})},requirementsApi:materials,
    localDocuments:{importFile:()=>assert.fail('no read during generation')}});
  await runningRoot.nodes.get('[data-ca-form]').events.drop({dataTransfer:{files:[{name:'稍后.docx',size:100}]},preventDefault(){}});
  assert.match(runningRoot.nodes.get('[data-ca-local-status]').textContent,/当前正在处理.*此次拖入未加入队列/);active();
});

test('plain-browser drop opens the program window once and preserves text and pending files',async()=>{
  const root=fakeRoot(),opens=[];
  const dispose=await renderCaseAssistant({project:{project_id:'drop-open-program'},showPage(){},root,
    assistantApi:{list:async()=>({conversations:[]})},requirementsApi:{...materials,uploadLocal:()=>assert.fail('no native picker fallback')},
    openWorkbench:async options=>{opens.push(options);return {opened:true};}});
  const text=root.nodes.get('[data-ca-text]');text.value='待提交范围';text.events.input({target:text});
  await root.nodes.get('[data-ca-form]').events.drop({dataTransfer:{files:[{name:'待拖原件.xlsx',size:100}]},preventDefault(){}});
  assert.match(root.nodes.get('[data-ca-local-status]').textContent,/请使用程序工作台窗口直接拖入/);
  await root.nodes.get('[data-ca-open-workbench]').events.click();
  assert.deepEqual(opens,[{route:'#/projects/drop-open-program/requirements'}]);
  assert.equal(text.value,'待提交范围');assert.match(root.nodes.get('[data-ca-local-files]').innerHTML,/待拖原件.xlsx/);
  assert.match(root.nodes.get('[data-ca-local-status]').textContent,/当前文本和待处理文件仍保留/);
  root.nodes.get('[data-ca-remove-local]').events.click();
  assert.equal(root.nodes.get('[data-ca-local-files]').innerHTML,'');assert.equal(text.value,'待提交范围');dispose();
});

test('chat document batches and sizes are bounded with visible feedback',async()=>{
  const root=fakeRoot();let reads=0;
  const dispose=await renderCaseAssistant({project:{project_id:'drop-bounds'},showPage(){},root,
    assistantApi:{list:async()=>({conversations:[]})},requirementsApi:materials,
    localDocuments:{importFile:()=>{reads++;assert.fail('invalid input must not reach bridge');}}});
  const drop=files=>root.nodes.get('[data-ca-form]').events.drop({dataTransfer:{files},preventDefault(){}});
  await drop(Array.from({length:11},(_,i)=>({name:`第${i}.docx`,size:100})));
  assert.match(root.nodes.get('[data-ca-local-status]').textContent,/一次最多拖入 10 个文件/);
  assert.equal(root.nodes.get('[data-ca-local-files]').innerHTML,'');
  await drop([{name:'过大.docx',size:10*1024*1024+1}]);
  assert.match(root.nodes.get('[data-ca-local-files]').innerHTML,/过大.docx.*10 MiB/s);assert.equal(reads,0);dispose();
});

test('unavailable model still allows atomic uploads without generating',async()=>{
  const root=fakeRoot();
  const dispose=await renderCaseAssistant({project:{project_id:'model-unavailable-materials'},showPage(){},root,
    assistantApi:{list:async()=>({capabilities:{available:false},conversations:[]}),create:()=>assert.fail('no conversation while disabled'),send:()=>assert.fail('no model request while disabled')},
    requirementsApi:materials});
  const upload=root.nodes.get('[data-ca-upload]'),send=root.nodes.get('[data-ca-send]');
  assert.equal(upload.disabled,false);assert.equal(send.disabled,true);
  assert.match(root.nodes.get('[data-ca-error]').innerHTML,/启用模型工作台\.cmd/);
  await upload.events.change({target:{files:[{name:'需求.md',size:100}],value:'selected'}});
  const files=root.nodes.get('[data-ca-files]').innerHTML;
  assert.match(files,/需求.md/);assert.doesNotMatch(files,/data-ca-remove-file[^>]*disabled/);
  assert.match(root.nodes.get('[data-ca-error]').innerHTML,/启用模型工作台\.cmd/);
  await root.nodes.get('[data-ca-form]').events.submit({preventDefault(){}});
  assert.equal(send.disabled,true);dispose();
});

test('a fresh tab opens the workspace conversation without creating or sending',async()=>{
  const root=fakeRoot(), calls=[];
  materials.state('resume-current').conversation_id='existing-conversation';
  const dispose=await renderCaseAssistant({project:{project_id:'resume-current'},showPage(){},root,
    assistantApi:{list:async()=>({conversations:[]}),get:async(_id, conversation)=>{calls.push(conversation);return emptyConversation(conversation);}},requirementsApi:materials});
  assert.deepEqual(calls,['existing-conversation']); await dispose();
});

test('a creation race preserves draft without resending',async()=>{
  const root=fakeRoot(),destinations=[];
  const running={...emptyConversation('running-conversation'),active_turn_id:'turn-active',turns:[{id:'turn-active',status:'RUNNING',created_at:new Date().toISOString()}]};
  const dispose=await renderCaseAssistant({project:{project_id:'race-resume'},showPage(){},go:path=>destinations.push(path),root,
    assistantApi:{list:async()=>({conversations:[]}),create:async()=>running,send:()=>assert.fail('must not submit into resumed turn')},requirementsApi:materials});
  const input=root.nodes.get('[data-ca-text]');input.value='尚未发送的补充';input.events.input({target:input});
  await root.nodes.get('[data-ca-form]').events.submit({preventDefault(){}});
  assert.deepEqual(destinations,['#/projects/race-resume/requirements?conversation=running-conversation']);
  assert.equal(input.value,'尚未发送的补充');assert.equal(root.nodes.has('[data-ca-new]'),false);dispose();
});

test('sending on the base requirements route paints the new message without navigating', async t => {
  const root = fakeRoot(), destinations = [];
  const requirementsApi = workspaceFacade({ conversation_id: 'current' });
  const assistantApi = {
    list: async () => ({ conversations: [] }),
    get: async () => emptyConversation('current'),
    send: async (_, id, { text }) => ({ ...emptyConversation(id), messages: [{ id: 'm', role: 'user', text }] }),
  };
  t.after(await renderCaseAssistant({ project: { project_id: 'base-send' }, showPage() {}, go: path => destinations.push(path),
    root, assistantApi, requirementsApi }));
  root.querySelector('[data-ca-text]').value = '补充登录场景';
  await root.querySelector('[data-ca-form]').events.submit({ preventDefault() {} });
  assert.deepEqual(destinations, []);
  assert.match(root.querySelector('[data-ca-messages]').innerHTML, /补充登录场景/);
});

test('duplicate submits are blocked, accepted text clears, and newer typed draft survives response', async () => {
  const root = fakeRoot(); let resolveSend, sends = 0;
  const assistantApi = { list: async () => ({ conversations: [] }), create: async () => emptyConversation('conv-typing'), send: async () => { sends++; return new Promise(resolve => { resolveSend = resolve; }); } };
  const dispose = await renderCaseAssistant({ project: { project_id: 'typing-test' }, showPage() {}, root, assistantApi, requirementsApi: materials });
  const input = root.nodes.get('[data-ca-text]'); input.value = '请设计用例'; input.events.input({ target: input });
  const form = root.nodes.get('[data-ca-form]'); const submit = form.events.submit({ preventDefault() {} }); await tick();
  await form.events.submit({ preventDefault() {} }); assert.equal(sends, 1);
  input.value = '还要覆盖权限'; input.events.input({ target: input });
  resolveSend({ ...emptyConversation('conv-typing'), messages: [{ id: 'm1', role: 'user', text: '请设计用例' }] }); await submit;
  assert.equal(input.value, '还要覆盖权限'); dispose();
});

test('a failed send preserves text and reuses its request id; no automatic POST retry', async () => {
  const root = fakeRoot(); const ids = [];
  const assistantApi = { list: async () => ({ conversations: [] }), create: async () => emptyConversation('conv-retry'), get: async () => emptyConversation('conv-retry'), send: async (_p, _c, body) => { ids.push(body.request_id); throw new Error('WORKBENCH_UNREACHABLE'); } };
  const dispose = await renderCaseAssistant({ project: { project_id: 'retry-test' }, showPage() {}, root, assistantApi, requirementsApi: materials });
  const input = root.nodes.get('[data-ca-text]'); input.value = '保留这些资料并设计用例'; input.events.input({ target: input });
  const submit = () => root.nodes.get('[data-ca-form]').events.submit({ preventDefault() {} });
  await submit(); assert.equal(ids.length, 1); assert.equal(input.value, '保留这些资料并设计用例');
  assert.match(root.nodes.get('[data-ca-error]').innerHTML, /暂时无法连接工作台/);
  await submit(); assert.equal(ids[0], ids[1]); dispose();
});

test('refresh restoration loads existing conversation without creating or submitting again', async () => {
  const root = fakeRoot(); const calls = [];
  const dispose = await renderCaseAssistant({ project: { project_id: 'restore-test' }, query: new URLSearchParams('conversation=conv-existing'), showPage() {}, root,
    assistantApi: { list: async () => ({ conversations: [] }), get: async id => { calls.push(id); return { ...emptyConversation('conv-existing'), messages: [{ id: 'm', role: 'user', text: '已提交消息' }] }; }, create: () => assert.fail('must not create'), send: () => assert.fail('must not resend') }, requirementsApi: materials });
  assert.equal(calls.length, 1); assert.match(root.nodes.get('[data-ca-messages]').innerHTML, /已提交消息/); dispose();
});

test('import mapping retains case type and legacy corrections keep their original workflow', async () => {
  const app = await fs.readFile(new URL('../web-v2/app.js', import.meta.url), 'utf8');
  assert.match(app, /case_type: '用例层级'/);
  assert.match(app, /requirements\?view=legacy&design=/);
  assert.match(app, /value\.query\.get\('view'\) !== 'legacy'/);
});

test('API facade keeps project/conversation identity and stable request id without importing cases', async () => {
  const originalFetch = globalThis.fetch, calls = [];
  globalThis.fetch = async (path, options) => { calls.push({ path, options }); return { ok: true, status: 202, json: async () => emptyConversation('conv') }; };
  try {
    const body = { request_id: 'fixed-request-id', text: '补充规则', source_ids: ['source-1'] };
    await caseAssistantApi.send('project/a', 'conv/b', body);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, '/api/case-library/projects/project%2Fa/case-assistant/conversations/conv%2Fb/messages');
    assert.deepEqual(JSON.parse(calls[0].options.body), body);
    assert.equal(calls[0].options.method, 'POST');
    assert.doesNotMatch(calls[0].path, /imports|confirm/);
  } finally { globalThis.fetch = originalFetch; }
});

test('download rejects an HTML fallback instead of saving it as a usable Excel file', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: () => 'text/html' }, blob: () => assert.fail('HTML must not be downloaded as Excel') });
  try { await assert.rejects(caseAssistantApi.export('p', 'c', 't', 'UI'), { code: 'CASE_ASSISTANT_EXPORT_RESPONSE_INVALID' }); }
  finally { globalThis.fetch = originalFetch; }
});
