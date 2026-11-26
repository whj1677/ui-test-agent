using System;
using System.IO;
using System.Threading;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;

// Engineering-only entry compiled with the exact product Engine and App.
// It uses the unchanged production timeout budget and the product log bundle.
// The fixture root has its own explicit hash manifest; no delivered package is
// altered and no network, registry or workbench operation is performed.
internal static class DocumentProbeHarness {
    public static int Main(string[] args) {
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), ProbeApp.Utf8) { AutoFlush = true });
        Console.SetError(new StreamWriter(Console.OpenStandardError(), ProbeApp.Utf8) { AutoFlush = true });
        if (args.Length == 2 && args[0] == "--write-fixture-manifest") {
            string fixture = Path.GetFullPath(args[1]).TrimEnd(Path.DirectorySeparatorChar);
            var files = new List<Dictionary<string, object>>();
            foreach (string file in Directory.GetFiles(fixture, "*", SearchOption.AllDirectories).OrderBy(value => value)) {
                if (Path.GetFileName(file) == "probe-manifest.json") throw new IOException("FIXTURE_MANIFEST_ALREADY_EXISTS");
                string digest;
                using (var fileStream = File.OpenRead(file))
                using (var sha = SHA256.Create()) digest = BitConverter.ToString(sha.ComputeHash(fileStream)).Replace("-", "").ToLowerInvariant();
                files.Add(new Dictionary<string, object> { { "path", file.Substring(fixture.Length + 1).Replace('\\', '/') }, { "bytes", new FileInfo(file).Length }, { "sha256", digest } });
            }
            File.WriteAllText(Path.Combine(fixture, "probe-manifest.json"), ProbeApp.Json.Serialize(new Dictionary<string, object> {
                { "schema", "document-read-probe/package-v1" }, { "version", "ENGINEERING_HANG_FIXTURE_DEFAULT_BUDGET" }, { "files", files }
            }), ProbeApp.Utf8);
            Console.WriteLine("ENGINEERING_FIXTURE_MANIFEST_WRITTEN");
            return 0;
        }
        if (args.Length != 3 && args.Length != 4) return 3;
        string fixtureRoot = Path.GetFullPath(args[0]);
        string reportDirectory = Path.GetFullPath(args[1]);
        string input = Path.GetFullPath(args[2]);
        int cancelAfter = args.Length == 4 ? Int32.Parse(args[3]) : 0;
        if (cancelAfter != 0 && (cancelAfter < 100 || cancelAfter > 10000)) return 3;
        ProbeApp.PrepareReportDirectory(reportDirectory);
        using (var cancellation = new CancellationTokenSource()) {
            bool armed = false;
            var engine = new ProbeEngine(fixtureRoot, reportDirectory, text => {
                Console.WriteLine(text);
                // Arm after the actual hanging route starts, so this verifies
                // worker cancellation rather than cancellation of setup.
                if (cancelAfter > 0 && !armed && text.Contains("PYTHON_ORIGINAL_BYTES_STARTED")) {
                    armed = true;
                    cancellation.CancelAfter(cancelAfter);
                }
            });
            Dictionary<string, object> result = engine.RunFiles(new[] { input }, false, cancellation.Token);
            string zip = ProbeApp.BundleReport(reportDirectory, result, cancelAfter > 0 ? "ENGINEERING_CANCELLATION_FIXTURE" : "ENGINEERING_HANG_FIXTURE", false);
            Console.WriteLine(ProbeApp.Json.Serialize(new Dictionary<string, object> {
                { "status", ProbeApp.Status(result) }, { "output_zip", zip }, { "engineering_fixture", true }
            }));
            return ProbeApp.Status(result) == "COMPLETED" ? 0 : ProbeApp.Status(result) == "CANCELLED" ? 2 : 1;
        }
    }
}
