import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { renderReport } from '../server/report-layout.mjs';

// Browser-only fixture: a rendered string, no workbench/server or model call.
const assertion=(actual,expected,overrides={})=>({status:'PASSED',matcher_name:'toEqual',value_source:'PLAYWRIGHT_MATCHER_RESULT',expected_present:true,actual,assertion_expected:expected,...overrides});
const htmlFor=(assertions,status='PASSED',overrides={})=>renderReport({project:{project_id:'readability',name:'可读性测试'},report_id:'fixture',scope:'native_task',created_at:'2026-10-31T00:00:00Z',counts:{requested:1,executed:1,passed:status==='PASSED'?1:0,failed:status==='FAILED'?1:0,not_run:0},entries:[{case_id:'c',external_id:'UI-1',title:'记录',case_type:'UI',state:status,result:status,evidence_status:'COMPLETE',content:{steps:[{order:1,action:'查看记录',expected:'核对记录'}]},steps:[{order:1,status,assertions,...overrides}],media:[]}]});

test('record values are readable without inventing field meaning; nearby details retain trustworthy complete evidence',async()=>{
  const browser=await chromium.launch({headless:true});
  const page=await browser.newPage({javaScriptEnabled:false});
  try{
    const rows=[{code:'ARCH-A',name:'Alpha'},{code:'ARCH-B',name:'Beta'}];
    await page.setContent(htmlFor([assertion(rows,rows)]));
    const cell=page.locator('table.steps tbody tr').first().locator('td').last();
    const visible=await cell.innerText();
    assert.match(visible,/ARCH-A/);assert.match(visible,/Alpha/);assert.match(visible,/ARCH-B/);assert.match(visible,/Beta/);
    assert.doesNotMatch(visible,/code\s*：|name\s*：/,'ordinary summary should not require reading raw keys');
    assert.doesNotMatch(visible,/(?:编号|名称)\s*[（(]\s*(?:code|name)/,'do not invent business meaning from generic keys');
    const detail=cell.locator('details').first();assert.equal(await detail.count(),1,'完整字段详情紧邻步骤实测');
    const summary=detail.locator('summary');assert.match(await summary.innerText(),/字段|原始/);
    await summary.focus();await page.keyboard.press('Enter');
    assert.equal(await detail.evaluate(el=>el.open),true,'原生展开控件可通过键盘操作');
    const all=await detail.innerText();
    assert.match(all,/code/);assert.match(all,/name/);for(const v of ['ARCH-A','Alpha','ARCH-B','Beta'])assert.ok(all.includes(v));
    assert.doesNotMatch(await cell.innerText(),/预期\s+共\s*2\s*项/,'equal passed expectation must not be repeated');

    const expected=[{code:'X',name:'SAME'},{code:'Y',name:'SAME'},{code:'Z',name:'SAME'},{code:'expected-fourth',name:'tail'}];
    const actual=[...expected.slice(0,3),{code:'actual-fourth',name:'tail'}];
    await page.setContent(htmlFor([assertion(actual,expected,{status:'FAILED'})],'FAILED'));
    const failed=page.locator('table.steps tbody tr').first().locator('td').last();
    assert.doesNotMatch(await failed.innerText(),/符合预期/);
    const content=await failed.textContent();assert.match(content,/actual-fourth/);assert.match(content,/expected-fourth/);
    assert.match(content,/实际/);assert.match(content,/预期/);
    assert.match(await page.locator('#attention').innerText(),/不同|差异|不一致/,'the failure summary must explain when matching previews hide a full-value difference');

    const escaped=[{code:'<script>secret()</script>',name:'A&B',other:false},{code:'',name:null,other:0}];
    await page.setContent(htmlFor([assertion(escaped,escaped)]));
    const safe=page.locator('table.steps tbody tr').first().locator('td').last();
    assert.equal(await safe.locator('script').count(),0);
    const safeText=await safe.textContent();
    for(const v of ['<script>secret()</script>','A&B','false','0','null'])assert.ok(safeText.includes(v),v);
    assert.match(safeText,/""|空字符串/, 'empty string is not the same as missing or null');

    const nested=[{code:'return 1',name:'foo',nested:{'<img src=x onerror=alert(1)>':'A&B'}}];
    await page.setContent(htmlFor([assertion(nested,nested)]));
    const nestedCell=page.locator('table.steps tbody tr').first().locator('td').last();
    assert.equal(await nestedCell.locator('img').count(),0,'untrusted object keys are escaped');
    assert.match(await nestedCell.textContent(),/return 1/);assert.match(await nestedCell.textContent(),/foo/);
    assert.match(await nestedCell.textContent(),/<img src=x onerror=alert\(1\)>/);

    // Different records can have identical compact values. They must remain
    // separately inspectable rather than being collapsed by summary text.
    await page.setContent(htmlFor([assertion([{code:'SAME'}],[{code:'SAME'}]),assertion([{name:'SAME'}],[{name:'SAME'}])]));
    const distinct=page.locator('table.steps tbody tr').first().locator('td').last();
    const distinctText=await distinct.textContent();
    assert.match(distinctText,/code/);assert.match(distinctText,/name/);
    assert.ok((distinctText.match(/SAME/g)||[]).length>=2);
    assert.ok(((await distinct.innerText()).match(/SAME/g)||[]).length>=2,'distinct assertions are not collapsed solely because their summaries match');

    await page.setContent(htmlFor([assertion(0,0),assertion('0','0'),assertion(false,false),assertion('false','false')]));
    const scalar=page.locator('table.steps tbody tr').first().locator('td').last();
    const scalarText=await scalar.innerText();
    assert.equal((scalarText.match(/相等比较：通过/g)||[]).length,4,'different scalar types are not the same assertion');
    assert.match(scalarText,/["“]0["”]|0\s*（(?:文本|字符串)）|(?:文本|字符串)\s*[:：]\s*0/,'string 0 must be distinguishable from numeric 0');
    assert.match(scalarText,/["“]false["”]|false\s*（(?:文本|字符串)）|(?:文本|字符串)\s*[:：]\s*false/,'string false must be distinguishable from boolean false');

    // A difference beyond the preview boundary must not disappear from the
    // adjacent details, and both actual and expected remain distinguishable.
    const expObject=Object.fromEntries(Array.from({length:9},(_,i)=>['field'+i,i===8?'expected-ninth':i]));
    const actObject={...expObject,field8:'actual-ninth'};
    await page.setContent(htmlFor([assertion(actObject,expObject,{status:'FAILED'})],'FAILED'));
    const longObject=page.locator('table.steps tbody tr').first().locator('td').last();
    const longText=await longObject.textContent();
    assert.match(longText,/expected-ninth/);assert.match(longText,/actual-ninth/);
    assert.doesNotMatch(await longObject.innerText(),/符合预期/);
    assert.match(await page.locator('#attention').innerText(),/不同|差异|不一致/);

    const typedActual=[{code:0,name:false,x:null}],typedExpected=[{code:'0',name:'false',x:'null'}];
    await page.setContent(htmlFor([assertion(typedActual,typedExpected,{status:'FAILED'})],'FAILED'));
    const typed=page.locator('table.steps tbody tr').first().locator('td').last().locator('details').first();
    const typedText=await typed.textContent();
    for(const v of ['0','false','null']){
      const quoted=typedText.includes(`"${v}"`)||typedText.includes(`“${v}”`);
      const typedLabel=typedText.includes(`字符串：${v}`)||typedText.includes(`字符串 ${v}`)||typedText.includes(`${v}（字符串）`);
      assert.ok(quoted||typedLabel,`预期字符串 ${v} 不能与数字、布尔或 null 同形`);
    }

    const reordered=[{code:'FIRST_CODE',name:'FIRST_NAME'},{name:'SECOND_NAME',code:'SECOND_CODE'}];
    await page.setContent(htmlFor([assertion(reordered,reordered)]));
    const reorderedCell=page.locator('table.steps tbody tr').first().locator('td').last();
    const reorderedVisible=(await reorderedCell.innerText()).replace(/\s+/g,' ');
    if(/第\s*2\s*条/.test(reorderedVisible)){
      assert.match(reorderedVisible,/第\s*2\s*条\s*[:：]\s*SECOND_NAME\s*[·、，,]\s*SECOND_CODE/,'values claimed to follow each original row must follow that row');
    }

    await page.setContent(htmlFor([assertion('FIRST','FIRST',{target_label:'第一项'}),assertion('SECOND','SECOND',{target_label:'第二项'})]));
    const simple=page.locator('table.steps tbody tr').first().locator('td').last();
    assert.match(await simple.innerText(),/FIRST[^\n]*\n[^\n]*第二项/,'ordinary assertion results remain visually separated');

    await page.setContent(htmlFor([assertion('NOT_TRUSTED','x',{actual_recorded:false,status:'FAILED'})],'FAILED'));
    const untrusted=page.locator('table.steps tbody tr').first().locator('td').last();
    assert.doesNotMatch(await untrusted.textContent(),/NOT_TRUSTED/);

    // Distinct failure assertions with the same first three preview items must
    // remain separate; an exactly duplicated assertion can still be removed.
    const sameExpected=[1,2,3,9], a=assertion([1,2,3,4],sameExpected,{status:'FAILED'}), b=assertion([1,2,3,5],sameExpected,{status:'FAILED'});
    await page.setContent(htmlFor([a,b,{...a}],'FAILED'));
    const issueText=await page.locator('#attention').innerText();
    assert.equal((issueText.match(/完整记录不同/g)||[]).length,2,'summary deduplication must compare full assertion facts, not truncated text');

    // Numeric 0 and textual "0" are already visibly distinct and no record
    // details exist, so the summary must not send readers to a nonexistent
    // expansion. The structured truncation case above must still link to one.
    for(const value of [0,false,null]){
      await page.setContent(htmlFor([assertion(value,String(value),{status:'FAILED'})],'FAILED'));
      const scalarFailure=await page.locator('#attention').innerText();
      assert.ok(scalarFailure.includes(`"${value}"`));assert.ok(scalarFailure.includes(`实际 ${value}`));
      assert.doesNotMatch(scalarFailure,/展开详情|展开区/,'a scalar has no structured details to expand');
      assert.equal(await page.locator('table.steps tbody tr td:last-child details').count(),0);
    }

    // A historical direct observation may carry source case prose in the
    // generic expected field. It is not recorded matcher input and must not be
    // attributed as structured assertion evidence in the new nearby details.
    const prose='原用例目标：记录符合合同';
    await page.setContent(htmlFor([],'PASSED',{actual:[{code:'ARCH-A',name:'Alpha'}],value_source:'PLAYWRIGHT_LOCATOR_OBSERVATION',expected:prose}));
    const direct=page.locator('table.steps tbody tr').first().locator('td').last();
    const directDetail=direct.locator('details').first();
    assert.equal(await directDetail.count(),1);
    assert.match(await directDetail.textContent(),/ARCH-A/);
    assert.doesNotMatch(await directDetail.textContent(),/原用例目标：记录符合合同|预期（完整字段和值）/,'case prose is not a recorded matcher expectation');

    const blankKeys=JSON.parse('[{"":"EMPTY_VALUE"," ":"SPACE_VALUE","\\t":"TAB_VALUE","<img src=x>":"HTML_VALUE"}]');
    await page.setContent(htmlFor([assertion(blankKeys,blankKeys)]));
    const blankDetails=page.locator('table.steps tbody tr').first().locator('td').last().locator('details').first();
    const blankText=await blankDetails.textContent();
    assert.match(blankText,/空字段名|字段名为空/);assert.match(blankText,/空白.{0,4}(?:字段|字符)|字段名[^。\n]{0,8}空白/);
    for(const value of ['EMPTY_VALUE','SPACE_VALUE','TAB_VALUE','HTML_VALUE','<img src=x>'])assert.ok(blankText.includes(value),value);
    assert.match(blankText,/""/);assert.match(blankText,/" "/);assert.match(blankText,/\\t/);
    assert.equal(await blankDetails.locator('img').count(),0,'special field names are escaped');
  }finally{await browser.close();}
});
