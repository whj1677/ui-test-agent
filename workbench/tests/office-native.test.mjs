// Pure native contract tests: never activate Office or start a workbench.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
test('native WPS registration, ownership and security contracts',{skip:process.platform!=='win32'},async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ui-office-contract-'));
  try {
    const compiler=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),exe=path.join(dir,'OfficeNativeTests.exe');
    await run(compiler,['/nologo','/target:exe','/platform:x64','/reference:Microsoft.CSharp.dll','/reference:System.Web.Extensions.dll','/main:OfficeNativeTests',`/out:${exe}`,fileURLToPath(new URL('../server/requirements/office-word-reader.cs',import.meta.url)),fileURLToPath(new URL('./fixtures/OfficeNativeTests.cs',import.meta.url))],{windowsHide:true,timeout:30000});
    const result=await run(exe,[],{windowsHide:true,timeout:15000});assert.match(result.stdout,/# pass 14/);
  } finally {assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('ui-office-contract-'));await fs.rm(dir,{recursive:true,force:true});}
});

test('native metadata sidecar survives failed input validation without content or complete paths',{skip:process.platform!=='win32'},async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ui-office-contract-'));
  try {
    const exe=fileURLToPath(new URL('../server/requirements/office-word-reader.exe',import.meta.url));
    const sidecar=path.join(dir,'diagnostics.ndjson'),owner=path.join(dir,'owner.json');
    const input=path.join(dir,'SENTINEL-private-customer.docx');
    const result=await run(exe,['read','--input',input,'--owner',owner,'--diagnostics',sidecar],{windowsHide:true,timeout:15000});
    const value=JSON.parse(result.stdout.replace(/^\uFEFF/,''));
    assert.equal(value.status,'FAILED');assert.equal(value.phase,'VALIDATE_INPUT');
    assert.match(value.hresult_hex,/^0x[0-9A-F]{8}$/);
    const raw=await fs.readFile(sidecar,'utf8'),rows=raw.trim().split('\n').map(row=>JSON.parse(row));
    assert.ok(rows.some(row=>row.phase==='INSTALLATION_DISCOVERY'&&row.event==='stage.completed'));
    assert.ok(rows.some(row=>row.event==='registration.checked'));
    assert.equal(rows.at(-1).phase,'VALIDATE_INPUT');assert.equal(rows.at(-1).event,'stage.failed');
    assert.ok(rows.every(row=>row.schema==='workbench/office-diagnostic-v1'&&Number.isInteger(row.elapsed_ms)));
    assert.doesNotMatch(raw,/SENTINEL|ui-office-contract-|\\Users\\|\\Program Files\\/);
  } finally {
    assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('ui-office-contract-'));
    await fs.rm(dir,{recursive:true,force:true});
  }
});
