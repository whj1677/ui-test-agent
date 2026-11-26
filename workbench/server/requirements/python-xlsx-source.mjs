import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {sha256} from './documents.mjs';
import {readPythonXlsx} from './python-xlsx-reader.mjs';
import {diagnostics} from '../diagnostics.mjs';

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_SEGMENTS = 20_000;
const MAX_CHARS = 2_000_000;
const MAX_ISSUES = 1_000;
const fail = code => { throw Error(code); };
const kinds = new Set(['string', 'rich_text', 'hyperlink', 'number', 'boolean', 'date', 'formula', 'error', 'unsupported']);
const nonFactKinds = new Set(['formula', 'error', 'unsupported']);
const isXlsxArchive = bytes => bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50;

export async function readLocalXlsx(body, {signal, reader = readPythonXlsx, io = fs} = {}) {
  if (signal?.aborted) fail('XLSX_READ_CANCELLED');
  if (isXlsxArchive(body)) return reader(body, {signal});
  let directory;
  try {
    directory = await io.mkdtemp(path.join(os.tmpdir(), 'ui-test-xlsx-read-'));
    const file = path.join(directory, 'source.xlsx');
    // Local protection software may expose a readable view only through an
    // .xlsx path. Keep the request bytes as the source identity and freeze
    // this one readable buffer before Python's normal archive safety checks.
    await io.writeFile(file, body, {flag:'wx', signal});
    const readable = await io.readFile(file, {signal});
    if (signal?.aborted) fail('XLSX_READ_CANCELLED');
    if (!isXlsxArchive(readable)) fail('XLSX_INVALID_ZIP');
    const workbook = await reader(readable, {signal});
    return {...workbook, readable_snapshot:{bytes:readable.length, sha256:sha256(readable)}};
  } catch (error) {
    if (signal?.aborted || error.name === 'AbortError') fail('XLSX_READ_CANCELLED');
    throw error;
  } finally {
    if (directory && path.dirname(directory) === path.resolve(os.tmpdir()) && path.basename(directory).startsWith('ui-test-xlsx-read-')) {
      await io.rm(directory, {recursive:true, force:true}).catch(error => diagnostics.record('xlsx', 'cleanup.failed', {error}, 'warn'));
    }
  }
}

function address(column, row) {
  let letters = '';
  while (column) { column--; letters = String.fromCharCode(65 + column % 26) + letters; column = Math.floor(column / 26); }
  return `${letters}${row}`;
}

// Spreadsheet values become source fragments with physical workbook locations.
// Formulas, errors and hidden content are never promoted to source facts.
export async function inspectPythonXlsxSource({kind, fileName, body}, {signal, reader = readLocalXlsx} = {}) {
  if (!['PRD', 'MRD', 'PROTOCOL'].includes(kind)) fail('REQUIREMENT_SOURCE_KIND_UNSUPPORTED');
  if (!Buffer.isBuffer(body) || !body.length || body.length > MAX_BYTES) fail('REQUIREMENT_SOURCE_SIZE_INVALID');
  if (typeof fileName !== 'string' || !fileName || path.basename(fileName) !== fileName || /[\u0000-\u001f]/.test(fileName)) fail('REQUIREMENT_SOURCE_NAME_INVALID');
  if (path.extname(fileName).toLowerCase() !== '.xlsx') fail('REQUIREMENT_SOURCE_TYPE_UNSUPPORTED');
  const workbook = await reader(body, {signal});
  if (!workbook || !Array.isArray(workbook.sheets) || !Array.isArray(workbook.issues)) fail('REQUIREMENT_PYTHON_READ_FAILED');
  const segments = [], issues = [], issueKeys = new Set();
  const unsafeNumberLocations = new Set(workbook.issues.filter(issue =>
    ['XLSX_NUMBER_DISPLAY_FORMAT_UNREAD','XLSX_NUMBER_PRECISION_UNSAFE'].includes(issue?.code) &&
    typeof issue.sheet === 'string' && Number.isSafeInteger(issue.row) && Number.isSafeInteger(issue.column))
    .map(issue => JSON.stringify([issue.sheet, issue.row, issue.column])));
  const issuesTruncated = workbook.issues.some(issue => issue?.code === 'XLSX_ISSUES_TRUNCATED');
  let issueOverflow = false, characters = 0;
  const addIssue = (code, location = {}) => {
    if (typeof code !== 'string' || !/^XLSX_[A-Z0-9_]+$/.test(code)) fail('REQUIREMENT_PYTHON_READ_FAILED');
    const key = JSON.stringify([code, location.sheet, location.row, location.column]);
    if (issueKeys.has(key)) return;
    if (issues.length >= MAX_ISSUES) { issueOverflow = true; return; }
    issueKeys.add(key); issues.push({code, severity:'COVERAGE_GAP', ...location});
  };
  for (const issue of workbook.issues) {
    if (!issue || typeof issue !== 'object') fail('REQUIREMENT_PYTHON_READ_FAILED');
    const location = {};
    if (issue.sheet !== undefined) {
      if (typeof issue.sheet !== 'string' || !issue.sheet || issue.sheet.length > 31) fail('REQUIREMENT_PYTHON_READ_FAILED');
      location.sheet = issue.sheet;
    }
    for (const key of ['row', 'column']) if (issue[key] !== undefined) {
      if (!Number.isSafeInteger(issue[key]) || issue[key] < 1 || issue[key] > (key === 'row' ? 1048576 : 16384)) fail('REQUIREMENT_PYTHON_READ_FAILED');
      location[key] = issue[key];
    }
    addIssue(issue.code, location);
  }
  const seenSheets = new Set();
  for (const sheet of workbook.sheets) {
    if (!sheet || typeof sheet.name !== 'string' || !sheet.name || sheet.name.length > 31 ||
      !['visible','hidden','veryHidden'].includes(sheet.state) || !Array.isArray(sheet.rows)) fail('REQUIREMENT_PYTHON_READ_FAILED');
    const sheetKey = sheet.name.toLocaleLowerCase('en-US');
    if (seenSheets.has(sheetKey)) fail('REQUIREMENT_PYTHON_READ_FAILED');
    seenSheets.add(sheetKey);
    if (sheet.state !== 'visible') { addIssue('XLSX_HIDDEN_SHEET', {sheet:sheet.name}); continue; }
    let priorRow = 0;
    for (const row of sheet.rows) {
      if (!row || !Number.isSafeInteger(row.number) || row.number <= priorRow || row.number > 1048576 ||
        typeof row.hidden !== 'boolean' || !Array.isArray(row.cells)) fail('REQUIREMENT_PYTHON_READ_FAILED');
      priorRow = row.number;
      if (row.hidden) { addIssue('XLSX_HIDDEN_ROWS_PRESENT', {sheet:sheet.name, row:row.number}); continue; }
      let priorColumn = 0;
      for (const cell of row.cells) {
        if (!cell || !Number.isSafeInteger(cell.column) || cell.column <= priorColumn || cell.column > 16384 ||
          typeof cell.hidden !== 'boolean' || !kinds.has(cell.kind)) fail('REQUIREMENT_PYTHON_READ_FAILED');
        priorColumn = cell.column;
        const where = {sheet:sheet.name, row:row.number, column:cell.column};
        if (cell.hidden) { addIssue('XLSX_HIDDEN_COLUMNS_PRESENT', where); continue; }
        if (nonFactKinds.has(cell.kind)) {
          addIssue({formula:'XLSX_FORMULA_UNEVALUATED', error:'XLSX_CELL_ERROR', unsupported:'XLSX_CELL_UNSUPPORTED'}[cell.kind], where);
          continue;
        }
        if (cell.kind === 'number' && (issuesTruncated || unsafeNumberLocations.has(JSON.stringify([sheet.name,row.number,cell.column])) ||
          typeof cell.value === 'number' && Math.abs(cell.value) > Number.MAX_SAFE_INTEGER)) {
          addIssue('XLSX_NUMBER_PRECISION_UNSAFE', where);
          continue;
        }
        if ((cell.kind === 'number' && (typeof cell.value !== 'number' || !Number.isFinite(cell.value))) ||
          (cell.kind === 'boolean' && typeof cell.value !== 'boolean') ||
          (!['number','boolean'].includes(cell.kind) && typeof cell.value !== 'string')) fail('REQUIREMENT_PYTHON_READ_FAILED');
        const text = cell.kind === 'boolean' ? (cell.value ? 'TRUE' : 'FALSE') : String(cell.value);
        if (!text.trim()) continue;
        characters += text.length;
        if (segments.length >= MAX_SEGMENTS || characters > MAX_CHARS) fail('REQUIREMENT_XLSX_SOURCE_LIMIT');
        const location = {...where, cell:address(cell.column, row.number)};
        segments.push({segment_id:`segment-${segments.length+1}`, kind:'table_cell', location, text, quote_sha256:sha256(text)});
      }
    }
  }
  if (issueOverflow) issues.push({code:'XLSX_ISSUES_TRUNCATED', severity:'COVERAGE_GAP'});
  if (!segments.length) fail('REQUIREMENT_XLSX_NO_READABLE_CELLS');
  return {file_name:fileName, extension:'.xlsx', sha256:sha256(body), bytes:body.length,
    read_status:issues.length?'PARTIAL':'READ', reading_method:'python-xlsx',
    ...(workbook.readable_snapshot ? {reading:{method:'python-xlsx', source:'local-filesystem', original_preserved:true,
      readable_snapshot:workbook.readable_snapshot}} : {}),
    sections:{body:'NOT_APPLICABLE',tables:issues.length?'PARTIAL':'READ',images:issuesTruncated||workbook.issues.some(issue=>issue?.code==='XLSX_IMAGES_UNREAD')?'UNANALYZED':'NOT_PRESENT'},
    segments, issues};
}
