import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { caseAccountPlan, selectedAccountPlan } from '../web-v2/test-accounts.js';
import { testBlockersHtml } from '../web-v2/test-blockers.js';
import { bindTaskAccounts } from '../server/native-dsh/task-accounts.mjs';
import { TargetAuthSessions } from '../server/auth/session.mjs';
import { executeNativeScript } from '../server/native-dsh/executor.mjs';
import { chromium } from 'playwright';

const scope = { project_id:'project-isolation', environment_id:'fixture', role:'tester' };
const steps = [
  { order:1, action:'以父租户账号 parent_admin 登录，查看成员 child_viewer。', expected:'可见下级' },
  { order:2, action:'切换到 child_viewer，打开成员列表。', expected:'只可见本级' },
  { order:3, action:'以子账号 disabled_user 登录。', expected:'账号禁用，无法登录' },
];
test('所选用例决定账号，区分被查看的成员和需要重新登录的负向步骤', async () => {
  const item = {external_id:'A1',content:{steps}};
  assert.deepEqual(caseAccountPlan(item.content).fresh,[3]);
  assert.deepEqual(selectedAccountPlan([item]).map(s=>s.account),['parent_admin','child_viewer']);
  assert.equal(caseAccountPlan({steps:[{order:1,action:'以财务审核员身份审批申请。',expected:'通过'}]}).slots[0].key,'财务审核员');
  assert.deepEqual(caseAccountPlan({steps:[{order:1,action:'查看列出的账号 alice 和 bob。'}]}).slots,[]);
  const sessions={check:async()=>({status:'VALID',session_version:'1',identity_confirmation:'MANUAL'})};
  const bindings = selectedAccountPlan([item]).map(s=>({key:s.key,account:s.account,session_version:'1'}));
  await assert.rejects(bindTaskAccounts(sessions,scope,[item],bindings.slice(1)),/REQUIRED/);
  await assert.rejects(bindTaskAccounts(sessions,scope,[item],bindings.map(b=>({...b,session_version:'old'}))),/REQUIRED/);
  await bindTaskAccounts(sessions,scope,[item],bindings);
  assert.equal(item.account_plan.accounts[1].confirmation,'MANUAL');
  const html=testBlockersHtml({task_id:'t',items:[
    {status:'NOT_RUN',draft_status:'BLOCKED_PRECONDITION',case_id:'1',external_id:'A1',blocker:{code:'MISSING_AUTHORIZED_TEST_DATA',summary:'缺少 <租户> 关联'}},
    {status:'PASSED',draft_status:'BLOCKED_PRECONDITION',case_id:'2',blocker:{code:'LOGIN_REQUIRED'}}
  ]},'project-isolation',{detailed:true});
  assert.match(html,/缺少测试数据 · 1 条/);assert.match(html,/缺少 &lt;租户&gt; 关联/);assert.doesNotMatch(html,/缺少可用账号/);
});

test('真实浏览器中人工确认两个同角色账号，执行器按步骤切换独立会话并可切回', async t => {
  const authValues=new Map([['p-secret','parent_admin'],['c-secret','child_viewer']]);
  const fixture=http.createServer((req,res)=>{
    if(req.url==='/login') { res.setHeader('content-type','text/html');return res.end('<main>Sign in</main>'); }
    const name=authValues.get((req.headers.cookie||'').split('=')[1]);
    if(!name) {res.writeHead(401);return res.end('Login required');}
    res.setHeader('content-type','text/html');res.end('<main>'+name+'</main>');
  });
  await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>fixture.close(resolve)));
  const baseURL='http://127.0.0.1:'+fixture.address().port;
  const edge='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const browserExecutable=await fs.access(edge).then(()=>edge,()=>chromium.executablePath());
  const sessions=new TargetAuthSessions({environments:[{...scope,name:'fixture',origin:baseURL,roles:['tester'],entry_url:baseURL+'/',login_url:baseURL+'/login',verification_mode:'browser-page'}],browserExecutable,headless:true});
  t.after(()=>sessions.close());
  const accounts=[];
  for(const [secret,account] of authValues){
    const named={...scope,account};await sessions.open(named);
    const item=[...sessions.sessions.values()].find(s=>s.scope.account===account);
    await item.context.addCookies([{name:'fixture',value:secret,url:baseURL}]);
    assert.notEqual((await sessions.check(named)).status,'VALID');
    const verified=await sessions.check(named,{confirmLogin:true});
    assert.equal(verified.identity_confirmation,'MANUAL');
    accounts.push({account,confirmation:'MANUAL',session_version:verified.session_version,steps:account==='parent_admin'?[1,3]:[2]});
  }
  const readAccount=name=>sessions.stateForExecution({...scope,account:name},accounts.find(a=>a.account===name).session_version);
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-account-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const workspace=path.join(root,'work'),runDirectory=path.join(root,'run');await fs.mkdir(workspace);
  const source="import {test,expect} from '@playwright/test';test('CASE-1 identity',async({page})=>{ await test.step('CASE_STEP_1',async()=>{await page.goto('/');await expect(page.locator('main')).toHaveText('parent_admin');}); await test.step('CASE_STEP_2',async()=>{const child=await globalThis.workbenchAccountPage(page,'child_viewer');await child.goto('/');await expect(child.locator('main')).toHaveText('child_viewer');});await test.step('CASE_STEP_3',async()=>{const parent=await globalThis.workbenchAccountPage(page,'parent_admin');await parent.reload();await expect(parent.locator('main')).toHaveText('parent_admin');});});";
  await fs.writeFile(path.join(workspace,'case.spec.mjs'),source);
  const result=await executeNativeScript({ workspace,runDirectory,entry:'case.spec.mjs',caseId:'CASE-1',browserExecutable,baseUrl:baseURL,executionMode:'BACKGROUND',
    timeoutMs:45000,accounts,readAccount,storageState:await readAccount('parent_admin'),
    identity:{run_id:'run-1',project_id:scope.project_id,source_task_id:'task-1',executed_case_id:'case-1',executed_case_version:1,executed_content_sha256:'a'.repeat(64),executed_external_id:'CASE-1'},
    frozenCaseContent:{steps:[1,2,3].map(order=>({order,action:'查看当前身份',expected:'符合该步指定账号'}))}});
  assert.equal(result.status,'PASSED',result.error);
  const recordingMetadata=JSON.parse(await fs.readFile(path.join(runDirectory,'artifacts','step-evidence','runtime-metadata.json'),'utf8'));
  assert.ok(result.files.some(file=>file.file_name==='test-recording.webm'),'account switches keep one continuous recording: '+JSON.stringify({errors:result.evidence_errors,reason:recordingMetadata.recording_error}));
  assert.deepEqual(result.evidence_errors,[]);
  const observed=(await fs.readFile(path.join(runDirectory,'artifacts','step-evidence','step-observations.ndjson'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(observed.map(step=>step.account),['parent_admin','child_viewer','parent_admin']);
  assert.deepEqual(result.step_replay.steps.map(s=>s.assertions[0]?.actual),['parent_admin','child_viewer','parent_admin']);
  assert.ok(!result.artifacts.some(f=>/storage-state|trace\.zip/.test(f.relative_path)));
  await sessions.clear({...scope, account:'child_viewer'});
  await assert.rejects(readAccount('child_viewer'),/AUTH_SESSION_NOT_VALID/);
  assert.equal((await sessions.check({...scope, account:'parent_admin'})).status,'VALID');
});
