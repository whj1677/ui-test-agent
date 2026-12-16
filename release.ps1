[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$')][string]$Version,
    [Parameter(Mandatory)][ValidateRange(1,9007199254740991)][long]$BuildNumber,
    [string]$NotesFile,
    [switch]$DryRun,
    [string]$HubUrl = 'http://192.168.1.249:8900',
    [string]$NodeDir = "$env:LOCALAPPDATA\UITestAgent\program\runtime\node",
    [string]$PythonEmbed = "$env:TEMP\uitestagent-build-tools\python-3.14.10-embed-amd64.zip",
    [string]$Browsers = "$env:LOCALAPPDATA\ms-playwright",
    [string]$Iscc = "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
)
$ErrorActionPreference = 'Stop'
$hub = 'D:\01_项目\agent-release-hub'
$updater = Join-Path $hub 'updater\dist\WorkbenchUpdater.exe'
$publisher = Join-Path $hub 'publisher\publish.py'
if (-not $DryRun -and -not $env:AGENT_RELEASE_TOKEN) { throw '请设置 AGENT_RELEASE_TOKEN 后发布。' }
if ($NotesFile) { $NotesFile = (Resolve-Path -LiteralPath $NotesFile).Path }

# Build each attempt in a fresh short path. Never replace a previous release or dist\UITestAgent-Setup.exe.
$work = Join-Path $PSScriptRoot 'work\releases'
$attempt = Join-Path $work ([guid]::NewGuid().ToString('N').Substring(0,8))
$stage = Join-Path $attempt 'program'
$cache = Join-Path $work 'runtime-cache'
$output = if ($DryRun) { Join-Path $attempt 'dist' } else { Join-Path $PSScriptRoot "dist\releases\$BuildNumber" }
if (Test-Path -LiteralPath $output) { throw "发布目录已存在，未覆盖 $output" }
$installer = Join-Path $output 'UITestAgent-Setup.exe'
$appLayer = Join-Path $attempt 'app-layer.zip'
$scripts = Join-Path $PSScriptRoot 'workbench\scripts'

& python -B -X utf8 (Join-Path $scripts 'package-portable.py') --stage $stage --runtime-cache $cache `
    --version $Version --build-number $BuildNumber --app-layer-output $appLayer --updater-exe $updater `
    --node (Join-Path $NodeDir 'node.exe') --node-license (Join-Path $NodeDir 'LICENSE') `
    --python-embed $PythonEmbed --browsers $Browsers --no-device-license
if ($LASTEXITCODE -ne 0) { throw '便携程序或业务层打包失败。' }
& (Join-Path $scripts 'build-windows-installer.ps1') -ProgramRoot $stage -OutputDirectory $output `
    -Iscc $Iscc -UpdaterExe $updater -HubUrl $HubUrl
Copy-Item -LiteralPath $appLayer -Destination $output
$release = Get-Content -LiteralPath (Join-Path $stage 'workbench\release.json') -Raw -Encoding UTF8 | ConvertFrom-Json
Write-Host "制品目录 $output"
if ($DryRun) { return }

$publishArgs = @('--url', $HubUrl, '--app', 'ui-test-agent', '--version', $Version, '--build-number', $BuildNumber,
    '--runtime-compat', $release.runtime_compat, '--runtime-hash', $release.runtime_hash,
    '--app-layer', (Join-Path $output 'app-layer.zip'), '--installer', $installer)
if ($NotesFile) { $publishArgs += @('--notes-file', $NotesFile) }
& python -B -X utf8 $publisher @publishArgs
if ($LASTEXITCODE -ne 0) { throw '发布或 latest 回读校验失败。' }
