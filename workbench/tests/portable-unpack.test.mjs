import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {extractFixedPayload,validateExtractionEntries,trackedExecFile,stopOwnedChild,startProgressWatchdog} from '../scripts/portable-unpack.mjs';
import {verifyPortable} from '../scripts/verify-portable.mjs';

const exec=promisify(execFile),sha=b=>createHash('sha256').update(b).digest('hex');
const repositoryRoot=fileURLToPath(new URL('../../',import.meta.url));
const builder=fileURLToPath(new URL('../scripts/build-portable-unpacker.py',import.meta.url));
const required=['runtime/node/node.exe','runtime/node/LICENSE','workbench/server/index.mjs','workbench/server/licensing/deployment-policy.mjs','runtime/python/python.exe','runtime/python/python314.dll','runtime/python/python3.dll','runtime/python/python314.zip','runtime/python/python314._pth','runtime/python/LICENSE.txt','runtime/python/pyexpat.pyd','runtime/python/_elementtree.pyd','runtime/python/vcruntime140.dll','runtime/python/vcruntime140_1.dll','workbench/server/requirements/python-docx-reader.py','workbench/server/requirements/python-docx-reader.mjs','workbench/scripts/verify-portable.mjs'];
required.push('runtime/python/wheels/openpyxl-3.1.5-py2.py3-none-any.whl','runtime/python/wheels/et_xmlfile-2.0.0-py3-none-any.whl','runtime/python/wheels/defusedxml-0.7.1-py2.py3-none-any.whl','workbench/server/requirements/python-xlsx-reader.py','workbench/server/requirements/python-xlsx-reader.mjs');
required.push('workbench/server/requirements/local-python-reader.mjs','workbench/server/requirements/local-python-reader.exe','workbench/server/requirements/local-python-reader.build.json','workbench/server/requirements/python-local-snapshot.py','workbench/server/workbench-window.mjs','workbench/web-v2/premium-workbench.css','workbench/web-v2/local-document.js');
// Preserve test-owned evidence; never recursively delete directories here.
async function temporary(fn){const root=await fs.mkdtemp(path.join(os.tmpdir(),'unpack-test-'));return fn(root);}
async function fixture(root){
 const contents=Object.fromEntries(required.map(name=>[name,'合成 fixture '+name]));
 const files=Object.entries(contents).map(([name,value])=>({path:name,bytes:Buffer.byteLength(value),sha256:sha(Buffer.from(value))}));
 const manifest=JSON.stringify({schema:'workbench/portable-package-v1',platform:'win32-x64',files});
 const source=path.join(root,'input.json'),archive=path.join(root,'固定程序.zip');
 await fs.writeFile(source,JSON.stringify({contents,manifest}));
 const script="import sys,json,zipfile;v=json.load(open(sys.argv[1],encoding='utf-8'));z=zipfile.ZipFile(sys.argv[2],'w',compression=zipfile.ZIP_DEFLATED);[z.writestr(k,x.encode('utf-8')) for k,x in v['contents'].items()];z.writestr('portable-manifest.json',v['manifest'].encode('utf-8'));z.close()";
 await exec('python',['-X','utf8','-B','-c',script,source,archive],{cwd:repositoryRoot,timeout:15000,windowsHide:true});
 return {archive,expectedArchiveSha256:sha(await fs.readFile(archive)),expectedManifestSha256:sha(Buffer.from(manifest))};
}
const entry=(name,extra={})=>({path:name,type:'File',externalFileAttributes:0,uncompressedSize:8,compressedSize:8,...extra});

test('watchdog shows a stalled stage and terminates with a timeout',async()=>{
 const module=new URL('../scripts/portable-unpack.mjs',import.meta.url).href;
 const program=`import {startProgressWatchdog} from ${JSON.stringify(module)};const w=startProgressWatchdog({timeoutMs:160,heartbeatMs:25,onTimeout:stage=>{console.error('超时：'+stage);process.exit(23)}});w.update('合成核验阶段');`;
 await assert.rejects(exec(process.execPath,['--input-type=module','-e',program],{timeout:5000,windowsHide:true}),error=>{
  assert.equal(error.code,23);assert.match(error.stdout,/仍在进行：合成核验阶段/);assert.match(error.stderr,/超时：合成核验阶段/);return true;
 });
});

test('stopping a stalled owned verifier waits for its exit and leaves a sibling running',async()=>{
 const first={},second={};
 const run=control=>trackedExecFile(process.execPath,['-e','setInterval(()=>{},1000)'],{timeout:10000,windowsHide:true},control);
 const a=run(first),aFailed=assert.rejects(a),b=run(second),bFailed=assert.rejects(b);
 const child=first.current.child,sibling=second.current.child;
 await Promise.all([once(child,'spawn'),once(sibling,'spawn')]);
 let watchdog;
 try{
  const result=await new Promise((resolve,reject)=>{
   watchdog=startProgressWatchdog({timeoutMs:160,heartbeatMs:25,emit:()=>{},onTimeout:async()=>{try{resolve(await stopOwnedChild(first));}catch(error){reject(error);}}});
   watchdog.update('合成最终校验');
  });
  assert.equal(result,true);await aFailed;
  assert.ok(child.exitCode!==null||child.signalCode!==null);
  assert.equal(sibling.exitCode,null);assert.equal(sibling.signalCode,null);
 }finally{watchdog?.stop();await stopOwnedChild(second);await bFailed;}
});

test('Windows unsafe names, aliases, symlinks and compression bombs are rejected',()=>{
 for(const entries of [
  [entry('../escape')],[entry('/absolute')],[entry('C:/escape')],[entry('a:stream')],
  [entry('CON.txt')],[entry('aux/a')],[entry('COM¹.txt')],[entry('CONIN$')],[entry('bad./x')],[entry('bad /x')],[entry('x\\y')],
  [entry('foo/A'),entry('FOO/b')],[entry('same'),entry('SAME')],[entry('file'),entry('file/child')],
  [entry('link',{externalFileAttributes:0xa0000000})],
  [entry('bomb',{uncompressedSize:100000,compressedSize:1})],
  [entry('zero',{uncompressedSize:1,compressedSize:0})],
 ]) assert.throws(()=>validateExtractionEntries(entries),/UNPACK_(?:UNSAFE_PATH|DUPLICATE_PATH|SIZE_LIMIT)/);
 assert.equal(validateExtractionEntries([entry('中文 空格/file.txt')]).files,1);
});

test('builder rejects unsafe names and compression bombs before creating an outer ZIP',()=>temporary(async root=>{
 const script="import sys,zipfile;z=zipfile.ZipFile(sys.argv[1],'w',compression=zipfile.ZIP_DEFLATED);z.writestr('../escaped' if sys.argv[2]=='path' else 'bomb',b'x'*100000);z.close()";
 for(const mode of ['path','bomb']) {
  const archive=path.join(root,mode+'.zip'),output=path.join(root,mode+'-outer.zip');
  await exec('python',['-B','-c',script,archive,mode],{cwd:repositoryRoot,timeout:10000,windowsHide:true});
  await assert.rejects(exec('python',['-B',builder,'--payload',archive,'--output',output,'--node',process.execPath],{cwd:repositoryRoot,timeout:15000,windowsHide:true}),error=>error.code===1&&error.stderr.includes('UNPACK_BUILD_UNSAFE_ARCHIVE'));
  await assert.rejects(fs.stat(output),error=>error.code==='ENOENT');
 }
}));

test('trusted synthetic archive extracts in a Chinese path and runs the full verifier',()=>temporary(async root=>{
 const input=await fixture(root),destination=path.join(root,'中文 空格程序'),updates=[];
 const result=await extractFixedPayload({...input,destination,verifyExtractedImpl:verifyPortable,progress:v=>updates.push(v)});
 assert.equal(result.status,'EXTRACTED_BYTES_VERIFIED_NOT_PRODUCT_ACCEPTANCE');assert.equal(result.files,required.length);
 assert.ok(updates.some(v=>v.includes('检查程序')));assert.ok(updates.some(v=>v.includes('核对全部')));assert.ok(updates.some(v=>v.includes('校验完成')));
 assert.equal(await fs.readFile(path.join(destination,'runtime/node/LICENSE'),'utf8'),'合成 fixture runtime/node/LICENSE');
}));

test('existing destination and altered archive stop before writing',()=>temporary(async root=>{
 const input=await fixture(root),destination=path.join(root,'已有 目录');await fs.mkdir(destination);await fs.writeFile(path.join(destination,'keep'),'keep');
 await assert.rejects(extractFixedPayload({...input,destination}),/UNPACK_DESTINATION_EXISTS/);
 assert.equal(await fs.readFile(path.join(destination,'keep'),'utf8'),'keep');
 const fresh=path.join(root,'新目录');await fs.appendFile(input.archive,'tamper');
 await assert.rejects(extractFixedPayload({...input,destination:fresh}),/UNPACK_ARCHIVE_CHANGED/);
 await assert.rejects(fs.stat(fresh),e=>e.code==='ENOENT');
}));

test('a changed extracted file fails the final check and retains the directory',()=>temporary(async root=>{
 const input=await fixture(root),destination=path.join(root,'结果 目录');
 await assert.rejects(extractFixedPayload({...input,destination,verifyExtractedImpl:async dir=>{await fs.writeFile(path.join(dir,'runtime/node/LICENSE'),'changed');return verifyPortable(dir);}}),/PORTABLE_FILE_CHANGED/);
 assert.equal(await fs.readFile(path.join(destination,'runtime/node/LICENSE'),'utf8'),'changed');
}));

test('changed on-disk verifier or Node is rejected before either can execute',()=>temporary(async root=>{
 const input=await fixture(root);
 for(const [i,name] of ['runtime/node/node.exe','workbench/scripts/verify-portable.mjs'].entries()) {
  const destination=path.join(root,'bootstrap-'+i);let invoked=false;
  await assert.rejects(extractFixedPayload({...input,destination,progress:line=>{if(line.startsWith('正在用包内 Node'))writeFileSync(path.join(destination,...name.split('/')),'tampered');},verifyExtractedImpl:async()=>{invoked=true;return {files:required.length};}}),/UNPACK_BOOTSTRAP_CHANGED/);
  assert.equal(invoked,false);
 }
}));
