[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Setup','Knowledge')][string]$Kind,
    [Parameter(Mandatory)][string]$Version,
    [Parameter(Mandatory)][string]$Path
)
$ErrorActionPreference = 'Stop'
function Get-NumericVersion([string]$Value, [string]$Pattern) {
    if ($Value -notmatch $Pattern) { return }
    $parts = foreach ($index in 1..4) {
        $number = 0
        if ($Matches.ContainsKey($index) -and (![int]::TryParse($Matches[$index], [ref]$number) -or $number -gt 65534)) { return }
        $number
    }
    if (@($parts).Count -eq 4) { $parts -join '.' }
}
$numeric = $null
if ($Kind -eq 'Setup') {
    $title = 'TwinCAT Assistant Setup'
    $description = 'TwinCAT Assistant Windows Installer'
    $props = Join-Path $PSScriptRoot '../native/IdeHost/Host.props'
    if (Test-Path -LiteralPath $props -PathType Leaf) {
        [xml]$xml = Get-Content -LiteralPath $props -Raw
        $fileVersion = $xml.SelectSingleNode('/Project/PropertyGroup/FileVersion')
        if ($fileVersion) { $numeric = Get-NumericVersion $fileVersion.InnerText '^([0-9]+)\.([0-9]+)\.([0-9]+)\.([0-9]+)$' }
    }
} else {
    $title = 'TwinCAT Assistant Knowledge Launcher'
    $description = 'TwinCAT Assistant Knowledge MCP Launcher'
}
if (!$numeric) { $numeric = Get-NumericVersion $Version '^([0-9]+)\.([0-9]+)\.([0-9]+)(?:[-+].+)?$' }
if (!$numeric) {
    if ($Kind -eq 'Knowledge') { throw 'Knowledge pin requires a numeric major.minor.patch version.' }
    $numeric = '0.0.0.0'
}
$informational = $Version.Replace('"', '""')
$source = @"
using System.Reflection;
[assembly: AssemblyTitle("$title")]
[assembly: AssemblyDescription("$description")]
[assembly: AssemblyCompany("Auda29")]
[assembly: AssemblyProduct("TwinCAT Assistant")]
[assembly: AssemblyInformationalVersion(@"$informational")]
[assembly: AssemblyVersion("$numeric")]
[assembly: AssemblyFileVersion("$numeric")]
"@
[IO.File]::WriteAllText($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path), $source, [Text.UTF8Encoding]::new($true))
