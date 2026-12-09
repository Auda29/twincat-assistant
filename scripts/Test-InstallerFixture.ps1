$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/installer/HostTransaction.ps1"
. "$PSScriptRoot/installer/HostSelection.ps1"
. "$PSScriptRoot/ReleaseArtifactInventory.ps1"
$root = Join-Path ([IO.Path]::GetTempPath()) ('tc-registration-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $root | Out-Null
try {
 $csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
 $src = Join-Path $root 'interop.cs'; $interop = Join-Path $root 'TCatSysManagerLib.dll'
 '[assembly:System.Reflection.AssemblyVersion("1.0.0.0")] public class InteropType {}' | Set-Content $src
 & $csc /nologo /target:library "/out:$interop" $src
 if ($LASTEXITCODE) { throw 'Interop fixture compile failed.' }
 $src2=Join-Path $root 'host.cs'; $hostDll=Join-Path $root 'TwinCatAssistant.IdeHost.dll'
 'public class HostType { public InteropType Value; }' | Set-Content $src2
 & $csc /nologo /target:library "/reference:$interop" "/out:$hostDll" $src2
 if ($LASTEXITCODE) { throw 'Host fixture compile failed.' }
 $originalInspector = $script:interopInspector
 $script:interopInspector = Join-Path $root 'interop launch probe.ps1'
 @'
param([string]$HostDll, [string]$ReferenceName)
$options = [Environment]::GetCommandLineArgs()[1..5] -join ' '
if ($options -cne '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File') {
    throw "Unexpected interop launch options: $options"
}
$interop = [IO.Path]::Combine([IO.Path]::GetDirectoryName($HostDll), $ReferenceName + '.dll')
[Console]::Out.Write([Reflection.AssemblyName]::GetAssemblyName($interop).FullName)
'@ | Set-Content -LiteralPath $script:interopInspector
 try { Assert-Interop $hostDll $interop }
 finally { $script:interopInspector = $originalInspector }
 Write-Host 'PASS interop inspector launched with RemoteSigned and NonInteractive.'
 $tokens = $null; $errors = $null
 $collector = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Get-AssistantHostInventory.ps1'), [ref]$tokens, [ref]$errors)
 foreach ($definition in $collector.FindAll({ param($ast) $ast -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $ast.Name -in @('Protect-Path','Get-AutomationInteropFacts') }, $false)) {
  . ([scriptblock]::Create($definition.Extent.Text))
 }
 $invalid = Get-AutomationInteropFacts $interop 'twincat-install-dir'
 if ($invalid.valid -or $invalid.reason -notlike '*identity does not match*') { throw 'Mismatched CLR metadata was not rejected.' }
 $linked = Join-Path $root 'linked-interop'
 $null = New-Item -ItemType Junction -Path $linked -Target $root
 try {
  $invalid = Get-AutomationInteropFacts (Join-Path $linked 'TCatSysManagerLib.dll') 'twincat-install-dir'
  if ($invalid.valid -or $invalid.reason -notlike '*reparse point*') { throw 'A linked interop ancestor was not rejected.' }
 } finally { [IO.Directory]::Delete($linked) }
 Write-Host 'PASS interop collection refuses mismatched CLR identity and linked ancestors.'
 $hostRoot=Join-Path $root 'fake-host'; $ext=Join-Path $hostRoot 'Common7/IDE/Extensions'
 New-Item -ItemType Directory $ext -Force | Out-Null
 $marker=Join-Path $ext 'extensions.configurationchanged'; Set-Content $marker 'keep'
 $targets = (Get-Content "$PSScriptRoot/../native/host-targets.json" -Raw | ConvertFrom-Json).targets
 $target = $targets | Where-Object id -CEQ 'tcxaeshell-x86-tc4024'
 function New-Package($version) {
  $p=Join-Path $root "package-$version"
  foreach ($architecture in @('X86','Amd64')) {
   $h = Join-Path $p ('host/' + $architecture.ToLowerInvariant())
   New-Item -ItemType Directory $h -Force | Out-Null
   Copy-Item -LiteralPath $hostDll -Destination $h
   Copy-Item -LiteralPath "$PSScriptRoot/../native/IdeHost/$architecture/source.extension.vsixmanifest" -Destination (Join-Path $h 'extension.vsixmanifest')
   Set-Content (Join-Path $h 'payload.txt') $version
  }
  foreach ($relative in ($packageBinaries + $engineeringProviders)) {
   $binary = Join-Path $p $relative
   $null = [IO.Directory]::CreateDirectory((Split-Path $binary -Parent))
   if (-not (Test-Path -LiteralPath $binary)) { Copy-Item -LiteralPath $hostDll -Destination $binary }
  }
  $paths = [Collections.Generic.List[string]]::new()
  foreach ($file in Get-ChildItem -LiteralPath $p -File -Recurse) { $paths.Add($file.FullName.Substring($p.Length + 1).Replace('\','/')) }
  $paths.Sort([Comparison[string]]{ param($left, $right) Compare-InventoryPath $left $right })
  $files = @(foreach ($path in $paths) {
   $file = Get-Item -LiteralPath (Join-Path $p $path)
   @{path=$path;size=$file.Length;sha256=(Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()}
  })
  @{schemaVersion=1;version=$version;platform='win32';architecture='x64';files=$files} | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $p 'application-manifest.json')
  return $p
 }
 $p1=New-Package '1.0.0'; $p2=New-Package '1.1.0'; $p3=New-Package '1.2.0'
 $choices = @(foreach ($modern in @($targets | Where-Object { $_.id -like '*4026' })) {
  $id = 'tcxaeshell:' + $modern.match.registryKey.path.Substring('SOFTWARE\Beckhoff\'.Length)
  $modernRoot = Join-Path $root $modern.id
  $modernMarker = Join-Path $modernRoot $modern.payload.configurationChangedMarker
  $null = [IO.Directory]::CreateDirectory((Split-Path $modernMarker -Parent))
  Set-Content -LiteralPath $modernMarker -Value 'keep'
  [pscustomobject]@{hostRoot=$modernRoot;target=$modern;hostId=$id}
 })
 if ((Select-InstallerHost $choices '' $null).hostId -cne 'tcxaeshell:TcXaeShell\17.0' -or
     (Select-InstallerHost $choices 'tcxaeshell:TcXaeShell\15.0' $null).target.id -cne 'tcxaeshell-x86-tc4026') { throw 'Incorrect fresh or explicit host selection.' }
 $localInterop = Join-Path $root 'Components\TcBlockDiagram\Common\TCatSysManagerLib.dll'
 $gacInterop = Join-Path $env:WINDIR 'Microsoft.NET\assembly\GAC_MSIL\TCatSysManagerLib\v4.0_3.4.0.0__180016cd49e5e8c3\TCatSysManagerLib.dll'
 $classicFacts = @{ registeredInstallRoot=$root; automationInterop=@{ valid=$true; path=$localInterop; source='twincat-install-dir' } }
 $modernFacts = @{ automationInterop=@{ valid=$true; path=$gacInterop; source='dotnet-gac' } }
 if ((Get-InstallerInterop $classicFacts $target) -ine $localInterop -or (Get-InstallerInterop $modernFacts $choices[1].target) -ine $gacInterop) { throw 'Installer did not select the expected interop source.' }
 $refused = $false
 try { $null = Get-InstallerInterop $modernFacts $target } catch { $refused = $_.Exception.Message -like '*Unsupported*source*' }
 if (-not $refused) { throw 'Installer accepted GAC interop for a classic target.' }
 & {
  $selectedExe = Join-Path $choices[1].hostRoot 'Common7\IDE\TcXaeShell.exe'
  $unrelatedExe = Join-Path $choices[0].hostRoot 'Common7\IDE\TcXaeShell.exe'
  function Get-Process { [pscustomobject]@{Path=$unrelatedExe} }
  Assert-HostClosed $selectedExe
  $refused = $false
  try { Assert-HostClosed $unrelatedExe } catch { $refused = $_.Exception.Message -like 'Close the selected*' }
  if (-not $refused) { throw 'Installer accepted the selected running host.' }
  function Get-Process { [pscustomobject]@{Path=$null} }
  $refusedNull = $false
  try { Assert-HostClosed $selectedExe } catch { $refusedNull = $_.Exception.Message -like 'Close the selected*' }
  if (-not $refusedNull) { throw 'Installer accepted a running host with an unreadable executable path.' }
 }
 Write-Host 'PASS interop source contracts and selected-executable process guard.'
 foreach ($choice in $choices) {
  $modernInstall = Join-Path $root ('installed-' + $choice.target.id)
  $modernArgs = @{InstallRoot=$modernInstall;HostRoot=$choice.hostRoot;Interop=$interop;Target=$choice.target}
  $modernState = Invoke-HostTransaction @modernArgs -Action Install -Package $p1 -MachineWide
  $expectedExtension = Join-Path $choice.hostRoot $choice.target.payload.installDirectory
  if ($modernState.extensionDirectory -cne $expectedExtension -or $modernState.hostId -cne $choice.hostId) { throw 'Incorrect modern host recorded in state.' }
  $legacyState = [pscustomobject]@{targetId=$choice.target.id;hostRoot=$choice.hostRoot}
  if ((Select-InstallerHost $choices '' $legacyState).hostId -cne $choice.hostId) { throw 'Legacy state did not select the installed host.' }
  $null = Invoke-HostTransaction @modernArgs -Action Install -Package $p2 -MachineWide
  $modernState = Invoke-HostTransaction @modernArgs -Action Rollback
  if ($modernState.current -cne '1.0.0' -or $modernState.previous -cne '1.1.0' -or $modernState.targetId -cne $choice.target.id) { throw 'Modern host rollback selected the wrong snapshot.' }
  Invoke-HostTransaction @modernArgs -Action Uninstall -MachineWide
  if ((Test-Path -LiteralPath $expectedExtension) -or (Test-Path -LiteralPath $modernInstall)) { throw 'Modern host uninstall left managed files.' }
 }
 Write-Host 'PASS both 4026 host transactions, fresh and explicit selection, and legacy state selection.'
 $install=Join-Path $root 'owned'; $args=@{InstallRoot=$install;HostRoot=$hostRoot;Interop=$interop;Target=$target}
 $policy = Join-Path $root 'custom-policy'
 $state=Invoke-HostTransaction @args -Action Install -Package $p1 -PolicyStateRoot $policy
 $operatorSid = $state.policyUserSid
 $operatorStateRoot = $state.policyStateRoot
 $payload=Join-Path $ext 'TwinCatAssistant.Native.X86'
 if ((Get-Content (Join-Path $payload 'payload.txt')).Trim() -ne '1.0.0') { throw 'Install failed.' }
 New-Item -ItemType Directory (Join-Path $install 'operator-data') | Out-Null
 Set-Content (Join-Path $install 'operator-data/chat') 'preserved'
 Add-Type -AssemblyName System.Security
 $login=[Text.Encoding]::UTF8.GetBytes('synthetic-login-sentinel-not-provider-credentials')
 $protected=[Security.Cryptography.ProtectedData]::Protect($login,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 [IO.File]::WriteAllBytes((Join-Path $install 'operator-data/login.bin'),$protected)
 [IO.File]::WriteAllText((Join-Path $install 'operator-data/binding.json'),'{"session":"synthetic","project":"PLC_A"}')
 $dataHashes=@{}
 foreach($file in Get-ChildItem (Join-Path $install 'operator-data') -File){$dataHashes[$file.Name]=(Get-FileHash $file.FullName).Hash}
 $state=Invoke-HostTransaction @args -Action Install -Package $p2 -MachineWide
 if ($state.previous -ne '1.0.0') { throw 'Update failed.' }
 $upgradedState = Get-Content -LiteralPath (Join-Path $install 'state.json') -Raw | ConvertFrom-Json
 if ($upgradedState.policyUserSid -cne $operatorSid -or $upgradedState.policyStateRoot -cne $operatorStateRoot) {
  throw 'Machine-wide upgrade replaced the operator policy binding.'
 }
 $failed=$false; try { Invoke-HostTransaction @args -Action Install -Package $p3 -InjectFailure after-stage | Out-Null } catch { $failed=$true }
 if (-not $failed -or (Get-Content (Join-Path $payload 'payload.txt')).Trim() -ne '1.1.0' -or (Test-Path (Join-Path $install 'versions/1.2.0'))) { throw 'Failed staging reserved a version or changed the installed payload.' }
 if (@(Get-ChildItem -LiteralPath $hostRoot -Directory -Filter '.assistant-stage-*').Count) { throw 'Failed staging left a partial payload.' }
 $failed=$false; try { Invoke-HostTransaction @args -Action Install -Package $p3 -InjectFailure after-swap | Out-Null } catch { $failed=$true }
 if (-not $failed -or (Get-Content (Join-Path $payload 'payload.txt')).Trim() -ne '1.1.0') { throw 'Failed update was not restored.' }
 if (Test-Path (Join-Path $install 'versions/1.2.0')) { throw 'Failed update left its version reserved.' }
 $lock=[IO.File]::Open((Join-Path $install '.lock'),[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
 try { $failed=$false; try { Invoke-HostTransaction @args -Action Rollback | Out-Null } catch { $failed=$true }; if (-not $failed) { throw 'Concurrent update accepted.' } } finally { $lock.Dispose() }
 $hostLock=[IO.File]::Open((Join-Path $hostRoot '.twincat-assistant-deployment.lock'),[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
 try { $failed=$false; try { Invoke-HostTransaction @args -Action Rollback | Out-Null } catch { $failed=$true }; if (-not $failed) { throw 'Concurrent host update accepted.' } } finally { $hostLock.Dispose() }
 $retainedSelector = Join-Path $install 'versions/1.0.0/extension/assistant-installation.json'
 $retainedSelectorText = [IO.File]::ReadAllText($retainedSelector)
 $invalidSelection = $retainedSelectorText | ConvertFrom-Json
 $invalidSelection | Add-Member -NotePropertyName unexpected -NotePropertyValue $true
 [IO.File]::WriteAllText($retainedSelector, ($invalidSelection | ConvertTo-Json))
 $stateBefore = [IO.File]::ReadAllText((Join-Path $install 'state.json'))
 $liveBefore = Get-TreeDigest $payload
 try {
  $failure = $null
  try { Invoke-HostTransaction @args -Action Rollback -PolicyStateRoot $policy | Out-Null } catch { $failure = $_.Exception.Message }
  if ($failure -cne 'Invalid application selection.' -or (Test-Path -LiteralPath (Join-Path $install 'transaction.pending')) -or
      [IO.File]::ReadAllText((Join-Path $install 'state.json')) -cne $stateBefore -or (Get-TreeDigest $payload) -cne $liveBefore) {
   throw "Expected retained selector with an extra key to be refused before swap, got '$failure'."
  }
 } finally { [IO.File]::WriteAllText($retainedSelector, $retainedSelectorText) }
 $paddedSelector = $retainedSelectorText.TrimEnd() + (' ' * (65537 - [Text.Encoding]::UTF8.GetByteCount($retainedSelectorText.TrimEnd())))
 [IO.File]::WriteAllText($retainedSelector, $paddedSelector, [Text.UTF8Encoding]::new($false))
 try {
  $failure = $null
  try { Invoke-HostTransaction @args -Action Rollback -PolicyStateRoot $policy | Out-Null } catch { $failure = $_.Exception.Message }
  if ($failure -cne 'Invalid application selection.' -or (Test-Path -LiteralPath (Join-Path $install 'transaction.pending')) -or
      [IO.File]::ReadAllText((Join-Path $install 'state.json')) -cne $stateBefore -or (Get-TreeDigest $payload) -cne $liveBefore) {
   throw "Expected oversized retained selector to be refused before swap, got '$failure'."
  }
 } finally { [IO.File]::WriteAllText($retainedSelector, $retainedSelectorText) }
 $departingInterop = Join-Path $install 'versions/1.1.0/extension/TCatSysManagerLib.dll'
 $liveInterop = Join-Path $payload 'TCatSysManagerLib.dll'
 $savedDepartingInterop = Join-Path $root 'saved-departing-interop.dll'
 Copy-Item -LiteralPath $departingInterop -Destination $savedDepartingInterop -Force
 $priorInterop = Join-Path $root 'prior-interop.dll'
 '[assembly:System.Reflection.AssemblyVersion("3.4.0.0")] public class PriorInteropStub {}' | Set-Content $src
 & $csc /nologo /target:library "/out:$priorInterop" $src
 Copy-Item -LiteralPath $priorInterop -Destination $departingInterop -Force
 Copy-Item -LiteralPath $priorInterop -Destination $liveInterop -Force
 $state = & {
  param($transactionArguments)
  function Start-PolicyRollback([string]$CurrentApplication,[string]$TargetApplication,[string]$StateRoot,[string]$InstallRoot,[string]$TargetId) {
   if ($StateRoot -cne $policy -or $InstallRoot -cne $install -or
       $TargetId -cne $target.id -or
       $CurrentApplication -cne (Join-Path $install 'versions/1.1.0/application') -or
       $TargetApplication -cne (Join-Path $install 'versions/1.0.0/application')) {
    throw 'Unexpected policy rollback fixture input.'
   }
  }
  Invoke-HostTransaction @transactionArguments -Action Rollback -PolicyStateRoot $policy
 } $args
 if ($state.current -ne '1.0.0' -or (Get-Content (Join-Path $payload 'payload.txt')).Trim() -ne '1.0.0') { throw 'Rollback failed when departing interop differed from restored host interop.' }
 Copy-Item -LiteralPath $savedDepartingInterop -Destination $departingInterop -Force
 if ((Get-Content (Join-Path $install 'operator-data/chat')).Trim() -ne 'preserved' -or (Get-Content $marker).Trim() -ne 'keep') { throw 'Operator data or marker content changed.' }
 foreach($name in $dataHashes.Keys){if((Get-FileHash (Join-Path $install ('operator-data/'+$name))).Hash -cne $dataHashes[$name]){throw 'Rollback changed chat/login/binding bytes'}}
 $restored=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes((Join-Path $install 'operator-data/login.bin')),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 if([Convert]::ToBase64String($restored) -cne [Convert]::ToBase64String($login)){throw 'Rollback credentials no longer decrypt for the original user'}
 Set-Content (Join-Path $payload 'payload.txt') 'changed'
 $failed=$false; try { Invoke-HostTransaction @args -Action Rollback | Out-Null } catch { $failed=$true }; if (-not $failed) { throw 'Changed extension accepted.' }
 Copy-Item -LiteralPath (Join-Path $install 'versions/1.0.0/extension/payload.txt') -Destination $payload -Force

 $local = Join-Path $root 'local-app-data'
 $userData = Join-Path $local 'TwinCatAssistant'
 $userFiles = @{
  (Join-Path $userData 'chats/session.json') = 'chat'
  (Join-Path $userData 'provider.json') = 'provider settings'
  (Join-Path $userData 'knowledge/corpus.db') = 'knowledge'
  (Join-Path $userData 'installer-logs/setup.log') = 'previous installer log'
  (Join-Path $policy 'policy.json') = 'custom policy state'
 }
 foreach ($file in $userFiles.Keys) {
  [IO.Directory]::CreateDirectory((Split-Path -Parent $file)) | Out-Null
  [IO.File]::WriteAllText($file, $userFiles[$file])
 }
 function Assert-UserDataPreserved {
  foreach ($file in $userFiles.Keys) {
   if ([IO.File]::ReadAllText($file) -cne $userFiles[$file]) { throw "Uninstall changed user data: $file" }
  }
 }
 $state = Invoke-HostTransaction @args -Action Install -Package $p3 -PolicyStateRoot $policy
 if ($state.previous -ne '1.0.0' -or -not (Test-Path -LiteralPath (Join-Path $install 'versions/1.0.0'))) { throw 'Uninstall fixture has no retained version.' }
 $remove = @{InstallRoot=$install; HostRoot=$hostRoot; Target=$target; PolicyStateRoot=$policy}
 function Invoke-TestUninstall([string]$reason, [string]$injectFailure) {
  $stamp = [DateTime]::UtcNow.AddDays(-1)
  (Get-Item -LiteralPath $marker).LastWriteTimeUtc = $stamp
  $stamp = (Get-Item -LiteralPath $marker).LastWriteTimeUtc
  $failure = $null
  try { Invoke-HostTransaction @remove -Action Uninstall -InjectFailure $injectFailure }
  catch { $failure = $_ }
  if ($reason) {
   if (-not $failure -or $failure.Exception.Message -notlike "*$reason*") { throw "Expected uninstall refusal '$reason', got '$failure'." }
   if (-not (Test-Path -LiteralPath $install -PathType Container) -or
       (Get-Content -LiteralPath (Join-Path $payload 'payload.txt')).Trim() -cne '1.2.0' -or
       (Get-Item -LiteralPath $marker).LastWriteTimeUtc -ne $stamp) { throw "Refused uninstall changed the installation: $reason" }
  } else {
   if ($failure) { throw $failure }
   if ((Test-Path -LiteralPath $install) -or (Test-Path -LiteralPath $payload) -or
       (Get-Item -LiteralPath $marker).LastWriteTimeUtc -le $stamp -or
       @(Get-ChildItem -LiteralPath $hostRoot -Directory -Force -Filter '.assistant-old-*').Count) { throw 'Uninstall did not remove the installation and refresh the host marker.' }
  }
  if ((Get-Content -LiteralPath $marker -Raw).Trim() -cne 'keep') { throw 'Uninstall changed the host marker contents.' }
  Assert-UserDataPreserved
 }
 $priorLocal = $env:LOCALAPPDATA
 try {
  $env:LOCALAPPDATA = $local
  $owned = Join-Path $install '.assistant-install-root'
  $savedOwner = Join-Path $root 'saved-root-owner'
  [IO.File]::Move($owned, $savedOwner)
  Invoke-TestUninstall 'unowned installation root'
  if (Test-Path -LiteralPath $owned) { throw 'Uninstall adopted an unowned root.' }
  [IO.File]::Move($savedOwner, $owned)
  $pending = Join-Path $install 'transaction.pending'
  [IO.File]::WriteAllText($pending, 'recovery required')
  Invoke-TestUninstall 'manual recovery'
  if ([IO.File]::ReadAllText($pending) -cne 'recovery required') { throw 'Pending journal was modified.' }
  Remove-Item -LiteralPath $pending
  $statePath = Join-Path $install 'state.json'
  $stateText = [IO.File]::ReadAllText($statePath)
  $foreignState = $stateText | ConvertFrom-Json
  $foreignState.hostRoot = Join-Path $root 'other-host'
  $foreignStateText = $foreignState | ConvertTo-Json
  [IO.File]::WriteAllText($statePath, $foreignStateText)
  Invoke-TestUninstall 'Installation belongs to another host'
  if ([IO.File]::ReadAllText($statePath) -cne $foreignStateText) { throw 'Foreign installation state was modified.' }
  [IO.File]::WriteAllText($statePath, $stateText)
  $overlappingState = $stateText | ConvertFrom-Json
  $overlappingState.policyStateRoot = Join-Path $install 'recorded-policy-state'
  [IO.File]::WriteAllText($statePath, ($overlappingState | ConvertTo-Json))
  $remove.PolicyStateRoot = $null
  Invoke-TestUninstall 'overlaps the host or persistent user data'
  $remove.PolicyStateRoot = $policy
  [IO.File]::WriteAllText($statePath, $stateText)
  $owner = Join-Path $payload '.assistant-owner'
  $ownerText = [IO.File]::ReadAllText($owner)
  $foreignOwner = $ownerText.Replace('1.2.0', '1.1.0')
  [IO.File]::WriteAllText($owner, $foreignOwner)
  Invoke-TestUninstall 'ownership marker mismatch'
  if ([IO.File]::ReadAllText($owner) -cne $foreignOwner) { throw 'Foreign extension owner was modified.' }
  [IO.File]::WriteAllText($owner, $ownerText)
  $selector = Join-Path $payload 'assistant-installation.json'
  $selectorText = [IO.File]::ReadAllText($selector)
  $selection = $selectorText | ConvertFrom-Json
  $selection.applicationRoot = Join-Path $root 'other-install/versions/1.2.0/application'
  $foreignSelector = $selection | ConvertTo-Json
  [IO.File]::WriteAllText($selector, $foreignSelector)
  Invoke-TestUninstall 'Invalid application selection for this install root'
  if ([IO.File]::ReadAllText($selector) -cne $foreignSelector) { throw 'Foreign extension selection was modified.' }
  [IO.File]::WriteAllText($selector, $selectorText)
  foreach ($parent in @((Join-Path $install 'versions/1.0.0'), $payload)) {
   $junction = Join-Path $parent 'junction'
   New-Item -ItemType Junction -Path $junction -Target $userData | Out-Null
   try {
    Invoke-TestUninstall 'Reparse point refused'
    if (-not ((Get-Item -LiteralPath $junction -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
     throw 'Uninstall replaced the junction.'
    }
   } finally { [IO.Directory]::Delete($junction) }
  }
  $remove.InstallRoot = $userData
  $remove.PolicyStateRoot = $null
  Invoke-TestUninstall 'overlaps the host or persistent user data'
  $remove.InstallRoot = $install
  $remove.PolicyStateRoot = $policy

  $freeDrive = 90..68 | ForEach-Object { "$([char]$_):" } | Where-Object { $_ -notin [IO.Directory]::GetLogicalDrives().TrimEnd('\') } | Select-Object -First 1
  if ($freeDrive) {
   & subst.exe $freeDrive $root | Out-Null
   if ($LASTEXITCODE -eq 0) {
    try {
     $remove.PolicyStateRoot = "$freeDrive\owned\not-yet-created"
     Invoke-TestUninstall 'overlaps the host or persistent user data'
     $remove.PolicyStateRoot = $policy
     $remove.InstallRoot = "$freeDrive\local-app-data\TwinCatAssistant"
     Invoke-TestUninstall 'physical drive is required'
     Write-Host 'PASS: SUBST install root and aliased missing policy path refused.'
    } finally {
     $remove.InstallRoot = $install
     $remove.PolicyStateRoot = $policy
     & subst.exe $freeDrive /D | Out-Null
     if ($LASTEXITCODE) { throw 'Failed to remove the synthetic SUBST drive.' }
    }
   } else { $freeDrive = $null }
  }
  if (-not $freeDrive) {
   $aliasRoot = Join-Path $root 'policy-alias'
   New-Item -ItemType Junction -Path $aliasRoot -Target $install | Out-Null
   try {
    $remove.PolicyStateRoot = Join-Path $aliasRoot 'not-yet-created'
    Invoke-TestUninstall 'overlaps the host or persistent user data'
    Write-Host 'PASS: aliased missing policy path refused through a junction (SUBST unavailable).'
   } finally {
    $remove.PolicyStateRoot = $policy
    [IO.Directory]::Delete($aliasRoot)
   }
  }
  if ($freeDrive) {
   $volumeRoot = [IO.Path]::GetPathRoot($install)
   & subst.exe $freeDrive $volumeRoot | Out-Null
   if ($LASTEXITCODE) { throw 'Failed to create a volume-root SUBST drive.' }
   try {
    $remove.InstallRoot = "$freeDrive\$($install.Substring($volumeRoot.Length))"
    Invoke-TestUninstall 'physical drive is required'
    Write-Host 'PASS: volume-root SUBST install root refused.'
   } finally {
    $remove.InstallRoot = $install
    & subst.exe $freeDrive /D | Out-Null
    if ($LASTEXITCODE) { throw 'Failed to remove the volume-root SUBST drive.' }
   }
  }

  $ancestor = Join-Path $root 'pinned-ancestor'
  $renamedAncestor = Join-Path $root 'renamed-ancestor'
  $nestedInstall = Join-Path $ancestor 'nested\install'
  [IO.Directory]::CreateDirectory($nestedInstall) | Out-Null
  $pin = [TwinCatAssistant.Installer.UninstallRoot]::Pin($nestedInstall)
  try {
   $renameBlocked = $false
   try { [IO.Directory]::Move($ancestor, $renamedAncestor) }
   catch { $renameBlocked = $true }
   if (-not $renameBlocked -or -not (Test-Path -LiteralPath $nestedInstall -PathType Container)) {
    throw 'Install root ancestor could be renamed during preflight.'
   }
  } finally { $pin.Dispose() }
  [IO.Directory]::Move($ancestor, $renamedAncestor)

  Invoke-TestUninstall 'Injected failure' 'after-swap'
  if (Test-Path -LiteralPath $pending) { throw 'Recovered uninstall left a pending journal.' }

  $transactionSource = Get-Content -LiteralPath "$PSScriptRoot/installer/HostTransaction.ps1" -Raw
  if ($transactionSource -match '\bDirectory\s*\.\s*EnumerateFileSystemEntries\s*\(') {
   throw 'Uninstall must enumerate volume GUID paths without Directory.EnumerateFileSystemEntries.'
  }
  $nestedRelative = 'enumeration\first\second\third'
  foreach ($tree in @($install, $payload)) {
   $nested = Join-Path $tree $nestedRelative
   [IO.Directory]::CreateDirectory((Join-Path $nested 'empty')) | Out-Null
   [IO.File]::WriteAllText((Join-Path $nested 'payload.txt'), 'nested uninstall payload')
  }
  $pin = [TwinCatAssistant.Installer.UninstallRoot]::Pin($install)
  try {
   if (-not $pin.VolumePath.StartsWith('\\?\Volume{', [StringComparison]::OrdinalIgnoreCase)) {
    throw "Expected a volume GUID path, got '$($pin.VolumePath)'."
   }
   $pin.CaptureTree()
   if ($pin.RequireDirectory("$nestedRelative\empty") -cne ($pin.VolumePath + "\$nestedRelative\empty")) {
    throw 'Win32 enumeration did not capture the nested empty directory.'
   }
  } finally { $pin.Dispose() }
  Invoke-TestUninstall
  Write-Host 'PASS: Win32 enumeration captured nested volume GUID entries and full uninstall removed both trees.'

  Invoke-HostTransaction @args -Action Install -Package $p1 -MachineWide | Out-Null
  $freshState = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
  if ($freshState.PSObject.Properties['policyUserSid'] -or $freshState.PSObject.Properties['policyStateRoot'] -or
      $freshState.PSObject.Properties['policyStateVolumePath']) {
   throw 'Fresh machine-wide install persisted a policy rollback binding.'
  }
  $failure = $null
  try { Invoke-HostTransaction @args -Action Rollback -PolicyStateRoot $policy | Out-Null }
  catch { $failure = $_ }
  if (!$failure -or $failure.Exception.Message -notlike '*Fresh machine-wide MSI installations do not record one*') {
   throw "Expected unbound machine-wide rollback refusal, got '$failure'."
  }
  $remove.PolicyStateRoot = $null
  $restrictedAcl = [IO.Directory]::GetAccessControl($userData)
  $denyList = [Security.AccessControl.FileSystemAccessRule]::new(
   [Security.Principal.SecurityIdentifier]::new($operatorSid), 'ListDirectory', 'Deny')
  $restrictedAcl.AddAccessRule($denyList)
  try {
   [IO.Directory]::SetAccessControl($userData, $restrictedAcl)
   try {
    $null = [IO.Directory]::GetFileSystemEntries($userData)
    throw 'The fixture user data directory could be listed.'
   } catch [UnauthorizedAccessException] {}
   Invoke-HostTransaction @remove -Action Uninstall -MachineWide
  } finally {
   $restrictedAcl.RemoveAccessRuleSpecific($denyList)
   [IO.Directory]::SetAccessControl($userData, $restrictedAcl)
   $remove.PolicyStateRoot = $policy
  }
  if ((Test-Path -LiteralPath $install) -or (Test-Path -LiteralPath $payload)) { throw 'Machine-wide uninstall left installed files.' }
  Assert-UserDataPreserved
  Write-Host 'PASS: machine-wide upgrade preserved operator rollback and fresh machine-wide install refused policy rollback and uninstalled with an unreadable user data directory.'

  $operatorPolicy = Join-Path $userData 'operator-state'
  [IO.Directory]::CreateDirectory($operatorPolicy) | Out-Null
  $userFiles[(Join-Path $operatorPolicy 'policy.json')] = 'operator-private policy state'
  [IO.File]::WriteAllText((Join-Path $operatorPolicy 'policy.json'), 'operator-private policy state')
  Invoke-HostTransaction @args -Action Install -Package $p1 -PolicyStateRoot $operatorPolicy | Out-Null
  $operatorVolume = [TwinCatAssistant.Installer.UninstallRoot]::ResolveVolumePath($operatorPolicy)
  $installedState = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
  if ($installedState.policyStateVolumePath -cne $operatorVolume) {
   throw 'Operator install did not persist the canonical policy StateRoot volume path.'
  }

  function Assert-VolumeAccessDenied([string]$path) {
   $failure = $null
   try { [TwinCatAssistant.Installer.UninstallRoot]::ResolveVolumePath($path) | Out-Null }
   catch { $failure = $_.Exception.GetBaseException() }
   if ($failure -isnot [ComponentModel.Win32Exception] -or $failure.NativeErrorCode -ne 5) {
    throw "Expected Win32 error 5 from strict volume resolution of '$path', got '$failure'."
   }
  }
  $privateVolume = [TwinCatAssistant.Installer.UninstallRoot]::ResolveVolumePath($userData)
  $overlappingVolumes = @($privateVolume, ($privateVolume + '\sibling-install'))
  $privateRemove = @{ HostRoot=$hostRoot; Target=$target }
  $denyRead = [Security.AccessControl.FileSystemAccessRule]::new(
   [Security.Principal.SecurityIdentifier]::new($operatorSid), 'ReadData, Traverse, ReadAttributes',
   'ContainerInherit, ObjectInherit', 'None', 'Deny')
  $explicitParent = Join-Path $root 'explicit-policy-parent'
  $explicitBoundary = Join-Path $explicitParent 'private-data'
  $privatePolicy = Join-Path $explicitBoundary 'policy-state'
  [IO.Directory]::CreateDirectory($privatePolicy) | Out-Null
  $explicitAcl = [IO.Directory]::GetAccessControl($explicitBoundary)
  $explicitAcl.AddAccessRule($denyRead)
  try {
   [IO.Directory]::SetAccessControl($explicitBoundary, $explicitAcl)
   Assert-VolumeAccessDenied $privatePolicy
   $failure = $null
   try { Invoke-HostTransaction @privateRemove -Action Uninstall -MachineWide -InstallRoot $explicitParent -PolicyStateRoot $privatePolicy }
   catch { $failure = $_ }
   if (-not $failure -or $failure.Exception.Message -notlike '*overlaps the host or persistent user data*') {
    throw "Expected uninstall refusal for the explicit ACL-denied policy path, got '$failure'."
   }
  } finally {
   $explicitAcl.RemoveAccessRuleSpecific($denyRead)
   [IO.Directory]::SetAccessControl($explicitBoundary, $explicitAcl)
  }

  $junction = Join-Path $local 'restricted-junction'
  New-Item -ItemType Junction -Path $junction -Target $userData | Out-Null
  try {
   $restrictedAcl = [IO.Directory]::GetAccessControl($userData)
   $restrictedAcl.AddAccessRule($denyRead)
   try {
    [IO.Directory]::SetAccessControl($userData, $restrictedAcl)
    $privateDacl = [IO.Directory]::GetAccessControl($userData).GetSecurityDescriptorSddlForm('Access')
    Assert-VolumeAccessDenied $operatorPolicy

    $state = Invoke-HostTransaction @args -Action Install -Package $p2 -MachineWide
    $upgradedState = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    if ($state.current -cne '1.1.0' -or $upgradedState.policyUserSid -cne $operatorSid -or
        $upgradedState.policyStateRoot -cne $operatorPolicy -or $upgradedState.policyStateVolumePath -cne $operatorVolume) {
     throw 'Machine-wide upgrade failed to preserve the ACL-denied operator policy binding.'
    }

    foreach ($volume in $overlappingVolumes) {
     if (-not [TwinCatAssistant.Installer.UninstallRoot]::OverlapsProtectedPath($volume, $operatorPolicy)) {
      throw "Expected overlap with the ACL-denied boundary for '$volume'."
     }
    }
    $installVolume = [TwinCatAssistant.Installer.UninstallRoot]::ResolveVolumePath($install)
    if ([TwinCatAssistant.Installer.UninstallRoot]::OverlapsProtectedPath($installVolume, $operatorPolicy)) {
     throw 'The denied policy boundary must be disjoint from the install root to isolate the recorded volume check.'
    }
    $upgradedStateText = [IO.File]::ReadAllText($statePath)
    foreach ($case in @(
     @{ Volume = "$installVolume\recorded-policy-state"; Reason = 'Install root overlaps the recorded policy StateRoot volume path.' }
     @{ Volume = "$installVolume\..\policy-state"; Reason = 'Invalid recorded policy StateRoot volume path.' }
    )) {
     $upgradedState.policyStateVolumePath = $case.Volume
     $testStateText = $upgradedState | ConvertTo-Json
     [IO.File]::WriteAllText($statePath, $testStateText)
     foreach ($action in @('Install', 'Uninstall')) {
      $failure = $null
      try { Invoke-HostTransaction @args -Action $action -MachineWide -Package $p3 | Out-Null }
      catch { $failure = $_ }
      if (-not $failure -or $failure.Exception.Message -cne $case.Reason) {
       throw "Expected machine-wide ${action} refusal '$($case.Reason)', got '$failure'."
      }
      if ([IO.File]::ReadAllText($statePath) -cne $testStateText -or
          (Get-Content -LiteralPath (Join-Path $payload 'payload.txt')).Trim() -cne '1.1.0' -or
          (Test-Path -LiteralPath (Join-Path $install 'versions/1.2.0'))) {
       throw "Refused machine-wide ${action} changed the installation."
      }
     }
    }
    [IO.File]::WriteAllText($statePath, $upgradedStateText)

    & icacls.exe $junction /L /deny "*${operatorSid}:(RD,REA,RA,X)" | Out-Null
    if ($LASTEXITCODE) { throw 'Failed to deny access on the synthetic junction.' }
    try {
     $junctionPolicy = Join-Path $junction 'operator-state'
     Assert-VolumeAccessDenied $junctionPolicy
     $failure = $null
     try { Invoke-HostTransaction @privateRemove -Action Uninstall -MachineWide -InstallRoot $install -PolicyStateRoot $junctionPolicy }
     catch { $failure = $_ }
     if (-not $failure -or $failure.Exception.GetBaseException().Message -notlike '*Reparse point refused: *restricted-junction') {
      throw "Expected ACL-denied junction refusal, got '$failure'."
     }
    } finally {
     & icacls.exe $junction /L /remove:d "*$operatorSid" | Out-Null
     if ($LASTEXITCODE) { throw 'Failed to restore access on the synthetic junction.' }
    }

    # Model a Beta 13 binding while the operator profile remains inaccessible.
    $upgradedState.PSObject.Properties.Remove('policyStateVolumePath')
    [IO.File]::WriteAllText($statePath, ($upgradedState | ConvertTo-Json))
    $state = Invoke-HostTransaction @args -Action Install -Package $p3 -MachineWide
    $legacyState = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    if ($state.current -cne '1.2.0' -or $legacyState.policyUserSid -cne $operatorSid -or
        $legacyState.policyStateRoot -cne $operatorPolicy -or $legacyState.PSObject.Properties['policyStateVolumePath']) {
     throw 'Machine-wide upgrade failed to preserve the legacy ACL-denied policy binding.'
    }
    Invoke-HostTransaction @privateRemove -Action Uninstall -MachineWide -InstallRoot $install
    if ((Test-Path -LiteralPath $install) -or (Test-Path -LiteralPath $payload)) { throw 'Machine-wide uninstall left installed files.' }
    Assert-VolumeAccessDenied $operatorPolicy
    if ([IO.Directory]::GetAccessControl($userData).GetSecurityDescriptorSddlForm('Access') -cne $privateDacl) {
     throw 'Machine-wide transactions changed the operator data DACL.'
    }
   } finally {
    $restrictedAcl.RemoveAccessRuleSpecific($denyRead)
    [IO.Directory]::SetAccessControl($userData, $restrictedAcl)
   }
  } finally { [IO.Directory]::Delete($junction) }
  Assert-UserDataPreserved
  Write-Host 'PASS: operator install recorded the policy volume path, and machine-wide transactions preserved both current and legacy ACL-denied bindings and refused boundary overlaps, recorded volume overlaps, invalid volume paths, and a denied junction.'

  Invoke-HostTransaction @args -Action Install -Package $p1 | Out-Null
  Remove-Item -LiteralPath $payload -Recurse -Force
  $backup = Join-Path $root 'copied-install'
  [IO.Directory]::CreateDirectory($backup) | Out-Null
  Copy-Item -LiteralPath $owned, $statePath -Destination $backup
  $sentinel = Join-Path $backup 'unrelated.txt'
  [IO.File]::WriteAllText($sentinel, 'keep this backup file')
  $sentinelHash = (Get-FileHash -LiteralPath $sentinel).Hash
  $stamp = (Get-Item -LiteralPath $marker).LastWriteTimeUtc
  function Assert-BackupUninstallRefused([string]$reason) {
    $failure = $null
    try { Invoke-HostTransaction @remove -Action Uninstall }
    catch { $failure = $_ }
    if (-not $failure -or $failure.Exception.Message -notlike "*$reason*") {
     throw "Expected backup uninstall refusal '$reason', got '$failure'."
    }
    if ((Get-FileHash -LiteralPath $sentinel).Hash -cne $sentinelHash -or
        (Get-Item -LiteralPath $marker).LastWriteTimeUtc -ne $stamp -or (Test-Path -LiteralPath $payload)) {
     throw 'Refused backup uninstall modified the sentinel or host.'
    }
  }
  $remove.InstallRoot = $backup
  try {
   Assert-BackupUninstallRefused 'Required retained directory is missing'
   Copy-Item -LiteralPath (Join-Path $install 'versions') -Destination $backup -Recurse
   Assert-BackupUninstallRefused 'Invalid application selection for this install root'
  } finally { $remove.InstallRoot = $install }
  Invoke-TestUninstall

  Invoke-HostTransaction @args -Action Install -Package $p1 | Out-Null
  # Include a BOM so the fixture catches text-based reconstruction of the records.
  $hashes = @{}
  foreach ($record in @($owned, $statePath)) {
   [IO.File]::WriteAllText($record, [IO.File]::ReadAllText($record), [Text.UTF8Encoding]::new($true))
   $hashes[$record] = (Get-FileHash -LiteralPath $record).Hash
  }
  $failure = $null
  try { Invoke-HostTransaction @remove -Action Uninstall -InjectFailure before-root-delete }
  catch { $failure = $_.Exception.GetBaseException() }
  if ($failure -isnot [ComponentModel.Win32Exception] -or $failure.NativeErrorCode -ne 145 -or
      -not (Test-Path -LiteralPath (Join-Path $install '.fixture-late-file'))) {
   throw "Expected a nonempty-root deletion failure, got '$failure'."
  }
  foreach ($record in $hashes.Keys) {
   if ((Get-FileHash -LiteralPath $record).Hash -cne $hashes[$record]) { throw "Recovery record changed: $record" }
  }
  $journal = Get-Content -LiteralPath $pending -Raw | ConvertFrom-Json
  if ($journal.action -cne 'Uninstall' -or $journal.hostRoot -cne $hostRoot -or $journal.extension -cne $payload -or
      $journal.marker -cne $marker -or (Test-Path -LiteralPath $journal.old) -or (Test-Path -LiteralPath $payload)) {
   throw 'Uninstall journal was not restored with the staged removal details.'
  }
  Assert-UserDataPreserved
  Write-Host 'PASS: nonempty-root deletion failure preserved ownership, state, and the uninstall journal.'
 } finally { $env:LOCALAPPDATA = $priorLocal }
 Write-Host 'PASS: uninstall after install/update and with missing extension, ancestor pinning, copied root refusal, marker refresh, untouched user/policy data, ownership and junction refusal, and recovery after a failed swap.'
 $badInterop=Join-Path $root 'wrong.dll'; '[assembly:System.Reflection.AssemblyVersion("2.0.0.0")] public class Wrong {}' | Set-Content $src
 & $csc /nologo /target:library "/out:$badInterop" $src
 $failed=$false; try { Assert-Interop $hostDll $badInterop } catch { $failed=$true }; if (-not $failed) { throw 'Wrong interop accepted.' }
 Copy-Item $interop (Join-Path $p1 'host/x86/TCatSysManagerLib.dll')
 $failed=$false; try { Assert-HostPayload $p1 $target | Out-Null } catch { $failed=$true }; if (-not $failed) { throw 'Bundled interop accepted.' }
 Remove-Item (Join-Path $p1 'host/x86/TCatSysManagerLib.dll')
 $out=Join-Path $root 'out'
 $priorSigningConfig = $env:TWINCAT_ASSISTANT_SIGNING_CONFIG
 try {
  $env:TWINCAT_ASSISTANT_SIGNING_CONFIG = $null
  $setup = & "$PSScriptRoot/Build-WindowsInstaller.ps1" -PackageDirectory $p1 -OutputDirectory $out
 } finally { $env:TWINCAT_ASSISTANT_SIGNING_CONFIG = $priorSigningConfig }
 if ($setup.Name -cne 'TwinCAT-Assistant-1.0.0-x64-setup.exe') { throw 'Expected fixture executable was not built.' }
 Assert-ReleaseVersionInfo $setup.FullName
 $assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($setup.FullName))
 $stream = $assembly.GetManifestResourceStream('payload.zip')
 $archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read)
 try {
  foreach ($name in $installerScripts) {
   if (!$archive.GetEntry($name)) { throw "Missing fixture installer script: $name" }
  }
  foreach ($relative in ($packageBinaries + $engineeringProviders)) {
   $name = ('package/' + $relative).Replace('/','\')
   if (!$archive.GetEntry($name)) { throw "Missing fixture installer payload: $name" }
  }
  if ($archive.GetEntry('AssemblyInfo.cs')) { throw 'Build-only assembly information was packaged.' }
 } finally { $archive.Dispose(); $stream.Dispose() }
 Write-Host 'Synthetic registration, update, rollback, recovery, interop, preservation and executable build passed.'
} finally { Remove-Item -LiteralPath $root -Recurse -Force }
