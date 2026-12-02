$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/ReleaseArtifactInventory.ps1"
. "$PSScriptRoot/installer/HostTransaction.ps1"
$repo = Split-Path $PSScriptRoot -Parent
$tempParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$work = Join-Path $tempParent ('tc-release-signing-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $work
$sign = Join-Path $PSScriptRoot 'Sign-ReleaseArtifact.ps1'
$priorConfig = $env:TWINCAT_ASSISTANT_SIGNING_CONFIG
$env:TWINCAT_ASSISTANT_SIGNING_CONFIG = $null
$certificate = $null
$csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'

function Refuses([scriptblock]$Action, [string]$Message) {
    try { $null = & $Action }
    catch {
        if ($_.Exception.Message -notlike "*$Message*") { throw }
        return
    }
    throw "Expected refusal: $Message"
}
function Compile([string[]]$Arguments) {
    & $csc /nologo @Arguments
    if ($LASTEXITCODE -ne 0) { throw 'Fixture compilation failed.' }
}

try {
    $transaction = Get-Content -LiteralPath "$PSScriptRoot/installer/HostTransaction.ps1" -Raw
    if ($transaction -match '-EncodedCommand|FromBase64String|ReflectionOnlyLoad\(\[IO\.File\]::ReadAllBytes') {
        throw 'Interop inspection uses encoded code or byte-array assembly loading.'
    }
    $source = Join-Path $work 'Interop.cs'
    $matching = Join-Path $work 'TCatSysManagerLib.dll'
    $otherDir = Join-Path $work 'different version'
    $null = New-Item -ItemType Directory -Path $otherDir
    $mismatching = Join-Path $otherDir 'TCatSysManagerLib.dll'
    Set-Content -LiteralPath $source '[assembly:System.Reflection.AssemblyVersion("1.0.0.0")] public class InteropType {}'
    Compile @('/target:library', "/out:$matching", $source)
    Set-Content -LiteralPath $source '[assembly:System.Reflection.AssemblyVersion("2.0.0.0")] public class InteropType {}'
    Compile @('/target:library', "/out:$mismatching", $source)
    Set-Content -LiteralPath $source 'public class HostType { public InteropType Value; }'
    $hostDll = Join-Path $work 'Synthetic Host.dll'
    Compile @('/target:library', "/out:$hostDll", "/reference:$matching", $source)
    Assert-Interop $hostDll $matching
    Refuses { Assert-Interop $hostDll $mismatching } 'identity does not match'
    Refuses { Assert-Interop $matching $matching } 'identity does not match'
    Write-Host 'PASS plaintext interop inspection, exact identity match, mismatched and missing reference rejection.'

    foreach ($name in $windowsHostBinaries) { Assert-ReleaseVersionInfo (Join-Path $repo "native/WindowsHost/bin/Release/net8.0-windows/$name") }
    foreach ($name in $ideHostBinaries) { Assert-ReleaseVersionInfo (Join-Path $repo "native/IdeHost/X86/bin/Release/net472/$name") }
    $assemblyInfo = Join-Path $work 'AssemblyInfo.cs'
    $setup = Join-Path $work 'Setup Fixture.exe'
    $fixtureVersion = 'fixture-beta.1'
    & "$PSScriptRoot/Write-ReleaseAssemblyInfo.ps1" -Kind Setup -Version $fixtureVersion -Path $assemblyInfo
    Compile @('/target:winexe', "/out:$setup", '/reference:System.Web.Extensions.dll', '/reference:System.IO.Compression.dll',
        '/reference:System.IO.Compression.FileSystem.dll', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
        (Join-Path $PSScriptRoot 'installer/Bootstrap.cs'), $assemblyInfo)
    Assert-ReleaseVersionInfo $setup
    $versionInfo = [Diagnostics.FileVersionInfo]::GetVersionInfo($setup)
    [xml]$props = Get-Content -LiteralPath (Join-Path $repo 'native/IdeHost/Host.props') -Raw
    if ($versionInfo.FileVersion -cne $props.SelectSingleNode('/Project/PropertyGroup/FileVersion').InnerText -or
        $versionInfo.ProductVersion -cne $fixtureVersion) { throw 'Setup version metadata differs from its inputs.' }
    $launcher = Join-Path $work 'twincat-knowledge.exe'
    $pin = (Get-Content -LiteralPath (Join-Path $repo 'upstream/knowledge-lock.json') -Raw | ConvertFrom-Json).version
    & "$PSScriptRoot/Write-ReleaseAssemblyInfo.ps1" -Kind Knowledge -Version $pin -Path $assemblyInfo
    Compile @('/target:exe', "/out:$launcher", (Join-Path $PSScriptRoot 'KnowledgeLauncher.cs'), $assemblyInfo)
    Assert-ReleaseVersionInfo $launcher
    $versionInfo = [Diagnostics.FileVersionInfo]::GetVersionInfo($launcher)
    if ($versionInfo.ProductVersion -cne $pin -or $versionInfo.FileVersion -cne (($pin -split '[-+]', 2)[0] + '.0')) {
        throw 'Knowledge launcher version metadata differs from the lock.'
    }
    Write-Host 'PASS PE VersionInfo for native binaries, English satellite, setup stub and Knowledge launcher.'

    $assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($setup))
    $create = $assembly.GetType('Bootstrap').GetMethod('CreatePrivateExtractionDirectory', [Reflection.BindingFlags]'Static,NonPublic')
    $private = [IO.Path]::Combine($work, 'private extraction')
    $null = $create.Invoke($null, @($private))
    $acl = Get-Acl -LiteralPath $private
    $expected = @('S-1-5-18','S-1-5-32-544',[Security.Principal.WindowsIdentity]::GetCurrent().User.Value) | Sort-Object -Unique
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (!$acl.AreAccessRulesProtected -or @($rules | Where-Object {
        $_.IsInherited -or $_.AccessControlType -ne 'Allow' -or $_.FileSystemRights -ne 'FullControl' -or
        $_.InheritanceFlags -ne 'ContainerInherit, ObjectInherit'
    }).Count -or (Compare-Object @($expected) @($rules.IdentityReference.Value | Sort-Object -Unique))) {
        throw 'Extraction directory has unexpected access rules.'
    }
    $exists = $false
    try { $null = $create.Invoke($null, @($private)) }
    catch {
        $cause = $_.Exception.GetBaseException()
        if ($cause -isnot [ComponentModel.Win32Exception] -or $cause.NativeErrorCode -ne 183) { throw }
        $exists = $true
    }
    if (!$exists) { throw 'Extraction directory creation reused an existing directory.' }
    Write-Host 'PASS private extraction ACL and existing-directory refusal.'

    $package = Join-Path $work 'package'
    $files = foreach ($relative in $packageBinaries) {
        $source = if ($relative.StartsWith('host/x86/')) {
            Join-Path $repo ('native/IdeHost/X86/bin/Release/net472/' + $relative.Substring('host/x86/'.Length))
        } elseif ($relative.EndsWith('/twincat-knowledge.exe')) { $launcher }
        else { Join-Path $repo $relative }
        $destination = Join-Path $package $relative
        $null = [IO.Directory]::CreateDirectory((Split-Path $destination -Parent))
        Copy-Item -LiteralPath $source -Destination $destination
        @{path=$relative;size=(Get-Item -LiteralPath $destination).Length;sha256=(Get-FileHash -LiteralPath $destination).Hash.ToLowerInvariant()}
    }
    $vsix = Join-Path $package 'host/x86/extension.vsixmanifest'
    Copy-Item -LiteralPath (Join-Path $repo 'native/IdeHost/X86/source.extension.vsixmanifest') -Destination $vsix
    $files += @{path='host/x86/extension.vsixmanifest';size=(Get-Item -LiteralPath $vsix).Length;sha256=(Get-FileHash -LiteralPath $vsix).Hash.ToLowerInvariant()}
    $orderedPaths = [string[]]@($files.path)
    [Array]::Sort($orderedPaths, [StringComparer]::Ordinal)
    $manifest = @{
        schemaVersion=1;version=$fixtureVersion;platform='win32';architecture='x64'
        files=@(foreach ($relative in $orderedPaths) { $files | Where-Object { $_.path -ceq $relative } })
    }
    $manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $package 'application-manifest.json') -Encoding UTF8
    $output = Join-Path $work 'installer output'
    Refuses { & "$PSScriptRoot/Build-WindowsInstaller.ps1" -PackageDirectory $package -OutputDirectory $output -RequireSigning } 'signing mode is None'
    if (@(Get-ChildItem -LiteralPath $output -Force).Count) { throw 'Required signing failure left a release file.' }
    $built = & "$PSScriptRoot/Build-WindowsInstaller.ps1" -PackageDirectory $package -OutputDirectory $output
    Refuses { & "$PSScriptRoot/Test-WindowsInstallerPayload.ps1" -InstallerPath $built.FullName -RequireSigned } 'NotSigned'
    & powershell.exe -NoProfile -File "$PSScriptRoot/Test-WindowsInstallerPayload.ps1" -InstallerPath $built.FullName
    if ($LASTEXITCODE -ne 0) { throw 'Installer payload verification failed.' }

    $config = Join-Path $work 'signing config.json'
    $unsigned = Join-Path $work 'unsigned & fixture.ps1'
    Set-Content -LiteralPath $unsigned '# Synthetic signing fixture'
    $disabled = & $sign -Mode None -Path $unsigned
    if ($disabled.enabled -or $disabled.mode -cne 'None' -or $disabled.signedFiles.Count) { throw 'None should return disabled metadata.' }
    Refuses { & $sign -Mode None -RequireSigning -Path $unsigned } 'signing mode is None'
    Set-Content -LiteralPath $config '{invalid-json'
    Refuses { & $sign -SigningConfig $config -Path $unsigned } 'could not be read as JSON'
    Set-Content -LiteralPath $config '{"Mode":"Unknown"}'
    Refuses { & $sign -SigningConfig $config -Path $unsigned } 'Unknown signing configuration mode'
    Set-Content -LiteralPath $config '{"Mode":"None","AllowUntrustedRootForTests":true}'
    Refuses { & $sign -SigningConfig $config -Path $unsigned } 'Test-only signature settings are forbidden'

    $hook = Join-Path $work 'external hook.ps1'
    @'
$ErrorActionPreference = 'Stop'
$log, $thumbprint, $files = $args
foreach ($file in $files) {
    Add-Content -LiteralPath $log -Value $file
    if ($thumbprint -ne 'unsigned') {
        $cert = Get-Item -LiteralPath "Cert:/CurrentUser/My/$thumbprint"
        $null = Set-AuthenticodeSignature -LiteralPath $file -Certificate $cert -HashAlgorithm SHA256
    }
}
'@ | Set-Content -LiteralPath $hook
    $log = Join-Path $work 'hook arguments.log'
    function Use-Hook([string]$Thumbprint) {
        @{ Mode='ExternalCommand'; Command=$hook; Arguments=@($log,$Thumbprint) } |
            ConvertTo-Json | Set-Content -LiteralPath $config
    }
    Use-Hook 'unsigned'
    $env:TWINCAT_ASSISTANT_SIGNING_CONFIG = $config
    Refuses { & $sign -Path @($unsigned,$launcher) -RequireSigning } 'NotSigned'
    $received = @(Get-Content -LiteralPath $log)
    if ($received.Count -ne 2 -or $received[0] -cne $unsigned -or $received[1] -cne $launcher) { throw 'External hook received incorrect arguments.' }

    # Keep the synthetic certificate out of trusted stores.
    $certificate = New-SelfSignedCertificate -Type CodeSigningCert -Subject ('CN=TwinCAT Assistant Signing Fixture ' + [guid]::NewGuid()) -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddDays(1)
    Use-Hook $certificate.Thumbprint
    $differentThumbprint = ([guid]::NewGuid().ToString('N') + '00000000')
    Refuses { & $sign -Path $unsigned -AllowUntrustedRootForTests -ExpectedThumbprint $differentThumbprint } 'Unexpected signer thumbprint'
    Refuses { & $sign -Path $unsigned -VerifyOnly } 'Authenticode verification failed'
    Refuses { & $sign -Path $unsigned -VerifyOnly -AllowUntrustedRootForTests } 'RFC 3161 timestamp required'
    Refuses { & $sign -Path $launcher -AllowUntrustedRootForTests } 'RFC 3161 timestamp required'
    Write-Host 'PASS signing modes, external hook arguments, untrusted signature, wrong signer and timestamp refusal.'

    # Intercept gh before the unchanged publisher's first network call.
    $publishRoot = Join-Path $work 'publish fixture'
    $null = New-Item -ItemType Directory -Path $publishRoot
    $releaseVersion = (Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version
    $commit = ('a' * 40)
    $releaseExe = Join-Path $publishRoot "TwinCAT-Assistant-$releaseVersion-x64-setup.exe"
    [IO.File]::Copy($setup, $releaseExe)
    $provenance = Join-Path $publishRoot 'BUILD_PROVENANCE.json'
    @{
        version=$releaseVersion;sourceCommit=$commit
        signing=@{enabled=$true;mode='ExternalCommand';signerSubject='CN=Synthetic';signerThumbprint='synthetic';timestampAuthority='Synthetic TSA';signedArtifactsCount=15}
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $provenance -Encoding UTF8
    @($releaseExe,$provenance) | ForEach-Object {
        (Get-FileHash -LiteralPath $_).Hash.ToLowerInvariant() + '  ' + [IO.Path]::GetFileName($_)
    } | Set-Content -LiteralPath (Join-Path $publishRoot 'SHA256.txt') -Encoding ASCII
    $mock = Join-Path $work 'mock-publisher.mjs'
    @'
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
process.env.GITHUB_REPOSITORY = 'Auda29/twincat-assistant';
process.env.GITHUB_REF = 'refs/heads/main';
process.env.GITHUB_SHA = 'a'.repeat(40);
childProcess.execFileSync = (tool, args) => {
    if (tool !== 'gh' || args[0] !== 'api' || !args.includes('sha=' + process.env.GITHUB_SHA)) {
        throw new Error('Unexpected first publishing command');
    }
    console.log('Publisher accepted the signing provenance and all checksums');
    process.exit(0);
};
syncBuiltinESMExports();
'@ | Set-Content -LiteralPath $mock -Encoding ASCII
    Push-Location $repo
    try {
        & node --import ([uri]$mock).AbsoluteUri scripts/publish-release.mjs $publishRoot
        if ($LASTEXITCODE -ne 0) { throw 'Publisher rejected the signing provenance.' }
    } finally { Pop-Location }
} finally {
    $env:TWINCAT_ASSISTANT_SIGNING_CONFIG = $priorConfig
    if ($certificate) {
        Remove-Item -LiteralPath "Cert:/CurrentUser/My/$($certificate.Thumbprint)" -DeleteKey
    }
    if ([IO.Path]::GetFullPath((Split-Path $work -Parent)) -cne $tempParent -or (Split-Path $work -Leaf) -cnotmatch '^tc-release-signing-[a-f0-9]{32}$') {
        throw 'Unexpected signing fixture cleanup path.'
    }
    Remove-Item -LiteralPath $work -Recurse -Force
}
