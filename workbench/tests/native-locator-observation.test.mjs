import test from 'node:test';
import assert from 'node:assert/strict';
import {observeLocatorActual,safeAttributeExpected,safeUrlExpected} from '../server/native-dsh/locator-observation.mjs';
import {nativeStepActualHtml,nativeAssertionCoverage,nativeEvidenceHtml} from '../web-v2/native-console-view.js';

test('enabled and disabled matcher observations retain true and false without changing the matcher',async()=>{
  for(const enabled of [true,false]){
    let calls=0;const locator={evaluateAll:async()=>({label:'Approve',node_count:1}),isEnabled:async()=>{calls++;return enabled;}};
    const a=await observeLocatorActual(locator,'toBeEnabled',[]),b=await observeLocatorActual(locator,'toBeDisabled',[],{not:true});
    assert.equal(a.actual,enabled);assert.equal(b.actual,!enabled);assert.equal(calls,2);
    assert.equal(a.observation_phase,'AFTER_MATCHER');assert.equal(b.value_source,'PLAYWRIGHT_LOCATOR_OBSERVATION');
  }
  const absent=await observeLocatorActual({evaluateAll:async()=>({label:'Approve',node_count:1})},'toBeEnabled',[]);
  assert.equal(absent,null);
});

test('locator observations use actual read results, preserve empty values and never substitute expected values',async()=>{
  let reads=0;
  const locator={evaluateAll:async()=>{reads++;return {actual:'',label:'Field',node_count:1};},toString:()=>"locator('#field')"};
  const observed=await observeLocatorActual(locator,'toHaveValue',['expected']);
  assert.equal(observed.actual,'');assert.equal(observed.value_source,'PLAYWRIGHT_LOCATOR_OBSERVATION');assert.equal(reads,1);
  assert.equal(observed.observation_phase,'AFTER_MATCHER');
  const unavailable=await observeLocatorActual({...locator,evaluateAll:async()=>{throw Error('closed');}},'toHaveValue',['expected']);
  assert.equal(unavailable.reason,'LOCATOR_OBSERVATION_UNAVAILABLE');assert.equal(Object.hasOwn(unavailable,'actual'),false);
});
test('sensitive, unsupported, accessor and timed-out observations stay unavailable without changing execution',async()=>{
  const secret=await observeLocatorActual({evaluateAll:async()=>({sensitive:true})},'toHaveValue',['secret']);
  assert.equal(secret.reason,'SENSITIVE_LOCATOR_VALUE_NOT_CAPTURED');assert.equal(Object.hasOwn(secret,'actual'),false);
  let touched=0;const accessor={get evaluateAll(){touched++;throw Error('getter');}};
  assert.equal(await observeLocatorActual(accessor,'toHaveText',['x']),null);assert.equal(touched,0);
  assert.equal(await observeLocatorActual({evaluateAll:()=>assert.fail()},'unknown',[]),null);
  assert.equal((await observeLocatorActual({evaluateAll:()=>new Promise(()=>{})},'toHaveText',['x'])).reason,'LOCATOR_OBSERVATION_TIMEOUT');
});
test('common matchers capture only their independently observed values after the matcher',async()=>{
  const attrs={'aria-expanded':'false'};
  const element={matches:()=>false,getAttribute:name=>attrs[name]??null,tagName:'BUTTON',textContent:'设备中心',closest:()=>null};
  const locator={evaluateAll:async(fn,opts)=>fn([element],opts),toString:()=>"locator('button')",isHidden:async()=>false};
  const text=await observeLocatorActual(locator,'toContainText',['设备']);
  const attr=await observeLocatorActual(locator,'toHaveAttribute',['aria-expanded','true']);
  const hidden=await observeLocatorActual(locator,'toBeHidden',[]);
  assert.equal(text.actual,'设备中心');assert.equal(attr.actual,'false');assert.equal(hidden.actual,false);
  for(const value of [text,attr,hidden]){assert.equal(value.observation_phase,'AFTER_MATCHER');assert.equal(value.value_source,'PLAYWRIGHT_LOCATOR_OBSERVATION');assert.ok(value.observed_at);}
  const absent={...locator,evaluateAll:async(fn,opts)=>fn([],opts),isHidden:async()=>true};
  assert.equal((await observeLocatorActual(absent,'toBeHidden',[])).actual,true);
  assert.equal((await observeLocatorActual({...locator,evaluateAll:async()=>{throw Error('closed');}},'toBeHidden',[])).reason,'LOCATOR_OBSERVATION_UNAVAILABLE');
});
test('sensitive attribute names, values and URL details never leave the observation',async()=>{
  let reads=0;
  const element={matches:()=>false,getAttribute:name=>name==='aria-expanded'?'arbitrary-secret-value':null,tagName:'BUTTON',closest:()=>null};
  const locator={evaluateAll:async(fn,opts)=>{reads++;return fn([element],opts);}};
  assert.equal((await observeLocatorActual(locator,'toHaveAttribute',['data-token','x'])).reason,'SENSITIVE_OR_UNSUPPORTED_ATTRIBUTE_NOT_CAPTURED');
  assert.equal(reads,0);
  const attr=await observeLocatorActual(locator,'toHaveAttribute',['aria-expanded','true']);
  assert.equal(attr.reason,'SENSITIVE_OR_UNSUPPORTED_ATTRIBUTE_NOT_CAPTURED');assert.equal(Object.hasOwn(attr,'actual'),false);
  assert.equal(safeAttributeExpected('aria-expanded','false'),true);
  assert.equal(safeAttributeExpected('data-token','sample-secret'),false);
  assert.equal(safeAttributeExpected('aria-expanded','sample-secret'),false);
  const page=url=>({locator:()=>({evaluateAll:async(fn,opts)=>fn([{matches:()=>false,getAttribute:()=>null,tagName:'HTML',closest:()=>null,ownerDocument:{location:{href:url}}}],opts)})});
  const safe=await observeLocatorActual(page('http://127.0.0.1:4479/architecture/'),'toHaveURL',['ignored']);
  assert.equal(safe.actual,'http://127.0.0.1:4479/architecture/');assert.equal(safe.observation_phase,'AFTER_MATCHER');
  for(const url of ['http://user:pass@example.com/app/','http://example.com/app/?token=abc','http://example.com/app/#secret','http://example.com/token/','http://example.com/a123456789/']){
    assert.equal(safeUrlExpected(url),false);
    const value=await observeLocatorActual(page(url),'toHaveURL',['ignored']);
    assert.equal(value.reason,'SENSITIVE_OR_UNSUPPORTED_URL_NOT_CAPTURED');assert.equal(Object.hasOwn(value,'actual'),false);
    assert.ok(!JSON.stringify(value).includes('abc'));assert.ok(!JSON.stringify(value).includes('user:pass'));
  }
  assert.equal(safeUrlExpected('http://127.0.0.1:4479/architecture/'),true);
});
test('step summary pairs chronological page values with expectations instead of promoting an arbitrary HTTP code',()=>{
  const dom=(value,expected)=>({matcher_name:'toHaveText',actual:value,assertion_expected:expected,expected_present:true,actual_present:true,actual_recorded:true,value_source:'PLAYWRIGHT_LOCATOR_OBSERVATION',status:'PASSED',target_label:'页面反馈',target:"locator('#feedback')",observed_at:'2026-10-16T03:00:00.000Z'});
  const code={matcher_name:'toBe',actual:409,assertion_expected:409,actual_present:true,value_source:'PLAYWRIGHT_MATCHER_ARGUMENTS',status:'PASSED'};
  const step={order:1,expected:'拒绝重复操作',assertions:[code,dom('已完成，不能重复','已完成，不能重复'),dom('<img>','<img>')]};
  const html=nativeStepActualHtml(step);assert.match(html,/已完成，不能重复/);assert.match(html,/断言预期/);assert.match(html,/实际值/);
  assert.doesNotMatch(html,/>409<|<img>/);assert.match(html,/&lt;img&gt;/);assert.match(html,/3\/3/);
  const message={...code,actual:'重复完成已被拒绝',assertion_expected:'',expected_present:true,is_not:true};
  const textSummary=nativeStepActualHtml({assertions:[code,message]});
  assert.match(textSummary,/重复完成已被拒绝/);assert.match(textSummary,/原断言实参/);assert.doesNotMatch(textSummary,/>409</);
  assert.deepEqual(nativeAssertionCoverage({step_replay:{steps:[step]}}),{total:3,actual:3,missing:0});
  const old={...step,assertions:[code,{matcher_name:'toHaveText',actual_present:false}]};
  assert.match(nativeStepActualHtml(old),/1 条断言实际值未采集/);
  const evidence=nativeEvidenceHtml({project_id:'p',cases:[]},{...old,project_id:'p',files:[],evidence_status:'COMPLETE',step_replay:{steps:[old]}});
  assert.match(evidence,/断言实际 1\/2 · 采集不完整/);
});
