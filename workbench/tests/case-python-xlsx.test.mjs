import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import {inspectWorkbook, parseWorksheet} from '../server/cases/excel.mjs';
import {openPythonWorkbook} from '../server/cases/python-xlsx-workbook.mjs';

test('Excel recognises final results per case without changing aligned steps or ambiguous lines', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('用例');
  sheet.addRow(['用例编号', '标题', '操作步骤', '预期结果', '内容状态', '实际结果']);
  const actions = '1. 打开列表\n\n2. 输入 3.65 V\n3. 点击查询';
  sheet.addRow(['A', '查询', actions, '列表仅显示 3.65 V', '已确认', '历史不通过']);
  sheet.addRow(['B', '逐步', '查看\n\n重置', '有结果\n\n条件清空', '待确认']);
  sheet.addRow(['C', '只在最后一行写结果', '输入\n保存', '\n记录已更新', '待确认']);
  sheet.addRow(['D', '漏填中间预期', '查看\n修改\n保存', '有结果\n\n已保存', '已确认']);
  sheet.addRow(['E', '末步留空', '查看\n修改', '有结果\n', '已确认']);
  sheet.addRow(['F', '无预期', '查看\n修改', '  ', '已确认', '历史通过']);
  sheet.addRow(['G', '预期无动作', '查看\n\n保存', '\n归属不明', '已确认']);
  sheet.addRow(['H', '无动作', '', '记录已更新', '已确认']);
  sheet.addRow(['I', '预期是公式', '查看\n修改', {formula: '1+2', result: 3}, '已确认']);
  const file = 'cases.xlsx', sourceBytes = Buffer.from(await workbook.xlsx.writeBuffer());
  const {sheets} = await inspectWorkbook(file, {sourceBytes});
  const options = {sheet_name: '用例', mapping: sheets[0].suggested_mapping, sourceBytes, file_name: file, upload_sha256: 'F'.repeat(64)};
  const {rows} = await parseWorksheet(file, options);
  assert.deepEqual(rows[0].content.steps, [{order: 1, action: actions, expected: '列表仅显示 3.65 V'}]);
  assert.deepEqual(rows[0].issues, []);
  assert.equal(rows[0].root_source.expected_mode, 'FINAL');
  assert.equal(rows[0].content.status, 'CONFIRMED');
  assert.equal(rows[0].root_source.source_fields['实际结果'], '历史不通过');
  assert.deepEqual(rows[1].content.steps, [
    {order: 1, action: '查看', expected: '有结果'}, {order: 2, action: '重置', expected: '条件清空'},
  ]);
  assert.equal(rows[1].root_source.expected_mode, undefined);
  assert.deepEqual(rows[2].content.steps, [{order: 1, action: '输入\n保存', expected: '记录已更新'}]);
  assert.equal(rows[2].root_source.source_fields['预期结果'], '\n记录已更新');
  assert.equal(rows[2].content.status, 'PENDING_CONFIRMATION');
  for (const row of rows.slice(3)) assert.equal(row.content.status, 'PENDING_CONFIRMATION');
  for (const row of rows.slice(3, 5)) assert.deepEqual(row.issues.map(i => [i.code, i.cell_line]), [['STEP_EXPECTED_MISSING', 2]]);
  assert.equal(rows[3].content.steps[2].expected, '已保存');
  assert(rows[5].content.steps.every(step => !step.expected.trim()));
  assert(rows[6].issues.some(i => i.code === 'STEP_ACTION_MISSING' && i.cell_line === 2));
  assert(rows[7].issues.some(i => i.code === 'CASE_STEPS_REQUIRED'));
  assert(rows[8].issues.some(i => i.code === 'FORMULA_UNSUPPORTED'));
  const strict = await parseWorksheet(file, {...options, expected_mode: 'PER_STEP'});
  assert.equal(strict.rows[0].content.steps.length, 3);
  assert.deepEqual(strict.rows[0].issues.map(i => i.cell_line), [3, 4]);
  const final = await parseWorksheet(file, {...options, expected_mode: 'FINAL'});
  assert.deepEqual(final.rows[1].content.steps, [{order: 1, action: '查看\n\n重置', expected: '有结果\n\n条件清空'}]);
  assert(final.rows[5].issues.some(i => i.code === 'STEP_EXPECTED_MISSING'));
  assert(final.rows[7].issues.some(i => i.code === 'CASE_STEPS_REQUIRED'));
  assert(final.rows[8].issues.some(i => i.code === 'FORMULA_UNSUPPORTED'));
});

test('Python XLSX case import preserves merged rows, formulas and original source fields', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'case-python-xlsx-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const file = path.join(root, '合成 用例.xlsx');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('用例');
  sheet.addRow(['用例编号', '标题', '步骤', '预期结果', '补充字段']);
  sheet.addRow(['A-001', '第一条', '执行动作', {formula: '1+2', result: 3}, '原始补充']);
  sheet.addRow([null, '第二条', '确认操作', '看到结果', false]);
  sheet.mergeCells('A2:A3');
  sheet.getCell('J3').numFmt = '@';
  sheet.getCell('K5').numFmt = '@';
  await workbook.xlsx.writeFile(file);

  const legacy = new ExcelJS.Workbook();
  await legacy.xlsx.readFile(file);
  const converted = await openPythonWorkbook(file);
  const expected = legacy.getWorksheet('用例');
  const actual = converted.getWorksheet('用例');
  assert.equal(actual.getCell('A3').value, expected.getCell('A3').value);
  assert.equal(actual.columnCount, expected.columnCount);

  const inspected = await inspectWorkbook(file);
  assert.equal(inspected.sheets[0].row_count, 2);
  const result = await parseWorksheet(file, {
    sheet_name: '用例', file_name: '合成 用例.xlsx', upload_sha256: 'F'.repeat(64),
    mapping: {external_id: '用例编号', title: '标题', steps: '步骤', expected: '预期结果'},
  });
  assert.deepEqual(result.rows.map(row => row.source_location.row), [2, 3]);
  assert.equal(result.rows[0].content.external_id, 'A-001');
  assert.equal(result.rows[1].content.external_id, 'A-001');
  assert.equal(result.rows[0].root_source.source_fields['补充字段'], '原始补充');
  assert.equal(result.rows[1].root_source.source_fields['补充字段'], 'false');
  assert(result.rows[0].issues.some(issue => issue.code === 'FORMULA_UNSUPPORTED'));
  assert.equal(result.rows[0].content.steps[0].expected, '');
  assert.equal(result.rows[0].content.status, 'PENDING_CONFIRMATION');
});

test('Excel dates retain the historical UTC representation with a non-blocking timezone warning', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'case-python-date-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const file = path.join(root, '日期.xlsx');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('用例');
  sheet.addRow(['用例编号', '标题', '步骤', '预期结果', '测试数据', '内容状态']);
  sheet.addRow(['DATE-1', '日期用例', '执行', '成功', new Date('2025-04-05T06:07:08.000Z'), '已确认']);
  await workbook.xlsx.writeFile(file);
  const parsed = await parseWorksheet(file, {
    sheet_name: '用例', file_name: '日期.xlsx', upload_sha256: 'E'.repeat(64),
    mapping: {external_id: '用例编号', title: '标题', steps: '步骤', expected: '预期结果', test_data: '测试数据', status: '内容状态'},
  });
  assert.equal(parsed.rows[0].content.test_data, '2025-04-05T06:07:08.000Z');
  assert.equal(parsed.rows[0].content.status, 'CONFIRMED');
  assert(parsed.rows[0].issues.some(issue => issue.code === 'EXCEL_DATE_TIMEZONE_UNSPECIFIED' && issue.severity === 'WARNING'));
});

test('Excel errors are blocked while formatted numbers, hidden data and unread pictures remain explicit', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'case-python-flags-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const file = path.join(root, '异常.xlsx');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('隐藏用例');
  workbook.addWorksheet('可见表');
  sheet.addRow(['用例编号', '标题', '步骤', '预期结果', '内容状态']);
  sheet.addRow(['ERR-1', {error: '#DIV/0!'}, '执行', 0.5, '已确认']);
  sheet.addRow(['WARN-1', '正常标题', '执行', 0.5, '已确认']);
  sheet.getCell('D2').numFmt = '0%';
  sheet.getCell('D3').numFmt = '0%';
  sheet.getRow(2).hidden = true;
  sheet.getColumn(4).hidden = true;
  sheet.state = 'hidden';
  const image = workbook.addImage({base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', extension: 'png'});
  sheet.addImage(image, 'F2:F3');
  await workbook.xlsx.writeFile(file);
  const result = await parseWorksheet(file, {
    sheet_name: '隐藏用例', file_name: '异常.xlsx', upload_sha256: 'D'.repeat(64),
    mapping: {external_id: '用例编号', title: '标题', steps: '步骤', expected: '预期结果', status: '内容状态'},
  });
  const row = result.rows[0];
  assert.equal(row.root_source.source_fields['标题'], '#DIV/0!');
  assert.equal(row.root_source.source_fields['预期结果'], '0.5');
  assert.equal(row.content.title, '');
  assert.equal(row.content.steps[0].expected, '0.5');
  assert(row.issues.some(issue => issue.code === 'XLSX_CELL_ERROR' && issue.severity === 'ERROR'));
  for (const code of ['XLSX_NUMBER_DISPLAY_FORMAT_UNREAD', 'XLSX_HIDDEN_SHEET', 'XLSX_HIDDEN_ROW', 'XLSX_HIDDEN_COLUMN', 'XLSX_IMAGES_UNREAD']) {
    assert(row.issues.some(issue => issue.code === code && issue.severity === 'WARNING'), code);
  }
  assert.equal(result.rows[1].content.status, 'CONFIRMED');
  assert(result.rows[1].issues.some(issue => issue.code === 'XLSX_NUMBER_DISPLAY_FORMAT_UNREAD' && issue.severity === 'WARNING'));
});
