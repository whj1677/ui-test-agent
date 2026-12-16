#ifndef SourceDir
  #error SourceDir is required
#endif
#ifndef ReleaseDir
  #error ReleaseDir is required
#endif
#ifndef UpdaterExe
  #error UpdaterExe is required
#endif
#ifndef HubUrl
  #error HubUrl is required
#endif
[Setup]
AppId={{ACB05159-C0F8-4B5B-8E57-6F734FA1A2AC}
AppName=测试工作台
AppVersion={#AppBuildVersion}
VersionInfoVersion={#AppFileVersion}
VersionInfoTextVersion={#AppFileVersion}
VersionInfoProductTextVersion={#AppBuildVersion}
AppPublisher=Test Workbench
DefaultDirName={code:DefaultInstallDir}
DefaultGroupName=测试工作台
UsePreviousAppDir=yes
UsePreviousGroup=yes
UsePreviousTasks=yes
DisableDirPage=no
DisableProgramGroupPage=yes
DisableWelcomePage=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern
Compression=lzma2/fast
SolidCompression=no
OutputDir={#ReleaseDir}
OutputBaseFilename=UITestAgent-Setup
UninstallFilesDir={app}\uninstall
Uninstallable=not VerifyFilesOnly
CreateUninstallRegKey=not VerifyFilesOnly
UninstallDisplayIcon={app}\program\runtime\node\node.exe
CloseApplications=no
RestartApplications=no
SetupLogging=yes
[Languages]
Name: "chinesesimplified"; MessagesFile: "ChineseSimplified.isl"
[Tasks]
Name: "desktopicon"; Description: "创建桌面“启动测试工作台”快捷方式"; GroupDescription: "快捷方式："; Flags: checkedonce
[Files]
Source: "{#SourceDir}\*"; DestDir: "{code:ProgramDir}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#UpdaterExe}"; DestDir: "{app}\updater"; DestName: "WorkbenchUpdater.exe"; Flags: ignoreversion; Check: not VerifyFilesOnly
[Icons]
Name: "{group}\启动测试工作台"; Filename: "{app}\updater\WorkbenchUpdater.exe"; Parameters: "launch --config ""{app}\updater\install-config.json"""; WorkingDir: "{app}"; Check: not VerifyFilesOnly
Name: "{autodesktop}\启动测试工作台"; Filename: "{app}\updater\WorkbenchUpdater.exe"; Parameters: "launch --config ""{app}\updater\install-config.json"""; WorkingDir: "{app}"; Tasks: desktopicon; Check: not VerifyFilesOnly
[Run]
Filename: "{app}\updater\WorkbenchUpdater.exe"; Parameters: "launch --config ""{app}\updater\install-config.json"""; WorkingDir: "{app}"; Description: "打开测试工作台"; Flags: nowait postinstall skipifsilent; Check: not VerifyFilesOnly
[Code]
// Verify the exact release payload without changing the registered installation.
function VerifyFilesOnly: Boolean;
begin
  Result := ExpandConstant('{param:VerifyFilesOnly|0}') = '1';
end;

function DefaultInstallDir(Param: String): String;
begin
  if VerifyFilesOnly then
    Result := ExpandConstant('{param:DIR|}')
  else
    Result := ExpandConstant('{localappdata}\UITestAgent');
end;

function ProgramDir(Param: String): String;
begin
  if VerifyFilesOnly then
    Result := ExpandConstant('{app}')
  else
    Result := ExpandConstant('{app}\program');
end;

function WorkbenchRunning: Boolean;
var
  Request: Variant;
begin
  try
    Request := CreateOleObject('WinHttp.WinHttpRequest.5.1');
    Request.SetTimeouts(1000, 1000, 1000, 1000);
    Request.Open('GET', 'http://127.0.0.1:4322/api/health', False);
    Request.SetProxy(1);
    Request.Send();
    Result := True;
  except
    Result := False;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if VerifyFilesOnly then
  begin
    if not WizardSilent or (ExpandConstant('{param:DIR|}') = '') or DirExists(ExpandConstant('{app}')) then
      Result := '文件验证须静默运行，并指定一个尚不存在的安装目录。'
    else if Length(ExpandConstant('{app}')) > 52 then
      Result := '文件验证目录不能超过 52 个字符。';
  end
  else if WorkbenchRunning then
    Result := '工作台仍在运行。请先正常退出工作台再安装。'
  else if Length(ProgramDir('')) + 180 > 240 then
    Result := '安装位置过长，请选择较短的位置，例如 D:\测试工作台。';
end;

procedure WriteInstallConfig;
var
  Root, Config: String;
begin
  Root := ExpandConstant('{app}');
  StringChangeEx(Root, '\', '\\', True);
  Config := '{"schema":"agent-updater-config/v1","app_id":"ui-test-agent","app_name":"测试工作台",' +
    '"install_root":"' + Root + '","program_dir":"' + Root + '\\program","updates_dir":"' + Root + '\\updates",' +
    '"hub_url":"{#HubUrl}","manifest_rel_path":"portable-manifest.json","release_rel_path":"workbench/release.json",' +
    '"protected_paths":["workbench/.local","workbench/scripts/start-workbench.local.json"],' +
    '"launch_exe":"runtime\\node\\node.exe","launch_args":["workbench\\scripts\\native-entry.mjs","launch"],' +
    '"probe_args":["workbench\\scripts\\native-entry.mjs","launch","--no-open","--update-probe"],' +
    '"health_url":"http://127.0.0.1:4322/api/health","commit_url":"http://127.0.0.1:4322/api/update/commit",' +
    '"shutdown_url":"http://127.0.0.1:4322/api/update/probe-shutdown","browser_url":"http://127.0.0.1:4322/workspace/",' +
    '"probe_timeout_sec":600,"sqlite_db_path":""}';
  if not SaveStringToFile(ExpandConstant('{app}\updater\install-config.json'), UTF8Encode(Config), False) then
    RaiseException('写入工作台升级配置失败。');
end;

procedure CleanupProgramTree;
var
  Params: String;
  ExitCode: Integer;
begin
  Params := 'postinstall-cleanup --program "' + ProgramDir('') +
    '" --new-manifest "' + ExpandConstant('{app}\program\portable-manifest.json') +
    '" --backup-dir "' + ExpandConstant('{app}\updates\backups\postinstall') +
    '" --protect "workbench/.local" --protect "workbench/scripts/start-workbench.local.json"';
  if not Exec(ExpandConstant('{app}\updater\WorkbenchUpdater.exe'), Params, '', SW_HIDE, ewWaitUntilTerminated, ExitCode)
     or (ExitCode <> 0) then
    RaiseException('清理旧版工作台残留文件失败。');
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if VerifyFilesOnly then Exit;
  if CurStep = ssPostInstall then
  begin
    WriteInstallConfig;
    CleanupProgramTree;
  end;
end;

function InitializeUninstall(): Boolean;
begin
  Result := not WorkbenchRunning;
  if not Result then
    MsgBox('工作台仍在运行。请先正常停止工作台再卸载；项目和密钥将保留。', mbError, MB_OK);
end;
