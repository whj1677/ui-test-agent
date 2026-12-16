[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$ProgramRoot,
  [Parameter(Mandatory=$true)][string]$OutputDirectory,
  [Parameter(Mandatory=$true)][string]$Iscc,
  [string]$UpdaterExe='D:\01_项目\agent-release-hub\updater\dist\WorkbenchUpdater.exe',
  [ValidatePattern('^http://[A-Za-z0-9._-]+(:[0-9]+)?(/[A-Za-z0-9._/-]*)?$')]
  [string]$HubUrl='http://192.168.1.249:8900'
)
$ErrorActionPreference='Stop'
$ProgramRoot=[IO.Path]::GetFullPath($ProgramRoot)
$OutputDirectory=[IO.Path]::GetFullPath($OutputDirectory)
if(Test-Path -LiteralPath $OutputDirectory){throw '输出目录已存在，请使用新目录。'}
foreach($relative in @('workbench/.local','workbench/scripts/start-workbench.local.json')){
  if(Test-Path -LiteralPath (Join-Path $ProgramRoot $relative)){throw "INSTALLER_SOURCE_CONTAINS_CUSTOMER_DATA:$relative"}
}
$UpdaterExe=(Resolve-Path -LiteralPath $UpdaterExe).Path
$HubUrl=$HubUrl.TrimEnd('/')
$signature=Get-AuthenticodeSignature -LiteralPath $Iscc
if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike '*Pyrsys*'){throw 'Inno Setup 编译器签名未通过。'}
$taskNode=Join-Path $ProgramRoot 'runtime/node/node.exe'
& $taskNode (Join-Path $ProgramRoot 'workbench/scripts/verify-portable.mjs') $ProgramRoot
if($LASTEXITCODE -ne 0){throw '程序文件校验失败，未构建安装器。'}
$release=Get-Content -LiteralPath (Join-Path $ProgramRoot 'workbench/release.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if($release.schema -ne 'workbench/release-v1' -or $release.version -notmatch '^(\d+\.\d+\.\d+)(?:[-+][0-9A-Za-z.+-]+)?$'){throw 'INSTALLER_RELEASE_VERSION_INVALID'}
$fileVersion=$Matches[1]+'.0'
if($release.version -match '^(\d+\.\d+\.\d+)-native\.\d{8}\.(\d+)$'){$fileVersion=$Matches[1]+'.'+$Matches[2]}
$repoRoot=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$source=Join-Path $repoRoot 'packaging/windows-installer.iss'
New-Item -ItemType Directory -Path $OutputDirectory -ErrorAction Stop | Out-Null
& $Iscc '/Qp' "/DSourceDir=$ProgramRoot" "/DReleaseDir=$OutputDirectory" "/DAppBuildVersion=$($release.version)" "/DAppFileVersion=$fileVersion" "/DUpdaterExe=$UpdaterExe" "/DHubUrl=$HubUrl" $source
if($LASTEXITCODE -ne 0){throw 'Inno Setup 编译失败。'}
Get-FileHash -LiteralPath (Join-Path $OutputDirectory 'UITestAgent-Setup.exe') -Algorithm SHA256
