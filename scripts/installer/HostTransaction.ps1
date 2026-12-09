Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/PackageContract.ps1"
. "$PSScriptRoot/PolicyRollback.ps1"
$script:interopInspector = Join-Path $PSScriptRoot 'Inspect-HostInterop.ps1'
function Assert-NoLinks([string]$path) {
    $item = Get-Item -LiteralPath $path -Force
    while ($item) { if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse point refused: $($item.FullName)" }; $item = if ($item -is [IO.FileInfo]) { $item.Directory } else { $item.Parent } }
}
function Assert-HostPayload([string]$package, $Target) {
    $payload = Join-Path $package $Target.payload.packageDirectory
    $manifest = Join-Path $payload 'extension.vsixmanifest'
    $assembly = Join-Path $payload 'TwinCatAssistant.IdeHost.dll'
    if (-not (Test-Path -LiteralPath $manifest -PathType Leaf) -or -not (Test-Path -LiteralPath $assembly -PathType Leaf)) { throw "Host payload files are missing for $($Target.id)." }
    [xml]$xml = Get-Content -LiteralPath $manifest -Raw
    $identity = $xml.SelectSingleNode("//*[local-name()='Metadata']/*[local-name()='Identity']")
    $installation = $xml.SelectNodes("//*[local-name()='InstallationTarget']")
    $arch = if ($installation.Count -eq 1) { $installation[0].SelectSingleNode("*[local-name()='ProductArchitecture']") }
    $expected = $Target.payload.vsixInstallationTarget
    if (-not $identity -or $identity.GetAttribute('Id') -cne $Target.payload.identity -or
        -not $arch -or $arch.InnerText -cne $expected.productArchitecture -or
        $installation[0].GetAttribute('Id') -cne $expected.id -or $installation[0].GetAttribute('Version') -cne $expected.versionRange) {
        throw "Invalid VSIX identity or installation target for $($Target.id)."
    }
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
    $info.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "{0}" -HostDll "{1}" -ReferenceName TCatSysManagerLib' -f $interopInspector, $hostDll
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
function Read-ExtensionSelection([string]$selector, [string]$targetId, [string]$version) {
    if ([Text.Encoding]::UTF8.GetByteCount($selector) -gt 65536 -or -not $selector.TrimStart().StartsWith('{')) { throw 'Invalid application selection.' }
    $selection = $selector | ConvertFrom-Json
    if ((@($selection.PSObject.Properties.Name | Sort-Object -CaseSensitive) -join ',') -cne 'applicationRoot,schemaVersion,targetId,version' -or
        ($selection.schemaVersion -isnot [int] -and $selection.schemaVersion -isnot [long]) -or $selection.schemaVersion -ne 1 -or
        $selection.targetId -isnot [string] -or $selection.targetId -cne $targetId -or
        $selection.version -isnot [string] -or $selection.version -cne $version -or
        $selection.applicationRoot -isnot [string]) { throw 'Invalid application selection.' }
    return $selection
}
function Assert-ExtensionSnapshot([string]$versionDir, [string]$interop, $Target, [string]$version, [bool]$CheckInterop = $true) {
    $source = Join-Path (Join-Path $versionDir 'application') $Target.payload.packageDirectory
    $targetId = $Target.id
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
    $snapshotInterop = Join-Path $snapshot 'TCatSysManagerLib.dll'
    if (-not (Test-Path -LiteralPath $snapshotInterop -PathType Leaf)) { throw 'Extension snapshot interop missing.' }
    if ($CheckInterop -and (Get-FileHash -LiteralPath $snapshotInterop).Hash -cne (Get-FileHash -LiteralPath $interop).Hash) { throw 'Installed interop changed; review required.' }
    $selectorPath = Join-Path $snapshot 'assistant-installation.json'
    if (-not (Test-Path -LiteralPath $selectorPath -PathType Leaf) -or (Get-Item -LiteralPath $selectorPath -Force).Length -gt 65536) { throw 'Invalid application selection.' }
    $selection = Read-ExtensionSelection ([IO.File]::ReadAllText($selectorPath)) $targetId $version
    if ($selection.applicationRoot -cne (Join-Path $versionDir 'application')) { throw 'Invalid application selection.' }
    $null = Get-TreeDigest $snapshot
}
function Assert-HostClosed([string]$executable) {
    $name = [IO.Path]::GetFileNameWithoutExtension($executable)
    $fullExecutable = [IO.Path]::GetFullPath($executable)
    foreach ($process in @(Get-Process -Name $name -ErrorAction SilentlyContinue)) {
        $path = $null
        try { $path = $process.Path } catch { $path = $null }
        if (-not $path -or [string]::Equals([IO.Path]::GetFullPath($path), $fullExecutable, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Close the selected TcXaeShell and retry.'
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
        private const uint Read = 0x80000000, Write = 0x40000000, Delete = 0x10000, ListDirectory = 1, Traverse = 0x20, ReadAttributes = 0x80;
        private const uint ShareRead = 1, ShareWrite = 2, ShareDelete = 4;
        private const uint OpenExisting = 3;
        private const uint BackupSemantics = 0x02000000, OpenReparsePoint = 0x00200000;
        private const uint DirectoryAttribute = 0x10, ReparseAttribute = 0x400;
        private const uint VolumeNameGuid = 1, FileRenameInfo = 3, FileDispositionInfo = 4;
        private const uint Synchronize = 0x100000, SynchronousIo = 0x20, OpenForBackupIntent = 0x4000;
        private const uint FileOpen = 1, FileCreate = 2;
        private const int FileNotFound = 2, PathNotFound = 3, AccessDenied = 5, NoMoreFiles = 18;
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

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct FindData
        {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
            public uint SizeHigh, SizeLow, Reserved0, Reserved1;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string FileName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)]
            public string AlternateFileName;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct UnicodeString
        {
            public ushort Length, MaximumLength;
            public IntPtr Buffer;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ObjectAttributes
        {
            public int Length;
            public IntPtr RootDirectory, ObjectName;
            public uint Attributes;
            public IntPtr SecurityDescriptor, SecurityQualityOfService;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IoStatusBlock
        {
            public IntPtr Status, Information;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security,
            uint creation, uint flags, IntPtr template);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        private static extern IntPtr FindFirstFileW(string path, out FindData data);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        private static extern bool FindNextFileW(IntPtr search, out FindData data);
        [DllImport("kernel32.dll")]
        private static extern bool FindClose(IntPtr search);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        private static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder path, uint size, uint flags);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        private static extern uint QueryDosDeviceW(string deviceName, StringBuilder targetPath, uint capacity);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation information);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetFileInformationByHandle(SafeFileHandle file, uint type, ref byte information, uint size);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetFileInformationByHandle(SafeFileHandle file, uint type, byte[] information, uint size);
        [DllImport("ntdll.dll")]
        private static extern int NtCreateFile(out SafeFileHandle file, uint access, ref ObjectAttributes attributes,
            out IoStatusBlock status, IntPtr allocationSize, uint fileAttributes, uint share, uint disposition,
            uint options, IntPtr extendedAttributes, uint extendedAttributesLength);
        [DllImport("ntdll.dll")]
        private static extern int RtlNtStatusToDosError(int status);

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
            string boundary;
            return ResolveVolumePath(path, false, out boundary);
        }

        public static bool OverlapsProtectedPath(string volumePath, string path)
        {
            string boundary;
            string resolved = ResolveVolumePath(path, true, out boundary);
            return PathsOverlap(volumePath, resolved) || (boundary != null && PathsOverlap(volumePath, boundary));
        }

        public static bool PathsOverlap(string first, string second)
        {
            return first.Equals(second, PathComparison) || first.StartsWith(second + "\\", PathComparison) ||
                second.StartsWith(first + "\\", PathComparison);
        }

        private static bool IsMissing(int error)
        {
            return error == FileNotFound || error == PathNotFound;
        }

        private static IEnumerable<string> EnumerateEntryNames(string directoryVolumePath)
        {
            // .NET Framework path validation rejects volume GUID paths on some Windows versions.
            FindData data;
            IntPtr search = FindFirstFileW(directoryVolumePath + @"\*", out data);
            if (search == new IntPtr(-1))
            {
                int error = Marshal.GetLastWin32Error();
                if (error == FileNotFound) yield break;
                throw FileError(directoryVolumePath, error);
            }
            try
            {
                do
                {
                    if (data.FileName != "." && data.FileName != "..") yield return data.FileName;
                } while (FindNextFileW(search, out data));
                int error = Marshal.GetLastWin32Error();
                if (error != NoMoreFiles) throw FileError(directoryVolumePath, error);
            }
            finally { FindClose(search); }
        }

        private static string InspectProtectedBoundary(string parent, string name)
        {
            string path = parent + "\\" + name;
            FindData data;
            IntPtr search = FindFirstFileW(path, out data);
            if (search == new IntPtr(-1)) throw FileError(path, Marshal.GetLastWin32Error());
            try
            {
                if ((data.Attributes & ReparseAttribute) != 0) throw new IOException("Reparse point refused: " + path);
                if ((data.Attributes & DirectoryAttribute) == 0) throw new IOException("Protected path boundary is not a directory: " + path);
                // Use the entry's long name even if the caller supplied a short name.
                return parent + "\\" + data.FileName;
            }
            finally { FindClose(search); }
        }

        private static string ResolveVolumePath(string path, bool allowProtectedBoundary, out string boundary)
        {
            string absolute = Path.GetFullPath(path);
            string drive = Path.GetPathRoot(absolute);
            string candidate = absolute.TrimEnd('\\');
            string tail = "";
            string child = null;
            bool denied = false;
            boundary = null;
            // Windows can grant a zero-access handle to a directory whose DACL denies listing.
            // Protected resolution needs a parent that can enumerate the first inaccessible entry.
            uint access = allowProtectedBoundary ? ListDirectory | ReadAttributes : 0;
            while (true)
            {
                string probe = candidate.Length < drive.Length ? drive : candidate;
                int error;
                using (SafeFileHandle handle = CreateFileW(probe, access, ShareRead | ShareWrite | ShareDelete,
                    IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero))
                {
                    if (!handle.IsInvalid)
                    {
                        string parent = FinalPath(handle);
                        if (!denied) return parent + tail;
                        boundary = InspectProtectedBoundary(parent, child);
                        if (!parent.Equals(FinalPath(handle), PathComparison))
                            throw new IOException("Protected path parent changed while resolving it: " + probe);
                        return boundary + tail.Substring(child.Length + 1);
                    }
                    error = Marshal.GetLastWin32Error();
                }
                if (probe == drive) throw FileError(probe, error);
                if (IsMissing(error))
                {
                    // A dangling junction is not a missing path component.
                    using (SafeFileHandle entry = CreateFileW(probe, 0, ShareRead | ShareWrite | ShareDelete,
                        IntPtr.Zero, OpenExisting, BackupSemantics | OpenReparsePoint, IntPtr.Zero))
                    {
                        if (!entry.IsInvalid) throw new IOException("Cannot resolve protected path: " + probe);
                        error = Marshal.GetLastWin32Error();
                    }
                }
                if (allowProtectedBoundary && error == AccessDenied) denied = true;
                else if (!IsMissing(error)) throw FileError(probe, error);
                int separator = candidate.LastIndexOf('\\');
                child = candidate.Substring(separator + 1).TrimEnd(' ', '.');
                if (child.Length == 0 || child.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                    throw new IOException("Invalid protected path: " + path);
                tail = "\\" + child + tail;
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

            public Entry OpenChild(string name, uint access, uint share, uint disposition = FileOpen)
            {
                // Open the leaf relative to the parent handle, including after a rename.
                string path = VolumePath + "\\" + name;
                var leaf = new UnicodeString { Length = checked((ushort)(name.Length * 2)) };
                leaf.MaximumLength = checked((ushort)(leaf.Length + 2));
                IntPtr objectName = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(UnicodeString)));
                try
                {
                    leaf.Buffer = Marshal.StringToHGlobalUni(name);
                    Marshal.StructureToPtr(leaf, objectName, false);
                    var attributes = new ObjectAttributes
                    {
                        Length = Marshal.SizeOf(typeof(ObjectAttributes)),
                        RootDirectory = handle.DangerousGetHandle(),
                        ObjectName = objectName
                    };
                    SafeFileHandle child;
                    IoStatusBlock statusBlock;
                    int status = NtCreateFile(out child, access | ReadAttributes | Synchronize, ref attributes, out statusBlock,
                        IntPtr.Zero, 0, share, disposition, OpenReparsePoint | OpenForBackupIntent | SynchronousIo,
                        IntPtr.Zero, 0);
                    try
                    {
                        if (status < 0) throw FileError(path, RtlNtStatusToDosError(status));
                        return new Entry(child, path);
                    }
                    catch { if (child != null) child.Dispose(); throw; }
                }
                finally
                {
                    Marshal.FreeHGlobal(leaf.Buffer);
                    Marshal.FreeHGlobal(objectName);
                }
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
                {
                    stream.Position = 0;
                    using (var reader = new StreamReader(stream)) return reader.ReadToEnd();
                }
            }

            public byte[] ReadBytes()
            {
                if (IsDirectory || identity.LinkCount != 1) throw new IOException("Expected a regular file: " + VolumePath);
                using (var stream = new FileStream(new SafeFileHandle(handle.DangerousGetHandle(), false), FileAccess.Read))
                using (var copy = new MemoryStream())
                {
                    stream.Position = 0;
                    stream.CopyTo(copy);
                    return copy.ToArray();
                }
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

            public void Rename(Entry parent, string name)
            {
                Verify();
                parent.Verify();
                string destination = parent.VolumePath + "\\" + name;
                byte[] nameBytes = Encoding.Unicode.GetBytes(destination + "\0");
                // FILE_RENAME_INFO starts with zero (ReplaceIfExists) and a null RootDirectory.
                int lengthOffset = IntPtr.Size * 2;
                int nameOffset = lengthOffset + sizeof(uint);
                byte[] information = new byte[nameOffset + nameBytes.Length];
                BitConverter.GetBytes(nameBytes.Length - sizeof(char)).CopyTo(information, lengthOffset);
                nameBytes.CopyTo(information, nameOffset);
                if (!SetFileInformationByHandle(handle, FileRenameInfo, information, (uint)information.Length))
                    throw FileError(VolumePath, Marshal.GetLastWin32Error());
                VolumePath = destination;
            }

            public void Dispose() { handle.Dispose(); }
        }

        private readonly List<Entry> ancestors = new List<Entry>();
        private readonly Dictionary<string, Entry> entries = new Dictionary<string, Entry>(StringComparer.OrdinalIgnoreCase);
        private readonly List<Entry> cleanup = new List<Entry>();
        private Dictionary<string, Entry> extensionInventory;
        private Entry root, journal;
        private string originalPath;
        public string VolumePath { get { return root.VolumePath; } }

        public static UninstallRoot Pin(string path)
        {
            string drive = Path.GetPathRoot(path + "\\");
            var target = new StringBuilder(32768);
            if (QueryDosDeviceW(drive.TrimEnd('\\'), target, (uint)target.Capacity) == 0)
                throw FileError(drive, Marshal.GetLastWin32Error());
            // SUBST targets are DOS paths even when they point to the root of a volume.
            if (!target.ToString().StartsWith(@"\Device\", PathComparison))
                throw new IOException("An absolute local install root on a physical drive is required.");
            return PinDirectory(path, false);
        }

        public static UninstallRoot PinExtension(string path)
        {
            return PinDirectory(Path.GetFullPath(path), true);
        }

        private static UninstallRoot PinDirectory(string path, bool optional)
        {
            var result = new UninstallRoot { originalPath = path };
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
                    // Rename opens the target parent for write access internally.
                    uint share = optional && !last ? ShareRead | ShareWrite : ShareRead;
                    parent = Entry.Open(parent.VolumePath + "\\" + names[i], last ? Delete : Traverse, share,
                        OpenExisting, last && optional);
                    if (parent == null) { result.Dispose(); return null; }
                    if (last) result.root = parent;
                    else result.ancestors.Add(parent);
                    if (!parent.IsDirectory)
                        throw new IOException((optional ? "Installed extension must be a directory: " :
                            "Install root must be a directory: ") + path);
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
            CaptureEntries(false, null);
        }

        public void CaptureExtension()
        {
            CaptureEntries(true, null);
        }

        private void CaptureEntries(bool extension, Dictionary<string, Entry> expected)
        {
            root.Verify();
            var pending = new Stack<Entry>();
            pending.Push(root);
            while (pending.Count != 0)
            {
                Entry directory = pending.Pop();
                foreach (string name in EnumerateEntryNames(directory.VolumePath))
                {
                    string path = directory.VolumePath + "\\" + name;
                    string relative = path.Substring(VolumePath.Length + 1);
                    if (!extension && relative.Equals("transaction.pending", PathComparison))
                        throw new IOException("Interrupted transaction requires manual recovery; see transaction.pending.");
                    if (!extension && relative.Equals(".lock", PathComparison))
                    {
                        if (!entries.ContainsKey(".lock")) throw new IOException("Install lock appeared during preflight.");
                        continue;
                    }
                    bool recoveryMetadata = !extension && IsRecoveryMetadata(relative);
                    bool selectionMetadata = name.Equals(".assistant-owner", PathComparison) ||
                        name.Equals("assistant-installation.json", PathComparison);
                    uint access = recoveryMetadata || selectionMetadata ? Delete | Read : Delete;
                    Entry entry = directory.OpenChild(name, access, ShareRead);
                    try
                    {
                        Entry prior;
                        if (expected != null && (!expected.TryGetValue(relative, out prior) || !prior.IsSameFile(entry)))
                            throw new IOException("Extension entry changed during uninstall: " + path);
                        entries.Add(relative, entry);
                    }
                    catch { entry.Dispose(); throw; }
                    if (entry.IsDirectory) pending.Push(entry);
                    if (!recoveryMetadata) cleanup.Add(entry);
                }
            }
            if (expected != null && entries.Count != expected.Count)
                throw new IOException("Extension inventory changed during uninstall.");
        }

        private static bool IsRecoveryMetadata(string relative)
        {
            return relative.Equals(".assistant-install-root", PathComparison) ||
                relative.Equals("state.json", PathComparison);
        }

        private Entry GetDirectory(string relative)
        {
            Entry directory;
            if (!entries.TryGetValue(relative, out directory) || !directory.IsDirectory)
                throw new IOException("Required retained directory is missing: " + relative);
            directory.Verify();
            return directory;
        }

        public string RequireDirectory(string relative) { return GetDirectory(relative).VolumePath; }

        public bool IsSelectedDirectory(string relative, string selectionPath)
        {
            Entry directory = GetDirectory(relative);
            using (Entry selected = Entry.Open(selectionPath, 0, ShareRead | ShareWrite | ShareDelete))
                return selected.IsDirectory && directory.VolumePath.Equals(selected.VolumePath, PathComparison) &&
                    directory.IsSameFile(selected);
        }

        public string ReadMetadata(string relative)
        {
            Entry pinned;
            if (!entries.TryGetValue(relative, out pinned)) return null;
            pinned.Verify();
            return pinned.ReadText();
        }

        private void ReleaseEntries()
        {
            foreach (Entry entry in entries.Values) entry.Dispose();
            entries.Clear();
            cleanup.Clear();
        }

        public void MoveExtension(string destination, bool verifyTree)
        {
            destination = Path.GetFullPath(destination);
            string parent = Path.GetDirectoryName(destination);
            if (!originalPath.StartsWith(parent.TrimEnd('\\') + "\\", StringComparison.Ordinal))
                throw new IOException("Extension destination must use a pinned ancestor: " + destination);
            string drive = Path.GetPathRoot(parent);
            int depth = parent.Length == drive.Length ? 0 : parent.Substring(drive.Length).Split('\\').Length;
            Entry targetParent = ancestors[depth];

            // Windows blocks a directory rename while descendant handles are open. Keep the
            // directory pinned and check the same identities when reopening its children.
            extensionInventory = verifyTree ? new Dictionary<string, Entry>(entries, StringComparer.Ordinal) : null;
            ReleaseEntries();
            root.Rename(targetParent, Path.GetFileName(destination));
        }

        public void VerifyMovedExtension()
        {
            CaptureEntries(true, extensionInventory);
            extensionInventory = null;
        }

        public void CreateJournal(byte[] contents)
        {
            root.Verify();
            journal = root.OpenChild("transaction.pending", Read | Write | Delete, 0, FileCreate);
            journal.WriteBytes(contents);
        }

        public void RemoveJournal() { journal.Remove(); }

        public void RemoveExtension()
        {
            root.Verify();
            // Parents are captured before their children. Delete each child through its original handle.
            for (int i = cleanup.Count - 1; i >= 0; i--) cleanup[i].Remove();
            root.Remove();
        }

        public void Remove(bool injectLateFile)
        {
            root.Verify();
            for (int i = cleanup.Count - 1; i >= 0; i--) cleanup[i].Remove();
            foreach (string name in EnumerateEntryNames(VolumePath))
            {
                if (!name.Equals("transaction.pending", PathComparison) &&
                    !(name.Equals(".lock", PathComparison) && entries.ContainsKey(".lock")) &&
                    !name.Equals(".assistant-install-root", PathComparison) && !name.Equals("state.json", PathComparison))
                    throw new IOException("Install root changed during uninstall: " + VolumePath + "\\" + name);
            }
            Entry installLock;
            if (entries.TryGetValue(".lock", out installLock)) installLock.Remove();
            string[] names = { ".assistant-install-root", "state.json", "transaction.pending" };
            Entry[] records = { entries[names[0]], entries[names[1]], journal };
            byte[][] contents = { records[0].ReadBytes(), records[1].ReadBytes(), records[2].ReadBytes() };
            int removed = 0;
            try
            {
                for (; removed < records.Length; removed++) records[removed].Remove();
                if (injectLateFile)
                {
                    using (root.OpenChild(".fixture-late-file", Write, 0, FileCreate)) { }
                }
                root.Remove();
            }
            catch (Exception failure)
            {
                var errors = new List<Exception>();
                // Restore the journal first so it can signal recovery even if another write fails.
                for (int i = removed - 1; i >= 0; i--)
                {
                    try
                    {
                        using (Entry record = root.OpenChild(names[i], Write, 0, FileCreate))
                            record.WriteBytes(contents[i]);
                    }
                    catch (Exception error) { errors.Add(error); }
                }
                if (errors.Count != 0)
                {
                    errors.Insert(0, failure);
                    throw new AggregateException("Uninstall failed and recovery metadata could not be fully restored.", errors);
                }
                throw;
            }
        }

        public void Dispose()
        {
            if (journal != null) journal.Dispose();
            ReleaseEntries();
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
        if ([TwinCatAssistant.Installer.UninstallRoot]::OverlapsProtectedPath($volumePath, $path)) {
            throw 'Install root overlaps the host or persistent user data.'
        }
    }
}
function Assert-UninstallSelection([string]$owner, [string]$selector, [string]$targetId, [string]$version,
                                   [string]$application, $root, [string]$relativeApplication) {
    if ($owner -cne "$targetId`n$version`n") { throw 'Extension ownership marker mismatch.' }
    if (-not $selector) { throw 'Missing application selection for this install root.' }
    $selection = Read-ExtensionSelection $selector $targetId $version
    $comparison = [StringComparison]::OrdinalIgnoreCase
    if (-not $application.Equals($selection.applicationRoot, $comparison) -or
        -not $root.IsSelectedDirectory($relativeApplication, $selection.applicationRoot)) {
        throw 'Invalid application selection for this install root.'
    }
}
function Assert-RecordedPolicyVolumePath([string]$installVolume, $state) {
    # Legacy state relies on the verified non-reparse boundary of the inaccessible policy path without backup privileges.
    if (-not $state.PSObject.Properties['policyStateVolumePath']) { return }
    $volume = $state.policyStateVolumePath
    if ($volume -isnot [string] -or
        $volume -notmatch '^\\\\\?\\Volume\{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}(?:\\(?!\.{1,2}(?:\\|\z))[^\\/:"<>|?*\x00-\x1f]+)*\z') {
        throw 'Invalid recorded policy StateRoot volume path.'
    }
    if ([TwinCatAssistant.Installer.UninstallRoot]::PathsOverlap($installVolume, $volume)) {
        throw 'Install root overlaps the recorded policy StateRoot volume path.'
    }
}
function Assert-InstalledHost($State, [string]$TargetId, [string]$HostId, [string]$HostRoot, [string]$Extension) {
    if ($State.targetId -isnot [string] -or $State.targetId -cne $TargetId -or
        $State.hostRoot -isnot [string] -or $State.hostRoot -ine $HostRoot -or
        ($State.PSObject.Properties['hostId'] -and ($State.hostId -isnot [string] -or $State.hostId -cne $HostId)) -or
        ($State.PSObject.Properties['extensionDirectory'] -and ($State.extensionDirectory -isnot [string] -or $State.extensionDirectory -ine $Extension))) {
        throw 'Installation belongs to another host.'
    }
}

function Remove-HostInstallation([string]$installRoot, [string]$hostRoot, [string]$extension, [string]$marker,
                                 [string]$targetId, [string]$hostId, [string]$executable, [string]$policyStateRoot, [string]$injectFailure) {
    Initialize-UninstallNative
    $root = [TwinCatAssistant.Installer.UninstallRoot]::Pin($installRoot)
    $live = $null
    try {
        Assert-UninstallRoot $root.VolumePath $hostRoot @($policyStateRoot)
        Assert-HostClosed $executable
        $root.CaptureTree()
        if ($root.ReadMetadata('.assistant-install-root') -cne 'TwinCatAssistant installation v1') {
            throw 'Refusing unowned installation root.'
        }
        $state = $root.ReadMetadata('state.json') | ConvertFrom-Json
        if (-not $state -or $state.current -isnot [string] -or $state.current -cnotmatch '^[0-9A-Za-z][0-9A-Za-z.+-]*\z' -or
            $state.current.EndsWith('.')) { throw 'Invalid installed version.' }
        Assert-InstalledHost $state $targetId $hostId $hostRoot $extension
        Assert-RecordedPolicyVolumePath $root.VolumePath $state
        if ($state.PSObject.Properties['policyStateRoot']) { Assert-UninstallRoot $root.VolumePath $hostRoot @($state.policyStateRoot) }

        $versionDir = "versions\$($state.current)"
        $relativeApplication = "$versionDir\application"
        $expectedApplication = Join-Path $installRoot $relativeApplication
        $null = $root.RequireDirectory($relativeApplication)
        $null = $root.RequireDirectory("$versionDir\extension")
        Assert-UninstallSelection ($root.ReadMetadata("$versionDir\extension\.assistant-owner")) `
            ($root.ReadMetadata("$versionDir\extension\assistant-installation.json")) $targetId $state.current $expectedApplication $root $relativeApplication

        $old = $null
        $live = [TwinCatAssistant.Installer.UninstallRoot]::PinExtension($extension)
        if ($live) {
            $live.CaptureExtension()
            $owner = $live.ReadMetadata('.assistant-owner')
            $selector = $live.ReadMetadata('assistant-installation.json')
            Assert-UninstallSelection $owner $selector $targetId $state.current $expectedApplication $root $relativeApplication
            $old = Join-Path $hostRoot ('.assistant-old-' + [guid]::NewGuid().ToString('N'))
        }

        Assert-HostClosed $executable
        $markerFile = Get-Item -LiteralPath $marker -Force
        $markerTime = $markerFile.LastWriteTimeUtc
        $journalData = @{ action='Uninstall'; hostRoot=$hostRoot; extension=$extension; old=$old; marker=$marker; markerTimeUtc=$markerTime }
        $root.CreateJournal([Text.Encoding]::UTF8.GetBytes(($journalData | ConvertTo-Json)))
        $movedOld = $false
        try {
            if ($live) {
                $live.MoveExtension($old, $true)
                $movedOld = $true
                $live.VerifyMovedExtension()
                if ($live.ReadMetadata('.assistant-owner') -cne $owner -or
                    $live.ReadMetadata('assistant-installation.json') -cne $selector) {
                    throw 'Extension metadata changed during uninstall.'
                }
            }
            if ($injectFailure -eq 'after-swap') { throw 'Injected failure.' }
            $markerFile.LastWriteTimeUtc = [DateTime]::UtcNow
        } catch {
            if ($movedOld) { $live.MoveExtension($extension, $false) }
            if ((Get-Item -LiteralPath $marker -Force).LastWriteTimeUtc -ne $markerTime) { $markerFile.LastWriteTimeUtc = $markerTime }
            $root.RemoveJournal()
            throw
        }
        # Leave the journal and ownership records available if irreversible cleanup fails.
        if ($live) { $live.RemoveExtension() }
        $root.Remove($injectFailure -eq 'before-root-delete')
    } finally {
        if ($live) { $live.Dispose() }
        $root.Dispose()
    }
}
function Assert-PolicyRollbackOwner($State, [string]$PolicyStateRoot) {
    if (-not $State -or -not $State.PSObject.Properties['policyUserSid'] -or -not $State.PSObject.Properties['policyStateRoot'] -or
        -not $State.policyUserSid -or -not $State.policyStateRoot) {
        throw 'Rollback requires a per-user policy binding. Fresh machine-wide MSI installations do not record one.'
    }
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    try { $sid = $identity.User.Value } finally { $identity.Dispose() }
    if ($State.policyUserSid -cne $sid -or
        -not [string]::Equals($State.policyStateRoot,[IO.Path]::GetFullPath($PolicyStateRoot),[StringComparison]::OrdinalIgnoreCase)) {
        throw 'Rollback must use the same Windows user and native StateRoot recorded by the C1 installation.'
    }
}

function Invoke-HostTransaction {
    param([ValidateSet('Install','Rollback','Uninstall')][string]$Action,[string]$InstallRoot,[string]$HostRoot,[string]$Interop,[string]$Package,[object]$Target,[string]$InjectFailure,[string]$PolicyStateRoot,[switch]$MachineWide)
    if ($MachineWide -and $Action -eq 'Rollback') { throw 'MachineWide is supported for Install and Uninstall only.' }
    foreach ($p in @($InstallRoot,$HostRoot)) { if (-not [IO.Path]::IsPathRooted($p)) { throw 'Absolute paths required.' } }
    if ($Action -eq 'Uninstall') {
        if ($InstallRoot -notmatch '^[A-Za-z]:[\\/]') { throw 'An absolute local install root is required.' }
    } elseif (-not [IO.Path]::IsPathRooted($Interop)) { throw 'Absolute paths required.' }
    $hostRoot = (Resolve-Path -LiteralPath $HostRoot).Path.TrimEnd('\')
    Assert-NoLinks $hostRoot
    $installRoot = [IO.Path]::GetFullPath($InstallRoot).TrimEnd('\')
    $targetPayload = $Target.payload
    if ($Target.status -cne 'alpha-target' -or $targetPayload.installMethod -cne 'unpacked-extension-directory' -or
        $targetPayload.packageDirectory -cnotmatch '^host/(x86|amd64)\z' -or
        $targetPayload.identity -cnotmatch '^TwinCatAssistant\.Native\.(X86|Amd64)\z' -or
        $targetPayload.installDirectory -cne "Common7\IDE\Extensions\$($targetPayload.identity)" -or
        $targetPayload.configurationChangedMarker -cne 'Common7\IDE\Extensions\extensions.configurationchanged' -or
        $Target.match.executableName -cne 'TcXaeShell.exe' -or $Target.match.registryKey.path -notmatch '^SOFTWARE\\Beckhoff\\(TcXaeShell\\(?:15|17)\.0)\z') { throw 'Unsupported target paths.' }
    $hostId = 'tcxaeshell:' + $Target.match.registryKey.path.Substring('SOFTWARE\Beckhoff\'.Length)
    $executable = Join-Path $hostRoot "Common7\IDE\$($Target.match.executableName)"
    $extension = Join-Path $hostRoot $targetPayload.installDirectory
    $marker = Join-Path $hostRoot $targetPayload.configurationChangedMarker
    if ($installRoot.StartsWith((Join-Path $hostRoot 'Common7\IDE\Extensions') + '\',[StringComparison]::OrdinalIgnoreCase) -or $installRoot -eq (Join-Path $hostRoot 'Common7\IDE\Extensions') -or $installRoot -eq $hostRoot) { throw 'Install root must be outside host extensions.' }
    if (-not (Test-Path -LiteralPath $marker -PathType Leaf)) { throw 'Host configuration marker is missing.' }
    Assert-NoLinks $marker
    $hostLockPath = Join-Path $hostRoot '.twincat-assistant-deployment.lock'
    if ($Action -eq 'Uninstall') {
        if (Test-Path -LiteralPath $hostLockPath) { Assert-NoLinks $hostLockPath }
        $hostLock = [IO.File]::Open($hostLockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try { Remove-HostInstallation $installRoot $hostRoot $extension $marker $Target.id $hostId $executable $PolicyStateRoot $InjectFailure }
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
        $state = if (Test-Path -LiteralPath $statePath) {
            Assert-NoLinks $statePath
            Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
        }
        if ($state -and ($state.current -cnotmatch '^[0-9A-Za-z][0-9A-Za-z.+-]*$' -or $state.current.EndsWith('.'))) { throw 'Invalid installed version.' }
        if ($state) { Assert-InstalledHost $state $Target.id $hostId $hostRoot $extension }
        if ($Action -eq 'Rollback' -and $PolicyStateRoot) {
            Assert-PolicyRollbackOwner $state $PolicyStateRoot
        }
        $policyBinding = @{}
        if ($MachineWide) {
            if ($state -and ($state.PSObject.Properties['policyUserSid'] -or $state.PSObject.Properties['policyStateRoot'] -or
                             $state.PSObject.Properties['policyStateVolumePath'])) {
                if (-not $state.PSObject.Properties['policyUserSid'] -or -not $state.PSObject.Properties['policyStateRoot'] -or
                    $state.policyUserSid -isnot [string] -or $state.policyUserSid -notmatch '^S-1-(?:\d+-)*\d+\z' -or
                    $state.policyStateRoot -isnot [string] -or -not [IO.Path]::IsPathRooted($state.policyStateRoot)) {
                    throw 'Invalid installed policy rollback binding.'
                }
                Initialize-UninstallNative
                $installVolume = [TwinCatAssistant.Installer.UninstallRoot]::ResolveVolumePath($installRoot)
                Assert-RecordedPolicyVolumePath $installVolume $state
                if ([TwinCatAssistant.Installer.UninstallRoot]::OverlapsProtectedPath($installVolume, $state.policyStateRoot)) {
                    throw 'Install root overlaps the recorded policy StateRoot.'
                }
                $policyBinding.policyUserSid = $state.policyUserSid
                $policyBinding.policyStateRoot = $state.policyStateRoot
                if ($state.PSObject.Properties['policyStateVolumePath']) {
                    $policyBinding.policyStateVolumePath = $state.policyStateVolumePath
                }
            }
        } elseif ($PolicyStateRoot) {
            $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
            try { $policyBinding.policyUserSid = $identity.User.Value } finally { $identity.Dispose() }
            $policyBinding.policyStateRoot = [IO.Path]::GetFullPath($PolicyStateRoot)
            Initialize-UninstallNative
            $policyBinding.policyStateVolumePath = [TwinCatAssistant.Installer.UninstallRoot]::ResolveVolumePath($policyBinding.policyStateRoot)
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
            $payload = Assert-HostPayload $Package $Target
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
            if (-not $state -or -not $state.previous -or $state.previous -cnotmatch '^[0-9A-Za-z][0-9A-Za-z.+-]*$' -or $state.previous.EndsWith('.')) { throw 'No previous version.' }
            $currentVersionDir = Join-Path $versions $state.current
            Assert-ExtensionSnapshot $currentVersionDir $Interop $Target $state.current -CheckInterop:$false
            $version = [string]$state.previous
            $versionDir = Join-Path $versions $version
            $null = Test-ApplicationPackage (Join-Path $versionDir 'application')
            $payload = Assert-HostPayload (Join-Path $versionDir 'application') $Target
            Assert-Interop (Join-Path $payload 'TwinCatAssistant.IdeHost.dll') $Interop
            if (-not (Test-Path (Join-Path $versionDir 'extension/.assistant-owner'))) { throw 'Previous extension snapshot missing.' }
            if ((Get-FileHash $Interop).Hash -cne (Get-FileHash (Join-Path $versionDir 'extension/TCatSysManagerLib.dll')).Hash) { throw 'Installed interop changed; rollback needs review.' }
        }
        Assert-ExtensionSnapshot $versionDir $Interop $Target $version
        $stage = Join-Path $hostRoot ('.assistant-stage-' + [guid]::NewGuid().ToString('N'))
        $old = Join-Path $hostRoot ('.assistant-old-' + [guid]::NewGuid().ToString('N'))
        Copy-Item -LiteralPath (Join-Path $versionDir 'extension') -Destination $stage -Recurse
        if ($InjectFailure -eq 'after-stage') { throw 'Injected staging failure.' }
        if ((Get-TreeDigest $stage) -cne (Get-TreeDigest (Join-Path $versionDir 'extension'))) { throw 'Staged extension verification failed.' }
        $journalData = @{ hostRoot=$hostRoot; extension=$extension; stage=$stage; old=$old; version=$version; policyStateRoot=$PolicyStateRoot; policyRecovery="Use current C1 runtime until completed policy journals and swap are verified" }
        [IO.File]::WriteAllText($journal,($journalData | ConvertTo-Json),[Text.UTF8Encoding]::new($false))
        $movedOld = $false; $movedNew = $false; $markerTime = $null; $bak = $null
        try {
            Assert-HostClosed $executable
            if ($Action -eq 'Rollback' -and $PolicyStateRoot) {
                $currentApplication = Join-Path $currentVersionDir 'application'
                $policySession = Start-PolicyRollback $currentApplication (Join-Path $versionDir 'application') $PolicyStateRoot $installRoot $Target.id
                Assert-HostClosed $executable
                if ($policySession -and $policySession.HasExited) { throw 'Policy helper exited before the swap.' }
                if ($policySession -and $InjectFailure -eq 'after-policy') { throw 'Injected failure after policy downgrade.' }
            }
            if (Test-Path $extension) { [IO.Directory]::Move($extension,$old); $movedOld = $true }
            [IO.Directory]::Move($stage,$extension); $movedNew = $true
            if ($InjectFailure -eq 'after-swap') { throw 'Injected failure.' }
            $markerTime = (Get-Item -LiteralPath $marker).LastWriteTimeUtc
            (Get-Item -LiteralPath $marker).LastWriteTimeUtc = [DateTime]::UtcNow
            $newState = $policyBinding + @{ targetId=$Target.id;hostId=$hostId;hostRoot=$hostRoot;extensionDirectory=$extension;current=$version;previous=$(if ($state) {$state.current} else {$null}) }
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
