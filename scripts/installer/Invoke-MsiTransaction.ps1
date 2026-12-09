[CmdletBinding(DefaultParameterSetName='Explicit')]
param(
    [Parameter(Mandatory)][ValidateSet('Install','ValidateHostSelection','StageUninstall','Uninstall','CleanupUninstallStage')][string]$Action,
    [Parameter(ParameterSetName='Explicit')][string]$InstallRoot,
    [string]$HostId,
    [Parameter(Mandatory, ParameterSetName='Msi')][switch]$ReadMsiSelection,
    [ValidatePattern('^\{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}\z')][string]$UninstallStageKey,
    [Parameter(ParameterSetName='Explicit')][string]$FixtureStageBase
)
$env:PSModulePath = [IO.Path]::Combine([Environment]::SystemDirectory, 'WindowsPowerShell\v1.0\Modules')
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. "$PSScriptRoot/MsiPayload.ps1"

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
try {
    $systemAccount = $identity.IsSystem
    $userSid = $identity.User.Value
} finally { $identity.Dispose() }

$usesUninstallStage = $Action -in @('StageUninstall', 'Uninstall', 'CleanupUninstallStage')
if ($usesUninstallStage -and !$UninstallStageKey) { throw 'UninstallStageKey is required.' }
if (!$usesUninstallStage -and $UninstallStageKey) { throw 'This action does not use uninstall staging.' }
if ($ReadMsiSelection -and $Action -notin @('Install', 'ValidateHostSelection', 'StageUninstall')) {
    throw 'This action cannot read the MSI selection.'
}
if ($ReadMsiSelection -and $HostId -and $Action -ne 'ValidateHostSelection') {
    throw 'Only ValidateHostSelection can take a HostId with ReadMsiSelection.'
}
if ($Action -eq 'StageUninstall' -and !$ReadMsiSelection -and !$FixtureStageBase) {
    throw 'StageUninstall requires the MSI selection.'
}

$commonData = [Environment]::GetFolderPath('CommonApplicationData')
$reservedStage = Join-Path $commonData 'Auda29\TwinCAT Assistant\UninstallStage'
$stagePaths = @()
if ($UninstallStageKey) {
    if ($FixtureStageBase) {
        if ($systemAccount) { throw 'SYSTEM cannot use fixture staging.' }
        $stageBase = [IO.Path]::GetFullPath($FixtureStageBase)
    } else {
        if (!$systemAccount) { throw 'MSI uninstall staging requires SYSTEM.' }
        $stageBase = $commonData
    }
    Assert-MsiDirectoryAncestors $stageBase
    $stageAcl = [Security.AccessControl.DirectorySecurity]::new()
    $sddl = 'D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)'
    $trustedOwners = @('S-1-5-18', 'S-1-5-32-544')
    if ($FixtureStageBase) {
        $sddl += "(A;OICI;FA;;;$userSid)"
        $trustedOwners += $userSid
    }
    $access = [Security.AccessControl.AccessControlSections]::Access
    $stageAcl.SetSecurityDescriptorSddlForm($sddl, $access)
    $stagePaths = @(foreach ($name in @('Auda29', 'TwinCAT Assistant', 'UninstallStage', $UninstallStageKey)) {
        $stageBase = Join-Path $stageBase $name
        $stageBase
    })
    $stage = $stagePaths[-1]
    $reservedStage = $stagePaths[-2]
}

function Assert-PrivateStageDirectory([string]$Path) {
    Assert-MsiDirectoryAncestors $Path
    $acl = [IO.Directory]::GetAccessControl($Path)
    $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if ($owner -notin $trustedOwners -or
        $acl.GetSecurityDescriptorSddlForm($access) -cne $stageAcl.GetSecurityDescriptorSddlForm($access)) {
        throw "Untrusted MSI uninstall staging directory: $Path"
    }
}

function Remove-UninstallStage {
    try {
        $existing = @(foreach ($path in $stagePaths) {
            if (!(Test-Path -LiteralPath $path)) { break }
            Assert-PrivateStageDirectory $path
            $path
        })
        for ($index = $existing.Count - 1; $index -ge 0; $index--) {
            $path = $existing[$index]
            if ($path -eq $stage) { Remove-Item -LiteralPath $path -Recurse -Force }
            elseif ([IO.Directory]::GetFileSystemEntries($path).Length -eq 0) {
                [IO.Directory]::Delete($path)
            }
        }
    } catch { Write-Warning "Could not remove private MSI uninstall staging: $_" }
}

if ($Action -eq 'CleanupUninstallStage') {
    Remove-UninstallStage
    exit 0
}

if ($Action -eq 'Uninstall') {
    foreach ($path in $stagePaths) { Assert-PrivateStageDirectory $path }
    if ($PSScriptRoot -ine $stage) { throw 'Uninstall must run from the private MSI staging directory.' }
}

function Get-ValidatedMsiSelection {
    if ($ReadMsiSelection) {
        $machine = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
        try {
            $key = $machine.OpenSubKey('SOFTWARE\Auda29\TwinCAT Assistant')
            if (!$key) { throw 'MSI installation selection is missing.' }
            try {
                $InstallRoot = $key.GetValue('InstallRoot', $null, 'DoNotExpandEnvironmentNames')
                # The registry stores the optional install request. During removal,
                # the retained transaction state records the host actually installed.
                if ($Action -eq 'Install') { $HostId = $key.GetValue('HostId', '', 'DoNotExpandEnvironmentNames') }
                if ($Action -eq 'StageUninstall') { $HostId = '' }
            } finally { $key.Dispose() }
        } finally { $machine.Dispose() }
    } elseif ($Action -eq 'Uninstall') {
        $selection = [IO.File]::ReadAllText((Join-Path $stage 'selection.json')) | ConvertFrom-Json
        $InstallRoot = $selection.installRoot
        $HostId = $selection.hostId
    }
    if ($InstallRoot -isnot [string] -or $InstallRoot -notmatch '^[A-Za-z]:[\\/][^\\/]') {
        throw 'InstallRoot must be an absolute directory on a local drive.'
    }
    $root = $InstallRoot.Replace('/', '\').TrimEnd('\')
    $segments = $root.Substring(3).Split('\')
    if (@($segments | Where-Object { !$_ -or $_ -match '[\x00-\x1f<>:"|?*$;''\[\]\x60%]|[. ]$|^(?:con|prn|aux|nul|com[1-9\u00B9\u00B2\u00B3]|lpt[1-9\u00B9\u00B2\u00B3])(?:\.|$)' }).Count) {
        throw 'InstallRoot contains an invalid path segment.'
    }
    $root = [IO.Path]::GetFullPath($root)
    foreach ($directory in @($PSScriptRoot, $reservedStage)) {
        $staging = [IO.Path]::GetFullPath($directory).TrimEnd('\') + '\'
        $rootPrefix = $root + '\'
        if ($staging.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase) -or
            $rootPrefix.StartsWith($staging, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'InstallRoot overlaps an MSI setup or uninstall staging directory.'
        }
    }
    if ($null -ne $HostId -and ($HostId -isnot [string] -or
        ($HostId -ne '' -and $HostId -cnotmatch '^[A-Za-z0-9._-]+:[A-Za-z0-9._-]+(?:\\[A-Za-z0-9._-]+)*\z'))) {
        throw 'HostId contains an invalid host identifier.'
    }
    @{ installRoot=$root; hostId=$HostId }
}

if ($Action -eq 'ValidateHostSelection') {
    $selection = Get-ValidatedMsiSelection
    Assert-MsiDirectoryAncestors $selection.installRoot
    $statePath = Join-Path $selection.installRoot 'state.json'
    $stateFile = Get-Item -LiteralPath $statePath -Force
    if ($stateFile -isnot [IO.FileInfo] -or ($stateFile.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Invalid installed host state.'
    }
    $state = [IO.File]::ReadAllText($statePath) | ConvertFrom-Json
    $installedHostId = if ($state.PSObject.Properties['hostId']) {
        $state.hostId
    } else {
        # Older installers recorded only the target ID. Resolve it through the packaged target inventory.
        $targets = ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'host-targets.json')) | ConvertFrom-Json).targets
        $target = @($targets | Where-Object { $_.id -ceq $state.targetId })
        if ($target.Count -eq 1) { 'tcxaeshell:' + $target[0].match.registryKey.path.Substring('SOFTWARE\Beckhoff\'.Length) }
    }
    if (!$selection.hostId -or $installedHostId -isnot [string] -or $selection.hostId -cne $installedHostId) {
        throw 'Repair and upgrade cannot change HOSTID. Use the existing host selection.'
    }
    exit 0
}

if ($Action -eq 'StageUninstall') {
    $selection = Get-ValidatedMsiSelection
    foreach ($path in $stagePaths) {
        if (!(Test-Path -LiteralPath $path)) { $null = [IO.Directory]::CreateDirectory($path, $stageAcl) }
        Assert-PrivateStageDirectory $path
    }
    Get-ChildItem -LiteralPath $PSScriptRoot -File |
        Where-Object { $_.Extension -ieq '.ps1' -or $_.Name -ceq 'host-targets.json' } |
        Copy-Item -Destination $stage
    [IO.File]::WriteAllText((Join-Path $stage 'selection.json'), ($selection | ConvertTo-Json -Compress))
    exit 0
}

if (!$systemAccount -and [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    $env:LOCALAPPDATA = [Environment]::GetFolderPath('LocalApplicationData')
    if (!$env:LOCALAPPDATA) {
        $env:LOCALAPPDATA = [Environment]::GetFolderPath('LocalApplicationData', 'DoNotVerify')
    }
}
$work = $null
try {
    $selection = Get-ValidatedMsiSelection
    $arguments = @{ Action=$Action; InstallRoot=$selection.installRoot; MachineWide=$systemAccount }
    if ($selection.hostId) { $arguments.HostId = $selection.hostId }
    $setup = $PSScriptRoot
    if ($Action -eq 'Install') {
        $work = New-MsiExtractionDirectory
        Expand-MsiPayload (Join-Path $setup 'payload.zip') $work
        Get-ChildItem -LiteralPath $setup -File |
            Where-Object { $_.Extension -ieq '.ps1' -or $_.Name -ceq 'host-targets.json' } |
            Copy-Item -Destination $work
        $setup = $work
    }
    $global:LASTEXITCODE = 0
    & (Join-Path $setup 'Invoke-Installer.ps1') @arguments
    exit $global:LASTEXITCODE
} finally {
    if ($Action -eq 'Uninstall') { Remove-UninstallStage }
    if ($work) {
        try { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction Stop }
        catch { Write-Warning "Could not remove private MSI extraction directory: $work" }
    }
}
