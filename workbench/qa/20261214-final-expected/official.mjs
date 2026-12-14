// Connect only to the running official workbench. "prepare" creates a new,
// synthetic QA project. No other mode creates projects or edits existing ones.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import ExcelJS from 'exceljs';
import { assessServiceActivity } from '../../server/service-activity.mjs';
import { sourceFingerprint } from '../../server/service-identity.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const origin = 'http://127.0.0.1:4322';
const mode = process.argv[2];
assert(['prepare','native','csv','multiline','verify'].includes(mode));
const get = async route => {
  const res = await fetch(origin + route, {redirect:'error',signal:AbortSignal.timeout(20000)});
  assert.equal(res.status,200,route);
  return res.json();
};
const [health, source] = await Promise.all([get('/api/health'), sourceFingerprint(path.resolve(dir,'../../..'))]);
assert.equal(health.service,'approved-test-workbench');
assert.equal(health.status,'ready');
assert.deepEqual(assessServiceActivity(health), {busy:false,reasons:[],confirmable:true});
assert.equal(health.service_identity.source_sha256,source.source_sha256);
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sessionPath = path.join(dir,'session.json');
const name='REQ-0047 · 最终预期导入验证';
const description='仅使用合成数据，验证多步操作共享最终预期与逐步预期。不调用模型。';
if (mode==='prepare') {
  const {projects} = await get('/api/case-library/projects');
  assert(!projects.some(row=>row.name===name));
  const prior=projects.map(fingerprint).sort();
  const previous=await fs.readFile(sessionPath,'utf8').catch(error=>{if(error.code!=='ENOENT') throw error;});
  if(previous) assert.deepEqual(prior,JSON.parse(previous).prior);
  const created=await fetch(origin+'/api/case-library/projects',{method:'POST',redirect:'error',
    headers:{origin,'content-type':'application/json'},body:JSON.stringify({name,description})});
  assert.equal(created.status,201);
  const {project_id}=await created.json();
  await fs.writeFile(sessionPath,JSON.stringify({project_id,name,description,prior,
    configuration:health.service_identity.configuration_sha256,root:health.service_identity.data_root_sha256},null,2)+'\n');
  console.log('prepared',project_id,'original projects',prior.length);
  process.exit(0);
}
const session = JSON.parse(await fs.readFile(sessionPath,'utf8'));
const id = session.project_id;
const projectPath = '/api/case-library/projects/' + id;
const project = await get(projectPath);
assert.equal(health.service_identity.configuration_sha256,session.configuration);
assert.equal(health.service_identity.data_root_sha256,session.root);
assert.equal(project.name,name);
assert.equal(project.description,description);
assert(project.cases.every(row=>/^QA47-/.test(row.external_id)));
const checkProjects = async () => {
  const data = await get('/api/case-library/projects');
  assert.deepEqual(data.projects.filter(p=>p.project_id!==id).map(fingerprint).sort(),session.prior);
};
await checkProjects();
const browser = await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
const page = await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN',reducedMotion:'reduce'});
page.setDefaultTimeout(12000);
const errors = [];
page.on('pageerror',error=>errors.push(error.message));
const response = suffix=>page.waitForResponse(res=>res.url().endsWith(suffix) && res.request().method()==='POST', {timeout:320000});
const locator = selector=>page.locator(selector);
const shot = async label=>{
  await page.evaluate(()=>document.fonts.ready);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth > innerWidth+2),false);
  await page.screenshot({path:path.join(dir,mode+'-'+label+'.png'),animations:'disabled'});
};
const preview = async expectedMode=>{
  await locator('#expected-mode').selectOption(expectedMode);
  const read = response('/imports/preview');
  await locator('#create-preview').click();
  const res = await read;
  assert.equal(res.status(),201);
  const result = await res.json();
  assert.equal(result.source_detail.expected_mode,expectedMode);
  await locator('#confirm-import').waitFor();
  console.log('preview',expectedMode,result.preview_id,result.summary);
  return result;
};
const redo = async () => {await locator('#redo-preview').click();await locator('#expected-mode').waitFor();};
const goto = async section => page.goto(origin+'/workspace/#/projects/'+id+'/'+section);
const testActions = '1. 打开订单列表\n2. 输入订单号 A-021\n3. 点击查询';
const testResult = '列表只显示订单 A-021';
const multiResult = '列表只显示订单 A-021\n共 1 条记录';
const externalId = 'QA47-'+mode.toUpperCase();
const current = row=>row.versions.find(v=>v.version===row.current_version).content;
try {
  if (mode !== 'verify') {
    await goto('import');
    await locator('#upload-local-excel').waitFor();
    await shot('entry');
    if (mode === 'native') {
      const download = page.waitForEvent('download');
      await locator('a[download]').click();
      const file = await download;
      assert.equal(file.suggestedFilename(),'测试用例模板.xlsx');
      const bytes = await fs.readFile(await file.path());
      assert.deepEqual(bytes, await fs.readFile(path.resolve(dir,'../../web-v2/test-case-template.xlsx')));
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(bytes);
      const sheet = workbook.getWorksheet('用例填写');
      assert.equal(sheet.getCell('G1').value,'预期结果');
      sheet.getRow(2).values=[externalId,'按订单号查询','订单','已打开首页','订单号 A-021',testActions,testResult,'待确认','P1','主流程','历史通过','UI'];
      sheet.getRow(3).values=['QA47-STEP','清空查询条件','订单','已打开列表','订单号 A-021','输入订单号\n点击重置','输入框显示 A-021\n输入框已清空','待确认','P1','主流程','','UI'];
      const xlsx = path.join(dir,'case-input.xlsx');
      await workbook.xlsx.writeFile(xlsx);
      console.log('waiting for local file',xlsx);
      const selected = response('/api/case-library/uploads/local');
      await locator('#upload-local-excel').click();
      const res = await selected;
      if (!res.ok()) throw Error('local reader '+res.status()+' '+await res.text());
      const upload=await res.json();
      assert.equal(upload.file_name,'case-input.xlsx');
      console.log('Excel selected',upload.upload_id,upload.source_type,upload.reading?.method);
    } else {
      const csv='\uFEFF用例编号,用例标题,操作步骤,预期结果,用例层级,实际结果\r\n'+
        externalId+',订单检索,"'+testActions+'","'+(mode==='multiline'?multiResult:testResult)+'",UI,历史未通过\r\n'+
        (mode==='csv'?'QA47-MISSING,无预期,"打开列表\n选择订单",,UI,通过\r\nQA47-INVALID,无步骤,,列表已打开,UI,通过\r\n':'');
      await locator('#import-file').setInputFiles({name:mode+'.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
      const uploaded = response('/api/case-library/uploads');
      await locator('#upload-file').click();
      const res = await uploaded;
      assert.equal(res.status(),201);
      console.log('CSV selected',(await res.json()).upload_id);
    }
    await locator('#expected-mode').waitFor();
    assert.equal(await locator('#expected-mode').inputValue(),'AUTO');
    await shot('mapping');
    const auto = await preview('AUTO');
    assert.equal(auto.items[0].classification,mode==='multiline'?'PENDING_CLARIFICATION':'NEW');
    if (mode !== 'multiline') {
      assert.deepEqual(auto.items[0].content.steps,[{order:1,action:testActions,expected:testResult}]);
      assert.equal(auto.items[0].issues.length,0);
      assert.equal(auto.items[0].content.status,'PENDING_CONFIRMATION');
      assert.equal(await locator('.preview-item .final-expected').count(),1);
      if (mode==='native') {
        assert.equal(auto.items[1].content.steps.length,2);
        assert.equal(auto.summary.NEW,2);
      } else {
        assert.equal(auto.summary.PENDING_CLARIFICATION,1);
        assert.equal(auto.summary.UNIMPORTABLE,1);
      }
      await locator('.preview-item').first().scrollIntoViewIfNeeded();
      await shot('auto');
    }
    await redo();
    const strict = await preview('PER_STEP');
    assert.equal(strict.items[0].classification,'PENDING_CLARIFICATION');
    assert.equal(strict.items[0].content.steps.length,3);
    assert.equal(strict.items[0].issues.filter(i=>i.code==='STEP_EXPECTED_MISSING').length,mode==='multiline'?1:2);
    await redo();
    assert.equal(await locator('#expected-mode').inputValue(),'PER_STEP');
    if (mode==='native') {
      await locator('#sheet-select').selectOption('填写示例与说明');
      assert.equal(await locator('#expected-mode').inputValue(),'AUTO');
      await locator('#sheet-select').selectOption('用例填写');
    }
    const selected = await preview(mode==='multiline'?'FINAL':'AUTO');
    assert.deepEqual(await get(projectPath),project,'preview must not change the project');
    const expected = mode==='multiline'?multiResult:testResult;
    assert.deepEqual(selected.items[0].content.steps,[{order:1,action:testActions,expected}]);
    const group=locator('.preview-item .final-expected').first();
    assert.deepEqual(await group.locator('p').allInnerTexts(),[testActions,expected]);
    await group.scrollIntoViewIfNeeded();
    await shot('preview');
    if (mode!=='csv') {
      const confirm = response('/'+selected.preview_id+'/confirm');
      await locator('#confirm-import').click();
      const result = await (await confirm).json();
      assert.equal(result.result.added,mode==='native'?2:1);
      await locator('#import-another').waitFor();
      await page.getByRole('link',{name:'返回用例',exact:true}).click();
      const row = locator('tr[data-case-id]').filter({hasText:externalId});
      await row.getByRole('link',{name:'查看用例'}).click();
      await locator('.final-expected').waitFor();
      assert.deepEqual(await locator('.final-expected p').allInnerTexts(),[testActions,expected]);
      await shot('content');
      await locator('#edit-case').click();
      await locator('#case-edit-form').waitFor();
      assert.match(await locator('#case-edit-form').innerText(),/操作步骤与最终预期/);
      assert.equal(await locator('[data-action]').inputValue(),testActions);
      assert.equal(await locator('[data-expected]').inputValue(),expected);
      await locator('[data-action]').scrollIntoViewIfNeeded();
      await shot('editor');
      await locator('#cancel-edit').click();
      await page.getByRole('link',{name:'核对并确认此用例'}).click();
      const dialog = locator('.case-review-dialog');
      await dialog.waitFor();
      assert.match(await dialog.innerText(),/可确认 1 条/);
      await dialog.locator('details > summary').click();
      assert.deepEqual(await dialog.locator('.final-expected p').allInnerTexts(),[testActions,expected]);
      await dialog.locator('[data-review-person]').fill('合成验证');
      await dialog.locator('[data-review-ack]').check();
      await shot('review');
      const checked = response('/cases/confirm-content');
      await dialog.locator('[data-review-submit]').click();
      assert.equal((await checked).status(),200);
      await dialog.waitFor({state:'hidden'});
      await page.reload();
      await locator('.final-expected').waitFor();
      const saved = (await get(projectPath)).cases.find(item=>item.external_id===externalId);
      assert.equal(current(saved).status,'CONFIRMED');
      assert.deepEqual(current(saved).steps,[{order:1,action:testActions,expected}]);
      assert.equal(saved.versions.length,2);
      console.log('confirmed and reloaded',externalId);
    }
  } else {
    for (const row of project.cases) {
      await goto('cases/'+row.case_id+'?tab=content');
      await locator('#content-version').waitFor();
      if (row.external_id==='QA47-STEP') {
        assert.equal(await locator('.case-step-order').count(),2);
      } else {
        assert.equal(current(row).status,'CONFIRMED');
        assert.deepEqual(await locator('.final-expected p').allInnerTexts(),[testActions,row.external_id==='QA47-NATIVE'?testResult:multiResult]);
      }
    }
    assert.deepEqual(project.cases.map(c=>c.external_id).sort(),['QA47-MULTILINE','QA47-NATIVE','QA47-STEP']);
    for (const format of ['json','xlsx']) {
      const exported=await fetch(origin+projectPath+'/export?format='+format+'&case_type=UI');
      assert.equal(exported.status,200);
      const body=Buffer.from(await exported.arrayBuffer());
      if (format==='xlsx') {
        const workbook=new ExcelJS.Workbook();
        await workbook.xlsx.load(body);
        const sheet=workbook.getWorksheet('测试用例');
        assert.equal(sheet.rowCount,3);
        for(const row of [2,3]) {
          assert.equal(sheet.getCell('G'+row).value,testActions);
          assert.equal(sheet.getCell('H'+row).value,sheet.getCell('A'+row).value==='QA47-NATIVE'?testResult:multiResult);
        }
      }
      const uploaded=await fetch(origin+'/api/case-library/uploads',{method:'POST',redirect:'error',
        headers:{origin,'content-type':exported.headers.get('content-type'),'x-file-name':'return.'+format},body});
      assert.equal(uploaded.status,201);
      const {upload_id}=await uploaded.json();
      console.log('round trip',format,upload_id);
      const res=await fetch(origin+projectPath+'/imports/preview',{method:'POST',redirect:'error',
        headers:{origin,'content-type':'application/json'},body:JSON.stringify({upload_id})});
      assert.equal(res.status,201);
      const result=await res.json();
      console.log(result.preview_id,result.summary);
      assert.equal(result.summary.DUPLICATE,2);
      assert(result.items.every(row=>row.issues.length===0 && row.root_source.expected_mode==='FINAL'));
      assert.deepEqual(await get(projectPath),project);
    }
  }
  assert.deepEqual(errors,[]);
  await checkProjects();
  console.log('PASS',mode,'existing projects unchanged',session.prior.length,'source',source.source_sha256);
} catch (error) {
  console.log('page errors',errors);
  await shot('failure').catch(()=>{});
  throw error;
} finally {
  await browser.close();
}
