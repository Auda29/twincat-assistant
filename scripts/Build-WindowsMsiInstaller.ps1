[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PackageDirectory,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$DotNetRoot = $env:DOTNET_ROOT,
    [string]$SigningConfig,
    [switch]$RequireSigning
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/installer/HostTransaction.ps1"
. "$PSScriptRoot/ReleaseArtifactInventory.ps1"
. "$PSScriptRoot/ReleaseSigningConfig.ps1"

$signing = @{RequireSigning=$RequireSigning}
if ($PSBoundParameters.ContainsKey('SigningConfig')) { $signing.SigningConfig = $SigningConfig }
$configuredPath = if ($signing.ContainsKey('SigningConfig')) { $SigningConfig } else { $env:TWINCAT_ASSISTANT_SIGNING_CONFIG }
$config = Read-ReleaseSigningConfig $configuredPath
$manifest = Test-ApplicationPackage $PackageDirectory
$targetsPath = Join-Path $PSScriptRoot '../native/host-targets.json'
Assert-InstallerPackagePayloads $PackageDirectory $targetsPath
$productVersion = Get-ReleaseNumericVersion $manifest.version
if (([version]$productVersion).Major -gt 255 -or ([version]$productVersion).Minor -gt 255) {
    throw 'MSI product version major and minor fields must fit in one byte.'
}
# Rebuilding the same package version keeps its Windows Installer product identity.
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $productIdentity = "TwinCAT Assistant MSI $($manifest.architecture) $($manifest.version)"
    $digest = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($productIdentity))
    $productCode = [guid]::new([byte[]]$digest[0..15]).ToString('B')
} finally { $sha.Dispose() }

if (![IO.Path]::IsPathRooted($OutputDirectory)) { throw 'OutputDirectory must be absolute.' }
$fileName = "TwinCAT-Assistant-$($manifest.version)-$($manifest.architecture).msi"
$output = Join-Path $OutputDirectory $fileName
if (Test-Path -LiteralPath $output) { throw 'Refusing to overwrite installer.' }
$dotnet = if ($DotNetRoot) { Join-Path $DotNetRoot 'dotnet.exe' } else { (Get-Command dotnet.exe -CommandType Application).Source }
$project = Join-Path $PSScriptRoot '../native/InstallerMsi/TwinCatAssistant.Installer.wixproj'
$tempParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$work = Join-Path $tempParent ('tc-msi-build-' + [guid]::NewGuid().ToString('N'))
$pending = $null
try {
    $payload = Join-Path $work 'payload'
    $stage = Join-Path $work 'stage'
    $build = Join-Path $work 'out'
    $null = [IO.Directory]::CreateDirectory($payload)
    $null = [IO.Directory]::CreateDirectory($stage)
    $package = Join-Path $payload 'package'
    Copy-Item -LiteralPath $PackageDirectory -Destination $package -Recurse -Force
    $stagedManifest = Test-ApplicationPackage $package
    if ($stagedManifest.version -cne $manifest.version -or $stagedManifest.architecture -cne $manifest.architecture) {
        throw 'Package identity changed during staging.'
    }
    Assert-InstallerPackagePayloads $package $targetsPath
    $providers = @(Get-PackagedEngineeringProviders $package)
    Assert-IdenticalEngineeringProviders $providers
    if ($RequireSigning -or $config['Mode'] -ne 'None') {
        $binaries = @($packageBinaries | ForEach-Object { Join-Path $package $_ }) + $providers
        $null = & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" @signing -Path $binaries -VerifyOnly
    }
    $stagedScripts = @(foreach ($name in $installerScripts) {
        $source = if ($name -eq 'Get-AssistantHostInventory.ps1') { $name } else { "installer/$name" }
        $destination = Join-Path $stage $name
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $source) -Destination $destination
        $destination
    })
    $null = & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" @signing -Path $stagedScripts
    Copy-Item -LiteralPath $targetsPath -Destination $stage
    $info = @{schemaVersion=1;version=$manifest.version} | ConvertTo-Json -Compress
    [IO.File]::WriteAllText((Join-Path $stage 'setup-info.json'), $info, [Text.UTF8Encoding]::new($false))
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::CreateFromDirectory($payload, (Join-Path $stage 'payload.zip'), 'Optimal', $false)

    & $dotnet build $project --configuration Release --nologo -m:1 /p:RestoreLockedMode=true @(
        "/p:InstallerPlatform=$($manifest.architecture)"
        "/p:ProductVersion=$productVersion"
        "/p:ProductCode=$productCode"
        "/p:PackageVersion=$($manifest.version)"
        "/p:StagingDirectory=$stage"
        "/p:OutputPath=$build/"
        "/p:IntermediateOutputPath=$work/obj/"
        "/p:MSBuildProjectExtensionsPath=$work/restore/"
    ) | Out-Host
    $stagedOutput = Join-Path $build 'TwinCatAssistant.Installer.msi'
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $stagedOutput -PathType Leaf)) { throw 'WiX MSI build failed.' }
    $null = & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" @signing -Path $stagedOutput

    $null = [IO.Directory]::CreateDirectory($OutputDirectory)
    $pending = Join-Path $OutputDirectory ('.' + $fileName + '.' + [guid]::NewGuid().ToString('N') + '.tmp')
    [IO.File]::Move($stagedOutput, $pending)
    Remove-Item -LiteralPath $work -Recurse -Force
    $work = $null
    [IO.File]::Move($pending, $output)
    $pending = $null
    Get-Item -LiteralPath $output
} finally {
    try { if ($pending) { Remove-Item -LiteralPath $pending -Force -ErrorAction Stop } } catch {}
    try { if ($work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction Stop } } catch {}
}
