import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { renderReport } from '../server/report-snapshots.mjs';

function entry(id, overrides = {}) {
  return { case_id: `case-${id}`, external_id: `UI-${id}`, title: `用例 ${id}`, case_version: 1,
    case_type: 'UI', state: 'PASSED', result: 'PASSED', evidence_status: 'COMPLETE',
    content: { steps: [{ order: 1, action: '读取结果', expected: '返回原始值' }] },
    steps: [{ order: 1, status: 'PASSED', actual: '已读取' }], media: [], ...overrides };
}
function snapshot(entries, overrides = {}) {
  return { project: { project_id: 'project-report-layout', name: '报告排版回归' },
    report_id: 'report-layout-fixture', scope: 'project_latest', group_key: 'all',
    created_at: '2026-10-09T00:00:00.000Z', entries,
    counts: { requested: entries.length, executed: 0, passed: 0, failed: 0, not_run: 0 }, ...overrides };
}
function section(html, id) {
  const value = html.match(new RegExp(String.raw`<section[^>]* id="${id}"[^>]*>([\s\S]*?)</section>`));
  assert.ok(value, `section ${id} is present`);
  return value[1];
}
function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

test('multi-megabyte embedded video renders without exhausting the regexp stack',()=>{
  const dataUrl='data:video/webm;base64,'+Buffer.alloc(4*1024*1024,42).toString('base64');
  const html=renderReport(snapshot([entry('large-video',{media:[{kind:'video',name:'recording.webm',included:true,data_url:dataUrl} ]})]));
  assert.ok(html.includes(`src="${dataUrl}"`));
  assert.ok(!renderReport(snapshot([entry('bad-padding',{media:[{kind:'video',name:'bad.webm',included:true,data_url:'data:video/webm;base64,AA=A'}]})])).includes('<video'));
});

test('native report shows frozen environment name and address without presenting a task-only configuration as a run', () => {
  const html = renderReport(snapshot([
    entry('ran', { run_id: 'run-frozen', environment: {name:'测试环境',base_url:'http://127.0.0.1:4330/protected'} }),
    entry('not-run', { run_id: null, state:'NOT_RUN', result:'NOT_RUN', environment: {environment_id:'env-only'} }),
  ], {scope:'native_task'}));
  assert.match(html, /本次运行环境：测试环境 · 地址：http:\/\/127\.0\.0\.1:4330\/protected/);
  assert.match(html, /任务配置环境（未取得正式运行）：环境未记录 · 地址：未记录/);
});

test('a never-executed project item must not imply that a task or a test environment existed',()=>{
  const html=renderReport(snapshot([entry('never',{run_id:null,state:'NOT_RUN',result:'NOT_RUN',environment:null})],{scope:'project_latest'}));
  const card=html.match(/<details id="case-0"[\s\S]*?<\/article>/)?.[0]||'';
  assert.ok(card);assert.doesNotMatch(card,/任务配置环境/);
  assert.match(card,/未记录|未执行|未取得/);
});

test('unclassified latest attempt exposes recorded original status but never upgrades the incomplete outcome',()=>{
  const html=renderReport(snapshot([entry('damaged',{run_id:null,source_run_id:'run-damaged',source_run_status:'PASSED',state:'INCOMPLETE',result:'INCOMPLETE',evidence_status:'INCOMPLETE',steps:[],reason:'NATIVE_RUN_CLASSIFICATION_UNAVAILABLE'})],{scope:'native_task',counts:{requested:1,executed:0,passed:0,failed:0,not_run:0,incomplete:1}}));
  const card=html.match(/<details id="case-0"[\s\S]*?<\/article>/)?.[0]||'';
  const plain=card.replace(/<[^>]+>/g,' ');
  assert.match(card,/不完整/);assert.match(plain,/(?:记录|来源|原始)[^\n。]{0,30}(?:原始|记录|状态)[^\n。]{0,30}通过/);
  assert.match(plain,/(?:用途|身份|分类|归属)[^。\n]{0,30}(?:无法|未能|尚未|未)(?:核验|确认|分类|归类)|(?:无法|未能|尚未|未)(?:核验|确认|分类|归类)[^。\n]{0,30}(?:用途|身份|分类|归属)|(?:缺少|不足|无法|不能)[^。\n]{0,30}(?:确认|核验)[^。\n]{0,10}(?:是否正式|用途)/);
  assert.doesNotMatch(plain,/原始执行：\s*不完整/,'the synthesized incomplete result is not the source status');
  assert.doesNotMatch(card,/当前结果：\s*<strong>通过/);
});

test('unclassified attempt without source status does not invent an original execution outcome',()=>{
  const item=entry('unknown-source',{run_id:null,source_run_id:'run-missing-status',state:'INCOMPLETE',result:'INCOMPLETE',evidence_status:'INCOMPLETE',steps:[],reason:'NATIVE_RUN_CLASSIFICATION_UNAVAILABLE'});
  const html=renderReport(snapshot([item],{scope:'native_task',counts:{requested:1,executed:0,passed:0,failed:0,not_run:0,incomplete:1}}));
  const card=html.match(/<details id="case-0"[\s\S]*?<\/article>/)?.[0]||'';
  assert.ok(card);const plain=card.replace(/<[^>]+>/g,' ');
  assert.match(plain,/当前结果：\s*不完整/);
  assert.doesNotMatch(plain,/(?:原始执行|(?:记录|来源|原始)[^。\n]{0,20}状态)\s*：\s*(?:不完整|通过|失败|未执行)/,'no source outcome is available to display');
});

test('an incomplete formal source is not described as having unverified purpose',()=>{
  const item=entry('formal-incomplete',{run_id:null,source_run_id:'formal-source',state:'INCOMPLETE',result:'INCOMPLETE',evidence_status:'INCOMPLETE',steps:[],reason:'NATIVE_FORMAL_RUN_UNAVAILABLE'});
  const html=renderReport(snapshot([item],{scope:'native_task',counts:{requested:1,executed:0,passed:0,failed:0,not_run:0,incomplete:1}}));
  const card=html.match(/<details id="case-0"[\s\S]*?<\/article>/)?.[0]||'';
  const plain=card.replace(/<[^>]+>/g,' ');
  assert.ok(card);assert.match(plain,/当前结果：\s*不完整/);
  assert.doesNotMatch(html,/用途无法核验|(?:用途|分类|身份)[^。\n]{0,15}(?:无法|未能|尚未)(?:核验|确认)/);
});

test('a verifiable incomplete formal run is not described as having unverified purpose',()=>{
  const item=entry('formal-verifiable',{run_id:'formal-source',source_run_id:'formal-source',state:'INCOMPLETE',result:'INCOMPLETE',evidence_status:'COMPLETE',steps:[],reason:null});
  const html=renderReport(snapshot([item],{scope:'native_task',counts:{requested:1,executed:0,passed:0,failed:0,not_run:0,incomplete:1}}));
  const card=html.match(/<details id="case-0"[\s\S]*?<\/article>/)?.[0]||'';
  assert.ok(card);assert.match(card,/当前结果：\s*<strong>不完整/);
  assert.doesNotMatch(html,/用途无法核验|来源证据不可用/);
});

test('unclassified source remains unverified when missing content overrides the reason',()=>{
  const item=entry('unclassified-content',{run_id:null,source_run_id:'unknown-source',source_run_status:null,state:'INCOMPLETE',result:'INCOMPLETE',evidence_status:'INCOMPLETE',steps:[],reason:'NATIVE_TASK_CONTENT_UNAVAILABLE'});
  const html=renderReport(snapshot([item],{scope:'native_task',counts:{requested:1,executed:0,passed:0,failed:0,not_run:0,incomplete:1}}));
  const card=html.match(/<details id="case-0"[\s\S]*?<\/article>/)?.[0]||'';
  const plain=card.replace(/<[^>]+>/g,' ');
  assert.ok(card);assert.match(plain,/用途无法核验/);
  assert.doesNotMatch(plain,/原始执行：\s*不完整|当前结果：\s*通过/);
});

test('report explains where content review can be done and does not claim unrecorded human review is approval',()=>{
  const html=renderReport(snapshot([entry('review',{review:{requirements_status:'PENDING'}})]));
  assert.match(html,/正文确认/);assert.match(html,/要求核对/);assert.match(html,/人工首审/);
  assert.match(html,/用例[^。]{0,60}(正文|内容)|(正文|内容)[^。]{0,60}用例/);
  assert.match(html,/人工首审[^。]{0,60}(?:未登记|不可|暂无|尚未|核对|状态|线下)/);
  assert.doesNotMatch(html,/人工首审未登记[^。]{0,20}(?:视为|等于)通过/);
});

test('cover does not assert that human review is unregistered for every report',()=>{
  for(const qualification of ['LIMITED_TECHNICAL_TRIAL_NOT_APPROVED',undefined]){
    const html=renderReport(snapshot([entry('review-scope',{qualification})]));
    const cover=html.match(/<header class="cover">[\s\S]*?<\/header>/)?.[0]||'';
    assert.ok(cover);assert.match(cover,/人工首审/);
    assert.doesNotMatch(cover,/人工首审(?:当前|目前|一律)?未登记/,'the cover cannot infer review status across report types');
  }
});

test('passed page observations are readable without repeated JSON and retain actual values',()=>{
  const rows=[{code:'ARCH-B',name:'Beta'}];
  const html=renderReport(snapshot([entry('data',{steps:[{order:1,status:'PASSED',assertions:[{status:'PASSED',matcher_name:'toEqual',value_source:'PLAYWRIGHT_MATCHER_RESULT',actual:rows,assertion_expected:rows,expected_present:true}]}]})]));
  const table=html.match(/<table class="steps">[\s\S]*?<\/table>/)?.[0]||'';
  assert.match(table,/ARCH-B/);assert.match(table,/Beta/);
  assert.doesNotMatch(table,/&quot;(?:code|name)&quot;\s*:/);
  const body=table.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1]||table;
  const overview=body.split('<details')[0];
  assert.equal((overview.match(/ARCH-B/g)||[]).length,1,'the visible overview must not repeat the same passed observation as expected and actual');
  const detail=body.slice(body.indexOf('<details'));
  assert.match(detail,/<summary>[^<]*(字段|原始)[^<]*<\/summary>/);
  assert.match(detail,/code/);assert.match(detail,/ARCH-B/);
  assert.doesNotMatch(detail,/<h[1-6][^>]*>预期[^<]*<\/h[1-6]>/,'an equal passed expectation is not repeated in the details');
});

test('boolean browser observations use meaningful text without hiding falsy values',()=>{
  const assertions=[
    {matcher_name:'toBeChecked',target_label:'复选框',actual:true,assertion_expected:true},
    {matcher_name:'toBeDisabled',target_label:'提交按钮',actual:false,assertion_expected:false},
  ].map(value=>({...value,status:'PASSED',value_source:'PLAYWRIGHT_MATCHER_RESULT',expected_present:true}));
  const html=renderReport(snapshot([entry('boolean',{steps:[{order:1,status:'PASSED',assertions}]})]));
  const table=html.match(/<table class="steps">[\s\S]*?<\/table>/)?.[0]||'';
  assert.match(table,/选中/);assert.match(table,/未禁用|可用|启用/);
  assert.doesNotMatch(table,/\b(?:true|false)\b/);
});

test('attachment summary distinguishes recordings on record from recordings actually embedded', () => {
  const html = renderReport(snapshot([entry('media-status', { media: [
    { kind: 'video', name: 'first.webm', included: false, reason: '未选择随报告携带', data_url: null },
    { kind: 'video', name: 'second.webm', included: false, reason: '未选择随报告携带', data_url: null },
  ] })]));
  const summary = html.match(/<summary>截图、录像与附件([\s\S]*?)<\/summary>/)?.[1]?.replace(/<[^>]+>/g, ' ');
  assert.ok(summary, '附件概要存在');
  assert.match(summary, /录像/);
  assert.match(summary, /2/);
  assert.match(summary, /已携带|可查看|可播放/);
  assert.match(summary, /0/);
  assert.doesNotMatch(html, /<video\b/);
  assert.match(html, /未选择随报告携带/);
});

test('attachment summary never counts invalid embedded URLs as playable or mutates frozen evidence', () => {
  const media = [
    { kind: 'video', name: 'valid.webm', included: true, data_url: 'data:video/webm;base64,GkXfo4E=' },
    { kind: 'video', name: 'invalid.webm', included: true, data_url: 'https://attacker.invalid/secret.webm' },
    { kind: 'image', name: 'invalid.png', included: true, data_url: 'data:text/html;base64,PHNjcmlwdD4=' },
    { kind: 'video', name: 'empty.webm', included: true, data_url: 'data:video/webm;base64,' },
    { kind: 'image', name: 'garbled.png', included: true, data_url: 'data:image/png;base64,!!!!' },
  ];
  const value = deepFreeze(snapshot([entry('media-unsafe', { media })]));
  const before = structuredClone(value);
  const html = renderReport(value);
  const summary = html.match(/<summary>截图、录像与附件([\s\S]*?)<\/summary>/)?.[1]?.replace(/<[^>]+>/g, ' ');
  assert.ok(summary, '附件概要存在');
  assert.match(summary, /录像\s*3\s*段（已携带\s*1）/);
  assert.match(summary, /已携带|可查看|可播放/);
  assert.equal((html.match(/<video\b/g) || []).length, 1);
  assert.doesNotMatch(html, /<video[^>]+attacker\.invalid|<img[^>]+data:text\/html/);
  assert.deepEqual(value, before);
});

test('ordinary report readers see page observations rather than raw selectors and boolean words', () => {
  const value = snapshot([entry('readable', { steps: [{ order: 1, status: 'PASSED', assertions: [
    { status: 'PASSED', matcher_name: 'toBeVisible', target: 'h1', value_source: 'PLAYWRIGHT_LOCATOR_OBSERVATION', actual: true, expected_present: false },
    { status: 'PASSED', matcher_name: 'toHaveText', target: 'p', value_source: 'PLAYWRIGHT_LOCATOR_OBSERVATION', actual: '角色：inspector', assertion_expected: '角色：inspector' },
  ] }] })]);
  const html = renderReport(value);
  const steps = html.match(/<table class="steps">[\s\S]*?<\/table>/)?.[0];
  assert.ok(steps, '步骤表存在');
  assert.match(steps, /角色：inspector/);
  assert.match(steps, /可见/);
  assert.doesNotMatch(steps, /(?:^|[\s/>])(?:h1|toBeVisible|toHaveText|true)(?:[\s<：/]|$)/);
});

test('problem cases lead the index while failure, blocking, non-execution and incomplete evidence remain distinct', () => {
  const r = snapshot([
    entry('pass'),
    entry('fail', { state: 'FAILED', result: 'FAILED', steps: [{ order: 1, status: 'FAILED', actual: '服务拒绝' }] }),
    entry('blocked', { state: 'BLOCKED', result: 'NOT_RUN', reason: 'SCRIPT_MISSING', steps: [] }),
    entry('pending', { state: 'NOT_RUN', result: 'NOT_RUN', reason: 'CURRENT_VERSION_NOT_RUN', steps: [] }),
    entry('incomplete', { state: 'INCOMPLETE', result: 'PASSED', evidence_status: 'INCOMPLETE' }),
  ]);
  const html = renderReport(r), issues = section(html, 'attention'), index = section(html, 'case-index');
  assert.doesNotMatch(issues, /UI-pass/);
  for (const id of ['fail', 'blocked', 'pending', 'incomplete']) {
    assert.ok(issues.includes(`UI-${id}`));
    assert.ok(index.indexOf(`UI-${id}`) < index.indexOf('UI-pass'));
  }
  assert.match(issues, /失败/);
  assert.match(issues, /已阻塞/);
  assert.match(issues, /未执行/);
  assert.match(issues, /不完整/);
  assert.match(issues, /脚本缺失/);
  assert.match(issues, /当前用例版本尚未执行/);
  const incomplete = html.match(/<details id="case-4"[\s\S]*?<\/article>/)?.[0];
  assert.ok(incomplete);
  assert.match(incomplete, /当前结果：<strong>不完整<\/strong>/);
  assert.match(incomplete, /原始执行：<b>通过<\/b>/);
  assert.match(incomplete, /执行证据：不完整/);
  assert.match(html, /<details id="case-1"[^>]* open>/);
  assert.doesNotMatch(html, /<details id="case-0"[^>]* open>/);
});

test('failure summaries pair trusted assertion expected and actual values without inventing missing evidence', () => {
  const html = renderReport(snapshot([
    entry('pair', { state: 'FAILED', result: 'FAILED', steps: [{ order: 3, status: 'FAILED', assertions: [{ matcher_name: 'toBe', assertion_expected: 2, expected_present: true, actual: 1, actual_present: true, actual_recorded: true, value_source: 'PLAYWRIGHT_MATCHER_RESULT', status: 'FAILED' }] }] }),
    entry('missing', { state: 'FAILED', result: 'FAILED', steps: [{ order: 2, status: 'FAILED', assertions: [{ matcher_name: 'toBe', assertion_expected: 2, expected_present: true, actual: 1, actual_present: true, actual_recorded: false, status: 'FAILED' }] }] }),
  ]));
  assert.match(html, /步骤 3：预期 2，实际 1/);
  assert.doesNotMatch(html, /步骤 3：1/);
  assert.match(html, /步骤 2：[^<]*未采集/);
  assert.doesNotMatch(html, /步骤 2：预期 2，实际 1/);
});

test('native task report identifies the task and counts its cases, not a single run or historical scope', () => {
  const html = renderReport(snapshot([entry('one'), entry('two')], {
    scope: 'native_task', group_key: 'all', task_id: 'task-42',
    counts: { requested: 2, executed: 2, passed: 2, failed: 0, not_run: 0 },
  }));
  const cover = html.match(/<header class="cover">([\s\S]*?)<\/header>/)?.[1];
  assert.ok(cover);
  assert.match(cover, /范围：[^<]*任务/);
  assert.doesNotMatch(cover, /范围：指定用例的指定运行|用例×范围条目|统计单位为“用例×范围条目”/);
  assert.match(cover, /(?:用例|条目)[^<]{0,8}2/);
  assert.match(cover, /任务/);
});

const headerTime = created_at => {
  const html = renderReport(snapshot([entry('time')], { created_at }));
  return html.match(/<span>生成：([\s\S]*?)<\/span>/)?.[1];
};
test('report timestamps do not invent a zone for local time', () => {
  assert.match(headerTime('2026-10-27T01:00:00Z'), /2026\/10\/27 09:00:00.*北京时间/);
  const noZone = headerTime('2026-10-27T09:00:00');
  assert.match(noZone, /2026-10-27T09:00:00/);
  assert.match(noZone, /时区未记录/);
  assert.doesNotMatch(noZone, /北京时间/);
});
test('report timestamps reject impossible or unrecognizable dates', () => {
  for (const value of ['2026-02-30T12:00:00Z', 'not-a-date']) {
    const rendered = headerTime(value);
    assert.match(rendered, /无效|无法识别/);
    assert.doesNotMatch(rendered, /北京时间|2026\/03\/0[12]/);
  }
});

test('unclassified latest run is explained in Chinese without falsely reporting an older pass', () => {
  const html = renderReport(snapshot([entry('unclassified', {
    state: 'INCOMPLETE', result: 'PASSED', evidence_status: 'INCOMPLETE',
    reason: 'NATIVE_RUN_CLASSIFICATION_UNAVAILABLE',
  })], { scope: 'native_task' }));
  const visible = section(html, 'attention');
  assert.doesNotMatch(visible, /NATIVE_RUN_CLASSIFICATION_UNAVAILABLE/);
  assert.match(visible, /分类|归属|身份|正式|诊断/);
  assert.match(visible, /无法|不能|缺少|未能|不确定|未确认/);
  assert.match(visible, /不完整/);
});

test('failed comparison prioritizes trusted failed assertions and never presents model summaries as observations', () => {
  const common = { value_source: 'PLAYWRIGHT_MATCHER_RESULT', actual_present: true, actual_recorded: true, expected_present: true };
  const html = renderReport(snapshot([
    entry('mixed', { state: 'FAILED', result: 'FAILED', steps: [{ order: 1, status: 'FAILED', assertions: [
      { ...common, status: 'PASSED', assertion_expected: 'pass-expected', actual: 'pass-actual' },
      { ...common, status: 'FAILED', assertion_expected: 2, actual: 1 },
      { ...common, status: 'FAILED', value_source: 'MODEL_SUMMARY', assertion_expected: 'fake-expected', actual: 'fake-actual' },
    ] }] }),
    entry('untrusted', { state: 'FAILED', result: 'FAILED', steps: [{ order: 2, status: 'FAILED', actual: 'fabricated', value_source: 'MODEL_SUMMARY', assertions: [
      { value_source: 'MODEL_SUMMARY', status: 'FAILED', assertion_expected: 'fake-expectation', actual: 'fake-observation' },
    ] }] }),
    entry('unavailable', { state: 'FAILED', result: 'FAILED', steps: [{ order: 3, status: 'FAILED', assertions: [
      { ...common, status: 'FAILED', assertion_expected: 2, actual: 'unavailable-value', value_unavailable_reason: 'NOT_CAPTURED' },
    ] }] }),
  ]));
  const issues = section(html, 'attention');
  assert.match(issues, /预期 2，实际 1/);
  assert.ok(issues.indexOf('预期 2，实际 1') < (issues.indexOf('pass-actual') < 0 ? Infinity : issues.indexOf('pass-actual')));
  assert.doesNotMatch(issues, /fake-actual|fake-observation|fabricated|unavailable-value/);
  assert.match(issues, /未采集/);
  const visibleSteps = html.match(/<table class="steps">[\s\S]*?<\/table>/g).join('');
  assert.doesNotMatch(visibleSteps, /fake-actual|fake-observation|fabricated|unavailable-value/);
});

test('nested error retains trusted false, zero, empty-string and null actual values', () => {
  const values = [false, 0, '', null];
  const html = renderReport(snapshot(values.map((actual, i) => entry(`falsy-${i}`, {
    state: 'FAILED', result: 'FAILED', steps: [{ order: i + 1, status: 'FAILED', assertions: [{
      status: 'FAILED', error: { value_source: 'PLAYWRIGHT_MATCHER_RESULT', expected_present: true, actual_present: true,
        assertion_expected: `expected-${i}`, actual },
    }] }],
  }))));
  const issues = section(html, 'attention');
  assert.match(issues, /预期 expected-0，实际 false/);
  assert.match(issues, /预期 expected-1，实际 0/);
  assert.match(issues, /预期 expected-2，实际 (?:&quot;&quot;|空字符串|''|\[空字符串\])/);
  assert.match(issues, /预期 expected-3，实际 (?:null|空值)/);
});

function negatedReport() {
  return renderReport(snapshot([
    entry('negative-pass', { state: 'PASSED', result: 'PASSED', steps: [{ order: 1, status: 'PASSED', assertions: [{
      status: 'PASSED', matcher_name: 'toContain', is_not: true, value_source: 'PLAYWRIGHT_MATCHER_RESULT',
      actual_present: true, expected_present: true, assertion_expected: 'ARCH-A', actual: ['ARCH-B'],
    }] }] }),
    entry('negative-fail', { state: 'FAILED', result: 'FAILED', steps: [{ order: 1, status: 'FAILED', assertions: [{
      status: 'FAILED', matcher_name: 'toBe', is_not: true, error: {
        value_source: 'PLAYWRIGHT_MATCHER_RESULT', actual_present: true, expected_present: true,
        assertion_expected: false, actual: false,
      },
    }] }] }),
  ], { scope: 'native_task' }));
}
test('passed negated contains assertion explicitly describes the negated expectation', () => {
  const html=negatedReport();
  const tables = html.match(/<table class="steps">[\s\S]*?<\/table>/g);assert.equal(tables.length, 2);
  const passed=tables.find(table=>table.includes('ARCH-A'));
  assert.ok(passed);assert.match(passed, /ARCH-B/);
  assert.match(passed, /不应|不匹配|不包含|取反/);
});
test('failed negated assertion preserves nested false values and not semantics in both summary and steps', () => {
  const html=negatedReport();
  const tables = html.match(/<table class="steps">[\s\S]*?<\/table>/g);assert.equal(tables.length, 2);
  const failed=tables.find(table=>table.includes('false'));assert.ok(failed);
  assert.match(failed, /false/);assert.match(failed, /不应|不匹配|取反/);
  const issues=section(html,'attention');
  assert.match(issues,/false/);assert.match(issues,/不应|不匹配|取反/);
});

test('a failed assertion without a trusted value cannot borrow the step main value from a passed assertion', () => {
  const html = renderReport(snapshot([entry('no-failure-value', {
    state: 'FAILED', result: 'FAILED', steps: [{ order: 1, status: 'FAILED',
      value_source: 'PLAYWRIGHT_MATCHER_RESULT', actual: 'passed-value', assertion_expected: 'passed-expected',
      actual_source_assertion: { matcher_name: 'toBe' }, primary_assertion_index: 0,
      assertions: [
        { status: 'PASSED', value_source: 'PLAYWRIGHT_MATCHER_RESULT', actual: 'passed-value', assertion_expected: 'passed-expected' },
        { status: 'FAILED', value_source: 'MODEL_SUMMARY', actual: 'untrusted-failed-value', assertion_expected: 'failed-expected' },
      ],
    }],
  })], { scope: 'native_task' }));
  const issues = section(html, 'attention');
  assert.match(issues, /未采集/);
  assert.doesNotMatch(issues, /passed-value|passed-expected|untrusted-failed-value/);
  const table = html.match(/<table class="steps">[\s\S]*?<\/table>/)?.[0];assert.ok(table);
  assert.match(table, /未采集/);
  assert.doesNotMatch(table, /passed-value|untrusted-failed-value/);
});

test('HTTP step summary is shown only alongside evidence that supports it', () => {
  const content = { steps: [{ order: 1, action: '读取数量', expected: '数量为 1' }] };
  const html = renderReport(snapshot([
    entry('http-evidence', { case_type: 'BACKEND', state: 'FAILED', result: 'FAILED', content,
      steps: [{ order: 1, status: 'FAILED', actual: '/count：预期 1；实际 0' }],
      http_evidence: { steps: [{ order: 1, status: 'FAILED', requests: [{ status: 'FAILED',
        assertions: [{ target: 'json', pointer: '/count', status: 'FAILED', expected: 1, actual: 0 }] }] }] },
    }),
    entry('no-evidence', { case_type: 'BACKEND', state: 'FAILED', result: 'FAILED', content,
      steps: [{ order: 1, status: 'FAILED', actual: 'unverified-value' }],
      http_evidence: null,
    }),
    entry('empty-evidence', { case_type: 'BACKEND', state: 'FAILED', result: 'FAILED', content,
      steps: [{ order: 1, status: 'FAILED', actual: 'fabricated-http-value' }],
      http_evidence: { steps: [{ order: 1, status: 'FAILED', requests: [] }] },
    }),
  ], { scope: 'native_task' }));
  const issues = section(html, 'attention');
  assert.match(issues, /\/count：预期 1；实际 0/);
  assert.doesNotMatch(issues, /unverified-value|fabricated-http-value/);
  const tables = html.match(/<table class="steps">[\s\S]*?<\/table>/g);assert.equal(tables.length,3);
  assert.match(tables[0], /\/count：预期 1；实际 0/);
  assert.match(tables[1], /未采集/);assert.doesNotMatch(tables[1], /unverified-value/);
  assert.doesNotMatch(tables[2], /fabricated-http-value/);
});

test('the same case in two scopes keeps unique anchors, frozen counts and immutable input', () => {
  const counts = { requested: 2, executed: 2, passed: 1, failed: 1, not_run: 0, count_unit: 'CASE_SCOPE' };
  const r = snapshot([
    entry('shared', { group_key: 'scope-editor', run_id: 'run-editor' }),
    entry('shared', { group_key: 'scope-viewer', run_id: 'run-viewer', state: 'FAILED', result: 'FAILED' }),
  ], { counts, case_count: 1, groups: [
    { group_key: 'scope-editor', scope: { environment_name: '编辑角色环境', role: 'editor' }, counts: { requested: 1, passed: 1, failed: 0, not_run: 0 } },
    { group_key: 'scope-viewer', scope: { environment_name: '只读角色环境', role: 'viewer' }, counts: { requested: 1, passed: 0, failed: 1, not_run: 0 } },
  ] });
  const before = structuredClone(r);
  const html = renderReport(deepFreeze(r));
  assert.deepEqual(r, before);
  assert.match(html, /用例×范围条目 2 · 已执行 2 · 通过 1 · 失败 1 · 未执行 0/);
  assert.match(html, /统计单位为“用例×范围条目”/);
  const anchors = [...html.matchAll(/id="(case-\d+)"/g)].map(match => match[1]);
  assert.deepEqual(anchors.sort(), ['case-0', 'case-1']);
  for (const [, target] of html.matchAll(/href="#(case-\d+)"/g)) assert.ok(anchors.includes(target));
  const index = section(html, 'case-index');
  assert.match(index, /范围 1/);
  assert.match(index, /范围 2/);
  assert.match(html, /编辑角色环境/);
  assert.match(html, /只读角色环境/);
});

test('untrusted text is escaped and media can only embed the matching offline data URL', () => {
  const attack = `<script>alert("x")</script>&'`;
  const r = snapshot([entry('escape', { title: attack,
    content: { preconditions: attack, test_data: attack, steps: [{ order: 1, action: attack, expected: attack }] },
    media: [
      { kind: 'image', included: true, name: 'safe.png', data_url: 'data:image/png;base64,aW1hZ2U=' },
      { kind: 'video', included: true, name: 'browser-window.webm', data_url: 'data:video/webm;base64,dmlkZW8=' },
      { kind: 'trace', included: true, name: 'trace.zip', data_url: 'data:application/zip;base64,dHJhY2U=' },
      { kind: 'image', included: true, name: attack, data_url: 'https://external.invalid/track.png' },
      { kind: 'video', included: true, name: 'bad.webm', data_url: 'javascript:alert(1)' },
      { kind: 'image', included: true, name: 'wrong-type.svg', data_url: 'data:image/svg+xml;base64,PHN2Zz4=' },
    ] })], { project: { name: attack } });
  const html = renderReport(r);
  assert.doesNotMatch(html, /<script\b/i);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;&#39;/);
  assert.equal([...html.matchAll(/<img\b/g)].length, 2); // Thumbnail and full original use the same valid image.
  assert.equal([...html.matchAll(/<video\b/g)].length, 1);
  const sources = [...html.matchAll(/<[^>]+(?:src|href)="([^"#][^"]*)"/g)].map(match => match[1]);
  assert.equal(sources.length, 6);
  assert.ok(sources.every(source => /^data:(?:image\/png|video\/webm|application\/zip);base64,/.test(source)));
  assert.doesNotMatch(html, /external\.invalid|javascript:alert|data:image\/svg\+xml/);
});

test('backend setup, business requests and cleanup stay readable and false or zero facts are not treated as absent', () => {
  const request = (id, method, url, status, responseStatus, actual) => ({ request_id: id, status,
    request: { method, url }, response: { status: responseStatus },
    assertions: [{ target: 'json', pointer: '/value', status, actual, actual_exists: true }] });
  const backend = entry('backend', { case_type: 'BACKEND', state: 'FAILED', result: 'FAILED',
    evidence_status: 'HTTP_REQUEST_RESPONSE_ASSERTIONS',
    content: { steps: [
      { order: 1, action: '读取开关', expected: '值为 false' },
      { order: 2, action: '检查剩余数量', expected: '数量为 1' },
    ] }, steps: [{ order: 1, status: 'PASSED', actual: false }, { order: 2, status: 'FAILED', actual: 0 }],
    http_evidence: {
      setup: [request('prepare', 'POST', 'https://target.invalid/api/setup', 'PASSED', 201, true)],
      steps: [{ order: 1, requests: [request('read', 'GET', 'https://target.invalid/api/items', 'PASSED', 200, false)] },
        { order: 2, requests: [{ request_id: 'check', status: 'FAILED', request: { kind: 'response-reference', source_request_id: 'read' },
          response: { status: 200 }, assertions: [{ target: 'json', pointer: '/count', status: 'FAILED', expected: 1, actual: 0 }] }] }],
      cleanup: [request('cleanup', 'DELETE', 'https://target.invalid/api/owned-item', 'PASSED', 204, null)],
    },
  });
  const html = renderReport(snapshot([backend]));
  for (const expected of ['准备数据', 'POST https://target.invalid/api/setup', '步骤 1',
    'GET https://target.invalid/api/items', '复用响应 read', '清理数据', 'DELETE https://target.invalid/api/owned-item',
    'HTTP 201', 'HTTP 204', '通过 / false', '失败 / 0', '查看完整请求、响应与断言']) assert.ok(html.includes(expected), expected);
  assert.match(html, /&quot;actual&quot;: false/);
  assert.match(html, /&quot;actual&quot;: 0/);
});


function image(name, bytes = 'identical captured image') {
  return { kind: 'image', included: true, name, bytes: Buffer.byteLength(bytes),
    sha256: createHash('sha256').update(bytes).digest('hex'), data_url: `data:image/png;base64,${Buffer.from(bytes).toString('base64')}` };
}
function shotSteps(html) {
  return [...html.matchAll(/<section class="shot-step">([\s\S]*?)<\/section>/g)].map(match => match[1]);
}
function caseArticle(html, index) {
  const match = html.match(new RegExp(String.raw`<details id="case-${index}"[\s\S]*?</article>`));
  assert.ok(match, `case ${index} remains present`);
  return match[0];
}

test('shuffled attachments with identical hashes remain bound to each step and before/after phase', () => {
  const ui = entry('shots', {
    content: { steps: [{ order: 2, action: '拒绝重复新增', expected: '显示拒绝原因' }, { order: 1, action: '初始化', expected: '显示初始记录' }] },
    steps: [
      { order: 1, execution_status: 'PASSED', before_screenshot_file_name: 'one-before.png', screenshot_file_name: 'one-after.png', screenshot_phase: 'after' },
      { order: 2, execution_status: 'FAILED', before_screenshot_file_name: 'two-before.png', screenshot_file_name: 'two-failure.png', screenshot_phase: 'failure-after' },
    ],
    media: [image('two-failure.png'), image('finished.png'), image('one-after.png'), image('two-before.png'), image('one-before.png')],
  });
  const html = renderReport(snapshot([ui])), shots = shotSteps(html);
  assert.equal(shots.length, 2);
  assert.match(shots[0], /<h5>步骤 1<\/h5>/);
  assert.match(shots[1], /<h5>步骤 2<\/h5>/);
  const downloads = card => [...card.matchAll(/download="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(downloads(shots[0]), ['one-before.png', 'one-after.png']);
  assert.deepEqual(downloads(shots[1]), ['two-before.png', 'two-failure.png']);
  assert.match(shots[0], /步骤 1 · 执行前页面/);
  assert.match(shots[0], /步骤 1 · 步骤结束后页面/);
  assert.match(shots[1], /步骤 2 · 失败后页面/);
  assert.doesNotMatch(shots[1], /步骤 2 · 步骤结束后页面/);
  assert.match(html, /其他截图（1）/);
  assert.ok(!shots.some(card => card.includes('finished.png')));
});

test('duplicate and missing names leave explicit placeholders without guessing or borrowing another case image', () => {
  const first = entry('missing', {
    steps: [{ order: 1, execution_status: 'FAILED', before_screenshot_file_name: 'duplicate.png', screenshot_file_name: 'absent.png', screenshot_phase: 'failure-after' }],
    media: [image('duplicate.png', 'first duplicate'), image('duplicate.png', 'second duplicate'), image('case_step_1-after.png', 'similar filename is not binding')],
  });
  const other = entry('other', { media: [image('absent.png', 'belongs to another case')] });
  const html = renderReport(snapshot([first, other])), article = caseArticle(html, 0), cards = shotSteps(article);
  assert.equal(cards.length, 1);
  assert.match(cards[0], /截图名称重复，无法确定对应文件/);
  assert.match(cards[0], /对应截图未携带/);
  assert.match(cards[0], /步骤 1 · 失败后页面/);
  assert.doesNotMatch(cards[0], /<img\b|popovertarget=/);
  assert.match(article, /其他截图（3）/);
  assert.ok(!article.includes(other.media[0].data_url), 'another case cannot fill a missing screenshot');
});

test('same case and image filenames in different scopes get unique popovers while preserving complete data', () => {
  const make = (group, failed = false) => entry('same-case', {
    group_key: group, state: failed ? 'FAILED' : 'PASSED', result: failed ? 'FAILED' : 'PASSED',
    steps: [{ order: 1, execution_status: failed ? 'FAILED' : 'PASSED', before_screenshot_file_name: 'before.png',
      screenshot_file_name: 'after.png', screenshot_phase: failed ? 'failure-after' : 'after' }],
    media: [image('before.png', `${group}: before original`), image('after.png', `${group}: after original`)],
  });
  const report = snapshot([make('scope-one'), make('scope-two', true)]), before = structuredClone(report);
  const html = renderReport(deepFreeze(report));
  assert.deepEqual(report, before);
  const ids = [...html.matchAll(/<div popover id="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, 4);
  const targets = [...html.matchAll(/popovertarget="([^"]+)"/g)].map(match => match[1]);
  assert.equal(targets.length, 8); // One open button and one close button for every original.
  for (const id of ids) assert.equal(targets.filter(target => target === id).length, 2);
  for (let index = 0; index < report.entries.length; index++) {
    const cards = [...caseArticle(html, index).matchAll(/<figure class="shot-card">([\s\S]*?)<\/figure>/g)].map(match => match[1]);
    assert.equal(cards.length, 2);
    for (let phase = 0; phase < cards.length; phase++) {
      const urls = [...cards[phase].matchAll(/<img[^>]+src="([^"]+)"/g)].map(match => match[1]);
      assert.deepEqual(urls, [report.entries[index].media[phase].data_url, report.entries[index].media[phase].data_url]);
    }
  }
});


test('numeric assertions retain their comparison operator and negation in report steps',()=>{
 const cases=[
  ['toBeLessThan',false,31,'小于'],['toBeLessThanOrEqual',false,40,'小于或等于'],
  ['toBeGreaterThan',false,41,'大于'],['toBeGreaterThanOrEqual',false,40,'大于或等于'],
  ['toBeLessThan',true,40,'大于或等于'],['toBeLessThanOrEqual',true,41,'大于'],
  ['toBeGreaterThan',true,40,'小于或等于'],['toBeGreaterThanOrEqual',true,31,'小于'],
 ];
 for(const [matcher_name,is_not,value,relation] of cases){
  const assertion={status:'PASSED',matcher_name,is_not,value_source:'PLAYWRIGHT_MATCHER_ARGUMENTS',actual_present:true,actual_recorded:true,expected_present:true,actual:value,assertion_expected:40};
  const snap=deepFreeze(snapshot([entry('numeric',{steps:[{order:1,status:'PASSED',assertions:[assertion]}]})]));
  const table=renderReport(snap).match(/<table class="steps">[\s\S]*?<\/table>/)?.[0]||'';
  assert.match(table,new RegExp(`数值比较：通过；实际 ${value}；预期${relation} 40`),`${matcher_name}, negated=${is_not}`);
 }
});

test('numeric failure summary and steps preserve the expected relation and zero values',()=>{
 const assertion={status:'FAILED',matcher_name:'toBeGreaterThanOrEqual',is_not:false,value_source:'PLAYWRIGHT_MATCHER_ARGUMENTS',actual_present:true,actual_recorded:true,expected_present:true,actual:-1,assertion_expected:0};
 const html=renderReport(snapshot([entry('numeric-fail',{state:'FAILED',result:'FAILED',steps:[{order:1,status:'FAILED',assertions:[assertion]}]})]));
 assert.match(section(html,'attention'),/预期大于或等于 0，实际 -1/);
 const table=html.match(/<table class="steps">[\s\S]*?<\/table>/)?.[0]||'';
 assert.match(table,/数值比较：失败；实际 -1；预期大于或等于 0/);
 const zero={...assertion,status:'PASSED',actual:0};
 const pass=renderReport(snapshot([entry('numeric-zero',{steps:[{order:1,status:'PASSED',assertions:[zero]}]})]));
 assert.match(pass,/数值比较：通过；实际 0；预期大于或等于 0/);
});

test('missing numeric expectations and untrusted observations are never invented',()=>{
 const base={status:'PASSED',matcher_name:'toBeLessThanOrEqual',value_source:'PLAYWRIGHT_MATCHER_ARGUMENTS',actual_present:true,actual_recorded:true,actual:31};
 const html=renderReport(snapshot([
  entry('no-expected',{steps:[{order:1,status:'PASSED',assertions:[{...base,expected_present:false}]}]}),
  entry('untrusted-numeric',{steps:[{order:1,status:'PASSED',assertions:[{...base,value_source:'MODEL_SUMMARY',expected_present:true,assertion_expected:40}]}]}),
 ]));
 const tables=html.match(/<table class="steps">[\s\S]*?<\/table>/g);assert.equal(tables.length,2);
 assert.match(tables[0],/数值比较：通过；实际 31/);assert.doesNotMatch(tables[0],/预期小于或等于/);
 assert.match(tables[1],/实际值未采集/);assert.doesNotMatch(tables[1],/实际 31/);
});
