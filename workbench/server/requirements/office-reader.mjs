import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {groupWordRows,inspectDocument,sha256} from './documents.mjs';
import {inspectPythonDocument} from './python-docx-reader.mjs';
import {inspectPythonXlsxSource} from './python-xlsx-source.mjs';
import {diagnostics} from '../diagnostics.mjs';

const execute=promisify(execFile);
const worker=fileURLToPath(new URL('./office-word-reader.exe',import.meta.url));
const codes=new Set(['REQUIREMENT_OFFICE_REQUIRED','REQUIREMENT_OFFICE_BUSY','REQUIREMENT_OFFICE_UNSAVED','REQUIREMENT_OFFICE_PERMISSION_DENIED','REQUIREMENT_OFFICE_SAFE_MODE_UNSUPPORTED','REQUIREMENT_OFFICE_OPEN_FAILED','REQUIREMENT_OFFICE_TIMEOUT','REQUIREMENT_OFFICE_CANCELLED','REQUIREMENT_OFFICE_EMPTY','REQUIREMENT_OFFICE_LIMIT']);
let reading=false;
const fail=code=>{throw Error(code);};

function officeEnvironment(environment) {
  const names=['SystemRoot','WINDIR','COMSPEC','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','CommonProgramW6432','ALLUSERSPROFILE','USERNAME','USERDOMAIN','USERDNSDOMAIN','SYSTEMDRIVE','SESSIONNAME','LOGONSERVER','HOMEDRIVE','HOMEPATH'];
  const entries=Object.entries(environment),env={};
  for(const name of names) {
    const matches=entries.filter(([key])=>key.toUpperCase()===name.toUpperCase());
    if(matches.length)env[name]=name==='PATH'?matches.map(([,value])=>value).filter(Boolean).join(path.delimiter):(matches.find(([key])=>key===name)||matches[0])[1];
  }
  return env;
}

// Worker stdout may contain the whole document; execFile errors also carry its
// command (including local paths). Only these metadata fields enter the journal.
const diagnosticFields=new Set(['status','code','phase','hresult','hresult_hex','provider','registry_view','process_bits','os_bits','clr_version','os_version','progid','registration_status','clsid','server_process','server_exists','server_version','installation_status','office_processes_before','office_processes_after','document_count','owned_process_count','read_only','segment_count','paragraph_count','table_count','character_count','cleanup_status','error_type','error_summary','phase_elapsed_ms','process_identified','new_process','busy_reason','checks','attempts','diagnostic','scope','installed_hint','display_name','display_version','hint_count','permission_denied_count','installation','wps_installed_hint','hints','count','word','wps']);
function officeMetadata(value,depth=0,field='') {
  if(depth>4)return undefined;
  if(typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value)||value===null)return value;
  if(typeof value==='string')return /^[A-Za-z0-9_.:+() -]{1,160}$/.test(value)||field==='clsid'&&/^\{[0-9a-fA-F-]{36}\}$/.test(value)?value:undefined;
  if(Array.isArray(value))return value.slice(0,16).map(item=>officeMetadata(item,depth+1)).filter(item=>item!==undefined);
  if(!value||typeof value!=='object')return undefined;
  return Object.fromEntries(Object.entries(value).filter(([key])=>diagnosticFields.has(key)).map(([key,item])=>[key,officeMetadata(item,depth+1,key)]).filter(([,item])=>item!==undefined));
}
function executionFailure(error) {
  const token=value=>typeof value==='string'&&/^[A-Za-z0-9_.-]{1,100}$/.test(value)?value:undefined;
  const stderr=typeof error.stderr==='string'?error.stderr:'';
  return {error_type:token(error.name)||'Error',code:typeof error.code==='number'?error.code:token(error.code),
    error_code:typeof error.message==='string'&&/^REQUIREMENT_[A-Z0-9_]+$/.test(error.message)?error.message:undefined,
    exit_code:Number.isInteger(error.exitCode)?error.exitCode:typeof error.code==='number'?error.code:undefined,
    signal:token(error.signal),killed:Boolean(error.killed),
    stdout_bytes:typeof error.stdout==='string'?Buffer.byteLength(error.stdout):0,stderr_bytes:Buffer.byteLength(stderr),
    // Extract OS codes rather than free text which can contain paths or content.
    stderr_codes:[...new Set(stderr.match(/\b(?:0x[0-9a-fA-F]{8}|EACCES|EPERM|ENOENT|ETIMEDOUT)\b/g)||[])].slice(0,12)};
}
async function workerTrace(file) {
  try {
    const stat=await fs.lstat(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024)return {events:[],status:'UNSAFE_OR_OVERSIZED'};
    const events=[];let invalid=0;
    for(const line of (await fs.readFile(file,'utf8')).split('\n').filter(Boolean).slice(0,1000))try {
      const row=JSON.parse(line);
      if(row.schema!=='workbench/office-diagnostic-v1'||!Number.isFinite(row.elapsed_ms)||row.elapsed_ms<0||
        !/^[A-Za-z0-9_.-]{1,80}$/.test(row.event)||!/^[A-Z0-9_]{1,80}$/.test(row.phase))throw Error();
      events.push({event:row.event,phase:row.phase,elapsed_ms:row.elapsed_ms,provider:officeMetadata(row.provider),details:officeMetadata(row.details)});
    }catch{invalid++;}
    return {events,status:'READ',invalid_records:invalid};
  }catch(error){return {events:[],status:error.code==='ENOENT'?'NOT_CREATED':'UNREADABLE',code:executionFailure(error).code};}
}

export async function readWordDocument({body,signal,originalPath=null,provider='auto',platform=process.platform,environment=process.env,run=execute,readId=randomUUID()}={}) {
  if(platform!=='win32')fail('REQUIREMENT_OFFICE_REQUIRED');
  if(signal?.aborted)fail('REQUIREMENT_OFFICE_CANCELLED');
  if(!['auto','word','wps'].includes(provider))fail('REQUIREMENT_OFFICE_OPEN_FAILED');
  if(reading)fail('REQUIREMENT_OFFICE_BUSY');
  reading=true;
  const started=Date.now();
  const record=(event,data={},level='info')=>diagnostics.record('office',event,{read_id:readId,provider,...data},level);
  void record('read.started',{original_path_supplied:Boolean(originalPath),platform,process_arch:process.arch,node_version:process.versions.node});
  let directory,traceFile,outcome='FAILED',phase='ENVIRONMENT';
  const options={windowsHide:true,encoding:'utf8',maxBuffer:24*1024*1024,env:officeEnvironment(environment)};
  try {
    const env=options.env,system32=env.SystemRoot?path.join(env.SystemRoot,'System32'):null;
    await record('environment.checked',{system_root_present:Boolean(env.SystemRoot),comspec_present:Boolean(env.COMSPEC),temp_present:Boolean(env.TEMP||env.TMP),profile_present:Boolean(env.USERPROFILE),
      path_entry_count:(env.PATH||'').split(path.delimiter).filter(Boolean).length,
      path_has_system32:Boolean(system32&&(env.PATH||'').split(path.delimiter).some(entry=>path.resolve(entry).toLowerCase()===path.resolve(system32).toLowerCase())),
      system_cmd_exists:Boolean(system32&&await fs.stat(path.join(system32,'cmd.exe')).then(s=>s.isFile()).catch(()=>false))});
    phase='BUILD_INTEGRITY';
    const build=JSON.parse(await fs.readFile(new URL('./office-word-reader.build.json',import.meta.url),'utf8'));
    const executable=await fs.readFile(worker);
    const actualHash=sha256(executable),buildValid=build.schema==='workbench/office-word-reader-build-v1'&&executable.length===build.bytes&&actualHash===build.sha256;
    await record('worker.integrity_checked',{valid:buildValid,actual_bytes:executable.length,actual_sha256:actualHash},buildValid?'info':'error');
    if(!buildValid)fail('REQUIREMENT_OFFICE_OPEN_FAILED');
    phase='FREEZE_SNAPSHOT';
    directory=await fs.mkdtemp(path.join(os.tmpdir(),'ui-test-word-read-'));
    const owner=path.join(directory,'owner.json');
    traceFile=path.join(directory,'diagnostics.ndjson');
    let input=originalPath;
    const useOriginal=Boolean(input);
    if(useOriginal) {
      if(typeof input!=='string' || !/^[a-z]:[\\/]/i.test(input) || !path.isAbsolute(input) || path.extname(input).toLowerCase()!=='.docx' || !(await fs.stat(input).catch(()=>null))?.isFile())fail('REQUIREMENT_OFFICE_PATH_INVALID');
      body=await fs.readFile(input);
      if(!body.length || body.length>10*1024*1024)fail('REQUIREMENT_SOURCE_SIZE_INVALID');
    }
    // Office opens only this frozen upload snapshot, including native-path import.
    const original=input;
    input=path.join(directory,'source.docx');await fs.writeFile(input,body,{flag:'wx'});
    await record('snapshot.prepared',{bytes:body.length,sha256:sha256(body),extension:'.docx',container:body.subarray(0,4).equals(Buffer.from([0x50,0x4b,0x03,0x04]))?'ZIP':'NON_ZIP'});
    let result;
    try {
      phase='WORKER_READ';
      await record('worker.started',{timeout_ms:90000});
      const output=await run(worker,['read','--input',input,'--owner',owner,'--provider',provider,'--diagnostics',traceFile],{...options,timeout:90000,signal});
      result=JSON.parse(output.stdout.replace(/^\uFEFF/,''));
    } catch(error) {
      const trace=await workerTrace(traceFile),last=trace.events.at(-1);
      await record('worker.failed',{...executionFailure(error),elapsed_ms:Date.now()-started,last_phase:last?.phase,last_event:last?.event,trace_status:trace.status},'error');
      if(signal?.aborted)fail('REQUIREMENT_OFFICE_CANCELLED');
      if(error.killed || error.code==='ETIMEDOUT')fail('REQUIREMENT_OFFICE_TIMEOUT');
      fail('REQUIREMENT_OFFICE_OPEN_FAILED');
    }
    if(result.status!=='PARTIAL'){
      const {diagnostic:probe,...metadata}=officeMetadata(result);
      await record('read.rejected',{...metadata,resolved_provider:metadata.provider,probe},'error');
      fail(codes.has(result.code)?result.code:'REQUIREMENT_OFFICE_OPEN_FAILED');
    }
    const {diagnostic:probe,...metadata}=officeMetadata(result);
    await record('read.extracted',{...metadata,probe,segment_count:result.segments?.length});
    if(useOriginal && sha256(await fs.readFile(original))!==sha256(body))fail('REQUIREMENT_SOURCE_INTEGRITY_FAILED');
    outcome='PARTIAL';
    return useOriginal?{...result,original_body:body,file_name:path.basename(original)}:result;
  } catch(error) {
    await record('read.failed',{...executionFailure(error),phase,elapsed_ms:Date.now()-started},'error');
    // An OS error can embed the source path in its message. The journal above
    // retains its code; callers receive the established document error only.
    if(!/^REQUIREMENT_[A-Z0-9_]+$/.test(error.message||''))fail('REQUIREMENT_OFFICE_OPEN_FAILED');
    throw error;
  } finally {
    if(directory) {
      const owner=path.join(directory,'owner.json');
      if(await fs.stat(owner).catch(()=>null)) {
        // Cleanup validates the exact PID and creation time of our new Word.
        // It cannot target an existing user instance or change security policy.
        await record('cleanup.started',{timeout_ms:6000});
        await run(worker,['cleanup','--owner',owner,'--diagnostics',traceFile],{...options,timeout:6000})
          .then(()=>record('cleanup.finished',{status:'SUCCEEDED'}))
          .catch(error=>record('cleanup.failed',executionFailure(error),'error'));
      }else await record('cleanup.finished',{status:'NOT_NEEDED'});
      const trace=await workerTrace(traceFile);
      for(const event of trace.events)await record('worker.trace',event,event.event.endsWith('.failed')?'error':'info');
      await record('worker.trace_finished',{status:trace.status,event_count:trace.events.length,invalid_records:trace.invalid_records});
      const parent=path.resolve(os.tmpdir()),target=path.resolve(directory);
      if(path.dirname(target)===parent && path.basename(target).startsWith('ui-test-word-read-')) {
        await fs.rm(target,{recursive:true,force:true}).catch(error=>record('temporary_cleanup.failed',executionFailure(error),'error'));
      }
    }
    await record('read.finished',{status:outcome,elapsed_ms:Date.now()-started});
    reading=false;
  }
}

export async function inspectDocumentWithOffice(input,{reader=readWordDocument,pythonReader,xlsxReader,signal}={}) {
  const readId=randomUUID();
  try {
    if (['PRD','MRD','PROTOCOL'].includes(input?.kind) && typeof input?.fileName==='string' && path.extname(input.fileName).toLowerCase()==='.xlsx') {
      return await inspectPythonXlsxSource(input,{signal,...(xlsxReader?{reader:xlsxReader}:{})});
    }
    if (['PRD','MRD','PROTOCOL'].includes(input?.kind) && typeof input?.fileName==='string' && path.extname(input.fileName).toLowerCase()==='.docx') {
      return await inspectPythonDocument(input,{signal,...(pythonReader?{reader:pythonReader}:{})});
    }
    return inspectDocument(input);
  } catch(error) {
    // Do not bypass normal parser size, macro, path or archive-safety checks.
    if(error.message!=='REQUIREMENT_DOCX_INVALID_ZIP' || path.extname(input.fileName).toLowerCase()!=='.docx' || input.body.length<512)throw error;
    await diagnostics.record('office','standard_parser.fallback',{read_id:readId,parser:'python-docx',reason:error.message,bytes:input.body.length,sha256:sha256(input.body),extension:'.docx'});
  }
  const result=await reader({body:input.body,signal,readId});
  return normalizeOfficeResult(input,result);
}

export function normalizeOfficeResult(input,result,{standardParser='failed'}={}) {
  if(!Array.isArray(result.segments) || result.segments.length>20000)fail('REQUIREMENT_OFFICE_LIMIT');
  let characters=0;
  const cells=result.segments.map(segment=>{
    if(!['paragraph','table_cell'].includes(segment.kind) || typeof segment.text!=='string' ||
      !segment.location || typeof segment.location!=='object' || Array.isArray(segment.location))fail('REQUIREMENT_OFFICE_OPEN_FAILED');
    const keys=segment.kind==='paragraph'?['paragraph']:Object.hasOwn(segment.location,'row')?['table','row','cell']:['table','cell'];
    if(Object.keys(segment.location).sort().join(',')!==keys.sort().join(',') || keys.some(key=>!Number.isInteger(segment.location[key]) || segment.location[key]<1))fail('REQUIREMENT_OFFICE_OPEN_FAILED');
    // Office can return tab-only paragraphs or blank table cells. They carry
    // no source text; keep validating their locations, then omit them.
    if(!segment.text.trim())return null;
    characters+=segment.text.length;
    if(characters>2_000_000)fail('REQUIREMENT_OFFICE_LIMIT');
    return {kind:segment.kind,location:segment.location,text:segment.text};
  }).filter(Boolean);
  const segments=groupWordRows(cells).map((segment,index)=>({segment_id:`segment-${index+1}`,...segment,quote_sha256:sha256(segment.text)}));
  if(!segments.length)fail('REQUIREMENT_OFFICE_EMPTY');
  if(!['wps','microsoft-word'].includes(result.provider))fail('REQUIREMENT_OFFICE_OPEN_FAILED');
  return {file_name:input.fileName,extension:'.docx',sha256:sha256(input.body),bytes:input.body.length,
    read_status:'PARTIAL',reading_method:'local-office',
    sections:{body:'READ',tables:'READ',images:'UNANALYZED'},segments,embedded_images:[],
    issues:[{code:'OFFICE_TEXT_ONLY_OTHER_OBJECTS_NOT_READ',severity:'COVERAGE_GAP'},
      {code:'IMAGES_NOT_EXTRACTED',severity:'COVERAGE_GAP'}],
    reading:{method:'local-office',provider:result.provider,standard_parser:standardParser,original_preserved:true,visual_review:'NOT_RUN',
      limitations:['图片、页眉页脚、批注、修订和嵌入对象尚未读取；正文与表格已提取。']}};
}

export async function importNativeOfficeDocument({originalPath,provider='auto',signal,reader=readWordDocument}={}) {
  if(typeof originalPath!=='string' || !/^[a-z]:[\\/][^\r\n\0]*\.docx$/i.test(originalPath) || originalPath.length>2000)fail('REQUIREMENT_OFFICE_PATH_INVALID');
  const result=await reader({originalPath,provider,signal});
  const input={kind:'PRD',fileName:result.file_name,body:result.original_body};
  if(typeof input.fileName!=='string' || path.basename(input.fileName)!==input.fileName || path.extname(input.fileName).toLowerCase()!=='.docx' || !Buffer.isBuffer(input.body) || !input.body.length || input.body.length>10*1024*1024)fail('REQUIREMENT_OFFICE_OPEN_FAILED');
  return {fileName:input.fileName,body:input.body,inspected:normalizeOfficeResult(input,result,{standardParser:'not_used'})};
}
