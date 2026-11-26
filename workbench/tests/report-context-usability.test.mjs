import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { renderReport } from '../server/report-snapshots.mjs';

const makeReport = (preconditions, testData) => renderReport({
  project: { project_id: 'project-synthetic-context', name: '合成报告' },
  report_id: 'report-synthetic-context',
  scope: 'native_task',
  created_at: '2026-11-01T00:00:00.000Z',
  counts: { requested: 1, executed: 1, passed: 1, failed: 0, not_run: 0 },
  entries: [{
    case_id: 'case-synthetic', external_id: 'UI-SYNTHETIC', title: '合成用例',
    case_version: 1, case_type: 'UI', state: 'PASSED', result: 'PASSED',
    evidence_status: 'COMPLETE', run_id: 'run-synthetic',
    content: { preconditions, test_data: testData, steps: [] },
    steps: [], media: [],
  }],
});

const fieldText = (html, heading) => {
  const match = html.match(new RegExp(`<h4>${heading}</h4><p>([\\s\\S]*?)</p>`));
  assert.ok(match, `${heading} field is rendered`);
  return match[1];
};

test('empty report context explains that the field was not filled, without hiding meaningful falsy values', () => {
  for (const empty of [undefined, null, '', '  \n\t']) {
    const html = makeReport(empty, empty);
    for (const field of ['前置条件', '测试数据']) {
      assert.match(fieldText(html, field), /^(?:未填写|未记录)$/, `${field} with ${JSON.stringify(empty)}`);
    }
  }
  for (const [value, expected] of [[false, 'false'], [0, '0'], ['原始测试值', '原始测试值']]) {
    const html = makeReport(value, value);
    assert.equal(fieldText(html, '前置条件'), expected);
    assert.equal(fieldText(html, '测试数据'), expected);
  }
});

test('report details action says what clicking will do in both native details states', async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.DSH_PROBE_BROWSER_EXECUTABLE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.abort());
    await page.setContent(makeReport('', ''));
    const details = page.locator('details.case-detail');
    const summary = details.locator('summary').first();
    assert.equal(await details.evaluate(node => node.open), true, 'single case starts expanded');
    assert.match(await summary.innerText(), /收起详情/);
    assert.doesNotMatch(await summary.innerText(), /查看详情/);
    await summary.click();
    assert.equal(await details.evaluate(node => node.open), false);
    assert.match(await summary.innerText(), /查看详情/);
    assert.doesNotMatch(await summary.innerText(), /收起详情/);
    await summary.click();
    assert.equal(await details.evaluate(node => node.open), true);
    assert.match(await summary.innerText(), /收起详情/);
    assert.doesNotMatch(await summary.innerText(), /查看详情/);
  } finally {
    await browser.close();
  }
});
