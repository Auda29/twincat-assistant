[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$InstallerPath,
    [switch]$RequireSigned,
    [string]$ExpectedThumbprint,
    [string]$SigningConfig,
    [string]$SignatureReportPath,
    [switch]$PassThru
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/ReleaseArtifactInventory.ps1"
. "$PSScriptRoot/installer/HostTransaction.ps1"
. "$PSScriptRoot/installer/MsiPayload.ps1"

function Invoke-MsiComMember($Object, [string]$Method, [string]$Operation, [object[]]$Arguments = @()) {
    $Object.GetType().InvokeMember($Method, $Operation, $null, $Object, $Arguments)
}
function Read-MsiRows($Database, [string]$Query, [int]$Columns) {
    $view = Invoke-MsiComMember $Database OpenView InvokeMethod @($Query)
    try {
        $null = Invoke-MsiComMember $view Execute InvokeMethod
        while ($record = Invoke-MsiComMember $view Fetch InvokeMethod) {
            try {
                ,@(for ($column = 1; $column -le $Columns; $column++) {
                    Invoke-MsiComMember $record StringData GetProperty @($column)
                })
            } finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($record) }
        }
    } finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($view) }
}

$installer = (Resolve-Path -LiteralPath $InstallerPath).Path
$verify = @{VerifyOnly=$true}
if ($SigningConfig) { $verify.SigningConfig = $SigningConfig }
if ($ExpectedThumbprint) { $verify.ExpectedThumbprint = $ExpectedThumbprint; $RequireSigned = $true }
$signatures = @()
if ($RequireSigned) { $signatures += & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" @verify -Path $installer }

$windowsInstaller = New-Object -ComObject WindowsInstaller.Installer
try {
    $database = Invoke-MsiComMember $windowsInstaller OpenDatabase InvokeMethod @($installer, 0)
    try {
        $summary = Invoke-MsiComMember $database SummaryInformation GetProperty @(0)
        try {
            $template = Invoke-MsiComMember $summary Property GetProperty @(7)
            $format = Invoke-MsiComMember $summary Property GetProperty @(14)
        } finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($summary) }

        $properties = @{}
        foreach ($row in Read-MsiRows $database 'SELECT * FROM Property' 2) { $properties[$row[0]] = $row[1] }
        $actions = @{}
        foreach ($row in Read-MsiRows $database 'SELECT Action, Type, Source, Target FROM CustomAction' 4) {
            $actions[$row[0]] = $row
        }
        $execute = @{}
        foreach ($row in Read-MsiRows $database 'SELECT * FROM InstallExecuteSequence' 3) { $execute[$row[0]] = $row }
        $admin = @(Read-MsiRows $database 'SELECT Action FROM AdminExecuteSequence' 1)
        $outsideSetup = @(Read-MsiRows $database 'SELECT Component FROM Component WHERE Directory_ <> ''SetupDirectory''' 1)
        $folderAcl = @(Read-MsiRows $database 'SELECT `LockObject`, `Table`, `SDDLText` FROM `MsiLockPermissionsEx`' 3)
    } finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($database) }
} finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($windowsInstaller) }

if ($template -notmatch '^(x64|Arm64);1033$' -or $format -lt 500 -or
    $properties['ProductName'] -cne 'TwinCAT Assistant' -or $properties['Manufacturer'] -cne 'Auda29' -or
    $properties['UpgradeCode'] -cne '{D457BAC6-065A-4597-8585-3F81517AC503}' -or
    $properties['ALLUSERS'] -cne '1' -or $properties['ARPPRODUCTICON'] -cne 'AssistantIcon' -or $outsideSetup.Count) {
    throw 'Unexpected MSI summary, identity or install-root component.'
}
if ($folderAcl.Count -ne 1 -or $folderAcl[0][0] -cne 'SetupDirectory' -or $folderAcl[0][1] -cne 'CreateFolder' -or
    $folderAcl[0][2] -cne 'D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)') {
    throw "Unexpected MSI setup directory ACL: $($folderAcl | ConvertTo-Json -Compress)"
}
foreach ($name in @('InstallHost','UninstallHost')) {
    $entry = $actions[$name]
    # DLL from Binary table (1), deferred (1024), non-impersonating (2048).
    if (!$entry -or [int]$entry[1] -ne 3073 -or $entry[2] -notmatch '^Wix4UtilCA_(X64|A64)$' -or
        $entry[3] -cne 'WixQuietExec' -or ($admin | Where-Object { $_[0] -in @($name, "Set$name") })) {
        throw "Unexpected MSI custom action: $name"
    }
}
if ($execute['InstallHost'][1] -cne 'NOT Installed AND NOT REINSTALL AND NOT REMOVE' -or
    $execute['UninstallHost'][1] -cne 'REMOVE="ALL" AND NOT UPGRADINGPRODUCTCODE' -or
    [int]$execute['InstallHost'][2] -le [int]$execute['InstallFiles'][2] -or
    [int]$execute['InstallHost'][2] -le [int]$execute['WriteRegistryValues'][2] -or
    [int]$execute['UninstallHost'][2] -ge [int]$execute['RemoveFiles'][2] -or
    [int]$execute['UninstallHost'][2] -ge [int]$execute['RemoveRegistryValues'][2]) {
    throw 'Unexpected MSI transaction sequencing.'
}

$work = New-MsiExtractionDirectory
try {
    $target = Join-Path $work 'admin image'
    $log = Join-Path $work 'admin.log'
    $msiexec = Join-Path ([Environment]::SystemDirectory) 'msiexec.exe'
    $arguments = '/a "{0}" /qn /norestart TARGETDIR="{1}" /l*v "{2}"' -f $installer, $target, $log
    $process = Start-Process -FilePath $msiexec -ArgumentList $arguments -Wait -PassThru
    try {
        if ($process.ExitCode -ne 0) {
            if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 30 | Out-Host }
            throw "MSI administrative extraction failed ($($process.ExitCode))."
        }
    } finally { $process.Dispose() }

    $metadata = @(Get-ChildItem -LiteralPath $target -Recurse -File -Filter 'setup-info.json')
    if ($metadata.Count -ne 1 -or $metadata[0].DirectoryName -notlike '*\Auda29\TwinCAT Assistant\Setup') {
        throw 'Missing or misplaced staged MSI payload.'
    }
    $stage = $metadata[0].DirectoryName
    $expectedFiles = @($installerScripts + 'host-targets.json' + 'setup-info.json' + 'payload.zip')
    $actualFiles = @(Get-ChildItem -LiteralPath $stage -Force | ForEach-Object Name)
    if (Compare-Object $expectedFiles $actualFiles -CaseSensitive) { throw 'Unexpected staged MSI files.' }
    $info = Get-Content -LiteralPath $metadata[0].FullName -Raw | ConvertFrom-Json
    $expanded = [IO.Directory]::CreateDirectory((Join-Path $work 'expanded')).FullName
    Expand-MsiPayload (Join-Path $stage 'payload.zip') $expanded
    $package = Join-Path $expanded 'package'
    $manifest = Test-ApplicationPackage $package
    $null = Assert-HostPayload $package
    if ($info.schemaVersion -ne 1 -or $info.version -cne $manifest.version -or
        $properties['ASSISTANTPACKAGEVERSION'] -cne $manifest.version -or
        $properties['ProductVersion'] -cne (Get-ReleaseNumericVersion $manifest.version) -or
        ($template -split ';')[0] -ine $manifest.architecture -or
        [IO.Path]::GetFileName($installer) -cne "TwinCAT-Assistant-$($manifest.version)-$($manifest.architecture).msi") {
        throw 'MSI, setup metadata and application manifest identities differ.'
    }
    $binaries = @($packageBinaries | ForEach-Object { Join-Path $package $_ })
    foreach ($binary in $binaries) { Assert-ReleaseVersionInfo $binary }
    $providers = @(Get-PackagedEngineeringProviders $package)
    Assert-IdenticalEngineeringProviders $providers
    if ($RequireSigned) {
        $stagedScripts = @($installerScripts | ForEach-Object { Join-Path $stage $_ })
        $signatures += & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" @verify -Path ($binaries + $stagedScripts + $providers)
    }
    Write-Host "MSI payload verified: version $($manifest.version), $($manifest.files.Count) application files, all sizes and SHA-256 hashes match. Administrative extraction only."
} finally { Remove-Item -LiteralPath $work -Recurse -Force }

if ($SignatureReportPath) {
    ConvertTo-Json -InputObject $signatures -Depth 4 -Compress | Set-Content -LiteralPath $SignatureReportPath -Encoding UTF8
}
if ($PassThru) { $signatures }
