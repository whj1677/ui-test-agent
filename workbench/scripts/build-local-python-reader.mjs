// Build the small native picker/Python host; it has no Office/WPS dependency.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
if(process.platform!=='win32')throw Error('LOCAL_PYTHON_BUILD_WINDOWS_REQUIRED');
const base=fileURLToPath(new URL('../server/requirements/local-python-reader',import.meta.url));
const compiler=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
await promisify(execFile)(compiler,['/nologo','/codepage:65001','/target:winexe','/platform:x64','/optimize+','/reference:System.Web.Extensions.dll','/reference:System.Windows.Forms.dll',`/out:${base}.exe`,`${base}.cs`],{windowsHide:true,timeout:30000});
const hash=b=>createHash('sha256').update(b).digest('hex');
const binary=await fs.readFile(base+'.exe');
const snapshot=await fs.readFile(new URL('../server/requirements/python-local-snapshot.py',import.meta.url));
const build={schema:'workbench/local-python-reader-build-v1',framework:'.NET Framework 4.8 (existing package prerequisite)',source_sha256:hash(await fs.readFile(base+'.cs')),sha256:hash(binary),bytes:binary.length,snapshot_sha256:hash(snapshot),target:'winexe',platform:'win32-x64'};
await fs.writeFile(base+'.build.json',JSON.stringify(build,null,2)+'\n');
console.log(JSON.stringify({status:'LOCAL_PYTHON_READER_BUILT',...build}));
