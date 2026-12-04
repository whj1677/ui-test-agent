import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';

if (process.platform !== 'win32') throw Error('OWNED_PROCESS_BUILD_WINDOWS_REQUIRED');
const base = fileURLToPath(new URL('../server/windows/owned-process', import.meta.url));
const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
await promisify(execFile)(compiler, ['/nologo', '/codepage:65001', '/target:exe', '/platform:x64', '/optimize+',
  '/reference:System.Web.Extensions.dll', `/out:${base}.exe`, `${base}.cs`], {windowsHide:true, timeout:30000});
const hash = body => createHash('sha256').update(body).digest('hex');
const binary = await fs.readFile(base + '.exe');
const build = {schema:'workbench/owned-process-build-v1', framework:'.NET Framework 4.8 (existing package prerequisite)',
  source_sha256:hash(await fs.readFile(base + '.cs')), bytes:binary.length, sha256:hash(binary), target:'exe', platform:'win32-x64'};
await fs.writeFile(base + '.build.json', JSON.stringify(build, null, 2) + '\n');
console.log(JSON.stringify({status:'OWNED_PROCESS_BUILT', ...build}));
