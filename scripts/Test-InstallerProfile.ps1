$ErrorActionPreference='Stop'
. "$PSScriptRoot/installer/HostTransaction.ps1"
. "$PSScriptRoot/installer/NativeProfile.ps1"
$base=[IO.Path]::GetFullPath((Join-Path (Split-Path $PSScriptRoot -Parent) ('local-data/test-installer-profile-'+[guid]::NewGuid().ToString('N'))))
New-Item -ItemType Directory $base|Out-Null
$local=Join-Path $base 'local-app-data';$profile=[IO.Path]::GetFullPath((Join-Path $local 'TwinCatAssistant/host-tests/valid_01'))
New-Item -ItemType Directory $profile -Force|Out-Null
$global=Join-Path $local 'TwinCatAssistant/native-chat.json';$globalRoot=Join-Path $base 'global-state'
[IO.File]::WriteAllText($global,(@{StateRoot=$globalRoot;DotNetRoot='old-sdk-hint';NodePath='never-executed'}|ConvertTo-Json))
$original=[IO.File]::ReadAllBytes($global)
$systemDotNet=Join-Path $env:ProgramFiles 'dotnet'
$config=Join-Path $profile 'native-chat.json';$root=Join-Path $profile 'state'
function Write-TestConfig($value){[IO.File]::WriteAllText($config,($value|ConvertTo-Json),[Text.UTF8Encoding]::new($false))}
function Refused([scriptblock]$action){$failed=$false;try{& $action|Out-Null}catch{$failed=$true};if(-not $failed){throw 'Unsafe profile accepted'};if(-not [Linq.Enumerable]::SequenceEqual([byte[]]$original,[byte[]][IO.File]::ReadAllBytes($global))){throw 'Global configuration changed'};if(Test-Path $root){throw 'Preflight created state'}}
$overrideName = 'TWINCAT_ASSISTANT_TEST_CONFIG'
$mixedCaseOverrideName = 'TwinCat_Assistant_Test_Config'
$priorOverrideName = [Environment]::GetEnvironmentVariables('Process').Keys |
 Where-Object { $_ -ieq $overrideName } | Select-Object -First 1
$prior=[Environment]::GetEnvironmentVariable($overrideName,'Process')
try {
 [Environment]::SetEnvironmentVariable('TWINCAT_ASSISTANT_TEST_CONFIG',$null,'Process')
 $result=Resolve-InstallerProfile -LocalAppData $local -SystemDotNetRoot $systemDotNet
 if($result.StateRoot -cne $globalRoot){throw 'Normal user selection changed'}
 [Environment]::SetEnvironmentVariable('TWINCAT_ASSISTANT_TEST_CONFIG',$config,'Process')
 Refused {Resolve-InstallerProfile -LocalAppData $local -SystemDotNetRoot $systemDotNet}
 Write-TestConfig @{StateRoot=$root;DotNetRoot=$systemDotNet}
 $result=Resolve-InstallerProfile -LocalAppData $local -SystemDotNetRoot $systemDotNet
 if($result.StateRoot -cne $root -or $result.Contract -cne 'host-test-override-v1'){throw 'Valid override not selected'}
 [Environment]::SetEnvironmentVariable($overrideName, $null, 'Process')
 try {
  [Environment]::SetEnvironmentVariable($mixedCaseOverrideName, $config, 'Process')
  $result = Resolve-InstallerProfile -LocalAppData $local -SystemDotNetRoot $systemDotNet
  if ($result.StateRoot -cne $root -or $result.Contract -cne 'host-test-override-v1') {
   throw 'Valid mixed-case override not selected'
  }
 } finally {
  [Environment]::SetEnvironmentVariable($mixedCaseOverrideName, $null, 'Process')
  [Environment]::SetEnvironmentVariable($overrideName, $config, 'Process')
 }
 foreach($value in @(@{StateRoot=$globalRoot;DotNetRoot=$systemDotNet},@{StateRoot=$root;DotNetRoot='C:\OtherSDK'},@{StateRoot=$root;DotNetRoot=$systemDotNet;NodePath='C:\foreign.exe'},@{StateRoot=$root;DotNetRoot=$systemDotNet;RepositoryRoot='C:\foreign'},@{StateRoot=$root;DotNetRoot=$systemDotNet;McpSettingsPath='C:\foreign.json'})) {
  Write-TestConfig $value;Refused {Resolve-InstallerProfile -LocalAppData $local -SystemDotNetRoot $systemDotNet}
 }
 Write-TestConfig @{StateRoot=$root;DotNetRoot=$systemDotNet}
 foreach($path in @((Join-Path $base 'native-chat.json'),(Join-Path $profile '../valid_01/native-chat.json'),(Join-Path $local 'TwinCatAssistant/host-tests/bad.id/native-chat.json'))) {
  [Environment]::SetEnvironmentVariable('TWINCAT_ASSISTANT_TEST_CONFIG',$path,'Process');Refused {Resolve-InstallerProfile -LocalAppData $local -SystemDotNetRoot $systemDotNet}
 }
 [Environment]::SetEnvironmentVariable('TWINCAT_ASSISTANT_TEST_CONFIG',$config,'Process')
 foreach($name in @('WEBVIEW2_USER_DATA_FOLDER','WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS')) {
  $previous=[Environment]::GetEnvironmentVariable($name,'Process')
  try {[Environment]::SetEnvironmentVariable($name,'unsafe-test-value','Process');Refused {Resolve-InstallerProfile -LocalAppData $local -SystemDotNetRoot $systemDotNet}}
  finally {[Environment]::SetEnvironmentVariable($name,$previous,'Process')}
 }
 $priorLocal=$env:LOCALAPPDATA;$blockedInstall=Join-Path $base 'must-not-create'
 try {
  $env:LOCALAPPDATA=$local
  foreach($action in @('Install','Rollback','Uninstall')) {
   $blocked=$false
   try {& "$PSScriptRoot/installer/Invoke-Installer.ps1" -Action $action -InstallRoot $blockedInstall|Out-Null}
   catch {if($_.Exception.Message -notmatch 'isolated extension-search target'){throw};$blocked=$true}
   if(-not $blocked -or (Test-Path -LiteralPath $blockedInstall)){throw "Registered-host action $action was not blocked before mutation"}
  }
 } finally {$env:LOCALAPPDATA=$priorLocal}

 $setup = Join-Path $base 'machine-wide fixture'
 New-Item -ItemType Directory -Path $setup | Out-Null
 Copy-Item -Path "$PSScriptRoot/installer/*.ps1" -Destination $setup
 @'
param([string]$TargetsPath, [switch]$RequireAlphaTarget)
$options = [Environment]::GetCommandLineArgs()[1..5] -join ' '
if ($options -cne '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File') {
    throw "Unexpected inventory launch options: $options"
}
'{"collection":{"mode":"live-read-only"},"evaluation":{"hosts":[]}}'
'@ | Set-Content -LiteralPath (Join-Path $setup 'Get-AssistantHostInventory.ps1')
 $entryPoint = Join-Path $setup 'Invoke-Installer.ps1'
 $restrictedLocal = Join-Path $base 'restricted-local-app-data'
 $restricted = Join-Path $restrictedLocal 'TwinCatAssistant'
 $null = [IO.Directory]::CreateDirectory($restricted)
 $restrictedProfile = Join-Path $restricted 'native-chat.json'
 [IO.File]::WriteAllBytes($restrictedProfile, $original)
 $restrictedAcl = [IO.Directory]::GetAccessControl($restricted)
 $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
 try {
  $denyRead = [Security.AccessControl.FileSystemAccessRule]::new(
   $identity.User, 'Read', 'ContainerInherit,ObjectInherit', 'None', 'Deny')
 } finally { $identity.Dispose() }
 $restrictedAcl.AddAccessRule($denyRead)
 try {
  [IO.Directory]::SetAccessControl($restricted, $restrictedAcl)
  $env:LOCALAPPDATA = $restrictedLocal
  [Environment]::SetEnvironmentVariable('TWINCAT_ASSISTANT_TEST_CONFIG', $null, 'Process')
  try {
   $null = Resolve-InstallerProfile
   throw 'The restricted fixture profile was readable.'
  } catch [UnauthorizedAccessException] {}

  foreach ($action in @('Install', 'Uninstall')) {
   [Environment]::SetEnvironmentVariable('TWINCAT_ASSISTANT_TEST_CONFIG', $null, 'Process')
   try {
    & $entryPoint -MachineWide -Action $action -InstallRoot $blockedInstall | Out-Null
    throw "Expected the fixture inventory to stop machine-wide $action."
   } catch {
    if ($_.Exception.Message -notlike 'Select exactly one eligible host*') { throw }
   }
   foreach ($name in @($overrideName, $mixedCaseOverrideName, $overrideName.ToLowerInvariant())) {
    try {
     [Environment]::SetEnvironmentVariable($name, $config, 'Process')
     if ([Environment]::GetEnvironmentVariables('Process').Keys -cnotcontains $name) {
      throw "The fixture did not preserve the override name: $name"
     }
     try {
      & $entryPoint -MachineWide -Action $action -InstallRoot $blockedInstall | Out-Null
      throw "Machine-wide $action accepted a private data override named $name."
     } catch {
      if ($_.Exception.Message -notlike 'Private data override is validated, but registered-host deployment is forbidden*') { throw }
     }
    } finally {
     [Environment]::SetEnvironmentVariable($name, $null, 'Process')
    }
   }
   if (Test-Path -LiteralPath $blockedInstall) { throw "Machine-wide preflight mutated the install root: $action" }
  }
 } finally {
  $env:LOCALAPPDATA = $priorLocal
  $restrictedAcl.RemoveAccessRuleSpecific($denyRead)
  [IO.Directory]::SetAccessControl($restricted, $restrictedAcl)
 }
 Write-Host 'PASS machine-wide Install and Uninstall skipped the unreadable profile, launched inventory with RemoteSigned and NonInteractive, and refused uppercase, mixed-case, and lowercase private data overrides.'

 [Environment]::SetEnvironmentVariable($overrideName, $config, 'Process')
 $link=Join-Path $profile 'config-link.json';New-Item -ItemType HardLink -Path $link -Target $config|Out-Null
 Refused {Resolve-InstallerProfile -LocalAppData $local -SystemDotNetRoot $systemDotNet}
 Remove-Item -LiteralPath $link
 $outside=Join-Path $base 'outside';New-Item -ItemType Directory $outside|Out-Null
 $junction=Join-Path $profile 'redirected';New-Item -ItemType Junction -Path $junction -Target $outside|Out-Null
 Refused {Resolve-InstallerProfile -LocalAppData $local -SystemDotNetRoot $systemDotNet}
 Write-Output 'Installer profile preflight passed: normal path, valid override, registered-host Install/Rollback/Uninstall refusal, missing/foreign/extra-field/path/hardlink/reparse refusal, unchanged global bytes and no state creation.'
} finally {
 [Environment]::SetEnvironmentVariable($overrideName, $null, 'Process')
 if ($priorOverrideName) { [Environment]::SetEnvironmentVariable($priorOverrideName, $prior, 'Process') }
}
