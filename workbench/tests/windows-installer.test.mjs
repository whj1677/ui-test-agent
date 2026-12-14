import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const exec=promisify(execFile);
const script=await fs.readFile(new URL('../../packaging/windows-installer.iss',import.meta.url),'utf8');
test('installer upgrades the previous registered directory without making version directories',()=>{
  assert.match(script,/AppId=\{\{ACB05159-C0F8-4B5B-8E57-6F734FA1A2AC\}/);
  assert.match(script,/UsePreviousAppDir=yes/);assert.match(script,/UsePreviousGroup=yes/);
  assert.doesNotMatch(script,/请选择新的安装位置|所选位置已有测试工作台/);
  assert.match(script,/DefaultDirName=\{localappdata\}\\UITestAgent\s/);
});
test('upgrade closes exact installed resources through Restart Manager and preserves mutable data',()=>{
  assert.doesNotMatch(script,/\[InstallDelete\]|\[UninstallDelete\]|taskkill|Stop-Process/i);
  assert.match(script,/CloseApplications=force/);assert.match(script,/CloseApplicationsFilter=\*\.exe,\*\.dll/);assert.match(script,/RestartApplications=no/);
  const prepare=script.slice(script.indexOf('function PrepareToInstall'),script.indexOf('function InitializeUninstall'));
  assert.doesNotMatch(prepare,/工作台仍在运行|127\.0\.0\.1:4322/);assert.match(script,/Flags: ignoreversion recursesubdirs createallsubdirs/);
});
test('silent installer does not launch a second workbench during verification',()=>{
  const section=script.slice(script.indexOf('[Run]'),script.indexOf('[Code]'));
  assert.match(section,/postinstall skipifsilent/);assert.doesNotMatch(section,/RunOnce|runascurrentuser/);
});

test('payload verification cannot register an uninstall entry, replace shortcuts or overwrite an installation',()=>{
  assert.match(script,/Uninstallable=not VerifyFilesOnly/);
  assert.match(script,/CreateUninstallRegKey=not VerifyFilesOnly/);
  const icons=script.slice(script.indexOf('[Icons]'),script.indexOf('[Run]')).split(/\r?\n/).filter(line=>line.startsWith('Name:'));
  assert.equal(icons.length,2);
  for(const icon of icons) assert.match(icon,/Check: not VerifyFilesOnly/);
  assert.match(script,/\{param:VerifyFilesOnly\|0\}.*= '1'/);
  assert.match(script,/if VerifyFilesOnly and \(not WizardSilent or .*\{param:DIR\|\}.* or DirExists\(ExpandConstant\('\{app\}'\)\)\)/);
});

test('the installer version follows the verified program release',async()=>{
  const builder=await fs.readFile(new URL('../scripts/build-windows-installer.ps1',import.meta.url),'utf8');
  assert.match(builder,/Join-Path \$ProgramRoot 'workbench\/release\.json'/);
  assert.match(builder,/\/DAppBuildVersion=\$\(\$release\.version\)/);
  assert.match(script,/AppVersion=\{#AppBuildVersion\}/);
  assert.match(script,/VersionInfoProductTextVersion=\{#AppBuildVersion\}/);
  assert.match(script,/VersionInfoVersion=\{#AppFileVersion\}/);
});

test('installer build refuses customer data and local configuration before invoking tools', {skip:process.platform!=='win32'}, async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'installer-clean-stage-'));
  t.after(async()=>{assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('installer-clean-stage-'));await fs.rm(dir,{recursive:true,force:true});});
  const builder=fileURLToPath(new URL('../scripts/build-windows-installer.ps1',import.meta.url));
  for(const [index,relative] of ['workbench/.local/customer.json','workbench/scripts/start-workbench.local.json'].entries()){
    const stage=path.join(dir,'中文 空格源 '+index),output=path.join(dir,'output-'+index),canary=path.join(stage,relative);
    await fs.mkdir(path.dirname(canary),{recursive:true});await fs.writeFile(canary,'SYNTHETIC_PRIVATE_CANARY');
    await assert.rejects(exec('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',builder,'-ProgramRoot',stage,'-OutputDirectory',output,'-Iscc',path.join(dir,'missing-compiler.exe')],{windowsHide:true,timeout:15000}),error=>{
      assert.equal(error.code,1);assert.match(error.stderr,/INSTALLER_SOURCE_CONTAINS_CUSTOMER_DATA/);return true;
    });
    assert.equal(await fs.readFile(canary,'utf8'),'SYNTHETIC_PRIVATE_CANARY');
    await assert.rejects(fs.stat(output),error=>error.code==='ENOENT');
  }
});
