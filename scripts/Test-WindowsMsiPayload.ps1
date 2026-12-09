[CmdletBinding()]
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

function Assert-MsiBinaries($Database, [string]$Architecture, [string]$Work) {
    # Native streams from the locked WiX 5.0.2 Util and UI extensions.
    # WixUI_InstallDir uses its UI DLL for validation and EULA printing.
    $hashes = @{
        Wix4UtilCA_X64 = '7AACD4C18710E9BC4FF2034895A0A0C8F80F21809FB177D520E93F7688216E6D'
        Wix4UtilCA_A64 = '7DFD7025EFE11CEA6B5EEEA54F34C8B712492E2B7B689AFFAB292E58ADC1950E'
        WixUiCa_X64 = '9D6745913A51D4C6749A4119F87DA410CB226C45A72D6DBC3231EFE5B928F491'
        WixUiCa_A64 = '34D484C7E3DB9EE946E1EBD3BFC5CCE80F36E543A5FCE32763F7631A16DF0EC9'
    }
    $native = @("Wix4UtilCA_$Architecture", "WixUiCa_$Architecture")
    $resources = @('AssistantIcon', 'WixUI_Bmp_Up', 'WixUI_Bmp_Banner', 'WixUI_Ico_Exclam',
        'WixUI_Ico_Info', 'WixUI_Bmp_New', 'WixUI_Bmp_Dialog')
    $seen = @()
    $encoding = [Text.Encoding]::GetEncoding(28591)
    $view = Invoke-MsiComMember $Database OpenView InvokeMethod @('SELECT Name, Data FROM Binary')
    try {
        $null = Invoke-MsiComMember $view Execute InvokeMethod
        while ($record = Invoke-MsiComMember $view Fetch InvokeMethod) {
            try {
                $name = Invoke-MsiComMember $record StringData GetProperty @(1)
                $size = Invoke-MsiComMember $record DataSize GetProperty @(2)
                if ($name -cnotin ($native + $resources) -or $size -lt 2 -or $size -gt 4MB) {
                    throw "Unexpected MSI Binary resource: $name ($size bytes)."
                }
                # ReadStream format 1 maps each byte to a single character.
                $data = Invoke-MsiComMember $record ReadStream InvokeMethod @(2, $size, 1)
                if ($data.Length -ne $size) { throw "Cannot read MSI Binary resource: $name" }
                $isPe = $data.StartsWith('MZ', [StringComparison]::Ordinal)
                if ($isPe -ne ($name -cin $native)) { throw "Unexpected MSI Binary executable content: $name" }
                if ($isPe) {
                    $path = Join-Path $Work "$name.dll"
                    [IO.File]::WriteAllBytes($path, $encoding.GetBytes($data))
                    if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne $hashes[$name]) {
                        throw "MSI Binary SHA-256 differs from locked WiX 5.0.2: $name"
                    }
                    $signature = Get-AuthenticodeSignature -LiteralPath $path
                    if ($signature.Status -ne 'Valid' -or
                        $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -cne 'WiX Toolset (.NET Foundation)') {
                        throw "MSI Binary Authenticode verification failed: $name ($($signature.Status))"
                    }
                }
                $seen += $name
            } finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($record) }
        }
    } finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($view) }
    foreach ($name in $native) {
        if ($name -cnotin $seen) { throw "Missing MSI Binary resource: $name" }
    }
}

$installer = (Resolve-Path -LiteralPath $InstallerPath).Path
$verify = @{VerifyOnly=$true}
if ($SigningConfig) { $verify.SigningConfig = $SigningConfig }
if ($ExpectedThumbprint) { $verify.ExpectedThumbprint = $ExpectedThumbprint; $RequireSigned = $true }
$signatures = @()
if ($RequireSigned) { $signatures += & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" @verify -Path $installer }

$work = New-MsiExtractionDirectory
try {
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
            $ui = @{}
            foreach ($row in Read-MsiRows $database 'SELECT * FROM InstallUISequence' 3) { $ui[$row[0]] = $row }
            $adminActions = @{
                AdminExecuteSequence = @('CostInitialize','FileCost','CostFinalize','InstallValidate',
                    'InstallInitialize','InstallAdminPackage','InstallFiles','InstallFinalize')
                AdminUISequence = @('ExitDialog','FatalError','UserExit','CostInitialize','FileCost',
                    'CostFinalize','ExecuteAction')
            }
            foreach ($table in $adminActions.Keys) {
                foreach ($row in Read-MsiRows $database "SELECT * FROM $table" 3) {
                    if ($actions.ContainsKey($row[0]) -or $row[0] -cnotin $adminActions[$table]) {
                        throw "Unexpected administrative action in ${table}: $($row[0])"
                    }
                }
            }
            $architecture = switch -CaseSensitive ($template) {
                'x64;1033' { 'X64' }
                'Arm64;1033' { 'A64' }
                default { throw "Unexpected MSI template: $template" }
            }
            Assert-MsiBinaries $database $architecture $work
            $directories = @{}
            foreach ($row in Read-MsiRows $database 'SELECT * FROM Directory' 3) { $directories[$row[0]] = $row }
            $outsideSetup = @(Read-MsiRows $database 'SELECT Component FROM Component WHERE Directory_ <> ''SetupDirectory''' 1)
            $hostSelection = @(Read-MsiRows $database 'SELECT Condition FROM Component WHERE Component = ''HostSelection''' 1)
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
    if ($hostSelection.Count -ne 1 -or
        $hostSelection[0][0] -cne 'HOSTID AND (SAVEDHOSTID OR (NOT Installed AND NOT WIX_UPGRADE_DETECTED))') {
        throw 'Unexpected MSI host selection component condition.'
    }
    $powerShell = '"[System64Folder]WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File'
    $setupScript = '"[#MsiTransactionScript]"'
    $privateScript = '"[UninstallStageDirectory][ProductCode]\Invoke-MsiTransaction.ps1"'
    $expectedStageDirectories = @{
        UninstallStageDirectory = @('StageAssistantDirectory', 'UninstallStage')
        StageAssistantDirectory = @('StageVendorDirectory', 'TwinCAT Assistant')
        StageVendorDirectory = @('CommonAppDataFolder', 'Auda29')
    }
    foreach ($name in $expectedStageDirectories.Keys) {
        $entry = $directories[$name]
        $expected = $expectedStageDirectories[$name]
        if (!$entry -or $entry[1] -cne $expected[0] -or ($entry[2] -split '\|')[-1] -cne $expected[1]) {
            throw "Unexpected MSI uninstall staging directory: $name"
        }
    }
    $stageKey = '-UninstallStageKey "[ProductCode]"'
    $util = "Wix4UtilCA_$architecture"
    $uiBinary = "WixUiCa_$architecture"
    $expectedActions = @{
        SetINSTALLROOT = @(51, 'INSTALLROOT', '[SAVEDINSTALLROOT]')
        SetHOSTID = @(51, 'HOSTID', '[SAVEDHOSTID]')
        SetRepairInstallRootWithSlash = @(51, 'RepairInstallRootWithSlash', '[INSTALLROOT]\')
        RejectRepairInstallRoot = @(19, '', 'Repair and upgrade cannot change INSTALLROOT. Use the existing installation directory.')
        RejectRepairHostId = @(19, '', 'Repair and upgrade cannot change HOSTID. Use the existing host selection.')
        InstallHost = @(3073, $util, 'WixQuietExec')
        ValidateRepairHostId = @(3073, $util, 'WixQuietExec')
        StageUninstallHost = @(3073, $util, 'WixQuietExec')
        UninstallHost = @(3073, $util, 'WixQuietExec')
        CleanupUninstallStageRollback = @(3393, $util, 'WixQuietExec')
        SetInstallHost = @(51, 'InstallHost', "$powerShell $setupScript -Action Install -ReadMsiSelection")
        SetValidateRepairHostId = @(51, 'ValidateRepairHostId', "$powerShell $setupScript -Action ValidateHostSelection -ReadMsiSelection -HostId `"[HOSTID]`"")
        SetStageUninstallHost = @(51, 'StageUninstallHost', "$powerShell $setupScript -Action StageUninstall -ReadMsiSelection $stageKey")
        SetUninstallHost = @(51, 'UninstallHost', "$powerShell $privateScript -Action Uninstall $stageKey")
        SetCleanupUninstallStageRollback = @(51, 'CleanupUninstallStageRollback', "$powerShell $setupScript -Action CleanupUninstallStage $stageKey")
        "WixUIPrintEula_$architecture" = @(65, $uiBinary, 'PrintEula')
        "WixUIValidatePath_$architecture" = @(65, $uiBinary, 'ValidatePath')
    }
    if ($actions.Count -ne $expectedActions.Count) { throw 'Unexpected MSI custom action inventory.' }
    foreach ($name in $expectedActions.Keys) {
        $entry = $actions[$name]
        $expected = $expectedActions[$name]
        if (!$entry -or $entry[0] -cne $name -or [int]$entry[1] -ne $expected[0] -or
            $entry[2] -cne $expected[1] -or $entry[3] -cne $expected[2]) {
            throw "Unexpected MSI custom action: $name"
        }
    }

    foreach ($sequence in @($execute, $ui)) {
        foreach ($property in @('INSTALLROOT','HOSTID')) {
            $row = $sequence["Set$property"]
            $condition = if ($property -eq 'HOSTID') { '(Installed OR WIX_UPGRADE_DETECTED) AND SAVEDHOSTID AND NOT HOSTID' } else { 'SAVEDINSTALLROOT AND NOT INSTALLROOT' }
            if (!$row -or $row[1] -cne $condition -or
                [int]$row[2] -ge [int]$sequence['CostFinalize'][2]) {
                throw "Unexpected MSI saved selection condition: $property"
            }
        }
    }
    function Assert-MsiOrder([string[]]$Names) {
        $previous = 0
        foreach ($name in $Names) {
            $row = $execute[$name]
            if (!$row -or [int]$row[2] -le $previous) { throw "Unexpected MSI transaction sequencing: $name" }
            $previous = [int]$row[2]
        }
    }
    $repairConditions = @{
        SetRepairInstallRootWithSlash = '(Installed OR WIX_UPGRADE_DETECTED) AND NOT REMOVE AND INSTALLROOT'
        RejectRepairInstallRoot = '(Installed OR WIX_UPGRADE_DETECTED) AND NOT REMOVE AND INSTALLROOT AND (NOT SAVEDINSTALLROOT OR (INSTALLROOT ~<> SAVEDINSTALLROOT AND RepairInstallRootWithSlash ~<> SAVEDINSTALLROOT))'
        RejectRepairHostId = '(Installed OR WIX_UPGRADE_DETECTED) AND NOT REMOVE AND HOSTID AND ((SAVEDHOSTID AND HOSTID <> SAVEDHOSTID) OR (NOT SAVEDHOSTID AND HOSTID <> "tcxaeshell:TcXaeShell\15.0" AND HOSTID <> "tcxaeshell:TcXaeShell\17.0"))'
    }
    foreach ($action in $repairConditions.Keys) {
        if (!$execute[$action] -or $execute[$action][1] -cne $repairConditions[$action] -or $ui.ContainsKey($action)) {
            throw "Unexpected MSI repair selection condition: $action"
        }
    }
    Assert-MsiOrder @('FindRelatedProducts','AppSearch','SetRepairInstallRootWithSlash','RejectRepairInstallRoot','SetINSTALLROOT',
        'CostFinalize','WriteRegistryValues')
    Assert-MsiOrder @('FindRelatedProducts','AppSearch','RejectRepairHostId','SetHOSTID','CostFinalize','WriteRegistryValues')
    $installCondition = 'NOT Installed AND NOT REINSTALL AND NOT REMOVE'
    $uninstallCondition = 'REMOVE="ALL" AND NOT UPGRADINGPRODUCTCODE'
    $hostValidationCondition = '(Installed OR WIX_UPGRADE_DETECTED) AND NOT REMOVE AND NOT SAVEDHOSTID AND (HOSTID="tcxaeshell:TcXaeShell\15.0" OR HOSTID="tcxaeshell:TcXaeShell\17.0")'
    foreach ($name in @('InstallHost','ValidateRepairHostId','StageUninstallHost','CleanupUninstallStageRollback','UninstallHost')) {
        $condition = switch ($name) {
            'InstallHost' { $installCondition }
            'ValidateRepairHostId' { $hostValidationCondition }
            default { $uninstallCondition }
        }
        foreach ($action in @($name, "Set$name")) {
            if (!$execute[$action] -or $execute[$action][1] -cne $condition -or $ui.ContainsKey($action)) {
                throw "Unexpected MSI transaction condition: $action"
            }
        }
        Assert-MsiOrder @("Set$name", $name)
    }
    Assert-MsiOrder @('InstallFiles','WriteRegistryValues','SetValidateRepairHostId','ValidateRepairHostId',
        'RegisterProduct','PublishProduct','InstallHost','InstallFinalize')
    Assert-MsiOrder @('InstallInitialize','SetUninstallHost','CleanupUninstallStageRollback','StageUninstallHost',
        'RemoveRegistryValues','RemoveFiles','RemoveFolders','RegisterProduct','PublishProduct','UninstallHost','InstallFinalize')
    # Windows Installer unregisters full removals inside InstallFinalize.
    $lastActions = @('SetInstallHost','InstallHost','UninstallHost')
    $first = [Math]::Min([int]$execute['InstallHost'][2], [int]$execute['UninstallHost'][2])
    $finalize = [int]$execute['InstallFinalize'][2]
    foreach ($row in $execute.Values) {
        if ([int]$row[2] -ge $first -and [int]$row[2] -lt $finalize -and $row[0] -cnotin $lastActions) {
            throw "Unexpected action before MSI commit: $($row[0])"
        }
    }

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
    Assert-ReleaseManifestHash $package $ExpectedManifestSha256
    $stagedTargets = Join-Path $stage 'host-targets.json'
    $sourceTargets = Join-Path $PSScriptRoot '../native/host-targets.json'
    if ((Get-FileHash -LiteralPath $stagedTargets -Algorithm SHA256).Hash -cne (Get-FileHash -LiteralPath $sourceTargets -Algorithm SHA256).Hash) {
        throw 'Staged MSI host-targets.json does not match the reviewed host target matrix.'
    }
    $manifest = Test-ApplicationPackage $package
    Assert-InstallerPackagePayloads $package $stagedTargets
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
        Add-ReleaseArtifactIds $signatures $installer $package
    }
    Write-Host "MSI payload verified: version $($manifest.version), $($manifest.files.Count) application files, all sizes and SHA-256 hashes match. Administrative extraction only."
} finally { Remove-Item -LiteralPath $work -Recurse -Force }

if ($SignatureReportPath) {
    ConvertTo-Json -InputObject $signatures -Depth 4 -Compress | Set-Content -LiteralPath $SignatureReportPath -Encoding UTF8
}
if ($PassThru) { $signatures }
