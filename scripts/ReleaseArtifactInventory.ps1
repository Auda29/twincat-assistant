$installerScripts = @(
    'Invoke-Installer.ps1'
    'HostTransaction.ps1'
    'Inspect-HostInterop.ps1'
    'PackageContract.ps1'
    'RuntimePrerequisites.ps1'
    'PolicyRollback.ps1'
    'NativeProfile.ps1'
    'Get-AssistantHostInventory.ps1'
)
$windowsHostBinaries = @('WindowsHost.exe', 'WindowsHost.dll')
$ideHostBinaries = @('TwinCatAssistant.IdeHost.dll', 'en/TwinCatAssistant.IdeHost.resources.dll')
$packageBinaries = @(
    $windowsHostBinaries | ForEach-Object { "native/WindowsHost/bin/Release/net8.0-windows/$_" }
    $ideHostBinaries | ForEach-Object { "host/x86/$_" }
    'runtime/mcp/knowledge/twincat-knowledge.exe'
)
$engineeringProvider = 'runtime/mcp/engineering/native/host/TwinCatMcp.Engineering.Host.dll'

function Assert-ReleaseVersionInfo([string]$Path) {
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($Path)
    if ($info.ProductName -cne 'TwinCAT Assistant' -or $info.CompanyName -cne 'Auda29' -or
        [string]::IsNullOrWhiteSpace($info.FileDescription) -or [string]::IsNullOrWhiteSpace($info.FileVersion)) {
        throw "Missing or unexpected PE version information: $Path"
    }
}
