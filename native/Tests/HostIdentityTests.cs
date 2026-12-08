using System.Text.Json;
using TwinCatAssistant.Native;

internal static class HostIdentityTests
{
    internal static int Run()
    {
        var count = 0;
        void Check(bool condition, string label)
        {
            if (!condition) throw new InvalidOperationException("Host identity regression: " + label);
            Console.WriteLine("PASS " + label);
            count++;
        }

        using var contract = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "host-targets.json")));
        foreach (var target in contract.RootElement.GetProperty("targets").EnumerateArray())
        {
            var id = target.GetProperty("id").GetString();
            var status = target.GetProperty("status").GetString();
            var match = target.GetProperty("match");
            if (status != "alpha-target")
            {
                var architecture = match.TryGetProperty("processArchitecture", out var arch) ? arch.GetString() : "amd64";
                var majors = match.TryGetProperty("shellBaseMajor", out var major)
                    ? new[] { major.GetInt32() } : match.GetProperty("shellBaseMajors").EnumerateArray().Select(value => value.GetInt32());
                foreach (var shellMajor in majors)
                {
                    var assessment = HostTargets.Assess(Host("devenv.exe", architecture, shellMajor + ".0.0.0", shellMajor, "3.1.4026.29"));
                    Check(assessment.TargetId == id && assessment.Classification == status, id + " shell major " + shellMajor + " matches the contract");
                }
                continue;
            }

            var name = match.GetProperty("executableName").GetString();
            var shellVersion = match.GetProperty("executableFileVersion").GetString();
            var processArchitecture = match.GetProperty("processArchitecture").GetString();
            var baseMajor = match.GetProperty("shellBaseMajor").GetInt32();
            var twinCat = target.GetProperty("twinCat");
            var family = twinCat.GetProperty("family").GetString();
            var payload = target.GetProperty("payload").GetProperty("packageDirectory").GetString();
            var otherPayload = payload == "host/x86" ? "host/amd64" : "host/x86";
            Check(HostTargets.HasPayload(id, payload) && !HostTargets.HasPayload(id, otherPayload), id + " selects the matching payload");
            foreach (var value in twinCat.GetProperty("verifiedBuilds").EnumerateArray())
            {
                var build = value.GetString();
                var host = Host(name, processArchitecture, shellVersion, baseMajor, build);
                var assessment = HostTargets.Assess(host);
                Check(host.Kind == match.GetProperty("hostKind").GetString() && host.TwinCatFamily == family, id + " derives the matching identity");
                Check(assessment.AlphaTarget && assessment.TargetId == id, id + " verifies TwinCAT " + build);
                Check(HostTargets.Assess(Host(name, processArchitecture, shellVersion, baseMajor + 1, build)).Classification == "unknown", id + " refuses a mismatched shell major");
                Check(HostTargets.Assess(Host(name, processArchitecture, baseMajor + ".0.1.0", baseMajor, build)).Classification == "unknown", id + " refuses a mismatched executable version");
                var otherArch = processArchitecture == "x86" ? "amd64" : "x86";
                Check(HostTargets.Assess(Host(name, otherArch, shellVersion, baseMajor, build)).Classification == "unknown", id + " refuses a mismatched architecture");
            }
            var unverifiedBuild = family == "4026" ? "3.1.4026.17" : "3.1.4024.62";
            var unverified = HostTargets.Assess(Host(name, processArchitecture, shellVersion, baseMajor, unverifiedBuild));
            Check(!unverified.AlphaTarget && unverified.TargetId == id && unverified.Classification == twinCat.GetProperty("otherBuildsInFamily").GetString(),
                id + " leaves TwinCAT " + unverifiedBuild + " unverified");
        }

        Check(HostTargets.Assess(Host("TcXaeShell.exe", "amd64", "17.0.0.0", 17, "3.1.4024.78")).Classification == "unknown", "Shell64 refuses the 4024 family");
        Check(HostTargets.Assess(Host("TcXaeShell64.exe", "amd64", "17.0.0.0", 17, "3.1.4026.29")).Classification == "unknown", "Shell64 requires the exact executable name");
        Check(HostTargets.Assess(Host("TcXaeShell.exe", "x86", "15.0.0.0", 15, null)).Classification == "unknown", "unknown TwinCAT build fails closed");
        Check(HostTargets.Assess(new HostIdentity()).Classification == "unknown", "empty identity is unknown");
        Check(HostTargets.Describe(Host("TcXaeShell.exe", "amd64", "17.0.0.0", 17, "3.1.4026.29")) == "TcXaeShell64 amd64 · TwinCAT 3.1.4026.29", "compact Shell64 description");
        return count;
    }

    private static HostIdentity Host(string executable, string architecture, string version, int baseMajor, string twinCat) =>
        new HostIdentity {
            ExecutableName = executable, ExecutableVersion = version, ProcessArchitecture = architecture,
            ShellBaseVersion = baseMajor + ".0.0.0", TwinCatVersion = twinCat
        };
}
