// Explicit opt-in acceptance against the one formal workbench. The ephemeral server below is only a synthetic SUT.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {randomUUID,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {contentHash} from '../server/cases/excel.mjs';
if(process.argv[2]!=='--official-4322')throw Error('Pass --official-4322 explicitly; never start a second workbench.');
const origin='http://127.0.0.1:4322',qa=fileURLToPath(new URL('../qa/manual-assertions/',import.meta.url));
await fs.mkdir(qa,{recursive:true});
const hash=value=>createHash('sha256').update(value).digest('hex');
async function api(route,body,extra={}){
  const response=await fetch(origin+route,{...(body===undefined?{}:{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)}),...extra});
  const data=await response.json();if(!response.ok)throw Error(`${route}: ${response.status} ${JSON.stringify(data)}`);return data;
}
const health=await api('/api/health');assert.equal(health.status,'ready');assert.equal(health.native_dsh.active_task_id,null);
const existing=await fs.readFile(path.join(qa,'active.json'),'utf8').then(JSON.parse).catch(()=>null);
const previousTarget=existing?(await api(existing.base+'/targets')).targets[0]:null;
const counters={};
const sut=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://sut');
  if(url.pathname==='/act'){counters[url.searchParams.get('case')]=(counters[url.searchParams.get('case')]||0)+1;res.end('ok');return;}
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end(`<main><h1>人工断言本地样本 · 无真实设备</h1><button>发送模拟命令</button><p id="result">尚未执行</p></main><script>document.querySelector('button').onclick=async()=>{await fetch('/act?case='+new URLSearchParams(location.search).get('case'));document.querySelector('#result').textContent='已执行';}</script>`);
});
await new Promise(resolve=>sut.listen(previousTarget?Number(new URL(previousTarget.entry_url).port):0,'127.0.0.1',resolve));
const sutUrl=`http://127.0.0.1:${sut.address().port}/`;
let browser,taskId,projectId;
try{
  const project=existing?await api(existing.base):await api('/api/case-library/projects',{name:'人工断言 · 本地验收（非实物）',description:'REQ-0045；本地模拟反馈，非硬件验收；无模型调用。'});projectId=project.project_id;
  const base=`/api/case-library/projects/${projectId}`;
  const cases=['PASSED','FAILED','UNABLE'].map((verdict,index)=>{
    const external_id=`MANUAL-${String(index+1).padStart(3,'0')}`;
    const content={external_id,title:`人工观察 · ${verdict==='PASSED'?'符合预期':verdict==='FAILED'?'不符合预期':'无法确认'}`,module:'人工断言',case_type:'UI',status:'CONFIRMED',preconditions:'本地模拟，无真实硬件；观察结果由验收脚本模拟提交。',test_data:'独立合成数据',steps:[
      {order:1,action:'点击发送模拟命令，由现场人员观察指示灯',expected:'软件显示已执行，现场指示灯亮起',verification_mode:'MIXED',manual_expected:'模拟观察：指示灯亮起（非实物验收）'},
      {order:2,action:'确认后续步骤可继续',expected:'页面保持已执行',verification_mode:'AUTO'}]};
    const entry=`specs/${external_id}.spec.mjs`,source=`import {test,expect} from '@playwright/test';test('${external_id}',async({page})=>{await test.step('CASE_STEP_1',async()=>{await page.goto(${JSON.stringify(sutUrl+'?case='+external_id)});await page.getByRole('button',{name:'发送模拟命令'}).click();await expect(page.locator('#result')).toHaveText('已执行');});await test.step('CASE_STEP_2',async()=>{await expect(page.locator('#result')).toHaveText('已执行');});});`;
    const manifest=[{path:entry,bytes:Buffer.byteLength(source),sha256:hash(source)}];
    const pkg={schema:'workbench/script-package-v1',runtime:'PLAYWRIGHT',entry,case_content_sha256:contentHash(content),script_sha256:hash(source),bundle_sha256:hash(JSON.stringify(manifest)),manifest,files:[{path:entry,content_base64:Buffer.from(source).toString('base64')}],provenance:{case_id:external_id,case_version:1}};
    return {content,root_source:{stable_id:'manual-assertions-'+randomUUID(),type:'engineering-synthetic'},lineage:[],source_version:1,script_packages:[pkg]};
  });
  if(!existing){
  const upload=await api('/api/case-library/uploads',undefined,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','x-file-name':'manual-assertions.json'},body:JSON.stringify({schema:'workbench/case-package-v1',package_id:randomUUID(),cases})});
  const preview=await api(base+'/imports/preview',{upload_id:upload.upload_id});
  const imported=await api(base+`/imports/${preview.preview_id}/confirm`,{decisions:{}});assert.equal(imported.result.added,3);
  const target=await api(base+'/targets',{name:'人工断言本地合成页面',entry_url:sutUrl,path_prefix:'/',operator:'Codex本地验收',confirm_non_production:true,login_required:false});
  const environment=await api(base+'/environment');await api(base+'/environment',{revision:environment.revision,ui_environment_id:target.environment_id,backend_environment_id:null});
  }
  const view=await api(base+'/native-dsh/console');const selections=view.drafts.map(d=>({source_kind:'IMPORTED_SCRIPT',source_draft_id:d.draft_id,case_id:d.case_id,case_version:d.case_version,content_sha256:d.content_sha256,script_sha256:d.script_sha256,bundle_sha256:d.bundle_sha256})).sort((a,b)=>view.drafts.find(d=>d.case_id===a.case_id).external_id.localeCompare(view.drafts.find(d=>d.case_id===b.case_id).external_id));
  const preflight=await api(base+'/native-dsh/reruns/preflight',{items:selections});assert.equal(preflight.allowed,true);
  const task=await api(base+'/native-dsh/reruns',{request_id:randomUUID(),allow_execution:true,allow_model:false,execution_mode:'BACKGROUND',items:preflight.items.map((item,index)=>({...selections[index],environment_identity:item.environment_identity}))});taskId=task.id;
  await fs.writeFile(path.join(qa,'active.json'),JSON.stringify({projectId,taskId,base},null,2));
  browser=await chromium.launch({channel:'msedge',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`${origin}/workspace/#/projects/${projectId}/cases`);
  for(const [index,verdict]of ['PASSED','FAILED','UNABLE'].entries()){
    const id=cases[index].content.external_id,dialog=page.locator('#manual-check-dialog');
    await page.getByRole('heading',{name:'请先准备观察实物'}).waitFor({timeout:60000});assert.equal(counters[id]||0,0);
    await dialog.getByLabel('确认人（姓名或工号）').fill('本地验收脚本（模拟人员）');
    if(index===0)await page.screenshot({path:path.join(qa,'ready.png')});
    await dialog.getByRole('button',{name:'已准备，执行本步',exact:true}).click();
    await page.getByRole('heading',{name:'实物是否符合预期？'}).waitFor({timeout:60000});assert.equal(counters[id],1);
    if(index===0){
      const before=(await api(base+`/native-dsh/tasks/${taskId}`)).manual_checks.at(-1).id;
      await page.reload();await page.getByRole('heading',{name:'实物是否符合预期？'}).waitFor({timeout:30000});
      assert.equal((await api(base+`/native-dsh/tasks/${taskId}`)).manual_checks.at(-1).id,before);assert.equal(counters[id],1);
      await dialog.getByRole('button',{name:'收起人工确认'}).click();await page.getByRole('button',{name:'处理人工确认'}).click();
    }
    await dialog.getByLabel('实际观察（必填）').fill(verdict==='PASSED'?'本地模拟：指示灯已亮。':verdict==='FAILED'?'本地模拟：已执行命令，但指示灯未亮。':'本地模拟：现场无人，无法确认实物。');
    if(index===0)await dialog.locator('input[type=file]').setInputFiles({name:'本地模拟附件.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHoAAAAAASUVORK5CYII=','base64')});
    if(index===1)await page.screenshot({path:path.join(qa,'observation.png')});
    await dialog.getByRole('button',{name:verdict==='PASSED'?'符合预期':verdict==='FAILED'?'不符合预期':'无法确认',exact:true}).click();
  }
  let finished;
  for(let i=0;i<120;i++){finished=await api(base+`/native-dsh/tasks/${taskId}`);if(finished.finished_at)break;await new Promise(r=>setTimeout(r,500));}
  assert.ok(finished.finished_at);assert.equal(finished.model_calls,0);assert.deepEqual(finished.runs.map(r=>r.status),['PASSED','FAILED','INCOMPLETE']);
  assert.deepEqual(counters,{'MANUAL-001':1,'MANUAL-002':1,'MANUAL-003':1});
  const run=finished.runs[1],resultUrl=`${origin}/workspace/#/projects/${projectId}/cases/${run.case_id}?version=1&tab=results&native_run=${run.id}`;
  await page.goto(resultUrl);await page.getByRole('heading',{name:'人工观察记录'}).waitFor();
  assert.ok((await page.locator('.manual-records').innerText()).includes('指示灯未亮'));
  const table=page.getByRole('region',{name:'本次步骤结果'});await table.waitFor();
  assert.match(await table.innerText(),/自动检查：通过/);assert.match(await table.innerText(),/人工观察：不符合预期/);
  await page.screenshot({path:path.join(qa,'result.png'),fullPage:true});assert.deepEqual(errors,[]);
  const passView=await api(base+`/native-dsh/console?run_id=${finished.runs[0].id}`),record=passView.records[0];
  assert.equal(record.manual_checks.at(-1).attachments.length,1);
  const attachment=record.artifacts.find(f=>f.relative_path.startsWith('manual-evidence/'));assert.ok(attachment?.url);assert.equal((await fetch(origin+attachment.url)).status,200);
  await fs.writeFile(path.join(qa,'official.json'),JSON.stringify({projectId,taskId,resultUrl,statuses:finished.runs.map(r=>r.status),counters,refresh_did_not_repeat:true,attachment_accessible:true,model_calls:0,errors},null,2));
  console.log(JSON.stringify({projectId,taskId,resultUrl,statuses:finished.runs.map(r=>r.status),counters,model_calls:0}));
}catch(error){await fs.writeFile(path.join(qa,'failure.txt'),String(error));if(browser){const page=browser.contexts()[0]?.pages()[0];if(page)await page.screenshot({path:path.join(qa,'failure.png')});}throw error;}finally{
  if(projectId&&taskId){const row=await api(`/api/case-library/projects/${projectId}/native-dsh/tasks/${taskId}`).catch(()=>null);if(row&&!row.finished_at)await api(`/api/case-library/projects/${projectId}/native-dsh/tasks/${taskId}/stop`,{});}
  await browser?.close();sut.closeAllConnections();await new Promise(resolve=>sut.close(resolve));
}
