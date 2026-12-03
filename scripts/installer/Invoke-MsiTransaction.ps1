[CmdletBinding(DefaultParameterSetName='Explicit')]
param(
    [Parameter(Mandatory)][ValidateSet('Install','Uninstall')][string]$Action,
    [Parameter(Mandatory, ParameterSetName='Explicit')][string]$InstallRoot,
    [Parameter(ParameterSetName='Explicit')][string]$HostId,
    [Parameter(Mandatory, ParameterSetName='Msi')][switch]$ReadMsiSelection
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. "$PSScriptRoot/MsiPayload.ps1"

if ($ReadMsiSelection) {
    $machine = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
    try {
        $key = $machine.OpenSubKey('SOFTWARE\Auda29\TwinCAT Assistant')
        if (!$key) { throw 'MSI installation selection is missing.' }
        try {
            $InstallRoot = $key.GetValue('InstallRoot', $null, 'DoNotExpandEnvironmentNames')
            $HostId = $key.GetValue('HostId', '', 'DoNotExpandEnvironmentNames')
        } finally { $key.Dispose() }
    } finally { $machine.Dispose() }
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
if ($ReadMsiSelection) {
    $staging = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\') + '\'
    $rootPrefix = $root + '\'
    if ($staging.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase) -or
        $rootPrefix.StartsWith($staging, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'InstallRoot overlaps the MSI setup directory.'
    }
}
if ($HostId -and ($HostId -isnot [string] -or $HostId -cnotmatch '^[A-Za-z0-9._-]+:[A-Za-z0-9._-]+(?:\\[A-Za-z0-9._-]+)*\z')) {
    throw 'HostId contains an invalid host identifier.'
}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
try { $systemAccount = $identity.IsSystem } finally { $identity.Dispose() }
if ($systemAccount -or [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    $env:LOCALAPPDATA = [Environment]::GetFolderPath('LocalApplicationData')
    if (!$env:LOCALAPPDATA) {
        $env:LOCALAPPDATA = [Environment]::GetFolderPath('LocalApplicationData', 'DoNotVerify')
    }
}
$arguments = @{ Action=$Action; InstallRoot=$root }
if ($HostId) { $arguments.HostId = $HostId }

$work = $null
try {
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
    if ($work) {
        try { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction Stop }
        catch { Write-Warning "Could not remove private MSI extraction directory: $work" }
    }
}
