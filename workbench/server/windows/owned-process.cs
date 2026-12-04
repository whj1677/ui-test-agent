using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

internal static class OwnedProcess {
    const string Kernel = "kernel32.dll";
    const uint Infinite = 0xffffffff, CreateSuspended = 4, Synchronize = 0x100000;
    const int StartfUseStdHandles = 0x100, KillOnJobClose = 0x2000;

    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfo {
        public int size;
        public IntPtr reserved, desktop, title;
        public int x, y, width, height, columns, rows, fill, flags;
        public short show, reservedSize;
        public IntPtr reservedData, stdin, stdout, stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public IntPtr process, thread; public int pid, tid; }
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits {
        public long processTime, jobTime;
        public int flags;
        public UIntPtr minWorkingSet, maxWorkingSet;
        public int active;
        public UIntPtr affinity;
        public int priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits {
        public BasicLimits basic;
        public ulong readOps, writeOps, otherOps, readBytes, writeBytes, otherBytes;
        public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessList { public uint assigned, returned; public UIntPtr first; }
    [DllImport(Kernel, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport(Kernel, SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int size);
    [DllImport(Kernel, SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out ProcessList list, int size, IntPtr length);
    [DllImport(Kernel, SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport(Kernel, SetLastError=true)] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport(Kernel, SetLastError=true)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport(Kernel, SetLastError=true, CharSet=CharSet.Unicode)] static extern bool CreateProcess(string exe, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr env, string cwd, ref StartupInfo startup, out ProcessInfo child);
    [DllImport(Kernel)] static extern IntPtr GetStdHandle(int which);
    [DllImport(Kernel, SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport(Kernel, SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport(Kernel, SetLastError=true)] static extern uint WaitForMultipleObjects(int count, IntPtr[] handles, bool all, uint timeout);
    [DllImport(Kernel, SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process, out int code);
    [DllImport(Kernel, SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport(Kernel)] static extern bool CloseHandle(IntPtr handle);

    static void Check(bool success) { if (!success) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    static IntPtr StandardHandle(int which) {
        IntPtr handle = GetStdHandle(which);
        if (handle != IntPtr.Zero && handle != new IntPtr(-1)) Check(SetHandleInformation(handle, 1, 1));
        return handle;
    }
    // CommandLineToArgvW / CRT quoting, including backslashes immediately before a quote.
    static string Quote(string arg) {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in arg) {
            if (c == '\\') { slashes++; continue; }
            result.Append('\\', c == '"' ? 2 * slashes + 1 : slashes).Append(c);
            slashes = 0;
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }
    static bool Empty(IntPtr job) {
        ProcessList list;
        if (QueryInformationJobObject(job, 3, out list, Marshal.SizeOf(typeof(ProcessList)), IntPtr.Zero))
            return list.assigned == 0;
        if (Marshal.GetLastWin32Error() == 234) return false; // ERROR_MORE_DATA: more than one PID.
        throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    static void WriteMeta(string path, Dictionary<string, object> meta) {
        string temp = path + "." + Guid.NewGuid().ToString("N");
        try {
            File.WriteAllText(temp, new JavaScriptSerializer().Serialize(meta), new UTF8Encoding(false));
            if (File.Exists(path)) File.Replace(temp, path, null); else File.Move(temp, path);
        } finally { File.Delete(temp); }
    }
    static int Run(string[] command, string stopName, string metaPath, int parentPid, int graceMs) {
        using (var stop = new EventWaitHandle(false, EventResetMode.ManualReset, stopName)) {
            IntPtr parent = IntPtr.Zero, job = CreateJobObject(IntPtr.Zero, null);
            Check(job != IntPtr.Zero);
            var child = new ProcessInfo();
            try {
                var limits = new ExtendedLimits();
                limits.basic.flags = KillOnJobClose;
                Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)));
                if (parentPid != 0) {
                    parent = OpenProcess(Synchronize, false, parentPid);
                    Check(parent != IntPtr.Zero);
                }
                var startup = new StartupInfo { size = Marshal.SizeOf(typeof(StartupInfo)), flags = StartfUseStdHandles,
                    stdin = StandardHandle(-10), stdout = StandardHandle(-11), stderr = StandardHandle(-12) };
                var line = new StringBuilder(String.Join(" ", command.Select(Quote)));
                Check(CreateProcess(command[0], line, IntPtr.Zero, IntPtr.Zero, true, CreateSuspended, IntPtr.Zero, null, ref startup, out child));
                if (!AssignProcessToJobObject(job, child.process)) {
                    var error = new Win32Exception(Marshal.GetLastWin32Error());
                    Check(TerminateProcess(child.process, 1)); // A suspended, unassigned child is ours to clean up.
                    throw error;
                }
                var meta = new Dictionary<string, object>();
                using (var wrapper = Process.GetCurrentProcess())
                using (var root = Process.GetProcessById(child.pid)) {
                    meta.Add("schema", "workbench/owned-process-meta-v1");
                    meta.Add("wrapper_pid", wrapper.Id);
                    meta.Add("wrapper_started_utc_ticks", wrapper.StartTime.ToUniversalTime().Ticks.ToString());
                    meta.Add("child_pid", child.pid);
                    meta.Add("child_started_utc_ticks", root.StartTime.ToUniversalTime().Ticks.ToString());
                }
                meta.Add("stop_event", stopName);
                meta.Add("status", "RUNNING");
                meta.Add("job_cleared", false);
                WriteMeta(metaPath, meta);
                Check(ResumeThread(child.thread) != Infinite);
                var handles = new List<IntPtr> {child.process, stop.SafeWaitHandle.DangerousGetHandle()};
                if (parent != IntPtr.Zero) handles.Add(parent);
                uint index = WaitForMultipleObjects(handles.Count, handles.ToArray(), false, Infinite);
                Check(index != Infinite);
                int exitCode = 0;
                if (index == 0) {
                    Check(GetExitCodeProcess(child.process, out exitCode));
                    meta["status"] = "EXITED";
                    meta["child_exit_code"] = exitCode;
                } else {
                    meta["status"] = "STOPPED";
                    meta["stopped"] = true;
                }
                if (index != 0 || !Empty(job)) Check(TerminateJobObject(job, 1));
                var clock = Stopwatch.StartNew();
                bool cleared;
                while (!(cleared = Empty(job)) && clock.ElapsedMilliseconds < graceMs) Thread.Sleep(10);
                meta["job_cleared"] = cleared;
                WriteMeta(metaPath, meta);
                return index == 0 ? exitCode : (cleared ? 0 : 2);
            } finally {
                if (child.thread != IntPtr.Zero) CloseHandle(child.thread);
                if (child.process != IntPtr.Zero) CloseHandle(child.process);
                if (parent != IntPtr.Zero) CloseHandle(parent);
                CloseHandle(job);
            }
        }
    }
    static int MutexMode(string name, int timeout) {
        using (var mutex = new Mutex(false, @"Local\" + name)) {
            try { if (!mutex.WaitOne(timeout)) return 3; }
            catch (AbandonedMutexException) { /* WaitOne transferred ownership. */ }
            try {
                Console.Out.Write("ACQUIRED\n");
                Console.Out.Flush();
                var buffer = new byte[4096];
                using (var input = Console.OpenStandardInput())
                    while (input.Read(buffer, 0, buffer.Length) != 0) { }
            } finally { mutex.ReleaseMutex(); }
            return 0;
        }
    }
    static int Number(Dictionary<string,string> options, string key, int fallback) {
        string value;
        if (!options.TryGetValue(key, out value)) return fallback;
        int number;
        if (!Int32.TryParse(value, out number) || number < 0) throw new ArgumentException(key);
        return number;
    }
    static int Main(string[] args) {
        // The console belongs to the child. Report invocation / OS failures only by exit code.
        try {
            if (args.Length == 0) return 1;
            var options = new Dictionary<string,string>();
            int i = 1;
            for (; i < args.Length && args[i] != "--"; i += 2) {
                if (i + 1 == args.Length) return 1;
                options.Add(args[i], args[i+1]);
            }
            switch (args[0]) {
                case "run":
                    if (i + 1 >= args.Length) return 1;
                    return Run(args.Skip(i+1).ToArray(), options["--stop-event"], options["--meta"], Number(options,"--parent-pid",0), Number(options,"--grace-ms",3000));
                case "signal":
                    using (var stop = EventWaitHandle.OpenExisting(options["--stop-event"], System.Security.AccessControl.EventWaitHandleRights.Modify))
                        return stop.Set() ? 0 : 1;
                case "mutex": return MutexMode(options["--name"], Number(options,"--timeout-ms",Timeout.Infinite));
                default: return 1;
            }
        } catch (Exception) { return 1; }
    }
}
