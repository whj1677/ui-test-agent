import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseTestRecord, testProgressView, workbenchProgressView} from '../web-v2/project-test-progress.js';

test('active project batch outranks newer terminal tasks and previews',()=>{
  const running={batch_id:'b',state:'RUNNING',items:[{state:'RUNNING',external_id:'Q-2'},{state:'FINISHED',result:'PASSED'},{state:'BLOCKED'}]};
  assert.equal(chooseTestRecord([{task_id:'n',status:'COMPLETED',created_at:'2026-01-03'}],[{state:'PREVIEW'},running]),running);
  assert.equal(testProgressView({...running,mode:'diagnostic'}).executed,0);
  const view=testProgressView(running);
  assert.deepEqual([view.currentCase,view.executed,view.total,view.blocked],['Q-2',1,3,1]);
});
test('blocked drafts and diagnostic passes never fill the formal result meter',()=>{
  const task={id:'n',status:'BLOCKED',items:[{case_id:'a',status:'NOT_RUN'}],drafts:[{case_id:'a',draft_status:'BLOCKED_PRECONDITION'}],runs:[{case_id:'a',status:'PASSED',purpose:'diagnostic'}]};
  const view=testProgressView(task);
  assert.deepEqual([view.tone,view.executed,view.total,view.blocked],['blocked',0,1,1]);
  assert.equal(testProgressView(task,true).tone,'unknown');
  assert.equal(testProgressView(null,true).executed,null);
  assert.equal(workbenchProgressView({status:'ready',native_dsh:{state_unconfirmed:true}}).tone,'unknown');
});
