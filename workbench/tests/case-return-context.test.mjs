import test from 'node:test';
import assert from 'node:assert/strict';
import { caseReturnContext } from '../web-v2/case-content-view.js';

test('case detail return preserves the validated origin and selected scope', () => {
  const project={project_id:'p1'};
  const origin='#/projects/p1/automation?test_type=all&selected=case-a%2Ccase-b&page=2';
  assert.deepEqual(caseReturnContext(project,new URLSearchParams({return:origin})),{back:origin,backLabel:'返回脚本与运行'});
  const cases='#/projects/p1/cases?status=PENDING_CONFIRMATION&selected=case-a';
  assert.deepEqual(caseReturnContext(project,new URLSearchParams({return:cases})),{back:cases,backLabel:'返回用例'});
  assert.equal(caseReturnContext(project,new URLSearchParams({return:'#/projects/p1'})).backLabel,'返回项目');
  assert.equal(caseReturnContext(project,new URLSearchParams({return:'#/projects/p1/native-dsh'})).backLabel,'返回前端测试');
  const detail='#/projects/p1/cases/case-a?tab=content';
  assert.equal(caseReturnContext(project,new URLSearchParams({return:detail})).back,detail);
});

test('case detail rejects unrelated and crafted return paths', () => {
  const project={project_id:'p1'};
  for(const path of ['https://example.invalid/','#/projects/p2/automation','#/projects/p1/cases/../settings','#/projects/p1/cases-suffix']) {
    assert.deepEqual(caseReturnContext(project,new URLSearchParams({return:path})),{back:'#/projects/p1/cases',backLabel:'返回用例'});
  }
});
