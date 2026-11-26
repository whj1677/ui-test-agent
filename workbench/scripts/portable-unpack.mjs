// Offline extractor for the fixed application package shipped beside it.
import fs from 'node:fs/promises';
import {createReadStream,createWriteStream} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import unzipper from 'unzipper';
import {verifyPortableArchive} from './verify-portable-archive.mjs';

const exec=promisify(execFile), MANIFEST='portable-manifest.json';
const MAX_ENTRIES=100000, MAX_ENTRY=2**31, MAX_TOTAL=4*1024**3, MAX_RATIO=200;
const code=message=>{throw Error(message);};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digestFile=async file=>{const h=createHash('sha256');for await(const chunk of createReadStream(file))h.update(chunk);return h.digest('hex');};

// Windows aliases (including case, reserved device names and trailing dots)
// must be rejected before creating even the first output file.
export function validateExtractionEntries(entries) {
  if(!entries.length||entries.length>MAX_ENTRIES)code('UNPACK_ENTRY_LIMIT');
  const files=new Set(),dirs=new Map();let total=0;
  for(const entry of entries) {
    const name=entry.path;
    if(typeof name!=='string'||!name||name.length>32000||name.startsWith('/')||/[\\:\x00-\x1f<>"|?*]/.test(name)||entry.type!=='File'||((entry.externalFileAttributes>>>16)&0xf000)===0xa000)code('UNPACK_UNSAFE_PATH');
    const parts=name.split('/');
    for(const part of parts)if(!part||part==='.'||part==='..'||/[. ]$/.test(part)||/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/i.test(part))code('UNPACK_UNSAFE_PATH');
    const key=parts.map(p=>p.normalize('NFC').toLowerCase()).join('/');
    if(files.has(key)||dirs.has(key))code('UNPACK_DUPLICATE_PATH');
    for(let i=1;i<parts.length;i++) {const spelling=parts.slice(0,i).join('/'),dir=spelling.normalize('NFC').toLowerCase();if(files.has(dir)||(dirs.has(dir)&&dirs.get(dir)!==spelling))code('UNPACK_DUPLICATE_PATH');dirs.set(dir,spelling);}
    files.add(key);
    const u=entry.uncompressedSize,c=entry.compressedSize;
    if(!Number.isSafeInteger(u)||!Number.isSafeInteger(c)||u<0||c<0||u>MAX_ENTRY||(u>0&&(c===0||u>c*MAX_RATIO)))code('UNPACK_SIZE_LIMIT');
    total+=u;if(total>MAX_TOTAL)code('UNPACK_SIZE_LIMIT');
  }
  return {files:files.size,bytes:total};
}

export function trackedExecFile(file,args,options,control) {
  if(control.current)code('UNPACK_CHILD_ALREADY_RUNNING');
  const running=exec(file,args,options),owned={child:running.child,closed:running.then(()=>{},()=>{})};
  control.current=owned;
  return running.finally(()=>{if(control.current===owned)control.current=null;});
}

export async function stopOwnedChild(control) {
  const owned=control.current;if(!owned)return false;
  try{owned.child.kill();}catch{code('UNPACK_CHILD_STOP_FAILED');}
  await owned.closed;
  return true;
}

async function verifyExtracted(destination,control) {
  const executable=path.join(destination,'runtime/node/node.exe');
  const verifier=path.join(destination,'workbench/scripts/verify-portable.mjs');
  const result=await trackedExecFile(executable,[verifier,destination],{windowsHide:true,timeout:20*60*1000,maxBuffer:1024*1024},control);
  let receipt;try{receipt=JSON.parse(result.stdout);}catch{code('UNPACK_FINAL_VERIFIER_INVALID');}
  if(receipt.status!=='PORTABLE_BYTES_VERIFIED_NOT_PRODUCT_ACCEPTANCE')code('UNPACK_FINAL_VERIFIER_INVALID');
  return receipt;
}

export async function extractFixedPayload({archive,destination,expectedArchiveSha256,expectedManifestSha256,verifyExtractedImpl=verifyExtracted,control={},progress=()=>{}}) {
  if(!/^[a-f0-9]{64}$/.test(expectedArchiveSha256||'')||!/^[a-f0-9]{64}$/.test(expectedManifestSha256||''))code('UNPACK_CONFIG_INVALID');
  archive=path.resolve(archive);destination=path.resolve(destination);
  if(await fs.lstat(destination).then(()=>true,e=>e.code==='ENOENT'?false:Promise.reject(e)))code('UNPACK_DESTINATION_EXISTS');
  progress('正在检查程序压缩包，请稍候…');
  if(await digestFile(archive)!==expectedArchiveSha256)code('UNPACK_ARCHIVE_CHANGED');
  const directory=await unzipper.Open.file(archive);
  validateExtractionEntries(directory.files);
  const receipt=await verifyPortableArchive(archive,{expectedManifestSha256});
  const entries=new Map(directory.files.map(e=>[e.path,e]));
  const manifestBytes=await entries.get(MANIFEST).buffer();
  if(hash(manifestBytes)!==expectedManifestSha256)code('UNPACK_MANIFEST_CHANGED');
  const manifest=JSON.parse(manifestBytes.toString('utf8'));
  const records=new Map(manifest.files.map(item=>[item.path,item]));
  records.set(MANIFEST,{path:MANIFEST,bytes:manifestBytes.length,sha256:expectedManifestSha256});
  if(entries.size!==records.size)code('UNPACK_FILE_SET_INVALID');
  for(const name of ['runtime/node/node.exe','workbench/scripts/verify-portable.mjs'])if(!records.has(name))code('UNPACK_BOOTSTRAP_MISSING');
  // New directory only; never remove or overwrite an existing user directory.
  await fs.mkdir(destination);
  progress(`开始解压 ${entries.size} 个文件；请保持窗口打开。`);
  let done=0;
  for(const entry of directory.files) {
    const item=records.get(entry.path);if(!item||entry.uncompressedSize!==item.bytes)code('UNPACK_FILE_SET_INVALID');
    const parts=entry.path.split('/'), name=parts.pop();let parent=destination;
    for(const part of parts) {
      parent=path.join(parent,part);
      try{await fs.mkdir(parent);}catch(e){if(e.code!=='EEXIST')throw e;}
      const state=await fs.lstat(parent);if(!state.isDirectory()||state.isSymbolicLink())code('UNPACK_UNSAFE_PATH');
    }
    const out=path.join(parent,name),digest=createHash('sha256');let count=0;
    const inspect=new Transform({transform(chunk,_encoding,callback){count+=chunk.length;if(count>item.bytes)return callback(Error('UNPACK_SIZE_LIMIT'));digest.update(chunk);callback(null,chunk);}});
    await pipeline(entry.stream(),inspect,createWriteStream(out,{flags:'wx',mode:0o600}));
    if(count!==item.bytes||digest.digest('hex')!==item.sha256)code('UNPACK_FILE_CHANGED');
    done++;if(done%1000===0)progress(`正在解压：${done}/${entries.size} 个文件。`);
  }
  progress('正在用包内 Node 核对全部解压文件，请稍候…');
  // Check the actual on-disk executable and verifier as seen by the current
  // Node before trusting either of them to perform the final full check.
  for(const name of ['runtime/node/node.exe','workbench/scripts/verify-portable.mjs']) {
    const file=path.join(destination,...name.split('/')),stat=await fs.lstat(file),item=records.get(name);
    if(!stat.isFile()||stat.isSymbolicLink())code('UNPACK_BOOTSTRAP_CHANGED');
    const bytes=await fs.readFile(file);
    if(bytes.length!==item.bytes||hash(bytes)!==item.sha256)code('UNPACK_BOOTSTRAP_CHANGED');
  }
  const final=await verifyExtractedImpl(destination,control);
  if(final.files!==receipt.files)code('UNPACK_FINAL_VERIFIER_INVALID');
  progress('解压和完整性校验完成。请进入“测试工作台 程序”，双击“安装.cmd”。');
  return {status:'EXTRACTED_BYTES_VERIFIED_NOT_PRODUCT_ACCEPTANCE',files:final.files};
}

export function startProgressWatchdog({timeoutMs=30*60*1000,heartbeatMs=15000,emit=console.log,onTimeout}={}) {
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0||!Number.isFinite(heartbeatMs)||heartbeatMs<=0||typeof onTimeout!=='function')code('UNPACK_WATCHDOG_INVALID');
  let stage='准备';
  const timer=setTimeout(()=>onTimeout(stage),timeoutMs);
  const waiting=setInterval(()=>emit(`仍在进行：${stage}，请保持窗口打开。`),heartbeatMs);
  return {update(value){stage=value;emit(value);},stop(){clearTimeout(timer);clearInterval(waiting);}};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const toolRoot=path.dirname(fileURLToPath(import.meta.url)),outer=path.dirname(toolRoot);
  const control={};let stage='准备',timedOut=false;
  const watchdog=startProgressWatchdog({onTimeout:async current=>{
    timedOut=true;console.error(`解压或校验超时：${current}；未确认成功，已创建的目录会保留，请联系管理员。`);
    let timer;try{
      const confirmed=await Promise.race([stopOwnedChild(control).then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),10000);})]);
      if(!confirmed)console.error('未能确认本次校验子进程已结束，请联系管理员检查。');
    }catch{console.error('无法结束本次校验子进程，请联系管理员检查。');}finally{clearTimeout(timer);process.exit(1);}
  }});
  (async()=>{
    if(process.argv.length!==2)code('UNPACK_ARGUMENTS_UNSUPPORTED');
    const config=JSON.parse(await fs.readFile(path.join(toolRoot,'config.json'),'utf8'));
    await extractFixedPayload({archive:path.join(outer,'程序包.zip'),destination:path.join(outer,'测试工作台 程序'),expectedArchiveSha256:config.archive_sha256,expectedManifestSha256:config.manifest_sha256,control,progress:line=>{stage=line;watchdog.update(line);}});
  })().catch(error=>{if(timedOut)return;const name=/^[A-Z][A-Z0-9_]+/.exec(error?.message||'')?.[0]||'UNPACK_FAILED';console.error(`${name}：${stage} 未完成，现有文件未覆盖；若已创建程序目录，原样保留。请联系管理员检查。`);process.exitCode=1;}).finally(()=>{if(!timedOut)watchdog.stop();});
}
