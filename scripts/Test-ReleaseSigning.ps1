$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/ReleaseArtifactInventory.ps1"
. "$PSScriptRoot/ReleaseTimestamp.ps1"
. "$PSScriptRoot/installer/HostTransaction.ps1"
$repo = Split-Path $PSScriptRoot -Parent
$tempParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$work = Join-Path $tempParent ('tc-release-signing-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $work
$sign = Join-Path $PSScriptRoot 'Sign-ReleaseArtifact.ps1'
$fixtureSignedArtifactCount = 1 + $packageBinaries.Count + $installerScripts.Count + $engineeringProviders.Count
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
function Write-FixtureManifest([string]$Package) {
    $paths = [string[]]@(Get-ChildItem -LiteralPath $Package -File -Recurse | Where-Object {
        $_.FullName -cne (Join-Path $Package 'application-manifest.json')
    } | ForEach-Object { $_.FullName.Substring($Package.Length + 1).Replace('\','/') })
    [Array]::Sort($paths, [StringComparer]::Ordinal)
    @{
        schemaVersion=1;version=$fixtureVersion;platform='win32';architecture='x64'
        files=@(foreach ($relative in $paths) {
            $file = Get-Item -LiteralPath (Join-Path $Package $relative)
            @{path=$relative;size=$file.Length;sha256=(Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()}
        })
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $Package 'application-manifest.json') -Encoding UTF8
}

function Test-InstallerCleanupFailure([string]$PackageDirectory) {
    $cleanupOutput = Join-Path $work 'cleanup failure output'
    $fixtureLock = @{ Path = $null; Handle = $null }
    $priorTemp = $env:TMP

    function New-Item {
        param([string]$ItemType, [string]$Path)

        $item = Microsoft.PowerShell.Management\New-Item @PSBoundParameters
        if ($item.Name -cmatch '^tc-installer-build-[a-f0-9]{32}$') {
            # Allow the payload archive to read the marker while blocking its deletion.
            $fixtureLock.Path = Join-Path $item.FullName 'cleanup.lock'
            [IO.File]::WriteAllText($fixtureLock.Path, 'Installer cleanup fixture')
            $fixtureLock.Handle = [IO.File]::Open($fixtureLock.Path, 'Open', 'Read', 'Read')
        }
        $item
    }

    try {
        $env:TMP = $work
        try {
            $null = & "$PSScriptRoot/Build-WindowsInstaller.ps1" -PackageDirectory $PackageDirectory -OutputDirectory $cleanupOutput
            throw 'Installer build succeeded with a locked staging file.'
        } catch {
            if ($_.Exception -isnot [IO.IOException] -or ($_.Exception.HResult -band 0xffff) -ne 32 -or
                $_.TargetObject.FullName -ne $fixtureLock.Path) { throw }
        }
        if (@(Get-ChildItem -LiteralPath $cleanupOutput -Force).Count) {
            throw 'Installer cleanup failure left a final installer or pending file in the output directory.'
        }
    } finally {
        $env:TMP = $priorTemp
        if ($fixtureLock.Handle) { $fixtureLock.Handle.Dispose() }
    }
    Write-Host 'PASS locked staging file fails installer cleanup without leaving output files.'
}

function Test-TimestampBinding($Certificate) {
    Add-Type -AssemblyName System.Security
    $content = [Security.Cryptography.Pkcs.ContentInfo]::new([Text.Encoding]::ASCII.GetBytes('Timestamp binding fixture'))
    $primary = [Security.Cryptography.Pkcs.SignedCms]::new($content)
    $cmsSigner = [Security.Cryptography.Pkcs.CmsSigner]::new($Certificate)
    $primary.ComputeSignature($cmsSigner)
    $signer = [pscustomobject]@{
        Signature=$primary.SignerInfos[0].GetSignature()
        UnsignedAttributes=[Security.Cryptography.CryptographicAttributeObjectCollection]::new()
        CounterSignerInfos=@()
    }
    $signer | Add-Member -MemberType ScriptMethod -Name GetSignature -Value { return ,$this.Signature }

    $algorithmOid = 0
    foreach ($name in @('SHA256','SHA384','SHA512')) {
        $algorithmOid++
        $hash = [Security.Cryptography.HashAlgorithm]::Create($name)
        try { $imprint = $hash.ComputeHash($signer.GetSignature()) } finally { $hash.Dispose() }
        # TSTInfo with version 1, policy 1.2.3, a SHA-2 imprint, serial 1 and a fixed genTime.
        $imprintInfo = @(0x30,0x0b,0x06,0x09,0x60,0x86,0x48,0x01,0x65,0x03,0x04,0x02,$algorithmOid,0x04,$imprint.Length) + $imprint
        $body = @(0x02,0x01,0x01,0x06,0x02,0x2a,0x03,0x30,$imprintInfo.Length) + $imprintInfo +
            @(0x02,0x01,0x01,0x18,0x0f) + [Text.Encoding]::ASCII.GetBytes('20260101000000Z')
        $content = [Security.Cryptography.Pkcs.ContentInfo]::new(
            [Security.Cryptography.Oid]::new('1.2.840.113549.1.9.16.1.4'), [byte[]](@(0x30,$body.Length) + $body))
        $token = [Security.Cryptography.Pkcs.SignedCms]::new($content)
        $token.ComputeSignature($cmsSigner)
        $signer.UnsignedAttributes = [Security.Cryptography.CryptographicAttributeObjectCollection]::new()
        $null = $signer.UnsignedAttributes.Add([Security.Cryptography.AsnEncodedData]::new('1.3.6.1.4.1.311.3.3.1', $token.Encode()))
        Assert-Rfc3161Timestamp $signer $Certificate 'synthetic timestamp'
    }
    $signer.Signature[0] = $signer.Signature[0] -bxor 1
    Refuses { Assert-Rfc3161Timestamp $signer $Certificate 'synthetic timestamp' } 'messageImprint does not match'
    $signer.Signature[0] = $signer.Signature[0] -bxor 1
    $null = $signer.UnsignedAttributes.Add([Security.Cryptography.AsnEncodedData]::new('1.2.840.113549.1.9.6', [byte[]]@(0x30,0x00)))
    Refuses { Assert-Rfc3161Timestamp $signer $Certificate 'mixed timestamp' } 'Legacy Authenticode countersignatures'
    Write-Host 'PASS RFC 3161 SHA-256, SHA-384 and SHA-512 imprints, mismatched imprint and mixed timestamp refusal.'
}

function Test-SignedInstallerEngineering([string]$Node, $Certificate) {
    # Keep the fixture offline. Real signature policy applies to both Engineering
    # copies. The other test artifacts use the ephemeral certificate created here.
    $fixtureScripts = Join-Path $work 'fixture scripts'
    $null = [IO.Directory]::CreateDirectory((Join-Path $fixtureScripts 'installer'))
    foreach ($name in @('Test-WindowsInstallerPayload.ps1','ReleaseArtifactInventory.ps1','installer/PackageContract.ps1')) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $fixtureScripts $name)
    }
    @'
param([string[]]$Path, [switch]$VerifyOnly)
if (!$VerifyOnly) { throw 'Expected VerifyOnly for the installer fixture.' }
foreach ($file in $Path) {
    if ([IO.Path]::GetFileName($file) -eq 'TwinCatMcp.Engineering.Host.dll') {
        $null = & $env:FIXTURE_RELEASE_SIGNER -Path $file -VerifyOnly
    } else {
        $signature = Get-AuthenticodeSignature -LiteralPath $file
        if ($signature.SignerCertificate.Thumbprint -ne $env:FIXTURE_SIGNER_THUMBPRINT -or
            $signature.Status -notin @('Valid','NotTrusted','UnknownError')) {
            throw "Unexpected synthetic installer signature: $file"
        }
    }
}
[pscustomobject]@{signedFiles=$Path}
'@ | Set-Content -LiteralPath (Join-Path $fixtureScripts 'Sign-ReleaseArtifact.ps1')
    @'
param([string]$UnsignedCopyInstaller, [string]$SignedInstaller, [string]$Report)
$ErrorActionPreference = 'Stop'
$rejected = $false
try {
    & "$PSScriptRoot/Test-WindowsInstallerPayload.ps1" -InstallerPath $UnsignedCopyInstaller -RequireSigned -SignatureReportPath $Report
} catch {
    if ($_.Exception.Message -notlike '*NotSigned*package\host\x86\TwinCatMcp.Engineering.Host.dll') { throw }
    $rejected = $true
}
if (!$rejected -or (Test-Path -LiteralPath $Report)) { throw 'An unsigned x86 Engineering copy passed verification or produced a report.' }
& "$PSScriptRoot/Test-WindowsInstallerPayload.ps1" -InstallerPath $SignedInstaller -RequireSigned -SignatureReportPath $Report
'@ | Set-Content -LiteralPath (Join-Path $fixtureScripts 'Invoke-FixtureVerification.ps1')

    $staging = Join-Path $work 'signed fixture payload'
    $stagedPackage = Join-Path $staging 'package'
    $null = [IO.Directory]::CreateDirectory($staging)
    Copy-Item -LiteralPath $package -Destination $stagedPackage -Recurse
    foreach ($relative in $packageBinaries) {
        $null = Set-AuthenticodeSignature -LiteralPath (Join-Path $stagedPackage $relative) -Certificate $Certificate -HashAlgorithm SHA256
    }
    foreach ($name in $installerScripts) {
        $relative = if ($name -eq 'Get-AssistantHostInventory.ps1') { $name } else { "installer/$name" }
        $destination = Join-Path $staging $name
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $relative) -Destination $destination
        $null = Set-AuthenticodeSignature -LiteralPath $destination -Certificate $Certificate -HashAlgorithm SHA256
    }
    Copy-Item -LiteralPath (Join-Path $repo 'native/host-targets.json') -Destination $staging
    $info = Join-Path $staging 'setup-info.json'
    @{schemaVersion=1;version=$fixtureVersion} | ConvertTo-Json -Compress | Set-Content -LiteralPath $info -Encoding ASCII
    $runtimeProvider, $x86Provider = $engineeringProviders | ForEach-Object { Join-Path $stagedPackage $_ }
    $null = [IO.Directory]::CreateDirectory((Split-Path $runtimeProvider -Parent))
    Copy-Item -LiteralPath $Node -Destination $runtimeProvider
    Write-FixtureManifest $stagedPackage
    $installerBuilder = Join-Path $PSScriptRoot 'Build-WindowsInstaller.ps1'
    $engineeringOutput = Join-Path $work 'refused Engineering output'
    Refuses { & $installerBuilder -PackageDirectory $stagedPackage -OutputDirectory $engineeringOutput } 'Missing packaged Engineering provider'
    Copy-Item -LiteralPath $hostDll -Destination $x86Provider
    Write-FixtureManifest $stagedPackage
    Refuses { & $installerBuilder -PackageDirectory $stagedPackage -OutputDirectory $engineeringOutput } 'must have identical SHA-256 hashes'
    if (@(Get-ChildItem -LiteralPath $engineeringOutput -Force).Count) { throw 'Engineering validation left a release file.' }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $versionSource = Join-Path $work 'SignedSetupAssemblyInfo.cs'
    & "$PSScriptRoot/Write-ReleaseAssemblyInfo.ps1" -Kind Setup -Version $fixtureVersion -Path $versionSource
    $badInstaller = Join-Path $work 'Installer With Unsigned x86 Engineering.exe'
    $goodInstaller = Join-Path $work 'Signed Engineering Installer.exe'
    foreach ($installer in @($badInstaller,$goodInstaller)) {
        if ($installer -eq $goodInstaller) {
            Copy-Item -LiteralPath $runtimeProvider -Destination $x86Provider -Force
            Write-FixtureManifest $stagedPackage
        }
        $zip = [IO.Path]::ChangeExtension($installer, '.zip')
        [IO.Compression.ZipFile]::CreateFromDirectory($staging,$zip)
        Compile @('/target:winexe', "/out:$installer", "/resource:$zip,payload.zip", "/resource:$info,setup-info.json",
            '/reference:System.Web.Extensions.dll', '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
            '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
            (Join-Path $PSScriptRoot 'installer/Bootstrap.cs'), $versionSource)
        $null = Set-AuthenticodeSignature -LiteralPath $installer -Certificate $Certificate -HashAlgorithm SHA256
    }
    $fixtureReport = Join-Path $work 'Engineering signature report.json'
    $priorFixtureThumbprint = $env:FIXTURE_SIGNER_THUMBPRINT
    $priorFixtureSigner = $env:FIXTURE_RELEASE_SIGNER
    try {
        $env:FIXTURE_SIGNER_THUMBPRINT = $Certificate.Thumbprint
        $env:FIXTURE_RELEASE_SIGNER = $sign
        & powershell.exe -NoProfile -NonInteractive -File (Join-Path $fixtureScripts 'Invoke-FixtureVerification.ps1') $badInstaller $goodInstaller $fixtureReport
        if ($LASTEXITCODE -ne 0) { throw 'Signed installer Engineering fixture failed.' }
    } finally {
        $env:FIXTURE_SIGNER_THUMBPRINT = $priorFixtureThumbprint
        $env:FIXTURE_RELEASE_SIGNER = $priorFixtureSigner
    }
    $summary = Get-Content -LiteralPath $fixtureReport -Raw | ConvertFrom-Json
    $verified = @($summary | ForEach-Object { $_.signedFiles })
    if ($verified.Count -ne $fixtureSignedArtifactCount) {
        throw 'Signed installer report has the wrong artifact count.'
    }
    foreach ($relative in $engineeringProviders) {
        if (@($verified | Where-Object { $_.Replace('\','/').EndsWith("/package/$relative") }).Count -ne 1) {
            throw "Signed installer report omitted $relative."
        }
    }
    Write-Host "PASS both Engineering signatures, unsigned x86 copy refusal and signature report ($($verified.Count) files)."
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

    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    $verifiedNode = & $sign -Path $node -VerifyOnly
    if (!$verifiedNode.timestampAuthority) { throw 'Expected an RFC 3161 timestamp on the installed Node.js binary.' }
    Write-Host "PASS RFC 3161 verification of $node."

    $package = Join-Path $work 'package'
    foreach ($relative in $packageBinaries) {
        $source = if ($relative.StartsWith('host/x86/')) {
            Join-Path $repo ('native/IdeHost/X86/bin/Release/net472/' + $relative.Substring('host/x86/'.Length))
        } elseif ($relative.EndsWith('/twincat-knowledge.exe')) { $launcher }
        else { Join-Path $repo $relative }
        $destination = Join-Path $package $relative
        $null = [IO.Directory]::CreateDirectory((Split-Path $destination -Parent))
        Copy-Item -LiteralPath $source -Destination $destination
    }
    $vsix = Join-Path $package 'host/x86/extension.vsixmanifest'
    Copy-Item -LiteralPath (Join-Path $repo 'native/IdeHost/X86/source.extension.vsixmanifest') -Destination $vsix
    Write-FixtureManifest $package
    Test-InstallerCleanupFailure $package
    $output = Join-Path $work 'installer output'
    Refuses { & "$PSScriptRoot/Build-WindowsInstaller.ps1" -PackageDirectory $package -OutputDirectory $output -RequireSigning } 'signing mode is None'
    if (@(Get-ChildItem -LiteralPath $output -Force).Count) { throw 'Required signing failure left a release file.' }
    $built = & "$PSScriptRoot/Build-WindowsInstaller.ps1" -PackageDirectory $package -OutputDirectory $output
    Refuses { & "$PSScriptRoot/Test-WindowsInstallerPayload.ps1" -InstallerPath $built.FullName -RequireSigned } 'NotSigned'
    $report = Join-Path $work 'signature report.json'
    & powershell.exe -NoProfile -NonInteractive -File "$PSScriptRoot/Test-WindowsInstallerPayload.ps1" -InstallerPath $built.FullName -SignatureReportPath $report
    if ($LASTEXITCODE -ne 0) { throw 'Installer payload verification failed.' }
    if ((Get-Content -LiteralPath $report -Raw).Trim() -cne '[]') { throw 'Expected an empty unsigned installer signature report.' }
    [IO.File]::Open($built.FullName, 'Open', 'ReadWrite', 'None').Dispose()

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

    $capture = Join-Path $work 'capture tool.exe'
    $captureSource = Join-Path $work 'Capture.cs'
    @'
using System;
using System.IO;
class Capture {
    static int Main(string[] args) {
        File.WriteAllLines(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "signtool arguments.txt"), args);
        return 17;
    }
}
'@ | Set-Content -LiteralPath $captureSource
    Compile @('/target:exe', "/out:$capture", $captureSource)
    $timestampUrl = 'https://timestamp.example.invalid'
    $thumbprint = 'a' * 40
    $toolOptions = @{SignToolPath=$capture;TimestampUrl=$timestampUrl}
    $expectedBase = @('sign','/fd','SHA256','/tr',$timestampUrl,'/td','SHA256')
    function Assert-SignToolArguments([hashtable]$Settings, [string[]]$Expected) {
        $Settings | ConvertTo-Json | Set-Content -LiteralPath $config
        Refuses { & $sign -SigningConfig $config -Path $unsigned } 'Signing command exited with code 17'
        $received = Get-Content -LiteralPath (Join-Path $work 'signtool arguments.txt')
        if (($received -join "`n") -cne (($Expected + $unsigned) -join "`n")) { throw "Unexpected SignTool arguments: $received" }
    }
    $store = $toolOptions + @{Mode='CertStore';CertificateThumbprint=$thumbprint}
    Assert-SignToolArguments $store ($expectedBase + @('/sha1',$thumbprint))
    Assert-SignToolArguments ($store + @{StoreName='Fixture Store';MachineStore=$true}) ($expectedBase + @('/sha1',$thumbprint,'/s','Fixture Store','/sm'))
    $azure = $toolOptions + @{Mode='AzureArtifactSigning';DlibPath=$hostDll;MetadataPath=$unsigned}
    Assert-SignToolArguments $azure ($expectedBase + @('/dlib',$hostDll,'/dmdf',$unsigned))
    foreach ($name in @('DlibPath','MetadataPath')) {
        $invalid = $azure.Clone()
        $invalid[$name] = ' '
        $invalid | ConvertTo-Json | Set-Content -LiteralPath $config
        Refuses { & $sign -SigningConfig $config -Path $unsigned } "$name must be a non-empty string"
    }
    Set-Content -LiteralPath $config '{"Mode":"ExternalCommand","Command":123}'
    Refuses { & $sign -SigningConfig $config -Path $unsigned } 'Command must be a non-empty string'
    Write-Host 'PASS exact CertStore and Azure Artifact Signing arguments and required provider settings.'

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
    $refusedOutput = Join-Path $work 'refused installer output'
    Refuses {
        & "$PSScriptRoot/Build-WindowsInstaller.ps1" -PackageDirectory $package -OutputDirectory $refusedOutput -SigningConfig $config -RequireSigning
    } 'NotSigned):*WindowsHost.exe'
    $env:TWINCAT_ASSISTANT_SIGNING_CONFIG = $config
    Refuses {
        & "$PSScriptRoot/Build-WindowsInstaller.ps1" -PackageDirectory $package -OutputDirectory $refusedOutput
    } 'NotSigned):*WindowsHost.exe'
    if (@(Get-ChildItem -LiteralPath $refusedOutput -Force).Count -or (Test-Path -LiteralPath $log)) {
        throw 'Unsigned package verification created output or invoked the signing hook.'
    }
    Write-Host 'PASS standalone installer refuses unsigned inner binaries before invoking the signing hook or publishing setup.'
    Refuses { & $sign -Path @($unsigned,$launcher) -RequireSigning } 'NotSigned'
    $received = @(Get-Content -LiteralPath $log)
    if ($received.Count -ne 2 -or $received[0] -cne $unsigned -or $received[1] -cne $launcher) { throw 'External hook received incorrect arguments.' }

    # Keep the synthetic certificate out of trusted stores.
    $certificate = New-SelfSignedCertificate -Type CodeSigningCert -Subject ('CN=TwinCAT Assistant Signing Fixture ' + [guid]::NewGuid()) -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddDays(1)
    Test-TimestampBinding $certificate
    Use-Hook $certificate.Thumbprint
    $differentThumbprint = ([guid]::NewGuid().ToString('N') + '00000000')
    Refuses { & $sign -Path $unsigned -AllowUntrustedRootForTests -ExpectedThumbprint $differentThumbprint } 'Unexpected signer thumbprint'
    Refuses { & $sign -Path $unsigned -VerifyOnly } 'Authenticode verification failed'
    Refuses { & $sign -Path $unsigned -VerifyOnly -AllowUntrustedRootForTests } 'RFC 3161 timestamp required'
    Refuses { & $sign -Path $launcher -AllowUntrustedRootForTests } 'RFC 3161 timestamp required'
    Write-Host 'PASS signing modes, external hook arguments, untrusted signature, wrong signer and timestamp refusal.'
    $env:TWINCAT_ASSISTANT_SIGNING_CONFIG = $null
    Test-SignedInstallerEngineering $node $certificate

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
        signing=@{enabled=$true;mode='ExternalCommand';signerSubject='CN=Synthetic';signerThumbprint='synthetic';timestampAuthority='Synthetic TSA';signedArtifactsCount=$fixtureSignedArtifactCount}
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
