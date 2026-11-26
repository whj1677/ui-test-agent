using System;
using System.Threading;
using System.IO;
using System.Diagnostics;

// An isolated engineering fixture, never included in the delivered probe.
// It replaces only the test package's Python executable. There are no children
// and it writes only its PID in its own fixture directory for exit verification.
internal static class DocumentProbeHangingWorker {
    public static int Main(string[] args) {
        if (args.Length > 0 && args[0] == "probe") {
            Console.WriteLine("{\"word\":false,\"wps\":false,\"process_bits\":64,\"checks\":[{\"progid\":\"KWPS.Application\",\"registry_view\":64,\"status\":\"not_found\"}]}");
            return 0;
        }
        File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "fixture-worker.pid"), Process.GetCurrentProcess().Id.ToString());
        Console.WriteLine("DOCUMENT_PROBE_SYNTHETIC_HANG_STARTED");
        Console.Out.Flush();
        Thread.Sleep(Timeout.Infinite);
        return 0;
    }
}
