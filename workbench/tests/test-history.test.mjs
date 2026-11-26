import test from 'node:test';
import assert from 'node:assert/strict';
import {historyDuration,nativeHistoryEntries,historyListHtml,nativeHistoryDetailHtml} from '../web-v2/test-history.js';

const project={project_id:'p',cases:[]};
const item={case_id:'c',case_version:1,content_sha256:'ABC',external_id:'UI-001'};
const task={task_id:'t',status:'PARTIAL',created_at:'2026-11-05T01:00:00Z',finished_at:'2026-11-05T01:03:10Z',items:[item,{...item,case_id:'d',external_id:'UI-002'}]};
const run={project_id:'p',task_id:'t',case_id:'c',case_version:1,content_sha256:'abc',external_id:'UI-001',run_id:'r',purpose:'case',counts_for_case:true,binding_status:'HISTORICAL',status:'FAILED',title:'Original <title>',started_at:'2026-11-05T01:01:00Z',finished_at:'2026-11-05T01:01:10Z',failure_category:'MISSING_TEST_DATA'};

test('history stays within submitted task and version, retaining missing-data failure and unexecuted cases',()=>{
 const data={project_id:'p',tasks:[task],records:[run,{...run,task_id:'other',run_id:'new',status:'PASSED',started_at:'2026-11-06T01:00:00Z'},{...run,case_version:2,status:'PASSED'},{...run,purpose:'diagnostic',run_id:'diag',status:'PASSED'}]};
 const [entry]=nativeHistoryEntries(project,data);
 assert.deepEqual([entry.total,entry.passed,entry.failed,entry.notRun],[2,0,1,1]);
 assert.equal(entry.elapsed,'3 分 10 秒');assert.equal(entry.cases[0].elapsed,'10 秒');assert.equal(entry.cases[0].run.run_id,'r');assert.equal(entry.cases[1].href,null);
 const html=nativeHistoryDetailHtml(project,entry);
 assert.match(html,/native_run=r/);assert.match(html,/缺少必需测试数据/);assert.match(html,/Original &lt;title&gt;/);assert.doesNotMatch(html,/native_run=new|native_run=diag/);
 assert.deepEqual(nativeHistoryEntries(project,{...data,project_id:'other'}),[]);
});
test('unverified and diagnostic records cannot become passes; running is separate from waiting',()=>{
 const [entry]=nativeHistoryEntries(project,{project_id:'p',tasks:[{...task,status:'RUNNING',finished_at:null,items:[{...item,run_id:'r'},{...item,case_id:'d',status:'RUNNING'}]}],records:[{...run,counts_for_case:false,status:'PASSED'}]});
 assert.deepEqual([entry.passed,entry.unverified,entry.running],[0,1,1]);
 assert.match(nativeHistoryDetailHtml(project,entry),/待核验/);
});
test('elapsed time never fabricates zero for missing, invalid or reversed dates',()=>{
 assert.equal(historyDuration(null,null),'未记录');assert.equal(historyDuration('2026-11-05T00:00:00Z',null),'未记录');
 assert.equal(historyDuration('bad','bad'),'未记录');assert.equal(historyDuration('2026-11-05T00:00:01Z','2026-11-05T00:00:00Z'),'未记录');
 assert.equal(historyDuration('2026-11-05T00:00:00Z',null,true,Date.parse('2026-11-05T00:02:05Z')),'2 分 5 秒');
});
test('list has one row per submission, scoped search, empty state and bounded pagination',()=>{
 const [entry]=nativeHistoryEntries(project,{project_id:'p',tasks:[task],records:[run]});
 const entries=Array.from({length:17},(_,i)=>({...entry,id:'task-'+i}));
 const html=historyListHtml(project,entries);
 assert.equal((html.match(/class="history-date"/g)||[]).length,15);
 assert.match(html,/总耗时/);assert.match(html,/1 \/ 2/);assert.doesNotMatch(html,/DSH 结果与证据/);
 assert.match(historyListHtml(project,entries,{search:'no-match'}),/没有匹配的测试记录/);
 assert.match(historyListHtml(project,[],{loadError:'network'}),/当前列表不完整/);
 assert.match(historyListHtml(project,entries,{search:'<script>'}),/value="&lt;script&gt;"/);
 assert.match(historyListHtml(project,[entry],{search:'UI-002'}),/1 次测试/);
 assert.doesNotMatch(nativeHistoryDetailHtml(project,entry,{filter:'passed'}),/native_run=r/);
});
