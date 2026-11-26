using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Drawing;
using System.Diagnostics;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.IO.Compression;
using System.Web.Script.Serialization;

internal static class ProbeApp {
    internal static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
    internal static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024, RecursionLimit = 48 };

    [STAThread]
    public static int Main(string[] args) {
        if (args.Length > 0) {
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), Utf8) { AutoFlush = true });
            Console.SetError(new StreamWriter(Console.OpenStandardError(), Utf8) { AutoFlush = true });
            return RunCommand(args);
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new ProbeForm());
        return 0;
    }

    internal static string NewReportDirectory() {
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (String.IsNullOrWhiteSpace(local)) local = Path.GetTempPath();
        return Path.GetFullPath(Path.Combine(local, "UITestAgent-DocumentProbe", "reports", DateTime.Now.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N").Substring(0, 8)));
    }

    internal static Dictionary<string, object> Failure(Exception error, string phase) {
        var result = new Dictionary<string, object> {
            { "status", "FAILED" }, { "phase", phase },
            { "error_type", error.GetType().FullName },
            { "hresult", "0x" + unchecked((uint)error.HResult).ToString("X8") },
            { "file_count", 0 }, { "passed_count", 0 }, { "failed_count", 0 }
        };
        if (Regex.IsMatch(error.Message ?? "", @"^[A-Z][A-Z0-9_]{2,100}$")) result["code"] = error.Message;
        return result;
    }

    internal static string Status(Dictionary<string, object> result) {
        object value;
        return result != null && result.TryGetValue("status", out value) ? Convert.ToString(value) : "FAILED";
    }

    internal static int Count(Dictionary<string, object> result, string key) {
        object value;
        try { return result != null && result.TryGetValue(key, out value) ? Convert.ToInt32(value) : 0; }
        catch (FormatException) { return 0; }
        catch (InvalidCastException) { return 0; }
    }

    internal static void PrepareReportDirectory(string directory) {
        if (!Path.IsPathRooted(directory) || directory.IndexOfAny(new[] { '\r', '\n', '\0' }) >= 0) throw new ArgumentException("REPORT_DIRECTORY_INVALID");
        if (Directory.Exists(directory) && Directory.EnumerateFileSystemEntries(directory).Any()) throw new IOException("REPORT_DIRECTORY_NOT_EMPTY");
        Directory.CreateDirectory(directory);
        if ((File.GetAttributes(directory) & FileAttributes.ReparsePoint) != 0) throw new IOException("REPORT_DIRECTORY_LINK_REJECTED");
    }

    internal static string BundleReport(string directory, Dictionary<string, object> result, string mode, bool verifyWps) {
        // The return bundle is an explicit log allowlist. Never archive selected
        // documents, temporary snapshots, arbitrary directories or process output.
        directory = Path.GetFullPath(directory);
        Directory.CreateDirectory(directory);
        var app = new Dictionary<string, object> {
            { "schema", "document-read-probe/app-summary-v1" },
            { "tool_version", "0.1.0" }, { "finished_at", DateTime.UtcNow.ToString("o") },
            { "mode", mode }, { "status", Status(result) },
            { "file_count", Count(result, "file_count") }, { "passed_count", Count(result, "passed_count") },
            { "failed_count", Count(result, "failed_count") }, { "verify_wps", verifyWps },
            { "failed_route_count", Count(result, "failed_route_count") },
            { "cleanup_incomplete_count", Count(result, "cleanup_incomplete_count") },
            { "wps_test_passed_count", Count(result, "wps_test_passed_count") },
            { "wps_test_failed_count", Count(result, "wps_test_failed_count") },
            { "wps_test_not_run_count", Count(result, "wps_test_not_run_count") },
            { "report_written", File.Exists(Path.Combine(directory, "report.json")) },
            { "events_written", File.Exists(Path.Combine(directory, "events.jsonl")) },
            { "qualification", "DOCX/XLSX reading diagnostic only; not full Test Agent acceptance" },
            { "document_text_in_bundle", false }, { "network_requests_by_tool", 0 }
        };
        foreach (string key in new[] { "phase", "code", "error_type", "hresult" }) {
            object value;
            if (result.TryGetValue(key, out value)) app[key] = value;
        }
        using (var appFile = new FileStream(Path.Combine(directory, "app-summary.json"), FileMode.CreateNew, FileAccess.Write, FileShare.None))
        using (var writer = new StreamWriter(appFile, Utf8)) writer.WriteLine(Json.Serialize(app));
        string target = Path.Combine(directory, "诊断结果.zip"), temporary = target + ".tmp";
        bool temporaryCreated = false;
        try {
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                temporaryCreated = true;
                using (var archive = new ZipArchive(stream, ZipArchiveMode.Create)) {
                    foreach (string name in new[] { "report.json", "events.jsonl", "app-summary.json" }) {
                        string file = Path.Combine(directory, name);
                        if (!File.Exists(file)) continue;
                        if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0) throw new IOException("REPORT_FILE_LINK_REJECTED");
                        var entry = archive.CreateEntry(name, CompressionLevel.Optimal);
                        using (var input = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read))
                        using (var output = entry.Open()) input.CopyTo(output);
                    }
                }
            }
            File.Move(temporary, target);
        } finally {
            if (temporaryCreated && File.Exists(temporary)) File.Delete(temporary);
        }
        return target;
    }

    internal static string BundleWithFallback(ref string directory, Dictionary<string, object> result, string mode, bool verifyWps) {
        directory = Path.GetFullPath(directory);
        try { return BundleReport(directory, result, mode, verifyWps); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        // Keep already collected logs at their original location. If that
        // location cannot accept the ZIP, preserve any readable allowlisted
        // logs in a fresh, owned temporary report directory.
        string fallback = Path.GetFullPath(Path.Combine(Path.GetTempPath(), "UITestAgent-DocumentProbe", "reports", Guid.NewGuid().ToString("N")));
        Directory.CreateDirectory(fallback);
        foreach (string name in new[] { "report.json", "events.jsonl" }) {
            try {
                string source = Path.Combine(directory, name);
                if (File.Exists(source) && (File.GetAttributes(source) & FileAttributes.ReparsePoint) == 0) File.Copy(source, Path.Combine(fallback, name));
            } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
        string bundle = BundleReport(fallback, result, mode, verifyWps);
        directory = fallback;
        return bundle;
    }

    private static int RunCommand(string[] args) {
        var files = new List<string>();
        string directory = null;
        bool verifyWps = true;
        bool ownedDirectory = false;
        Dictionary<string, object> result = null;
        string bundle = null;
        try {
            if (args.Length == 1 && args[0] == "--help") {
                Console.WriteLine("文档读取验证.exe --files <DOCX/XLSX绝对路径...> --output <全新报告目录> [--no-wps]");
                return 0;
            }
            for (int i = 0; i < args.Length; i++) {
                if (args[i] == "--files") {
                    int prior = files.Count;
                    while (i + 1 < args.Length && !args[i + 1].StartsWith("--", StringComparison.Ordinal)) files.Add(args[++i]);
                    if (prior == files.Count) throw new ArgumentException("FILES_REQUIRED");
                } else if (args[i] == "--output" && i + 1 < args.Length && directory == null) directory = args[++i];
                else if (args[i] == "--no-wps") verifyWps = false;
                else throw new ArgumentException("ARGUMENTS_INVALID");
            }
            if (files.Count < 1 || files.Count > 10 || directory == null || files.Any(file => !Path.IsPathRooted(file))) throw new ArgumentException("ABSOLUTE_FILES_AND_OUTPUT_REQUIRED");
            PrepareReportDirectory(directory);
            ownedDirectory = true;
            Console.WriteLine("开始只读验证；阶段进度会持续显示，单个文档最多约 4 分钟。报告不含文档正文。");
            var engine = new ProbeEngine(AppDomain.CurrentDomain.BaseDirectory, directory, text => Console.WriteLine(text));
            result = engine.RunFiles(files.ToArray(), verifyWps, CancellationToken.None);
        } catch (Exception error) {
            result = Failure(error, "APP_RUN");
            // Do not send the caller's document paths or raw exception message
            // to stdout, stderr or the returned report.
            Console.Error.WriteLine("验证未完成：" + error.GetType().Name + "。正在保存可取得的诊断信息。");
        }
        try {
            // A refused caller-supplied directory may contain unrelated data.
            // Never write into it or copy its report-named files into a bundle.
            if (!ownedDirectory) directory = NewReportDirectory();
            bundle = BundleWithFallback(ref directory, result, "CLI", verifyWps);
        } catch (Exception error) {
            Console.Error.WriteLine("报告打包失败：" + error.GetType().Name + "；已采集文件仍保留。 ");
        }
        Console.WriteLine(Json.Serialize(new Dictionary<string, object> {
            { "status", Status(result) }, { "file_count", Count(result, "file_count") },
            { "passed_count", Count(result, "passed_count") }, { "failed_count", Count(result, "failed_count") },
            { "failed_route_count", Count(result, "failed_route_count") },
            { "cleanup_incomplete_count", Count(result, "cleanup_incomplete_count") },
            { "wps_test_passed_count", Count(result, "wps_test_passed_count") },
            { "wps_test_failed_count", Count(result, "wps_test_failed_count") },
            { "wps_test_not_run_count", Count(result, "wps_test_not_run_count") },
            { "output_zip", bundle }, { "report_directory", directory }
        }));
        return bundle == null ? 1 : Status(result) == "COMPLETED" ? 0 : Status(result) == "CANCELLED" ? 2 : 1;
    }
}

internal sealed class ProbeForm : Form {
    readonly ListView files = new ListView();
    readonly Button select = new Button(), clear = new Button(), start = new Button(), cancel = new Button(), open = new Button(), save = new Button();
    readonly CheckBox verifyWps = new CheckBox();
    readonly TextBox stage = new TextBox(), report = new TextBox();
    readonly Label selected = new Label(), elapsed = new Label(), result = new Label();
    readonly ProgressBar progress = new ProgressBar();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    readonly Stopwatch totalClock = new Stopwatch();
    string[] paths = new string[0];
    string savedDirectory;
    string currentBundle;
    CancellationTokenSource cancellation;
    bool running;

    internal ProbeForm() {
        Text = "加密 Word / Excel 读取验证";
        Font = new Font("Microsoft YaHei UI", 10F);
        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoScaleMode = AutoScaleMode.Dpi;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(860, 655);
        MinimumSize = new Size(760, 610);
        BackColor = Color.FromArgb(247, 249, 252);
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(24, 18, 24, 18), ColumnCount = 1, RowCount = 10 };
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 64));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 43));
        Controls.Add(layout);
        var title = new Label { Text = "文档读取验证", AutoSize = true, Font = new Font(Font.FontFamily, 20F, FontStyle.Bold), ForeColor = Color.FromArgb(24, 41, 67), Margin = new Padding(0, 0, 0, 8) };
        layout.Controls.Add(title, 0, 0);
        var introduction = new Label { AutoSize = true, Dock = DockStyle.Fill, Text = "选择本机受保护的 Word / Excel，验证能否读取正文和表格。\n支持 DOCX / XLSX，每次最多 10 个、每个不超过 10 MiB。只读、不联网、不需要模型密钥；日志不含文档正文。", Margin = new Padding(0, 0, 0, 12) };
        layout.Controls.Add(introduction, 0, 1);
        var choose = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 0, 0, 8), WrapContents = false };
        StyleButton(select, "添加 Word / Excel", 178);
        StyleButton(clear, "清空", 82); clear.Enabled = false;
        selected.Text = "尚未选择文件"; selected.AutoSize = true; selected.Margin = new Padding(12, 9, 0, 0);
        choose.Controls.Add(select); choose.Controls.Add(clear); choose.Controls.Add(selected); layout.Controls.Add(choose, 0, 2);
        files.View = View.Details; files.FullRowSelect = true; files.GridLines = false; files.HeaderStyle = ColumnHeaderStyle.Nonclickable;
        files.Columns.Add("文件名（仅在本机显示）", 590); files.Columns.Add("类型", 100);
        files.Dock = DockStyle.Fill; files.Margin = new Padding(0, 0, 0, 10); files.HideSelection = false;
        files.SizeChanged += delegate { files.Columns[0].Width = Math.Max(250, files.ClientSize.Width - 115); };
        layout.Controls.Add(files, 0, 3);
        verifyWps.Text = "额外验证 WPS 只读接口（仅 Word）"; verifyWps.Checked = true; verifyWps.AutoSize = true; verifyWps.Margin = new Padding(0, 0, 0, 10);
        layout.Controls.Add(verifyWps, 0, 4);
        var actions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, WrapContents = false, Margin = new Padding(0, 0, 0, 8) };
        StyleButton(start, "开始验证", 140); start.BackColor = Color.FromArgb(31, 98, 211); start.ForeColor = Color.White; start.Enabled = false;
        StyleButton(cancel, "取消", 110); cancel.Enabled = false;
        StyleButton(open, "打开保存位置", 180); open.Enabled = false;
        StyleButton(save, "另存诊断 ZIP", 160); save.Enabled = false;
        actions.Controls.Add(start); actions.Controls.Add(cancel); actions.Controls.Add(open); actions.Controls.Add(save); layout.Controls.Add(actions, 0, 5);
        stage.Multiline = true; stage.ReadOnly = true; stage.Dock = DockStyle.Fill; stage.BorderStyle = BorderStyle.FixedSingle; stage.BackColor = Color.White;
        stage.ScrollBars = ScrollBars.Vertical; stage.Text = "准备就绪。选择文件后点击“开始验证”。"; stage.Margin = new Padding(0, 0, 0, 7);
        layout.Controls.Add(stage, 0, 6);
        elapsed.AutoSize = true; elapsed.Dock = DockStyle.Fill; elapsed.Text = "单个文档设置读取超时；取消后将等待独立读取实例清理。"; elapsed.ForeColor = Color.FromArgb(84, 98, 119); elapsed.Margin = new Padding(0, 0, 0, 5);
        layout.Controls.Add(elapsed, 0, 7);
        var footer = new TableLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 3, Margin = new Padding(0) };
        progress.Dock = DockStyle.Top; progress.Height = 7; progress.Visible = false; progress.Style = ProgressBarStyle.Marquee;
        result.AutoSize = true; result.Text = "此工具仅验证文档读取，不代表测试 Agent 全部功能验收。"; result.Dock = DockStyle.Fill; result.Margin = new Padding(0, 5, 0, 4);
        footer.Controls.Add(progress, 0, 0); footer.Controls.Add(result, 0, 1);
        layout.Controls.Add(footer, 0, 8);
        report.ReadOnly = true; report.Dock = DockStyle.Fill; report.Multiline = true; report.BackColor = BackColor; report.BorderStyle = BorderStyle.None; report.Text = "验证结束后，点击“另存诊断 ZIP”，保存到自己可见的位置，再把文件发回。"; report.Margin = new Padding(0, 2, 0, 0);
        layout.Controls.Add(report, 0, 9);
        select.Click += ChooseFiles;
        clear.Click += delegate {
            paths = new string[0]; files.Items.Clear(); selected.Text = "尚未选择文件";
            start.Enabled = clear.Enabled = false; stage.Text = "可以分别添加不同文件夹中的 Word 和 Excel，再一起验证。";
        };
        start.Click += async delegate { await BeginRun(); };
        cancel.Click += delegate { CancelRun(); };
        open.Click += delegate {
            try {
                if (savedDirectory == null) return;
                string directory = Path.GetFullPath(savedDirectory);
                if (!Directory.Exists(directory)) throw new DirectoryNotFoundException();
                Process.Start(new ProcessStartInfo { FileName = directory, UseShellExecute = true, Verb = "open" });
            } catch (Exception error) {
                MessageBox.Show(this, "保存位置暂时无法打开（" + error.GetType().Name + "）。可再次点击“另存诊断 ZIP”，选择其他可见目录。", "诊断包已保留", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
        };
        save.Click += SaveBundle;
        timer.Interval = 1000;
        timer.Tick += delegate { if (running) elapsed.Text = "本轮已用 " + (int)totalClock.Elapsed.TotalSeconds + " 秒，当前阶段及等待进度见上方。请勿强行关闭。"; };
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (!running) return;
            e.Cancel = true;
            CancelRun();
            stage.Text = "已请求取消，正在等待本次读取进程完成清理。报告生成后即可关闭窗口。";
        };
        FormClosed += delegate { timer.Dispose(); if (cancellation != null) cancellation.Dispose(); };
    }

    void StyleButton(Button button, string text, int width) {
        button.Text = text; button.Width = width; button.Height = 38; button.FlatStyle = FlatStyle.Flat;
        button.FlatAppearance.BorderColor = Color.FromArgb(207, 217, 232); button.Margin = new Padding(0, 0, 10, 0);
        button.BackColor = Color.White; button.Cursor = Cursors.Hand;
    }

    void ChooseFiles(object sender, EventArgs e) {
        using (var dialog = new OpenFileDialog { Title = "选择需要验证的 Word / Excel", Filter = "Word / Excel 文档 (*.docx;*.xlsx)|*.docx;*.xlsx", Multiselect = true, CheckFileExists = true, DereferenceLinks = true }) {
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            var combined = paths.Concat(dialog.FileNames).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            if (combined.Length > 10) { MessageBox.Show(this, "每次最多选择 10 个文件，请重新选择，或先清空原有列表。", "文件数量过多", MessageBoxButtons.OK, MessageBoxIcon.Information); return; }
            paths = combined;
            files.Items.Clear();
            for (int index = 0; index < paths.Length; index++) files.Items.Add(new ListViewItem(new[] { "file-" + (index + 1) + "：" + Path.GetFileName(paths[index]), Path.GetExtension(paths[index]).ToUpperInvariant() }));
            selected.Text = "已选择 " + paths.Length + " 个文件"; start.Enabled = clear.Enabled = paths.Length > 0;
            stage.Text = "文件已选择。点击“开始验证”，原文档和已有 WPS 窗口保持不变。";
        }
    }

    void Progress(string text) {
        if (IsDisposed || !IsHandleCreated) return;
        try {
            BeginInvoke((Action)delegate {
                if (!running || IsDisposed) return;
                stage.Text = text;
            });
        } catch (InvalidOperationException) { }
    }

    void CancelRun() {
        if (!running || cancellation == null) return;
        cancellation.Cancel(); cancel.Enabled = false;
        stage.Text = "正在取消，等待本次独立读取实例完成清理并保存报告……";
    }

    void SaveBundle(object sender, EventArgs e) {
        if (running || currentBundle == null || !File.Exists(currentBundle)) return;
        string initial = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        if (String.IsNullOrWhiteSpace(initial) || !Directory.Exists(initial)) initial = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        using (var dialog = new SaveFileDialog {
            Title = "另存本轮诊断 ZIP", Filter = "ZIP 诊断包 (*.zip)|*.zip", DefaultExt = "zip", AddExtension = true,
            FileName = "文档读取诊断.zip", InitialDirectory = initial, CheckPathExists = true, ValidateNames = true, OverwritePrompt = false
        }) {
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            string destination = Path.GetFullPath(dialog.FileName);
            bool created = false;
            save.Enabled = false;
            try {
                // Copy only this run's log bundle. CreateNew preserves any
                // customer file already at the selected destination.
                using (var input = new FileStream(currentBundle, FileMode.Open, FileAccess.Read, FileShare.Read))
                using (var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                    created = true;
                    input.CopyTo(output);
                    output.Flush(true);
                }
                savedDirectory = Path.GetFullPath(Path.GetDirectoryName(destination));
                report.Text = destination;
                stage.Text = "诊断 ZIP 已另存。请把下方位置的文件发回；其中只包含本轮诊断日志，无需发送原文档。";
                open.Enabled = true;
            } catch (Exception error) {
                if (created) {
                    // Only this invocation's newly created partial copy is ours.
                    try { File.Delete(destination); } catch (IOException) { } catch (UnauthorizedAccessException) { }
                }
                string message = !created && File.Exists(destination)
                    ? "该位置已有同名文件，请换一个文件名。已有文件未改动。"
                    : "保存未完成（" + error.GetType().Name + "），原诊断包仍保留，请换一个目录或文件名重试。";
                MessageBox.Show(this, message, "诊断包另存", MessageBoxButtons.OK, MessageBoxIcon.Information);
            } finally { save.Enabled = currentBundle != null && File.Exists(currentBundle); }
        }
    }

    async Task BeginRun() {
        if (running || paths.Length == 0) return;
        running = true; select.Enabled = clear.Enabled = start.Enabled = verifyWps.Enabled = open.Enabled = save.Enabled = false; cancel.Enabled = true;
        progress.Visible = true; currentBundle = null; savedDirectory = null; report.Text = "诊断包准备好后，请点击“另存诊断 ZIP”，保存到自己可见的位置。";
        result.Text = "正在验证；原文档不会被修改。"; result.ForeColor = Color.FromArgb(24, 41, 67);
        cancellation = new CancellationTokenSource(); totalClock.Restart(); timer.Start();
        string directory = ProbeApp.NewReportDirectory(), bundle = null;
        bool wps = verifyWps.Checked;
        var selectedPaths = paths.ToArray();
        Dictionary<string, object> summary;
        bool ownedDirectory = false;
        try {
            ProbeApp.PrepareReportDirectory(directory);
            ownedDirectory = true;
            stage.Text = "正在准备本机读取环境……";
            summary = await Task.Run(() => new ProbeEngine(AppDomain.CurrentDomain.BaseDirectory, directory, Progress).RunFiles(selectedPaths, wps, cancellation.Token));
        } catch (Exception error) { summary = ProbeApp.Failure(error, "APP_RUN"); }
        try {
            if (!ownedDirectory) directory = ProbeApp.NewReportDirectory();
            stage.Text = "正在整理诊断日志……";
            bundle = await Task.Run(() => ProbeApp.BundleWithFallback(ref directory, summary, "GUI", wps));
        } catch (Exception error) {
            stage.Text = "报告打包未完成（" + error.GetType().Name + "），已采集文件仍保留。";
        } finally {
            running = false; timer.Stop(); totalClock.Stop(); progress.Visible = false;
            select.Enabled = start.Enabled = verifyWps.Enabled = true; clear.Enabled = paths.Length > 0; cancel.Enabled = false;
            cancellation.Dispose(); cancellation = null;
        }
        open.Enabled = false;
        currentBundle = bundle == null ? null : Path.GetFullPath(bundle);
        save.Enabled = currentBundle != null && File.Exists(currentBundle);
        string status = ProbeApp.Status(summary);
        string outcome = status == "COMPLETED" ? "验证完成" : status == "CANCELLED" ? "已取消，报告已保留" : "验证结束，存在失败或未读取项";
        int failedRoutes = ProbeApp.Count(summary, "failed_route_count"), cleanupIncomplete = ProbeApp.Count(summary, "cleanup_incomplete_count");
        int wpsPassed = ProbeApp.Count(summary, "wps_test_passed_count"), wpsFailed = ProbeApp.Count(summary, "wps_test_failed_count"), wpsNotRun = ProbeApp.Count(summary, "wps_test_not_run_count");
        result.Text = outcome + "；文件可解析 " + ProbeApp.Count(summary, "passed_count") + "，失败 " + ProbeApp.Count(summary, "failed_count") + "。";
        if (selectedPaths.Any(file => String.Equals(Path.GetExtension(file), ".docx", StringComparison.OrdinalIgnoreCase))) {
            result.Text += wpsPassed + wpsFailed + wpsNotRun > 0 ? "\nWPS 专测：成功 " + wpsPassed + "，失败 " + wpsFailed + "，未运行 " + wpsNotRun + "。" : "\nWPS 专测尚未开始。";
        }
        if (failedRoutes > 0) result.Text += "\n有 " + failedRoutes + " 条读取路径失败，其他路径成功也不能代表该路径可用。请发回日志。";
        if (cleanupIncomplete > 0) result.Text += "\n有 " + cleanupIncomplete + " 项清理未完成，请先发回日志协助排查。";
        bool cleanSuccess = status == "COMPLETED" && failedRoutes == 0 && wpsFailed == 0 && cleanupIncomplete == 0;
        result.ForeColor = cleanSuccess ? Color.FromArgb(29, 112, 78) : Color.FromArgb(166, 63, 44);
        elapsed.Text = "本轮总用时 " + (int)totalClock.Elapsed.TotalSeconds + " 秒。";
        if (bundle != null) {
            stage.Text = "诊断包已准备。请点击“另存诊断 ZIP”，保存到自己可见的位置后发回；无需发送原文档。";
            report.Text = "点击“另存诊断 ZIP”选择桌面或其他可见目录。保存成功后，这里会显示文件位置。";
        } else report.Text = "诊断 ZIP 未能生成，已采集日志仍保留。请记录上方提示，供后续排查。";
    }
}
