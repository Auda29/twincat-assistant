using System;
using System.Text.RegularExpressions;

namespace TwinCatAssistant.Native
{
    // Identity of the IDE process that loaded the Assistant package. Values are
    // read from the process image, file version resources and the registry; no
    // COM call is involved. Unknown values stay null rather than guessed.
    public sealed class HostIdentity
    {
        public string ExecutableName { get; set; }
        public string ExecutableVersion { get; set; }
        public string ProcessArchitecture { get; set; }
        public string ShellBaseVersion { get; set; }
        public string TwinCatVersion { get; set; }

        public string Kind
        {
            get
            {
                var name = (ExecutableName ?? "").ToLowerInvariant();
                if (name == "tcxaeshell64.exe" || (name == "tcxaeshell.exe" && ProcessArchitecture == "amd64")) return "TcXaeShell64";
                if (name == "tcxaeshell.exe") return "TcXaeShell";
                if (name == "devenv.exe") return "VisualStudio";
                return "unknown";
            }
        }

        public int? ShellBaseMajor
        {
            get
            {
                var match = Regex.Match(ShellBaseVersion ?? ExecutableVersion ?? "", @"^\s*(\d+)\.");
                int major;
                return match.Success && int.TryParse(match.Groups[1].Value, out major) ? major : (int?)null;
            }
        }

        public string TwinCatFamily
        {
            get
            {
                var match = Regex.Match(TwinCatVersion ?? "", @"^3\.1\.(\d{4})(\.|$)");
                return match.Success ? match.Groups[1].Value : null;
            }
        }
    }

    public sealed class HostAssessment
    {
        public string TargetId { get; set; }
        public string Classification { get; set; }
        public string Reason { get; set; }
        public bool AlphaTarget { get { return Classification == "alpha-target"; } }
    }

    // In-process mirror of native/host-targets.json (kept equal by a source
    // contract test). A classification is not live acceptance of the host.
    public static class HostTargets
    {
        private static readonly ShellTarget[] ShellTargets = {
            new ShellTarget("tcxaeshell-x86-tc4024", "TcXaeShell", "x86", "TcXaeShell.exe", "15.0.0.0", 15, "4024", "host/x86", "3.1.4024.78"),
            new ShellTarget("tcxaeshell-x86-tc4026", "TcXaeShell", "x86", "TcXaeShell.exe", "15.0.0.0", 15, "4026", "host/x86", "3.1.4026.29"),
            new ShellTarget("tcxaeshell64-amd64-tc4026", "TcXaeShell64", "amd64", "TcXaeShell.exe", "17.0.0.0", 17, "4026", "host/amd64", "3.1.4026.29")
        };

        internal static bool HasPayload(string targetId, string packageDirectory)
        {
            return Array.Exists(ShellTargets, target => target.Id == targetId && target.PackageDirectory == packageDirectory);
        }

        public static HostAssessment Assess(HostIdentity host)
        {
            if (host == null) throw new ArgumentNullException(nameof(host));
            var kind = host.Kind;
            var major = host.ShellBaseMajor;
            var family = host.TwinCatFamily;
            foreach (var target in ShellTargets)
            {
                if (kind != target.Kind || host.ProcessArchitecture != target.Architecture || major != target.ShellBaseMajor || family != target.Family)
                    continue;
                if (!string.Equals(host.ExecutableName, target.ExecutableName, StringComparison.OrdinalIgnoreCase))
                    return Result(null, "unknown", "Shell executable name differs from the alpha target.");
                if (host.ExecutableVersion != target.ExecutableVersion)
                    return Result(null, "unknown", "Shell executable version " + host.ExecutableVersion + " differs from the alpha target.");
                if (Array.IndexOf(target.VerifiedBuilds, host.TwinCatVersion) < 0)
                    return Result(target.Id, "alpha-target-unverified-build", "TwinCAT " + host.TwinCatVersion + " is not a verified build of the alpha target.");
                return Result(target.Id, "alpha-target", "Host matches a verified alpha target configuration.");
            }
            if ((kind == "TcXaeShell" || kind == "TcXaeShell64") && family == null)
                return Result(null, "unknown", "TwinCAT 3.1 build was not identified.");
            if (kind == "VisualStudio" && major == 18) return Result("visualstudio-2026", "out-of-scope", "No payload targets Visual Studio 2026.");
            if (kind == "VisualStudio" && host.ProcessArchitecture == "x86" && (major == 15 || major == 16))
                return Result("visualstudio-2017-2019-x86", "unaccepted", "TwinCAT in full Visual Studio has no Assistant acceptance.");
            if (kind == "VisualStudio" && host.ProcessArchitecture == "amd64" && major == 17)
                return Result("visualstudio-2022-amd64", "unaccepted", "TwinCAT in full Visual Studio has no Assistant acceptance.");
            return Result(null, "unknown", "Host is not a known TwinCAT engineering host.");
        }

        public static string Describe(HostIdentity host)
        {
            var kind = host.Kind == "unknown" ? (host.ExecutableName ?? HostText.Get("HostUnknown")) : host.Kind;
            return kind + " " + (host.ProcessArchitecture ?? "?") + " · TwinCAT " + (host.TwinCatVersion ?? HostText.Get("ValueUnknown"));
        }

        private static HostAssessment Result(string target, string classification, string reason)
        {
            return new HostAssessment { TargetId = target, Classification = classification, Reason = reason };
        }

        private sealed class ShellTarget
        {
            internal readonly string Id;
            internal readonly string Kind;
            internal readonly string Architecture;
            internal readonly string ExecutableName;
            internal readonly string ExecutableVersion;
            internal readonly int ShellBaseMajor;
            internal readonly string Family;
            internal readonly string PackageDirectory;
            internal readonly string[] VerifiedBuilds;

            internal ShellTarget(string id, string kind, string architecture, string executableName, string executableVersion,
                int shellBaseMajor, string family, string packageDirectory, params string[] verifiedBuilds)
            {
                Id = id;
                Kind = kind;
                Architecture = architecture;
                ExecutableName = executableName;
                ExecutableVersion = executableVersion;
                ShellBaseMajor = shellBaseMajor;
                Family = family;
                PackageDirectory = packageDirectory;
                VerifiedBuilds = verifiedBuilds;
            }
        }
    }
}
