import test from 'node:test';
import assert from 'node:assert/strict';
import { executionSteps, executionMediaUrl, executionMediaFiles, verifiedWindowTimeline, mediaStepPosition } from '../web-v2/execution-media.js';
import { nativeTasksHtml, nativeMediaRun, nativeEvidenceHtml, nativeAssertionDetails, nativePrimaryActualLabel, nativeRerunItems, nativeRerunHtml, nativeConsoleModel, nativeTaskProgress, nativeStepActualHtml, nativeAssertionCoverage } from '../web-v2/native-console-view.js';

const H='a'.repeat(64),S='b'.repeat(64),B='c'.repeat(64);
const content={steps:[{order:1,action:'查询',expected:'原用例预期原文'},{order:2,action:'核对',expected:'第二步预期'}]};
const project={project_id:'p',cases:[{case_id:'c',current_version:1,versions:[{version:1,content_sha256:H.toUpperCase(),content}]}]};
const row={origin:'NATIVE_DSH',project_id:'p',task_id:'t',run_id:'r',latest_run_id:'r',case_id:'c',case_version:1,content_sha256:H,script_sha256:S,bundle_sha256:B,status:'PASSED',purpose:'case',counts_for_case:true,binding_status:'CURRENT',source:{available:true},external_id:'TC-001'};
const captured=(actual,status='PASSED')=>({step_id:'CASE_STEP_1',order:1,action:'脚本中的描述',expected:'不得覆盖原预期',execution_status:status,actual,actual_present:true,actual_recorded:true,value_source:'PLAYWRIGHT_MATCHER_ARGUMENTS'});
const file=(id,kind)=>({file_id:id,file_name:`${id}.webm`,kind,url:`/api/case-library/projects/p/native-dsh/tasks/t/files/${id}`});

test('continuous recording shows every frozen step and its own verdict above the video',()=>{
 const input={...row,status:'FAILED',frozen_case_content:{steps:[1,2,3,4].map(order=>({order,action:`动作 ${order}`,expected:`预期 ${order}`}))},
   files:[{...file('recording','trial_video'),file_name:'test-recording.webm'}],
   step_replay:{steps:[captured('ok'),{...captured('wrong','FAILED'),order:2,step_id:'CASE_STEP_2'},
     {...captured(null,'NOT_EXECUTED'),order:3,step_id:'CASE_STEP_3'}]}};
 const before=JSON.stringify(input),html=nativeEvidenceHtml(project,input);
 const overview=html.slice(html.indexOf('<section class="continuous-step-results"'),html.indexOf('<div class="continuous-player"'));
 assert.match(overview,/共 4 步/);assert.match(overview,/通过 1/);assert.match(overview,/失败 1/);
 assert.match(overview,/未执行 1/);assert.match(overview,/未核验 1/);
 for(let order=1;order<=4;order++)assert.match(overview,new RegExp(`动作 ${order}[\\s\\S]*预期 ${order}`));
 assert.match(overview,/本步骤失败/);assert.match(overview,/未采集执行证据/);
 assert.doesNotMatch(overview,/<details/);assert.equal(JSON.stringify(input),before);
});

test('native legacy pass retains original expected but cannot invent step actual or verdict',()=>{
 const input={...row},before=JSON.stringify(input),run=nativeMediaRun(project,input),steps=executionSteps(run);
 assert.deepEqual(steps.map(step=>step.execution_status),['MISSING','MISSING']);
 assert.equal(steps[0].expected,'原用例预期原文');assert.equal(steps[0].actual,'未单独采集可信实际值');
 assert.match(nativeEvidenceHtml(project,input),/整窗录像状态未记录，无法确认是否完整/);assert.equal(JSON.stringify(input),before);
});

test('collection failures stay visibly explained while complete mapping details can collapse',()=>{
 const html=nativeEvidenceHtml(project,{...row,evidence_status:'INCOMPLETE',evidence_mapping:{status:'UNAVAILABLE',reason:'STEP_BOUNDARY_AMBIGUOUS'},evidence_errors:['CAPTURE_FAILED <img src=x>'],step_replay:{status:'UNAVAILABLE',reason:'STEP_MAPPING_NOT_VERIFIED'},window_timeline:{status:'UNAVAILABLE',reason:'WINDOW_RECORDING_NOT_COMPLETE'}});
 const notice=html.match(/<div class="notice warning native-evidence-issues"[^>]*>([\s\S]*?)<\/div>/)?.[1];
 assert.ok(notice);assert.match(notice,/无法确定步骤的起止位置/);assert.match(notice,/采集错误：[^<]*请/);
 assert.match(notice,/步骤与录像的对应关系尚未核验/);assert.doesNotMatch(notice,/STEP_BOUNDARY_AMBIGUOUS|STEP_MAPPING_NOT_VERIFIED|CAPTURE_FAILED|WINDOW_RECORDING_NOT_COMPLETE|<img/);
 assert.match(html,/<details class="window-recording-technical">[\s\S]*WINDOW_RECORDING_NOT_COMPLETE/);
 const visibleNotice=html.match(/<p class="notice warning" data-testid="window-recording-notice">([\s\S]*?)<\/p>/)?.[1]||'';assert.doesNotMatch(visibleNotice,/WINDOW_RECORDING_NOT_COMPLETE/);
 const complete=nativeEvidenceHtml(project,{...row,evidence_status:'COMPLETE',evidence_mapping:{status:'BOUND'},evidence_errors:[],step_replay:{status:'READY',steps:[]}});
 assert.match(complete,/<details class="native-evidence-mapping"><summary>步骤采集映射/);assert.doesNotMatch(complete,/native-evidence-issues|步骤回放：LEGACY/);
});

test('trusted null false zero empty string and empty array remain distinct from absent actual for pass and failure',()=>{
 for(const actual of [null,false,0,'',[]])for(const status of ['PASSED','FAILED']){
   const input={...row,status,step_replay:{steps:[captured(actual,status)]}};
   const [step]=executionSteps(nativeMediaRun(project,input));assert.deepEqual(step.actual,actual);assert.equal(step.actual_recorded,true);
   assert.equal(step.expected,'原用例预期原文');assert.equal(step.execution_status,status);
 }
 for(const change of [step=>{delete step.actual;},step=>{step.actual_present=false;},step=>{step.actual_recorded=false;},step=>{step.value_source='MODEL_SUMMARY';}]){
   const step=captured(null);change(step);assert.equal(executionSteps({step_replay:{steps:[step]}})[0].actual,'未单独采集可信实际值');
 }
});

test('all assertion details retain script expected actual status and source location independently of original expected',()=>{
 const assertions=[{matcher:'toBeNull',expected:null,actual:null,actual_present:true,value_source:'PLAYWRIGHT_MATCHER_ARGUMENTS',status:'PASSED',location:{file:'specs/a.mjs',line:9,column:1}},
 {matcher:'toEqual',expected:[],actual:[],actual_present:true,value_source:'PLAYWRIGHT_MATCHER_RESULT',status:'FAILED',location:'specs/a.mjs:10'},
 {matcher:'toBeVisible',expected:true,status:'PASSED',actual_present:false}];
 const html=nativeAssertionDetails({order:1,assertions},{});
 assert.match(html,/本步骤断言明细（3）/);assert.match(html,/toBeNull/);assert.match(html,/>null</);assert.match(html,/\[\]/);assert.match(html,/specs\/a.mjs:9:1/);assert.match(html,/未单独采集可信实际值/);
 const primary={...captured(null),assertions,primary_assertion_index:0,actual_source_assertion:{matcher_name:'toBeNull',message:'空值核对'}};
 assert.match(nativePrimaryActualLabel(primary),/第 1\/3 条断言：toBeNull · 空值核对/);
 const full=nativeEvidenceHtml(project,{...row,step_replay:{steps:[primary]}});
 assert.match(full,/原用例预期原文/);assert.match(full,/脚本断言预期/);
});
test('collector assertion_expected and parameterless matcher semantics preserve not and soft flags',()=>{
 const assertions=[{matcher_name:'toEqual',assertion_expected:[0,false],expected_present:true,actual:[1,false],actual_present:true,actual_recorded:true,value_source:'PLAYWRIGHT_MATCHER_ARGUMENTS',status:'FAILED'},
 {matcher_name:'toBeTruthy',is_not:true,is_soft:true,expected_present:false,actual:false,actual_present:true,actual_recorded:true,value_source:'PLAYWRIGHT_MATCHER_ARGUMENTS',status:'PASSED'}];
 const html=nativeAssertionDetails({order:1,assertions},{});
 assert.match(html,/0,\n  false/);assert.match(html,/not.toBeTruthy/);assert.match(html,/无显式预期参数/);assert.match(html,/soft/);assert.doesNotMatch(html,/断言预期未采集/);
});

test('native registered media uses native URLs and preserves window webpage replay identities',()=>{
 const input={...row,files:[file('window','trial_window_video'),file('web','trial_video'),file('replay','trial_step_replay_video')]};
 const run=nativeMediaRun(project,input),files=executionMediaFiles(run);
 assert.equal(files.window.file_id,'window');assert.equal(files.original.file_id,'web');assert.equal(files.replay.file_id,'replay');
 assert.equal(executionMediaUrl(run,'window'),'/api/case-library/projects/p/native-dsh/tasks/t/files/window');
 assert.equal(executionMediaUrl({...run,task_id:'foreign'},'window'),'');
 assert.equal(executionMediaUrl({...run,files:[{file_id:'window',artifact_url:'https://wrong/'}]},'window'),'');
});

test('native timeline retains exact run and frozen script identity for playback synchronization',()=>{
 const input={...row,step_replay:{steps:[captured(0)]},window_timeline:{schema:'workbench/window-step-timeline-v1',status:'VERIFIED',run_id:'r',candidate_sha256:S,duration_seconds:10,accuracy_seconds:.1,steps:[{step_id:'CASE_STEP_1',order:1,start_seconds:1,action_start_seconds:1,result_start_seconds:3,end_seconds:5,execution_status:'PASSED'}]}};
 const run=nativeMediaRun(project,input),timeline=verifiedWindowTimeline(run,10);
 assert.equal(timeline.status,'VERIFIED');assert.deepEqual(mediaStepPosition(timeline.steps,4),{step_id:'CASE_STEP_1',phase:'result'});
 assert.equal(verifiedWindowTimeline({...run,run_id:'foreign'},10).status,'UNAVAILABLE');assert.equal(verifiedWindowTimeline(run,11).status,'UNAVAILABLE');
});

test('rerun selections preserve frozen source identities and reject duplicate cases or incomplete hashes',()=>{
 const items=nativeRerunItems([row]);assert.deepEqual(items,[{source_task_id:'t',source_run_id:'r',case_id:'c',case_version:1,content_sha256:H,script_sha256:S,bundle_sha256:B}]);
 assert.throws(()=>nativeRerunItems([row,row]),/同一用例/);assert.throws(()=>nativeRerunItems([{...row,bundle_sha256:''}]),/身份不完整/);assert.throws(()=>nativeRerunItems([]),/至少选择/);
 assert.equal(nativeRerunItems(Array.from({length:21},(_,i)=>({...row,case_id:'case-'+i}))).length,21);
 const html=nativeRerunHtml(project,[{external_id:'TC-001',rows:[{...row,display_version:'D3'}]}]);assert.match(html,/不调用模型/);assert.match(html,/data-native-rerun-preview/);assert.match(html,/D3/);assert.match(html,new RegExp(B));
});

test('partial and blocked reruns terminate progress while stop-unconfirmed remains locked',()=>{
 for(const status of ['PARTIAL','BLOCKED','TIMED_OUT','COMPLETED'])assert.equal(nativeTaskProgress({task_id:'t',status},[]).terminal,true);
 const state=nativeTaskProgress({task_id:'t',status:'STOP_UNCONFIRMED'},[]);assert.equal(state.terminal,false);assert.equal(state.locked,true);
});

test('new and legacy timeout spellings count as failure while diagnostic pass never contributes',()=>{
 const records=[{...row,status:'TIMED_OUT'},{...row,run_id:'r2',case_id:'c2',status:'TIMEDOUT'},{...row,run_id:'d',purpose:'diagnostic',counts_for_case:false}];
 const state=nativeTaskProgress({task_id:'t',status:'PARTIAL'},records);assert.equal(state.failed,2);assert.equal(state.passed,0);
 assert.equal(nativeConsoleModel(project,{records}).failed,2);
});


test('restricted attribute reason is understandable without exposing attribute values',()=>{
 const assertion={matcher_name:'toHaveAttribute',status:'PASSED',value_source:'PLAYWRIGHT_MATCHER_ARGUMENTS',actual_present:true,actual_recorded:true,
  expected_present:true,actual:'actual-value-must-stay-hidden',assertion_expected:'expected-value-must-stay-hidden',message:'message-value-must-stay-hidden',
  target:'locator([data-x="target-value-must-stay-hidden"])',value_unavailable_reason:'SENSITIVE_OR_UNSUPPORTED_ATTRIBUTE_NOT_CAPTURED'};
 const step={order:1,assertions:[assertion]},before=JSON.stringify(step);
 const html=nativeAssertionDetails(step,{}),summary=nativeStepActualHtml(step);
 assert.match(html,/该属性不在安全采集范围；请检查测试断言或联系维护人员/);
 assert.match(html,/<details><summary>技术原因（原始代码）<\/summary><code>SENSITIVE_OR_UNSUPPORTED_ATTRIBUTE_NOT_CAPTURED<\/code><\/details>/);
 assert.match(html,/预期值未展示/);assert.match(html,/运行通过/);
 for(const secret of ['actual-value-must-stay-hidden','expected-value-must-stay-hidden','message-value-must-stay-hidden','target-value-must-stay-hidden']){
  assert.doesNotMatch(html,new RegExp(secret));assert.doesNotMatch(summary,new RegExp(secret));
 }
 assert.match(summary,/1 条断言实际值未采集/);assert.equal(nativeAssertionCoverage({step_replay:{steps:[step]}}).actual,0);
 assert.equal(JSON.stringify(step),before);
});

test('unavailable observation reasons have useful neutral messages and escape unknown input',()=>{
 const codes=[['LOCATOR_OBSERVATION_TIMEOUT','页面值采集超时'],['MATCHER_DID_NOT_EXPOSE_SAFE_ACTUAL','断言未提供可安全采集的实际值'],['SENSITIVE_OR_UNSUPPORTED_URL_NOT_CAPTURED','该地址不在安全采集范围']];
 for(const [reason,message] of codes){
  const html=nativeAssertionDetails({order:1,assertions:[{matcher_name:'toBe',status:'FAILED',actual_present:false,value_unavailable_reason:reason}]},{});
  assert.ok(html.includes(message));assert.match(html,/技术原因（原始代码）/);assert.match(html,/失败/);
 }
 const unknown=nativeAssertionDetails({order:1,assertions:[{matcher_name:'toBe',actual_present:false,value_unavailable_reason:'<img src=x onerror=1>'}]},{});
 assert.match(unknown,/未单独采集可信实际值；请检查测试断言或联系维护人员/);assert.doesNotMatch(unknown,/<img|技术原因（原始代码）/);
});

test('nested error capture reasons preserve the original evidence and suppress unsafe values',()=>{
 const error={value_source:'PLAYWRIGHT_MATCHER_RESULT',value_unavailable_reason:'SENSITIVE_OR_UNSUPPORTED_ATTRIBUTE_NOT_CAPTURED',actual:'hidden-nested',assertion_expected:'hidden-expected',actual_present:true};
 const assertion={matcher_name:'toHaveAttribute',status:'FAILED',error},before=JSON.stringify(assertion);
 const html=nativeAssertionDetails({order:1,assertions:[assertion]},{});
 assert.match(html,/该属性不在安全采集范围/);assert.doesNotMatch(html,/hidden-nested|hidden-expected/);assert.equal(JSON.stringify(assertion),before);
});

test('a failed assertion stays visible before successful observations even without a DOM value', () => {
  const assertions=[
    {matcher_name:'toBeVisible',status:'PASSED',actual:true,actual_present:true,value_source:'PLAYWRIGHT_LOCATOR_OBSERVATION',expected_present:true,assertion_expected:{timeout:15000}},
    {matcher_name:'toBeVisible',status:'FAILED',actual_present:false,value_unavailable_reason:'LOCATOR_OBSERVATION_UNAVAILABLE',location:{file:'specs/test.spec.mjs',line:22,column:11}},
    {matcher_name:'toContain',status:'FAILED',actual:[],actual_present:true,value_source:'PLAYWRIGHT_MATCHER_ARGUMENTS',expected_present:true,assertion_expected:'示例租户'},
  ];
  const input={...row,status:'FAILED',entry:'specs/test.spec.mjs',step_replay:{steps:[{...captured(null,'FAILED'),assertions}]}};
  const html=nativeEvidenceHtml(project,input);
  const summary=html.match(/<aside class="assertion-failure"[^>]*>([\s\S]*?)<\/aside>/)?.[1];
  assert.ok(summary);
  assert.match(summary,/第 2\/3 条/);assert.match(summary,/未采集到可见状态/);assert.match(summary,/specs\/test.spec.mjs:22/);
  assert.match(summary,/第 3\/3 条/);assert.match(summary,/应包含「示例租户」/);assert.match(summary,/空列表（0 项）/);
  assert.doesNotMatch(summary,/第 1\/3 条/);
  assert.doesNotMatch(nativeStepActualHtml({assertions}),/timeout/);
  const limited={...assertions[1],value_unavailable_reason:'SENSITIVE_LOCATOR_VALUE_NOT_CAPTURED',target_label:'hidden-target',assertion_expected:'hidden-expectation'};
  const protectedHtml=nativeEvidenceHtml(project,{...input,step_replay:{steps:[{...captured(null,'FAILED'),assertions:[limited]}]}});
  const card=protectedHtml.match(/<aside class="assertion-failure"[^>]*>([\s\S]*?)<\/aside>/)[1];
  assert.doesNotMatch(card,/hidden-target|hidden-expectation|data-failure-line/);
});

test('stop-unconfirmed history exposes a scoped stop recheck without allowing a new execution',()=>{
  const html=nativeTasksHtml({project_id:'p',cases:[]},{project_id:'p',tasks:[{task_id:'t',status:'STOP_UNCONFIRMED',kind:'FROZEN_SCRIPT_RERUN',items:[]}],records:[]});
  assert.match(html,/data-native-task-stop="t"[^>]*>核对停止结果/);
  assert.doesNotMatch(html,/data-native-task-stop="t"[^>]*disabled/);
});
