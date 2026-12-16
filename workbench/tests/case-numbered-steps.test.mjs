import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { contentHash, inspectWorkbook, parseWorksheet } from '../server/cases/excel.mjs';
import { CaseLibraryManager } from '../server/cases/manager.mjs';
import { CaseLibraryStore } from '../server/cases/store.mjs';
import { exportCasesWorkbook } from '../server/cases/design.mjs';
import { stripLeadingStepNumber } from '../web-v2/case-content-view.js';

const actionGroups = [
  '运行前确认已登录\n1. 打开列表\n• 核对筛选区\n\n  1. 查看筛选项\n  - 保留默认值',
  '２、输入条件\n* 输入 3.5kW',
  '3）执行查询\n　4. 记录分页\n结果可能分页',
  '（４）清空条件\n▪ 检查选项',
  '步骤 5：重置',
  'Step 6. 退出',
];
const actions = actionGroups[0] + '\n\n' + actionGroups.slice(1).join('\n');
const results = ['1. 列表出现\n· 显示筛选区', '２）条件保留', '(3) 返回查询结果',
  '４．条件清空', '步骤5: 恢复默认', 'sTeP 6：回到首页'];
const paired = actionGroups.map((action, index) => ({ order: index + 1, action, expected: results[index] }));
const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function workbook(file, pairs, expectedHeader = '预期结果') {
  const headers = ['用例编号', '用例标题', '测试步骤', expectedHeader, '内容状态', '用例层级'];
  const rows = [headers, ...pairs.map(([action, expected], index) =>
    [`CASE-${index + 1}`, '顶层编号', action, expected, '已确认', 'UI'])];
  if (file.endsWith('.csv')) {
    return Buffer.from(rows.map(row => row.map(value => `"${value.replaceAll('"', '""')}"`).join(',')).join('\r\n'));
  }
  const book = new ExcelJS.Workbook();
  book.addWorksheet('用例').addRows(rows);
  return Buffer.from(await book.xlsx.writeBuffer());
}

async function parse(file, pairs, { mode = 'AUTO', header } = {}) {
  const sourceBytes = await workbook(file, pairs, header);
  const { sheets: [sheet] } = await inspectWorkbook(file, { sourceBytes });
  const { rows } = await parseWorksheet(file, { sourceBytes, file_name: file, sheet_name: sheet.name,
    mapping: sheet.suggested_mapping, upload_sha256: 'F'.repeat(64), expected_mode: mode });
  return rows;
}

for (const extension of ['xlsx', 'csv']) {
  test(`16 physical lines in ${extension} form six steps and a missing fourth result keeps 5 and 6 aligned`, async () => {
    assert.equal(actions.split('\n').length, 16);
    const reordered = [results[2], results[0], results[5], results[1], results[3], results[4]].join('\n');
    const missingFourth = results.filter((_, index) => index !== 3).join('\n');
    const [complete, missing, emptyMarker] = await parse(`numbered.${extension}`, [
      [actions, reordered],
      [actions, missingFourth],
      [actions, results.map((result, index) => index === 3 ? '4. ' : result).join('\n')],
    ]);
    assert.deepEqual(complete.content.steps, paired);
    assert.equal(complete.content.status, 'CONFIRMED');
    assert.deepEqual(complete.issues, []);
    assert.equal(complete.root_source.source_fields['预期结果'], reordered);
    assert.equal(complete.root_source.source_fields['测试步骤'], actions);
    assert.equal(complete.content_sha256, contentHash(complete.content));
    for (const item of [missing, emptyMarker]) {
      assert.deepEqual(item.content.steps, paired.map(step => step.order === 4 ? { ...step, expected: '' } : step));
      assert.equal(item.content.status, 'PENDING_CONFIRMATION');
      assert.equal(item.issues.length, 1);
      assert.deepEqual(item.issues[0], {
        severity: 'CLARIFICATION', code: 'STEP_EXPECTED_MISSING', field: 'expected',
        row: item.source_location.row, cell_line: 13, original_action: actionGroups[3],
        original_expected: item === missing ? '' : '4. ',
        message: `第${item.source_location.row}行步骤4（单元格第13行）动作“${actionGroups[3]}”缺少对应预期，保持待澄清。`,
      });
    }
  });
}

test('CSV normalizes physical line breaks for grouping and keeps baseline indentation and all unordered markers', async () => {
  const original = '　1. 输入\r  \r\n　　1. 子项\r\n\t\t1. 另一个子项\r'
    + '• a\r- b\r* c\r· d\r▪ e\r◦ f\r● g\r○ h\r– i\r— j\r\n\r\n　2. 保存';
  const [item] = await parse('indent.csv', [[original, '　1. 有输入\n　　1. 有子项\n　2. 数据保存']]);
  assert.deepEqual(item.issues, []);
  assert.deepEqual(item.content.steps, [
    { order: 1, action: original.replace(/\r\n?/g, '\n').split('\n\n　2. 保存')[0], expected: '　1. 有输入\n　　1. 有子项' },
    { order: 2, action: '　2. 保存', expected: '　2. 数据保存' },
  ]);
  assert.equal(item.root_source.source_fields['测试步骤'], original);
});

test('decimal values, addresses, dates, bare numbers and continuous step references stay physical lines', async () => {
  const ordinary = ['3.5kW', '127.0.0.1', '2026.12.16', '３．５kW', '2026年验收', '100%', '3 台',
    '步骤1和步骤2均适用', 'Step 1and Step 2 apply', '0. 值', '０）值'];
  const [item] = await parse('ordinary.csv', [[ordinary.join('\n'), ordinary.map(value => '核对 ' + value).join('\n')]]);
  assert.equal(item.root_source.expected_mode, undefined);
  assert.deepEqual(item.issues, []);
  assert.deepEqual(item.content.steps.map(step => step.action), ordinary);
});

test('explicit FINAL and final-result headers merge both numbered columns even with repeated numbers', async () => {
  const sourceAction = '1. 打开\n1. 保存\n';
  const sourceResult = '1. 显示列表\n1. 已保存\n';
  for (const options of [{ mode: 'FINAL' }, { header: '最终预期' }, { header: '最终预期结果' }]) {
    const [item] = await parse('final.xlsx', [[sourceAction, sourceResult]], options);
    assert.equal(item.root_source.expected_mode, 'FINAL');
    assert.deepEqual(item.issues, []);
    assert.deepEqual(item.content.steps, [{ order: 1, action: sourceAction, expected: sourceResult }]);
  }
});

test('AUTO merges one unnumbered final result at the end and keeps numbered or trailing-empty expectations per step', async () => {
  const action = '1. 打开\n• 核对初始状态\n2. 保存\n• 等待完成';
  const [single, logicalEnd, physicalEnd, trailingBlank, numbered, oneGroup] = await parse('auto.csv', [
    [action, '结果'], [action, '\n结果'], [action, '\n\n\n结果'], [action, '结果\n'],
    [action, '2. 结果'], ['1. 保存\n• 等待完成', '结果'],
  ]);
  for (const item of [single, logicalEnd, physicalEnd]) {
    assert.equal(item.root_source.expected_mode, 'FINAL');
    assert.deepEqual(item.content.steps, [{ order: 1, action, expected: '结果' }]);
    assert.deepEqual(item.issues, []);
  }
  for (const [item, expected, missingLine] of [[trailingBlank, ['结果', ''], 3], [numbered, ['', '2. 结果'], 1]]) {
    assert.equal(item.root_source.expected_mode, undefined);
    assert.deepEqual(item.content.steps.map(step => step.expected), expected);
    assert.deepEqual(item.issues.map(issue => [issue.code, issue.cell_line]), [['STEP_EXPECTED_MISSING', missingLine]]);
  }
  assert.equal(oneGroup.root_source.expected_mode, undefined);
  assert.equal(oneGroup.content.steps.length, 1);
  assert.deepEqual(oneGroup.issues, []);
});

test('numbered actions use unnumbered expectation slots without shifting later or extra results', async () => {
  const action = '4. 打开\n• 看列表\n5. 修改\n6. 保存';
  const [exact, gap, extra, strict] = await parse('slots.csv', [
    [action, '列表出现\n修改成功\n保存成功'],
    [action, '列表出现\n\n保存成功'],
    [action, '列表出现\n\n保存成功\n归属不明'],
    [action, '单个结果'],
  ], { mode: 'PER_STEP' });
  assert.deepEqual(exact.issues, []);
  assert.deepEqual(exact.content.steps.map(step => step.expected), ['列表出现', '修改成功', '保存成功']);
  for (const item of [gap, extra]) {
    assert.deepEqual(item.content.steps.map(step => step.expected), ['列表出现', '', '保存成功']);
    assert.match(item.issues[0].message, /步骤5（单元格第3行）/);
  }
  assert.deepEqual(extra.issues.map(issue => [issue.code, issue.cell_line]), [
    ['STEP_EXPECTED_MISSING', 3], ['STEP_ACTION_MISSING', 4],
  ]);
  assert.equal(strict.root_source.expected_mode, undefined);
  assert.deepEqual(strict.content.steps.map(step => step.expected), ['单个结果', '', '']);
});

test('numbered expectations address physical action slots and diagnose extra expectations at their own start lines', async () => {
  const [expectedOnly, extra] = await parse('expected.csv', [
    ['查看\n\n保存\n退出', '3. 已保存\n2. 多余\n1. 列表出现'],
    ['4) 查看\n6) 保存', '6. 已保存\n7. 多余\n4. 列表出现'],
  ]);
  assert.deepEqual(expectedOnly.content.steps, [
    { order: 1, action: '查看', expected: '1. 列表出现' },
    { order: 2, action: '保存', expected: '3. 已保存' },
    { order: 3, action: '退出', expected: '' },
  ]);
  assert.deepEqual(expectedOnly.issues.map(issue => [issue.code, issue.cell_line]), [
    ['STEP_ACTION_MISSING', 2], ['STEP_EXPECTED_MISSING', 4],
  ]);
  assert.deepEqual(extra.content.steps.map(step => step.expected), ['4. 列表出现', '6. 已保存']);
  assert.deepEqual(extra.issues.map(issue => [issue.code, issue.cell_line]), [['STEP_ACTION_MISSING', 2]]);
  assert.match(extra.issues[0].message, /步骤7（单元格第2行）缺少对应动作/);
});

test('duplicate top-level numbers error in each column independently and bypass pairing', async () => {
  const [item] = await parse('duplicate.csv', [['4. 打开\n  4. 子项\n（０４）保存', '4. 已打开\nStep 4: 已保存']]);
  assert.deepEqual(item.content.steps, []);
  assert.deepEqual(item.issues.map(issue => [issue.severity, issue.code, issue.field, issue.row, issue.cell_line]), [
    ['ERROR', 'STEP_NUMBER_DUPLICATE', 'steps', 2, 3], ['ERROR', 'STEP_NUMBER_DUPLICATE', 'expected', 2, 2],
  ]);
  assert(item.issues.every(issue => /第2行.+步骤4（单元格第[23]行）序号重复/.test(issue.message)));
});

test('native Excel export and unchanged reimport preserve numbered step text, source fields, and content hash', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'numbered-steps-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new CaseLibraryStore(root);
  await store.init();
  const manager = new CaseLibraryManager(store);
  const project = await manager.createProject({ name: '编号回导' });
  const upload = (fileName, contentType, body) => manager.upload({ fileName, contentType, body });
  const imported = await upload('numbered.csv', 'text/csv', await workbook('numbered.csv', [[actions, results.join('\n')]]));
  const preview = await manager.preview(project.project_id, { upload_id: imported.upload_id });
  assert.deepEqual(preview.items[0].content.steps, paired);
  await manager.confirm(project.project_id, preview.preview_id);

  const pkg = await manager.exportPackage(project.project_id);
  const bytes = await exportCasesWorkbook(pkg);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  const sheet = book.getWorksheet('测试用例');
  assert.equal(sheet.getCell('G2').value, paired.map(step => `${step.order}. ${step.action}`).join('\n'));
  assert.equal(sheet.getCell('H2').value, paired.map(step => `${step.order}. ${step.expected}`).join('\n'));
  const exported = await upload('exported.xlsx', xlsxType, bytes);
  const returned = await manager.preview(project.project_id, { upload_id: exported.upload_id });
  assert.equal(returned.summary.DUPLICATE, 1);
  assert.equal(returned.source_detail.visible_change_count, 0);
  assert.deepEqual(returned.items[0].content, preview.items[0].content);
  assert.deepEqual(returned.items[0].root_source, preview.items[0].root_source);
  assert.equal(returned.items[0].content_sha256, preview.items[0].content_sha256);
});

test('stripLeadingStepNumber removes only the matching first-line marker and keeps later lines verbatim', () => {
  for (const prefix of ['1.', '1、', '1)', '1）', '(1)', '（１）', '１．', '步骤1:', '步骤 1：', 'STEP 1.', 'Step 1']) {
    assert.equal(stripLeadingStepNumber(`　${prefix} 内容\r\n  • 子项\n2. 继续`, 1), '内容\r\n  • 子项\n2. 继续');
  }
  assert.equal(stripLeadingStepNumber('4. \n• 内容', 4), '\n• 内容');
  assert.equal(stripLeadingStepNumber('1、<内容>', 1), '<内容>');
  for (const text of ['1.5kW', '１．５kW', '步骤1和步骤2', 'Step 1.5', '2. 其他', '100%', '说明\n1. 内容']) {
    assert.equal(stripLeadingStepNumber(text, 1), text);
  }
});
