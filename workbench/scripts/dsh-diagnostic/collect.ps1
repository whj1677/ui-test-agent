param([ValidateSet('', 'processes', 'port', 'installation', 'locks', 'health')][string]$Worker = '')
$ErrorActionPreference = 'Stop'
$utf8 = New-Object Text.UTF8Encoding($true)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

function Safe-Path([string]$Value) {
    if ($env:USERPROFILE) { $Value = $Value.Replace($env:USERPROFILE, '%USERPROFILE%') }
    return [regex]::Replace($Value, '(?i)[A-Z]:[\\/]Users[\\/][^\\/]+', '%USERPROFILE%')
}
function Restore-Path([string]$Value) { return [Environment]::ExpandEnvironmentVariables($Value) }
function Save-Json($Value, [string]$File) {
    [IO.File]::WriteAllText($File, ($Value | ConvertTo-Json -Depth 16), $utf8)
}
function Read-Json([string]$File) { return Get-Content -LiteralPath $File -Raw -Encoding UTF8 | ConvertFrom-Json }
function Code($Value) {
    if ([string]$Value -cmatch '^[A-Za-z0-9_.:/-]{1,100}$') { return [string]$Value }
    if ($null -ne $Value) { return '[OMITTED]' }
    return $null
}
function Timestamp($Value) {
    if ([string]$Value -match '^\d{4}-\d\d-\d\dT[0-9:.]+Z$') { return [string]$Value }
    return $null
}
function Process-Info($Item) {
    if ($null -eq $Item) { return $null }
    $created = $null
    if ($Item.CreationDate) { $created = $Item.CreationDate.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fffffff'Z'") }
    return [ordered]@{ pid = [long]$Item.ProcessId; parent_pid = [long]$Item.ParentProcessId
        name = $Item.Name; created_at = $created; executable = Safe-Path $Item.ExecutablePath
        executable_visible = [bool]$Item.ExecutablePath; command_line_visible = [bool]$Item.CommandLine }
}
function Find-Roots([string]$Command) {
    # Inspect command lines only in memory; never export them or their arguments.
    $pattern = '(?i)(?:"(?<root>[A-Z]:[^"\r\n]+?)[\\/]workbench[\\/](?:server[\\/]index|scripts[\\/]native-entry)\.mjs"|(?<root>[A-Z]:[^\s"\r\n]+?)[\\/]workbench[\\/](?:server[\\/]index|scripts[\\/]native-entry)\.mjs)'
    foreach ($match in [regex]::Matches($Command, $pattern)) { Safe-Path $match.Groups['root'].Value }
}
function Read-Stage([string]$Name) {
    $file = Join-Path $env:UITA_DIAG_RUN ($Name + '.json')
    if (Test-Path -LiteralPath $file) { return Read-Json $file }
    return $null
}

function Collect-Stage([string]$Name) {
    switch ($Name) {
        'processes' {
            $nodes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -OperationTimeoutSec 10)
            return @{ captured_at = [DateTime]::UtcNow.ToString('o')
                nodes = @($nodes | ForEach-Object { Process-Info $_ })
                command_lines_unavailable = @($nodes | Where-Object { -not $_.CommandLine }).Count
                candidate_roots = @($nodes | ForEach-Object { Find-Roots $_.CommandLine } | Sort-Object -Unique) }
        }
        'port' {
            $listeners = @(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 4322)
            return @{ listeners = @($listeners | ForEach-Object {
                $owner = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $_.OwningProcess) -OperationTimeoutSec 5
                @{ address = $_.LocalAddress; port = 4322; owning_pid = [long]$_.OwningProcess; process = Process-Info $owner }
            }) }
        }
        'installation' {
            $candidates = New-Object 'System.Collections.Generic.List[string]'
            $issues = New-Object 'System.Collections.Generic.List[string]'
            $candidates.Add((Join-Path $env:LOCALAPPDATA 'UITestAgent/program'))
            $candidates.Add($PSScriptRoot)
            $candidates.Add((Split-Path $PSScriptRoot -Parent))
            $processResult = Read-Stage 'processes'
            foreach ($root in $processResult.data.candidate_roots) { $candidates.Add((Restore-Path $root)) }
            foreach ($base in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall')) {
                if (-not (Test-Path $base)) { continue }
                try {
                    foreach ($entry in Get-ItemProperty ($base + '\*') -ErrorAction Stop) {
                        if ($entry.DisplayName -match 'UITestAgent|测试\s*Agent' -and $entry.InstallLocation) {
                            $candidates.Add([string]$entry.InstallLocation)
                            $candidates.Add((Join-Path $entry.InstallLocation 'program'))
                        }
                    }
                } catch { $issues.Add('REGISTRY_ENUMERATION_UNAVAILABLE') }
            }
            try {
                $shell = New-Object -ComObject WScript.Shell
                foreach ($desktop in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'))) {
                    if (-not $desktop) { continue }
                    $shortcut = Join-Path $desktop '启动测试工作台.lnk'
                    if (Test-Path -LiteralPath $shortcut) {
                        $link = $shell.CreateShortcut($shortcut)
                        foreach ($root in Find-Roots $link.Arguments) { $candidates.Add((Restore-Path $root)) }
                        if ($link.WorkingDirectory) { $candidates.Add($link.WorkingDirectory) }
                    }
                }
            } catch { $issues.Add('SHORTCUT_READ_UNAVAILABLE') }
            $found = @()
            foreach ($root in @($candidates | Sort-Object -Unique)) {
                $release = Join-Path $root 'workbench/release.json'
                if (-not (Test-Path -LiteralPath $release -PathType Leaf)) { continue }
                $version = $null
                try { if ((Get-Item -LiteralPath $release).Length -le 65536) { $version = Code (Read-Json $release).version } }
                catch { $issues.Add('RELEASE_READ_FAILED') }
                $runtimeHomes = @()
                # Known managed entry and repository entry only; never scan user documents or all drives.
                foreach ($relative in @('workbench/.local/fresh25-b/data/native-dsh/runtime-home', 'workbench/.local/data/native-dsh/runtime-home')) {
                    $runtimeHome = Join-Path $root $relative
                    if (Test-Path -LiteralPath $runtimeHome -PathType Container) { $runtimeHomes += Safe-Path $runtimeHome }
                }
                $found += @{ root = Safe-Path $root; version = $version; runtime_homes = $runtimeHomes }
            }
            return @{ installations = $found; issues = @($issues); search_scope = 'default install, running Node entry, uninstall registry, desktop shortcut, tool directory and its parent'; custom_data_directory_not_scanned = $true }
        }
        'locks' {
            $found = Read-Stage 'installation'
            if ($found.status -ne 'OK') { throw 'INSTALLATION_STAGE_UNAVAILABLE' }
            $locks = @()
            foreach ($installation in $found.data.installations) {
                foreach ($runtimeHome in $installation.runtime_homes) {
                    foreach ($name in @('workbench-native-host.lock', 'workbench-native-host.recovery.lock')) {
                        $file = Join-Path (Restore-Path $runtimeHome) $name
                        $row = [ordered]@{ path = Safe-Path $file; exists = $false; state = 'MISSING' }
                        try {
                            if (Test-Path -LiteralPath $file) {
                                $row.exists = $true
                                $item = Get-Item -LiteralPath $file
                                if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.PSIsContainer -or $item.Length -gt 4096) { throw 'UNSAFE_LOCK' }
                                $row.length = $item.Length; $row.modified_at = $item.LastWriteTimeUtc.ToString('o')
                                $bytes = [IO.File]::ReadAllBytes($file)
                                $hash = [Security.Cryptography.SHA256]::Create()
                                try { $row.sha256 = ([BitConverter]::ToString($hash.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant() } finally { $hash.Dispose() }
                                $lock = [Text.Encoding]::UTF8.GetString($bytes).TrimStart([char]0xfeff) | ConvertFrom-Json
                                $row.schema = Code $lock.schema; $row.started_at = Timestamp $lock.started_at
                                $row.state = 'READ'
                                foreach ($kind in @('parent', 'host')) {
                                    $number = $lock.($kind + '_pid')
                                    if ($null -eq $number) { continue }
                                    $processId = 0L
                                    if (-not [long]::TryParse([string]$number, [ref]$processId) -or $processId -lt 1 -or $processId -gt 4294967295) { $row.state = 'INVALID_PID'; continue }
                                    $recorded = Timestamp $lock.($kind + '_identity').created_at
                                    $owner = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $processId) -OperationTimeoutSec 5
                                    $current = Process-Info $owner
                                    $comparison = 'NOT_PRESENT_AT_QUERY'
                                    if ($current) {
                                        $comparison = 'PRESENT_IDENTITY_UNCONFIRMED'
                                        if ($recorded -and $current.created_at) {
                                            $comparison = if ($recorded -ceq $current.created_at) { 'SAME_PROCESS_GENERATION' } else { 'DIFFERENT_PROCESS_GENERATION' }
                                        }
                                    }
                                    $row[$kind] = @{ pid = $processId; recorded_created_at = $recorded; current = $current; comparison = $comparison }
                                }
                            }
                        } catch { $row.state = 'READ_OR_PROCESS_QUERY_FAILED'; $row.error_type = $_.Exception.GetType().FullName }
                        $locks += $row
                    }
                }
            }
            return @{ locks = $locks; note = 'A point-in-time observation, not permission to delete a lock or terminate a process. A missing PID does not exclude orphan hosts.' }
        }
        'health' {
            $request = [Net.HttpWebRequest]::Create('http://127.0.0.1:4322/api/health')
            $request.Proxy = $null; $request.AllowAutoRedirect = $false
            $request.Timeout = 5000; $request.ReadWriteTimeout = 5000
            $response = $request.GetResponse()
            try {
                if ([int]$response.StatusCode -ne 200) { throw 'HTTP_STATUS_UNEXPECTED' }
                $reader = New-Object IO.StreamReader($response.GetResponseStream())
                try {
                    $buffer = New-Object char[] 131073
                    $count = $reader.ReadBlock($buffer, 0, $buffer.Length)
                    if ($count -gt 131072) { throw 'HEALTH_RESPONSE_TOO_LARGE' }
                    $health = (-join $buffer[0..($count - 1)]) | ConvertFrom-Json
                } finally { $reader.Dispose() }
                if ($health.service -ne 'approved-test-workbench') { throw 'UNRECOGNIZED_SERVICE' }
                $native = $health.native_dsh
                return @{ service = $health.service; status = Code $health.status
                    service_instance_id = Code $health.service_identity.service_instance_id
                    release = Code $health.service_identity.release.version
                    native_dsh = @{ available = $native.available; starting = $native.starting
                        active_task_present = [bool]$native.active_task_id; state_unconfirmed = $native.state_unconfirmed
                        error = Code $native.runtime.error; runtime_state = Code $native.runtime.runtime.state
                        runtime_error = Code $native.runtime.runtime.error; host_pid = $native.runtime.runtime.pid } }
            } finally { $response.Dispose() }
        }
    }
}

if ($Worker) {
    $destination = Join-Path $env:UITA_DIAG_RUN ($Worker + '.json')
    try {
        # Test injection is opt-in, inherited only by the test-launched process, and marked in the report.
        if ($env:UITA_DIAG_TEST_FAULT -eq ($Worker + ':delay')) { Start-Sleep -Seconds 7 }
        if ($env:UITA_DIAG_TEST_FAULT -eq ($Worker + ':timeout')) { Start-Sleep -Seconds 120 }
        if ($env:UITA_DIAG_TEST_FAULT -eq ($Worker + ':failure')) { throw 'SIMULATED_COLLECTION_FAILURE' }
        Save-Json @{ status = 'OK'; data = (Collect-Stage $Worker) } $destination
        exit 0
    } catch {
        Save-Json @{ status = 'FAILED'; error_type = $_.Exception.GetType().FullName; hresult = $_.Exception.HResult
            note = '采集失败；不导出异常原文，避免泄露路径、命令参数或凭据。' } $destination
        exit 2
    }
}

Write-Host '测试 Agent 执行器诊断（只读）' -ForegroundColor Cyan
Write-Host '正在准备。无需管理员权限；不修改测试数据、不结束工作台进程、不调用模型。'
Write-Host '每步最多 15 秒；一般约 10～30 秒，慢机器约 90 秒。请保留窗口。'
$run = $null
try {
    $runName = '测试Agent诊断结果-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 6)
    foreach ($base in @($PSScriptRoot, [Environment]::GetFolderPath('Desktop'), [IO.Path]::GetTempPath())) {
        try {
            $candidate = Join-Path $base $runName
            [void][IO.Directory]::CreateDirectory($candidate)
            [IO.File]::WriteAllText((Join-Path $candidate 'progress.log'), "诊断开始`r`n", $utf8)
            $run = $candidate; break
        } catch { Write-Host '当前位置不可写，尝试下一个结果目录。' }
    }
    if (-not $run) { throw 'RESULT_DIRECTORY_UNWRITABLE' }
    $env:UITA_DIAG_RUN = $run
    $report = [ordered]@{ schema = 'ui-test-agent/dsh-machine-diagnostic-v1'; tool_version = '1.0.0'
        started_at = [DateTime]::UtcNow.ToString('o'); completed_at = $null; status = 'COLLECTING'
        windows_version = [Environment]::OSVersion.Version.ToString(); powershell_version = $PSVersionTable.PSVersion.ToString()
        process_64bit = [Environment]::Is64BitProcess; simulated = [bool]$env:UITA_DIAG_TEST_FAULT
        privacy = 'No command lines, environment dump, credentials, business documents or automatic uploads. User profile paths are replaced.'
        stages = [ordered]@{} }
    $reportFile = Join-Path $run 'diagnostic.json'
    Save-Json $report $reportFile
    $stages = @(@('processes', '读取 Node 进程和启动时间'), @('port', '检查 4322 监听进程'), @('installation', '定位测试 Agent 安装目录'), @('locks', '读取执行器锁并核对所属进程'), @('health', '读取本机工作台健康状态'))
    $step = 0
    foreach ($stage in $stages) {
        $step++; $name = $stage[0]; $label = $stage[1]
        $message = "[$step/5] $label（最多 15 秒）"
        Write-Host "`n$message"
        Add-Content -LiteralPath (Join-Path $run 'progress.log') -Value $message -Encoding UTF8
        $info = New-Object Diagnostics.ProcessStartInfo
        $info.FileName = Join-Path $PSHOME 'powershell.exe'
        $info.Arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Worker ' + $name
        $info.UseShellExecute = $false; $info.CreateNoWindow = $true
        $child = New-Object Diagnostics.Process; $child.StartInfo = $info
        $watch = [Diagnostics.Stopwatch]::StartNew()
        try {
            if (-not $child.Start()) { throw 'WORKER_START_FAILED' }
            $lastNotice = 0
            while (-not $child.WaitForExit(250)) {
                $seconds = [int]$watch.Elapsed.TotalSeconds
                if ($seconds -ge ($lastNotice + 2)) {
                    $message = "  正在等待：$label，已用 $seconds / 15 秒"
                    Write-Host $message
                    Add-Content -LiteralPath (Join-Path $run 'progress.log') -Value $message -Encoding UTF8
                    $lastNotice = $seconds
                }
                if ($watch.Elapsed.TotalSeconds -ge 15) {
                    # This exact child belongs to this diagnostic only. Never stop Node, the workbench, or a process by name.
                    $child.Kill(); [void]$child.WaitForExit(2000)
                    Save-Json @{ status = 'TIMEOUT'; note = '仅停止本工具自建的采集子进程，保留前面结果并继续。' } (Join-Path $run ($name + '.json'))
                    break
                }
            }
            $result = Read-Stage $name
            if (-not $result) { throw 'WORKER_RESULT_MISSING' }
        } catch {
            $result = @{ status = 'FAILED'; error_type = $_.Exception.GetType().FullName }
        } finally { $watch.Stop(); $child.Dispose() }
        $report.stages[$name] = @{ status = $result.status; elapsed_seconds = [Math]::Round($watch.Elapsed.TotalSeconds, 2); result = $result }
        Save-Json $report $reportFile
        $message = "  阶段结果：$($result.status)；已有结果已保存。"
        Write-Host $message
        Add-Content -LiteralPath (Join-Path $run 'progress.log') -Value $message -Encoding UTF8
    }
    $report.completed_at = [DateTime]::UtcNow.ToString('o')
    $report.status = if (@($report.stages.Values | Where-Object status -ne 'OK').Count) { 'PARTIAL' } else { 'COMPLETE' }
    Save-Json $report $reportFile
    $summary = @('测试 Agent 执行器诊断结果', "采集状态：$($report.status)（COMPLETE 仅表示采集完成，不表示测试 Agent 正常）", "开始时间（UTC）：$($report.started_at)", "结束时间（UTC）：$($report.completed_at)", '')
    foreach ($stage in $stages) { $summary += "$($stage[1])：$($report.stages[$stage[0]].status)" }
    $summary += @('', '请将同目录的 ZIP 发回支持人员。', '未找到安装位置：将诊断工具文件夹放到测试 Agent 的 program 文件夹内再运行。', '失败或超时：已有结果仍可用于诊断；不要先删锁或批量结束 Node 进程。', '诊断仅读取本机信息，不读取业务文档、密钥或完整命令行，不自动上传。', '仅核对采集时刻进程和锁，不能据此自动删除锁；自定义数据目录可能未覆盖。')
    [IO.File]::WriteAllLines((Join-Path $run '诊断摘要.txt'), $summary, $utf8)
    # Stage files contain only the same whitelisted data; keep a single human/machine report in the result ZIP.
    foreach ($stage in $stages) {
        $file = Join-Path $run ($stage[0] + '.json')
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    Write-Host "`n正在打包结果……"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = $run + '.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($run, $zip)
    Write-Host "`n诊断结束：$($report.status)" -ForegroundColor Green
    Write-Host '请把下面这个 ZIP 文件发回来：' -ForegroundColor Yellow
    Write-Host $zip
    Write-Host '同名文件夹也保留了 JSON、诊断摘要和采集进度。'
    exit 0
} catch {
    Write-Host "`n诊断或打包失败，错误类型：$($_.Exception.GetType().Name)" -ForegroundColor Yellow
    if ($run) { Write-Host "已采集结果保留在：$run" }
    Write-Host '请把已有结果文件夹或此窗口截图发回；不需要删除锁或重装。'
    exit 1
}
