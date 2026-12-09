Set-StrictMode -Version Latest
function Start-PolicyRollback([string]$CurrentApplication,[string]$TargetApplication,[string]$StateRoot,[string]$InstallRoot,[string]$TargetId) {
    # Validate every byte before executing the CURRENT package. Never load any
    # executable, module or path supplied by an operator configuration. The
    # transaction verifies the installed target before invoking this helper.
    $currentManifest = Test-ApplicationPackage $CurrentApplication
    $targetManifest = Test-ApplicationPackage $TargetApplication
    $embedded = 'runtime/mcp/knowledge/python/python.exe'
    $legacy = 'runtime/mcp/knowledge/twincat-knowledge.exe'
    $module = 'runtime/mcp/knowledge/site-packages/twincat_knowledge/__main__.py'
    if ($currentManifest.files.path -ccontains $legacy -and $targetManifest.files.path -cnotcontains $legacy -and
        $targetManifest.files.path -ccontains $embedded -and $targetManifest.files.path -ccontains $module) {
        # The direct Python runtime recognizes and upgrades policies from the
        # retained launcher package after the installer selects the target.
        return
    }
    $script = Join-Path $CurrentApplication 'src/rollback-policy.mjs'
    $node = Join-Path $CurrentApplication 'runtime/node/node.exe'
    if (-not (Test-Path -LiteralPath $script -PathType Leaf)) { throw 'Use the new C1 installer/runtime for policy-aware rollback; the C0 installer cannot downgrade C1.' }
    $payload = @{state=$StateRoot;target=$TargetApplication;installation=$InstallRoot}
    # Released helpers without this protocol marker require exactly three fields.
    if ($TargetId -and [IO.File]::ReadAllText($script) -cmatch '(?m)^  // rollback-request-supports-targetId\r?$') {
        $payload.targetId = $TargetId
    }
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName=$node; $start.Arguments='"'+$script+'"'
    $start.UseShellExecute=$false; $start.CreateNoWindow=$true
    $start.RedirectStandardInput=$true; $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
    $start.EnvironmentVariables.Clear()
    foreach ($key in @('SystemRoot','WINDIR','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramW6432','COMSPEC','PATHEXT','PATH','TEMP','TMP')) {
        $value=[Environment]::GetEnvironmentVariable($key)
        if ($null -ne $value) { $start.EnvironmentVariables[$key]=$value }
    }
    $programs=if ($env:ProgramW6432) {$env:ProgramW6432} else {$env:ProgramFiles}
    $start.EnvironmentVariables['DOTNET_ROOT']=Join-Path $programs 'dotnet'
    $process=[Diagnostics.Process]::Start($start)
    try {
        $process.StandardInput.WriteLine(($payload | ConvertTo-Json -Compress))
        $read=$process.StandardOutput.ReadLineAsync()
        if (-not $read.Wait(600000) -or $read.Result -cne '{"status":"policy-ready"}' -or $process.HasExited) { throw 'Policy downgrade did not reach its validated ready boundary; retain C1 for recovery.' }
        return $process
    } catch {
        $process.StandardInput.Close()
        if (-not $process.WaitForExit(10000)) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
        throw
    }
}
function Stop-PolicyRollback($Process,[bool]$Complete) {
    if ($Complete) { $Process.StandardInput.WriteLine('swap-complete') }
    $Process.StandardInput.Close()
    if (-not $Process.WaitForExit(10000)) { throw 'Policy helper has not exited; retain transaction.pending and recover with C1.' }
    if ($Complete -and $Process.ExitCode -ne 0) { throw 'Policy helper did not confirm completion; retain transaction.pending.' }
    $Process.Dispose()
}
