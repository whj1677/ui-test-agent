// Run with the Node executable extracted by the actual installer. These are
// local, offline probes. They never launch a service or read a user's profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { docxFixture } from '../../tests/fixtures/docx-image-fixture.mjs';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../../../',import.meta.url));
const program = path.resolve(process.argv[2]);
const stage = path.resolve(process.argv[3]);
assert.notEqual(program,stage);
assert.equal(path.resolve(process.execPath).toLowerCase(),path.join(program,'runtime/node/node.exe').toLowerCase());
const app = rel => path.join(program,rel);
const load = rel => import(pathToFileURL(app(rel)).href);
const makeHash = bytes => createHash('sha256').update(bytes).digest('hex');
const profile = await fs.mkdtemp(path.join(root,'workbench/.local/pkg1214/verify-'));
const env = {...process.env,LOCALAPPDATA:profile,DSH_HOME:path.join(profile,'dsh'),
  PLAYWRIGHT_BROWSERS_PATH:app('runtime/browsers')};
const wbRequire = createRequire(app('workbench/package.json'));
const launch = async args => exec(process.execPath,args,{cwd:program,env,timeout:1200000,windowsHide:true,maxBuffer:1024*1024});

test('EXE payload has the verified manifest, source release and new Excel template',async()=>{
  const [staged,installed,template,source]=await Promise.all([
    fs.readFile(path.join(stage,'portable-manifest.json')),fs.readFile(app('portable-manifest.json')),
    fs.readFile(app('workbench/web-v2/test-case-template.xlsx')),fs.readFile(path.join(root,'workbench/web-v2/test-case-template.xlsx')),
  ]);
  assert.equal(makeHash(staged),makeHash(installed));
  assert.equal(makeHash(template),makeHash(source));
  const meta=JSON.parse(installed);
  assert.equal(meta.release.version,'0.2.0-native.20261214.3');
  assert.equal(meta.node_version,process.version);
  assert.equal(meta.platform,process.platform+'-'+process.arch);
  assert.equal(meta.entry,'http://127.0.0.1:4322/workspace/');
  const [{sourceFingerprint},{createWorkbenchServer},{RequirementsManager}]=await Promise.all([
    load('workbench/server/service-identity.mjs'),load('workbench/server/app.mjs'),load('workbench/server/requirements/manager.mjs'),
  ]);
  assert.equal((await sourceFingerprint(program)).release.version,meta.release.version);
  assert.equal(typeof createWorkbenchServer,'function');
  assert.equal(typeof RequirementsManager,'function');
  assert.equal(meta.includes_credentials,false);
  assert.equal(meta.model_enabled_by_default,false);
  assert.equal(meta.office_capability,undefined);
  assert(!meta.files.some(item=>/\/office-(?:word-reader|reader)\./.test(item.path)));
  assert.deepEqual(await fs.readdir(path.dirname(program)),['program']);
  for(const rel of ['workbench/.local','workbench/scripts/start-workbench.local.json'])
    await assert.rejects(fs.access(app(rel)),{code:'ENOENT'});
  console.log('manifest',makeHash(installed),'entries',meta.files.length);
});

test('bundled doctor verifies file hashes, .NET broker, four dependency trees, Chromium and DSH',async()=>{
  const {stdout}=await launch(['workbench/scripts/native-entry.mjs','doctor']);
  const result=JSON.parse(stdout);
  assert.equal(result.status,'OFFLINE_RUNTIME_READY_NOT_PRODUCT_ACCEPTANCE');
  assert.equal(result.portable,true);
  assert.equal(result.node.toLowerCase(),process.execPath.toLowerCase());
  assert.ok(result.browser.startsWith(app('runtime/browsers')));
  assert.equal(result.native_dsh.version,'0.2.0-rc.2');
  const scopes=result.checks.filter(check=>check.scope);
  assert.equal(scopes.length,4);
  const deps=scopes.map(({dependency_check})=>JSON.parse(dependency_check));
  assert(deps.every(d=>d.status==='LOCKED_DEPENDENCIES_PRESENT'));
  const manifest=JSON.parse(await fs.readFile(app('portable-manifest.json')));
  assert.equal(result.checks[0].files,manifest.files.length);
  assert.equal(deps.reduce((sum,scope)=>sum+scope.checked,0),manifest.dependencies.length);
  console.log(result.status,manifest.files.length,'files',manifest.dependencies.length,'dependencies');
});

test('first-use configuration prepares twice with model disabled and no project data',async()=>{
  const home=path.join(profile,'runtime');
  for(let i=0;i<2;i++){
    const result=JSON.parse((await launch(['workbench/scripts/native-entry.mjs','prepare','--runtime-home',home])).stdout);
    assert.equal(result.status,'PRIVATE_HARNESS_READY_NO_MODEL_CALL');
    assert.equal(result.native_dsh.version,'0.2.0-rc.2');
  }
  const config=JSON.parse(await fs.readFile(path.join(home,'config/trial.json')));
  assert.notEqual(config.model_calls_allowed,true);
  assert.equal(config.authorizations.length,0);
  await assert.rejects(fs.access(app('workbench/.local')),{code:'ENOENT'});
});

test('installed native file reader and Python parse a real Word document without the legacy COM helper',async()=>{
  const {readLocalPythonDocument}=await load('workbench/server/requirements/local-python-reader.mjs');
  const {inspectPythonDocument}=await load('workbench/server/requirements/python-docx-reader.mjs');
  const rule='安装验证：提交后显示订单 A-021。';
  const bytes=docxFixture({images:[],rule});
  const originalPath=path.join(profile,'安装验证 需求.docx');
  await fs.writeFile(originalPath,bytes,{flag:'wx'});
  const data=await readLocalPythonDocument({originalPath,extensions:['.docx'],environment:env});
  assert.equal(data.reading.method,'python-local-path');
  assert.equal(data.reading.original_preserved,true);
  assert.deepEqual(data.originalBody,bytes);
  const inspected=await inspectPythonDocument({kind:'PRD',fileName:data.fileName,body:data.readableBody});
  assert.equal(inspected.reading_method,'python-docx');
  assert.equal(inspected.segments[0].text,rule);
});

test('installed Python reader and Excel template support both step and final expectations',async()=>{
  const {inspectWorkbook,parseWorksheet}=await load('workbench/server/cases/excel.mjs');
  const {resolveDocxPython}=await load('workbench/server/requirements/python-docx-reader.mjs');
  assert.equal((await resolveDocxPython()).toLowerCase(),app('runtime/python/python.exe').toLowerCase());
  const template=app('workbench/web-v2/test-case-template.xlsx');
  const {sheets}=await inspectWorkbook(template);
  assert.equal(sheets[0].name,'用例填写');
  assert.equal(sheets[0].row_count,0);
  assert.equal(sheets[0].headers.length,12);
  const ExcelJS=wbRequire('exceljs');
  const workbook=new ExcelJS.Workbook();
  await workbook.xlsx.load(await fs.readFile(template));
  const guide=workbook.getWorksheet('填写示例与说明');
  for (const row of [3,4]) workbook.getWorksheet('用例填写').getRow(row-1).values=guide.getRow(row).values;
  const originalPath=path.join(profile,'安装验证 用例.xlsx');
  await workbook.xlsx.writeFile(originalPath);
  const {readLocalPythonDocument}=await load('workbench/server/requirements/local-python-reader.mjs');
  const source=await readLocalPythonDocument({originalPath,extensions:['.xlsx'],environment:env});
  assert.equal(source.reading.method,'python-local-path');
  assert.deepEqual(source.originalBody,await fs.readFile(originalPath));
  const sourceBytes=source.readableBody;
  const {rows}=await parseWorksheet('verify.xlsx',{sourceBytes,sheet_name:'用例填写',mapping:sheets[0].suggested_mapping,
    upload_sha256:makeHash(sourceBytes),file_name:'verify.xlsx'});
  assert.deepEqual(rows.map(r=>r.content.steps.length),[4,1]);
  assert.equal(rows[1].root_source.expected_mode,'FINAL');
  assert.equal(rows[1].content.steps[0].action,guide.getCell('F4').value);
  assert.equal(rows[1].content.steps[0].expected,guide.getCell('G4').value);
  assert(rows.every(r=>!r.issues.length));
});

test('bundled Chromium and FFmpeg render and record a local offline page',async()=>{
  process.env.PLAYWRIGHT_BROWSERS_PATH=env.PLAYWRIGHT_BROWSERS_PATH;
  const {chromium}=wbRequire('playwright');
  assert(chromium.executablePath().startsWith(app('runtime/browsers')));
  const browser=await chromium.launch({headless:true,env});
  try {
    const context=await browser.newContext({offline:true,viewport:{width:760,height:480},
      recordVideo:{dir:path.join(profile,'recording')}});
    const page=await context.newPage();
    await page.setContent('<button>验证</button><output></output><script>document.querySelector("button").onclick=()=>document.querySelector("output").textContent="完成"</script>');
    await page.getByRole('button',{name:'验证'}).click();
    assert.equal(await page.locator('output').textContent(),'完成');
    assert.equal(browser.version(),'151.0.7922.34');
    const video=page.video();
    await context.close();
    assert((await fs.stat(await video.path())).size>0);
  } finally {
    await browser.close();
  }
});

test('after browser use the installed launcher can still prepare the fixed endpoint without starting it', async()=>{
  const {prepareLaunch}=await load('workbench/scripts/native-entry.mjs');
  const result=await prepareLaunch({root:program,runtimeHome:path.join(profile,'runtime'),environment:env,model:false});
  assert.equal(result.env.WORKBENCH_PORT,'4322');
  assert.equal(result.env.WORKBENCH_DATA_DIR,app('workbench/.local/fresh25-b'));
  assert.equal(result.env.WORKBENCH_CANDIDATE_TRIAL_CONFIG,app('workbench/config/empty-trial.json'));
  assert.equal(result.ready.status,'OFFLINE_RUNTIME_READY_NOT_PRODUCT_ACCEPTANCE');
  assert.equal(result.ready.native_dsh.version,'0.2.0-rc.2');
  await assert.rejects(fs.access(app('workbench/.local')),{code:'ENOENT'});
});
