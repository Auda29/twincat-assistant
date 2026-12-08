param(
    [Parameter(Mandatory)][string]$InstallerPath,
    [switch]$RequireSigned,
    [string]$ExpectedThumbprint,
    [string]$SigningConfig,
    [string]$SignatureReportPath,
    [ValidatePattern('^[0-9a-f]{64}\z')][string]$ExpectedManifestSha256,
    [switch]$PassThru
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/ReleaseArtifactInventory.ps1"
Add-Type -AssemblyName System.IO.Compression
$installer = (Resolve-Path -LiteralPath $InstallerPath).Path
Assert-ReleaseVersionInfo $installer
$verify = @{ VerifyOnly=$true }
if ($SigningConfig) { $verify.SigningConfig = $SigningConfig }
if ($ExpectedThumbprint) { $verify.ExpectedThumbprint = $ExpectedThumbprint; $RequireSigned = $true }
$signatures = @()
if ($RequireSigned) { $signatures += & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" @verify -Path $installer }
# Inspect resources and invoke only the extraction helper in a fresh temp root.
# Never invoke Main/Run, run the installer transaction or inspect a host.
$assembly = [Reflection.Assembly]::LoadFile($installer)
$stream = $assembly.GetManifestResourceStream('payload.zip')
if (-not $stream) { throw 'Installer payload resource is missing.' }
$archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read)
try {
    $entries = @{}
    foreach ($entry in $archive.Entries) {
        $name = $entry.FullName.Replace('\','/')
        if ($name.EndsWith('/')) { continue }
        if ($entries.ContainsKey($name)) { throw "Duplicate installer entry: $name" }
        $entries[$name] = $entry
    }
    $manifestEntry = $entries['package/application-manifest.json']
    if (-not $manifestEntry) { throw 'Embedded application manifest is missing.' }
    $reader = [IO.StreamReader]::new($manifestEntry.Open())
    try { $manifest = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    if ($manifest.schemaVersion -ne 1) { throw 'Unsupported embedded manifest.' }
    $versionReader = $assembly.GetType('Bootstrap').GetMethod('ReadSetupVersion', [Reflection.BindingFlags]'Static,NonPublic')
    if (-not $versionReader -or $versionReader.Invoke($null,@()) -cne $manifest.version) { throw 'Wizard version metadata differs from the application manifest.' }
    $expectedCount = 1
    foreach ($file in $manifest.files) {
        $name = 'package/' + $file.path
        $entry = $entries[$name]
        if (-not $entry -or $entry.Length -ne $file.size) { throw "Missing or wrong-sized embedded file: $name" }
        $content = $entry.Open(); $sha = [Security.Cryptography.SHA256]::Create()
        try { $digest = [BitConverter]::ToString($sha.ComputeHash($content)).Replace('-','').ToLowerInvariant() }
        finally { $sha.Dispose(); $content.Dispose() }
        if ($digest -cne $file.sha256) { throw "Embedded file hash mismatch: $name" }
        $expectedCount++
    }
    $packaged = @($entries.Keys | Where-Object { $_.StartsWith('package/') })
    if ($packaged.Count -ne $expectedCount) { throw 'Embedded application contains unlisted files.' }
    foreach ($name in ($installerScripts + 'host-targets.json')) {
        if (-not $entries.ContainsKey($name)) { throw "Missing installer support file: $name" }
    }
} finally { $archive.Dispose(); $stream.Dispose() }
$extract = $assembly.GetType('Bootstrap').GetMethod('ExtractPayload', [Reflection.BindingFlags]'Static,NonPublic')
if (-not $extract) { throw 'Installer extraction helper is missing.' }
$tempParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$extracted = Join-Path $tempParent ('tc-installer-extraction-' + [guid]::NewGuid().ToString('N'))
try {
    $stream = $assembly.GetManifestResourceStream('payload.zip')
    $parameters = New-Object 'object[]' 2
    $parameters[0] = $stream; $parameters[1] = [string]$extracted
    try { $null = $extract.Invoke($null, $parameters) } finally { $stream.Dispose() }
    . (Join-Path $PSScriptRoot 'installer/HostTransaction.ps1')
    $package = Join-Path $extracted 'package'
    Assert-ReleaseManifestHash $package $ExpectedManifestSha256
    $actual = Test-ApplicationPackage $package
    if ($actual.version -cne $manifest.version -or $actual.files.Count -ne $manifest.files.Count) { throw 'Extracted package identity changed.' }
    Assert-InstallerPackagePayloads $package (Join-Path $extracted 'host-targets.json')
    $binaries = @($packageBinaries | ForEach-Object { Join-Path $package $_ })
    foreach ($file in $binaries) { Assert-ReleaseVersionInfo $file }
    $providers = @(Get-PackagedEngineeringProviders $package)
    if ($RequireSigned) {
        $stagedScripts = @($installerScripts | ForEach-Object { Join-Path $extracted $_ })
        $signedPaths = $binaries + $stagedScripts + $providers
        $signatures += & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" @verify -Path $signedPaths
        Add-ReleaseArtifactIds $signatures $installer $package
    }
    Assert-IdenticalEngineeringProviders $providers
    Write-Host "Installer payload verified: version $($manifest.version), $($manifest.files.Count) application files, all sizes and SHA256 hashes match. Actual EXE extraction and extracted manifest verification passed. Installer Main/Run was not executed."
} finally {
    if ([IO.Path]::GetFullPath((Split-Path $extracted -Parent)) -cne $tempParent -or (Split-Path $extracted -Leaf) -cnotmatch '^tc-installer-extraction-[a-f0-9]{32}$') { throw 'Unexpected extraction cleanup path.' }
    if (Test-Path -LiteralPath $extracted) { Remove-Item -LiteralPath $extracted -Recurse -Force }
}
if ($SignatureReportPath) {
    ConvertTo-Json -InputObject $signatures -Depth 4 -Compress | Set-Content -LiteralPath $SignatureReportPath -Encoding UTF8
}
if ($PassThru) { $signatures }
