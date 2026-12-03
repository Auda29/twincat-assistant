$installerScripts = @(
    'Invoke-Installer.ps1'
    'Invoke-MsiTransaction.ps1'
    'MsiPayload.ps1'
    'HostTransaction.ps1'
    'Inspect-HostInterop.ps1'
    'PackageContract.ps1'
    'RuntimePrerequisites.ps1'
    'PolicyRollback.ps1'
    'NativeProfile.ps1'
    'Get-AssistantHostInventory.ps1'
)
$windowsHostBinaries = @('WindowsHost.exe', 'WindowsHost.dll')
$ideHostBinaries = @('TwinCatAssistant.IdeHost.dll', 'en/TwinCatAssistant.IdeHost.resources.dll')
$packageBinaries = @(
    $windowsHostBinaries | ForEach-Object { "native/WindowsHost/bin/Release/net8.0-windows/$_" }
    $ideHostBinaries | ForEach-Object { "host/x86/$_" }
)
$engineeringProviders = @(
    'runtime/mcp/engineering/native/host/TwinCatMcp.Engineering.Host.dll'
    'host/x86/TwinCatMcp.Engineering.Host.dll'
)

function Get-PackagedEngineeringProviders([string]$Package) {
    $providers = @($engineeringProviders | ForEach-Object { Join-Path $Package $_ })
    if ((Test-Path -LiteralPath (Join-Path $Package 'runtime/mcp/engineering')) -or
        @($providers | Where-Object { Test-Path -LiteralPath $_ }).Count) {
        foreach ($provider in $providers) {
            if (!(Test-Path -LiteralPath $provider -PathType Leaf)) { throw "Missing packaged Engineering provider: $provider" }
        }
        $providers
    }
}

function Assert-IdenticalEngineeringProviders([string[]]$Providers) {
    if ($Providers.Count -and (Get-FileHash -LiteralPath $Providers[0] -Algorithm SHA256).Hash -cne
        (Get-FileHash -LiteralPath $Providers[1] -Algorithm SHA256).Hash) {
        throw 'Packaged Engineering providers must have identical SHA-256 hashes.'
    }
}

function Assert-ReleaseManifestHash([string]$Package, [string]$ExpectedSha256) {
    if (!$ExpectedSha256) { return }
    $actual = (Get-FileHash -LiteralPath (Join-Path $Package 'application-manifest.json') -Algorithm SHA256).Hash
    if ($actual -ine $ExpectedSha256) {
        throw "Extracted application manifest SHA-256 mismatch. Expected $ExpectedSha256, found $actual."
    }
}

function Add-ReleaseArtifactIds($Signatures, [string]$Installer, [string]$Package) {
    $packagePrefix = $Package.TrimEnd('\') + '\'
    foreach ($signature in $Signatures) {
        $ids = @(foreach ($path in $signature.signedFiles) {
            if ($path -ieq $Installer) { [IO.Path]::GetFileName($Installer) }
            elseif ($path.StartsWith($packagePrefix, [StringComparison]::OrdinalIgnoreCase)) {
                'package/' + $path.Substring($packagePrefix.Length).Replace('\', '/')
            } else { 'setup/' + [IO.Path]::GetFileName($path) }
        })
        $signature | Add-Member -NotePropertyName signedArtifactIds -NotePropertyValue $ids
    }
}

function Get-ReleaseNumericVersion([string]$Version) {
    function Get-NumericVersion([string]$Value, [string]$Pattern) {
        if ($Value -notmatch $Pattern) { return }
        $parts = foreach ($index in 1..4) {
            $number = 0
            if ($Matches.ContainsKey($index) -and (![int]::TryParse($Matches[$index], [ref]$number) -or $number -gt 65534)) { return }
            $number
        }
        if (@($parts).Count -eq 4) { $parts -join '.' }
    }
    $numeric = $null
    $props = Join-Path $PSScriptRoot '../native/IdeHost/Host.props'
    if (Test-Path -LiteralPath $props -PathType Leaf) {
        [xml]$xml = Get-Content -LiteralPath $props -Raw
        $fileVersion = $xml.SelectSingleNode('/Project/PropertyGroup/FileVersion')
        if ($fileVersion) { $numeric = Get-NumericVersion $fileVersion.InnerText '^([0-9]+)\.([0-9]+)\.([0-9]+)\.([0-9]+)$' }
    }
    if (!$numeric) { $numeric = Get-NumericVersion $Version '^([0-9]+)\.([0-9]+)\.([0-9]+)(?:[-+].+)?$' }
    if (!$numeric) { $numeric = '0.0.0.0' }
    $numeric
}

function Assert-ReleaseVersionInfo([string]$Path) {
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($Path)
    if ($info.ProductName -cne 'TwinCAT Assistant' -or $info.CompanyName -cne 'Auda29' -or
        [string]::IsNullOrWhiteSpace($info.FileDescription) -or [string]::IsNullOrWhiteSpace($info.FileVersion)) {
        throw "Missing or unexpected PE version information: $Path"
    }
}
