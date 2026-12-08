import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { projectCaseSelection } from '../web-v2/case-selection.js';
let selectionFixture = 0;
import { workspaceViewHref, workspaceViewsHtml } from '../web-v2/workflow.js';
import {caseViewSwitch} from '../web-v2/prd-coverage-view.js';
import {designBadges} from '../web-v2/case-content-view.js';
import { codegateCaseBadge, pendingReviewItems } from '../web-v2/case-review.js';
import { renderProjectWorkflow } from '../web-v2/project-workflow.js';

// Run the actual app renderers offline without executing app bootstrap or
// copying their selection/navigation logic into the fixture.
const app = await fs.readFile(new URL('../web-v2/app.js', import.meta.url), 'utf8');
function section(start, end) {
  const from = app.indexOf(start), to = app.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `actual renderer boundaries: ${start}`);
  return app.slice(from, to);
}
const rendererSource = [
  section('function esc(', 'function fmtDate('),
  section('function currentContent(', 'function toast('),
  section('function setSidebarNavigation(', 'function isDirty('),
  section('function filteredCases(', 'async function loadAutomationReadiness('),
  section('async function renderCases(', 'async function exportCases('),
].join('\n');
const project = {
  project_id: 'project-merged', name: '合并工作台', revision: 3,
  cases: ['one', 'two', 'three'].map((case_id, index) => ({
    case_id, external_id: `TC-${index + 1}`, title: `用例 ${case_id}`, module: index < 2 ? '模板' : '收益',
    current_version: 1, versions: [{ version: 1, content_sha256: `sha-${case_id}`, content: {
      external_id: `TC-${index + 1}`, title: `用例 ${case_id}`, module: index < 2 ? '模板' : '收益',
      case_type: index < 2 ? 'UI' : 'BACKEND', status: 'PENDING_CONFIRMATION',
      steps: [{ order: 1, action: '核对页面', expected: '显示所选内容' }],
    } }],
  })),
};
const decode = value => String(value).replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#39;', "'");
const query = hash => new URLSearchParams(hash.split('?')[1] || '');
const selectedIn = hash => (query(hash).get('selected') || '').split(',').filter(Boolean);

function element(attributes = '') {
  const attrs = Object.fromEntries([...attributes.matchAll(/([\w-]+)="([^"]*)"/g)].map(match => [match[1], decode(match[2])]));
  const value = {
    dataset: {}, attributes: attrs, value: attrs.value || '', href: attrs.href || '', disabled: /\bdisabled\b/.test(attributes),
    checked: /\bchecked\b/.test(attributes), hidden: /\bhidden\b/.test(attributes), textContent: '', inputs: [],
    setAttribute(key, next) { this.attributes[key] = next; if (key === 'href') this.href = next; },
    addEventListener(name, handler) { this[`on${name}`] = handler; },
    classList: { toggle() {} },
    click() { return this.onclick?.(); },
    querySelector() { return null; },
    querySelectorAll(selector) { return selector === '[data-pw-case]' ? this.inputs : []; },
  };
  let html = '';
  Object.defineProperty(value, 'innerHTML', {
    get: () => html,
    set: next => {
      html = next;
      value.inputs = [...String(next).matchAll(/<input type="checkbox" data-pw-case="([^"]+)"([^>]*)>/g)].map(match => {
        const input = element(match[2]); input.dataset.pwCase = match[1]; return input;
      });
    },
  });
  return value;
}

function view(hash = '#/projects/project-merged/cases') {
  let nodes = new Map(), checks = [], openButtons = [], html = '';
  const pages = [], reviews = [], navigations = [], replacements = [], queries = [], effects = [], sideNav = element();
  const location = { hash }, selectionSuffix='-fixture-'+(++selectionFixture);
  const node = selector => {
    queries.push(selector);
    if (!nodes.has(selector)) nodes.set(selector, element());
    return nodes.get(selector);
  };
  const document = {
    activeElement: null, querySelector: node, getElementById: id => node(`#${id}`),
    querySelectorAll: selector => selector === '.case-check' ? checks : selector === '[data-open-case]' ? openButtons : [],
  };
  const showPage = content => {
    html = content; pages.push(content); nodes = new Map();
    for (const match of content.matchAll(/<([a-z]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) nodes.set(`#${match[3]}`, element(match[2]));
    checks = [...content.matchAll(/<tr data-case-id="([^"]+)"><td><input\b([^>]*)>/g)].map(match => {
      const input = element(match[2]); input.caseId = match[1]; input.closest = () => ({ dataset: { caseId: match[1] } }); return input;
    });
    openButtons = [...content.matchAll(/<button\b([^>]*data-open-case="([^"]+)"[^>]*)>/g)].map(match => {
      const button = element(match[1]); button.dataset.openCase = match[2]; return button;
    });
  };
  const state = { selected: new Map(), page: 1, pageSize: 2, query: '', module: '', status: '', caseType: '', activeProjectId: project.project_id };
  const context = vm.createContext({
    renderProjectStages(){},
    state, sideNav, document, location, URLSearchParams, Set, Map, encodeURIComponent, decodeURIComponent,
    workspaceViewsHtml, pendingReviewItems, caseViewSwitch, designBadges, codegateCaseBadge, showPage, setBreadcrumb() {},
    projectCaseSelection:id=>projectCaseSelection(id+selectionSuffix),
    history: { replaceState(_state, _title, url) { location.hash = url; replacements.push(url); } },
    openCaseContentReview: async options => { reviews.push(options); },
    go: href => { navigations.push(href); location.hash = href; }, toast: (...args) => effects.push(args),
    exportCases: (...args) => effects.push(args),
  });
  vm.runInContext(rendererSource, context);
  return {
    context, state, sideNav, document, location, node, pages, reviews, navigations, replacements, queries, effects, showPage,
    get html() { return html; },
    get checks() { return checks; },
    selected: () => [...(state.selected.get(project.project_id) || [])],
    render: (value = project) => context.renderCases(value),
  };
}

function confirmed(ids) {
  const updated = structuredClone(project); updated.revision += 1;
  for (const item of updated.cases) if (ids.includes(item.case_id)) {
    item.current_version = 2;
    item.versions.push({ version: 2, content_sha256: `confirmed-${item.case_id}`,
      content: { ...structuredClone(item.versions[0].content), status: 'CONFIRMED' } });
  }
  return updated;
}

for(const version of [2,9]) test(`single-case review returns to the confirmed version ${version} and drops stale run identities`,async()=>{
  const origin='#/projects/project-merged/automation?type=UI';
  const old=`#/projects/project-merged/cases/two?version=1&tab=content&return=${encodeURIComponent(origin)}&run_id=old&native_run=old&batch_id=old&script_task=old&candidate=old`;
  const f=view(`#/projects/project-merged/cases?selected=two&return=${encodeURIComponent(old)}`);
  await f.render();f.node('#confirm-selected-content').onclick();
  const updated=confirmed(['two']);const item=updated.cases.find(item=>item.case_id==='two');item.current_version=version;
  if(version!==2)item.versions.push({...structuredClone(item.versions.at(-1)),version});
  await f.reviews[0].onConfirmed(updated);
  assert.equal(f.navigations.length,1);const target=f.navigations[0],params=query(target);
  assert.match(target,/^#\/projects\/project-merged\/cases\/two\?/);assert.equal(params.get('version'),String(version));
  assert.equal(params.get('tab'),'content');assert.equal(params.get('return'),origin);
  for(const key of ['run_id','native_run','batch_id','script_task','candidate'])assert.equal(params.has(key),false,key);
});

test('return to a different case does not replace its version with the reviewed case version',async()=>{
  const back='#/projects/project-merged/cases/one?version=1&tab=content';
  const f=view(`#/projects/project-merged/cases?selected=two&return=${encodeURIComponent(back)}`);
  await f.render();f.node('#confirm-selected-content').onclick();await f.reviews[0].onConfirmed(confirmed(['two']));
  if(f.navigations.length)assert.equal(query(f.navigations[0]).get('version'),'1');
});

test('review of multiple cases does not rewrite the return case version',async()=>{
  const back='#/projects/project-merged/cases/two?version=1&tab=content';
  const f=view(`#/projects/project-merged/cases?selected=one,two&return=${encodeURIComponent(back)}`);
  await f.render();f.node('#confirm-selected-content').onclick();
  assert.equal(f.reviews[0].ids.length,2);await f.reviews[0].onConfirmed(confirmed(['one','two']));
  if(f.navigations.length)assert.equal(query(f.navigations[0]).get('version'),'1');
});

for(const invalid of [0,-1,null,'9',Number.MAX_SAFE_INTEGER+1]) test(`invalid returned current version ${String(invalid)} is not fabricated`,async()=>{
  const back='#/projects/project-merged/cases/two?version=1&tab=content';
  const f=view(`#/projects/project-merged/cases?selected=two&return=${encodeURIComponent(back)}`);
  await f.render();f.node('#confirm-selected-content').onclick();
  const updated=confirmed(['two']);updated.cases.find(item=>item.case_id==='two').current_version=invalid;
  await f.reviews[0].onConfirmed(updated);
  if(f.navigations.length)assert.equal(query(f.navigations[0]).get('version'),'1');
});

test('a return route for a different project with a shared prefix is not accepted as this project',async()=>{
  const back='#/projects/project-merged-foreign/cases/two?version=1&tab=content';
  const f=view(`#/projects/project-merged/cases?selected=two&return=${encodeURIComponent(back)}`);
  await f.render();f.node('#confirm-selected-content').onclick();await f.reviews[0].onConfirmed(confirmed(['two']));
  assert.deepEqual(f.navigations,[]);
});

for(const encoded of ['%0A','%00','%7F','%']) test(`a return path containing ${encoded} after decoding is rejected`,async()=>{
  const back=`#/projects/project-merged/cases/two${encoded}?version=1&tab=content`;
  const f=view(`#/projects/project-merged/cases?selected=two&return=${encodeURIComponent(back)}`);
  await f.render();f.node('#confirm-selected-content').onclick();
  await f.reviews[0].onConfirmed(confirmed(['two']));
  assert.deepEqual(f.navigations,[]);
  assert.equal(f.state.project.project_id,project.project_id);
});

test('a valid percent-encoded Chinese case return path stays within the project',async()=>{
  const back='#/projects/project-merged/cases/%E4%B8%AD%E6%96%87?version=1&tab=content';
  const f=view(`#/projects/project-merged/cases?selected=two&return=${encodeURIComponent(back)}`);
  await f.render();f.node('#confirm-selected-content').onclick();
  await f.reviews[0].onConfirmed(confirmed(['two']));
  assert.equal(f.navigations.length,1);
  assert.match(f.navigations[0],/^#\/projects\/project-merged\/cases\/%E4%B8%AD%E6%96%87\?/);
  assert.equal(query(f.navigations[0]).get('version'),'1');
});

for(const malformed of ['foreign-project','missing-cases','unsafe-version','missing-version','null-case','null-version','null-case-with-target','null-version-with-target','null-version-in-sibling']) test(`unverifiable confirmation response ${malformed} keeps the previous project and tells user to check before retry`,async()=>{
  const back='#/projects/project-merged/cases/two?version=1&tab=content';
  const f=view(`#/projects/project-merged/cases?selected=two&return=${encodeURIComponent(back)}`);
  await f.render();f.state.project=project;f.node('#confirm-selected-content').onclick();
  const updated=confirmed(['two']);
  if(malformed==='foreign-project')updated.project_id='other-project';
  if(malformed==='missing-cases')delete updated.cases;
  if(malformed==='unsafe-version')updated.cases.find(item=>item.case_id==='two').current_version=Number.MAX_SAFE_INTEGER+1;
  if(malformed==='missing-version')updated.cases.find(item=>item.case_id==='two').current_version=9;
  if(malformed==='null-case')updated.cases=[null,...updated.cases.filter(item=>item.case_id!=='two')];
  if(malformed==='null-version')updated.cases.find(item=>item.case_id==='two').versions=[null];
  if(malformed==='null-case-with-target')updated.cases.unshift(null);
  if(malformed==='null-version-with-target')updated.cases.find(item=>item.case_id==='two').versions.unshift(null);
  if(malformed==='null-version-in-sibling')updated.cases.find(item=>item.case_id==='one').versions.unshift(null);
  await f.reviews[0].onConfirmed(updated);
  assert.equal(f.state.project,project);
  assert.deepEqual(f.navigations,[]);
  assert.equal(f.reviews.length,1,'must not automatically retry the confirmation');
  assert.ok(f.effects.some(([message])=>/请求已提交/.test(message)&&/刷新/.test(message)&&/不要重复提交/.test(message)));
});

test('a confirmation payload from another project is never used for navigation or active project state',async()=>{
  const back='#/projects/project-merged/cases/two?version=1&tab=content';
  const f=view(`#/projects/project-merged/cases?selected=two&return=${encodeURIComponent(back)}`);
  await f.render();f.node('#confirm-selected-content').onclick();
  const foreign=confirmed(['two']);foreign.project_id='other-project';await f.reviews[0].onConfirmed(foreign);
  assert.notEqual(f.state.project?.project_id,'other-project');assert.deepEqual(f.navigations,[]);
});

test('a current version absent from returned case versions is not invented in the return URL',async()=>{
  const back='#/projects/project-merged/cases/two?version=1&tab=content';
  const f=view(`#/projects/project-merged/cases?selected=two&return=${encodeURIComponent(back)}`);
  await f.render();f.node('#confirm-selected-content').onclick();
  const updated=confirmed(['two']);updated.cases.find(item=>item.case_id==='two').current_version=9;
  await f.reviews[0].onConfirmed(updated);
  if(f.navigations.length)assert.equal(query(f.navigations[0]).get('version'),'1');
});

test('both compatible views share one sidebar entry and explicit selected-scope tabs', () => {
  const f = view();
  for (const section of ['cases', 'automation', '']) {
    f.context.setSidebarNavigation(project, section);
    const labels = [...f.sideNav.innerHTML.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].map(match => match[1].replace(/<[^>]*>/g, ''));
    assert.deepEqual(labels, ['← 全部项目', '工作台', '测试记录', '测试报告', '环境与登录']);
    assert.match(f.sideNav.innerHTML, /href="#\/projects\/project-merged\/auth"/);
    assert.doesNotMatch(f.sideNav.innerHTML, /用例库|href="#[^"]*\/cases"/);
    assert.equal((f.sideNav.innerHTML.match(/aria-current="page"/g) || []).length, 1);
    assert.match(f.sideNav.innerHTML, /href="#\/projects\/project-merged" aria-current="page"/);
  }
  const tabs = workspaceViewsHtml(project, 'cases', ['two', 'two', 'one']);
  assert.match(tabs, /id="workspace-cases"[^>]*aria-current="page"/);
  assert.match(tabs, />脚本与运行<\/a>/);
  assert.deepEqual(selectedIn(workspaceViewHref(project.project_id, 'scripts', ['two', 'two', 'one'])), ['two', 'one']);
  assert.equal(query(workspaceViewHref(project.project_id, 'cases', [])).has('selected'), true);
});

test('the case view keeps editing, review and export without duplicate generation or execution actions', async () => {
  const f = view(); await f.render();
  assert.match(f.html, /id="workspace-cases"[^>]*aria-current="page"/);
  assert.match(f.html, /批量核对所选用例/); assert.match(f.html, /导出所选/);
  assert.doesNotMatch(f.html, /<details[^>]*>[\s\S]*高级操作/);
  assert.doesNotMatch(f.html, /<(?:button|a)\b[^>]*>[^<]*(?:生成[^<]*脚本|运行[^<]*用例)/);
  assert.ok(!f.queries.some(selector => /generate|run-selected|automation-run|batch-run/.test(selector)),
    'removed advanced actions must not retain direct handler bindings');
  assert.deepEqual(f.effects, []); assert.deepEqual(f.reviews, []);
});

test('query selections replace stale cached IDs; check, uncheck and clear persist without reviving old scope', async () => {
  const f = view('#/projects/project-merged/cases?selected=one,foreign,one');
  f.state.selected.set(project.project_id, new Set(['three'])); await f.render();
  assert.deepEqual(f.selected(), ['one']);
  assert.equal(f.checks.find(input => input.caseId === 'one').checked, true);
  let two = f.checks.find(input => input.caseId === 'two'); two.checked = true; two.onchange();
  assert.deepEqual(f.selected(), ['one', 'two']); assert.deepEqual(selectedIn(f.location.hash), ['one', 'two']);
  assert.deepEqual(selectedIn(f.node('#workspace-scripts').href), ['one', 'two']);
  const one = f.checks.find(input => input.caseId === 'one'); one.checked = false; one.onchange();
  assert.deepEqual(f.selected(), ['two']); assert.deepEqual(selectedIn(f.location.hash), ['two']);
  f.node('#clear-selection').onclick();
  assert.deepEqual(f.selected(), []); assert.equal(query(f.location.hash).has('selected'), true);
  assert.equal(query(f.location.hash).get('selected'), '');
  f.node('#case-search').oninput({ target: { value: '用例' } });
  f.node('#next-page').onclick(); await f.render();
  assert.deepEqual(f.selected(), []); assert.ok(f.checks.every(input => !input.checked));
  assert.deepEqual(selectedIn(f.node('#workspace-scripts').href), []);
  assert.equal(query(f.node('#workspace-scripts').href).has('selected'), true);
});

test('confirmation without a return route preserves precisely the reviewed selection in the merged view', async () => {
  const f = view('#/projects/project-merged/cases?selected=two'); await f.render();
  f.node('#confirm-selected-content').onclick();
  assert.deepEqual([...f.reviews[0].ids], ['two']); assert.equal(f.reviews[0].isCurrent(), true);
  const updated = confirmed(['two']); await f.reviews[0].onConfirmed(updated);
  assert.equal(f.state.project, updated); assert.deepEqual(f.selected(), ['two']);
  assert.deepEqual(selectedIn(f.node('#workspace-scripts').href), ['two']);
  assert.match(f.html, /批量核对所选用例（0）/);
  assert.deepEqual(f.navigations, []);
});

for (const returnQuery of ['prepare=ui', 'prepare=ui&selected=']) test(`confirmation adds the reviewed scope when the return route has ${returnQuery.includes('selected') ? 'an empty scope' : 'no scope'}`, async () => {
  const back = `#/projects/project-merged?${returnQuery}`;
  const f = view(`#/projects/project-merged/cases?selected=two&return=${encodeURIComponent(back)}`);
  await f.render(); f.node('#confirm-selected-content').onclick(); await f.reviews[0].onConfirmed(confirmed(['two']));
  assert.equal(f.navigations.length, 1);
  assert.deepEqual(selectedIn(f.navigations[0]), ['two'], 'review must not return to an unbounded whole-project generation scope');
  assert.equal(query(f.navigations[0]).get('prepare'), 'ui');
});

for (const original of ['', 'one,two']) test(`confirmation restores the automation page selection ${original || '(none)'}`, async () => {
  const back = `#/projects/project-merged/automation?test_type=all&selected=${original}`;
  const f = view(`#/projects/project-merged/cases?selected=two&return=${encodeURIComponent(back)}`);
  await f.render(); f.node('#confirm-selected-content').onclick();
  assert.deepEqual([...f.reviews[0].ids], ['two']);
  await f.reviews[0].onConfirmed(confirmed(['two']));
  assert.equal(f.navigations.length, 1);
  assert.equal(query(f.navigations[0]).get('selected'), original);
  assert.equal(query(f.navigations[0]).get('test_type'), 'all');
});

test('confirmation preserves a frozen return scope containing ready siblings as well as the blocked reviewed case', async () => {
  const back = '#/projects/project-merged?prepare=ui&selected=one,two';
  const f = view(`#/projects/project-merged/cases?selected=two&return=${encodeURIComponent(back)}`);
  await f.render(); f.node('#confirm-selected-content').onclick();
  assert.deepEqual([...f.reviews[0].ids], ['two']);
  await f.reviews[0].onConfirmed(confirmed(['two']));
  assert.deepEqual(selectedIn(f.navigations[0]), ['one', 'two'], 'the already ready sibling must not be silently discarded');
});

test('review-all with no explicit selection seeds the current filter rather than a stale selection from another visit', async () => {
  const f = view(`#/projects/project-merged/cases?review=all&module=${encodeURIComponent('模板')}`);
  f.state.selected.set(project.project_id, new Set(['three'])); await f.render();
  assert.deepEqual(f.selected(), ['one', 'two']);
  assert.deepEqual([...f.reviews[0].ids], ['one', 'two']); assert.equal(f.reviews[0].isCurrent(), true);
  assert.equal(query(f.location.hash).has('review'), false);
  await f.reviews[0].onConfirmed(confirmed(['one', 'two']));
  assert.deepEqual(f.selected(), ['one', 'two']);
  assert.deepEqual(selectedIn(f.node('#workspace-scripts').href), ['one', 'two']);
});

test('the scripts view receives the selected cases and updates the cases-tab destination as selection changes', async t => {
  const saved = Object.fromEntries(['fetch', 'document', 'window', 'location'].map(key => [key, {
    exists: Object.hasOwn(globalThis, key), value: globalThis[key],
  }]));
  let dispose;
  t.after(() => {
    dispose?.();
    for (const [key, previous] of Object.entries(saved)) {
      if (previous.exists) globalThis[key] = previous.value; else delete globalThis[key];
    }
  });
  const f = view('#/projects/project-merged?selected=one,two'), requests = [], launches = [];
  const readyProject = confirmed(['one', 'two', 'three']);
  globalThis.document = f.document; globalThis.location = f.location;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url, options }); let body = {};
    if (url.split('?')[0].endsWith('/environment')) body = { ui: { id: 'ui-env', ready: true }, ui_environment_id: 'ui-env', backend: { id: 'be-env' } };
    else if (url.endsWith('/script-operations/preflight')) body = { items: JSON.parse(options.body).items.map(item => ({ ...item, state: 'QUEUED' })) };
    else if (url.endsWith('/batches/preflight')) body = { items: readyProject.cases.map(item => ({ case_id: item.case_id, case_version: 2, state: 'QUEUED' })) };
    else if (url.includes('/preparation')) body = { items: [], protocols: [] };
    else if (url.endsWith('/generation-batches')) body = { batches: [] };
    else if (url.endsWith('/script-operations')) body = { operations: [] };
    else if (url.endsWith('/backend')) body = { plans: [] };
    else throw Error(`Unexpected offline request: ${url}`);
    return { ok: true, status: 200, json: async () => body };
  };
  dispose = await renderProjectWorkflow({ project: readyProject, showPage: f.showPage,
    launchBatch: (...args) => launches.push(args), go() {} });
  assert.match(f.html, /id="workspace-scripts"[^>]*aria-current="page"/);
  assert.deepEqual(selectedIn(f.node('#workspace-cases').href), ['one', 'two']);
  let inputs = f.node('#pw-run-table').inputs;
  assert.deepEqual(inputs.filter(input => input.checked).map(input => input.dataset.pwCase), ['one', 'two']);
  const one = inputs.find(input => input.dataset.pwCase === 'one'); one.checked = false; one.onchange();
  assert.deepEqual(selectedIn(f.node('#workspace-cases').href), ['two']);
  inputs = f.node('#pw-run-table').inputs;
  const two = inputs.find(input => input.dataset.pwCase === 'two'); two.checked = false; two.onchange();
  assert.deepEqual(selectedIn(f.node('#workspace-cases').href), []);
  assert.equal(query(f.node('#workspace-cases').href).has('selected'), true);
  f.location.hash = f.node('#workspace-cases').href;
  f.state.selected.set(project.project_id, new Set(['three'])); await f.render(readyProject);
  assert.deepEqual(f.selected(), [], 'returning through an explicitly empty tab cannot resurrect a cached library scope');
  assert.deepEqual(launches, []);
  assert.ok(!requests.some(request => request.options.method === 'POST' && /\/script-operations$|\/generation-batches$/.test(request.url)));
});
