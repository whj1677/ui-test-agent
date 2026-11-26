import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {resolveDocxPython} from './python-docx-reader.mjs';
import {diagnostics} from '../diagnostics.mjs';

const helper=fileURLToPath(new URL('./local-python-reader.exe',import.meta.url));
const snapshot=fileURLToPath(new URL('./python-local-snapshot.py',import.meta.url));
const MAX_BYTES=10*1024*1024,MAX_OUTPUT=32*1024*1024;
const hash=body=>createHash('sha256').update(body).digest('hex');
const container=body=>body.subarray(0,4).equals(Buffer.from([0x50,0x4b,0x03,0x04]))?'ZIP':body.subarray(0,8).equals(Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]))?'OLE_COMPOUND':'NON_ZIP';
const fail=code=>{throw Error(code);};
const codes=new Set(['REQUIREMENT_LOCAL_PATH_INVALID','REQUIREMENT_SOURCE_TYPE_UNSUPPORTED','REQUIREMENT_SOURCE_SIZE_INVALID','REQUIREMENT_LOCAL_PICK_CANCELLED','REQUIREMENT_LOCAL_PERMISSION_DENIED','REQUIREMENT_LOCAL_PYTHON_READ_FAILED','REQUIREMENT_LOCAL_PYTHON_TIMEOUT','REQUIREMENT_LOCAL_SOURCE_CHANGED','REQUIREMENT_LOCAL_SNAPSHOT_INVALID','REQUIREMENT_LOCAL_OUTPUT_LIMIT','REQUIREMENT_LOCAL_PROCESS_OWNERSHIP_FAILED','REQUIREMENT_LOCAL_LAUNCHER_MISSING']);
let reading=false;

function safeEnvironment(environment) {
  const names=['SystemRoot','WINDIR','COMSPEC','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','CommonProgramW6432','ALLUSERSPROFILE','USERNAME','USERDOMAIN','USERDNSDOMAIN','SYSTEMDRIVE','SESSIONNAME','LOGONSERVER','HOMEDRIVE','HOMEPATH'];
  const entries=Object.entries(environment), result={};
  for(const name of names) {
    const matches=entries.filter(([key])=>key.toUpperCase()===name.toUpperCase());
    if(matches.length)result[name]=name==='PATH'?matches.map(([,value])=>value).filter(Boolean).join(path.delimiter):(matches.find(([key])=>key===name)||matches[0])[1];
  }
  return result;
}
async function readTrace(file) {
  try {
    const stat=await fs.lstat(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>256*1024)return [];
    return (await fs.readFile(file,'utf8')).split('\n').filter(Boolean).slice(0,100).flatMap(line=>{
      try {
        const row=JSON.parse(line);
        if(row.schema!=='workbench/local-python-diagnostic-v1'||!/^[A-Z_]{1,60}$/.test(row.phase)||!Number.isSafeInteger(row.elapsed_ms)||row.elapsed_ms<0)return [];
        const details={};
        for(const [key,value] of Object.entries(row.details||{})) {
          if(['bytes','original_bytes','readable_bytes','stdout_bytes','stderr_bytes','timeout_ms','hresult'].includes(key)&&Number.isSafeInteger(value))details[key]=value;
          if(['native_picker','original_preserved'].includes(key)&&typeof value==='boolean')details[key]=value;
          if(['sha256'].includes(key)&&typeof value==='string'&&/^[a-f0-9]{64}$/.test(value))details[key]=value;
          if(key==='extension'&&['.docx','.xlsx'].includes(value))details[key]=value;
          if(['code','failed_phase','error_type'].includes(key)&&typeof value==='string'&&/^[A-Za-z0-9_]{1,100}$/.test(value))details[key]=value;
        }
        return [{phase:row.phase,elapsed_ms:row.elapsed_ms,...details}];
      }catch{return [];}
    });
  }catch{return [];}
}

// Only fixed helper commands and metadata go into diagnostic events. In
// particular, never log exec errors, requests, stdout, filenames or source paths.
function runHelper(mode,request,{env,signal,timeoutMs,onTick}={}) {
  return new Promise((resolve,reject)=>{
    let child,settled=false,total=0,stderrBytes=0,stopCode;const chunks=[];
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);clearInterval(poll);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value);};
    const stop=code=>{stopCode=code;try{child?.kill();}catch{}if(!child)finish(Error(code));};
    const abort=()=>stop('REQUIREMENT_LOCAL_PICK_CANCELLED');
    const timer=setTimeout(()=>stop('REQUIREMENT_LOCAL_PYTHON_TIMEOUT'),timeoutMs);
    const poll=onTick?setInterval(()=>{void onTick(()=>stop('REQUIREMENT_LOCAL_PYTHON_TIMEOUT'));},100):undefined;
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted){abort();return;}
    try {child=spawn(helper,[mode],{windowsHide:!(mode==='read'&&request.originalPath===undefined),stdio:['pipe','pipe','pipe'],env});}
    catch {finish(Error('REQUIREMENT_LOCAL_PYTHON_READ_FAILED'));return;}
    child.on('error',()=>finish(Error(stopCode||'REQUIREMENT_LOCAL_PYTHON_READ_FAILED')));
    child.stdout.on('data',chunk=>{total+=chunk.length;if(total>MAX_OUTPUT)return stop('REQUIREMENT_LOCAL_OUTPUT_LIMIT');chunks.push(chunk);});
    child.stderr.on('data',chunk=>{stderrBytes+=chunk.length;if(stderrBytes>65536)stop('REQUIREMENT_LOCAL_OUTPUT_LIMIT');});
    child.stdin.on('error',()=>{});
    child.on('close',code=>{
      if(stopCode)return finish(Error(stopCode));
      if(code!==0)return finish(Error('REQUIREMENT_LOCAL_PYTHON_READ_FAILED'));
      let result;try{result=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return finish(Error('REQUIREMENT_LOCAL_PYTHON_READ_FAILED'));}
      finish(null,result);
    });
    child.stdin.end(JSON.stringify(request));
  });
}

function decodedSnapshot(encoded,metadata) {
  if(typeof encoded!=='string'||!encoded.length||encoded.length%4||encoded.length>Math.ceil(MAX_BYTES/3)*4)fail('REQUIREMENT_LOCAL_SNAPSHOT_INVALID');
  const body=Buffer.from(encoded,'base64');
  if(!body.length||body.length>MAX_BYTES||body.toString('base64')!==encoded||metadata?.bytes!==body.length||metadata?.sha256!==hash(body))fail('REQUIREMENT_LOCAL_SNAPSHOT_INVALID');
  return body;
}

// Web handlers call this without originalPath, opening the user's native picker.
// originalPath is reserved for backend operations/tests with an explicit local
// selection. Do not expose it as a web request parameter.
export async function readLocalPythonDocument({originalPath,signal,extensions=['.docx','.xlsx'],environment=process.env,platform=process.platform,readTimeoutMs=30000}={}) {
  if(platform!=='win32')fail('REQUIREMENT_LOCAL_WINDOWS_REQUIRED');
  if(signal?.aborted)fail('REQUIREMENT_LOCAL_PICK_CANCELLED');
  if(reading)fail('REQUIREMENT_LOCAL_READER_BUSY');
  if(!Array.isArray(extensions)||!extensions.length||extensions.some(extension=>!['.docx','.xlsx'].includes(extension)))fail('REQUIREMENT_SOURCE_TYPE_UNSUPPORTED');
  if(originalPath!==undefined&&(typeof originalPath!=='string'||!/^[a-z]:[\\/]/i.test(originalPath)||!path.isAbsolute(originalPath)||/[\u0000-\u001f]/.test(originalPath)))fail('REQUIREMENT_LOCAL_PATH_INVALID');
  if(!Number.isSafeInteger(readTimeoutMs)||readTimeoutMs<100||readTimeoutMs>30000)fail('REQUIREMENT_LOCAL_CONFIG_INVALID');
  reading=true;
  const readId=randomUUID(),started=Date.now();let directory,tracePath,ownerPath,phase='BUILD_INTEGRITY',outcome='FAILED';
  const record=(event,data={},level='info')=>diagnostics.record('local-python',event,{read_id:readId,...data},level);
  await record('read.started',{native_picker:originalPath===undefined,extensions,timeout_ms:readTimeoutMs,process_arch:process.arch});
  try {
    const build=JSON.parse(await fs.readFile(new URL('./local-python-reader.build.json',import.meta.url),'utf8'));
    const [binary,workerBody]=await Promise.all([fs.readFile(helper),fs.readFile(snapshot)]);
    const valid=build.schema==='workbench/local-python-reader-build-v1'&&build.bytes===binary.length&&build.sha256===hash(binary)&&build.snapshot_sha256===hash(workerBody);
    await record('worker.integrity_checked',{valid,helper_bytes:binary.length,snapshot_bytes:workerBody.length});
    if(!valid)fail('REQUIREMENT_LOCAL_READER_INTEGRITY_INVALID');
    phase='PYTHON_RUNTIME';
    const pythonPath=await resolveDocxPython({environment});
    const env=safeEnvironment(environment);
    await record('environment.checked',{python_runtime_available:true,process_tree:'native-host-system-powershell-python',system_root_present:Boolean(env.SystemRoot),temp_present:Boolean(env.TEMP||env.TMP),path_entry_count:(env.PATH||'').split(path.delimiter).filter(Boolean).length});
    directory=await fs.mkdtemp(path.join(os.tmpdir(),'ui-test-local-python-'));
    tracePath=path.join(directory,'diagnostics.ndjson');ownerPath=path.join(directory,'owner.json');
    phase='NATIVE_SELECTION';
    let seen=0,selectedAt;let ticking=false;
    const tick=async stop=>{
      if(ticking)return;ticking=true;
      try {
        const trace=await readTrace(tracePath);
        for(const row of trace.slice(seen)) {
          phase=row.phase;
          if(row.phase==='SELECTION_COMPLETE')selectedAt??=Date.now();
          await record('worker.phase',row,row.phase==='READ_FAILED'?'error':'info');
        }
        seen=trace.length;
        if(selectedAt&&Date.now()-selectedAt>readTimeoutMs)stop?.();
      }finally{ticking=false;}
    };
    const result=await runHelper('read',{originalPath,pythonPath,scriptPath:snapshot,tracePath,ownerPath,extensions,readTimeoutMs},{env,signal,timeoutMs:120000,onTick:tick});
    await tick();
    if(result?.status==='ERROR') {
      await record('worker.rejected',{code:codes.has(result.code)?result.code:'REQUIREMENT_LOCAL_PYTHON_READ_FAILED',
        error_type:typeof result.error_type==='string'&&/^[A-Za-z0-9_]{1,100}$/.test(result.error_type)?result.error_type:undefined,
        hresult:Number.isSafeInteger(result.hresult)?result.hresult:undefined},'error');
      fail(codes.has(result.code)?result.code:'REQUIREMENT_LOCAL_PYTHON_READ_FAILED');
    }
    if(result?.status!=='OK'||typeof result.fileName!=='string'||!result.fileName||path.basename(result.fileName)!==result.fileName||/[\\/\u0000-\u001f]/.test(result.fileName)||!extensions.includes(path.extname(result.fileName).toLowerCase())||result.reading?.method!=='python-local-path'||result.reading?.original_preserved!==true)fail('REQUIREMENT_LOCAL_SNAPSHOT_INVALID');
    const originalBody=decodedSnapshot(result.original_body_base64,result.reading.original_snapshot);
    const readableBody=decodedSnapshot(result.readable_body_base64,result.reading.readable_snapshot);
    const readingInfo={method:'python-local-path',original_snapshot:{bytes:originalBody.length,sha256:hash(originalBody)},readable_snapshot:{bytes:readableBody.length,sha256:hash(readableBody)},original_preserved:true};
    await record('snapshot.captured',{original_snapshot:readingInfo.original_snapshot,readable_snapshot:readingInfo.readable_snapshot,original_container:container(originalBody),readable_container:container(readableBody),views_differ:!originalBody.equals(readableBody),original_preserved:true,elapsed_ms:Date.now()-started},container(readableBody)==='ZIP'?'info':'warn');
    outcome='OK';return {fileName:result.fileName,originalBody,readableBody,reading:readingInfo};
  }catch(error) {
    const code=/^REQUIREMENT_[A-Z0-9_]+$/.test(error?.message||'')?error.message:'REQUIREMENT_LOCAL_PYTHON_READ_FAILED';
    if(tracePath)for(const row of (await readTrace(tracePath)).slice(-3))await record('worker.failure_phase',row,'error');
    await record('read.failed',{code,phase,elapsed_ms:Date.now()-started},'error');
    throw Error(code);
  }finally {
    if(directory) {
      try {
        const cleanup=await runHelper('cleanup',{ownerPath},{env:safeEnvironment(environment),timeoutMs:6000});
        await record('cleanup.completed',{status:cleanup.status==='OK'?'OK':'FAILED'});
      }catch {await record('cleanup.failed',{code:'REQUIREMENT_LOCAL_CLEANUP_FAILED'},'error');}
      // This is a freshly created, exclusively owned temp directory.
      await fs.rm(directory,{recursive:true,force:true}).catch(()=>{});
    }
    reading=false;
    await record('read.finished',{status:outcome,elapsed_ms:Date.now()-started});
  }
}

export const pickLocalDocument=options=>readLocalPythonDocument({...options,originalPath:undefined});
export const readLocalDocument=options=>readLocalPythonDocument(options);
