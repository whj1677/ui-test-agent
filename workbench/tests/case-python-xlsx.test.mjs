import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import {inspectWorkbook, parseWorksheet} from '../server/cases/excel.mjs';
import {openPythonWorkbook} from '../server/cases/python-xlsx-workbook.mjs';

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
