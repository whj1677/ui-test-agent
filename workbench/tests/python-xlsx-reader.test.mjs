import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {readPythonXlsx} from '../server/requirements/python-xlsx-reader.mjs';

async function workbook() {
  const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('合成需求');
  sheet.addRow(['编号','内容','值','日期','说明']);
  sheet.addRow(['001',{richText:[{text:'甲'},{text:'乙'}]},false,new Date('2024-01-02T03:04:05.000Z'),{text:'参考',hyperlink:'https://invalid.example/private'}]);
  sheet.getCell('C3').value=0;
  sheet.getCell('D3').value={formula:'1+1',result:2};
  sheet.getCell('E3').value={error:'#DIV/0!'};
  sheet.mergeCells('A4:A5');sheet.getCell('A4').value='合并值';
  sheet.getRow(5).getCell('J').font={bold:true};
  sheet.getCell('B6').value='';sheet.getCell('C6').value=9007199254740992;
  sheet.getRow(3).hidden=true;sheet.getColumn('E').hidden=true;
  sheet.getCell('B2').note='仅用于验证的不可信批注';
  const hidden=book.addWorksheet('隐藏页',{state:'veryHidden'});hidden.addRow(['不作为可见事实']);
  return Buffer.from(await book.xlsx.writeBuffer());
}
function cell(sheet,row,column){return sheet.rows.find(item=>item.number===row)?.cells.find(item=>item.column===column);}
function issue(data,code){return data.issues.some(item=>item.code===code);}

test('bundled Python reads literal types, physical coordinates, merges and coverage gaps',async()=>{
  const data=await readPythonXlsx(await workbook()),sheet=data.sheets[0];
  assert.equal(sheet.name,'合成需求');assert.equal(cell(sheet,2,1).value,'001');
  assert.deepEqual([cell(sheet,2,2).kind,cell(sheet,2,2).value],['rich_text','甲乙']);
  assert.deepEqual([cell(sheet,2,3).kind,cell(sheet,2,3).value],['boolean',false]);
  assert.deepEqual([cell(sheet,3,3).kind,cell(sheet,3,3).value],['number',0]);
  assert.equal(cell(sheet,2,4).kind,'date');assert.match(cell(sheet,2,4).value,/^2024-01-02T03:04:05\.000$/);
  assert.equal(cell(sheet,2,5).kind,'hyperlink');assert.equal(cell(sheet,2,5).value,'参考');assert.equal(cell(sheet,2,5).hidden,true);
  assert.equal(sheet.rows.find(row=>row.number===3).hidden,true);
  assert.deepEqual([cell(sheet,3,4).kind,cell(sheet,3,4).value],['formula','=1+1']);
  assert.deepEqual([cell(sheet,3,5).kind,cell(sheet,3,5).value],['error','#DIV/0!']);
  assert.deepEqual([cell(sheet,6,2).kind,cell(sheet,6,2).value],['string','']);
  assert.deepEqual([cell(sheet,6,3).kind,cell(sheet,6,3).value],['unsupported','']);assert.ok(issue(data,'XLSX_NUMBER_PRECISION_UNSAFE'));
  assert.ok(sheet.merges.includes('A4:A5'));assert.equal(sheet.rows.find(row=>row.number===5).column_count,10);
  assert.equal(cell(sheet,5,1),undefined);assert.equal(data.sheets[1].state,'veryHidden');
  for(const code of ['XLSX_FORMULA_UNEVALUATED','XLSX_CELL_ERROR','XLSX_HYPERLINK_TARGET_UNREAD','XLSX_COMMENTS_UNREAD','XLSX_HIDDEN_SHEET','XLSX_HIDDEN_ROWS_PRESENT','XLSX_HIDDEN_COLUMNS_PRESENT','XLSX_MERGED_CELLS','XLSX_DATE_TIMEZONE_UNSPECIFIED'])assert.ok(issue(data,code),code);
  assert.ok(!JSON.stringify(data).includes('https://invalid.example/private'));
});

test('pictures are reported as unread without launching Office or requiring image libraries',async()=>{
  const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('合成');sheet.addRow(['正文']);
  const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const image=book.addImage({base64:`data:image/png;base64,${pixel}`,extension:'png'});
  sheet.addImage(image,{tl:{col:1,row:1},ext:{width:10,height:10}});
  const data=await readPythonXlsx(Buffer.from(await book.xlsx.writeBuffer()));
  assert.equal(cell(data.sheets[0],1,1).value,'正文');assert.ok(issue(data,'XLSX_IMAGES_UNREAD'));
});

test('unformatted rich-text runs remain distinct for snapshot tamper detection',async()=>{
  const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('合成');
  sheet.getCell('A1').value={richText:[{text:'同文'}]};
  const source=Buffer.from(await book.xlsx.writeBuffer());
  const shared=await readPythonXlsx(source);
  assert.deepEqual([cell(shared.sheets[0],1,1).kind,cell(shared.sheets[0],1,1).value],['rich_text','同文']);
  const zip=await JSZip.loadAsync(source),name='xl/worksheets/sheet1.xml';
  const xml=await zip.file(name).async('string');
  const replaced=xml.replace(/<c r="A1" t="s"><v>\d+<\/v><\/c>/,'<c r="A1" t="inlineStr"><is><r><t>同文</t></r></is></c>');
  assert.notEqual(replaced,xml);zip.file(name,replaced);
  const inline=await readPythonXlsx(await zip.generateAsync({type:'nodebuffer'}));
  assert.deepEqual([cell(inline.sheets[0],1,1).kind,cell(inline.sheets[0],1,1).value],['rich_text','同文']);
  const malformed=await JSZip.loadAsync(source),rels='xl/_rels/workbook.xml.rels';
  const relText=await malformed.file(rels).async('string');
  const stripped=relText.replace(/<Relationship\b[^>]*Type="[^"]*\/sharedStrings"[^>]*\/>/,'');
  assert.notEqual(stripped,relText);malformed.file(rels,stripped);
  await assert.rejects(readPythonXlsx(await malformed.generateAsync({type:'nodebuffer'})),/XLSX_XML_UNSAFE_OR_INVALID/);
});

test('invalid, protected, macro and entity inputs are rejected',async()=>{
  await assert.rejects(readPythonXlsx(Buffer.from('non-zip-protected-bytes')),/XLSX_INVALID_ZIP/);
  const macro=await JSZip.loadAsync(await workbook());macro.file('xl/vbaProject.bin','synthetic');
  await assert.rejects(readPythonXlsx(await macro.generateAsync({type:'nodebuffer'})),/XLSX_MACRO_UNSUPPORTED/);
  const entity=await JSZip.loadAsync(await workbook());const file='xl/worksheets/sheet1.xml';
  const xml=await entity.file(file).async('string');entity.file(file,xml.replace(/<\?xml[^>]*\?>/,match=>match+'<!DOCTYPE x [<!ENTITY secret "x">]>'));
  await assert.rejects(readPythonXlsx(await entity.generateAsync({type:'nodebuffer'})),/XLSX_XML_UNSAFE_OR_INVALID/);
});

test('source worksheet titles cannot be silently renamed by the Python library',async()=>{
  const book=new ExcelJS.Workbook();book.addWorksheet('SheetA').addRow(['A']);book.addWorksheet('SheetB').addRow(['B']);
  const original=Buffer.from(await book.xlsx.writeBuffer());
  const expected=await readPythonXlsx(original);assert.deepEqual(expected.sheets.map(item=>item.name),['SheetA','SheetB']);
  for(const title of ['SheetA','sheeta']){
    const zip=await JSZip.loadAsync(original),name='xl/workbook.xml',xml=await zip.file(name).async('string');
    const changed=xml.replace('name="SheetB"',`name="${title}"`);assert.notEqual(changed,xml);zip.file(name,changed);
    await assert.rejects(readPythonXlsx(await zip.generateAsync({type:'nodebuffer'})),/XLSX_SHEET_NAME_DUPLICATE/);
  }
  for(const title of ['', 'bad:name', 'A'.repeat(32), "'outside'"]){
    const zip=await JSZip.loadAsync(original),name='xl/workbook.xml',xml=await zip.file(name).async('string');
    const changed=xml.replace('name="SheetB"',`name="${title}"`);assert.notEqual(changed,xml);zip.file(name,changed);
    await assert.rejects(readPythonXlsx(await zip.generateAsync({type:'nodebuffer'})),/XLSX_SHEET_NAME_INVALID/);
  }
});

test('oversized row and merged ranges fail before worksheet loading',async()=>{
  const source=await workbook();
  for(const [replace,error] of [
    [xml=>xml.replace('r="A1"','r="A20001"'),/XLSX_LIMIT_EXCEEDED/],
    [xml=>xml.replace('A4:A5','A1:AMJ20000'),/XLSX_LIMIT_EXCEEDED/],
  ]){
    const zip=await JSZip.loadAsync(source),name='xl/worksheets/sheet1.xml';zip.file(name,replace(await zip.file(name).async('string')));
    await assert.rejects(readPythonXlsx(await zip.generateAsync({type:'nodebuffer'})),error);
  }
});

test('duplicate and out-of-order physical rows are rejected instead of merged',async()=>{
  const original=await workbook(),ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const cell=(row,column,text)=>`<row r="${row}"><c r="${column}${row}" t="inlineStr"><is><t>${text}</t></is></c></row>`;
  for(const rows of [cell(1,'A','A')+cell(1,'B','B'),cell(2,'A','A')+cell(1,'B','B')]){
    const zip=await JSZip.loadAsync(original);zip.file('xl/worksheets/sheet1.xml',`<worksheet xmlns="${ns}"><sheetData>${rows}</sheetData></worksheet>`);
    await assert.rejects(readPythonXlsx(await zip.generateAsync({type:'nodebuffer'})),/XLSX_XML_INVALID/);
  }
});

test('oversized compressed entry is rejected before parsing',async()=>{
  const zip=await JSZip.loadAsync(await workbook());zip.file('xl/oversized.xml','x'.repeat(1024*1024));
  await assert.rejects(readPythonXlsx(await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'})),/XLSX_LIMIT_EXCEEDED/);
});

test('timeout stops the owned worker before returning',async()=>{
  let killed=false;
  const spawnImpl=()=>{const child=new EventEmitter();child.stdout=new PassThrough();child.stdin=new PassThrough();child.kill=()=>{killed=true;queueMicrotask(()=>child.emit('close',null));return true;};return child;};
  await assert.rejects(readPythonXlsx(Buffer.from('synthetic'),{pythonPath:'synthetic',spawnImpl,timeoutMs:25}),/XLSX_READ_TIMEOUT/);
  assert.equal(killed,true);
});
