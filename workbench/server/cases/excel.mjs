import {scenarioTypes, priorities} from './case-dimensions.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {openPythonWorkbook} from './python-xlsx-workbook.mjs';

export const CASE_FIELDS = ['external_id', 'title', 'module', 'preconditions', 'test_data', 'steps', 'expected', 'status', 'case_type', 'scenario_type', 'priority'];

const scenarioAliases = new Map([['main_flow','主流程'], ['boundary','边界值'], ['rejection','异常拒绝'],
  ['state_transition','状态流转'], ['idempotency','幂等'], ['permission','权限']]);
const FINAL_EXPECTED_HEADERS = ['最终预期', '最终预期结果'];
const HEADER_ALIASES = {
  external_id: ['用例编号', '用例ID', '用例id', '测试用例编号', '测试用例ID'],
  title: ['用例标题', '标题', '用例名称', '测试用例标题'],
  module: ['模块', '所属模块', '功能模块'],
  preconditions: ['前置条件', '前提条件'],
  test_data: ['测试数据', '用例数据'],
  steps: ['测试步骤', '步骤', '测试步骤/测试数据', '操作步骤'],
  expected: ['预期结果', '逐步预期', '预期', ...FINAL_EXPECTED_HEADERS],
  status: ['内容状态', '用例内容状态'],
  scenario_type: ['场景类型','测试类型','场景分类','scenario_type'],
  priority: ['优先级','用例等级','priority'],
  case_type: ['用例层级', 'case_type'],
};
const REQUIRED_MAPPING_FIELDS = ['external_id', 'title', 'steps'];

const normalizedHeader = value => String(value).trim().replace(/[\s　]+/g, '').toLowerCase();

function suggestedMapping(headers) {
  const mapping = {}, issues = [];
  for (const field of CASE_FIELDS) {
    const aliases = new Set(HEADER_ALIASES[field].map(normalizedHeader));
    const matches = headers.filter((header) => aliases.has(normalizedHeader(header)));
    if (matches.length === 1) mapping[field] = matches[0];
    else if (matches.length > 1) issues.push({ code: 'MAPPING_AMBIGUOUS', field, headers: matches });
    else if (REQUIRED_MAPPING_FIELDS.includes(field)) issues.push({ code: 'MAPPING_REQUIRED', field, headers: [] });
  }
  const fieldsByHeader = new Map();
  for (const [field, header] of Object.entries(mapping)) fieldsByHeader.set(header, [...(fieldsByHeader.get(header) || []), field]);
  for (const [header, fields] of fieldsByHeader) if (fields.length > 1) {
    for (const field of fields) delete mapping[field];
    issues.push({ code: 'MAPPING_HEADER_CONFLICT', header, fields });
  }
  return { suggested_mapping: mapping, mapping_issues: issues };
}

function csvRecords(text) {
  const records = [], record = [];
  let field = '', state = 'START';
  const pushField = () => { record.push(field); field = ''; state = 'START'; };
  const pushRecord = () => { pushField(); records.push([...record]); record.length = 0; };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (state === 'QUOTED') {
      if (char === '"') {
        if (text[index + 1] === '"') { field += '"'; index += 1; }
        else state = 'AFTER_QUOTE';
      } else field += char;
      continue;
    }
    if (char === ',') { pushField(); continue; }
    if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      pushRecord(); continue;
    }
    if (char === '"') {
      if (state !== 'START') throw new Error('CASE_CSV_QUOTE_INVALID');
      state = 'QUOTED'; continue;
    }
    if (state === 'AFTER_QUOTE') throw new Error('CASE_CSV_QUOTE_INVALID');
    field += char; state = 'UNQUOTED';
  }
  if (state === 'QUOTED') throw new Error('CASE_CSV_QUOTE_UNTERMINATED');
  if (field.length || record.length || state === 'AFTER_QUOTE') pushRecord();
  if (!records.length || records[0].every((value) => !value.trim())) throw new Error('CASE_CSV_HEADER_REQUIRED');
  const width = records[0].length;
  for (let index = 1; index < records.length; index += 1) {
    if (records[index].every((value) => !value.trim())) continue;
    if (records[index].length !== width) throw new Error('CASE_CSV_ROW_WIDTH_MISMATCH');
  }
  return records;
}

async function csvWorkbook(file, fileName, sourceBytes) {
  const bytes = sourceBytes === undefined ? await fs.readFile(file) : sourceBytes;
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch {
    try { text = new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
    catch { throw new Error('CASE_CSV_ENCODING_UNSUPPORTED'); }
  }
  text = text.replace(/^\uFEFF/, '');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new Error('CASE_CSV_CONTROL_CHARACTER_UNSUPPORTED');
  const records = csvRecords(text), name = path.basename(fileName || file, '.csv');
  const sheetName = name || 'CSV';
  const getRow = (number) => {
    const values = records[number - 1] || [];
    return {
      getCell: (column) => ({ value: values[column - 1] ?? null }),
      eachCell: (_options, callback) => values.forEach((value, index) => { if (value !== '') callback({ value }, index + 1); }),
    };
  };
  const sheet = {
    name: sheetName, getRow,
    eachRow: (_options, callback) => records.forEach((values, index) => { if (values.some((value) => value !== '')) callback(getRow(index + 1), index + 1); }),
  };
  return { worksheets: [sheet], getWorksheet: (selected) => selected === sheetName ? sheet : undefined };
}

async function openWorkbook(file, fileName, sourceBytes) {
  if (path.extname(file).toLowerCase() === '.csv') return csvWorkbook(file, fileName, sourceBytes);
  return openPythonWorkbook(file, {sourceBytes});
}

function textValue(cell) {
  const value = cell.value;
  if (value == null) return { text: '', formula: false, numeric: false };
  if (typeof value === 'object' && ('formula' in value || 'sharedFormula' in value)) return { text: '', formula: true, numeric: false };
  if (typeof value === 'object' && 'error' in value) return { text: '', sourceText: String(value.error), cellError: true, formula: false, numeric: false };
  if (typeof value === 'object' && Array.isArray(value.richText)) return { text: value.richText.map((part) => part.text || '').join(''), formula: false, numeric: false };
  if (typeof value === 'object' && value.text) return { text: String(value.text), formula: false, numeric: false };
  if (value instanceof Date) return { text: value.toISOString(), formula: false, numeric: false, timezoneUnspecified: value.xlsxTimezoneUnspecified === true };
  return { text: String(value), formula: false, numeric: typeof value === 'number' };
}

function positionedLines(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').split('\n').map((text, index) => ({
    cell_line: index + 1,
    text,
    blank: !text.trim(),
  }));
}

const stepNumberPrefix = /^(?:[（(]([0-9０-９]+)[)）]|([0-9０-９]+)(?:[、)）]|[.．](?![0-9０-９]))|(?:步骤\s*|step\s+)([0-9０-９]+)(?:[:：、]|[.．](?![0-9０-９])|(?=\s|$)))/i;

function numberedSteps(lines, field, row, issues) {
  const starts = lines.flatMap((line, index) => {
    const body = line.text.trimStart();
    const prefix = stepNumberPrefix.exec(body);
    if (!prefix) return [];
    const stepNo = (prefix[1] ?? prefix[2] ?? prefix[3])
      .replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10)).replace(/^0+/, '');
    return stepNo ? [{ index, stepNo, indent: line.text.length - body.length, body: body.slice(prefix[0].length) }] : [];
  });
  if (!starts.length) return null;
  const baseline = starts.reduce((minimum, start) => Math.min(minimum, start.indent), Infinity);
  const top = starts.filter(start => start.indent === baseline);
  const seen = new Set();
  return top.map(({ index, stepNo, body }, position) => {
    const { cell_line } = lines[index];
    if (seen.has(stepNo)) {
      const column = field === 'steps' ? '动作' : '预期';
      issues.push({ severity: 'ERROR', code: 'STEP_NUMBER_DUPLICATE', field, row, cell_line, message: `第${row}行${column}列步骤${stepNo}（单元格第${cell_line}行）序号重复。` });
    }
    seen.add(stepNo);
    const start = position === 0 ? lines.findIndex(line => !line.blank) : index;
    let end = top[position + 1]?.index ?? lines.length;
    if (position + 1 < top.length) {
      while (lines[end - 1].blank) end -= 1;
    }
    const group = lines.slice(start, end);
    return {
      cell_line, stepNo, text: group.map(line => line.text).join('\n'),
      blank: !body.trim() && group.every(line => line.cell_line === cell_line || line.blank),
    };
  });
}

// One checkpoint can cover several actions. Keep the original lines together
// so downstream review and execution never need synthetic intermediate checks.
function finalResultStep(actions, expected, mode, actionGroups) {
  if (mode === 'PER_STEP') return null;
  const operations = actions.filter(line => !line.blank);
  const results = expected.filter(line => !line.blank);
  if (!operations.length || !results.length) return null;
  if (mode === 'AUTO') {
    // An explicitly empty last result ("first\n") is still an incomplete
    // per-step case. Only accept a single line or a result aligned to the end.
    const actionCount = actionGroups?.length ?? operations.length;
    const lastPositions = [operations.at(-1).cell_line];
    if (actionGroups) lastPositions.push(actionCount, actionGroups.at(-1).cell_line);
    if (actionCount < 2 || results.length !== 1 ||
        (expected.length > 1 && !lastPositions.includes(results[0].cell_line))) return null;
  }
  const joinLines = lines => lines.map(line => line.text).join('\n');
  return { order: 1, action: joinLines(actions), expected: mode === 'AUTO' ? results[0].text : joinLines(expected) };
}

function parseSteps(actions, expected, mode, row, issues) {
  const explicitFinal = mode === 'FINAL' ? finalResultStep(actions, expected, mode) : null;
  if (explicitFinal) return { steps: [explicitFinal], final: true };

  const actionGroups = mode === 'FINAL' ? null : numberedSteps(actions, 'steps', row, issues);
  const expectedGroups = mode === 'FINAL' ? null : numberedSteps(expected, 'expected', row, issues);
  if (issues.some(issue => issue.code === 'STEP_NUMBER_DUPLICATE')) return { steps: [] };
  const final = mode === 'AUTO' && !expectedGroups && finalResultStep(actions, expected, mode, actionGroups);
  if (final) return { steps: [final], final: true };

  const steps = [];
  const addPair = (action, result) => {
    const original_action = action?.text ?? '';
    const original_expected = result?.text ?? '';
    if (!action || action.blank) {
      const unmatchedNumber = !action && result?.stepNo;
      if (!result || (result.blank && !unmatchedNumber)) return;
      const { cell_line } = result;
      const location = result.stepNo ? `步骤${result.stepNo}（单元格第${cell_line}行）缺少对应动作` : `单元格第${cell_line}行缺少动作`;
      issues.push({ severity: 'ERROR', code: 'STEP_ACTION_MISSING', field: 'steps', row, cell_line, original_action, original_expected, message: `第${row}行${location}，原预期“${original_expected}”无法确定归属。` });
      return;
    }
    // A bare marker is missing business text. Keep it in the source and issue.
    steps.push({ order: steps.length + 1, action: original_action, expected: result?.blank && result.stepNo ? '' : original_expected });
    if (!result || result.blank) {
      const { cell_line } = action;
      const location = action.stepNo ? `步骤${action.stepNo}（单元格第${cell_line}行）` : `单元格第${cell_line}行`;
      issues.push({ severity: 'CLARIFICATION', code: 'STEP_EXPECTED_MISSING', field: 'expected', row, cell_line, original_action, original_expected, message: `第${row}行${location}动作“${original_action}”缺少对应预期，保持待澄清。` });
    }
  };

  const actionSlots = actionGroups ?? actions;
  if (expectedGroups) {
    const byNumber = new Map(expectedGroups.map(group => [group.stepNo, group]));
    for (const action of actionSlots) {
      const stepNo = action.stepNo ?? String(action.cell_line);
      addPair(action, byNumber.get(stepNo));
      byNumber.delete(stepNo);
    }
    for (const result of byNumber.values()) addPair(undefined, result);
  } else {
    for (let index = 0; index < Math.max(actionSlots.length, expected.length); index += 1) {
      addPair(actionSlots[index], expected[index]);
    }
  }
  if (!steps.length) issues.push({ severity: 'ERROR', code: 'CASE_STEPS_REQUIRED', field: 'steps', row, message: `第${row}行缺少测试步骤。` });
  return { steps };
}

function readHeaderLayout(sheet) {
  const headers = [];
  const columnByHeader = new Map();
  sheet.getRow(1).eachCell({ includeEmpty: false }, (cell, columnNumber) => {
    const read = textValue(cell);
    if (read.formula) throw new Error('CASE_EXCEL_HEADER_FORMULA_UNSUPPORTED');
    if (read.cellError) throw new Error('CASE_EXCEL_HEADER_ERROR_UNSUPPORTED');
    const header = read.text.trim();
    if (!header) return;
    if (columnByHeader.has(header)) throw new Error('CASE_EXCEL_HEADER_DUPLICATE');
    headers.push(header);
    columnByHeader.set(header, columnNumber);
  });
  return { headers, columnByHeader };
}

function rowHasData(row) {
  let hasData = false;
  row.eachCell({ includeEmpty: false }, (cell) => {
    const read = textValue(cell);
    if (read.formula || read.cellError || read.text.trim()) hasData = true;
  });
  return hasData;
}

export function contentHash(content) {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex').toUpperCase();
}

export async function inspectWorkbook(file, { file_name, sourceBytes } = {}) {
  const workbook = await openWorkbook(file, file_name, sourceBytes);
  return {
    sheets: workbook.worksheets.map((sheet) => {
      let rowCount = 0;
      sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber > 1 && rowHasData(row)) rowCount += 1;
      });
      const headers = readHeaderLayout(sheet).headers;
      return { name: sheet.name, row_count: rowCount, headers, ...suggestedMapping(headers) };
    }),
  };
}

export async function parseWorksheet(file, { sheet_name, mapping, upload_sha256, file_name, sourceBytes, expected_mode = 'AUTO' }) {
  if (!['AUTO', 'FINAL', 'PER_STEP'].includes(expected_mode)) throw new Error('CASE_EXPECTED_MODE_INVALID');
  const workbook = await openWorkbook(file, file_name, sourceBytes);
  const sheet = workbook.getWorksheet(sheet_name);
  if (!sheet) throw new Error('CASE_EXCEL_SHEET_NOT_FOUND');
  const { headers, columnByHeader } = readHeaderLayout(sheet);
  for (const required of REQUIRED_MAPPING_FIELDS) {
    if (!mapping?.[required] || !columnByHeader.has(mapping[required])) throw new Error('CASE_EXCEL_MAPPING_REQUIRED');
  }
  const mode = expected_mode === 'AUTO' && FINAL_EXPECTED_HEADERS.includes(normalizedHeader(mapping.expected)) ? 'FINAL' : expected_mode;
  const rows = [];
  const dataRowNumbers = [];
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber > 1 && rowHasData(row)) dataRowNumbers.push(rowNumber);
  });
  for (const rowNumber of dataRowNumbers) {
    const row = sheet.getRow(rowNumber);
    const values = {};
    const issues = [];
    const sourceFields = Object.fromEntries(headers.map((header) => {
      const read = textValue(row.getCell(columnByHeader.get(header)));
      return [header, read.sourceText ?? read.text];
    }));
    if (sheet.state && sheet.state !== 'visible') issues.push({severity: 'WARNING', code: 'XLSX_HIDDEN_SHEET', row: rowNumber, message: '此用例来自隐藏工作表，请核对原表内容。'});
    if (row.hidden) issues.push({severity: 'WARNING', code: 'XLSX_HIDDEN_ROW', row: rowNumber, message: `第${rowNumber}行为隐藏行，请核对原表内容。`});
    if (sheet.issues?.some(issue => issue.code === 'XLSX_IMAGES_UNREAD')) issues.push({severity: 'WARNING', code: 'XLSX_IMAGES_UNREAD', row: rowNumber, message: '工作簿中的图片未读取；如图片包含用例信息，请另行补充。'});
    if (sheet.issues?.some(issue => issue.code === 'XLSX_CHARTS_UNREAD')) issues.push({severity: 'WARNING', code: 'XLSX_CHARTS_UNREAD', row: rowNumber, message: '工作簿中的图表未读取；如图表包含用例信息，请另行补充。'});
    for (const field of CASE_FIELDS) {
      const header = mapping[field];
      if (!header) { values[field] = ''; continue; }
      const columnNumber = columnByHeader.get(header);
      if (!columnNumber) throw new Error('CASE_EXCEL_MAPPING_HEADER_NOT_FOUND');
      const cell = row.getCell(columnNumber);
      const read = textValue(cell);
      if (read.formula) issues.push({ severity: 'ERROR', code: 'FORMULA_UNSUPPORTED', field, row: rowNumber, message: `第${rowNumber}行“${header}”为公式，首版不读取或计算公式。` });
      if (read.cellError) issues.push({severity: 'ERROR', code: 'XLSX_CELL_ERROR', field, row: rowNumber, message: `第${rowNumber}行“${header}”是 Excel 错误值（${read.sourceText}），请修正后重新导入。`});
      const formattedNumber = cell.issues?.includes('XLSX_NUMBER_DISPLAY_FORMAT_UNREAD');
      if (formattedNumber) issues.push({severity: 'WARNING', code: 'XLSX_NUMBER_DISPLAY_FORMAT_UNREAD', field, row: rowNumber, message: `第${rowNumber}行“${header}”使用数字显示格式；这里读取的是存储值，可能与 Excel 显示内容不同，请核对。`});
      if (cell.hidden || sheet.getRow(1).getCell(columnNumber).hidden) issues.push({severity: 'WARNING', code: 'XLSX_HIDDEN_COLUMN', field, row: rowNumber, message: `“${header}”列在原表中隐藏，请核对该字段。`});
      if (read.timezoneUnspecified) issues.push({ severity: 'WARNING', code: 'EXCEL_DATE_TIMEZONE_UNSPECIFIED', field, row: rowNumber, message: `第${rowNumber}行“${header}”的 Excel 日期没有时区；为兼容历史数据按 UTC 格式表示，不表示原文件声明了时区。` });
      if (field === 'external_id' && read.numeric) issues.push({ severity: 'WARNING', code: 'NUMERIC_CASE_ID', field, row: rowNumber, message: `第${rowNumber}行用例编号为数值，原文件若含前导零将无法可靠恢复。` });
      values[field] = read.text;
    }
    if (!Object.values(values).some((value) => value.trim()) && !issues.some(issue => issue.severity === 'ERROR')) continue;
    if (!values.external_id.trim()) issues.push({ severity: 'ERROR', code: 'CASE_ID_REQUIRED', field: 'external_id', row: rowNumber, message: `第${rowNumber}行缺少用例编号。` });
    if (!values.title.trim()) issues.push({ severity: 'ERROR', code: 'CASE_TITLE_REQUIRED', field: 'title', row: rowNumber, message: `第${rowNumber}行缺少标题。` });
    const actions = positionedLines(values.steps);
    const expected = positionedLines(values.expected);
    const { steps, final } = parseSteps(actions, expected, mode, rowNumber, issues);
    const rawType = values.case_type.trim();
    const caseType = ({ UI: 'UI', BACKEND: 'BACKEND', '前端': 'UI', '后端': 'BACKEND' })[rawType.toUpperCase()];
    if (rawType && !caseType) issues.push({ severity: 'ERROR', code: 'CASE_TYPE_INVALID', field: 'case_type', row: rowNumber, message: `第${rowNumber}行用例层级须为 UI 或 BACKEND。` });
    const rawScenario = values.scenario_type.trim();
    let scenario = scenarioAliases.get(rawScenario.toLowerCase()) ?? rawScenario;
    // Older templates used this heading for polarity or test layer; retain that value in source_fields.
    if (mapping.scenario_type === '测试类型' && !scenarioTypes.includes(scenario)) scenario = '';
    const priority = values.priority.trim().toUpperCase();
    for (const [field, value, choices] of [['scenario_type', scenario, scenarioTypes], ['priority', priority, priorities]]) {
      if (value && !choices.includes(value)) issues.push({severity:'ERROR', code:'CASE_' + field.toUpperCase() + '_INVALID', field, row:rowNumber, message:`第${rowNumber}行“${mapping[field]}”须为 ${choices.join('、')}。`});
    }
    const statusText = values.status.trim().toUpperCase();
    const hasAmbiguity = issues.some((issue) => ['ERROR', 'CLARIFICATION'].includes(issue.severity));
    const status = steps.length > 0 && !hasAmbiguity && ['已确认', 'CONFIRMED'].includes(statusText) ? 'CONFIRMED' : 'PENDING_CONFIRMATION';
    const content = {
      external_id: values.external_id.trim(), title: values.title.trim(), module: values.module.trim(),
      preconditions: values.preconditions, test_data: values.test_data, steps, status,
      ...(scenario && {scenario_type: scenario}), ...(priority && {priority}),
      ...(caseType ? { case_type: caseType } : {}),
    };
    const sourceType = path.extname(file).toLowerCase() === '.csv' ? 'csv' : 'xlsx';
    rows.push({
      candidate_key: `${sourceType === 'csv' ? 'csv' : 'excel'}-row-${rowNumber}`, source_location: { sheet: sheet.name, row: rowNumber },
      root_source: {
        type: sourceType, stable_id: `${sourceType}:${upload_sha256}:${sheet.name}:${rowNumber}`,
        file_name, file_sha256: upload_sha256, sheet: sheet.name, row: rowNumber, source_fields: sourceFields,
        ...(final && {expected_mode: 'FINAL'}),
      },
      source_version: 1, content, content_sha256: contentHash(content), issues,
    });
  }
  return { sheet_name: sheet.name, headers, rows, expected_mode };
}
