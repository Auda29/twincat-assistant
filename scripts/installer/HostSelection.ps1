function Get-InstallerHosts($Inventory, $Targets) {
    foreach ($entry in @($Inventory.evaluation.hosts | Where-Object installerDecision -CEQ 'eligible')) {
        $target = $Targets | Where-Object id -CEQ $entry.targetId
        if (-not $target -or $target.status -cne 'alpha-target' -or $target.payload.installMethod -cne 'unpacked-extension-directory') { continue }
        $registry = $target.match.registryKey
        $expectedId = 'tcxaeshell:' + $registry.path.Substring('SOFTWARE\Beckhoff\'.Length)
        if ($entry.hostId -ine $expectedId -or $Inventory.facts.twinCat.version -cnotin $target.twinCat.verifiedBuilds) { continue }
        $facts = @($Inventory.facts.hosts | Where-Object {
            $_.id -ieq $expectedId -and $_.discoverySource -ceq 'registry' -and $_.registryView -ceq $registry.view -and $_.registryKey -ieq $registry.path
        })
        if ($facts.Count -ne 1 -or $facts[0].dte.progId -cne $target.match.dteProgId -or
            -not $facts[0].dte.registered -or -not $facts[0].dte.matchesExecutable) { continue }
        $root = [Environment]::ExpandEnvironmentVariables($facts[0].registeredRoot)
        $executable = [Environment]::ExpandEnvironmentVariables($facts[0].executable.path)
        if (-not [IO.Path]::IsPathRooted($root) -or -not [IO.Path]::IsPathRooted($executable)) { continue }
        $root = [IO.Path]::GetFullPath($root).TrimEnd('\')
        if ([IO.Path]::GetFullPath($executable) -ine (Join-Path $root "Common7\IDE\$($target.match.executableName)")) { continue }
        [pscustomobject]@{ hostId = $expectedId; target = $target; hostRoot = $root; executable = [IO.Path]::GetFullPath($executable); facts = $facts[0] }
    }
}

function Select-InstallerHost($Eligible, [string]$HostId, $Installed) {
    if ($HostId) {
        $selected = @($Eligible | Where-Object hostId -CEQ $HostId)
        if ($selected.Count -ne 1) { throw "Requested host '$HostId' is not eligible." }
    } elseif ($Installed) {
        $selected = @($Eligible | Where-Object {
            $_.target.id -ceq $Installed.targetId -and $_.hostRoot -ieq $Installed.hostRoot -and
            (-not $Installed.PSObject.Properties['hostId'] -or $_.hostId -ceq $Installed.hostId)
        })
        if ($selected.Count -ne 1) { throw 'The previously installed host is not eligible.' }
    } else {
        $selected = @($Eligible | Sort-Object { if ($_.target.match.processArchitecture -eq 'amd64') { 0 } else { 1 } } | Select-Object -First 1)
        if ($selected.Count -ne 1) { throw 'No eligible TcXaeShell host was found.' }
    }
    return $selected[0]
}

function Get-InstallerInterop($TwinCat, $Target) {
    $interop = [Environment]::ExpandEnvironmentVariables($TwinCat.automationInterop.path)
    if ($TwinCat.automationInterop.valid -ne $true -or -not [IO.Path]::IsPathRooted($interop)) {
        throw 'A verified TwinCAT Automation Interface assembly is required.'
    }
    if ($TwinCat.automationInterop.source -ceq 'twincat-install-dir') {
        $root = [Environment]::ExpandEnvironmentVariables($TwinCat.registeredInstallRoot)
        if (-not [IO.Path]::IsPathRooted($root)) { throw 'TwinCAT installation root is not registered.' }
        $expected = Join-Path $root 'Components\TcBlockDiagram\Common\TCatSysManagerLib.dll'
    } elseif ($TwinCat.automationInterop.source -ceq 'dotnet-gac' -and $Target.twinCat.family -ceq '4026') {
        $expected = Join-Path $env:WINDIR 'Microsoft.NET\assembly\GAC_MSIL\TCatSysManagerLib\v4.0_3.4.0.0__180016cd49e5e8c3\TCatSysManagerLib.dll'
    } else { throw 'Unsupported TwinCAT Automation Interface source.' }
    if ([IO.Path]::GetFullPath($interop) -ine [IO.Path]::GetFullPath($expected)) { throw 'Unexpected TwinCAT Automation Interface path.' }
    return $interop
}
