import fs from 'node:fs/promises';
import {readPythonXlsx} from '../requirements/python-xlsx-reader.mjs';

// Keep the existing case-mapping and workbook snapshot checks independent of
// the parser: only the values below come from the bounded Python XLSX reader.
function cellValue(cell) {
  switch (cell.kind) {
    case 'string': return cell.value;
    case 'number': return cell.value;
    case 'boolean': return cell.value;
    case 'date': {
      // Excel dates do not store a timezone. ExcelJS historically formats
      // them as UTC; retain that serialization without claiming a source zone.
      const input = /^\d{4}-\d\d-\d\dT/.test(cell.value) && !/(?:Z|[+-]\d\d:\d\d)$/i.test(cell.value)
        ? `${cell.value}Z` : cell.value;
      const value = new Date(input);
      if (Number.isNaN(value.getTime())) throw Error('CASE_EXCEL_CELL_UNSUPPORTED');
      Object.defineProperty(value, 'xlsxTimezoneUnspecified', {value: true});
      return value;
    }
    case 'rich_text': return {richText: [{text: cell.value}]};
    case 'hyperlink': return {text: cell.value, hyperlink: ''};
    case 'formula': return {formula: cell.value};
    case 'error': return {error: cell.value};
    default: throw Error('CASE_EXCEL_CELL_UNSUPPORTED');
  }
}

function address(value) {
  if (Number.isSafeInteger(value) && value >= 1) return value;
  if (typeof value !== 'string' || !/^[A-Za-z]+[1-9][0-9]*$/.test(value)) throw Error('CASE_EXCEL_ADDRESS_INVALID');
  const letters = value.match(/^[A-Za-z]+/)[0].toUpperCase();
  return [...letters].reduce((number, character) => number * 26 + character.charCodeAt(0) - 64, 0);
}

function position(value) {
  const match = /^([A-Za-z]+)([1-9][0-9]*)$/.exec(value || '');
  if (!match) throw Error('CASE_EXCEL_ADDRESS_INVALID');
  return {row: Number(match[2]), column: address(value)};
}

export function workbookFromPython(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.sheets)) throw Error('CASE_EXCEL_READER_INVALID');
  const worksheets = snapshot.sheets.map(source => {
    const rows = new Map();
    const physicalColumns = new Map();
    const hiddenRows = new Set();
    const hiddenColumns = new Set();
    const cellIssues = new Map();
    const issueKey = (row, column) => `${row}:${column}`;
    const relevantIssues = (snapshot.issues || []).filter(issue => !issue.sheet || issue.sheet === source.name);
    for (const issue of relevantIssues) if (issue.row && issue.column) {
      const key = issueKey(issue.row, issue.column);
      cellIssues.set(key, [...(cellIssues.get(key) || []), issue.code]);
    }
    const rowFor = number => {
      if (!rows.has(number)) rows.set(number, new Map());
      return rows.get(number);
    };
    for (const sourceRow of source.rows) {
      const cells = rowFor(sourceRow.number);
      physicalColumns.set(sourceRow.number, sourceRow.column_count || 0);
      if (sourceRow.hidden) hiddenRows.add(sourceRow.number);
      for (const cell of sourceRow.cells) {
        cells.set(cell.column, cellValue(cell));
        if (cell.hidden) hiddenColumns.add(cell.column);
      }
    }
    // ExcelJS exposes the anchor value through each cell in a merged range.
    // The Python worker limits the total merged area before returning it.
    for (const range of source.merges || []) {
      const [first, last = first] = range.split(':');
      const start = position(first), end = position(last);
      const anchor = rows.get(start.row)?.get(start.column);
      if (anchor == null) continue;
      for (let row = start.row; row <= end.row; row += 1) {
        const cells = rowFor(row);
        for (let column = start.column; column <= end.column; column += 1) {
          if (row !== start.row || column !== start.column) {
            cells.set(column, anchor);
            const issues = cellIssues.get(issueKey(start.row, start.column));
            if (issues) cellIssues.set(issueKey(row, column), issues);
          }
        }
      }
    }
    const makeRow = number => {
      const cells = rows.get(number) || new Map();
      return {
        hidden: hiddenRows.has(number),
        hasValues: [...cells.values()].some(value => value !== null && value !== undefined),
        getCell: column => {
          const index = address(column);
          return {value: cells.get(index) ?? null, hidden: hiddenColumns.has(index), issues: cellIssues.get(issueKey(number, index)) || []};
        },
        eachCell: (_options, callback) => [...cells.entries()].sort(([a], [b]) => a - b).forEach(([column, value]) => {
          if (value !== null && value !== undefined) callback({value, hidden: hiddenColumns.has(column), issues: cellIssues.get(issueKey(number, column)) || []}, column);
        }),
      };
    };
    const activeRows = [...rows.keys()].sort((a, b) => a - b);
    const sheet = {
      name: source.name,
      state: source.state,
      issues: relevantIssues,
      hasHiddenRows: hiddenRows.size > 0,
      hasHiddenColumns: relevantIssues.some(issue => issue.code === 'XLSX_HIDDEN_COLUMNS_PRESENT'),
      getRow: makeRow,
      getCell: (cell, column) => column === undefined
        ? makeRow(position(cell).row).getCell(cell)
        : makeRow(cell).getCell(column),
      eachRow: (_options, callback) => activeRows.forEach(number => {
        const row = makeRow(number);
        if (row.hasValues) callback(row, number);
      }),
    };
    sheet.columnCount = activeRows.reduce((maximum, number) => {
      const cells = rows.get(number);
      return cells.size ? Math.max(maximum, physicalColumns.get(number) || 0, ...cells.keys()) : maximum;
    }, 0);
    return sheet;
  });
  return {worksheets, getWorksheet: name => worksheets.find(sheet => sheet.name === name)};
}

export async function openPythonWorkbook(file, {sourceBytes} = {}) {
  const bytes = sourceBytes === undefined ? await fs.readFile(file) : sourceBytes;
  return workbookFromPython(await readPythonXlsx(bytes));
}
