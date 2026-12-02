param(
    [Parameter(Mandatory)][string]$HostDll,
    [string]$ReferenceName = 'TCatSysManagerLib'
)
$ErrorActionPreference = 'Stop'
$file = (Get-Item -LiteralPath $HostDll).FullName
$assembly = [Reflection.Assembly]::ReflectionOnlyLoadFrom($file)
$references = @($assembly.GetReferencedAssemblies() | Where-Object Name -EQ $ReferenceName)
if ($references.Count -ne 1) { exit 2 }
[Console]::Out.Write($references[0].FullName)
