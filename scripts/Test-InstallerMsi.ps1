[CmdletBinding()]
param([string]$DotNetRoot = $env:DOTNET_ROOT)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/ReleaseArtifactInventory.ps1"
. "$PSScriptRoot/installer/PackageContract.ps1"
. "$PSScriptRoot/installer/MsiPayload.ps1"
. "$PSScriptRoot/ReleaseMsiSignature.ps1"

function Assert-Refused([scriptblock]$Operation, [string]$Message) {
    try { $null = & $Operation } catch {
        if ($_.Exception.Message -notlike "*$Message*") { throw }
        return
    }
    throw "Expected refusal: $Message"
}

$priorSigning = $env:TWINCAT_ASSISTANT_SIGNING_CONFIG
$priorLocalAppData = $env:LOCALAPPDATA
$priorTmp = $env:TMP
$work = New-MsiExtractionDirectory
try {
    $env:TWINCAT_ASSISTANT_SIGNING_CONFIG = $null
    $package = Join-Path $work 'fixture package'
    $output = Join-Path $work 'fixture output'
    $null = [IO.Directory]::CreateDirectory((Join-Path $package 'upstream/node_modules/@clack'))
    $null = [IO.Directory]::CreateDirectory((Join-Path $package 'host/x86'))
    Copy-Item -LiteralPath "$PSScriptRoot/../native/IdeHost/X86/source.extension.vsixmanifest" -Destination (Join-Path $package 'host/x86/extension.vsixmanifest')

    # Stand-ins for application binaries inside the ZIP. Windows Installer never loads them.
    $source = Join-Path $work 'Fixture.cs'
    $assemblyInfo = Join-Path $work 'AssemblyInfo.cs'
    $version = '0.2.0-msi.fixture'
    'internal static class Fixture { private static void Main() {} }' | Set-Content -LiteralPath $source
    & "$PSScriptRoot/Write-ReleaseAssemblyInfo.ps1" -Kind Setup -Version $version -Path $assemblyInfo
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    $fixtureExe = Join-Path $work 'fixture.exe'
    $fixtureDll = Join-Path $work 'fixture.dll'
    & $compiler /nologo /target:exe "/out:$fixtureExe" $source $assemblyInfo
    if ($LASTEXITCODE) { throw 'Fixture EXE compilation failed.' }
    & $compiler /nologo /target:library "/out:$fixtureDll" $source $assemblyInfo
    if ($LASTEXITCODE) { throw 'Fixture DLL compilation failed.' }
    foreach ($relative in ($packageBinaries + $engineeringProviders)) {
        $path = Join-Path $package $relative
        $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
        $binary = if ($path.EndsWith('.exe')) { $fixtureExe } else { $fixtureDll }
        Copy-Item -LiteralPath $binary -Destination $path
    }
    $files = [Collections.Generic.List[string]]::new()
    foreach ($file in Get-ChildItem -LiteralPath $package -Recurse -File) {
        $files.Add($file.FullName.Substring($package.Length + 1).Replace('\','/'))
    }
    $files.Sort([Comparison[string]]{ param($left, $right) Compare-InventoryPath $left $right })
    @{
        schemaVersion=1;version=$version;platform='win32';architecture='x64'
        files=@(foreach ($relative in $files) {
            $file = Get-Item -LiteralPath (Join-Path $package $relative)
            @{path=$relative;size=$file.Length;sha256=(Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()}
        })
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $package 'application-manifest.json') -Encoding UTF8

    $msi = & "$PSScriptRoot/Build-WindowsMsiInstaller.ps1" -DotNetRoot $DotNetRoot -PackageDirectory $package -OutputDirectory $output
    $report = Join-Path $work 'signature-report.json'
    & "$PSScriptRoot/Test-WindowsMsiPayload.ps1" -InstallerPath $msi.FullName -SignatureReportPath $report
    if ((Get-Content -LiteralPath $report -Raw).Trim() -cne '[]') { throw 'Unsigned MSI produced signing evidence.' }
    Assert-Refused { & "$PSScriptRoot/Test-WindowsMsiPayload.ps1" -InstallerPath $msi.FullName -RequireSigned } 'Authenticode verification failed (NotSigned)'
    Assert-Refused { Read-MsiEmbeddedSignature $msi.FullName } 'Cannot read embedded MSI signature'
    Assert-Refused { & "$PSScriptRoot/Build-WindowsMsiInstaller.ps1" -DotNetRoot $DotNetRoot -PackageDirectory $package -OutputDirectory $output } 'Refusing to overwrite installer'
    Write-Host 'PASS locked MSI build, package tables, administrative extraction, unsigned-signature refusal and no-overwrite publication.'

    # Sign a copy with a temporary certificate outside all trusted stores. No TSA access.
    $signedMsi = Join-Path $work 'signature fixture.msi'
    Copy-Item -LiteralPath $msi.FullName -Destination $signedMsi
    $certificate = New-SelfSignedCertificate -Type CodeSigningCert -Subject ('CN=MSI Authenticode Fixture ' + [guid]::NewGuid()) -CertStoreLocation Cert:/CurrentUser/My -NotAfter (Get-Date).AddDays(1)
    try {
        $signature = Set-AuthenticodeSignature -LiteralPath $signedMsi -Certificate $certificate -HashAlgorithm SHA256
        if ($signature.SignerCertificate.Thumbprint -ne $certificate.Thumbprint) { throw 'Fixture MSI signing failed.' }
        Add-Type -AssemblyName System.Security
        $cms = [Security.Cryptography.Pkcs.SignedCms]::new()
        $cms.Decode((Read-MsiEmbeddedSignature $signedMsi))
        $cms.CheckSignature($true)
        Assert-Refused { & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" -Path $signedMsi -VerifyOnly } 'Authenticode verification failed'
        Assert-Refused {
            & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" -Path $signedMsi -VerifyOnly -ExpectedThumbprint $certificate.Thumbprint -AllowUntrustedRootForTests
        } 'RFC 3161 timestamp required'
    } finally { Remove-Item -LiteralPath "Cert:/CurrentUser/My/$($certificate.Thumbprint)" -DeleteKey }
    Write-Host 'PASS embedded MSI CMS read, synthetic signer validation, untrusted signer refusal and missing RFC 3161 timestamp refusal.'

    $fixture = Join-Path $work 'wrapper fixture'
    $null = [IO.Directory]::CreateDirectory($fixture)
    foreach ($script in @('Invoke-MsiTransaction.ps1','MsiPayload.ps1')) {
        Copy-Item -LiteralPath (Join-Path "$PSScriptRoot/installer" $script) -Destination $fixture
    }
    Set-Content -LiteralPath (Join-Path $fixture 'host-targets.json') '{}'
    @'
param([string]$Action, [string]$InstallRoot, [string]$HostId)
if ($Action -eq 'Install') {
    foreach ($entry in @('package/upstream/node_modules/@clack', 'package/host/x86')) {
        if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $entry) -PathType Container)) { throw "Missing empty directory: $entry" }
    }
    foreach ($entry in @('package/forward.txt', 'package/backslash.txt', 'host-targets.json', 'MsiPayload.ps1')) {
        if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $entry) -PathType Leaf)) { throw "Missing staged file: $entry" }
    }
    if (!(Get-Acl -LiteralPath $PSScriptRoot).AreAccessRulesProtected) { throw 'Extraction directory ACL inherits access.' }
}
[pscustomobject]@{
    action=$Action;root=$InstallRoot;hostId=$HostId;localAppData=$env:LOCALAPPDATA;source=$PSScriptRoot
}
if ($Action -eq 'Install') { exit 37 }
exit 0
'@ | Set-Content -LiteralPath (Join-Path $fixture 'Invoke-Installer.ps1') -Encoding UTF8
    $wrapper = Join-Path $fixture 'Invoke-MsiTransaction.ps1'
    $zip = Join-Path $fixture 'payload.zip'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    function New-FixtureZip([string[]]$Names) {
        if ([IO.File]::Exists($zip)) { [IO.File]::Delete($zip) }
        $archive = [IO.Compression.ZipFile]::Open($zip, 'Create')
        try {
            foreach ($name in $Names) { $null = $archive.CreateEntry($name) }
        } finally { $archive.Dispose() }
    }

    $env:TMP = $work
    $env:LOCALAPPDATA = $null
    $root = Join-Path $work 'Application (fixture)'
    $hostChoice = 'tcxaeshell:TcXaeShell\15.0'
    $flags = @{InstallRoot=($root + '\');HostId=$hostChoice}
    New-FixtureZip @('package/upstream/node_modules/@clack/', 'package\host\x86\', 'package/forward.txt', 'package\backslash.txt')
    $result = & $wrapper -Action Install @flags
    if ($LASTEXITCODE -ne 37 -or $result.action -cne 'Install' -or
        $result.root -cne $root -or $result.hostId -cne $hostChoice -or
        $result.localAppData -cne [Environment]::GetFolderPath('LocalApplicationData') -or
        $result.source -ceq $fixture -or (Test-Path -LiteralPath $result.source)) {
        throw "Unexpected wrapper result (exit $LASTEXITCODE, expected root $root): $($result | ConvertTo-Json -Compress)"
    }

    [IO.File]::WriteAllText($zip, 'This is deliberately not a ZIP file.')
    $result = & $wrapper -Action Uninstall -InstallRoot $root
    if ($LASTEXITCODE -ne 0 -or $result.action -cne 'Uninstall' -or $result.hostId -or $result.source -cne $fixture) {
        throw 'Uninstall did not use the staged script directly without a host override.'
    }

    foreach ($badEntry in @('../escape.txt', '..\escape.txt', 'package/../escape.txt', 'package\..\escape.txt', 'package/bad.txt:stream')) {
        New-FixtureZip @($badEntry)
        Assert-Refused { & $wrapper -Action Install @flags } 'Invalid archive path'
    }
    foreach ($invalidRoot in @('relative', '\\server\share\dir', 'C:\', 'C:\bad" -Action Uninstall', 'C:\bad$(Get-Date)', ('C:\bad' + [char]10 + 'path'), 'C:\segment\..\target', 'C:\segment\NUL.txt')) {
        Assert-Refused { & $wrapper -Action Uninstall -InstallRoot $invalidRoot } 'InstallRoot'
    }
    Assert-Refused { & $wrapper -Action Uninstall -InstallRoot $root -HostId 'fake" -ReadMsiSelection' } 'HostId'
    if (Get-ChildItem -LiteralPath $work -Directory -Filter 'tc-msi-extraction-*') {
        throw 'Rejected extraction left a temporary directory.'
    }
    Write-Host 'PASS isolated wrapper extraction, empty directories, argument forwarding, profile fallback, uninstall without ZIP access, exit status, traversal refusal and cleanup.'
} finally {
    $env:TMP = $priorTmp
    $env:LOCALAPPDATA = $priorLocalAppData
    $env:TWINCAT_ASSISTANT_SIGNING_CONFIG = $priorSigning
    Remove-Item -LiteralPath $work -Recurse -Force
}
