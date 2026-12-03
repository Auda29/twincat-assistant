[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Setup')][string]$Kind,
    [Parameter(Mandatory)][string]$Version,
    [Parameter(Mandatory)][string]$Path
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/ReleaseArtifactInventory.ps1"
$numeric = Get-ReleaseNumericVersion $Version
$informational = $Version.Replace('"', '""')
$source = @"
using System.Reflection;
[assembly: AssemblyTitle("TwinCAT Assistant Setup")]
[assembly: AssemblyDescription("TwinCAT Assistant Windows Installer")]
[assembly: AssemblyCompany("Auda29")]
[assembly: AssemblyProduct("TwinCAT Assistant")]
[assembly: AssemblyInformationalVersion(@"$informational")]
[assembly: AssemblyVersion("$numeric")]
[assembly: AssemblyFileVersion("$numeric")]
"@
[IO.File]::WriteAllText($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path), $source, [Text.UTF8Encoding]::new($true))
