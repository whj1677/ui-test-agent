import test from 'node:test';
import assert from 'node:assert/strict';
import {trackProjectTests,chooseTestRecord, testProgressView, workbenchProgressView} from '../web-v2/project-test-progress.js';
import {renderTestProgress} from '../web-v2/test-progress.js';

test('active project batch outranks newer terminal tasks and previews',()=>{
  const running={batch_id:'b',state:'RUNNING',items:[{state:'RUNNING',external_id:'Q-2'},{state:'FINISHED',result:'PASSED'},{state:'BLOCKED'}]};
  assert.equal(chooseTestRecord([{task_id:'n',status:'COMPLETED',created_at:'2026-01-03'}],[{state:'PREVIEW'},running]),running);
  assert.equal(testProgressView({...running,mode:'diagnostic'}).executed,0);
  const view=testProgressView(running);
  assert.deepEqual([view.currentCase,view.executed,view.total,view.blocked],['Q-2',1,3,1]);
  assert.match(renderTestProgress(view), /本次测试 3 条[\s\S]*正式结果 1\/3/);
  const finished = testProgressView({...running,state:'FINISHED',results_unverified:true});
  assert.match(renderTestProgress(finished), /上次测试 3 条/);
});
test('blocked drafts and diagnostic passes never fill the formal result meter',()=>{
  const task={id:'n',status:'BLOCKED',items:[{case_id:'a',status:'NOT_RUN'}],drafts:[{case_id:'a',draft_status:'BLOCKED_PRECONDITION'}],runs:[{case_id:'a',status:'PASSED',purpose:'diagnostic'}]};
  const view=testProgressView(task);
  assert.deepEqual([view.tone,view.executed,view.total,view.blocked],['blocked',0,1,1]);
  assert.equal(testProgressView(task,true).tone,'unknown');
  assert.equal(testProgressView(null,true).executed,null);
  assert.equal(workbenchProgressView({status:'ready',native_dsh:{state_unconfirmed:true}}).tone,'unknown');
});

test('global active native polling uses task progress and renders its current case',async t=>{
  const previous={window:globalThis.window,document:globalThis.document};t.after(()=>Object.assign(globalThis,previous));
  globalThis.window={addEventListener(){}};
  globalThis.document={getElementById:()=>null,querySelector:()=>null};
  const host={contains:()=>false,replaceChildren(){}}, urls=[];
  const tracker=trackProjectTests(host,async url=>{
    urls.push(url);
    return {project_id:'p',id:'n',status:'RUNNING',items:[{case_id:'a',external_id:'TC-1',status:'RUNNING'}]};
  });
  tracker.enter('@workbench');
  await tracker.health({status:'ready',native_dsh:{project_id:'p',active_task_id:'n'}});
  tracker.enter(null);
  assert.deepEqual(urls,['/api/case-library/projects/p/native-dsh/tasks/n?view=progress']);
});

test('disk failure stages explain the available and required space', () => {
  const task = { id: 't', status: 'PARTIAL', stage: 'LOW_DISK', disk_budget: { free_bytes: 0, required_bytes: 1024 ** 3 } };
  assert.match(testProgressView(task).stage, /剩余 0 MB，至少需要 1 GB/);
  assert.doesNotMatch(testProgressView({ ...task, stage: 'NATIVE_DSH_UNAVAILABLE' }).stage, /NATIVE_DSH/);
});
