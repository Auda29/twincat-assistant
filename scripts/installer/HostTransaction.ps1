Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/PackageContract.ps1"
. "$PSScriptRoot/PolicyRollback.ps1"
$script:interopInspector = Join-Path $PSScriptRoot 'Inspect-HostInterop.ps1'
function Assert-NoLinks([string]$path) {
    $item = Get-Item -LiteralPath $path -Force
    while ($item) { if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse point refused: $($item.FullName)" }; $item = if ($item -is [IO.FileInfo]) { $item.Directory } else { $item.Parent } }
}
function Assert-HostPayload([string]$package) {
    $payload = Join-Path $package 'host/x86'
    $manifest = Join-Path $payload 'extension.vsixmanifest'
    $assembly = Join-Path $payload 'TwinCatAssistant.IdeHost.dll'
    if (-not (Test-Path $manifest -PathType Leaf) -or -not (Test-Path $assembly -PathType Leaf)) { throw 'Package requires host/x86/extension.vsixmanifest and host/x86/TwinCatAssistant.IdeHost.dll.' }
    [xml]$xml = Get-Content -LiteralPath $manifest -Raw
    $identity = $xml.SelectSingleNode("//*[local-name()='Metadata']/*[local-name()='Identity']")
    $target = $xml.SelectSingleNode("//*[local-name()='InstallationTarget']")
    $arch = if ($target) { $target.SelectSingleNode("*[local-name()='ProductArchitecture']") } else { $null }
    if (-not $identity -or $identity.Id -cne 'TwinCatAssistant.Native.X86' -or -not $target -or $target.Id -cne 'Microsoft.VisualStudio.IntegratedShell' -or -not $arch -or $arch.InnerText -cne 'x86') { throw 'Invalid x86 VSIX identity or target.' }
    if (@(Get-ChildItem -LiteralPath $package -Recurse -Force -File | Where-Object { $_.Name -ieq 'TCatSysManagerLib.dll' -or $_.Extension -ieq '.vsix' }).Count) { throw 'Package must not contain Beckhoff interop or opaque VSIX archives.' }
    foreach ($reserved in @('.assistant-owner','assistant-installation.json')) { if (Test-Path (Join-Path $payload $reserved)) { throw 'Reserved installer metadata in host payload.' } }
    return $payload
}
function Assert-Interop([string]$hostDll, [string]$interop) {
    if (-not (Test-Path -LiteralPath $interop -PathType Leaf)) { throw 'Installed TwinCAT interop is missing.' }
    Assert-NoLinks $interop
    $local = [Reflection.AssemblyName]::GetAssemblyName($interop)
    # Isolate metadata inspection so neither the source file nor an assembly identity
    # stays loaded in the installer process across upgrades.
    Assert-NoLinks $hostDll
    Assert-NoLinks $interopInspector
    $hostDll = (Get-Item -LiteralPath $hostDll).FullName
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
    $info.Arguments = '-NoProfile -NonInteractive -File "{0}" -HostDll "{1}" -ReferenceName TCatSysManagerLib' -f $interopInspector, $hostDll
    $info.UseShellExecute = $false; $info.CreateNoWindow = $true; $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true
    $info.EnvironmentVariables.Remove('PSModulePath')
    $process = [Diagnostics.Process]::Start($info)
    try {
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        $process.WaitForExit()
        if ($process.ExitCode -ne 0 -or $stdout.GetAwaiter().GetResult() -cne $local.FullName) { throw 'Installed TwinCAT interop assembly identity does not match the host build.' }
    } finally { $process.Dispose() }
}
function Get-TreeDigest([string]$path) {
    $files = @(Get-ChildItem -LiteralPath $path -Force -File -Recurse | Sort-Object FullName)
    $entries = foreach ($f in $files) { if ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked payload rejected.' }; "$($f.FullName.Substring($path.Length).ToLowerInvariant())|$((Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash)" }
    foreach ($d in @(Get-ChildItem -LiteralPath $path -Force -Directory -Recurse)) { if ($d.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked payload rejected.' } }
    return ($entries -join "`n")
}
function Assert-ExtensionSnapshot([string]$versionDir, [string]$interop, [string]$targetId, [string]$version) {
    $source = Join-Path $versionDir 'application/host/x86'
    $snapshot = Join-Path $versionDir 'extension'
    Assert-NoLinks $snapshot
    $sourceFiles = @(Get-ChildItem -LiteralPath $source -Recurse -File -Force)
    $snapshotFiles = @(Get-ChildItem -LiteralPath $snapshot -Recurse -File -Force)
    if ($snapshotFiles.Count -ne $sourceFiles.Count + 3) { throw 'Extension snapshot inventory mismatch.' }
    foreach ($f in $sourceFiles) {
        $relative = $f.FullName.Substring($source.Length + 1)
        $copy = Join-Path $snapshot $relative
        if (-not (Test-Path -LiteralPath $copy -PathType Leaf) -or (Get-FileHash -LiteralPath $copy).Hash -cne (Get-FileHash -LiteralPath $f.FullName).Hash) { throw 'Extension snapshot modified.' }
    }
    if ((Get-Content (Join-Path $snapshot '.assistant-owner') -Raw) -cne "$targetId`n$version`n") { throw 'Extension ownership marker mismatch.' }
    if ((Get-FileHash -LiteralPath (Join-Path $snapshot 'TCatSysManagerLib.dll')).Hash -cne (Get-FileHash -LiteralPath $interop).Hash) { throw 'Installed interop changed; review required.' }
    $selection = Get-Content (Join-Path $snapshot 'assistant-installation.json') -Raw | ConvertFrom-Json
    if ($selection.schemaVersion -ne 1 -or $selection.targetId -cne $targetId -or $selection.version -cne $version -or $selection.applicationRoot -cne (Join-Path $versionDir 'application')) { throw 'Invalid application selection.' }
    $null = Get-TreeDigest $snapshot
}
function Assert-HostClosed([string]$hostRoot) {
    $executable = Join-Path $hostRoot 'Common7/IDE/TcXaeShell.exe'
    foreach ($process in @(Get-Process -Name TcXaeShell -ErrorAction SilentlyContinue)) {
        if (-not $process.Path -or [string]::Equals($process.Path,$executable,[StringComparison]::OrdinalIgnoreCase)) { throw 'Close the selected TcXaeShell and retry; the installer will not close it.' }
    }
}
function Assert-UninstallTree([IO.DirectoryInfo]$root) {
    # Inspect each entry before descending so the scan never follows a junction.
    $directories = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $directories.Push($root)
    while ($directories.Count) {
        foreach ($entry in @(Get-ChildItem -LiteralPath $directories.Pop().FullName -Force)) {
            if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse point refused: $($entry.FullName)" }
            if ($entry.PSIsContainer) { $directories.Push($entry) }
        }
    }
}
function Initialize-UninstallNative {
    if ('TwinCatAssistant.Installer.UninstallRoot' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace TwinCatAssistant.Installer
{
    public sealed class UninstallRoot : IDisposable
    {
        private const uint Read = 0x80000000, Write = 0x40000000, Delete = 0x10000, Traverse = 0x20;
        private const uint ShareRead = 1, ShareWrite = 2, ShareDelete = 4;
        private const uint OpenExisting = 3, CreateNew = 1;
        private const uint BackupSemantics = 0x02000000, OpenReparsePoint = 0x00200000;
        private const uint DirectoryAttribute = 0x10, ReparseAttribute = 0x400;
        private const uint VolumeNameGuid = 1, FileDispositionInfo = 4;
        private const StringComparison PathComparison = StringComparison.OrdinalIgnoreCase;

        [StructLayout(LayoutKind.Sequential)]
        private struct FileInformation
        {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
            public uint VolumeSerial, SizeHigh, SizeLow, LinkCount, IndexHigh, IndexLow;

            public bool SameFile(FileInformation other)
            {
                return VolumeSerial == other.VolumeSerial && IndexHigh == other.IndexHigh && IndexLow == other.IndexLow;
            }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security,
            uint creation, uint flags, IntPtr template);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        private static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder path, uint size, uint flags);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation information);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetFileInformationByHandle(SafeFileHandle file, uint type, ref byte information, uint size);

        private static Win32Exception FileError(string path, int error)
        {
            return new Win32Exception(error, path + ": " + new Win32Exception(error).Message);
        }

        private static string FinalPath(SafeFileHandle handle)
        {
            StringBuilder buffer = new StringBuilder(512);
            uint length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, VolumeNameGuid);
            if (length >= buffer.Capacity)
            {
                buffer.EnsureCapacity(checked((int)length + 1));
                length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, VolumeNameGuid);
            }
            if (length == 0) throw new Win32Exception(Marshal.GetLastWin32Error());
            if (length >= buffer.Capacity) throw new IOException("Volume path changed while resolving it.");
            return buffer.ToString().TrimEnd('\\');
        }

        public static string ResolveVolumePath(string path)
        {
            string absolute = Path.GetFullPath(path);
            string drive = Path.GetPathRoot(absolute);
            string candidate = absolute.TrimEnd('\\');
            string tail = "";
            while (true)
            {
                string probe = candidate.Length < drive.Length ? drive : candidate;
                using (SafeFileHandle handle = CreateFileW(probe, 0, ShareRead | ShareWrite | ShareDelete,
                    IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero))
                {
                    if (!handle.IsInvalid) return FinalPath(handle) + tail;
                    int error = Marshal.GetLastWin32Error();
                    if ((error != 2 && error != 3) || probe == drive) throw FileError(probe, error);
                }
                // A dangling junction is not a missing path component.
                using (SafeFileHandle entry = CreateFileW(probe, 0, ShareRead | ShareWrite | ShareDelete,
                    IntPtr.Zero, OpenExisting, BackupSemantics | OpenReparsePoint, IntPtr.Zero))
                {
                    if (!entry.IsInvalid) throw new IOException("Cannot resolve protected path: " + probe);
                    int error = Marshal.GetLastWin32Error();
                    if (error != 2 && error != 3) throw FileError(probe, error);
                }
                int separator = candidate.LastIndexOf('\\');
                string name = candidate.Substring(separator + 1).TrimEnd(' ', '.');
                if (name.Length == 0) throw new IOException("Invalid protected path: " + path);
                tail = "\\" + name + tail;
                candidate = candidate.Substring(0, separator);
            }
        }

        private sealed class Entry : IDisposable
        {
            private readonly SafeFileHandle handle;
            private readonly FileInformation identity;
            public string VolumePath { get; private set; }
            public bool IsDirectory { get { return (identity.Attributes & DirectoryAttribute) != 0; } }

            private Entry(SafeFileHandle handle, string path)
            {
                this.handle = handle;
                if (!GetFileInformationByHandle(handle, out identity)) throw new Win32Exception(Marshal.GetLastWin32Error());
                if ((identity.Attributes & ReparseAttribute) != 0) throw new IOException("Reparse point refused: " + path);
                VolumePath = FinalPath(handle);
                if (path.StartsWith(@"\\?\Volume{", PathComparison) && !VolumePath.Equals(path, PathComparison))
                    throw new IOException("Install root must use canonical directory names: " + path);
            }

            public static Entry Open(string path, uint access, uint share, uint creation = OpenExisting, bool optional = false)
            {
                SafeFileHandle handle = CreateFileW(path, access, share, IntPtr.Zero, creation,
                    BackupSemantics | OpenReparsePoint, IntPtr.Zero);
                try
                {
                    if (!handle.IsInvalid) return new Entry(handle, path);
                    int error = Marshal.GetLastWin32Error();
                    if (optional && error == 2) { handle.Dispose(); return null; }
                    throw FileError(path, error);
                }
                catch { handle.Dispose(); throw; }
            }

            public void Verify()
            {
                FileInformation current;
                if (!GetFileInformationByHandle(handle, out current)) throw new Win32Exception(Marshal.GetLastWin32Error());
                if (!identity.SameFile(current) || (current.Attributes & ReparseAttribute) != 0 ||
                    !VolumePath.Equals(FinalPath(handle), PathComparison))
                    throw new IOException("Uninstall entry changed: " + VolumePath);
            }

            public bool IsSameFile(Entry other) { return identity.SameFile(other.identity); }

            public string ReadText()
            {
                if (IsDirectory || identity.LinkCount != 1) throw new IOException("Expected a regular file: " + VolumePath);
                using (var stream = new FileStream(new SafeFileHandle(handle.DangerousGetHandle(), false), FileAccess.Read))
                using (var reader = new StreamReader(stream)) return reader.ReadToEnd();
            }

            public void WriteBytes(byte[] contents)
            {
                using (var stream = new FileStream(new SafeFileHandle(handle.DangerousGetHandle(), false), FileAccess.Write))
                    stream.Write(contents, 0, contents.Length);
            }

            public void Remove()
            {
                Verify();
                byte disposition = 1;
                if (!SetFileInformationByHandle(handle, FileDispositionInfo, ref disposition, 1))
                    throw FileError(VolumePath, Marshal.GetLastWin32Error());
                Dispose();
            }

            public void Dispose() { handle.Dispose(); }
        }

        private readonly List<Entry> ancestors = new List<Entry>();
        private readonly Dictionary<string, Entry> entries = new Dictionary<string, Entry>(StringComparer.OrdinalIgnoreCase);
        private readonly List<Entry> cleanup = new List<Entry>();
        private Entry root, journal;
        public string VolumePath { get { return root.VolumePath; } }

        public static UninstallRoot Pin(string path)
        {
            var result = new UninstallRoot();
            try
            {
                string drive = Path.GetPathRoot(path + "\\");
                // Open each component from its pinned parent without FILE_SHARE_DELETE.
                // FILE_TRAVERSE makes these handles participate in Windows share checks.
                Entry parent = Entry.Open(drive, Traverse, ShareRead);
                result.ancestors.Add(parent);
                if (!parent.IsDirectory || parent.VolumePath.IndexOf('\\', 4) >= 0)
                    throw new IOException("An absolute local install root on a physical drive is required.");
                if (path.Length < drive.Length) throw new IOException("Refusing to uninstall from a system directory.");
                string[] names = path.Substring(drive.Length).Split('\\');
                for (int i = 0; i < names.Length; i++)
                {
                    bool last = i == names.Length - 1;
                    parent = Entry.Open(parent.VolumePath + "\\" + names[i], last ? Delete : Traverse, ShareRead);
                    if (last) result.root = parent;
                    else result.ancestors.Add(parent);
                    if (!parent.IsDirectory) throw new IOException("Install root must be a directory: " + path);
                }
                return result;
            }
            catch { result.Dispose(); throw; }
        }

        public void CaptureTree()
        {
            root.Verify();
            Entry installLock = Entry.Open(VolumePath + @"\.lock", Read | Write | Delete, 0, OpenExisting, true);
            if (installLock != null)
            {
                entries.Add(".lock", installLock);
                if (installLock.IsDirectory) throw new IOException("Expected a regular file: .lock");
            }
            var pending = new Stack<Entry>();
            pending.Push(root);
            while (pending.Count != 0)
            {
                Entry directory = pending.Pop();
                foreach (string path in Directory.EnumerateFileSystemEntries(directory.VolumePath))
                {
                    string relative = path.Substring(VolumePath.Length + 1);
                    if (relative.Equals("transaction.pending", PathComparison))
                        throw new IOException("Interrupted transaction requires manual recovery; see transaction.pending.");
                    if (relative.Equals(".lock", PathComparison))
                    {
                        if (installLock == null) throw new IOException("Install lock appeared during preflight.");
                        continue;
                    }
                    Entry entry = Entry.Open(path, Delete, ShareRead);
                    try { entries.Add(relative, entry); }
                    catch { entry.Dispose(); throw; }
                    if (entry.IsDirectory) pending.Push(entry);
                    if (!relative.Equals(".assistant-install-root", PathComparison) &&
                        !relative.Equals("state.json", PathComparison)) cleanup.Add(entry);
                }
            }
        }

        public string RequireDirectory(string relative)
        {
            Entry directory;
            if (!entries.TryGetValue(relative, out directory) || !directory.IsDirectory)
                throw new IOException("Required retained directory is missing: " + relative);
            directory.Verify();
            return directory.VolumePath;
        }

        public string ReadMetadata(string relative)
        {
            Entry pinned;
            if (!entries.TryGetValue(relative, out pinned)) return null;
            if (pinned.IsDirectory) throw new IOException("Expected a regular file: " + relative);
            pinned.Verify();
            using (Entry reader = Entry.Open(pinned.VolumePath, Read, ShareRead | ShareDelete))
            {
                if (!pinned.IsSameFile(reader)) throw new IOException("Uninstall metadata changed: " + relative);
                return reader.ReadText();
            }
        }

        public static string ReadLiveMetadata(string path)
        {
            using (Entry reader = Entry.Open(path, Read, ShareRead)) return reader.ReadText();
        }

        public void CreateJournal(byte[] contents)
        {
            root.Verify();
            journal = Entry.Open(VolumePath + @"\transaction.pending", Write | Delete, 0, CreateNew);
            journal.WriteBytes(contents);
        }

        public void RemoveJournal() { journal.Remove(); }

        public void Remove()
        {
            root.Verify();
            // Parents are captured before their children. Delete each child through its original handle.
            for (int i = cleanup.Count - 1; i >= 0; i--) cleanup[i].Remove();
            foreach (string path in Directory.EnumerateFileSystemEntries(VolumePath))
            {
                string name = path.Substring(VolumePath.Length + 1);
                if (!name.Equals("transaction.pending", PathComparison) &&
                    !(name.Equals(".lock", PathComparison) && entries.ContainsKey(".lock")) &&
                    !name.Equals(".assistant-install-root", PathComparison) && !name.Equals("state.json", PathComparison))
                    throw new IOException("Install root changed during uninstall: " + path);
            }
            Entry installLock;
            if (entries.TryGetValue(".lock", out installLock)) installLock.Remove();
            entries[".assistant-install-root"].Remove();
            entries["state.json"].Remove();
            RemoveJournal();
            root.Remove();
        }

        public void Dispose()
        {
            if (journal != null) journal.Dispose();
            foreach (Entry entry in entries.Values) entry.Dispose();
            if (root != null) root.Dispose();
            for (int i = ancestors.Count - 1; i >= 0; i--) ancestors[i].Dispose();
        }
    }
}
'@
}
function Assert-UninstallRoot([string]$volumePath, [string]$hostRoot, [string[]]$stateRoots) {
    $comparison = [StringComparison]::OrdinalIgnoreCase
    # The default application root is a child of Program Files.
    foreach ($path in @($env:ProgramW6432, $env:ProgramFiles,
                        [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'), [Environment]::GetFolderPath('ProgramFiles'),
                        [Environment]::GetFolderPath('ProgramFilesX86'))) {
        if ($path) {
            $systemPath = [TwinCatAssistant.Installer.UninstallRoot]::ResolveVolumePath($path)
            if ($volumePath.Equals($systemPath, $comparison) -or $systemPath.StartsWith($volumePath + '\', $comparison)) {
                throw 'Refusing to uninstall from a system directory.'
            }
        }
    }
    $protected = @($hostRoot) + $stateRoots
    foreach ($local in @($env:LOCALAPPDATA, [Environment]::GetFolderPath('LocalApplicationData'))) {
        if ($local) { $protected += Join-Path $local 'TwinCatAssistant' }
    }
    foreach ($path in $protected) {
        if (-not $path) { continue }
        $absolute = [TwinCatAssistant.Installer.UninstallRoot]::ResolveVolumePath($path)
        if ($volumePath.Equals($absolute, $comparison) -or $volumePath.StartsWith($absolute + '\', $comparison) -or
            $absolute.StartsWith($volumePath + '\', $comparison)) { throw 'Install root overlaps the host or persistent user data.' }
    }
}
function Assert-UninstallSelection([string]$owner, [string]$selector, [string]$targetId, [string]$version,
                                   [string]$application, [string]$volumePath) {
    if ($owner -cne "$targetId`n$version`n") { throw 'Extension ownership marker mismatch.' }
    if (-not $selector) { throw 'Missing application selection for this install root.' }
    $selection = $selector | ConvertFrom-Json
    $comparison = [StringComparison]::OrdinalIgnoreCase
    if (($selection.schemaVersion -isnot [int] -and $selection.schemaVersion -isnot [long]) -or $selection.schemaVersion -ne 1 -or
        $selection.targetId -isnot [string] -or $selection.targetId -cne $targetId -or
        $selection.version -isnot [string] -or $selection.version -cne $version -or
        $selection.applicationRoot -isnot [string] -or -not $application.Equals($selection.applicationRoot, $comparison) -or
        -not $volumePath.Equals([TwinCatAssistant.Installer.UninstallRoot]::ResolveVolumePath($selection.applicationRoot), $comparison)) {
        throw 'Invalid application selection for this install root.'
    }
}
function Remove-HostInstallation([string]$installRoot, [string]$hostRoot, [string]$extension, [string]$marker,
                                 [string]$targetId, [string]$policyStateRoot, [string]$injectFailure) {
    Initialize-UninstallNative
    $root = [TwinCatAssistant.Installer.UninstallRoot]::Pin($installRoot)
    try {
        Assert-UninstallRoot $root.VolumePath $hostRoot @($policyStateRoot)
        Assert-HostClosed $hostRoot
        $root.CaptureTree()
        if ($root.ReadMetadata('.assistant-install-root') -cne 'TwinCatAssistant installation v1') {
            throw 'Refusing unowned installation root.'
        }
        $state = $root.ReadMetadata('state.json') | ConvertFrom-Json
        if (-not $state -or $state.current -isnot [string] -or $state.current -cnotmatch '^[0-9A-Za-z][0-9A-Za-z.+-]*\z' -or
            $state.current.EndsWith('.')) { throw 'Invalid installed version.' }
        if ($state.targetId -isnot [string] -or $state.targetId -cne $targetId -or $state.hostRoot -isnot [string] -or
            -not [string]::Equals($state.hostRoot, $hostRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Installation belongs to another host.' }
        if ($state.PSObject.Properties['policyStateRoot']) { Assert-UninstallRoot $root.VolumePath $hostRoot @($state.policyStateRoot) }

        $versionDir = "versions\$($state.current)"
        $expectedApplication = Join-Path $installRoot "$versionDir\application"
        $applicationVolume = $root.RequireDirectory("$versionDir\application")
        $null = $root.RequireDirectory("$versionDir\extension")
        Assert-UninstallSelection ($root.ReadMetadata("$versionDir\extension\.assistant-owner")) `
            ($root.ReadMetadata("$versionDir\extension\assistant-installation.json")) $targetId $state.current $expectedApplication $applicationVolume

        $old = $null
        # Inspect the directory entry itself, including an extension junction with a missing target.
        $extensionName = Split-Path -Leaf $extension
        $installed = Get-ChildItem -LiteralPath (Split-Path -Parent $extension) -Force | Where-Object { $_.Name -ieq $extensionName }
        if ($installed) {
            Assert-NoLinks $extension
            if ($installed -isnot [IO.DirectoryInfo]) { throw 'Installed extension must be a directory.' }
            Assert-UninstallTree $installed
            Assert-UninstallSelection ([TwinCatAssistant.Installer.UninstallRoot]::ReadLiveMetadata((Join-Path $extension '.assistant-owner'))) `
                ([TwinCatAssistant.Installer.UninstallRoot]::ReadLiveMetadata((Join-Path $extension 'assistant-installation.json'))) `
                $targetId $state.current $expectedApplication $applicationVolume
            $old = Join-Path $hostRoot ('.assistant-old-' + [guid]::NewGuid().ToString('N'))
        }

        Assert-HostClosed $hostRoot
        $markerFile = Get-Item -LiteralPath $marker -Force
        $markerTime = $markerFile.LastWriteTimeUtc
        $journalData = @{ action='Uninstall'; hostRoot=$hostRoot; extension=$extension; old=$old; marker=$marker; markerTimeUtc=$markerTime }
        $root.CreateJournal([Text.Encoding]::UTF8.GetBytes(($journalData | ConvertTo-Json)))
        $movedOld = $false
        try {
            if ($old) { [IO.Directory]::Move($extension, $old); $movedOld = $true }
            if ($injectFailure -eq 'after-swap') { throw 'Injected failure.' }
            $markerFile.LastWriteTimeUtc = [DateTime]::UtcNow
        } catch {
            if ($movedOld) { [IO.Directory]::Move($old, $extension) }
            if ((Get-Item -LiteralPath $marker -Force).LastWriteTimeUtc -ne $markerTime) { $markerFile.LastWriteTimeUtc = $markerTime }
            $root.RemoveJournal()
            throw
        }
        # Leave the journal and ownership records available if irreversible cleanup fails.
        if ($old) { [IO.Directory]::Delete($old, $true) }
        $root.Remove()
    } finally { $root.Dispose() }
}
function Invoke-HostTransaction {
    param([ValidateSet('Install','Rollback','Uninstall')][string]$Action,[string]$InstallRoot,[string]$HostRoot,[string]$Interop,[string]$Package,[object]$Target,[string]$InjectFailure,[string]$PolicyStateRoot)
    foreach ($p in @($InstallRoot,$HostRoot)) { if (-not [IO.Path]::IsPathRooted($p)) { throw 'Absolute paths required.' } }
    if ($Action -eq 'Uninstall') {
        if ($InstallRoot -notmatch '^[A-Za-z]:[\\/]') { throw 'An absolute local install root is required.' }
    } elseif (-not [IO.Path]::IsPathRooted($Interop)) { throw 'Absolute paths required.' }
    $hostRoot = (Resolve-Path -LiteralPath $HostRoot).Path.TrimEnd('\')
    Assert-NoLinks $hostRoot
    $installRoot = [IO.Path]::GetFullPath($InstallRoot).TrimEnd('\')
    $extension = Join-Path $hostRoot $Target.payload.installDirectory
    $marker = Join-Path $hostRoot $Target.payload.configurationChangedMarker
    if ($Target.id -cne 'tcxaeshell-x86-tc4024' -or $Target.payload.installMethod -cne 'unpacked-extension-directory' -or $Target.payload.installDirectory -cne 'Common7\IDE\Extensions\TwinCatAssistant.Native.X86' -or $Target.payload.configurationChangedMarker -cne 'Common7\IDE\Extensions\extensions.configurationchanged') { throw 'Unsupported target paths.' }
    if ($installRoot.StartsWith((Join-Path $hostRoot 'Common7\IDE\Extensions') + '\',[StringComparison]::OrdinalIgnoreCase) -or $installRoot -eq (Join-Path $hostRoot 'Common7\IDE\Extensions') -or $installRoot -eq $hostRoot) { throw 'Install root must be outside host extensions.' }
    if (-not (Test-Path -LiteralPath $marker -PathType Leaf)) { throw 'Host configuration marker is missing.' }
    Assert-NoLinks $marker
    $hostLockPath = Join-Path $hostRoot '.twincat-assistant-deployment.lock'
    if ($Action -eq 'Uninstall') {
        if (Test-Path -LiteralPath $hostLockPath) { Assert-NoLinks $hostLockPath }
        $hostLock = [IO.File]::Open($hostLockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try { Remove-HostInstallation $installRoot $hostRoot $extension $marker $Target.id $PolicyStateRoot $InjectFailure }
        finally { $hostLock.Dispose() }
        return
    }
    if (-not (Test-Path -LiteralPath $installRoot)) { New-Item -ItemType Directory -Path $installRoot | Out-Null }
    Assert-NoLinks $installRoot
    $owned = Join-Path $installRoot '.assistant-install-root'
    if (-not (Test-Path -LiteralPath $owned)) {
        if (@(Get-ChildItem -LiteralPath $installRoot -Force).Count) { throw 'Refusing unowned installation root.' }
        [IO.File]::WriteAllText($owned, 'TwinCatAssistant installation v1')
    }
    if ((Get-Content -LiteralPath $owned -Raw) -cne 'TwinCatAssistant installation v1') { throw 'Invalid installation root marker.' }
    if (Test-Path -LiteralPath $hostLockPath) { Assert-NoLinks $hostLockPath }
    $hostLock = [IO.File]::Open($hostLockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    $lock = $null
    $createdVersion = $null; $stage = $null; $journal = $null; $committed = $false; $policySession = $null
    try {
        $lockPath = Join-Path $installRoot '.lock'
        if (Test-Path -LiteralPath $lockPath) { Assert-NoLinks $lockPath }
        $lock = [IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        $journal = Join-Path $installRoot 'transaction.pending'
        if (Test-Path $journal) { throw 'Interrupted transaction requires manual recovery; see transaction.pending.' }
        $statePath = Join-Path $installRoot 'state.json'
        $state = if (Test-Path $statePath) { Get-Content $statePath -Raw | ConvertFrom-Json } else { $null }
        if ($state -and ($state.current -cnotmatch '^[0-9A-Za-z][0-9A-Za-z.+-]*$' -or $state.current.EndsWith('.'))) { throw 'Invalid installed version.' }
        if ($state -and ($state.hostRoot -cne $hostRoot -or $state.targetId -cne $Target.id)) { throw 'Installation belongs to another host.' }
        if ($Action -eq 'Rollback' -and $PolicyStateRoot) {
            $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
            if (-not $state -or -not $state.PSObject.Properties['policyUserSid'] -or -not $state.PSObject.Properties['policyStateRoot'] -or
                 $state.policyUserSid -cne $sid -or -not [string]::Equals($state.policyStateRoot,[IO.Path]::GetFullPath($PolicyStateRoot),[StringComparison]::OrdinalIgnoreCase)) {
                throw 'Rollback must use the same Windows user and native StateRoot recorded by the C1 installation.'
            }
        }
        $versions = Join-Path $installRoot 'versions'
        if (-not (Test-Path $versions)) { New-Item -ItemType Directory $versions | Out-Null }
        Assert-NoLinks $versions
        if (Test-Path $extension) {
            Assert-NoLinks $extension
            if (-not $state -or -not (Test-Path (Join-Path $extension '.assistant-owner'))) { throw 'Existing extension is not owned; refusing overwrite.' }
            $saved = Join-Path $versions "$($state.current)\extension"
            if (-not (Test-Path $saved) -or (Get-TreeDigest $extension) -cne (Get-TreeDigest $saved)) { throw 'Installed extension differs from owned backup; refusing overwrite.' }
        } elseif ($state) { throw 'Managed extension is missing.' }
        if ($Action -eq 'Install') {
            $m = Test-ApplicationPackage $Package
            $payload = Assert-HostPayload $Package
            Assert-Interop (Join-Path $payload 'TwinCatAssistant.IdeHost.dll') $Interop
            $version = $m.version
            if ($version -cnotmatch '^[0-9A-Za-z][0-9A-Za-z.+-]*$' -or $version.EndsWith('.')) { throw 'Invalid version.' }
            $versionDir = Join-Path $versions $version
            if (Test-Path $versionDir) { throw 'Version already exists.' }
            New-Item -ItemType Directory $versionDir | Out-Null
            $createdVersion = $versionDir
            Copy-Item -LiteralPath $Package -Destination (Join-Path $versionDir 'application') -Recurse
            $null = Test-ApplicationPackage (Join-Path $versionDir 'application')
            Copy-Item -LiteralPath $payload -Destination (Join-Path $versionDir 'extension') -Recurse
            Copy-Item -LiteralPath $Interop -Destination (Join-Path $versionDir 'extension/TCatSysManagerLib.dll')
            [IO.File]::WriteAllText((Join-Path $versionDir 'extension/.assistant-owner'),"$($Target.id)`n$version`n")
            $selection = @{schemaVersion=1;targetId=$Target.id;applicationRoot=(Join-Path $versionDir 'application');version=$version}
            [IO.File]::WriteAllText((Join-Path $versionDir 'extension/assistant-installation.json'),($selection | ConvertTo-Json),[Text.UTF8Encoding]::new($false))
        } else {
            if (-not $state -or -not $state.previous -or $state.previous -cnotmatch '^[0-9A-Za-z][0-9A-Za-z.+-]*$') { throw 'No previous version.' }
            $version = [string]$state.previous
            $versionDir = Join-Path $versions $version
            $null = Test-ApplicationPackage (Join-Path $versionDir 'application')
            $payload = Assert-HostPayload (Join-Path $versionDir 'application')
            Assert-Interop (Join-Path $payload 'TwinCatAssistant.IdeHost.dll') $Interop
            if (-not (Test-Path (Join-Path $versionDir 'extension/.assistant-owner'))) { throw 'Previous extension snapshot missing.' }
            if ((Get-FileHash $Interop).Hash -cne (Get-FileHash (Join-Path $versionDir 'extension/TCatSysManagerLib.dll')).Hash) { throw 'Installed interop changed; rollback needs review.' }
        }
        Assert-ExtensionSnapshot $versionDir $Interop $Target.id $version
        $stage = Join-Path $hostRoot ('.assistant-stage-' + [guid]::NewGuid().ToString('N'))
        $old = Join-Path $hostRoot ('.assistant-old-' + [guid]::NewGuid().ToString('N'))
        Copy-Item -LiteralPath (Join-Path $versionDir 'extension') -Destination $stage -Recurse
        if ($InjectFailure -eq 'after-stage') { throw 'Injected staging failure.' }
        if ((Get-TreeDigest $stage) -cne (Get-TreeDigest (Join-Path $versionDir 'extension'))) { throw 'Staged extension verification failed.' }
        $journalData = @{ hostRoot=$hostRoot; extension=$extension; stage=$stage; old=$old; version=$version; policyStateRoot=$PolicyStateRoot; policyRecovery="Use current C1 runtime until completed policy journals and swap are verified" }
        [IO.File]::WriteAllText($journal,($journalData | ConvertTo-Json),[Text.UTF8Encoding]::new($false))
        $movedOld = $false; $movedNew = $false; $markerTime = $null; $bak = $null
        try {
            Assert-HostClosed $hostRoot
            if ($Action -eq 'Rollback' -and $PolicyStateRoot) {
                $currentApplication = Join-Path $versions "$($state.current)/application"
                $policySession = Start-PolicyRollback $currentApplication (Join-Path $versionDir 'application') $PolicyStateRoot $installRoot
                Assert-HostClosed $hostRoot
                if ($policySession -and $policySession.HasExited) { throw 'Policy helper exited before the swap.' }
                if ($policySession -and $InjectFailure -eq 'after-policy') { throw 'Injected failure after policy downgrade.' }
            }
            if (Test-Path $extension) { [IO.Directory]::Move($extension,$old); $movedOld = $true }
            [IO.Directory]::Move($stage,$extension); $movedNew = $true
            if ($InjectFailure -eq 'after-swap') { throw 'Injected failure.' }
            $markerTime = (Get-Item -LiteralPath $marker).LastWriteTimeUtc
            (Get-Item -LiteralPath $marker).LastWriteTimeUtc = [DateTime]::UtcNow
            $newState = @{ targetId=$Target.id;hostRoot=$hostRoot;current=$version;previous=$(if ($state) {$state.current} else {$null}) }
            if ($PolicyStateRoot) {
                $newState.policyUserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
                $newState.policyStateRoot = [IO.Path]::GetFullPath($PolicyStateRoot)
            }
            $tempState = Join-Path $installRoot ('.state-' + [guid]::NewGuid().ToString('N'))
            [IO.File]::WriteAllText($tempState,($newState | ConvertTo-Json),[Text.UTF8Encoding]::new($false))
            if (Test-Path $statePath) { $bak = $tempState + '.bak'; [IO.File]::Replace($tempState,$statePath,$bak) } else { [IO.File]::Move($tempState,$statePath) }
            $committed = $true
        } catch {
            if ($movedNew -and (Test-Path $extension)) { Remove-Item -LiteralPath $extension -Recurse -Force }
            if ($movedOld -and (Test-Path $old)) { [IO.Directory]::Move($old,$extension) }
            if ($markerTime) { (Get-Item -LiteralPath $marker).LastWriteTimeUtc = $markerTime }
            if (Test-Path $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
            if ($policySession) { Stop-PolicyRollback $policySession $false; $policySession = $null }
            Remove-Item -LiteralPath $journal -Force
            if ($Action -eq 'Install' -and (Test-Path -LiteralPath $versionDir)) { Remove-Item -LiteralPath $versionDir -Recurse -Force }
            throw
        }
        # The helper retains all state locks through extension AND selection
        # commit. A completion failure retains the committed recovery journal.
        if ($policySession) { Stop-PolicyRollback $policySession $true; $policySession = $null }
        if ($bak -and (Test-Path $bak)) { Remove-Item -LiteralPath $bak -Force }
        if (Test-Path $old) { Remove-Item -LiteralPath $old -Recurse -Force }
        Remove-Item -LiteralPath $journal -Force
        Write-Output $newState
    } catch {
        # Before the swap/journal, a failed copy or validation must not reserve
        # the new version forever. Retain everything if recovery is pending or
        # if the new selection was already committed.
        if (-not $committed -and (-not $journal -or -not (Test-Path -LiteralPath $journal))) {
            foreach ($candidate in @($stage, $createdVersion)) {
                if ($candidate -and (Test-Path -LiteralPath $candidate)) {
                    $absolute = [IO.Path]::GetFullPath($candidate)
                    $allowed = if ($candidate -eq $stage) { $hostRoot + [IO.Path]::DirectorySeparatorChar + '.assistant-stage-' } else { (Join-Path $installRoot 'versions') + [IO.Path]::DirectorySeparatorChar }
                    if (-not $absolute.StartsWith($allowed, [StringComparison]::OrdinalIgnoreCase)) { throw 'Refusing cleanup outside the transaction roots.' }
                    Assert-NoLinks $absolute
                    Remove-Item -LiteralPath $absolute -Recurse -Force
                }
            }
        }
        throw
    } finally {
        if ($policySession) { $policySession.StandardInput.Close(); $null = $policySession.WaitForExit(10000); $policySession.Dispose() }
        if ($lock) { $lock.Dispose() }; $hostLock.Dispose() }
}
