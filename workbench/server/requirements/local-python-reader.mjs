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
const codes=new Set(['REQUIREMENT_LOCAL_PATH_INVALID','REQUIREMENT_SOURCE_TYPE_UNSUPPORTED','REQUIREMENT_SOURCE_SIZE_INVALID','REQUIREMENT_LOCAL_PICK_CANCELLED','REQUIREMENT_LOCAL_PERMISSION_DENIED','REQUIREMENT_LOCAL_PYTHON_READ_FAILED','REQUIREMENT_LOCAL_PYTHON_TIMEOUT','REQUIREMENT_LOCAL_SELECTION_TIMEOUT','REQUIREMENT_LOCAL_STOP_UNCONFIRMED','REQUIREMENT_LOCAL_SOURCE_CHANGED','REQUIREMENT_LOCAL_SNAPSHOT_INVALID','REQUIREMENT_LOCAL_OUTPUT_LIMIT','REQUIREMENT_LOCAL_PROCESS_OWNERSHIP_FAILED','REQUIREMENT_LOCAL_LAUNCHER_MISSING']);
let occupancy = null;
export function readerOwnerFor(projectId) {
  if (!occupancy) return 'FREE';
  if (occupancy.owner === 'CASE_IMPORT') return 'CASE_IMPORT';
  return occupancy.projectId === projectId ? 'THIS_PROJECT' : 'OTHER_PROJECT';
}
export function acquireReader({ owner = 'REQUIREMENTS', projectId, readId, epoch }) {
  if (occupancy) {
    const reader_owner = readerOwnerFor(projectId);
    throw Object.assign(Error('REQUIREMENT_LOCAL_READER_BUSY'), { reader_owner,
      ...(reader_owner === 'THIS_PROJECT' && occupancy.readId ? { read_id: occupancy.readId } : {}) });
  }
  const done = Promise.withResolvers(), settled = Promise.withResolvers();
  occupancy = { owner, projectId, readId, epoch, controller: new AbortController(), phase: 'WAITING_SELECTION',
    reaping: false, donePromise: done.promise, release: done.resolve, settledPromise: settled.promise, settle: settled.resolve };
  return occupancy;
}
export function releaseReader(lease, result) {
  if (occupancy !== lease) throw Error('REQUIREMENT_LOCAL_READ_CONFLICT');
  occupancy = null;
  lease.release(result);
}
export function readerFor(projectId, readId) {
  return occupancy && occupancy.projectId === projectId && occupancy.readId === readId ? occupancy : null;
}
export async function cancelReader(lease, { stopTimeoutMs = lease.stopTimeoutMs ?? 3000 } = {}) {
  lease.stopTimeoutMs = stopTimeoutMs;
  if (!lease.reaping) lease.phase = 'CANCELLING';
  lease.controller.abort();
  const timer = setTimeout(() => lease.settle(lease.helperClosed ? { finishing: true } : { stop_unconfirmed: true }), stopTimeoutMs);
  try { return await Promise.race([lease.donePromise, lease.settledPromise]); }
  finally { clearTimeout(timer); }
}

function safeEnvironment(environment) {
  const names=['SystemRoot','WINDIR','COMSPEC','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','CommonProgramW6432','ALLUSERSPROFILE','USERNAME','USERDOMAIN','USERDNSDOMAIN','SYSTEMDRIVE','SESSIONNAME','LOGONSERVER','HOMEDRIVE','HOMEPATH'];
  const entries=Object.entries(environment), result={};
  for(const name of names) {
    const matches=entries.filter(([key])=>key.toUpperCase()===name.toUpperCase());
    if(matches.length)result[name]=name==='PATH'?matches.map(([,value])=>value).filter(Boolean).join(path.delimiter):(matches.find(([key])=>key===name)||matches[0])[1];
  }
  return result;
}
function traceRow(line) {
  let row;
  try { row = JSON.parse(line); } catch (error) { if (error instanceof SyntaxError) return []; throw error; }
  if(row?.schema!=='workbench/local-python-diagnostic-v1'||!/^[A-Z_]{1,60}$/.test(row.phase)||!Number.isSafeInteger(row.elapsed_ms)||row.elapsed_ms<0)return [];
  const details={};
  for(const [key,value] of Object.entries(row.details||{})) {
    if(['bytes','original_bytes','readable_bytes','stdout_bytes','stderr_bytes','timeout_ms','hresult'].includes(key)&&Number.isSafeInteger(value))details[key]=value;
    if(['native_picker','original_preserved'].includes(key)&&typeof value==='boolean')details[key]=value;
    if(['sha256'].includes(key)&&typeof value==='string'&&/^[a-f0-9]{64}$/.test(value))details[key]=value;
    if(key==='extension'&&['.docx','.xlsx'].includes(value))details[key]=value;
    if(['code','failed_phase','error_type'].includes(key)&&typeof value==='string'&&/^[A-Za-z0-9_]{1,100}$/.test(value))details[key]=value;
  }
  return [{phase:row.phase,elapsed_ms:row.elapsed_ms,...details}];
}

function traceReader(file) {
  let offset = 0, partial = Buffer.alloc(0);
  return async () => {
    let handle;
    try {
      if (!(await fs.lstat(file)).isFile()) fail('REQUIREMENT_LOCAL_TRACE_FAILED');
      handle = await fs.open(file, 'r');
    }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    try {
      const size = (await handle.stat()).size;
      const rows = [];
      while (offset < size) {
        const chunk = Buffer.allocUnsafe(Math.min(size - offset, 64 * 1024));
        const {bytesRead} = await handle.read(chunk, 0, chunk.length, offset);
        if (!bytesRead) break;
        offset += bytesRead;
        const data = Buffer.concat([partial, chunk.subarray(0, bytesRead)]);
        let start = 0, end;
        while ((end = data.indexOf(10, start)) !== -1) {
          rows.push(...traceRow(data.toString('utf8', start, end)));
          start = end + 1;
        }
        partial = data.subarray(start);
      }
      return rows;
    } finally { await handle.close(); }
  };
}

// The close event confirms that the helper and its redirected streams are gone.
async function runHelper(mode, request, {env, signal, lease, timeoutMs, onTick, spawnImpl = spawn}) {
  if (signal?.aborted) fail('REQUIREMENT_LOCAL_PICK_CANCELLED');
  const child = spawnImpl(helper, [mode], {windowsHide: !(mode === 'read' && request.originalPath === undefined),
    stdio: ['pipe','pipe','pipe'], env});
  lease.helperClosed = false;
  lease.exitPromise = new Promise(resolve => child.once('close', code => {
    lease.helperClosed = true;
    resolve(code);
  }));
  const unconfirmed = Promise.withResolvers();
  let stopCode, stopTimer, ticking, bytes = 0, stderrBytes = 0;
  const chunks = [];
  function stop(code) {
    if (stopCode || lease.helperClosed) return;
    stopCode = code;
    child.kill();
    stopTimer = setTimeout(() => {
      lease.reaping = true;
      lease.stopCode = code;
      lease.retryStop = () => child.kill();
      lease.settle({ stop_unconfirmed: true });
      unconfirmed.reject(Error('REQUIREMENT_LOCAL_STOP_UNCONFIRMED'));
    }, lease.stopTimeoutMs);
  }
  const abort = () => stop('REQUIREMENT_LOCAL_PICK_CANCELLED');
  signal?.addEventListener('abort', abort, {once:true});
  const timer = timeoutMs && setTimeout(() => stop('REQUIREMENT_LOCAL_PYTHON_TIMEOUT'), timeoutMs);
  const poll = onTick && setInterval(() => {
    if (!ticking && !stopCode) ticking = onTick(stop).catch(() => stop('REQUIREMENT_LOCAL_TRACE_FAILED'))
      .finally(() => { ticking = null; });
  }, 100);
  child.on('error', () => stop('REQUIREMENT_LOCAL_PYTHON_READ_FAILED'));
  child.stdout.on('data', chunk => {
    bytes += chunk.length;
    if (bytes > MAX_OUTPUT) stop('REQUIREMENT_LOCAL_OUTPUT_LIMIT');
    else chunks.push(chunk);
  });
  child.stderr.on('data', chunk => {
    stderrBytes += chunk.length;
    if (stderrBytes > 65536) stop('REQUIREMENT_LOCAL_OUTPUT_LIMIT');
  });
  child.stdin.on('error', () => {}); // Early child exit can close the request pipe.
  child.stdin.end(JSON.stringify(request));
  try {
    const code = await Promise.race([lease.exitPromise, unconfirmed.promise]);
    clearInterval(poll);
    clearTimeout(stopTimer);
    await ticking;
    if (stopCode) fail(stopCode);
    if (code !== 0) fail('REQUIREMENT_LOCAL_PYTHON_READ_FAILED');
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    clearInterval(poll);
    clearTimeout(timer);
    clearTimeout(stopTimer);
    signal?.removeEventListener('abort', abort);
  }
}

async function reapReader(lease, directory) {
  const retry = setInterval(lease.retryStop, 500);
  let result;
  try {
    await lease.exitPromise;
    clearInterval(retry);
    try { await fs.rm(directory, {recursive:true, force:true, maxRetries:3}); }
    finally {
      await lease.handoff;
      result = await lease.onReapComplete?.();
    }
  } finally {
    releaseReader(lease, result);
  }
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
export async function readLocalPythonDocument({lease,originalPath,signal,onTrace,extensions=['.docx','.xlsx'],environment=process.env,platform=process.platform,readTimeoutMs=30_000,selectionTimeoutMs=300_000,stopTimeoutMs=3000,spawnImpl=spawn}={}) {
  if(platform!=='win32')fail('REQUIREMENT_LOCAL_WINDOWS_REQUIRED');
  if(signal?.aborted)fail('REQUIREMENT_LOCAL_PICK_CANCELLED');
  if(!Array.isArray(extensions)||!extensions.length||extensions.some(extension=>!['.docx','.xlsx'].includes(extension)))fail('REQUIREMENT_SOURCE_TYPE_UNSUPPORTED');
  if(originalPath!==undefined&&(typeof originalPath!=='string'||!/^[a-z]:[\\/]/i.test(originalPath)||!path.isAbsolute(originalPath)||/[\u0000-\u001f]/.test(originalPath)))fail('REQUIREMENT_LOCAL_PATH_INVALID');
  if(!Number.isSafeInteger(readTimeoutMs)||readTimeoutMs<100||readTimeoutMs>30000)fail('REQUIREMENT_LOCAL_CONFIG_INVALID');
  if (lease && lease !== occupancy) fail('REQUIREMENT_LOCAL_READ_CONFLICT');
  const ownLease = lease ? null : acquireReader({ owner: 'REQUIREMENTS' });
  try {
    const active = lease ?? ownLease;
    if (originalPath !== undefined) active.phase = 'READING';
    active.stopTimeoutMs = stopTimeoutMs;
    return await readSelectedDocument({ lease: active, originalPath, signal: signal ? AbortSignal.any([signal, active.controller.signal]) : active.controller.signal, extensions, environment,
      readTimeoutMs, selectionTimeoutMs, spawnImpl,
      onTrace: row => {
        if (active.phase === 'WAITING_SELECTION') active.phase = 'READING';
        return onTrace?.(row);
      } });
  } finally { if (ownLease && !ownLease.reaping) releaseReader(ownLease); }
}
async function readSelectedDocument({lease,originalPath,signal,onTrace,extensions,environment,readTimeoutMs,selectionTimeoutMs,spawnImpl}) {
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
    const nextRows = traceReader(tracePath);
    let selecting = originalPath === undefined;
    let deadline = Date.now() + (selecting ? selectionTimeoutMs : readTimeoutMs);
    const tick = async stop => {
      let rows;
      do {
        rows = await nextRows();
        for (const row of rows) {
          phase = row.phase;
          if (phase === 'SELECTION_COMPLETE') {
            if (selecting) { selecting = false; deadline = Date.now() + readTimeoutMs; }
            await onTrace?.(row);
          }
          await record('worker.phase', row, phase === 'READ_FAILED' ? 'error' : 'info');
        }
        // More rows can arrive while diagnostics or the workspace write is pending.
      } while (rows.length && Date.now() >= deadline);
      if (Date.now() >= deadline) stop?.(selecting ? 'REQUIREMENT_LOCAL_SELECTION_TIMEOUT' : 'REQUIREMENT_LOCAL_PYTHON_TIMEOUT');
    };
    const result = await runHelper('read', {originalPath,pythonPath,scriptPath:snapshot,tracePath,ownerPath,extensions,readTimeoutMs},
      {env,signal,lease,onTick:tick,spawnImpl});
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
    await record('read.failed',{code,phase,elapsed_ms:Date.now()-started},'error');
    throw Error(code);
  }finally {
    try {
      if (directory && !lease.reaping) {
        const cleanup=await runHelper('cleanup',{ownerPath},{lease,env:safeEnvironment(environment),timeoutMs:6000,spawnImpl});
        if (cleanup.status !== 'OK') fail('REQUIREMENT_LOCAL_CLEANUP_FAILED');
        await record('cleanup.completed',{status:'OK'});
      }
    } finally {
      if (lease.reaping) {
        void reapReader(lease, directory).catch(error => record('cleanup.failed', {code: error.code || 'REQUIREMENT_LOCAL_CLEANUP_FAILED'}, 'error'));
      } else if (directory) await fs.rm(directory,{recursive:true,force:true,maxRetries:3});
      await record('read.finished',{status:outcome,elapsed_ms:Date.now()-started});
    }
  }
}

export const pickLocalDocument=options=>readLocalPythonDocument({...options,originalPath:undefined});
export const readLocalDocument=options=>readLocalPythonDocument(options);
