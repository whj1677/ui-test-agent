import { describeError, errorCode, errorDetailsHtml } from '../web-v2/error-messages.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { chromium } from '@playwright/test';
import ExcelJS from 'exceljs';
import { uploadCaseFile, ApiError } from '../web-v2/api.js';
import os from 'node:os';
import path from 'node:path';
import { CaseLibraryStore } from '../server/cases/store.mjs';
import { CaseLibraryManager } from '../server/cases/manager.mjs';
import { finalExpectedHtml, stripLeadingStepNumber } from '../web-v2/case-content-view.js';

// Exercise the real import renderer and handlers offline; no workbench or HTTP target is started.
const app = await fs.readFile(new URL('../web-v2/app.js', import.meta.url), 'utf8');
const source = app.slice(app.indexOf('const mappingLabels ='), app.indexOf('function fmtDate(')) +
  app.slice(app.indexOf('function short('), app.indexOf('function currentContent(')) +
  app.slice(app.indexOf('function draftFor('), app.indexOf('function resolveCaseVersion('));
function view() {
  const nodes = new Map(), requests = [], pages = [];
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { dataset:selector==='#import-view'?{projectId:'p'}:{}, isConnected:true, querySelectorAll:()=>[], value:'', open:false, disabled:false, innerHTML:'',
      addEventListener(name, listener) { this[name] = listener; } });
    return nodes.get(selector);
  };
  const context = vm.createContext({ describeError, errorCode, errorDetailsHtml, finalExpectedHtml, stripLeadingStepNumber, state:{importDrafts:new Map(),activeProjectId:'p'}, encodeURIComponent, AbortController, setTimeout, clearTimeout, confirm:()=>false, route:()=>({raw:'/projects/p/import'}),
    setBreadcrumb(){}, projectTabs(){return '';}, showPage(html){pages.push(html);}, toast(){}, messageFor:describeError,
    document:{querySelector:node,querySelectorAll:()=>[]},
    jsonOptions:body=>({method:'POST',body:JSON.stringify(body)}),
    mutate:async(path,options)=>{requests.push({path,body:JSON.parse(options.body)});return {preview_id:'preview-offline'};},
  });
  vm.runInContext(source, context);
  return {context,node,nodes,requests,pages};
}
function draft(overrides = {}) {
  return {upload:{upload_id:'upload-offline',source_type:'csv',file_name:'电价管理.csv',bytes:1234,sha256:'abc',
    workbook:{sheets:[{name:'电价管理',row_count:77,headers:['用例ID','用例名称','操作步骤','预期结果','实际结果'],
      suggested_mapping:{external_id:'用例ID',title:'用例名称',steps:'操作步骤',expected:'预期结果'},mapping_issues:[],...overrides}]}},
    preview:null,result:null};
}

test('file selection accepts CSV and links the fixed Excel template without confirming anything', () => {
  const {context,pages,requests}=view();
  context.renderImport({project_id:'p',name:'离线项目'});
  assert.match(pages.at(-1), /accept="\.csv,\.json"/);
  assert.match(pages.at(-1), /id="upload-local-excel"/);
  assert.match(pages.at(-1), /选择本机 Excel/);
  assert.match(pages.at(-1), /href="\/workspace\/test-case-template\.xlsx" download="测试用例模板\.xlsx"/);
  assert.match(pages.at(-1), /读取后先预览，再确认导入/);
  assert.deepEqual(requests, []);
});

test('native Excel selection shows waiting state and cancellation preserves an empty import', async () => {
  const {context,node,requests,pages}=view();
  let cancel;
  context.uploadLocalCaseFile=()=>new Promise((resolve,reject)=>{cancel=()=>reject(Error('REQUIREMENT_LOCAL_PICK_CANCELLED'));});
  context.renderImport({project_id:'p',name:'离线项目'});
  const selecting=node('#upload-local-excel').click();
  assert.match(node('#import-operation-status').textContent,/请在本机文件窗口选择 Excel/);
  assert.equal(context.state.importDrafts.get('p').busy,'local-upload');
  cancel(); await selecting;
  assert.equal(context.state.importDrafts.get('p').upload,null);
  assert.equal(context.state.importDrafts.get('p').busy,false);
  assert.match(pages.at(-1),/选择本机 Excel/);
  assert.deepEqual(requests,[]);
});

test('CSV decoding failure remains visible with actionable guidance until another file is chosen', async () => {
  const {context,node,pages}=view();
  const labelsStart=app.indexOf('const errorLabels =');
  const labelsEnd=app.indexOf('\n};',labelsStart)+3;
  const messageStart=app.indexOf('function messageFor(error)');
  const messageEnd=app.indexOf('\n',messageStart);
  vm.runInContext(app.slice(labelsStart,labelsEnd)+'\n'+app.slice(messageStart,messageEnd),context);
  context.uploadCaseFile=async()=>{const error=Error('CASE_CSV_ENCODING_UNSUPPORTED');error.code=error.message;throw error;};
  context.renderImport({project_id:'p',name:'合成项目'});
  node('#import-file').files=[{name:'cases.csv',size:40}];
  await node('#upload-file').click();
  assert.match(pages.at(-1), /role="alert" data-import-upload-error/);
  assert.match(pages.at(-1), /无法按 UTF-8 或 GB18030 读取/);
  assert.match(pages.at(-1), /检查文件编码及文件保护状态/);
  assert.match(pages.at(-1), /重新导出为 UTF-8 CSV/);
  assert.doesNotMatch(pages.at(-1).split('<details class="error-tech-details">')[0], /CASE_CSV_ENCODING_UNSUPPORTED/);
  assert.match(pages.at(-1), /<code>CASE_CSV_ENCODING_UNSUPPORTED<\/code>/);
  let removed=false;node('[data-import-upload-error]').remove=()=>{removed=true;};
  node('#import-file').files=[{name:'reexported.csv',size:30}];
  node('#import-file').change();
  assert.equal(removed,true);
  assert.equal(context.state.importDrafts.get('p').uploadError,null);
  assert.equal(node('#upload-file').disabled,false);
});

test('successful import stays successful when the subsequent project refresh times out', async () => {
  const {context,node,pages,requests}=view(), notices=[];
  const d=context.draftFor('p');d.upload={upload_id:'upload-one',file_name:'synthetic.csv',source_type:'csv'};
  d.preview={preview_id:'preview-one',summary:{NEW:1,DUPLICATE:0,CONFLICT:0,PENDING_CLARIFICATION:0,UNIMPORTABLE:0},items:[]};
  const result={added:1,skipped_duplicate:0,skipped_conflict:0,skipped_unimportable:0,imported_case_ids:['case-one']};
  context.mutate=async(path,options)=>{requests.push({path,body:JSON.parse(options.body)});return {project:{project_id:'p',imports:[{preview_id:'preview-one',result}]},result,idempotent:false};};
  context.loadProject=async(_id,isCurrent)=>{assert.equal(isCurrent(),true);throw Error('CASE_PROJECT_READ_TIMEOUT');};
  context.toast=(...args)=>notices.push(args);context.renderImport({project_id:'p',name:'合成项目'});
  await node('#confirm-import').click();
  assert.equal(requests.length,1);assert.match(requests[0].path,/imports\/preview-one\/confirm$/);
  assert.match(pages.at(-1),/导入确认已完成/);assert.match(pages.at(-1),/本次新增 1 条/);
  assert.match(notices.at(-1)[0],/导入已保存，但项目数据刷新失败/);assert.equal(d.busy,false);
});

function importConfirmFixture(){
  const v=view(),d=v.context.draftFor('p');d.upload={upload_id:'upload-one',file_name:'synthetic.csv',source_type:'csv'};
  d.preview={preview_id:'preview-one',summary:{NEW:0,DUPLICATE:0,CONFLICT:1,PENDING_CLARIFICATION:0,UNIMPORTABLE:0},items:[{
    candidate_key:'conflict-one',classification:'CONFLICT',content:{external_id:'SYN',title:'合成',steps:[]},source_location:{sheet:'S',row:2},issues:[],
  }]};
  const choices=[{dataset:{conflict:'conflict-one'},value:'IMPORT_COPY',addEventListener(name,handler){this[name]=handler;}}],notices=[];
  v.context.document.querySelectorAll=selector=>selector==='[data-conflict]'?choices:[];
  v.context.toast=(...args)=>notices.push(args);v.context.loadProject=async()=>({project_id:'p'});
  return {...v,d,choices,notices};
}
function confirmResponse(idempotent=false){
  const result={added:1,skipped_duplicate:0,skipped_conflict:0,skipped_unimportable:0,imported_case_ids:['case-one'],scripts_added:0,scripts_skipped:0};
  return {project:{project_id:'p',imports:[{preview_id:'preview-one',result:{...result}}]},result,idempotent};
}

test('unknown confirm response keeps preview and original decisions; explicit retry uses the identical identity and choices',async()=>{
  const f=importConfirmFixture(),sent=[];let calls=0;
  f.context.mutate=async(path,options)=>{sent.push({path,body:options.body});if(++calls===1)throw new ApiError('WORKBENCH_UNREACHABLE',0);return confirmResponse(true);};
  f.context.renderImport({project_id:'p',name:'合成项目'});await f.node('#confirm-import').click();
  assert.equal(f.d.result,null);assert.equal(f.d.confirmUncertain.previewId,'preview-one');assert.equal(f.d.confirmUncertain.decisions['conflict-one'],'IMPORT_COPY');
  assert.match(f.pages.at(-1),/结果暂未确认，可能已保存/);assert.match(f.pages.at(-1),/重试确认原预览/);assert.match(f.pages.at(-1),/查看项目用例/);
  assert.match(f.pages.at(-1),/data-conflict="conflict-one" disabled/);assert.doesNotMatch(f.pages.at(-1),/确认导入前不会新增用例/);
  f.choices[0].value='SKIP';await f.node('#confirm-import').click();
  assert.equal(sent.length,2);assert.equal(sent[0].path,sent[1].path);assert.equal(sent[0].body,sent[1].body);
  assert.match(f.pages.at(-1),/导入确认已完成/);assert.equal(f.d.result.idempotent,true);assert.equal(f.d.confirmUncertain,null);
});

test('malformed success response remains unknown and can retry the same preview',async()=>{
  const f=importConfirmFixture(),sent=[];f.context.mutate=async(path,options)=>{sent.push({path,body:options.body});return sent.length===1?{}:confirmResponse(true);};
  f.context.renderImport({project_id:'p',name:'合成项目'});await f.node('#confirm-import').click();
  assert.equal(f.d.result,null);assert.equal(f.d.confirmUncertain.previewId,'preview-one');assert.match(f.pages.at(-1),/结果暂未确认/);
  await f.node('#confirm-import').click();assert.equal(sent[0].path,sent[1].path);assert.equal(f.d.result.idempotent,true);
});

test('a known rejection is explained without claiming the import may have saved; an earlier unknown remains unknown',async()=>{
  const f=importConfirmFixture();f.context.mutate=async()=>{throw new ApiError('CASE_IMPORT_PREVIEW_STALE',409);};
  f.context.renderImport({project_id:'p',name:'合成项目'});await f.node('#confirm-import').click();
  assert.equal(f.d.confirmUncertain,null);assert.equal(f.d.result,null);assert.match(f.notices.at(-1)[0],/重新生成预览/);assert.doesNotMatch(f.notices.at(-1)[0],/CASE_IMPORT_PREVIEW_STALE/);
  f.d.confirmUncertain={previewId:'preview-one',decisions:{'conflict-one':'IMPORT_COPY'}};f.context.renderImport({project_id:'p',name:'合成项目'});
  await f.node('#confirm-import').click();assert.equal(f.d.confirmUncertain.previewId,'preview-one');assert.match(f.notices.at(-1)[0],/重试被拒绝/);assert.match(f.notices.at(-1)[0],/此前导入结果仍未确认/);
});

test('uncertain confirmation survives leaving the page while the response is lost',async()=>{
  const f=importConfirmFixture();let reject;f.context.mutate=()=>new Promise((_,fail)=>{reject=fail;});
  let raw='/projects/p/import';f.context.route=()=>({raw});f.context.renderImport({project_id:'p',name:'合成项目'});
  const pending=f.node('#confirm-import').click(),paintCount=f.pages.length;raw='/projects/else/cases';f.context.state.activeProjectId='else';
  reject(new ApiError('WORKBENCH_UNREACHABLE',0));await pending;
  assert.equal(f.pages.length,paintCount);assert.equal(f.d.confirmUncertain.previewId,'preview-one');
  raw='/projects/p/import';f.context.state.activeProjectId='p';f.context.renderImport({project_id:'p',name:'合成项目'});
  assert.match(f.pages.at(-1),/结果暂未确认/);assert.match(f.pages.at(-1),/重试确认原预览/);
});

test('hung confirmation times out, aborts the request and keeps the same preview for manual retry',async()=>{
  const f=importConfirmFixture();let expire,signal;f.context.setTimeout=(fn,ms)=>{assert.equal(ms,120000);expire=fn;return 1;};f.context.clearTimeout=()=>{};
  f.context.mutate=(_path,options)=>{signal=options.signal;return new Promise(()=>{});};
  f.context.renderImport({project_id:'p',name:'合成项目'});const pending=f.node('#confirm-import').click();expire();await pending;
  assert.equal(signal.aborted,true);assert.equal(f.d.confirmUncertain.previewId,'preview-one');assert.match(f.pages.at(-1),/结果暂未确认/);
});

test('confirmation validation accepts real manager results, including idempotent replay, and rejects incomplete identity or counts',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'case-confirm-shape-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const store=new CaseLibraryStore(root);await store.init();const manager=new CaseLibraryManager(store);
  const project=await manager.createProject({name:'合成',description:''});
  const workbook=new ExcelJS.Workbook();
  await workbook.xlsx.load(await fs.readFile(new URL('../web-v2/test-case-template.xlsx',import.meta.url)));
  const input=workbook.getWorksheet('用例填写'), guide=workbook.getWorksheet('填写示例与说明');
  for (const row of [3,4]) input.getRow(row-1).values=guide.getRow(row).values;
  const bytes=Buffer.from(await workbook.xlsx.writeBuffer());
  const upload=await manager.upload({fileName:'synthetic.xlsx',contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',body:bytes});
  const preview=await manager.preview(project.project_id,{upload_id:upload.upload_id,sheet_name:input.name});
  assert.equal(preview.summary.NEW,2);
  assert.deepEqual(preview.items.map(item=>item.root_source.expected_mode),[undefined,'FINAL']);
  assert.equal(preview.items[0].content.steps.length,4);
  assert.equal(preview.items[1].content.steps[0].action,guide.getCell('F4').value);
  assert.equal(preview.items[1].content.steps[0].expected,guide.getCell('G4').value);
  const first=await manager.confirm(project.project_id,preview.preview_id),retry=await manager.confirm(project.project_id,preview.preview_id);
  assert.equal(first.result.added,2);
  const f=view();assert.equal(f.context.confirmedImportResult(first,project.project_id,preview.preview_id),true);
  assert.equal(retry.idempotent,true);assert.equal(f.context.confirmedImportResult(retry,project.project_id,preview.preview_id),true);
  assert.equal(f.context.confirmedImportResult({},project.project_id,preview.preview_id),false);
  assert.equal(f.context.confirmedImportResult(first,'wrong-project',preview.preview_id),false);
  assert.equal(f.context.confirmedImportResult(first,project.project_id,'wrong-preview'),false);
  assert.equal(f.context.confirmedImportResult({...first,result:{...first.result,added:99}},project.project_id,preview.preview_id),false);
});

test('an unknown confirmation cannot discard its preview without an explicit confirmation',async()=>{
  const f=importConfirmFixture();f.context.mutate=async()=>{throw new ApiError('WORKBENCH_UNREACHABLE',0);};
  f.context.renderImport({project_id:'p',name:'合成项目'});await f.node('#confirm-import').click();
  assert.match(f.pages.at(-1),/不要刷新或关闭页面/);assert.equal(f.d.confirmUncertain.previewId,'preview-one');
  f.node('#redo-preview').click();assert.equal(f.d.preview.preview_id,'preview-one');assert.equal(f.d.confirmUncertain.previewId,'preview-one');
  f.node('#replace-file-preview').click();assert.equal(f.d.preview.preview_id,'preview-one');assert.equal(f.d.confirmUncertain.previewId,'preview-one');
  f.context.confirm=()=>true;f.node('#replace-file-preview').click();assert.equal(f.d.preview,null);assert.equal(f.d.confirmUncertain,null);
});

test('a known error code with the wrong or missing HTTP status remains an unknown result',async()=>{
  for(const error of [new ApiError('CASE_IMPORT_PREVIEW_STALE',500),Error('CASE_IMPORT_PREVIEW_STALE'),Error('unexpected')]){
    const f=importConfirmFixture();f.context.mutate=async()=>{throw error;};f.context.renderImport({project_id:'p',name:'合成项目'});
    await f.node('#confirm-import').click();assert.equal(f.d.confirmUncertain.previewId,'preview-one');assert.match(f.pages.at(-1),/结果暂未确认/);
  }
});

function importUnloadProbe(state){
  const start=app.indexOf('function isDirty()'),end=app.indexOf('let projectListReadSequence',start),events=new Map();
  const context=vm.createContext({state,hasExecutionFeedbackDraft:()=>false,window:{addEventListener:(name,fn)=>events.set(name,fn)},
    document:{addEventListener(){}},location:{hash:'#/projects/p/import'},confirm:()=>{throw Error('in-app navigation must not prompt');},render(){}});
  vm.runInContext(app.slice(start,end),context);
  return {context,warning(){const event={prevented:false,preventDefault(){this.prevented=true;},returnValue:undefined};events.get('beforeunload')(event);return event.prevented;}};
}

test('in-flight import blocks browser unload, successful completion clears it, and in-app navigation remains available',async()=>{
  const f=importConfirmFixture();let resolve;f.context.mutate=()=>new Promise(yes=>{resolve=yes;});
  f.context.renderImport({project_id:'p',name:'合成项目'});const pending=f.node('#confirm-import').click();
  const probe=importUnloadProbe(f.context.state);assert.equal(f.d.busy,'confirm');assert.equal(probe.warning(),true);
  assert.equal(probe.context.go('#/projects/p/cases'),true);assert.equal(f.d.preview.preview_id,'preview-one');
  resolve(confirmResponse());await pending;assert.equal(f.d.busy,false);assert.equal(f.d.confirmUncertain,null);assert.equal(probe.warning(),false);
});

test('known import rejection clears unload warning but unknown failure keeps it',async()=>{
  for(const [error,expected] of [[new ApiError('CASE_IMPORT_PREVIEW_STALE',409),false],[new ApiError('WORKBENCH_UNREACHABLE',0),true]]){
    const f=importConfirmFixture();let reject;f.context.mutate=()=>new Promise((_,fail)=>{reject=fail;});
    f.context.renderImport({project_id:'p',name:'合成项目'});const pending=f.node('#confirm-import').click();const probe=importUnloadProbe(f.context.state);
    assert.equal(probe.warning(),true);reject(error);await pending;assert.equal(f.d.busy,false);assert.equal(probe.warning(),expected);
    if(expected){assert.equal(f.d.confirmUncertain.previewId,'preview-one');assert.equal(probe.context.go('#/projects/p/cases'),true);}
  }
});

test('complete backend suggestions default to a closed mapping panel and never use historical results', () => {
  const {context}=view(), input=draft(), html=context.renderMappingStage(input);
  assert.match(html, /77 行 · 3\/3 个必需列已对应/);
  assert.match(html, /<details class="import-mapping" id="mapping-details" >/);
  assert.equal(input.mapping.external_id,'用例ID');
  assert.equal(input.mapping.expected,'预期结果');
  assert.equal(input.mapping.status,'');
  assert.ok(!Object.values(input.mapping).includes('实际结果'));
  assert.equal(input.preview,null);
});

test('preview distinguishes source clarification from later case content review even when none need clarification', () => {
  const {context}=view();
  const html=context.renderPreviewStage({preview:{summary:{NEW:1,DUPLICATE:0,CONFLICT:0,PENDING_CLARIFICATION:0,UNIMPORTABLE:0},items:[{
    content:{external_id:'TC-1',title:'完整来源',steps:[{action:'打开',expected:'看到首页'}]},
    classification:'NEW',candidate_key:'c',source_location:{sheet:'用例',row:2},issues:[],
  }]}});
  const text=html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ');
  assert.match(text,/待澄清/);
  assert.match(text,/内容待确认|正文待确认/);
  // Zero source ambiguities must not read as zero later reviews. Ordinary new
  // cases can retain an explicitly confirmed source status; others need review.
  assert.match(text,/新增用例中[^。]*内容待确认[^。]*仍需核对/);
  assert.match(text,/(?:内容|正文)待确认[^。；]*(?:核对|审核|确认)/);
  assert.match(text,/来源[^。；]*(?:已确认|确认状态)[^。；]*(?:保留|状态)|来源[^。；]*保留[^。；]*已确认/);
  assert.doesNotMatch(text,/待澄清\s*0[^。；]*(?:均已确认|无需确认|无需审核)/);
});

test('assistant Excel case type suggestion remains selected and is submitted for import preview', async () => {
  const {context,node,requests}=view();
  const input=draft({headers:['用例编号','标题','操作步骤','预期结果','用例层级'],
    suggested_mapping:{external_id:'用例编号',title:'标题',steps:'操作步骤',expected:'预期结果',case_type:'用例层级'}});
  const html=context.renderMappingStage(input);
  assert.equal(input.mapping.case_type,'用例层级');
  assert.match(html,/data-map="case_type"[\s\S]*?value="用例层级" selected/);
  context.renderImport=()=>{};
  context.bindImport({project_id:'p'},input,2);
  await node('#create-preview').click({currentTarget:node('#create-preview')});
  assert.equal(requests.length,1);
  assert.equal(requests[0].body.mapping.case_type,'用例层级');
});

test('missing and ambiguous suggestions stay unselected, open the panel, and explain the exact column issue', () => {
  const {context}=view();
  const input=draft({headers:['用例ID','标题','用例名称','操作步骤'],suggested_mapping:{external_id:'用例ID',steps:'操作步骤'},
    mapping_issues:[{code:'MAPPING_AMBIGUOUS',field:'title',headers:['标题','用例名称']}]});
  const html=context.renderMappingStage(input);
  assert.equal(input.mapping.title,'');
  assert.match(html, /id="mapping-details" open/);
  assert.match(html, /还需选择 标题/);
  assert.match(html, /标题对应多个原表列（标题、用例名称），请手动选择/);
  const conflict=context.renderMappingStage(draft({mapping_issues:[{code:'MAPPING_HEADER_CONFLICT',header:'标题',fields:['title','module']}]}));
  assert.match(conflict,/id="mapping-details" open/);
  assert.match(conflict,/同时匹配标题、模块/);
});

test('an explicit empty suggestion is authoritative, while old workbook exact headers remain compatible', () => {
  const {context}=view();
  const empty=draft({headers:['用例编号','标题','步骤'],suggested_mapping:{}});
  context.renderMappingStage(empty);assert.equal(empty.mapping.external_id,'');
  const old=draft({headers:['用例编号','标题','步骤'],suggested_mapping:undefined});old.upload.source_type='xlsx';
  context.renderMappingStage(old);assert.equal(old.mapping.external_id,'用例编号');assert.equal(old.mapping.steps,'步骤');
});

test('sheet changes clear previous manual choices and apply only the new sheet suggestions', () => {
  const {context,node}=view(), input=draft();
  input.upload.workbook.sheets.push({name:'第二表',row_count:1,headers:['ID','Title','Steps'],
    suggested_mapping:{external_id:'ID',title:'Title',steps:'Steps'},mapping_issues:[]});
  context.renderMappingStage(input);input.mapping.title='人工选择';input.mappingOpen=true;
  context.renderImport=()=>context.renderMappingStage(input);
  context.bindImport({project_id:'p'},input,2);
  node('#sheet-select').change({target:{value:'第二表'}});
  assert.equal(input.mapping.title,'Title');assert.equal(input.mapping.steps,'Steps');assert.equal(input.mappingOpen,null);
});

test('CSV and generic Excel submit the expectation mode, native Excel and JSON retain their original branch', async () => {
  for (const type of ['csv','xlsx','native','case-package']) {
    const {context,node,requests}=view(), input=draft();
    input.upload.source_type=type==='native'?'xlsx':type;
    if(type==='native')input.upload.workbook_export_format='workbench/case-xlsx-v1';
    if(type==='case-package')input.upload.package={package_id:'pkg',case_count:1};
    const html=context.renderMappingStage(input);context.renderImport=()=>{};
    assert.equal(html.includes('id="expected-mode"'), ['csv','xlsx'].includes(type));
    context.bindImport({project_id:'p'},input,2);
    await node('#create-preview').click({currentTarget:node('#create-preview')});
    assert.equal(requests.length,1);assert.match(requests[0].path,/\/imports\/preview$/);
    assert.equal(requests[0].body.upload_id,'upload-offline');
    if(['csv','xlsx'].includes(type)) {
      assert.equal(requests[0].body.sheet_name,'电价管理');assert.equal(requests[0].body.mapping.title,'用例名称');
      assert.equal(requests[0].body.expected_mode,'AUTO');
    } else assert.deepEqual(requests[0].body,{upload_id:'upload-offline'});
    assert.equal(input.result,null);assert.equal(input.preview.preview_id,'preview-offline');
  }
});

test('expectation choice persists across preview edits and resets when changing sheet or file', async () => {
  const {context,node,requests}=view(), input=draft();
  input.upload.workbook.sheets.push({...input.upload.workbook.sheets[0],name:'第二表'});
  const project = {project_id:'p'};
  context.renderImport=()=>context.renderMappingStage(input);
  assert.match(context.renderMappingStage(input), /多步操作只填一行无编号预期/);
  context.bindImport(project,input,2);
  node('#expected-mode').change({target:{value:'FINAL'}});
  assert.match(node('#expected-mode-help').textContent,/最终预期可以有多行/);
  await node('#create-preview').click();
  assert.equal(requests[0].body.expected_mode,'FINAL');
  input.preview.items=[];
  context.bindImport(project,input,3);
  node('#redo-preview').click();
  assert.match(context.renderMappingStage(input),/value="FINAL" selected/);
  node('#sheet-select').change({target:{value:'第二表'}});
  assert.equal(input.expectedMode,'AUTO');
  node('#expected-mode').change({target:{value:'PER_STEP'}});
  assert.match(node('#expected-mode-help').textContent,/按顶层步骤序号合并项目符号和多行续写/);
  await node('#create-preview').click();
  assert.equal(requests[1].body.expected_mode,'PER_STEP');
  context.resetImportDraft(input);
  assert.equal(input.expectedMode,'AUTO');
});

test('preview shows one escaped final expectation after all actions and leaves ordinary pairs intact', () => {
  const {context}=view();
  const steps=[{order:1,action:'1. 打开 <列表>\n2. 搜索 A&B',expected:'仅显示 A&B\n总数 <2'}];
  const root_source={expected_mode:'FINAL'};
  const html=context.importPreviewSteps({content:{steps},root_source});
  assert.match(html,/按顺序执行/);
  assert.match(html,/打开 &lt;列表&gt;\n2. 搜索 A&amp;B/);
  assert.match(html,/最终预期/);
  assert.equal(html.split('仅显示 A&amp;B\n总数 &lt;2').length,2);
  assert.doesNotMatch(html,/缺失|待确认|<列表>/);
  assert.equal(finalExpectedHtml(steps,root_source), html);
  assert.equal(finalExpectedHtml(steps,{}), '');
  const allClear = context.renderPreviewStage({preview:{summary:{NEW:1,DUPLICATE:0,CONFLICT:0,PENDING_CLARIFICATION:0,UNIMPORTABLE:0},items:[
    {classification:'NEW',candidate_key:'row-1',source_location:{row:2},content:{steps},root_source},
  ]}});
  assert.match(allClear,/1 条用例只核对最终预期/);
  assert.doesNotMatch(allClear,/import-preview-info warning|此用例没有随包脚本/);
  assert.doesNotMatch(context.importPreviewSteps({content:{steps:[{action:'查看',expected:'有结果'},{action:'重置',expected:'清空'}]}}),/最终预期/);
});

test('raw source fields are escaped, collapsed, and kept outside expected results in preview and detail', () => {
  const {context}=view();
  const fields={'<img src=x onerror=alert(1)>':'<script>danger()</script>','实际结果':'历史通过 & 未复测'};
  const raw=context.originalSourceFieldsHtml({source_fields:fields});
  assert.match(raw,/<details class="import-source-fields">/);assert.doesNotMatch(raw,/<script>|<img/);
  assert.match(raw,/&lt;script&gt;danger\(\)&lt;\/script&gt;/);assert.match(raw,/历史通过 &amp; 未复测/);
  assert.equal(context.originalSourceFieldsHtml({}), '');
  const html=context.renderPreviewStage({preview:{summary:{NEW:0,DUPLICATE:0,CONFLICT:0,PENDING_CLARIFICATION:1,UNIMPORTABLE:0},items:[{
    content:{external_id:'TC-1',title:'用例',steps:[{action:'打开',expected:''}]},classification:'PENDING_CLARIFICATION',candidate_key:'c',
    source_location:{sheet:'表',row:2},root_source:{source_fields:fields},issues:[]}]}});
  assert.match(html,/预期：（缺失，导入后保持待确认）/);
  assert.match(html,/原表信息（实际结果仅为历史记录）/);
  assert.match(html,/不代表本次测试结果或内容确认状态/);
  assert.match(app,/originalSourceFieldsHtml\(item\.root_source\)/);
});

test('all mapping labels and issue text are escaped before becoming HTML', () => {
  const {context}=view(), bad='<svg onload=alert(1)>';
  const input=draft({headers:[bad,'Title','Steps'],suggested_mapping:{external_id:bad,title:'Title',steps:'Steps'},
    mapping_issues:[{code:'MAPPING_AMBIGUOUS',field:'title',headers:[bad]}]});
  const html=context.renderMappingStage(input);assert.doesNotMatch(html,/<svg/);assert.match(html,/&lt;svg onload=alert\(1\)&gt;/);
});

test('CSV upload uses text/csv, preserves the file body, and retains JSON/XLSX media types', async () => {
  const originalFetch=globalThis.fetch,calls=[];
  globalThis.fetch=async(path,options)=>{calls.push({path,options});return {ok:true,json:async()=>({upload_id:'uploaded'})};};
  try {
    for(const [name,mime] of [['电价.CSV','text/csv'],['cases.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],['cases.json','application/json']]) {
      const file={name,size:100};assert.equal((await uploadCaseFile(file)).upload_id,'uploaded');
      assert.equal(calls.at(-1).options.headers['content-type'],mime);assert.equal(calls.at(-1).options.body,file);
      assert.equal(decodeURIComponent(calls.at(-1).options.headers['x-file-name']),name);
    }
    await assert.rejects(uploadCaseFile({name:'cases.txt',size:100}),{code:'CASE_UPLOAD_TYPE_UNSUPPORTED'});
    await assert.rejects(uploadCaseFile({name:'cases.csv',size:10*1024*1024+1}),{code:'CASE_UPLOAD_SIZE_INVALID'});
    assert.equal(calls.length,3);
  } finally {globalThis.fetch=originalFetch;}
});

test('offline browser keeps recognized columns folded, preserves manual adjustments through preview, and reopens an ambiguous sheet', async () => {
  const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  try {
    const page=await browser.newPage();await page.route('**/*',route=>route.abort());
    await page.setContent('<main id="app"></main>');
    await page.addStyleTag({content:await fs.readFile(new URL('../web-v2/product.css', import.meta.url), 'utf8')});
    const input=draft();input.upload.workbook.sheets[0].headers.push('标题补充');
    input.upload.workbook.sheets.push({name:'冲突表',row_count:1,headers:['编号','标题','名称','步骤'],
      suggested_mapping:{external_id:'编号',steps:'步骤'},mapping_issues:[{code:'MAPPING_AMBIGUOUS',field:'title',headers:['标题','名称']}]});
    const preview={preview_id:'offline-preview',summary:{NEW:0,DUPLICATE:0,CONFLICT:0,PENDING_CLARIFICATION:1,UNIMPORTABLE:0},items:[{
      content:{external_id:'TC-1',title:'用例',steps:[{order:1,action:'1. 打开\n  • 核对筛选区',expected:''}]},classification:'PENDING_CLARIFICATION',candidate_key:'c',
      source_location:{sheet:'电价管理',row:2},root_source:{source_fields:{'实际结果':'历史通过 <script>window.rawExecuted=true</script>'}},issues:[]}]};
    await page.addScriptTag({content:`
      const state={importDrafts:new Map([['p',${JSON.stringify(input)}]]),activeProjectId:'p'};
      const route=()=>({raw:'/projects/p/import'});
      const setBreadcrumb=()=>{},projectTabs=()=>'',toast=()=>{},messageFor=e=>e.message;
      const showPage=html=>document.querySelector('#app').innerHTML=html;
      const jsonOptions=body=>({method:'POST',body:JSON.stringify(body)});
      window.importTestCalls=[];
      const mutate=async(path,options)=>{window.importTestCalls.push({path,body:JSON.parse(options.body)});return ${JSON.stringify(preview)};};
      ${finalExpectedHtml.toString()}
      ${stripLeadingStepNumber.toString()}
      ${source}
      renderImport({project_id:'p',name:'离线项目'});
    `});
    assert.equal(await page.locator('#mapping-details').evaluate(node=>node.open),false);
    assert.equal(await page.locator('[data-map="title"]').isVisible(),false);
    await page.locator('#mapping-details > summary').click();
    await page.locator('[data-map="title"]').selectOption('标题补充');
    assert.match(await page.locator('#mapping-summary').innerText(),/标题 ← 标题补充/);
    await page.locator('#create-preview').click();await page.locator('#confirm-import').waitFor();
    const calls=await page.evaluate(()=>window.importTestCalls);
    assert.equal(calls.length,1);assert.match(calls[0].path,/\/preview$/);assert.equal(calls[0].body.mapping.title,'标题补充');
    const stepAction=page.locator('.preview-item li strong');
    assert.equal(await stepAction.innerText(),'打开\n  • 核对筛选区');
    assert.equal(await stepAction.evaluate(node=>getComputedStyle(node).whiteSpace),'pre-wrap');
    assert.equal(await page.locator('.import-source-fields').evaluate(node=>node.open),false);
    await page.locator('.import-source-fields > summary').click();
    assert.match(await page.locator('.import-source-fields').innerText(),/历史通过 <script>/);
    assert.equal(await page.evaluate(()=>window.rawExecuted),undefined);
    await page.locator('#redo-preview').click();
    assert.equal(await page.locator('[data-map="title"]').inputValue(),'标题补充');
    assert.equal(await page.locator('#mapping-details').evaluate(node=>node.open),true);
    await page.locator('#sheet-select').selectOption('冲突表');
    assert.equal(await page.locator('#mapping-details').evaluate(node=>node.open),true);
    assert.equal(await page.locator('[data-map="title"]').inputValue(),'');
    assert.match(await page.locator('#mapping-details').innerText(),/对应多个原表列/);
    assert.equal(await page.evaluate(()=>window.importTestCalls.length),1);
  } finally {await browser.close();}
});
