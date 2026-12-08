$installerScripts = @(
    'Invoke-Installer.ps1'
    'Invoke-MsiTransaction.ps1'
    'MsiPayload.ps1'
    'HostTransaction.ps1'
    'HostSelection.ps1'
    'Inspect-HostInterop.ps1'
    'PackageContract.ps1'
    'RuntimePrerequisites.ps1'
    'PolicyRollback.ps1'
    'NativeProfile.ps1'
    'Get-AssistantHostInventory.ps1'
)
$windowsHostBinaries = @('WindowsHost.exe', 'WindowsHost.dll')
$ideHostBinaries = @('TwinCatAssistant.IdeHost.dll', 'en/TwinCatAssistant.IdeHost.resources.dll')
$ideHostDirectories = @('host/x86', 'host/amd64')
$packageBinaries = @(
    $windowsHostBinaries | ForEach-Object { "native/WindowsHost/bin/Release/net8.0-windows/$_" }
    foreach ($directory in $ideHostDirectories) { $ideHostBinaries | ForEach-Object { "$directory/$_" } }
)
$engineeringProviders = @(
    'runtime/mcp/engineering/native/host/TwinCatMcp.Engineering.Host.dll'
    $ideHostDirectories | ForEach-Object { "$_/TwinCatMcp.Engineering.Host.dll" }
)

function Assert-InstallerPackagePayloads([string]$Package, [string]$TargetsPath) {
    $targets = (Get-Content -LiteralPath $TargetsPath -Raw | ConvertFrom-Json).targets
    foreach ($target in @($targets | Where-Object status -CEQ 'alpha-target')) {
        $null = Assert-HostPayload $Package $target
    }
    foreach ($file in $packageBinaries) {
        if (-not (Test-Path -LiteralPath (Join-Path $Package $file) -PathType Leaf)) { throw "Missing packaged binary: $file" }
    }
}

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

function Assert-IdenticalEngineeringProviders([string[]]$Providers, [string]$ReviewedInput) {
    if (-not $Providers.Count -and -not $ReviewedInput) { return }
    $reference = if ($ReviewedInput) { $ReviewedInput } else { $Providers[0] }
    $hash = (Get-FileHash -LiteralPath $reference -Algorithm SHA256).Hash
    foreach ($provider in $Providers) {
        if ((Get-FileHash -LiteralPath $provider -Algorithm SHA256).Hash -cne $hash) {
            throw "Packaged Engineering provider differs from the reference SHA-256: $provider"
        }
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
