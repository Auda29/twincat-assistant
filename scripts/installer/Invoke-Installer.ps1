[CmdletBinding(DefaultParameterSetName='Transaction')]
param([Parameter(Mandatory, ParameterSetName='Transaction')][ValidateSet('Install','Rollback','Uninstall')][string]$Action,
      [Parameter(Mandatory, ParameterSetName='Transaction')][string]$InstallRoot,
      [Parameter(ParameterSetName='Transaction')][string]$HostId,
      [Parameter(ParameterSetName='Transaction')][switch]$MachineWide,
      [Parameter(Mandatory, ParameterSetName='Inventory')][switch]$ListHosts)
$ErrorActionPreference = 'Stop'
if ($MachineWide -and $Action -eq 'Rollback') { throw 'MachineWide is supported for Install and Uninstall only.' }
. "$PSScriptRoot/HostSelection.ps1"
$inventoryScript = Join-Path $PSScriptRoot 'Get-AssistantHostInventory.ps1'
$targetsPath = Join-Path $PSScriptRoot 'host-targets.json'
$targets = (Get-Content -LiteralPath $targetsPath -Raw | ConvertFrom-Json).targets
# Both entry points collect local live facts. The transaction always repeats the wizard's discovery.
$json = & "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $inventoryScript -TargetsPath $targetsPath
if ($LASTEXITCODE -ne 0) { throw 'Live TwinCAT host discovery failed.' }
$inventory = ($json | Out-String) | ConvertFrom-Json
if ($inventory.collection.mode -cne 'live-read-only') { throw 'Live host inventory required.' }
$eligible = @(Get-InstallerHosts $inventory $targets)
if ($ListHosts) {
    $options = @(foreach ($entry in $eligible) {
        [pscustomobject]@{ hostId = $entry.hostId; targetId = $entry.target.id; architecture = $entry.target.match.processArchitecture; shellVersion = "$($entry.target.match.shellBaseMajor).0" }
    })
    ConvertTo-Json -InputObject $options -Compress
    return
}
Write-Host 'Pruefe Benutzerprofil und TwinCAT-Host ...'
. "$PSScriptRoot/HostTransaction.ps1"
. "$PSScriptRoot/RuntimePrerequisites.ps1"
. "$PSScriptRoot/NativeProfile.ps1"
# Machine-wide deployment must not inspect the operator's profile.
$policyStateRoot = $null
if ($MachineWide) {
    $privateOverride = Test-InstallerProfileOverridePresent
} else {
    $profile = Resolve-InstallerProfile
    $policyStateRoot = $profile.StateRoot
    $privateOverride = $profile.Contract -ceq 'host-test-override-v1'
}
if ($privateOverride) {
    throw 'Private data override is validated, but registered-host deployment is forbidden until an isolated extension-search target is implemented.'
}
$statePath = Join-Path $InstallRoot 'state.json'
$current = if (Test-Path -LiteralPath $statePath) {
    Assert-NoLinks $statePath
    Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
}
if (-not $current -and $Action -ne 'Install') { throw 'An existing installation is required.' }
$selected = Select-InstallerHost $eligible $HostId $current
$target = $selected.target
$hostRoot = $selected.hostRoot
$interop = Get-InstallerInterop $inventory.facts.twinCat $target
Assert-NoLinks $selected.executable
Assert-HostClosed $selected.executable
$expectedExtension = Join-Path $hostRoot $target.payload.installDirectory
if ($current) { Assert-InstalledHost $current $target.id $selected.hostId $hostRoot $expectedExtension }
foreach ($payload in @($selected.facts.assistantPayloads)) {
    $directory = [Environment]::ExpandEnvironmentVariables([string]$payload.directory)
    if (-not [string]::Equals($directory,$expectedExtension,[StringComparison]::OrdinalIgnoreCase)) { throw 'Another Assistant extension is already present; review it before installing.' }
}
$package = Join-Path $PSScriptRoot 'package'
if ($Action -eq 'Install') {
    Write-Host 'Pruefe alle Dateien des Anwendungspakets ...'
    $m = Test-ApplicationPackage $package
    $osArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if (($m.architecture -eq 'x64' -and $osArch -ne 'AMD64') -or ($m.architecture -eq 'arm64' -and $osArch -ne 'ARM64')) { throw 'Application architecture does not match Windows.' }
}
$runtimePackage = $package
if ($Action -eq 'Rollback') {
    Assert-PolicyRollbackOwner $current $policyStateRoot
    if (-not $current.previous -or $current.previous -cnotmatch '^[0-9A-Za-z][0-9A-Za-z.+-]*$' -or $current.previous.EndsWith('.')) { throw 'No valid previous version.' }
    $runtimePackage = Join-Path $InstallRoot "versions/$($current.previous)/application"
    $null = Test-ApplicationPackage $runtimePackage
}
if ($Action -eq 'Uninstall') {
    Write-Host 'Host geprueft. Pruefe die Installation vor dem Entfernen ...'
} else {
    $programs = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
    Assert-ApplicationRuntimePrerequisites $runtimePackage (Join-Path $programs 'dotnet')
    Write-Host 'Voraussetzungen erfuellt. Installiere bzw. stelle die ausgewaehlte Version wieder her ...'
}
Invoke-HostTransaction -PolicyStateRoot $policyStateRoot -MachineWide:$MachineWide -Action $Action -InstallRoot $InstallRoot -HostRoot $hostRoot -Interop $interop -Package $package -Target $target
if ($Action -eq 'Uninstall') {
    Write-Host 'Installation entfernt. Nutzerdaten wurden beibehalten.'
} else {
    Write-Host 'Host files registered with the selected packaged runtime. Real-host acceptance remains separate.'
}
