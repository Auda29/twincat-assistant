param([string]$DotNetRoot)
$ErrorActionPreference = 'Stop'
$taskRepo = Split-Path -Parent $PSScriptRoot
$taskDotnet = if ($DotNetRoot) { Join-Path $DotNetRoot 'dotnet.exe' } else { (Get-Command dotnet.exe).Source }
$taskSdk = (& $taskDotnet --version).Trim()
if ($LASTEXITCODE -ne 0) { throw 'A compatible .NET SDK is required.' }
$taskCsc = Join-Path (Split-Path -Parent $taskDotnet) "sdk/$taskSdk/Roslyn/bincore/csc.dll"
$taskFramework = Join-Path ${env:ProgramFiles(x86)} 'Reference Assemblies/Microsoft/Framework/.NETFramework/v4.7.2'
$taskRefs = @('mscorlib.dll','System.dll','System.Core.dll','System.Drawing.dll','System.Windows.Forms.dll','WindowsBase.dll','PresentationCore.dll','PresentationFramework.dll') |
    ForEach-Object { '/reference:' + (Join-Path $taskFramework $_) }
$taskDirectory = Join-Path ([IO.Path]::GetTempPath()) ('EngineeringDialogPlacement-' + [guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($taskDirectory) | Out-Null
try {
    foreach ($taskArchitecture in @('x86', 'x64')) {
        $taskExe = Join-Path $taskDirectory ($taskArchitecture + '.exe')
        & $taskDotnet exec $taskCsc /nologo /target:exe /langversion:latest "/platform:$taskArchitecture" "/out:$taskExe" $taskRefs `
            (Join-Path $taskRepo 'native/IdeHost/NativeDialogOwner.cs') (Join-Path $PSScriptRoot 'fixtures/EngineeringDialogPlacementProbe.cs')
        if ($LASTEXITCODE -ne 0) { throw 'Engineering dialog placement fixture compilation failed.' }
        & $taskExe
        if ($LASTEXITCODE -ne 0) { throw 'Engineering dialog placement fixture failed.' }
    }
} finally {
    # Only the exact fixture output directory created above is removed.
    if ([IO.Path]::GetFullPath($taskDirectory) -ne [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) (Split-Path -Leaf $taskDirectory))) `
        -or (Split-Path -Leaf $taskDirectory) -notmatch '^EngineeringDialogPlacement-[a-f0-9]{32}$') { throw 'Invalid fixture cleanup path.' }
    Remove-Item -LiteralPath $taskDirectory -Recurse -Force
}
