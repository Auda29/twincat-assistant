function Assert-MsiDirectoryAncestors([string]$Path) {
    for ($ancestor = [IO.DirectoryInfo]::new($Path); $ancestor; $ancestor = $ancestor.Parent) {
        if (!$ancestor.Exists -or ($ancestor.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Invalid MSI working directory or ancestor: $($ancestor.FullName)"
        }
    }
}

function New-MsiExtractionDirectory {
    $parent = [IO.Path]::GetTempPath()
    Assert-MsiDirectoryAncestors $parent
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    try {
        foreach ($sid in @('S-1-5-18', 'S-1-5-32-544', $identity.User.Value) | Select-Object -Unique) {
            $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
                [Security.Principal.SecurityIdentifier]::new($sid), 'FullControl',
                'ContainerInherit,ObjectInherit', 'None', 'Allow'))
        }
    } finally { $identity.Dispose() }
    $path = Join-Path $parent ('tc-msi-extraction-' + [guid]::NewGuid().ToString('N'))
    if (Test-Path -LiteralPath $path) { throw 'Extraction directory already exists.' }
    [IO.Directory]::CreateDirectory($path, $acl).FullName
}

function Expand-MsiPayload([string]$Zip, [string]$Destination) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $prefix = [IO.Path]::GetFullPath($Destination).TrimEnd('\') + '\'
    $archive = [IO.Compression.ZipFile]::OpenRead($Zip)
    try {
        foreach ($entry in $archive.Entries) {
            $name = $entry.FullName.Replace('\', '/')
            $isDirectory = $name.EndsWith('/')
            $relative = if ($isDirectory) { $name.Substring(0, $name.Length - 1) } else { $name }
            $segments = $relative.Split('/')
            if ($segments[0] -cne 'package' -or ($segments.Count -eq 1 -and !$isDirectory) -or
                @($segments | Where-Object { !$_ -or $_ -match '[\x00-\x1f<>:"|?*]|[. ]$|^(?:con|prn|aux|nul|com[1-9\u00B9\u00B2\u00B3]|lpt[1-9\u00B9\u00B2\u00B3])(?:\.|$)' }).Count) {
                throw "Invalid archive path: $name"
            }
            $target = [IO.Path]::GetFullPath([IO.Path]::Combine($prefix, $relative.Replace('/', '\')))
            if (!$target.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw "Invalid archive path: $name" }
            if ($isDirectory) {
                if ($entry.Length -ne 0) { throw "Archive directory contains file data: $name" }
                $null = [IO.Directory]::CreateDirectory($target)
            } else {
                $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $false)
            }
        }
    } finally { $archive.Dispose() }
}
