[CmdletBinding()]
param(
 [Parameter(Mandatory)][string]$PackageDirectory,
 [Parameter(Mandatory)][string]$OutputDirectory,
 [string]$SigningConfig,
 [switch]$RequireSigning
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/installer/HostTransaction.ps1"
. "$PSScriptRoot/ReleaseArtifactInventory.ps1"
. "$PSScriptRoot/ReleaseSigningConfig.ps1"
$signing = @{RequireSigning=$RequireSigning}
if ($PSBoundParameters.ContainsKey('SigningConfig')) { $signing.SigningConfig = $SigningConfig }
$configuredPath = if ($signing.ContainsKey('SigningConfig')) { $SigningConfig } else { $env:TWINCAT_ASSISTANT_SIGNING_CONFIG }
$config = Read-ReleaseSigningConfig $configuredPath
$m = Test-ApplicationPackage $PackageDirectory
$null = Assert-HostPayload $PackageDirectory
if (-not [IO.Path]::IsPathRooted($OutputDirectory)) { throw 'OutputDirectory must be absolute.' }
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { throw '.NET Framework C# compiler is required on the build machine.' }
if (-not (Test-Path -LiteralPath $OutputDirectory)) { New-Item -ItemType Directory -Path $OutputDirectory | Out-Null }
$output = Join-Path $OutputDirectory "TwinCAT-Assistant-$($m.version)-$($m.architecture)-setup.exe"
if (Test-Path -LiteralPath $output) { throw 'Refusing to overwrite installer.' }
$temp = Join-Path ([IO.Path]::GetTempPath()) ('tc-installer-build-' + [guid]::NewGuid().ToString('N'))
$zip = $null
try {
 New-Item -ItemType Directory -Path $temp | Out-Null
 $stagedPackage = Join-Path $temp 'package'
 Copy-Item -LiteralPath $PackageDirectory -Destination $stagedPackage -Recurse
 $null = Test-ApplicationPackage $stagedPackage
 $providers = @(Get-PackagedEngineeringProviders $stagedPackage)
 if ($RequireSigning -or $config['Mode'] -ne 'None') {
  $binaries = @($packageBinaries | ForEach-Object { Join-Path $stagedPackage $_ }) + $providers
  $null = & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" @signing -Path $binaries -VerifyOnly
 }
 Assert-IdenticalEngineeringProviders $providers
 foreach ($name in $installerScripts) {
  $source = if ($name -eq 'Get-AssistantHostInventory.ps1') { $name } else { "installer/$name" }
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot $source) -Destination $temp
 }
 Copy-Item -LiteralPath (Join-Path $PSScriptRoot '../native/host-targets.json') -Destination $temp
 $stagedScripts = @($installerScripts | ForEach-Object { Join-Path $temp $_ })
 $null = & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" @signing -Path $stagedScripts
 $info = Join-Path $temp 'setup-info.json'
 [IO.File]::WriteAllText($info, (@{schemaVersion=1;version=$m.version} | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
 $zip = Join-Path ([IO.Path]::GetTempPath()) ('tc-installer-' + [guid]::NewGuid().ToString('N') + '.zip')
 Add-Type -AssemblyName System.IO.Compression.FileSystem
 [IO.Compression.ZipFile]::CreateFromDirectory($temp,$zip)
 $assemblyInfo = Join-Path $temp 'AssemblyInfo.cs'
 & "$PSScriptRoot/Write-ReleaseAssemblyInfo.ps1" -Kind Setup -Version $m.version -Path $assemblyInfo
 $stagedOutput = Join-Path $temp ([IO.Path]::GetFileName($output))
 & $compiler /nologo /target:winexe "/win32icon:$PSScriptRoot/installer/assets/setup.ico" "/win32manifest:$PSScriptRoot/installer/Bootstrap.manifest" "/out:$stagedOutput" "/resource:$zip,payload.zip" "/resource:$info,setup-info.json" "/resource:$PSScriptRoot/installer/assets/setup.ico,setup.ico" /reference:System.Web.Extensions.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll (Join-Path $PSScriptRoot 'installer/Bootstrap.cs') $assemblyInfo
 if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $stagedOutput)) { throw 'Installer compilation failed.' }
 $null = & "$PSScriptRoot/Sign-ReleaseArtifact.ps1" @signing -Path $stagedOutput
 [IO.File]::Move($stagedOutput, $output)
 Get-Item -LiteralPath $output
} finally { if ($zip -and (Test-Path -LiteralPath $zip)) { Remove-Item -LiteralPath $zip -Force }; if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Recurse -Force } }
