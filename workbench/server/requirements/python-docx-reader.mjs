import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inspectDocument} from './documents.mjs';

const appRoot=fileURLToPath(new URL('../../../',import.meta.url));
const worker=fileURLToPath(new URL('./python-docx-reader.py',import.meta.url));
const MAX_BYTES=10*1024*1024;
const MAX_OUTPUT=32*1024*1024;
const fail=code=>{throw Error(code);};
const safeEnv=environment=>Object.fromEntries(['SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','PATH'].filter(k=>environment[k]).map(k=>[k,environment[k]]));

// A portable installation never silently executes a Python found on PATH.
export async function resolveDocxPython({root=appRoot,environment=process.env,platform=process.platform}={}) {
  const bundled=path.join(root,'runtime','python',platform==='win32'?'python.exe':'python3');
  const isFile=async p=>Boolean(await fs.stat(p).then(s=>s.isFile()).catch(()=>false));
  if (await isFile(bundled)) return bundled;
  if (await isFile(path.join(root,'portable-manifest.json'))) fail('REQUIREMENT_PYTHON_RUNTIME_MISSING');
  const configured=environment.UI_TEST_AGENT_PYTHON;
  if (typeof configured==='string' && path.isAbsolute(configured) && await isFile(configured)) return configured;
  fail('REQUIREMENT_PYTHON_RUNTIME_MISSING');
}

export async function readPythonDocxSegments(body,{signal,environment=process.env,timeoutMs=30000,pythonPath,spawnImpl=spawn}={}) {
  if (!Buffer.isBuffer(body)||!body.length||body.length>MAX_BYTES) fail('REQUIREMENT_SOURCE_SIZE_INVALID');
  if (signal?.aborted) fail('REQUIREMENT_PYTHON_READ_CANCELLED');
  const executable=pythonPath||await resolveDocxPython({environment});
  return new Promise((resolve,reject)=>{
    let child,stopCode,settled=false,total=0;const chunks=[];
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value);};
    const stop=code=>{if(stopCode)return;stopCode=code;if(child)child.kill();else finish(Error(code));};
    const abort=()=>stop('REQUIREMENT_PYTHON_READ_CANCELLED');
    const timer=setTimeout(()=>stop('REQUIREMENT_PYTHON_READ_TIMEOUT'),timeoutMs);
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted){abort();return;}
    try {child=spawnImpl(executable,['-I','-B',worker],{windowsHide:true,stdio:['pipe','pipe','ignore'],env:safeEnv(environment)});}
    catch {finish(Error('REQUIREMENT_PYTHON_RUNTIME_MISSING'));return;}
    child.on('error',()=>{if(!stopCode)finish(Error('REQUIREMENT_PYTHON_RUNTIME_MISSING'));});
    child.stdout.on('data',chunk=>{total+=chunk.length;if(total>MAX_OUTPUT)return stop('REQUIREMENT_PYTHON_OUTPUT_LIMIT');chunks.push(chunk);});
    child.stdin.on('error',()=>{});
    child.on('close',code=>{
      if(settled)return;
      if(stopCode)return finish(Error(stopCode));
      if(code!==0)return finish(Error('REQUIREMENT_PYTHON_READ_FAILED'));
      let result;try{result=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return finish(Error('REQUIREMENT_PYTHON_READ_FAILED'));}
      if(result?.status==='ERROR'&&typeof result.code==='string'&&/^REQUIREMENT_[A-Z0-9_]+$/.test(result.code))return finish(Error(result.code));
      if(result?.status!=='OK'||!Array.isArray(result.segments))return finish(Error('REQUIREMENT_PYTHON_READ_FAILED'));
      finish(null,result.segments);
    });
    child.stdin.end(body);
  });
}

// Python supplies body/table contents. Node independently checks the archive,
// entry integrity, image references, relationships and media metadata.
export async function inspectPythonDocument(input,{signal,reader=readPythonDocxSegments}={}) {
  const kind=input?.kind, fileName=input?.fileName, body=input?.body;
  if (!['PRD','MRD','PROTOCOL'].includes(kind)) fail('REQUIREMENT_SOURCE_KIND_UNSUPPORTED');
  if (!Buffer.isBuffer(body)||!body.length||body.length>MAX_BYTES) fail('REQUIREMENT_SOURCE_SIZE_INVALID');
  if (typeof fileName!=='string'||!fileName||path.basename(fileName)!==fileName||/[\u0000-\u001f]/.test(fileName)) fail('REQUIREMENT_SOURCE_NAME_INVALID');
  if (path.extname(fileName).toLowerCase()!=='.docx') fail('REQUIREMENT_SOURCE_TYPE_UNSUPPORTED');
  const segments=await reader(body,{signal});
  const locationOk=location=>location && typeof location==='object' && !Array.isArray(location) &&
    ((Object.keys(location).length===1 && Number.isSafeInteger(location.paragraph) && location.paragraph>=1) ||
     (Object.keys(location).length===3 && ['table','row','cell'].every(k=>Number.isSafeInteger(location[k])&&location[k]>=0)));
  if (!Array.isArray(segments) || segments.some(segment=>
    !segment || typeof segment!=='object' || Object.keys(segment).length!==3 || !['paragraph','table_cell'].includes(segment.kind) ||
    typeof segment.text!=='string' || !segment.text || !locationOk(segment.location) ||
    (segment.kind==='paragraph')!==Object.hasOwn(segment.location,'paragraph'))) {
    fail('REQUIREMENT_PYTHON_READ_FAILED');
  }
  return {...inspectDocument(input,{docxParsed:{segments}}),reading_method:'python-docx'};
}
