// Native selection and Python process host. No Office/WPS COM is activated.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class LocalPythonReader {
    const int MaxBytes = 10 * 1024 * 1024;
    const int MaxJson = 32 * 1024 * 1024;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = MaxJson, RecursionLimit = 16 };
    static readonly Stopwatch Clock = Stopwatch.StartNew();
    static string trace;
    static string phase = "INITIALIZE";
    // The helper owns this job for its entire lifetime. Windows closes the
    // handle on cancellation/crash and kills only descendants in this job.
    static IntPtr lifetimeJob;
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long ProcessTime, JobTime; public uint LimitFlags; public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount; }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits { public BasicLimits Basic; public IoCounters Io; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimits info, uint length);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    static void OwnProcessTree() {
        lifetimeJob = CreateJobObject(IntPtr.Zero, null);
        var info = new ExtendedLimits(); info.Basic.LimitFlags = 0x2000; // KILL_ON_JOB_CLOSE
        if (lifetimeJob == IntPtr.Zero || !SetInformationJobObject(lifetimeJob, 9, ref info, (uint)Marshal.SizeOf(typeof(ExtendedLimits))) || !AssignProcessToJobObject(lifetimeJob, Process.GetCurrentProcess().Handle))
            throw new InvalidOperationException("REQUIREMENT_LOCAL_PROCESS_OWNERSHIP_FAILED");
    }
    static Dictionary<string, object> Map(params object[] pairs) {
        var value = new Dictionary<string, object>();
        for (int i = 0; i < pairs.Length; i += 2) value[(string)pairs[i]] = pairs[i + 1];
        return value;
    }
    static string Text(Dictionary<string, object> value, string key) { object item; return value.TryGetValue(key, out item) ? item as string : null; }
    static void Stage(string next, params object[] details) {
        phase = next;
        if (trace != null) File.AppendAllText(trace, Json.Serialize(Map("schema", "workbench/local-python-diagnostic-v1", "phase", next, "elapsed_ms", Clock.ElapsedMilliseconds, "details", Map(details))) + "\n", new UTF8Encoding(false));
    }
    static string Hash(byte[] body) { using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(body)).Replace("-", "").ToLowerInvariant(); }
    static byte[] Snapshot(string file) {
        using (var input = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
            using (var output = new MemoryStream()) {
                var buffer = new byte[65536]; int read;
                while ((read = input.Read(buffer, 0, Math.Min(buffer.Length, MaxBytes + 1 - (int)output.Length))) > 0) {
                    output.Write(buffer, 0, read);
                    if (output.Length > MaxBytes) throw new InvalidOperationException("REQUIREMENT_SOURCE_SIZE_INVALID");
                }
                if (output.Length == 0) throw new InvalidOperationException("REQUIREMENT_SOURCE_SIZE_INVALID");
                return output.ToArray();
            }
        }
    }
    static string Quote(string value) {
        var quoted = new StringBuilder("\""); int slashes = 0;
        foreach (char c in value) {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') { quoted.Append('\\', slashes * 2 + 1); quoted.Append(c); slashes = 0; continue; }
            quoted.Append('\\', slashes); slashes = 0; quoted.Append(c);
        }
        quoted.Append('\\', slashes * 2); return quoted.Append('"').ToString();
    }
    static string ReadBounded(StreamReader stream, int limit) {
        var output = new StringBuilder(); var buffer = new char[8192]; int count;
        while ((count = stream.Read(buffer, 0, buffer.Length)) > 0) {
            if (output.Length + count > limit) throw new InvalidOperationException("REQUIREMENT_LOCAL_OUTPUT_LIMIT");
            output.Append(buffer, 0, count);
        }
        return output.ToString();
    }
    static void KillOwned(Process process) {
        try { if (!process.HasExited) { process.Kill(); process.WaitForExit(3000); } } catch { }
    }
    static void Cleanup(string owner) {
        if (!File.Exists(owner)) return;
        var identity = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(owner, Encoding.UTF8));
        int pid = Convert.ToInt32(identity["pid"]); long ticks = Convert.ToInt64(identity["started_utc_ticks"]);
        string image = Text(identity, "image");
        try {
            using (var process = Process.GetProcessById(pid)) {
                if (process.StartTime.ToUniversalTime().Ticks == ticks && String.Equals(process.MainModule.FileName, image, StringComparison.OrdinalIgnoreCase)) KillOwned(process);
            }
        } catch (ArgumentException) { }
    }
    // Static launcher, with all paths carried only in the UTF-8 stdin JSON.
    // Enterprise file filters can expose a different view to a Python process
    // started directly by Node. The OS launcher preserves the native read
    // context verified by the standalone diagnostic, without changing policy.
    const string PythonLauncher = @"
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$utf8=New-Object System.Text.UTF8Encoding($false)
$reader=New-Object IO.StreamReader([Console]::OpenStandardInput(),$utf8)
$requestText=$reader.ReadToEnd()
$q=$requestText|ConvertFrom-Json
$p=New-Object Diagnostics.Process
$p.StartInfo.FileName=$q.pythonPath
$p.StartInfo.Arguments='-I -B '+[char]34+$q.scriptPath+[char]34
$p.StartInfo.WorkingDirectory=$q.workingDirectory
$p.StartInfo.UseShellExecute=$false
$p.StartInfo.CreateNoWindow=$true
$p.StartInfo.RedirectStandardInput=$true
$p.StartInfo.RedirectStandardOutput=$true
$p.StartInfo.RedirectStandardError=$true
try {
 [void]$p.Start()
 $identity=@{pid=$p.Id;started_utc_ticks=$p.StartTime.ToUniversalTime().Ticks;image=$p.MainModule.FileName}|ConvertTo-Json -Compress
 [IO.File]::WriteAllText($q.pythonOwnerPath,$identity,$utf8)
 $out=$p.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput())
 $err=$p.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError())
 $payload=[Text.Encoding]::UTF8.GetBytes($requestText)
 $p.StandardInput.BaseStream.Write($payload,0,$payload.Length)
 $p.StandardInput.Close()
 $p.WaitForExit()
 [void]$out.GetAwaiter().GetResult()
 [void]$err.GetAwaiter().GetResult()
 exit $p.ExitCode
} finally { if($p.Id -and !$p.HasExited){$p.Kill()};$p.Dispose() }
";
    static Dictionary<string, object> RunPython(string original, string python, string script, string owner, int timeoutMs) {
        Stage("PYTHON_START", "timeout_ms", timeoutMs);
        string powershell = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell", "v1.0", "powershell.exe");
        if (!File.Exists(powershell)) throw new InvalidOperationException("REQUIREMENT_LOCAL_LAUNCHER_MISSING");
        var start = new ProcessStartInfo(powershell, "-NoLogo -NoProfile -NonInteractive -EncodedCommand " + Convert.ToBase64String(Encoding.Unicode.GetBytes(PythonLauncher))) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
            WorkingDirectory = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(script), "..", "..", ".."))
        };
        // Node supplies a minimal environment; never forward inherited API keys.
        var allowed = new HashSet<string>(new [] { "SystemRoot", "WINDIR", "COMSPEC", "PATH", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "ALLUSERSPROFILE", "USERNAME", "USERDOMAIN", "USERDNSDOMAIN", "SYSTEMDRIVE", "SESSIONNAME", "LOGONSERVER", "HOMEDRIVE", "HOMEPATH" }, StringComparer.OrdinalIgnoreCase);
        var remove = new List<string>();
        foreach (string key in start.EnvironmentVariables.Keys) if (!allowed.Contains(key)) remove.Add(key);
        foreach (string key in remove) start.EnvironmentVariables.Remove(key);
        using (var process = new Process { StartInfo = start }) {
            if (!process.Start()) throw new InvalidOperationException("REQUIREMENT_LOCAL_PYTHON_READ_FAILED");
            try {
                File.WriteAllText(owner, Json.Serialize(Map("pid", process.Id, "started_utc_ticks", process.StartTime.ToUniversalTime().Ticks, "image", process.MainModule.FileName)), new UTF8Encoding(false));
                var output = Task.Factory.StartNew(() => ReadBounded(process.StandardOutput, 16 * 1024 * 1024));
                var errors = Task.Factory.StartNew(() => ReadBounded(process.StandardError, 65536));
                var input = Task.Factory.StartNew(() => { using (var writer = new StreamWriter(process.StandardInput.BaseStream, new UTF8Encoding(false))) writer.Write(Json.Serialize(Map("originalPath", original, "pythonPath", python, "scriptPath", script, "workingDirectory", start.WorkingDirectory, "pythonOwnerPath", owner + ".python"))); });
                Stage("PYTHON_PATH_READ");
                var watch = Stopwatch.StartNew();
                while (!process.WaitForExit(100)) {
                    if (watch.ElapsedMilliseconds >= timeoutMs) throw new InvalidOperationException("REQUIREMENT_LOCAL_PYTHON_TIMEOUT");
                    if (output.IsFaulted || errors.IsFaulted || input.IsFaulted) throw new InvalidOperationException("REQUIREMENT_LOCAL_PYTHON_READ_FAILED");
                }
                if (!Task.WaitAll(new Task[] { output, errors, input }, 3000) || process.ExitCode != 0) throw new InvalidOperationException("REQUIREMENT_LOCAL_PYTHON_READ_FAILED");
                Stage("PYTHON_OUTPUT_RECEIVED", "stdout_bytes", Encoding.UTF8.GetByteCount(output.Result), "stderr_bytes", Encoding.UTF8.GetByteCount(errors.Result));
                return Json.Deserialize<Dictionary<string, object>>(output.Result);
            } finally { KillOwned(process); }
        }
    }
    static string ValidateLocalPath(string original, HashSet<string> extensions) {
        if (String.IsNullOrEmpty(original) || original.Length < 3 || original[1] != ':' || (original[2] != '\\' && original[2] != '/') || !Path.IsPathRooted(original)) throw new InvalidOperationException("REQUIREMENT_LOCAL_PATH_INVALID");
        original = Path.GetFullPath(original);
        if (!extensions.Contains(Path.GetExtension(original))) throw new InvalidOperationException("REQUIREMENT_SOURCE_TYPE_UNSUPPORTED");
        var attributes = File.GetAttributes(original);
        if ((attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0) throw new InvalidOperationException("REQUIREMENT_LOCAL_PATH_INVALID");
        long size = new FileInfo(original).Length;
        if (size == 0 || size > MaxBytes) throw new InvalidOperationException("REQUIREMENT_SOURCE_SIZE_INVALID");
        return original;
    }
    static string SelectLocalPath(HashSet<string> extensions) {
        Application.EnableVisualStyles();
        string selected = null;
        using (var form = new Form()) {
            form.Text = "测试 Agent · 读取本机文档";
            form.ShowInTaskbar = true;
            form.TopMost = true;
            form.StartPosition = FormStartPosition.CenterScreen;
            form.FormBorderStyle = FormBorderStyle.FixedDialog;
            form.Width = 760; form.Height = 220;
            form.MinimizeBox = false; form.MaximizeBox = false;
            var hint = new Label { Text = "将文档原件拖入此窗口后自动读取；也可粘贴完整路径，或浏览选择文件。" };
            hint.SetBounds(16, 14, 710, 25);
            var input = new TextBox { Name = "originalPath", AccessibleName = "本机原件绝对路径", TabIndex = 0 };
            input.SetBounds(16, 45, 610, 28);
            var browse = new Button { Text = "浏览…", TabIndex = 1 };
            browse.SetBounds(636, 43, 90, 32);
            var feedback = new Label { Text = "支持 " + String.Join(" / ", new List<string>(extensions).ToArray()) + "，单个文件最大 10 MiB。" };
            feedback.SetBounds(16, 83, 710, 40);
            var read = new Button { Text = "读取", TabIndex = 2 };
            read.SetBounds(536, 133, 90, 32);
            var cancel = new Button { Text = "取消", TabIndex = 3 };
            cancel.SetBounds(636, 133, 90, 32);
            browse.Click += delegate {
                using (var picker = new OpenFileDialog()) {
                    var filter = new List<string>(); foreach (string ext in extensions) filter.Add("*" + ext);
                    picker.Title = "选择本机 Word / Excel 文档";
                    picker.Filter = "Word / Excel 文档|" + String.Join(";", filter.ToArray());
                    picker.Multiselect = false; picker.CheckFileExists = true; picker.RestoreDirectory = true;
                    form.TopMost = false;
                    try {
                        if (picker.ShowDialog(form) == DialogResult.OK) input.Text = picker.FileName;
                    } finally { form.TopMost = true; form.Activate(); }
                }
            };
            read.Click += delegate {
                try {
                    string candidate = input.Text.Trim();
                    if (candidate.Length >= 2 && candidate[0] == '"' && candidate[candidate.Length - 1] == '"') candidate = candidate.Substring(1, candidate.Length - 2);
                    selected = ValidateLocalPath(candidate, extensions);
                    form.Close();
                } catch (Exception error) {
                    string code = error is InvalidOperationException && error.Message.StartsWith("REQUIREMENT_") ? error.Message : error is UnauthorizedAccessException ? "REQUIREMENT_LOCAL_PERMISSION_DENIED" : "REQUIREMENT_LOCAL_PATH_INVALID";
                    feedback.Text = code == "REQUIREMENT_SOURCE_TYPE_UNSUPPORTED" ? "文件类型不支持，请选择允许的 Word / Excel 文档。" :
                        code == "REQUIREMENT_SOURCE_SIZE_INVALID" ? "文件不能为空，且不能超过 10 MiB。" :
                        code == "REQUIREMENT_LOCAL_PERMISSION_DENIED" ? "无法访问该原件，请确认当前账号具有本机读取权限。" : "请填写存在的本机原件绝对路径，例如 C:\\文档\\需求.docx。";
                    Stage("SELECTION_REJECTED", "code", code, "error_type", error.GetType().Name);
                    input.Focus();
                }
            };
            cancel.Click += delegate { form.Close(); };
            form.AcceptButton = read; form.CancelButton = cancel;
            form.Controls.AddRange(new Control[] { hint, input, browse, feedback, read, cancel });
            DragEventHandler enter = delegate(object sender, DragEventArgs args) {
                args.Effect = DragDropEffects.None;
                try {
                    if (args.Data != null && args.Data.GetDataPresent(DataFormats.FileDrop, false)) args.Effect = DragDropEffects.Copy;
                } catch (Exception error) {
                    feedback.Text = "无法识别拖入内容，请从文件资源管理器拖入一个本机原件。";
                    Stage("DROP_REJECTED", "error_type", error.GetType().Name);
                }
            };
            DragEventHandler drop = delegate(object sender, DragEventArgs args) {
                try {
                    var files = args.Data == null ? null : args.Data.GetData(DataFormats.FileDrop, false) as string[];
                    if (files == null || files.Length != 1) {
                        feedback.Text = "请一次拖入一个本机原件，不支持多文件或虚拟附件。";
                        Stage("DROP_REJECTED", "code", "REQUIREMENT_LOCAL_SINGLE_FILE_REQUIRED");
                        return;
                    }
                    input.Text = files[0];
                    Stage("LOCAL_FILE_DROPPED");
                    read.PerformClick();
                } catch (Exception error) {
                    feedback.Text = "无法读取拖入内容，请从文件资源管理器拖入一个本机原件，或点击浏览选择。";
                    Stage("DROP_REJECTED", "error_type", error.GetType().Name);
                }
            };
            foreach (Control target in new Control[] { form, hint, input, browse, feedback, read, cancel }) {
                target.AllowDrop = true; target.DragEnter += enter; target.DragDrop += drop;
            }
            form.Shown += delegate {
                Stage("LOCAL_SELECTION_FORM_VISIBLE", "native_picker", true);
                form.BeginInvoke((Action)(() => { form.BringToFront(); form.Activate(); input.Focus(); }));
            };
            Application.Run(form);
        }
        if (selected == null) throw new InvalidOperationException("REQUIREMENT_LOCAL_PICK_CANCELLED");
        return selected;
    }
    static Dictionary<string, object> Read(Dictionary<string, object> request) {
        trace = Text(request, "tracePath");
        OwnProcessTree();
        string owner = Text(request, "ownerPath"), python = Text(request, "pythonPath"), script = Text(request, "scriptPath");
        string original = Text(request, "originalPath");
        var extensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (object extension in (System.Collections.IEnumerable)request["extensions"]) {
            string value = extension as string;
            if (value != ".docx" && value != ".xlsx") throw new InvalidOperationException("REQUIREMENT_SOURCE_TYPE_UNSUPPORTED");
            extensions.Add(value);
        }
        if (extensions.Count == 0) throw new InvalidOperationException("REQUIREMENT_SOURCE_TYPE_UNSUPPORTED");
        Stage("FILE_SELECTION", "native_picker", original == null);
        original = original == null ? SelectLocalPath(extensions) : ValidateLocalPath(original, extensions);
        Stage("SELECTION_COMPLETE", "extension", Path.GetExtension(original).ToLowerInvariant());
        Stage("ORIGINAL_SNAPSHOT_BEFORE");
        byte[] before = Snapshot(original); string beforeHash = Hash(before);
        Stage("ORIGINAL_SNAPSHOT_CAPTURED", "bytes", before.Length, "sha256", beforeHash);
        int timeoutMs = request.ContainsKey("readTimeoutMs") ? Convert.ToInt32(request["readTimeoutMs"]) : 30000;
        if (timeoutMs < 100 || timeoutMs > 30000) throw new InvalidOperationException("REQUIREMENT_LOCAL_CONFIG_INVALID");
        var result = RunPython(original, python, script, owner, timeoutMs);
        if (Text(result, "status") != "OK") {
            string code = Text(result, "code");
            if (code != "REQUIREMENT_SOURCE_SIZE_INVALID" && code != "REQUIREMENT_LOCAL_SOURCE_CHANGED") code = "REQUIREMENT_LOCAL_PYTHON_READ_FAILED";
            Stage("PYTHON_READ_FAILED", "code", code, "error_type", Text(result, "error_type"));
            throw new InvalidOperationException(code);
        }
        byte[] readable = Convert.FromBase64String(Text(result, "body_base64"));
        if (readable.Length == 0 || readable.Length > MaxBytes || Convert.ToInt32(result["bytes"]) != readable.Length || Text(result, "sha256") != Hash(readable)) throw new InvalidOperationException("REQUIREMENT_LOCAL_SNAPSHOT_INVALID");
        Stage("ORIGINAL_SNAPSHOT_AFTER");
        byte[] after = Snapshot(original);
        if (before.Length != after.Length || beforeHash != Hash(after)) throw new InvalidOperationException("REQUIREMENT_LOCAL_SOURCE_CHANGED");
        Stage("READ_COMPLETE", "original_bytes", before.Length, "readable_bytes", readable.Length, "original_preserved", true);
        return Map("status", "OK", "fileName", Path.GetFileName(original), "original_body_base64", Convert.ToBase64String(before), "readable_body_base64", Convert.ToBase64String(readable),
            "reading", Map("method", "python-local-path", "original_snapshot", Map("bytes", before.Length, "sha256", beforeHash), "readable_snapshot", Map("bytes", readable.Length, "sha256", Hash(readable)), "original_preserved", true));
    }
    [STAThread]
    static int Main(string[] args) {
        Dictionary<string, object> result;
        try {
            string input;
            using (var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false))) input = stdin.ReadToEnd();
            if (input.Length > 65536) throw new InvalidOperationException("REQUIREMENT_LOCAL_CONFIG_INVALID");
            var request = Json.Deserialize<Dictionary<string, object>>(input);
            if (args.Length == 1 && args[0] == "cleanup") { Cleanup(Text(request, "ownerPath")); Cleanup(Text(request, "ownerPath") + ".python"); result = Map("status", "OK"); }
            else if (args.Length == 1 && args[0] == "read") result = Read(request);
            else throw new InvalidOperationException("REQUIREMENT_LOCAL_CONFIG_INVALID");
        } catch (Exception error) {
            string code = error is InvalidOperationException && error.Message.StartsWith("REQUIREMENT_") ? error.Message : error is UnauthorizedAccessException ? "REQUIREMENT_LOCAL_PERMISSION_DENIED" : "REQUIREMENT_LOCAL_PYTHON_READ_FAILED";
            try { Stage("READ_FAILED", "code", code, "failed_phase", phase, "error_type", error.GetType().Name, "hresult", error.HResult); } catch { }
            result = Map("status", "ERROR", "code", code, "phase", phase, "error_type", error.GetType().Name, "hresult", error.HResult);
        }
        using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) output.Write(Json.Serialize(result));
        return 0;
    }
}
