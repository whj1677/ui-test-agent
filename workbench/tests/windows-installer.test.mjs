import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const exec=promisify(execFile);
const script=await fs.readFile(new URL('../../packaging/windows-installer.iss',import.meta.url),'utf8');
test('installer upgrades the previous registered directory without making version directories',()=>{
  assert.match(script,/AppId=\{\{ACB05159-C0F8-4B5B-8E57-6F734FA1A2AC\}/);
  assert.match(script,/UsePreviousAppDir=yes/);assert.match(script,/UsePreviousGroup=yes/);
  assert.doesNotMatch(script,/请选择新的安装位置|所选位置已有测试工作台/);
  assert.match(script,/DefaultDirName=\{code:DefaultInstallDir\}/);
  assert.match(script,/ExpandConstant\('\{localappdata\}\\UITestAgent'\)/);
});
test('upgrade and uninstall require a normal exit and never force close processes',()=>{
  assert.doesNotMatch(script,/\[InstallDelete\]|\[UninstallDelete\]|taskkill|Stop-Process/i);
  assert.match(script,/CloseApplications=no/);assert.match(script,/RestartApplications=no/);
  assert.match(script,/function WorkbenchRunning[\s\S]*'GET', 'http:\/\/127\.0\.0\.1:4322\/api\/health'[\s\S]*Request.SetProxy\(1\)/);
  assert.match(script,/function PrepareToInstall[\s\S]*else if WorkbenchRunning then\s+Result := '工作台仍在运行/);
  assert.match(script,/function InitializeUninstall[\s\S]*Result := not WorkbenchRunning/);
  assert.match(script,/Flags: ignoreversion recursesubdirs createallsubdirs/);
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
  const launch=script.slice(script.indexOf('[Run]'),script.indexOf('[Code]'));
  for(const shortcut of [...icons,launch]) {
    assert.match(shortcut,/Check: not VerifyFilesOnly/);
    assert.ok(shortcut.includes('Filename: "{app}\\updater\\WorkbenchUpdater.exe"; Parameters: "launch --config ""{app}\\updater\\install-config.json"""'));
  }
  assert.match(script,/\{param:VerifyFilesOnly\|0\}.*= '1'/);
  assert.match(script,/if VerifyFilesOnly then\s+begin\s+if not WizardSilent or .*\{param:DIR\|\}.* or DirExists\(ExpandConstant\('\{app\}'\)\)/);
  assert.match(script,/Length\(ExpandConstant\('\{app\}'\)\) > 52/);
  assert.match(script,/DestDir: "\{code:ProgramDir\}"/);
  assert.match(script,/function ProgramDir[\s\S]*if VerifyFilesOnly then\s+Result := ExpandConstant\('\{app\}'\)\s+else\s+Result := ExpandConstant\('\{app\}\\program'\)/);
  assert.match(script,/Source: "\{#UpdaterExe\}"; DestDir: "\{app\}\\updater"; .*Check: not VerifyFilesOnly/);
  assert.match(script,/procedure CurStepChanged[^]*?begin\s+if VerifyFilesOnly then Exit/);
});

test('installer generates the updater config with fixed service URLs and protected paths',()=>{
  const config=script.split('Config := ')[1].split(';')[0]
    .replaceAll(' + Root + ', " + 'D:\\\\中文 安装' + ")
    .split(/\s*\+\s*/).map(literal=>literal.slice(1,-1)).join('');
  const entry='workbench\\scripts\\native-entry.mjs';
  const service='http://127.0.0.1:4322';
  assert.deepEqual(JSON.parse(config),{
    schema:'agent-updater-config/v1',app_id:'ui-test-agent',app_name:'测试工作台',
    install_root:'D:\\中文 安装',program_dir:'D:\\中文 安装\\program',updates_dir:'D:\\中文 安装\\updates',
    hub_url:'{#HubUrl}',manifest_rel_path:'portable-manifest.json',release_rel_path:'workbench/release.json',
    protected_paths:['workbench/.local','workbench/scripts/start-workbench.local.json'],
    launch_exe:'runtime\\node\\node.exe',launch_args:[entry,'launch'],probe_args:[entry,'launch','--no-open','--update-probe'],
    health_url:service+'/api/health',commit_url:service+'/api/update/commit',shutdown_url:service+'/api/update/probe-shutdown',
    browser_url:service+'/workspace/',probe_timeout_sec:600,sqlite_db_path:''
  });
  assert.match(script,/SaveStringToFile\(ExpandConstant\('\{app\}\\updater\\install-config.json'\), UTF8Encode\(Config\)/);
});

test('postinstall reconciles full program tree against new manifest with backup and protected paths',()=>{
  assert.match(script,/CurStep = ssPostInstall then[\s\S]*WriteInstallConfig;[\s\S]*CleanupProgramTree;/);
  assert.match(script,/postinstall-cleanup --program [\s\S]*--new-manifest [\s\S]*--backup-dir [\s\S]*updates\\backups\\postinstall[\s\S]*--protect "workbench\/\.local" --protect "workbench\/scripts\/start-workbench.local.json"[\s\S]*Exec\(ExpandConstant\('\{app\}\\updater\\WorkbenchUpdater.exe'\)/);
});

test('the installer version follows the verified program release',async()=>{
  const builder=await fs.readFile(new URL('../scripts/build-windows-installer.ps1',import.meta.url),'utf8');
  assert.match(builder,/Join-Path \$ProgramRoot 'workbench\/release\.json'/);
  assert.match(builder,/\/DAppBuildVersion=\$\(\$release\.version\)/);
  assert.ok(builder.includes('D:\\01_项目\\agent-release-hub\\updater\\dist\\WorkbenchUpdater.exe'));
  assert.match(builder,/\$HubUrl='http:\/\/192\.168\.1\.249:8900'/);
  assert.match(builder,/\/DUpdaterExe=\$UpdaterExe" "\/DHubUrl=\$HubUrl/);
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
