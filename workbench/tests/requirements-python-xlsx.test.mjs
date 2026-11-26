import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {sha256} from '../server/requirements/documents.mjs';
import {inspectDocumentWithOffice} from '../server/requirements/office-reader.mjs';
import {readLocalXlsx} from '../server/requirements/python-xlsx-source.mjs';
import {resolveSourceRef} from '../server/requirements/candidates.mjs';

const body = Buffer.from('synthetic workbook bytes');
const input = {kind:'PRD',fileName:'业务需求.xlsx',body};
const cell = (column,kind,value,hidden=false) => ({column,kind,value,hidden});
const row = (number,cells,hidden=false) => ({number,cells,hidden,column_count:Math.max(0,...cells.map(cell=>cell.column))});
const workbook = () => ({sheets:[
  {name:'运行策略',state:'visible',column_count:7,merges:['A1:B1'],rows:[
    row(1,[cell(1,'string','温控规则'),cell(2,'number',0),cell(3,'boolean',false),
      cell(4,'formula','=1+1'),cell(5,'number',0.5),cell(6,'string','不可见',true)]),
    row(2,[cell(1,'string','隐藏行')],true),
  ]},
  {name:'隐藏页',state:'hidden',column_count:1,merges:[],rows:[row(1,[cell(1,'string','隐藏页内容')])]},
],issues:[{code:'XLSX_FORMULA_UNEVALUATED',sheet:'运行策略',row:1,column:4},
  {code:'XLSX_NUMBER_DISPLAY_FORMAT_UNREAD',sheet:'运行策略',row:1,column:5},
  {code:'XLSX_MERGED_CELLS',sheet:'运行策略'},{code:'XLSX_IMAGES_UNREAD'}]});

test('requirement Excel uses Python results with trustworthy cell citations and visible gaps',async()=>{
  const source=await inspectDocumentWithOffice(input,{xlsxReader:async bytes=>{assert.deepEqual(bytes,body);return workbook();},
    reader:async()=>assert.fail('Excel must not start Word or WPS')});
  assert.equal(source.reading_method,'python-xlsx');assert.equal(source.sha256,sha256(body));
  assert.equal(source.read_status,'PARTIAL');assert.equal(source.sections.images,'UNANALYZED');
  assert.deepEqual(source.segments.map(item=>item.text),['温控规则','0','FALSE']);
  assert.deepEqual(source.segments[1].location,{sheet:'运行策略',row:1,column:2,cell:'B1'});
  assert.equal(source.segments[1].quote_sha256,sha256('0'));
  for(const code of ['XLSX_FORMULA_UNEVALUATED','XLSX_NUMBER_DISPLAY_FORMAT_UNREAD','XLSX_MERGED_CELLS','XLSX_IMAGES_UNREAD','XLSX_HIDDEN_ROWS_PRESENT','XLSX_HIDDEN_COLUMNS_PRESENT','XLSX_HIDDEN_SHEET'])
    assert.ok(source.issues.some(issue=>issue.code===code),code);
  const snapshot={...source,snapshot_id:'source-1',project_id:'project-1'};
  const ref=resolveSourceRef({snapshot_id:'source-1',segment_id:'segment-2',quote_sha256:sha256('0')},
    {project_id:'project-1',source_refs:[{snapshot_id:'source-1'}]},[snapshot]);
  assert.deepEqual(ref.location,{sheet:'运行策略',row:1,column:2,cell:'B1'});
});

test('malformed or unreadable Excel is rejected without fabricating a source',async()=>{
  await assert.rejects(inspectDocumentWithOffice({...input,fileName:'../业务需求.xlsx'}, {xlsxReader:async()=>assert.fail('invalid name')}),/REQUIREMENT_SOURCE_NAME_INVALID/);
  await assert.rejects(inspectDocumentWithOffice(input,{xlsxReader:async()=>({sheets:[{name:'仅公式',state:'visible',rows:[row(1,[cell(1,'formula','=5')])]}],issues:[]})}),/REQUIREMENT_XLSX_NO_READABLE_CELLS/);
  await assert.rejects(inspectDocumentWithOffice(input,{xlsxReader:async()=>({sheets:[{name:'表',state:'visible',rows:[row(1,[cell(1,'number','not-a-number')])]}],issues:[]})}),/REQUIREMENT_PYTHON_READ_FAILED/);
  await assert.rejects(inspectDocumentWithOffice({...input,fileName:'旧需求.xls'},{xlsxReader:async()=>assert.fail('old xls unsupported')}),/REQUIREMENT_SOURCE_TYPE_UNSUPPORTED/);
});

test('real bundled Python reads a synthetic Excel source without trusting cached formula results',async()=>{
  const file=new ExcelJS.Workbook(),sheet=file.addWorksheet('设备策略');
  sheet.getCell('A1').value='工作模式';sheet.getCell('B1').value=0;sheet.getCell('C1').value=false;
  sheet.getCell('D1').value={formula:'1+1',result:2};sheet.getCell('A2').value='隐藏数据';sheet.getRow(2).hidden=true;
  sheet.getCell('E1').value=0.5;sheet.getCell('E1').numFmt='0%';sheet.getCell('F1').value='隐藏列数据';sheet.getColumn(6).hidden=true;
  const bytes=Buffer.from(await file.xlsx.writeBuffer());
  const source=await inspectDocumentWithOffice({...input,body:bytes});
  assert.equal(source.reading_method,'python-xlsx');assert.equal(source.sha256,sha256(bytes));
  assert.deepEqual(source.segments.map(segment=>segment.text),['工作模式','0','FALSE']);
  assert.deepEqual(source.segments[0].location,{sheet:'设备策略',row:1,column:1,cell:'A1'});
  assert.equal(source.read_status,'PARTIAL');
  assert.ok(source.issues.some(issue=>issue.code==='XLSX_FORMULA_UNEVALUATED'));
  assert.ok(source.issues.some(issue=>issue.code==='XLSX_HIDDEN_ROWS_PRESENT'));
  assert.ok(source.issues.some(issue=>issue.code==='XLSX_HIDDEN_COLUMNS_PRESENT'));
  assert.ok(source.issues.some(issue=>issue.code==='XLSX_NUMBER_DISPLAY_FORMAT_UNREAD'));
});

function localView(read) {
  let directory, written;
  return {
    get directory() { return directory; }, get written() { return written; },
    io: {...fs,
      mkdtemp: async prefix => { directory = await fs.mkdtemp(prefix); return directory; },
      writeFile: async (file, bytes, options) => { written = Buffer.from(bytes); return fs.writeFile(file, bytes, options); },
      readFile: read,
    },
  };
}

test('protected Excel source keeps original identity while Python reads the local readable snapshot', async()=>{
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('业务规则');
  sheet.addRow(['合成规则', '按约定返回数据']);
  const readable = Buffer.from(await book.xlsx.writeBuffer()), original = Buffer.alloc(1024, 0x17);
  const view = localView(async()=>readable);
  const source = await inspectDocumentWithOffice({...input, fileName:'加密 Excel 资料.xlsx', body:original}, {
    xlsxReader:(bytes, options)=>readLocalXlsx(bytes, {...options, io:view.io}),
    reader:async()=>assert.fail('Excel must not start Word or WPS'),
  });
  assert.deepEqual(view.written, original);
  assert.equal(source.sha256, sha256(original)); assert.equal(source.bytes, original.length);
  assert.equal(source.reading_method, 'python-xlsx'); assert.equal(source.reading.original_preserved, true);
  assert.deepEqual(source.reading.readable_snapshot, {bytes:readable.length, sha256:sha256(readable)});
  assert.deepEqual(source.segments.map(segment=>segment.text), ['合成规则', '按约定返回数据']);
  assert.deepEqual(source.segments[1].location, {sheet:'业务规则', row:1, column:2, cell:'B1'});
  await assert.rejects(fs.access(view.directory), {code:'ENOENT'});
});

test('local readable Excel still rejects macros and ordinary ZIP never falls back to filesystem conversion', async()=>{
  const book = new ExcelJS.Workbook(); book.addWorksheet('规则').addRow(['规则']);
  const archive = await JSZip.loadAsync(await book.xlsx.writeBuffer()); archive.file('xl/vbaProject.bin', 'synthetic');
  const unsafe = await archive.generateAsync({type:'nodebuffer'});
  await assert.rejects(readLocalXlsx(unsafe, {io:{mkdtemp:async()=>assert.fail('standard ZIP must not use local conversion')}}), /XLSX_MACRO_UNSUPPORTED/);
  const view = localView(async()=>unsafe);
  await assert.rejects(readLocalXlsx(Buffer.alloc(1024, 0x17), {io:view.io}), /XLSX_MACRO_UNSUPPORTED/);
  await assert.rejects(fs.access(view.directory), {code:'ENOENT'});
});

test('failed or cancelled local Excel reading never reports success and cleans its temporary snapshot', async()=>{
  const original = Buffer.alloc(1024, 0x17), controller = new AbortController();
  for (const [read, expected, signal] of [
    [async()=>original, /XLSX_INVALID_ZIP/],
    [async()=>{throw Object.assign(Error('read denied'), {code:'EACCES'});}, {code:'EACCES'}],
    [async()=>{controller.abort(); return original;}, /XLSX_READ_CANCELLED/, controller.signal],
  ]) {
    const view = localView(read);
    await assert.rejects(readLocalXlsx(original, {io:view.io, signal, reader:async()=>assert.fail('invalid or cancelled snapshot must not reach Python')}), expected);
    await assert.rejects(fs.access(view.directory), {code:'ENOENT'});
  }
  await assert.rejects(readLocalXlsx(original, {signal:controller.signal, io:{mkdtemp:async()=>assert.fail('cancelled read must not create files')}}), /XLSX_READ_CANCELLED/);
});
