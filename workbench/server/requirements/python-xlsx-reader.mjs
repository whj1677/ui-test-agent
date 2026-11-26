import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolveDocxPython} from './python-docx-reader.mjs';

const worker=fileURLToPath(new URL('./python-xlsx-reader.py',import.meta.url));
const MAX_INPUT=10*1024*1024,MAX_OUTPUT=32*1024*1024,MAX_ROWS=20000,MAX_COLUMNS=1024,MAX_CELLS=200000;
const fail=code=>{throw Error(code);};
const safeEnv=environment=>Object.fromEntries(['SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','PATH'].filter(k=>environment[k]).map(k=>[k,environment[k]]));
const types=new Set(['string','number','boolean','date','rich_text','hyperlink','formula','error','unsupported']);

function validated(value) {
  if(!value||!Array.isArray(value.sheets)||!value.sheets.length||value.sheets.length>100||!Array.isArray(value.issues)||value.issues.length>10001)fail('XLSX_READ_FAILED');
  let count=0;const names=new Set();
  for(const sheet of value.sheets){
    if(!sheet||typeof sheet.name!=='string'||!sheet.name||sheet.name.length>31||names.has(sheet.name)||
      !['visible','hidden','veryHidden'].includes(sheet.state)||!Number.isSafeInteger(sheet.column_count)||sheet.column_count<0||sheet.column_count>MAX_COLUMNS||
      !Array.isArray(sheet.rows)||sheet.rows.length>MAX_ROWS||!Array.isArray(sheet.merges)||sheet.merges.length>MAX_CELLS)fail('XLSX_READ_FAILED');
    names.add(sheet.name);
    if(sheet.merges.some(item=>typeof item!=='string'||!/^\$?[A-Z]{1,3}\$?[1-9][0-9]*(?::\$?[A-Z]{1,3}\$?[1-9][0-9]*)?$/.test(item)))fail('XLSX_READ_FAILED');
    let previousRow=0;
    for(const row of sheet.rows){
      if(!row||!Number.isSafeInteger(row.number)||row.number<=previousRow||row.number>MAX_ROWS||typeof row.hidden!=='boolean'||
        !Number.isSafeInteger(row.column_count)||row.column_count<0||row.column_count>MAX_COLUMNS||!Array.isArray(row.cells))fail('XLSX_READ_FAILED');
      previousRow=row.number;let previousColumn=0;
      for(const cell of row.cells){
        if(!cell||!Number.isSafeInteger(cell.column)||cell.column<=previousColumn||cell.column>row.column_count||!types.has(cell.kind)||typeof cell.hidden!=='boolean'||
          (cell.kind==='number'?(typeof cell.value!=='number'||!Number.isFinite(cell.value)):cell.kind==='boolean'?typeof cell.value!=='boolean':typeof cell.value!=='string'))fail('XLSX_READ_FAILED');
        previousColumn=cell.column;count++;if(count>MAX_CELLS)fail('XLSX_LIMIT_EXCEEDED');
      }
    }
  }
  for(const issue of value.issues){
    if(!issue||typeof issue.code!=='string'||!/^XLSX_[A-Z0-9_]+$/.test(issue.code)||
      (issue.sheet!==undefined&&(typeof issue.sheet!=='string'||!names.has(issue.sheet)))||
      (issue.row!==undefined&&(!Number.isSafeInteger(issue.row)||issue.row<1||issue.row>MAX_ROWS))||
      (issue.column!==undefined&&(!Number.isSafeInteger(issue.column)||issue.column<1||issue.column>MAX_COLUMNS)))fail('XLSX_READ_FAILED');
  }
  return {sheets:value.sheets,issues:value.issues};
}

export async function readPythonXlsx(body,{signal,environment=process.env,timeoutMs=30000,pythonPath,spawnImpl=spawn}={}) {
  if(!Buffer.isBuffer(body)||!body.length||body.length>MAX_INPUT)fail('XLSX_SOURCE_SIZE_INVALID');
  if(signal?.aborted)fail('XLSX_READ_CANCELLED');
  let executable;
  try{executable=pythonPath||await resolveDocxPython({environment});}catch{fail('XLSX_PYTHON_RUNTIME_MISSING');}
  return new Promise((resolve,reject)=>{
    let child,settled=false,stopping='',total=0,killTimer;const chunks=[];
    const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);clearTimeout(killTimer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(result);};
    const stop=code=>{if(settled||stopping)return;stopping=code;if(!child)return finish(Error(code));try{child.kill();}catch{return finish(Error('XLSX_CHILD_STOP_FAILED'));}killTimer=setTimeout(()=>finish(Error('XLSX_CHILD_STOP_FAILED')),3000);};
    const abort=()=>stop('XLSX_READ_CANCELLED');
    const timer=setTimeout(()=>stop('XLSX_READ_TIMEOUT'),timeoutMs);
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted){abort();return;}
    try{child=spawnImpl(executable,['-I','-B',worker],{windowsHide:true,stdio:['pipe','pipe','ignore'],env:safeEnv(environment)});}
    catch{return finish(Error('XLSX_PYTHON_RUNTIME_MISSING'));}
    child.on('error',()=>finish(Error(stopping||'XLSX_PYTHON_RUNTIME_MISSING')));
    child.stdout.on('data',chunk=>{total+=chunk.length;if(total>MAX_OUTPUT)return stop('XLSX_OUTPUT_LIMIT');chunks.push(chunk);});
    child.stdin.on('error',()=>{});
    child.on('close',code=>{
      if(settled)return;
      if(stopping)return finish(Error(stopping));
      if(code!==0)return finish(Error('XLSX_READ_FAILED'));
      let result;try{result=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return finish(Error('XLSX_READ_FAILED'));}
      if(result?.status==='ERROR'&&typeof result.code==='string'&&/^XLSX_[A-Z0-9_]+$/.test(result.code))return finish(Error(result.code));
      if(result?.status!=='OK')return finish(Error('XLSX_READ_FAILED'));
      try{return finish(null,validated(result));}catch(error){return finish(error);}
    });
    child.stdin.end(body);
  });
}
