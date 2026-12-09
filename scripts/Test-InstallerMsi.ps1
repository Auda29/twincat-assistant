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

function Assert-MsiHostConditions([string]$Path) {
    $installer = New-Object -ComObject WindowsInstaller.Installer
    try {
        # Open the package for condition evaluation only. No MSI action is executed.
        $session = $installer.GetType().InvokeMember('OpenPackage', 'InvokeMethod', $null, $installer, @($Path, 1))
        try {
            $database = $session.GetType().InvokeMember('Database', 'GetProperty', $null, $session, @())
            try {
                $conditions = @{}
                foreach ($name in @('RejectRepairHostId', 'ValidateRepairHostId')) {
                    $query = "SELECT Condition FROM InstallExecuteSequence WHERE Action='$name'"
                    $view = $database.GetType().InvokeMember('OpenView', 'InvokeMethod', $null, $database, @($query))
                    try {
                        $null = $view.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $view, @())
                        $record = $view.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $view, @())
                        try {
                            $conditions[$name] = $record.GetType().InvokeMember('StringData', 'GetProperty', $null, $record, @(1))
                        } finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($record) }
                    } finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($view) }
                }
                $hostId = 'tcxaeshell:TcXaeShell\15.0'
                foreach ($scenario in @('Installed', 'WIX_UPGRADE_DETECTED')) {
                    foreach ($savedHostId in @('', $hostId, 'tcxaeshell:TcXaeShell\17.0')) {
                        $properties = @{Installed=''; WIX_UPGRADE_DETECTED=''; HOSTID=$hostId; SAVEDHOSTID=$savedHostId; REMOVE=''}
                        $properties[$scenario] = '1'
                        foreach ($name in $properties.Keys) {
                            $null = $session.GetType().InvokeMember('Property', 'SetProperty', $null, $session, @($name, $properties[$name]))
                        }
                        $reject = $session.GetType().InvokeMember('EvaluateCondition', 'InvokeMethod', $null, $session, @($conditions.RejectRepairHostId))
                        $validate = $session.GetType().InvokeMember('EvaluateCondition', 'InvokeMethod', $null, $session, @($conditions.ValidateRepairHostId))
                        if ($reject -ne [int]($savedHostId -and $savedHostId -cne $hostId) -or $validate -ne [int](!$savedHostId)) {
                            throw "Unexpected MSI host validation for $scenario with SAVEDHOSTID '$savedHostId'."
                        }
                    }
                }
            } finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($database) }
        } finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($session) }
    } finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($installer) }
}

$priorSigning = $env:TWINCAT_ASSISTANT_SIGNING_CONFIG
$priorLocalAppData = $env:LOCALAPPDATA
$priorTmp = $env:TMP
$priorModulePath = $env:PSModulePath
$work = New-MsiExtractionDirectory
try {
    $env:TWINCAT_ASSISTANT_SIGNING_CONFIG = $null
    $package = Join-Path $work 'fixture package'
    $output = Join-Path $work 'fixture output'
    $null = [IO.Directory]::CreateDirectory((Join-Path $package 'upstream/node_modules/@clack'))
    foreach ($architecture in @('X86','Amd64')) {
        $hostDirectory = [IO.Directory]::CreateDirectory((Join-Path $package ('host/' + $architecture.ToLowerInvariant())))
        Copy-Item -LiteralPath "$PSScriptRoot/../native/IdeHost/$architecture/source.extension.vsixmanifest" -Destination (Join-Path $hostDirectory.FullName 'extension.vsixmanifest')
    }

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
    $manifestHash = (Get-FileHash -LiteralPath (Join-Path $package 'application-manifest.json')).Hash
    & "$PSScriptRoot/Test-WindowsMsiPayload.ps1" -InstallerPath $msi.FullName -SignatureReportPath $report -ExpectedManifestSha256 $manifestHash
    Assert-MsiHostConditions $msi.FullName
    Assert-Refused { & "$PSScriptRoot/Test-WindowsMsiPayload.ps1" -InstallerPath $msi.FullName -ExpectedManifestSha256 ('0' * 64) } 'application manifest SHA-256 mismatch'
    if ((Get-Content -LiteralPath $report -Raw).Trim() -cne '[]') { throw 'Unsigned MSI produced signing evidence.' }
    Assert-Refused { & "$PSScriptRoot/Test-WindowsMsiPayload.ps1" -InstallerPath $msi.FullName -RequireSigned } 'Authenticode verification failed (NotSigned)'
    Assert-Refused { Read-MsiEmbeddedSignature $msi.FullName } 'Cannot read embedded MSI signature'
    Assert-Refused { & "$PSScriptRoot/Build-WindowsMsiInstaller.ps1" -DotNetRoot $DotNetRoot -PackageDirectory $package -OutputDirectory $output } 'Refusing to overwrite installer'
    Write-Host 'PASS locked MSI build, package tables, administrative extraction, manifest binding, unsigned-signature refusal and no-overwrite publication.'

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
    Copy-Item -LiteralPath "$PSScriptRoot/../native/host-targets.json" -Destination $fixture
    @'
param([string]$Action, [string]$InstallRoot, [string]$HostId, [switch]$MachineWide)
$ErrorActionPreference = 'Stop'
if ($env:PSModulePath -cne (Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules')) {
    throw 'The wrapper inherited an untrusted PSModulePath.'
}
if ($Action -eq 'Install') {
    foreach ($entry in @('package/upstream/node_modules/@clack', 'package/host/x86', 'package/host/amd64')) {
        if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $entry) -PathType Container)) { throw "Missing empty directory: $entry" }
    }
    foreach ($entry in @('package/forward.txt', 'package/backslash.txt', 'host-targets.json', 'MsiPayload.ps1')) {
        if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $entry) -PathType Leaf)) { throw "Missing staged file: $entry" }
    }
    if (!(Get-Acl -LiteralPath $PSScriptRoot).AreAccessRulesProtected) { throw 'Extraction directory ACL inherits access.' }
} elseif ($Action -eq 'Uninstall') {
    if (Test-Path -LiteralPath (Join-Path $InstallRoot 'host-running')) { throw 'Fixture host is running.' }
    Remove-Item -LiteralPath (Join-Path $InstallRoot 'host-sentinel')
}
[pscustomobject]@{
    action=$Action;root=$InstallRoot;hostId=$HostId;localAppData=$env:LOCALAPPDATA;source=$PSScriptRoot
} | ConvertTo-Json -Compress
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
    $modulePath = Join-Path $work 'untrusted modules'
    $poisonModule = Join-Path $modulePath 'Microsoft.PowerShell.Management'
    $null = [IO.Directory]::CreateDirectory($poisonModule)
    $poisonMarker = Join-Path $work 'untrusted module loaded'
    @'
[IO.File]::WriteAllText([IO.Path]::Combine($env:TMP, 'untrusted module loaded'), $PSScriptRoot)
function Join-Path { throw 'Join-Path resolved from an untrusted module.' }
Export-ModuleMember -Function Join-Path
'@ | Set-Content -LiteralPath (Join-Path $poisonModule 'Microsoft.PowerShell.Management.psm1') -Encoding UTF8
    $env:PSModulePath = $modulePath
    $root = Join-Path $work 'Application (fixture)'
    $null = [IO.Directory]::CreateDirectory($root)
    $sentinel = Join-Path $root 'host-sentinel'
    Set-Content -LiteralPath $sentinel 'Host remains installed.'
    $hostChoice = 'tcxaeshell:TcXaeShell\15.0'
    $powershell = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
    $launch = @('-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File')
    New-FixtureZip @('package/upstream/node_modules/@clack/', 'package\host\x86\', 'package/host/amd64/', 'package/forward.txt', 'package\backslash.txt')
    $result = & $powershell @launch $wrapper -Action Install -InstallRoot $root -HostId $hostChoice | ConvertFrom-Json
    if ([IO.File]::Exists($poisonMarker)) { throw 'The wrapper loaded a module from the inherited PSModulePath.' }
    if ($LASTEXITCODE -ne 37 -or !$result -or $result.action -cne 'Install' -or
        $result.root -cne $root -or $result.hostId -cne $hostChoice -or
        $result.localAppData -cne [Environment]::GetFolderPath('LocalApplicationData') -or
        $result.source -ceq $fixture -or (Test-Path -LiteralPath $result.source)) {
        throw "Unexpected wrapper result (exit $LASTEXITCODE, expected root $root): $($result | ConvertTo-Json -Compress)"
    }
    foreach ($choice in @('tcxaeshell:TcXaeShell\17.0', '')) {
        $flags = @{InstallRoot=$root}
        if ($choice) { $flags.HostId = $choice }
        $result = & $powershell @launch $wrapper -Action Install @flags | ConvertFrom-Json
        if ($LASTEXITCODE -ne 37 -or $result.hostId -cne $choice) { throw "Unexpected MSI host selection: $($result.hostId)" }
    }

    # Model an automatically selected installation. The same validation action
    # runs for both repair and major upgrade when there is no saved registry host.
    $statePath = Join-Path $root 'state.json'
    foreach ($state in @(@{ targetId='tcxaeshell-x86-tc4024'; hostId=$hostChoice }, @{ targetId='tcxaeshell-x86-tc4024' })) {
        $stateText = $state | ConvertTo-Json -Compress
        [IO.File]::WriteAllText($statePath, $stateText)
        & $powershell @launch $wrapper -Action ValidateHostSelection -InstallRoot $root -HostId $hostChoice
        if ($LASTEXITCODE -ne 0) { throw 'MSI rejected the explicit host recorded in state.json.' }
        Assert-Refused {
            & $wrapper -Action ValidateHostSelection -InstallRoot $root -HostId 'tcxaeshell:TcXaeShell\17.0'
        } 'Repair and upgrade cannot change HOSTID'
        if ([IO.File]::ReadAllText($statePath) -cne $stateText -or !(Test-Path -LiteralPath $sentinel)) {
            throw 'MSI host validation changed the installation.'
        }
    }
    Remove-Item -LiteralPath $statePath
    Write-Host 'PASS MSI repair and upgrade host conditions, saved-host mismatch refusal and state-based host validation.'

    [IO.File]::WriteAllText($zip, 'This is deliberately not a ZIP file.')
    $stageBase = [IO.Directory]::CreateDirectory((Join-Path $work 'ProgramData fixture')).FullName
    $product = [guid]::NewGuid().ToString('B')
    $stage = Join-Path $stageBase "Auda29\TwinCAT Assistant\UninstallStage\$product"
    $stagedScript = Join-Path $stage 'Invoke-MsiTransaction.ps1'
    $staging = @('-FixtureStageBase', $stageBase, '-UninstallStageKey', $product)
    $junction = Join-Path $stageBase 'Auda29'
    $null = New-Item -ItemType Junction -Path $junction -Target $root
    try {
        Assert-Refused {
            & $wrapper -Action StageUninstall -FixtureStageBase $stageBase -UninstallStageKey $product -InstallRoot $root
        } 'Invalid MSI working directory or ancestor'
        if ((Get-ChildItem -LiteralPath $root -Force).Name -cne 'host-sentinel') {
            throw 'Rejected uninstall staging modified the junction target.'
        }
    } finally { [IO.Directory]::Delete($junction) }
    function Stage-FixtureUninstall {
        & $powershell @launch $wrapper -Action StageUninstall @staging -InstallRoot $root -HostId $hostChoice
        if ($LASTEXITCODE -or !(Test-Path -LiteralPath $stagedScript) -or
            !(Test-Path -LiteralPath $sentinel) -or (Test-Path -LiteralPath (Join-Path $stage 'payload.zip'))) {
            throw 'Unexpected uninstall staging result.'
        }
    }
    Stage-FixtureUninstall
    # Model MSI rolling back after staging and before the deferred uninstall.
    try { throw 'Injected MSI removal failure after staging.' }
    catch { & $powershell @launch $wrapper -Action CleanupUninstallStage @staging }
    if ($LASTEXITCODE -or (Get-ChildItem -LiteralPath $stageBase -Force) -or
        (Get-Content -LiteralPath $sentinel) -cne 'Host remains installed.') {
        throw 'Rollback did not remove staging without changing the host.'
    }

    Stage-FixtureUninstall
    $hostRunning = Join-Path $root 'host-running'
    New-Item -ItemType File -Path $hostRunning | Out-Null
    $failureLog = Join-Path $work 'uninstall failure.log'
    $oldErrorPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        & $powershell @launch $stagedScript -Action Uninstall @staging 2> $failureLog
        $failureCode = $LASTEXITCODE
    } finally { $ErrorActionPreference = $oldErrorPreference }
    if (!$failureCode -or !(Select-String -LiteralPath $failureLog -SimpleMatch 'Fixture host is running.') -or
        (Get-ChildItem -LiteralPath $stageBase -Force) -or !(Test-Path -LiteralPath $sentinel)) {
        throw 'Failed uninstall did not preserve the host and clean up its staging.'
    }
    Remove-Item -LiteralPath $hostRunning

    Stage-FixtureUninstall
    $removedSetup = Join-Path $work 'removed setup'
    Move-Item -LiteralPath $fixture -Destination $removedSetup
    $result = & $powershell @launch $stagedScript -Action Uninstall @staging | ConvertFrom-Json
    if ($LASTEXITCODE -or !$result -or $result.action -cne 'Uninstall' -or $result.root -cne $root -or
        $result.hostId -cne $hostChoice -or $result.source -ine $stage -or
        (Get-ChildItem -LiteralPath $stageBase -Force) -or (Test-Path -LiteralPath $sentinel)) {
        throw 'Uninstall did not complete from private staging after setup removal.'
    }
    Move-Item -LiteralPath $removedSetup -Destination $fixture

    $flags = @{InstallRoot=($root + '\');HostId=$hostChoice}
    foreach ($badEntry in @('../escape.txt', '..\escape.txt', 'package/../escape.txt', 'package\..\escape.txt', 'package/bad.txt:stream')) {
        New-FixtureZip @($badEntry)
        Assert-Refused { & $wrapper -Action Install @flags } 'Invalid archive path'
    }
    foreach ($invalidRoot in @('relative', '\\server\share\dir', 'C:\', 'C:\bad" -Action Uninstall', 'C:\bad$(Get-Date)', ('C:\bad' + [char]10 + 'path'), 'C:\segment\..\target', 'C:\segment\NUL.txt')) {
        Assert-Refused { & $wrapper -Action Install -InstallRoot $invalidRoot } 'InstallRoot'
    }
    Assert-Refused { & $wrapper -Action Install -InstallRoot $root -HostId 'fake" -ReadMsiSelection' } 'HostId'
    if (Get-ChildItem -LiteralPath $work -Directory -Filter 'tc-msi-extraction-*') {
        throw 'Rejected extraction left a temporary directory.'
    }
    if ([IO.File]::Exists($poisonMarker)) { throw 'The wrapper loaded a module from the inherited PSModulePath.' }
    Write-Host 'PASS RemoteSigned child processes, trusted modules, isolated extraction, exit status, traversal refusal, staged uninstall and rollback cleanup.'
} finally {
    $env:PSModulePath = $priorModulePath
    $env:TMP = $priorTmp
    $env:LOCALAPPDATA = $priorLocalAppData
    $env:TWINCAT_ASSISTANT_SIGNING_CONFIG = $priorSigning
    Remove-Item -LiteralPath $work -Recurse -Force
}
