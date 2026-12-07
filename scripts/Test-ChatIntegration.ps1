param([Parameter(Mandatory=$true)][string]$DotNetRoot,[string]$McpSettingsPath,[switch]$TestKnowledgeSetup,[string]$KnowledgeStateSource,[switch]$TestExistingThemeProfile,[switch]$TestProjectNavigation,[switch]$TestExistingChat)
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'Run with powershell.exe -NoProfile -STA.' }
# Actual built host + WebView2 + pinned runtime. Only the editor snapshots and
# private paths are synthetic. No running IDE, provider credential or model call.
$taskRepo = Split-Path $PSScriptRoot -Parent
$taskRoot = Join-Path ([IO.Path]::GetTempPath()) ('tc-chat-integration-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($taskRoot) | Out-Null
$taskOriginalProgramData=$env:ProgramData
if ($TestKnowledgeSetup) {
    if (-not $McpSettingsPath) { throw 'Knowledge setup checks require the pinned MCP server paths.' }
    $env:ProgramData=Join-Path $taskRoot 'ProgramData'
    $taskHelpFolder=Join-Path $env:ProgramData 'Microsoft\HelpLibrary2\Catalogs\Fixture\ContentStore\DE-DE'
    [IO.Directory]::CreateDirectory($taskHelpFolder) | Out-Null
    Add-Type -AssemblyName System.IO.Compression,System.IO.Compression.FileSystem
    foreach ($taskRevision in @(1,2)) {
        $taskHelpArchive=[IO.Compression.ZipFile]::Open((Join-Path $taskHelpFolder ('BKINFOSYS3_TEST_DE-DE.'+$taskRevision+'.mshc')),[IO.Compression.ZipArchiveMode]::Create)
        try {
            $taskEntry=$taskHelpArchive.CreateEntry('sample/1031/1.html');$taskWriter=[IO.StreamWriter]::new($taskEntry.Open(),[Text.UTF8Encoding]::new($false))
            try {$taskWriter.Write('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Installationspruefung</title></head><body><p>Synthetic Beckhoff help fixture.</p></body></html>')} finally {$taskWriter.Dispose()}
        } finally {$taskHelpArchive.Dispose()}
    }
}
$taskBin = Join-Path $taskRepo 'native/IdeHost/X86/bin/Release/net472'
$taskAssets = Get-Content (Join-Path $taskRepo 'native/IdeHost/X86/obj/project.assets.json') -Raw | ConvertFrom-Json
$taskPackageRoot = @($taskAssets.packageFolders.PSObject.Properties)[0].Name
$global:taskIntegrationRefs = @{}
foreach ($taskPackage in (@($taskAssets.targets.PSObject.Properties)[0].Value).PSObject.Properties) {
    foreach ($taskReference in $taskPackage.Value.compile.PSObject.Properties) {
        if ($taskReference.Name.EndsWith('.dll')) {
            $taskPath = Join-Path $taskPackageRoot ($taskPackage.Name.ToLowerInvariant() + '/' + $taskReference.Name)
            $global:taskIntegrationRefs[[IO.Path]::GetFileNameWithoutExtension($taskPath)] = $taskPath
        }
    }
}
foreach ($taskDll in Get-ChildItem $taskBin -Filter '*.dll') { $global:taskIntegrationRefs[$taskDll.BaseName] = $taskDll.FullName }
$taskResolver = [ResolveEventHandler] { param($sender,$eventArgs)
    $taskName = (New-Object Reflection.AssemblyName($eventArgs.Name)).Name
    if ($global:taskIntegrationRefs.ContainsKey($taskName)) { return [Reflection.Assembly]::LoadFrom($global:taskIntegrationRefs[$taskName]) }
    return $null
}
[AppDomain]::CurrentDomain.add_AssemblyResolve($taskResolver)
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase,System.Web.Extensions
[Threading.SynchronizationContext]::SetSynchronizationContext([Windows.Threading.DispatcherSynchronizationContext]::new([Windows.Threading.Dispatcher]::CurrentDispatcher))
$taskAssembly = [Reflection.Assembly]::LoadFrom((Join-Path $taskBin 'TwinCatAssistant.IdeHost.dll'))
$taskShell = [Reflection.Assembly]::LoadFrom($global:taskIntegrationRefs['Microsoft.VisualStudio.Shell.15.0'])
$taskThreadHelper = $taskShell.GetType('Microsoft.VisualStudio.Shell.ThreadHelper')
$taskThreadHelper.GetMethod('SetUIThread',[Reflection.BindingFlags]'Static,NonPublic,Public').Invoke($null,@())
# Standalone test process has no VS package service provider. Initialize its
# *own* JTF context on this dispatcher, never a running IDE's static state.
$taskContextField = $taskThreadHelper.GetField('_joinableTaskContextCache',[Reflection.BindingFlags]'Static,NonPublic')
$taskContext = [Activator]::CreateInstance($taskContextField.FieldType,[object[]]@([Threading.Thread]::CurrentThread,[Threading.SynchronizationContext]::Current))
$taskContextField.SetValue($null,$taskContext)
$taskFlags = [Reflection.BindingFlags]'Instance,NonPublic'
$taskCount = 0
function Assert-Integration([bool]$Condition,[string]$Name) {
    if (-not $Condition) {
        Write-Output ('NATIVE phase='+(Field '_chatConnection').Phase+' pending='+(Field '_chatActionPending')+' automating='+(Field '_automating')+' polling='+(Field '_chatPolling')+' model='+(Field '_modelStatus').Text+' banner='+(Field '_bannerText').Text)
        try {
            Write-Output ('WEBVIEW '+(JS 'JSON.stringify({ selection: window.__twinCatSource?.stores.sessions.getState().currentSessionId, initialized: window.__twinCatSource?.stores.config.getState().isInitialized, presentationReady: window.__twinCatSource?.presentationReady(), composer: !!document.querySelector("[data-testid=chat-input]"), draft: !!document.querySelector(".oc-draft-center"), dialog: document.querySelector("[role=dialog]")?.textContent?.slice(0,160) })'))
        } catch { }
        throw "Chat integration failed: $Name"
    }
    $script:taskCount++; Write-Output "PASS $Name"
}
function Pump([int]$Milliseconds) {
    $taskFrame = New-Object Windows.Threading.DispatcherFrame
    $taskTimer = New-Object Windows.Threading.DispatcherTimer
    $taskTimer.Interval = [TimeSpan]::FromMilliseconds($Milliseconds)
    $taskTimer.add_Tick({ $taskFrame.Continue = $false }.GetNewClosure())
    $taskTimer.Start()
    try { [Windows.Threading.Dispatcher]::PushFrame($taskFrame) } finally { $taskTimer.Stop() }
}
function Await-Task($Task) {
    $taskDeadline = [DateTime]::UtcNow.AddSeconds(85)
    while (-not $Task.IsCompleted) { if ([DateTime]::UtcNow -gt $taskDeadline) { throw 'Chat integration operation timed out' }; Pump 50 }
    $Task.GetAwaiter().GetResult()
}
function Field([string]$Name) { $taskControl.GetType().GetField($Name,$taskFlags).GetValue($taskControl) }
function Set-Field([string]$Name,$Value) { $taskControl.GetType().GetField($Name,$taskFlags).SetValue($taskControl,$Value) }
function Snapshot-MenuState { $taskControl.GetType().GetMethod('SnapshotMenuState',$taskFlags).Invoke($taskControl,@()) }
function Invoke-SnapshotMenu {
    # Use the actual overflow row, including its click and close behavior.
    Pump 320
    (Field '_moreButton').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    $taskAction = Snapshot-MenuState
    $taskRow = @((Field '_menuItems').Children | Where-Object {
        $_ -is [Windows.Controls.Button] -and [Windows.Automation.AutomationProperties]::GetName($_) -eq $taskAction.Item2
    })
    Assert-Integration ((Field '_menuPopup').IsOpen -and $taskRow.Count -eq 1 -and $taskRow[0].IsEnabled) 'overflow has an enabled explicit snapshot action'
    $taskRow[0].RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
}
function Invoke-Chat([string]$Name) { Await-Task ($taskControl.GetType().GetMethod($Name,$taskFlags).Invoke($taskControl,@())) | Out-Null }
function JS([string]$Code) { Await-Task ($taskBrowser.CoreWebView2.ExecuteScriptAsync($Code)) }
function Wait-JS([string]$Code,[int]$Seconds=25) {
    $taskDeadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    do { if ((JS $Code) -eq 'true') { return }; Pump 100 } while ([DateTime]::UtcNow -lt $taskDeadline)
    Write-Output ('CATALOG METADATA '+(JS 'JSON.stringify(window.__fixtureCatalogDetails?.())'))
    throw ('Embedded chat did not reach expected condition: '+$Code)
}
function Wait-Native([scriptblock]$Condition,[string]$Name,[int]$Seconds=40) {
    $taskDeadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    do {
        Invoke-Chat 'PollChatSelectionAsync'
        if (& $Condition) { return }
        Pump 250
    } while ([DateTime]::UtcNow -lt $taskDeadline)
    Write-Output ('BANNER '+(Field '_bannerText').Text+' | STATUS '+(Field '_chatStatus').Text+' | MODEL '+(Field '_modelStatus').Text)
    Write-Output ('ATTACH '+(Snapshot-MenuState).Item2+' enabled='+(Snapshot-MenuState).Item4+' selection='+((New-Object System.Web.Script.Serialization.JavaScriptSerializer).Serialize((Field '_chatSelection'))))
    Write-Output ('COMPOSER '+(JS 'JSON.stringify({state:window.__twinCatChat?.state(),composer:window.__twinCatSource?.composer(window.__twinCatChat?.state().sessionId)})'))
    throw ('Native automation did not reach: '+$Name)
}
function Assert-DockingOverlays {
    # Real WPF/WebView rendering, not a browser-only CapturePreview composited
    # over native controls. The latter cannot detect HWND airspace problems.
    $taskSurface=New-Object Windows.Controls.Grid
    $taskOriginalWidth=$taskWindow.Width
    $taskDocument=JS 'window.__twinCatChat.state().documentId'
    $taskSessionBefore=JS 'window.__twinCatChat.state().sessionId'
    $taskEvidence=Join-Path $taskRepo 'local-data/chat-integration-views'
    [IO.Directory]::CreateDirectory($taskEvidence) | Out-Null
    $taskWindow.Content=$null; $taskSurface.Children.Add($taskControl) | Out-Null; $taskWindow.Content=$taskSurface
    $taskPanel=New-Object Windows.Controls.Border
    $taskPanel.Background=[Windows.Media.SolidColorBrush]::new([Windows.Media.Color]::FromRgb(113,206,134))
    $taskPanel.HorizontalAlignment=[Windows.HorizontalAlignment]::Right
    $taskPanel.VerticalAlignment=[Windows.VerticalAlignment]::Top
    $taskPanel.Padding=[Windows.Thickness]::new(12)
    $taskCaption=New-Object Windows.Controls.TextBlock
    $taskCaption.Foreground=[Windows.Media.Brushes]::Black
    $taskButton=New-Object Windows.Controls.Button
    $taskButton.Content='Fixture action'; $taskButton.Margin=[Windows.Thickness]::new(0,12,0,0)
    $script:taskDockingClicks=0
    $taskButton.add_Click({ $script:taskDockingClicks++ })
    $taskPanel.Child=[Windows.Controls.StackPanel]::new()
    $taskPanel.Child.Children.Add($taskCaption) | Out-Null; $taskPanel.Child.Children.Add($taskButton) | Out-Null
    $taskSurface.Children.Add($taskPanel) | Out-Null
    function Capture-Docking {
        $taskFrame=[Windows.Media.Imaging.RenderTargetBitmap]::new([int][Math]::Ceiling($taskSurface.ActualWidth),[int][Math]::Ceiling($taskSurface.ActualHeight),96,96,[Windows.Media.PixelFormats]::Pbgra32)
        $taskFrame.Render($taskSurface)
        return $taskFrame
    }
    function Docking-Pixel($Frame,[Windows.Point]$Point) {
        $taskBytes=New-Object byte[] 4
        $Frame.CopyPixels([Windows.Int32Rect]::new([int]$Point.X,[int]$Point.Y,1,1),$taskBytes,4,0)
        return [Windows.Media.Color]::FromArgb($taskBytes[3],$taskBytes[2],$taskBytes[1],$taskBytes[0])
    }
    try {
        JS '(()=>{const e=document.createElement("div");e.id="fixture-docking-marker";e.style.cssText="position:fixed;inset:0;z-index:2147483647;background:rgb(18,104,204)";document.body.append(e)})()' | Out-Null
        foreach ($taskWidth in @(390,900)) {
            $taskWindow.Width=$taskWidth; Pump 200
            $taskOrigin=$taskBrowser.TransformToAncestor($taskSurface).Transform([Windows.Point]::new(0,0))
            $taskPanel.Width=$taskSurface.ActualWidth*0.55
            $taskPanel.Height=[Math]::Min(220,$taskBrowser.ActualHeight-20)
            $taskPanel.Margin=[Windows.Thickness]::new(0,$taskOrigin.Y+10,0,0)
            foreach ($taskName in @('Properties','Toolbox')) {
                $taskCaption.Text=$taskName+' (synthetic docking panel)'; $taskPanel.Visibility=[Windows.Visibility]::Visible; Pump 150
                $taskPanelOrigin=$taskPanel.TransformToAncestor($taskSurface).Transform([Windows.Point]::new(0,0))
                $taskPanelPoint=[Windows.Point]::new($taskPanelOrigin.X+12,$taskPanelOrigin.Y+$taskPanel.ActualHeight-12)
                $taskBrowserPoint=[Windows.Point]::new($taskOrigin.X+12,$taskPanelPoint.Y)
                $taskDeadline=[DateTime]::UtcNow.AddSeconds(12)
                do {
                    Pump 100; $taskFrame=Capture-Docking; $taskBrowserPixel=Docking-Pixel $taskFrame $taskBrowserPoint
                } while ($taskBrowserPixel.ToString() -ne '#FF1268CC' -and [DateTime]::UtcNow -lt $taskDeadline)
                Assert-Integration ($taskBrowserPixel.ToString() -eq '#FF1268CC') ('real browser pixels participate in WPF composition at '+$taskWidth+'px')
                Assert-Integration ((Docking-Pixel $taskFrame $taskPanelPoint).ToString() -eq '#FF71CE86') ($taskName+' renders above the browser at '+$taskWidth+'px')
                $taskButtonPoint=$taskButton.TransformToAncestor($taskSurface).Transform([Windows.Point]::new($taskButton.ActualWidth/2,$taskButton.ActualHeight/2))
                $taskHit=$taskSurface.InputHitTest($taskButtonPoint)
                while ($taskHit -and $taskHit -ne $taskButton) { $taskHit=[Windows.Media.VisualTreeHelper]::GetParent($taskHit) }
                Assert-Integration ($taskHit -eq $taskButton) ($taskName+' receives WPF input above the browser at '+$taskWidth+'px')
                $taskButton.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
                $taskEncoder=[Windows.Media.Imaging.PngBitmapEncoder]::new(); $taskEncoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($taskFrame))
                $taskFile=[IO.File]::Create((Join-Path $taskEvidence ('docking-'+$taskName.ToLowerInvariant()+'-'+$taskWidth+'.png')))
                try { $taskEncoder.Save($taskFile) } finally { $taskFile.Dispose() }
                $taskPanel.Visibility=[Windows.Visibility]::Collapsed; Pump 150
                Assert-Integration ((Docking-Pixel (Capture-Docking) $taskPanelPoint).ToString() -eq '#FF1268CC') ('closing '+$taskName+' reveals the same browser at '+$taskWidth+'px')
            }
        }
        Assert-Integration ($script:taskDockingClicks -eq 4 -and (JS 'window.__twinCatChat.state().documentId') -eq $taskDocument -and (JS 'window.__twinCatChat.state().sessionId') -eq $taskSessionBefore) 'overlay actions preserve the existing chat document and session'
    } finally {
        JS 'document.getElementById("fixture-docking-marker")?.remove()' | Out-Null
        $taskSurface.Children.Remove($taskControl); $taskWindow.Content=$null; $taskWindow.Content=$taskControl; $taskWindow.Width=$taskOriginalWidth; Pump 150
    }
}
function Set-Snapshot([string]$Project,[string]$Implementation='bRun := TRUE; // synthetic context fixture',[string]$Object='FB_Motor',[string]$Declaration) {
    $global:taskIntegrationSnapshot = [Activator]::CreateInstance($taskAssembly.GetType('TwinCatAssistant.Native.ActiveEditorSnapshot'))
    $taskIdentityType = $taskAssembly.GetType('TwinCatAssistant.Native.ActiveEditorIdentity')
    $taskIdentityConstructor = $taskIdentityType.GetConstructor([type[]]@([int],[string],[string],[string],[string]))
    $global:taskIntegrationSnapshot.Identity = $taskIdentityConstructor.Invoke([object[]]@(
        [int]$PID,[string](Join-Path $taskRoot 'ContextChecks.sln'),[string](Join-Path $taskRoot ($Project+'.plcproj')),
        [string](Join-Path $taskRoot ($Project+'/'+$Object+'.TcPOU')),[string]('TIPC/'+$Project+'/POUs/'+$Object)))
    $global:taskIntegrationSnapshot.ObjectName = $Object
    $global:taskIntegrationSnapshot.Declaration = if($Declaration){$Declaration}else{'FUNCTION_BLOCK '+$Object}
    $global:taskIntegrationSnapshot.Implementation = $Implementation
    $global:taskIntegrationSnapshot.SourceKind = 'Automation Interface snapshot'
    $global:taskIntegrationProject = $global:taskIntegrationSnapshot.Identity.ProjectIdentity
    [IO.Directory]::CreateDirectory((Join-Path $taskRoot $Project)) | Out-Null
    [IO.File]::WriteAllText((Join-Path $taskRoot 'ContextChecks.sln'),'Synthetic fixture solution')
    [IO.File]::WriteAllText((Join-Path $taskRoot ($Project+'.plcproj')),('<Project><ItemGroup><Compile Include="'+$Project+'/'+$Object+'.TcPOU" /></ItemGroup></Project>'))
    [IO.File]::WriteAllText((Join-Path $taskRoot ($Project+'/'+$Object+'.TcPOU')),('<TcPlcObject><POU Name="'+$Object+'" Id="{7317284c-267c-4963-959d-8629b64f2090}"><Declaration><![CDATA['+$global:taskIntegrationSnapshot.Declaration+']]></Declaration><Implementation><ST><![CDATA['+$Implementation+']]></ST></Implementation></POU></TcPlcObject>'))
    $taskControl.GetType().GetMethod('RenderContext',$taskFlags).Invoke($taskControl,[object[]]@($global:taskIntegrationSnapshot,$null))
}
$taskConfig = [Activator]::CreateInstance($taskAssembly.GetType('TwinCatAssistant.Native.NativeChatConfiguration'))
$taskConfig.NodePath = (Get-Command node -ErrorAction Stop).Source
$taskConfig.RepositoryRoot = $taskRepo; $taskConfig.DotNetRoot = [IO.Path]::GetFullPath($DotNetRoot)
$taskConfig.StateRoot = Join-Path $taskRoot 'state'
$taskMissingCorpus = $false
if ($McpSettingsPath) {
    $taskConfig.McpSettingsPath = [IO.Path]::GetFullPath($McpSettingsPath)
    $taskMissingCorpus = -not $KnowledgeStateSource -and -not (Get-Content -LiteralPath $McpSettingsPath -Raw | ConvertFrom-Json).knowledge.config
}
$taskListener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$taskListener.Start(); $taskPort = $taskListener.LocalEndpoint.Port; $taskListener.Stop()
$taskPassword = 'synthetic-' + [Guid]::NewGuid().ToString('N')
$taskSession = [Activator]::CreateInstance($taskAssembly.GetType('TwinCatAssistant.Native.NativeChatSession'))
$taskControl = $null; $taskWindow = $null
try {
    if ($KnowledgeStateSource) {
        # Seed the already activated corpus before starting the runtime. Copying
        # active.json after broker startup tests activation and starts a second
        # backend; it does not measure an ordinary cold start.
        $taskEmptySettings=Join-Path $taskRoot 'initial-settings.json'
        [IO.File]::WriteAllText($taskEmptySettings,'{}',[Text.UTF8Encoding]::new($false))
        & $taskConfig.NodePath (Join-Path $taskRepo 'src\cli.mjs') init --settings $taskEmptySettings --state $taskConfig.StateRoot | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not initialize the isolated corpus fixture profile.' }
        $taskKnowledgeTarget=Join-Path $taskConfig.StateRoot 'knowledge\state'
        [IO.Directory]::CreateDirectory($taskKnowledgeTarget) | Out-Null
        Copy-Item -LiteralPath (Join-Path $KnowledgeStateSource 'state\active.json') -Destination (Join-Path $taskKnowledgeTarget 'active.json')
        Copy-Item -LiteralPath (Join-Path $KnowledgeStateSource 'receipt.json') -Destination (Join-Path $taskConfig.StateRoot 'knowledge\receipt.json')
    }
    if ($TestExistingThemeProfile) {
        # Exercise a real previously initialized profile, not only settings.json
        # or a first-run browser. The canonical profile wins upstream reads.
        Await-Task ($taskSession.StartAsync($taskConfig,$taskPort,$taskPassword)) | Out-Null
        Await-Task ($taskSession.StopAsync()) | Out-Null
        $taskOldThemeProfile='{"version":1,"fields":{"lightThemeId":{"value":"openchamber-light","updatedAt":1,"surfaces":{"web":{"value":"openchamber-light","updatedAt":2}}},"darkThemeId":{"value":"openchamber-dark","updatedAt":3,"surfaces":{"web":{"value":"openchamber-dark","updatedAt":4}}}}}'
        [IO.File]::WriteAllText((Join-Path $taskConfig.StateRoot 'openchamber\preferences.json'),$taskOldThemeProfile,[Text.UTF8Encoding]::new($false))
    }
    $taskStartupClock=[Diagnostics.Stopwatch]::StartNew()
    Await-Task ($taskSession.StartAsync($taskConfig,$taskPort,$taskPassword)) | Out-Null
    $taskConstructor = $taskAssembly.GetType('TwinCatAssistant.Native.AssistantControl').GetConstructor($taskFlags,$null,[type[]]@([string]),$null)
    $taskControl = $taskConstructor.Invoke([object[]]@([string](Join-Path $taskRoot 'credential')))
    $taskInitialPreferences = [Activator]::CreateInstance($taskAssembly.GetType('TwinCatAssistant.Native.NativeChatPreferences'),[object[]]@([string](Join-Path $taskRoot 'initial-preferences')))
    Set-Field '_chatPreferences' $taskInitialPreferences
    Set-Field '_chatBrowserProfile' (Join-Path $taskRoot 'browser')
    $taskStoreType = $taskAssembly.GetType('TwinCatAssistant.Native.ChatBindingStore')
    Set-Field '_chatBindings' ($taskStoreType.GetConstructor([type[]]@([string])).Invoke([object[]]@([string](Join-Path $taskRoot 'bindings'))))
    $taskWorkspaceValue = Join-Path $taskConfig.StateRoot 'workspace'
    Set-Field '_chatWorkspace' ([Func[string]]{ return $taskWorkspaceValue }.GetNewClosure())
    # Configuration loads on a .NET worker that has no PowerShell runspace.
    $taskConfigurationConstant = [Linq.Expressions.Expression]::Constant($taskConfig)
    $taskConfigurationType = [Func[TwinCatAssistant.Native.NativeChatConfiguration]]
    Set-Field '_chatConfiguration' ([Linq.Expressions.Expression]::Lambda($taskConfigurationType,$taskConfigurationConstant,[Linq.Expressions.ParameterExpression[]]@()).Compile())
    $taskCredentialsType = $taskAssembly.GetType('TwinCatAssistant.Native.NativeChatCredentials')
    $taskCredentials = $taskCredentialsType.GetConstructor([type[]]@([string])).Invoke([object[]]@([string](Join-Path $taskRoot 'credential')))
    $taskCredentials.Save($taskPassword)
    Set-Field '_chatCredentials' $taskCredentials
    Set-Field '_chatSnapshotReader' ([Func[TwinCatAssistant.Native.ActiveEditorSnapshot]]{ return $global:taskIntegrationSnapshot })
    $taskPrivatePreferences=[Activator]::CreateInstance($taskAssembly.GetType('TwinCatAssistant.Native.NativeChatPreferences'),[object[]]@([string](Join-Path $taskRoot 'preferences')))
    Set-Field '_chatPreferences' $taskPrivatePreferences
    Set-Field '_chatProjectReader' ([Func[TwinCatAssistant.Native.NativeProjectIdentity]]{ return $global:taskIntegrationProject })
    (Field '_port').Text = [string]$taskPort
    Set-Snapshot 'PLC_A'
    Assert-Integration ((Field '_strip').Visibility -eq [Windows.Visibility]::Collapsed -and
        -not (Field '_browser').IsHitTestVisible -and
        (Field '_splash').Visibility -eq [Windows.Visibility]::Visible) 'before startup only the native TwinCAT Assistant loading screen is shown'
    # Read an actual 0.1.9 binding keyed by its old listener origin, then
    # rebind the same session after that IDE has exited and the port changed.
    $taskCompatibilityDirectory = Join-Path $taskRoot 'compatibility-bindings'
    [IO.Directory]::CreateDirectory($taskCompatibilityDirectory) | Out-Null
    $taskCompatibilityStore = $taskStoreType.GetConstructor([type[]]@([string])).Invoke([object[]]@([string]$taskCompatibilityDirectory))
    $taskBindingType = $taskAssembly.GetType('TwinCatAssistant.Native.ChatContextBinding')
    $taskOldBinding = $taskBindingType.GetMethod('CreateProject').Invoke($null,[object[]]@($global:taskIntegrationProject,'closed-ide','http://127.0.0.1:31001/','ses_compatibility'))
    $taskOldBinding.IdeProcessId = [int]::MaxValue
    $taskSerializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $taskOldJson = $taskSerializer.Serialize($taskOldBinding)
    $taskHashType = $taskAssembly.GetType('TwinCatAssistant.Native.ChatContextPolicy')
    $taskOldName = $taskHashType.GetMethod('Hash').Invoke($null,[object[]]@("http://127.0.0.1:31001/"+[char]0+"ses_compatibility"))
    $taskOldPath = Join-Path $taskCompatibilityDirectory ($taskOldName+'.json')
    [IO.File]::WriteAllText($taskOldPath,$taskOldJson,[Text.UTF8Encoding]::new($false))
    $taskReadBinding = $taskCompatibilityStore.Read('http://127.0.0.1:31002/','ses_compatibility')
    Assert-Integration ($taskReadBinding.SessionId -eq 'ses_compatibility') 'legacy binding survives a changed listener port'
    $taskNewBinding = $taskBindingType.GetMethod('CreateProject').Invoke($null,[object[]]@($global:taskIntegrationProject,'new-ide','http://127.0.0.1:31002/','ses_compatibility'))
    $taskCompatibilityStore.Bind($taskNewBinding)
    Assert-Integration ($taskCompatibilityStore.Read('http://127.0.0.1:31002/','ses_compatibility').IdeInstanceId -eq 'new-ide') 'closed IDE binding is revalidated under the new listener'
    Assert-Integration ([IO.File]::ReadAllText($taskOldPath) -eq $taskOldJson) 'legacy binding adoption preserves the original metadata file'
    $taskWindow = New-Object Windows.Window
    $taskWindow.Content=$taskControl; $taskWindow.Width=640; $taskWindow.Height=900
    $taskWindow.ShowActivated=$false; $taskWindow.ShowInTaskbar=$false; $taskWindow.Left=-10000
    $taskWindow.Show()
    $taskStartupDeadline = [DateTime]::UtcNow.AddSeconds(30)
    do { Pump 100; $taskBrowser=Field '_browser' } while (-not $taskBrowser.CoreWebView2 -and [DateTime]::UtcNow -lt $taskStartupDeadline)
    Assert-Integration ($taskBrowser.CoreWebView2 -and (Field '_autoConnectAttempted')) 'opening the native window connects chat without a separate connect click'
    Wait-JS "window.__twinCatInstall==='ready' && window.__twinCatChat.state().authenticated"
    Assert-Integration ((JS 'document.body.innerText.includes("Unlock OpenChamber")') -eq 'false') 'native sign-in authenticates without showing the password screen'
    Wait-Native { (Snapshot-MenuState).Item4 -and (Field '_chatSelection').IsSelected -and (Field '_browser').Visibility -eq [Windows.Visibility]::Visible } 'automatic project chat for PLC_A' $(if($KnowledgeStateSource){600}else{40})
    Assert-Integration ((Field '_strip').Visibility -eq [Windows.Visibility]::Visible -and
        (Field '_browser').Visibility -eq [Windows.Visibility]::Visible -and
        (Field '_splash').Visibility -eq [Windows.Visibility]::Collapsed) 'hidden WebView initializes and authenticates, then reveals chat and bar together'
    Assert-Integration (Snapshot-MenuState).Item4 'opening a POU creates and binds its project chat automatically'
    # Drive native selection readback synchronously on the dispatcher while the
    # real popup is open. The browser composer is left untouched.
    $taskLiveSelection = Field '_chatSelection'
    $taskLiveSnapshot = Field '_chatActive'
    $taskPreviousChips = $taskLiveSelection.attachments
    $taskPreviousAttachmentState = $taskLiveSelection.attachmentState
    $taskLivePopup = Field '_menuPopup'
    $taskRenderBinding = $taskControl.GetType().GetMethod('RenderChatBinding',$taskFlags)
    $taskMenuClick = [Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent)
    $taskLiveChip = New-Object TwinCatAssistant.Native.ChatAttachment
    $taskLiveChip.reference = [TwinCatAssistant.Native.ChatContextPolicy]::ReferenceId($taskLiveSnapshot)
    $taskLiveChip.revision = [TwinCatAssistant.Native.ChatContextPolicy]::Revision($taskLiveSnapshot)
    $taskMenuIcon = $taskAssembly.GetType('TwinCatAssistant.Native.AssistantTheme').GetMethod('Icon')
    try {
        $taskLiveSelection.attachments = @($taskLiveChip)
        $taskLiveSelection.attachmentState = 'staging'
        (Field '_moreButton').RaiseEvent($taskMenuClick)
        $taskLiveRow = (Field '_menuItems').Children[4]
        $taskLiveIcon = $taskLiveRow.Content.Children[0]
        $taskLiveTitle = $taskLiveRow.Content.Children[1].Children[0]
        $taskLiveDetail = $taskLiveRow.Content.Children[1].Children[1]
        Assert-Integration ($taskLivePopup.IsOpen -and -not $taskLiveRow.IsEnabled -and
            $taskLiveTitle.Text -like 'Wird angeh*ngt' -and $taskLiveDetail.Visibility -eq [Windows.Visibility]::Collapsed -and
            $taskLiveIcon.Data.ToString() -eq $taskMenuIcon.Invoke($null,@('attach')).ToString() -and
            [Windows.Automation.AutomationProperties]::GetName($taskLiveRow) -eq $taskLiveTitle.Text -and
            [Windows.Automation.AutomationProperties]::GetHelpText($taskLiveRow) -eq '') 'open overflow shows the busy snapshot action'

        $taskLiveSelection.attachmentState = 'staged'
        $taskRenderBinding.Invoke($taskControl,@())
        Assert-Integration ($taskLivePopup.IsOpen -and [object]::ReferenceEquals($taskLiveRow,(Field '_menuItems').Children[4]) -and
            -not $taskLiveRow.IsEnabled -and $taskLiveTitle.Text -eq 'Vorgemerkt' -and
            $taskLiveDetail.Visibility -eq [Windows.Visibility]::Visible -and $taskLiveDetail.Text -like '*FB_Motor*vorgemerkt*' -and
            $taskLiveIcon.Data.ToString() -eq $taskMenuIcon.Invoke($null,@('check')).ToString() -and
            [Windows.Automation.AutomationProperties]::GetName($taskLiveRow) -eq $taskLiveTitle.Text -and
            [Windows.Automation.AutomationProperties]::GetHelpText($taskLiveRow) -eq $taskLiveDetail.Text) 'open overflow updates the existing busy row to queued'

        $taskLiveSelection.attachments = $taskPreviousChips
        $taskLiveSelection.attachmentState = $taskPreviousAttachmentState
        $taskRenderBinding.Invoke($taskControl,@())
        Assert-Integration ($taskLivePopup.IsOpen -and $taskLiveRow.IsEnabled) 'open overflow enables attachment after removal'
        Set-Field '_chatActive' $null
        $taskRenderBinding.Invoke($taskControl,@())
        Assert-Integration ($taskLivePopup.IsOpen -and [object]::ReferenceEquals($taskLiveRow,(Field '_menuItems').Children[4]) -and
            -not $taskLiveRow.IsEnabled -and $taskLiveDetail.Text -like '*ffne einen ST-Baustein*' -and
            [Windows.Automation.AutomationProperties]::GetHelpText($taskLiveRow) -eq $taskLiveDetail.Text) 'open overflow disables the existing attach row when the object becomes unavailable'
    } finally {
        $taskLivePopup.IsOpen = $false
        Set-Field '_chatActive' $taskLiveSnapshot
        $taskLiveSelection.attachments = $taskPreviousChips
        $taskLiveSelection.attachmentState = $taskPreviousAttachmentState
        $taskRenderBinding.Invoke($taskControl,@())
    }
    if ((JS '!!window.__twinCatSource') -eq 'true') {
        $taskDirty = [Activator]::CreateInstance($taskAssembly.GetType('TwinCatAssistant.Native.DirtyAssessment'))
        $global:taskIntegrationSnapshot.Dirty = $taskDirty
        foreach ($taskCase in @(@('known-clean','saved'),@('known-dirty','unsaved'),@('unknown','unknown'))) {
            $taskDirty.State = $taskCase[0]
            Invoke-Chat 'PermitCurrentChatAsync'
            $taskHeader = (JS 'window.__twinCatSource.contextTexts(window.__twinCatChat.state().sessionId)[0]') | ConvertFrom-Json
            Assert-Integration ($taskHeader -match '(?m)^Active object: FB_Motor$' -and
                $taskHeader -match ('(?m)^Changes: '+$taskCase[1]+'$') -and $taskHeader -notmatch 'bRun :=') "native metadata reaches the matching chat with $($taskCase[1]) and no source"
        }
    }
    if ((JS '!!window.__twinCatSource') -eq 'true') {
        # Do not let an already-running poll publish the old readiness value
        # after the synthetic presentation delay has been installed.
        (Field '_chatHealth').Stop()
        $taskPresentationDeadline=[DateTime]::UtcNow.AddSeconds(20)
        while (((Field '_chatPolling') -or (Field '_automating') -or (Field '_chatActionPending')) -and [DateTime]::UtcNow -lt $taskPresentationDeadline) { Pump 50 }
        JS 'window.__fixturePresentation=window.__twinCatSource.presentationReady;window.__twinCatSource.presentationReady=()=>false' | Out-Null
        $taskControl.GetType().GetMethod('ResetLoading',$taskFlags).Invoke($taskControl,@())
        Invoke-Chat 'PollChatSelectionAsync'
        Assert-Integration ((Field '_chatAdapterReady') -and
            -not (Field '_browser').IsHitTestVisible -and
            (Field '_splash').Visibility -eq [Windows.Visibility]::Visible) 'authenticated mounted chat still waits for committed history readiness'
        JS 'window.__twinCatSource.presentationReady=window.__fixturePresentation;delete window.__fixturePresentation' | Out-Null
        Wait-Native { (Field '_browser').IsHitTestVisible } 'history readiness releases startup presentation'
        (Field '_chatHealth').Start()
    }
    # Simulate the gap between adapter installation and React mounting its chat.
    # Keep the real adapter/authentication alive; only withhold the UI markers.
    # Pause the health poll so a poll already in flight cannot report the old DOM.
    (Field '_chatHealth').Stop()
    $taskPollDeadline = [DateTime]::UtcNow.AddSeconds(15)
    while ((Field '_chatPolling') -and [DateTime]::UtcNow -lt $taskPollDeadline) { Pump 50 }
    JS 'window.__fixtureChatMarkers=[...document.querySelectorAll(''[data-testid="chat-input"],.oc-draft-center'')].map(e=>({e,test:e.getAttribute("data-testid"),draft:e.classList.contains("oc-draft-center")}));for(const {e} of window.__fixtureChatMarkers){e.removeAttribute("data-testid");e.classList.remove("oc-draft-center")}' | Out-Null
    $taskControl.GetType().GetMethod('ResetLoading',$taskFlags).Invoke($taskControl,@())
    Invoke-Chat 'PollChatSelectionAsync'
    Assert-Integration ((JS 'window.__twinCatChat.state().ready && window.__twinCatChat.state().authenticated') -eq 'true' -and
        (Field '_strip').Visibility -eq [Windows.Visibility]::Collapsed -and -not (Field '_browser').IsHitTestVisible) 'adapter readiness without a mounted chat keeps the loading screen visible'
    JS 'for(const {e,test,draft} of window.__fixtureChatMarkers){if(test)e.setAttribute("data-testid",test);if(draft)e.classList.add("oc-draft-center")}delete window.__fixtureChatMarkers' | Out-Null
    Wait-Native { (Field '_strip').Visibility -eq [Windows.Visibility]::Visible } 'chat presentation after mounting' 15
    (Field '_chatHealth').Start()
    Assert-Integration ((Field '_strip').Visibility -eq [Windows.Visibility]::Visible -and (Field '_browser').Visibility -eq [Windows.Visibility]::Visible) 'mounting the real chat completes loading'
    Assert-DockingOverlays
    if ($McpSettingsPath) {
        Wait-JS "window.__twinCatChat.state().mcp.filter(s=>s.status==='connected').length===3 && window.__twinCatChat.state().mcp.some(s=>s.name==='project_docs' && s.status==='connected')" $(if($KnowledgeStateSource){600}else{45})
        Assert-Integration ((Field '_chatSelection').directory.Replace('\','/').Contains('/projects/')) 'native project chat uses its isolated MCP workspace'
        $taskDocsStatus = $taskControl.GetType().GetMethod('ProjectDocsStatus',$taskFlags)
        $taskDocsWorkspace = $taskControl.GetType().GetMethod('ActiveProjectDocsWorkspace',$taskFlags).Invoke($taskControl,@())
        $taskDocsPath = Join-Path $taskDocsWorkspace 'project-docs.json'
        Assert-Integration ($taskDocsStatus.Invoke($taskControl,@($taskDocsWorkspace)) -eq 'Aus') 'project documents default to off'
        $taskDocsFixture = Join-Path $taskRoot 'synthetic-documents'
        [IO.Directory]::CreateDirectory($taskDocsFixture) | Out-Null
        $taskDocsStore = $taskAssembly.GetType('TwinCatAssistant.Native.ProjectDocsConfigStore')
        $taskDocsSnapshot = $taskDocsStore.GetMethod('Read',[Reflection.BindingFlags]'Static,NonPublic').Invoke($null,@($taskDocsWorkspace))
        $taskDocsRevision = $taskDocsSnapshot.GetType().GetProperty('Revision',[Reflection.BindingFlags]'Instance,NonPublic').GetValue($taskDocsSnapshot,$null)
        $taskDocsStore.GetMethod('Write',[Reflection.BindingFlags]'Static,NonPublic').Invoke($null,
            [object[]]@($taskDocsWorkspace,[string[]]@($taskDocsFixture),[string[]]@('*.bak'),$taskDocsRevision))
        Assert-Integration ($taskDocsStatus.Invoke($taskControl,@($taskDocsWorkspace)) -eq '1 Ordner' -and
            (Get-Content -LiteralPath $taskDocsPath -Raw | ConvertFrom-Json).exclusions[0] -eq '*.bak') 'project document status reads the saved folders and exclusions'
    }
    if ((JS 'typeof window.__twinCatSource?.attachFile') -eq '"function"') {
        Wait-Native { (Field '_chatSelection').presentationReady } 'file attachment composer'
        $taskFileSelection = Field '_chatSelection'
        $taskAttachFile = $taskControl.GetType().GetMethod('AttachProjectFileToComposerAsync',$taskFlags)
        $taskFileData = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('native attachment fixture'))
        Await-Task ($taskAttachFile.Invoke($taskControl,[object[]]@($taskFileSelection,(Field '_chatDocumentGeneration'),
            'native-fixture.txt','text/plain',$taskFileData))) | Out-Null
        Assert-Integration ((JS 'window.__twinCatSource.stores.input.getState().attachedFiles.some(file=>file.filename==="native-fixture.txt" && file.mimeType==="text/plain")') -eq 'true') 'native file attachment stages a local draft file'
        $taskStaleRejected = $false
        try {
            Await-Task ($taskAttachFile.Invoke($taskControl,[object[]]@($taskFileSelection,((Field '_chatDocumentGeneration')-1),
                'stale-fixture.txt','text/plain',$taskFileData))) | Out-Null
        } catch { $taskStaleRejected = $true }
        Assert-Integration ($taskStaleRejected -and (JS '!window.__twinCatSource.stores.input.getState().attachedFiles.some(file=>file.filename==="stale-fixture.txt")') -eq 'true') 'native file attachment refuses a stale chat document'
        JS 'window.__twinCatSource.stores.input.getState().clearAttachedFiles()' | Out-Null
    }
    if ($KnowledgeStateSource) {
        Assert-Integration ((Field '_knowledgeState').ready -and (Field '_knowledgeState').topics -gt 49000) 'the real installed German corpus is recognized in an isolated native chat profile'
        Write-Output ('KNOWLEDGE_NATIVE_CONNECTED elapsedMs='+$taskStartupClock.ElapsedMilliseconds)
        $taskBrokerCheck=@'
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [state, repo] = process.argv.slice(2);
const { knowledgeBrokerStatus } = await import(pathToFileURL(join(repo, 'src', 'knowledge-client.mjs')).href);
const status = await knowledgeBrokerStatus(join(state, 'knowledge', 'broker.json'));
assert.equal(status.backendStarts, 1, 'an already activated corpus must load once');
assert.equal(status.backendConnected, true);
console.log(JSON.stringify({ backendStarts: status.backendStarts, backendConnected: status.backendConnected }));
'@
        $taskBrokerCheck | & $taskConfig.NodePath --input-type=module - $taskConfig.StateRoot $taskRepo
        if ($LASTEXITCODE -ne 0) { throw 'Ordinary cold corpus startup must reuse one backend.' }
        Write-Output 'Real corpus/native runtime startup passed; no operator credentials or model requests used.'
        return
    }
    if ($TestExistingChat) {
        . ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Test-ExistingChat.ps1'),[Text.Encoding]::UTF8)))
        Test-ExistingChat
        Write-Output "$taskCount existing-chat integration checks passed. Synthetic history and model responses."
        return
    }
    if ($TestProjectNavigation) {
        if ((JS 'window.__twinCatChat.state().canManage===true') -ne 'true') { throw 'Project navigation checks require the source contract.' }
        . ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Test-ProjectChatNavigation.ps1'),[Text.Encoding]::UTF8)))
        Test-ProjectChatNavigation
        Write-Output "$taskCount project navigation integration checks passed. Private runtime and synthetic projects."
        return
    }
    $taskFirstSession = (Field '_chatSelection').sessionId
    Assert-Integration ((JS '(()=>{const h=document.querySelector("header.header-safe-area");const c=document.querySelector(".main-content-safe-area > .absolute.left-0.top-0.z-30");return !!h && getComputedStyle(h).display==="none" && (!c || getComputedStyle(c).display==="none")})()') -eq 'true') 'OpenChamber top bar with unbound new-chat buttons is hidden'
    Assert-Integration ((JS 'document.body.innerText.includes("synthetic context fixture")') -eq 'false') 'opening and binding a chat do not disclose source'
    JS "window.__fixtureCatalog=null;(async()=>{const h={'x-opencode-directory':encodeURIComponent(window.__twinCatChat.state().directory),'x-opencode-directory-encoding':'uri'};const read=async p=>{const v=await (await fetch(p,{headers:h})).json();return Array.isArray(v)?v:(v.data??[]);};window.__fixtureCatalog=JSON.stringify({commands:(await read('/api/command')).map(c=>c.name),skills:(await read('/api/skill')).map(s=>String(s.path??s.location??'').replace(/\\/g,'/').toLowerCase())});})().catch(()=>window.__fixtureCatalog='failed')" | Out-Null
    Wait-JS 'window.__fixtureCatalog!==null'
    $taskCatalog = (JS 'window.__fixtureCatalog') | ConvertFrom-Json | ConvertFrom-Json
    Assert-Integration ((@('explain','review','variable','docs','pou-docs') | Where-Object { @($taskCatalog.commands) -notcontains $_ }).Count -eq 0) 'OpenCode loads the TwinCAT slash commands'
    $taskThemePrimary = (JS 'window.__twinCatChat.state().theme?.primary') | ConvertFrom-Json
    Assert-Integration (@('#1e63b8','#3d8bfd') -contains $taskThemePrimary) 'the chat uses the TwinCAT theme'
    if ($TestExistingThemeProfile) {
        $taskMigratedProfile=Get-Content -LiteralPath (Join-Path $taskConfig.StateRoot 'openchamber\preferences.json') -Raw | ConvertFrom-Json
        Assert-Integration ($taskMigratedProfile.fields.lightThemeId.value -eq 'twincat-light' -and
            $taskMigratedProfile.fields.darkThemeId.value -eq 'twincat-dark' -and
            $taskMigratedProfile.fields.lightThemeId.surfaces.web.value -eq 'twincat-light') 'existing canonical base and web theme choices migrate before bootstrap'
        $taskThemeSession=(Field '_chatSelection').sessionId
        $taskThemeDocument=JS 'window.__twinCatChat.state().documentId'
        JS 'for(const key of Object.keys(localStorage)){if(!key.startsWith("openchamber.theme.v2:"))continue;const p=JSON.parse(localStorage.getItem(key));p.lightThemeId="openchamber-light";p.darkThemeId="openchamber-dark";localStorage.setItem(key,JSON.stringify(p))}localStorage.setItem("lightThemeId","openchamber-light");localStorage.setItem("darkThemeId","openchamber-dark")' | Out-Null
        $taskBrowser.CoreWebView2.Reload()
        Wait-JS ("window.__twinCatInstall==='ready' && window.__twinCatChat.state().authenticated && window.__twinCatChat.state().documentId!=="+$taskThemeDocument)
        Wait-JS '["#1e63b8","#3d8bfd"].includes(window.__twinCatChat.state().theme?.primary)'
        Wait-Native { -not (Field '_chatActionPending') -and -not (Field '_automating') -and
            (Snapshot-MenuState).Item4 -and
            (Field '_chatSelection').sessionId -eq $taskThemeSession } 'project binding after cached-theme reload'
        Assert-Integration (@('#1e63b8','#3d8bfd') -contains ((JS 'window.__twinCatChat.state().theme?.primary') | ConvertFrom-Json)) 'canonical theme overrides an old browser cache after reload'
    }
    $taskThemeBackground = (JS 'window.__twinCatChat.state().theme?.background') | ConvertFrom-Json
    Assert-Integration ((Field '_strip').Background.ToString() -eq ('#FF'+$taskThemeBackground.Substring(1).ToUpperInvariant())) 'the native bar follows the TwinCAT chat theme'
    $taskAnalysisProfileIndicator = @'
(() => {
    const labels = [...document.querySelectorAll('button[aria-label="Profil"] > [role="status"]')]
        .filter(label => label.checkVisibility({ visibilityProperty: true }) &&
            label.parentElement.getBoundingClientRect().width > 0 &&
            label.parentElement.getBoundingClientRect().height > 0);
    if (labels.length === 0) return false;
    return labels.every(label => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--foreground)';
        label.parentElement.append(probe);
        const foreground = getComputedStyle(probe).color;
        probe.remove();
        return label.textContent.trim() === 'Analyse' && getComputedStyle(label).color === foreground;
    });
})()
'@
    Assert-Integration ((JS $taskAnalysisProfileIndicator) -eq 'true') 'the composer profile picker shows Analyse in the TwinCAT foreground color'
    Invoke-SnapshotMenu; Pump 800
    Assert-Integration ((JS 'document.body.innerText.includes("FB_Motor / PLC_A")') -eq 'true') 'explicit native attach produces a real upstream composer chip'
    Invoke-Chat 'PollChatSelectionAsync'
    Assert-Integration ((Snapshot-MenuState).Item2 -eq 'Vorgemerkt' -and -not (Snapshot-MenuState).Item4) 'overflow action reports the staged revision'
    Wait-Native { @((Field '_chatSelection').attachments).Count -eq 1 } 'composer chip readback'
    Assert-Integration (@((Field '_chatSelection').attachments)[0].reference.StartsWith('FB_Motor@PLC_A#')) 'composer reference retains exact POU identity'
    if ((JS '!!window.__twinCatSource') -eq 'true') {
        Assert-Integration ((JS 'window.__twinCatChat.state().attachmentState') -eq '"staged"') 'source contract confirms the actual composer reference'
    }
    JS 'document.querySelector(''div[title="FB_Motor / PLC_A"] button[aria-label]'').click()' | Out-Null
    Wait-Native { (Snapshot-MenuState).Item4 } 'overflow action follows composer removal'
    Assert-Integration ((Field '_chatSelection').attachmentState -eq 'none' -and @((Field '_chatSelection').attachments).Count -eq 0) 'removing the composer chip clears the staged observation'
    Invoke-SnapshotMenu; Pump 800
    Wait-Native { (Snapshot-MenuState).Item2 -eq 'Vorgemerkt' } 'the removed revision can be staged again'
    Assert-Integration ((JS '[...document.querySelectorAll("[role=dialog]")].some(e=>e.innerText.includes("Add project directory"))') -eq 'false') 'private chat workspace avoids the generic first-run project picker'
    Assert-Integration ((Field '_bannerText').Text.Contains('Modellanbieter') -and (Field '_banner').Visibility -eq [Windows.Visibility]::Visible) 'missing provider is explained with one action'
    JS "window.__fixtureProviderConnected=false;fetch('/api/integration/openai/connect/key',{method:'POST',headers:{'content-type':'application/json','x-opencode-directory':encodeURIComponent(window.__twinCatChat.state().directory),'x-opencode-directory-encoding':'uri'},body:JSON.stringify({key:'synthetic-not-a-real-api-key'})}).then(r=>window.__fixtureProviderConnected=r.status===204)" | Out-Null
    Wait-JS 'window.__fixtureProviderConnected'
    Wait-Native { @((Field '_chatSelection').allowedProviders) -contains 'openai' -and -not (Field '_chatActionPending') -and
        (JS 'window.__twinCatPolicy') -eq '"ready"' -and (Field '_modelStatus').Text.Contains('(freigegeben)') } 'automatic provider enablement and completed policy readback' 60
    Assert-Integration ((Field '_modelStatus').Text.Contains('(freigegeben)') -and ((Field '_banner').Visibility -ne [Windows.Visibility]::Visible -or -not (Field '_bannerText').Text.Contains('Noch kein Modellanbieter'))) 'connecting a provider in OpenChamber enables it automatically and is read back'
    if ($taskMissingCorpus) {
        Assert-Integration ((Field '_banner').Visibility -eq [Windows.Visibility]::Visible -and (Field '_bannerText').Text.Contains('Beckhoff-Hilfe')) 'an unconfigured documentation search offers native setup without blocking saved-project tools'
    }
    if ($TestKnowledgeSetup) {
        $taskSessionBeforeKnowledge=(Field '_chatSelection').sessionId
        $taskControl.GetType().GetMethod('ShowKnowledgeSetup',$taskFlags).Invoke($taskControl,@())
        Wait-Native { -not (Field '_knowledgeChecking') -and (Field '_knowledgeSources').Items.Count -eq 2 } 'automatic detection of both installed help versions'
        Assert-Integration ((Field '_knowledgeSources').SelectedIndex -eq -1 -and -not (Field '_knowledgeStart').IsEnabled) 'ambiguous help versions require explicit selection'
        (Field '_knowledgeSources').SelectedIndex=1
        Assert-Integration (Field '_knowledgeStart').IsEnabled 'a selected help version can be configured with one button'
        (Field '_knowledgeStart').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        (Field '_knowledgeCancel').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        Wait-Native { -not (Field '_knowledgeBusy') -and (Field '_knowledgeState').phase -eq 'cancelled' } 'cancelled native setup completes'
        Assert-Integration (-not (Test-Path (Join-Path $taskConfig.StateRoot 'knowledge\state\active.json'))) 'native cancellation does not select an incomplete index'
        (Field '_knowledgeStart').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
        Wait-Native { (Field '_knowledgeBusy') } 'background knowledge setup starts'
        Assert-Integration ($taskControl.GetType().GetMethod('CanPromptCurrentChat',$taskFlags).Invoke($taskControl,@())) 'chat remains usable during knowledge indexing'
        Wait-Native { -not (Field '_knowledgeBusy') -and (Field '_knowledgeState').ready } 'completed setup and automatic knowledge reconnection' 180
        Wait-Native { $taskControl.GetType().GetMethod('KnowledgeConnected',$taskFlags).Invoke($taskControl,@()) } 'live MCP catalog confirms knowledge readiness'
        Assert-Integration ((Field '_knowledgeText').Text.Contains('Dokumentation bereit') -and (Field '_knowledgeText').Text.Contains('Deutsch')) 'native setup reports the real ready state and language'
        Assert-Integration ((Field '_chatSelection').sessionId -eq $taskSessionBeforeKnowledge -and (Field '_knowledgeConnectionKey')) 'knowledge activation keeps the existing project conversation'
        $taskMissingCorpus=$false
        JS 'window.__fixtureFetch=window.fetch;window.__fixtureProviderFailures=0;window.fetch=(url,options)=>{if(String(url)==="/api/integration"){window.__fixtureProviderFailures++;return Promise.resolve(new Response("",{status:503}))}return window.__fixtureFetch(url,options)}' | Out-Null
        Wait-JS 'window.__fixtureProviderFailures>0 && window.__twinCatChat.state().mcpObservation.observed && !window.__twinCatChat.state().mcpObservation.stale'
        Invoke-Chat 'PollChatSelectionAsync'
        Assert-Integration ($taskControl.GetType().GetMethod('KnowledgeConnected',$taskFlags).Invoke($taskControl,@())) 'provider metadata failure does not erase a successful knowledge connection read'
        $taskRetriesBefore = Field '_knowledgeRetries'
        JS 'window.__fixtureReconnects=0;window.fetch=(url,options)=>{const p=String(url);if(p==="/api/mcp")return Promise.resolve(new Response("",{status:503}));if(p.includes("/mcp/knowledge/"))window.__fixtureReconnects++;return window.__fixtureFetch(url,options)}' | Out-Null
        Wait-JS 'window.__twinCatChat.state().mcpObservation.stale'
        Invoke-Chat 'PollChatSelectionAsync'
        Assert-Integration ((JS 'window.__twinCatChat.state().mcp.some(s=>s.name==="knowledge"&&s.status==="connected")') -eq 'true' -and
            (Field '_knowledgeText').Text.Contains('Dokumentation bereit') -and
            (Field '_knowledgeText').Text.Contains('Verbindungsstatus wird') -and
            (Field '_knowledgeRetries') -eq $taskRetriesBefore) 'failed catalog read keeps the index ready and marks the last connection observation stale without retrying'
        Await-Task ($taskControl.GetType().GetMethod('RefreshKnowledgeAsync',$taskFlags).Invoke($taskControl,[object[]]@($true))) | Out-Null
        Assert-Integration ((JS 'window.__fixtureReconnects') -eq '0') 'refreshing the prepared index status does not disconnect or reconnect the MCP'
        JS 'window.fetch=window.__fixtureFetch;delete window.__fixtureFetch' | Out-Null
        Wait-JS '!window.__twinCatChat.state().mcpObservation.stale'
        Wait-Native { $taskControl.GetType().GetMethod('KnowledgeConnected',$taskFlags).Invoke($taskControl,@()) } 'fresh knowledge observations recover after a transient catalog outage'
        (Field '_knowledgePanel').Visibility=[Windows.Visibility]::Collapsed
    }
    JS "(window.__twinCatSource?Promise.resolve({l:window.__twinCatSource.stores.config}):import('/assets/useAppFontEffects-DC1U1Z6i.js')).then(m=>{window.__fixtureCatalog=()=>m.l.getState().providers.map(p=>({id:p.id,count:p.models.length}));window.__fixtureCatalogDetails=()=>({active:m.l.getState().activeDirectoryKey,selected:window.__twinCatChat.state().directory,providers:window.__fixtureCatalog(),snapshots:Object.entries(m.l.getState().directoryScoped).map(([key,v])=>({key,providers:v.providers.map(p=>p.id)}))});})" | Out-Null
    Wait-JS "window.__fixtureCatalog?.().some(p=>p.id==='openai' && p.count>0)"
    Assert-Integration ((JS "window.__fixtureCatalog().some(p=>p.id==='openai' && p.count>0)") -eq 'true') 'real upstream model picker catalog is populated after provider-only consent'
    JS ("window.__fixtureShell=null;fetch('/api/session/"+$taskFirstSession+"/shell',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.json()).then(r=>window.__fixtureShell=r.code)") | Out-Null
    Wait-JS 'window.__fixtureShell!==null'
    Assert-Integration ((JS 'window.__fixtureShell') -eq '"TWINCAT_READ_ONLY"') 'native host blocks the direct shell route even while the project chat is bound'
    $taskBindings = @(Get-ChildItem (Join-Path $taskRoot 'bindings') -Filter '*.json')
    Assert-Integration ($taskBindings.Count -eq 1 -and -not (Get-Content $taskBindings[0].FullName -Raw).Contains('synthetic context fixture')) 'persistent thread binding contains metadata but no source'
    Set-Snapshot 'PLC_B'
    Wait-Native { (Field '_chatSelection').sessionId -ne $taskFirstSession -and (Snapshot-MenuState).Item4 } 'automatic switch to a PLC_B chat'
    Assert-Integration ((Field '_chatBinding').ProjectFile.EndsWith('PLC_B.plcproj')) 'switching PLC projects opens a separate chat for the new project'
    JS ("window.__fixturePrompt=null;fetch('/api/session/"+$taskFirstSession+"/message',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>window.__fixturePrompt=r.status)") | Out-Null
    Wait-JS 'window.__fixturePrompt!==null'
    Assert-Integration ((JS 'window.__fixturePrompt') -eq '403') 'native network boundary blocks prompts for a mismatched project'
    $taskSecondSession = (Field '_chatSelection').sessionId
    $taskSelectionJson = (New-Object Web.Script.Serialization.JavaScriptSerializer).Serialize($taskFirstSession)
    JS ("window.__twinCatChat.selectSession("+$taskSelectionJson+")") | Out-Null
    Pump 800; Invoke-Chat 'PollChatSelectionAsync'; Invoke-Chat 'BindCurrentChatAsync'
    Assert-Integration (-not (Snapshot-MenuState).Item4 -and (Field '_chatSelection').sessionId -eq $taskFirstSession) 'an existing project thread cannot be silently rebound to another PLC'
    Assert-Integration ((Field '_bannerText').Text.Contains('PLC_A') -and (Field '_statusText').Text.Contains('PLC_A')) 'a foreign project chat is explained as read-only'
    if ((JS '!!window.__twinCatSource') -eq 'true') {
        Assert-Integration ((JS '!window.__twinCatSource.contextTexts(window.__twinCatChat.state().sessionId)[0]?.includes("TwinCAT IDE context")') -eq 'true') 'foreign project chat receives no active-object metadata'
        JS ("window.__twinCatChat.selectSession("+(New-Object Web.Script.Serialization.JavaScriptSerializer).Serialize($taskSecondSession)+")") | Out-Null
        Wait-Native { (Field '_chatSelection').sessionId -eq $taskSecondSession -and $taskControl.GetType().GetMethod('CanPromptCurrentChat',$taskFlags).Invoke($taskControl,@()) } 'restore PLC_B before testing a failed project history read'
        JS 'window.__fixtureSessions=window.__twinCatSource.sessions;window.__twinCatSource.sessions=async()=>{throw new Error("synthetic history outage")}' | Out-Null
        Set-Snapshot 'PLC_A'
        Wait-Native { (Field '_bannerText').Text.Contains('Projektverlauf') -and -not (Field '_chatActionPending') } 'history failure is shown without creating a new chat'
        Assert-Integration ((Field '_chatSelection').sessionId -eq $taskSecondSession -and @(Get-ChildItem (Join-Path $taskRoot 'bindings') -Filter '*.json').Count -eq 2) 'failed history read preserves the existing conversations'
        JS 'window.__twinCatSource.sessions=async directory=>{await new Promise(resolve=>setTimeout(resolve,2600));return window.__fixtureSessions(directory)}' | Out-Null
        (Field '_noticeAction').Invoke()
        Wait-Native { (Field '_chatSelection').sessionId -eq $taskFirstSession -and -not (Field '_chatActionPending') } 'history retry waits beyond the old two-second bootstrap limit'
        JS 'window.__twinCatSource.sessions=window.__fixtureSessions;delete window.__fixtureSessions' | Out-Null
    }
    Set-Snapshot 'PLC_A'
    Wait-Native { (Field '_chatSelection').sessionId -eq $taskFirstSession -and (Field '_chatBinding').ProjectFile.EndsWith('PLC_A.plcproj') } 'return to PLC_A chat'
    Set-Snapshot 'PLC_B'
    Wait-Native { (Field '_chatSelection').sessionId -eq $taskSecondSession } 'reopen newest PLC_B chat'
    Assert-Integration (@(Get-ChildItem (Join-Path $taskRoot 'bindings') -Filter '*.json').Count -eq 2) 'returning to a project reopens its newest conversation instead of creating another'
    Set-Snapshot 'PLC_A'
    Wait-Native { (Field '_chatSelection').sessionId -eq $taskFirstSession } 'reopen PLC_A chat'
    $taskDocumentBeforeReload = JS 'window.__twinCatChat.state().documentId'
    $script:taskReloadWasHidden = $false
    $taskReloadObserver = [EventHandler[Microsoft.Web.WebView2.Core.CoreWebView2NavigationStartingEventArgs]] {
        $script:taskReloadWasHidden = -not (Field '_browser').IsHitTestVisible -and
            (Field '_strip').Visibility -eq [Windows.Visibility]::Collapsed -and
            (Field '_splash').Visibility -eq [Windows.Visibility]::Visible
    }
    $taskBrowser.CoreWebView2.add_NavigationStarting($taskReloadObserver)
    $taskBrowser.CoreWebView2.Reload()
    Wait-JS ("window.__twinCatInstall==='ready' && window.__twinCatChat.state().authenticated && window.__twinCatChat.state().documentId!=="+$taskDocumentBeforeReload)
    Wait-Native { (Field '_browser').Visibility -eq [Windows.Visibility]::Visible -and (Field '_strip').Visibility -eq [Windows.Visibility]::Visible } 'mounted chat and bar after reload'
    $taskBrowser.CoreWebView2.remove_NavigationStarting($taskReloadObserver)
    Assert-Integration ($script:taskReloadWasHidden -and (Field '_browser').Visibility -eq [Windows.Visibility]::Visible -and
        (Field '_strip').Visibility -eq [Windows.Visibility]::Visible -and
        (Field '_splash').Visibility -eq [Windows.Visibility]::Collapsed) 'reload hides chat and bar during navigation and restores them after readiness'
    Assert-Integration ((JS 'document.body.innerText.includes("Could not initialize workspace")') -eq 'false') 'full page reload keeps the prepared workspace available'
    Wait-Native { -not (Field '_chatActionPending') -and -not (Field '_automating') -and $taskControl.GetType().GetMethod('CanPromptCurrentChat',$taskFlags).Invoke($taskControl,@()) } 'restored native binding before service-loss check'
    $taskPreviousDocument = JS 'window.__twinCatChat.state().documentId'
    Await-Task ($taskSession.StopAsync()) | Out-Null
    # Include the launcher's existing 65-second startup budget, health detection
    # and reconnect delay; a 40-second test deadline can expire during startup.
    $taskReconnectDeadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        Pump 200
        $taskOwnedRuntime = Field '_chatSession'
        if ($taskOwnedRuntime -and $taskOwnedRuntime.IsRunning -and (Field '_chatAdapterReady')) { break }
    } while ([DateTime]::UtcNow -lt $taskReconnectDeadline)
    if (-not $taskOwnedRuntime -or -not $taskOwnedRuntime.IsRunning) {
        Write-Output ('RECONNECT phase='+(Field '_chatConnection').Phase+' attempts='+(Field '_chatReconnectAttempts')+' connecting='+(Field '_connecting')+' health='+(Field '_chatHealth').IsEnabled+' adapter='+(Field '_chatAdapterReady'))
        Write-Output ('STATUS '+(Field '_chatStatus').Text+' | BANNER '+(Field '_bannerText').Text)
    }
    Assert-Integration ($taskOwnedRuntime -and $taskOwnedRuntime.IsRunning) 'native host automatically restarts a lost protected runtime'
    Wait-JS ("window.__twinCatInstall==='ready' && window.__twinCatChat.state().authenticated && window.__twinCatChat.state().documentId!=="+$taskPreviousDocument)
    # Authentication and a new document can precede asynchronous project/history
    # restoration. Wait for that binding rather than inspecting its old state
    # while the host is still automating, especially during a concurrent build.
    Wait-Native { -not (Field '_chatActionPending') -and -not (Field '_automating') -and
        (Field '_chatSelection').sessionId -eq $taskFirstSession } 'persisted project binding after runtime restart'
    Assert-Integration ((Field '_chatSelection').sessionId -eq $taskFirstSession) 'runtime restart restores the same persisted project conversation'
    Assert-Integration ((JS 'window.__twinCatChat.state().attachedObject===null') -eq 'true') 'reconnection does not replay source disclosure'
    $taskPreferencesType = $taskAssembly.GetType('TwinCatAssistant.Native.NativeChatPreferences')
    $taskPreferences = $taskPreferencesType.GetConstructor([type[]]@([string])).Invoke([object[]]@([string](Join-Path $taskRoot 'preferences')))
    Set-Field '_chatPreferences' $taskPreferences
    Assert-Integration (-not $taskPreferences.AutoAttach) 'automatic attachment is off in a fresh preference profile'
    (Field '_moreButton').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    Pump 100
    Assert-Integration (Field '_menuPopup').IsOpen 'the native overflow button opens its menu'
    $taskAutoOption = @((Field '_menuItems').Children | Where-Object {
        $_ -is [Windows.Controls.Button] -and [Windows.Automation.AutomationProperties]::GetName($_).StartsWith('Baustein automatisch')
    })
    if ($taskAutoOption.Count -ne 1) { throw 'The native menu must expose exactly one automatic attachment option.' }
    $taskAutoOption[0].RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    Wait-Native { (JS 'window.__twinCatChat.state().attachedObject') -eq '"FB_Motor / PLC_A"' } 'auto-attach of the active POU'
    $taskSavedPreferences = $taskPreferencesType.GetMethod('Load').Invoke($null,[object[]]@([string](Join-Path $taskRoot 'preferences')))
    Assert-Integration ($taskPreferences.AutoAttach -and $taskSavedPreferences.AutoAttach) 'the real menu action enables and persists automatic attachment'
    Assert-Integration ((JS 'document.body.innerText.includes("FB_Motor / PLC_A")') -eq 'true') 'auto-attach stages the active POU when the operator enabled it'
    $taskOriginalSnapshotReader=Field '_chatSnapshotReader'
    $global:taskAutomaticSnapshotFailures=1
    $global:taskAutomaticSnapshotReads=0
    Set-Field '_chatSnapshotReader' ([Func[TwinCatAssistant.Native.ActiveEditorSnapshot]]{
        $global:taskAutomaticSnapshotReads++
        if($global:taskAutomaticSnapshotFailures -gt 0){$global:taskAutomaticSnapshotFailures--;return $null}
        return $global:taskIntegrationSnapshot
    })
    try {
        Set-Snapshot 'PLC_A' 'bRun := TRUE; // PRG after a transient unavailable editor' 'PRG_Ablauf' 'PROGRAM PRG_Ablauf'
        Wait-Native { (Field '_kindText').Text -eq 'PRG' -and (JS 'window.__twinCatChat.state().attachedObject') -eq '"PRG_Ablauf / PLC_A"' } 'automatic PROGRAM attachment recovers from the first failed fresh snapshot read'
        Assert-Integration ($global:taskAutomaticSnapshotFailures -eq 0 -and $global:taskAutomaticSnapshotReads -ge 3) 'PROGRAM/PRG is attached automatically with the original revision after a bounded retry'
    } finally { Set-Field '_chatSnapshotReader' $taskOriginalSnapshotReader }
    $taskAutoRevision = JS 'window.__twinCatChat.state().attachedRevision'
    Set-Snapshot 'PLC_A' 'bRun := FALSE; // edited synthetic fixture'
    Wait-Native { (JS 'window.__twinCatChat.state().attachedRevision') -ne $taskAutoRevision } 'auto-attach of a changed revision'
    Assert-Integration $true 'auto-attach restages a changed POU revision'
    Set-Snapshot 'PLC_A' 'bRun := TRUE; // second synthetic POU' 'FB_Pump'
    Wait-Native { (JS 'window.__twinCatChat.state().attachedObject') -eq '"FB_Pump / PLC_A"' } 'auto-attach after switching to another POU'
    Wait-Native { @((Field '_chatSelection').attachments).Count -eq 1 } 'single chip after a POU switch'
    $taskAutoChip = @((Field '_chatSelection').attachments)[0]
    Assert-Integration ($taskAutoChip.id -eq 'Aktiver Baustein' -and $taskAutoChip.reference.StartsWith('FB_Pump@PLC_A#') -and
        (JS '[...document.querySelectorAll("form div[title]")].filter(e=>e.title.includes("FB_Motor")).length===0') -eq 'true') 'switching POUs replaces the automatically attached chip in place instead of adding one'
    Assert-Integration ((Snapshot-MenuState).Item2 -eq 'Vorgemerkt' -and (Field '_historyButton').IsEnabled) 'automatic attachment leaves the bar enabled and reports the active POU as attached'
    if ((JS '!!window.__twinCatSource') -eq 'true') {
        Wait-JS '[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Beibehalten")'
        JS '[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Beibehalten").click()' | Out-Null
        Wait-Native { @((Field '_chatSelection').attachments | Where-Object {$_.mode -eq 'manual' -and $_.title -eq 'FB_Pump / PLC_A'}).Count -eq 1 } 'keep the displayed automatic revision as a manual snapshot'
        Set-Snapshot 'PLC_A' 'bRun := TRUE; // following another editor' 'FB_Valve'
        Wait-Native { @((Field '_chatSelection').attachments).Count -eq 2 -and @((Field '_chatSelection').attachments | Where-Object {$_.mode -eq 'following' -and $_.title -eq 'FB_Valve / PLC_A'}).Count -eq 1 } 'automatic context follows the next editor while preserving the kept manual snapshot'
        Assert-Integration ((JS 'document.body.innerText.includes("Automatisch") && document.body.innerText.includes("Manuell")') -eq 'true') 'the actual composer visibly distinguishes manual and automatic references'
        foreach ($taskMemberCase in @(@('Action','Reset','ACT'),@('Method','Run','METH'),@('Property','Speed','PROP'),@('Get','Speed.Get','GET'),@('Set','Speed.Set','SET'))) {
            Set-Snapshot 'PLC_A' 'bRun := FALSE; // synthetic member implementation'
            $taskOwnerIdentity=$global:taskIntegrationSnapshot.Identity
            $taskMemberIdentity=$taskOwnerIdentity.GetType().GetConstructor([type[]]@([int],[string],[string],[string],[string]))
            $global:taskIntegrationSnapshot.Identity=$taskMemberIdentity.Invoke([object[]]@([int]$PID,$taskOwnerIdentity.SolutionFile,$taskOwnerIdentity.ProjectFile,($taskOwnerIdentity.DocumentMoniker+';FB_Motor.'+$taskMemberCase[1]),($taskOwnerIdentity.TreePath+'^'+$taskMemberCase[1].Replace('.','^'))))
            $global:taskIntegrationSnapshot.ObjectName='FB_Motor.'+$taskMemberCase[1]
            $global:taskIntegrationSnapshot.OwnerName='FB_Motor'
            $global:taskIntegrationSnapshot.MemberPath=$taskMemberCase[1]
            $global:taskIntegrationSnapshot.ObjectKind=$taskMemberCase[0]
            $global:taskIntegrationSnapshot.Declaration=$taskMemberCase[0]+' '+$taskMemberCase[1]
            $taskControl.GetType().GetMethod('RenderContext',$taskFlags).Invoke($taskControl,[object[]]@($global:taskIntegrationSnapshot,$null))
            Wait-Native { (Field '_objectName').Text -eq ('FB_Motor.'+$taskMemberCase[1]) -and
                @((Field '_chatSelection').attachments | Where-Object {$_.mode -eq 'following' -and $_.title -eq ('FB_Motor.'+$taskMemberCase[1]+' / PLC_A')}).Count -eq 1 } ('attach exact '+$taskMemberCase[0]+' context')
            Assert-Integration ((Field '_kindText').Text -eq $taskMemberCase[2] -and @((Field '_chatSelection').attachments).Count -eq 2) ('native '+$taskMemberCase[0]+' identity reaches the composer without replacing the manual snapshot')
        }
    }
    Set-Snapshot 'PLC_A' 'bRun := FALSE; // edited synthetic fixture'
    Invoke-Chat 'ToggleAutoAttachAsync'
    if ((JS '!!window.__twinCatSource') -eq 'true') {
        Wait-Native { @((Field '_chatSelection').attachments | Where-Object {$_.mode -eq 'following'}).Count -eq 0 } 'disabling following clears only its automatic slot'
        Assert-Integration (@((Field '_chatSelection').attachments | Where-Object {$_.mode -eq 'manual' -and $_.title -eq 'FB_Pump / PLC_A'}).Count -eq 1) 'disabling automatic attachments preserves the manually kept snapshot'
    }
    Assert-Integration (-not $taskPreferences.AutoAttach -and (Field '_banner').Visibility -eq [Windows.Visibility]::Visible -and
        (Field '_bannerText').Text.Contains('ist aus')) 'turning automatic attachment off shows its visible confirmation'
    $dismissedNotice = (Field '_bannerText').Text
    (Field '_bannerDismiss').RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    Pump 100
    Assert-Integration ((Field '_noticeText') -eq $null -and -not (Field '_bannerDismiss').IsVisible -and
        (-not (Field '_bannerText').IsVisible -or (Field '_bannerText').Text -ne $dismissedNotice)) 'the native dismiss button clears a visible notice'
    $global:taskIntegrationSnapshot = $null
    $taskControl.GetType().GetMethod('RenderContext',$taskFlags).Invoke($taskControl,[object[]]@($null,'Synthetic unsupported editor'))
    Invoke-Chat 'PollChatSelectionAsync'
    Assert-Integration ($taskControl.GetType().GetMethod('CanPromptCurrentChat',$taskFlags).Invoke($taskControl,@()) -and -not (Snapshot-MenuState).Item4) 'project chat stays usable without a supported POU editor while native source attachment stays disabled'
    Assert-Integration ((Field '_objectName').Text -eq 'PLC_A') 'project identity stays visible for a DUT or another unsupported editor'
    $global:taskIntegrationProject = $null
    $taskControl.GetType().GetMethod('RenderProjectContext',$taskFlags).Invoke($taskControl,[object[]]@($null,'Synthetic no-project state'))
    $taskControl.GetType().GetMethod('RenderContext',$taskFlags).Invoke($taskControl,[object[]]@($null,'Synthetic no-editor state'))
    Invoke-Chat 'BindCurrentChatAsync'
    Assert-Integration (-not (Field '_chatBinding').IsGeneral -and -not $taskControl.GetType().GetMethod('CanPromptCurrentChat',$taskFlags).Invoke($taskControl,@())) 'a project conversation cannot become general when its project is closed'
    Invoke-Chat 'NewProjectChatAsync'; Invoke-Chat 'PollChatSelectionAsync'
    Assert-Integration ((Field '_chatBinding').IsGeneral) 'a general chat can be started without any active ST editor'
    Assert-Integration ($taskControl.GetType().GetMethod('CanPromptCurrentChat',$taskFlags).Invoke($taskControl,@())) 'general chat accepts normal conversation without a project wizard'
    Assert-Integration (-not (Snapshot-MenuState).Item4) 'general chat does not authorize native source disclosure'
    if ($McpSettingsPath) {
        Wait-JS "window.__twinCatChat.state().mcp.some(s=>s.name==='knowledge') && !window.__twinCatChat.state().mcp.some(s=>['engineering','project_docs'].includes(s.name))"
        Assert-Integration $true 'a general chat has Knowledge tools without project servers'
    }
    Set-Snapshot 'PLC_A'
    if ((JS '!!window.__twinCatSource') -eq 'true') {
        Invoke-Chat 'PermitCurrentChatAsync'
        Assert-Integration ((JS '!window.__twinCatSource.contextTexts(window.__twinCatChat.state().sessionId)[0]?.includes("TwinCAT IDE context")') -eq 'true') 'opening a POU leaves an unbound general chat without active-object metadata'
    }
    JS ("window.__twinCatChat.selectSession("+$taskSelectionJson+")") | Out-Null
    Pump 800
    # Return to the existing project chat and clear fixture chips/overlays before
    # taking the presentation captures. Do not create another project here.
    JS 'document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:true}));for(const chip of document.querySelectorAll("form div[title]")){if(chip.title.includes(" / PLC_A"))chip.querySelector("button[aria-label]")?.click()}' | Out-Null
    Pump 300; Invoke-Chat 'PollChatSelectionAsync'; Invoke-Chat 'AttachClickAsync'; Pump 500
    Wait-JS '!document.querySelector("[role=dialog]")'
    $taskEvidence = Join-Path $taskRepo 'local-data/chat-integration-views'
    [IO.Directory]::CreateDirectory($taskEvidence) | Out-Null
    foreach ($taskVariant in @('light','dark')) {
        JS ('window.dispatchEvent(new CustomEvent("openchamber:settings-synced",{detail:{adoptTheme:true,settings:{useSystemTheme:false,themeVariant:"'+$taskVariant+'",lightThemeId:"twincat-light",darkThemeId:"twincat-dark"}}}))') | Out-Null
        $taskExpectedAccent = if ($taskVariant -eq 'dark') { '#3d8bfd' } else { '#1e63b8' }
        Wait-JS ('window.__twinCatChat.state().theme?.primary==="'+$taskExpectedAccent+'"')
        $taskExpectedBackground = if ($taskVariant -eq 'dark') { '#FF1B1E24' } else { '#FFFBFCFE' }
        Wait-Native { (Field '_strip').Background.ToString() -eq $taskExpectedBackground } ($taskVariant+' native palette') 15
        Assert-Integration ((Field '_strip').Background.ToString() -eq $taskExpectedBackground) ($taskVariant+' theme also updates the native bar')
        foreach ($taskWidth in @(390,768,1100)) {
            $taskWindow.Width = $taskWidth; Pump 700
            # Responsive session panels remount in this synthetic profile. Close
            # their directory prompt through its real close action after resizing.
            JS 'document.querySelector("[data-slot=dialog-close]")?.click()' | Out-Null
            Pump 300
            Wait-JS '!document.querySelector("[data-slot=dialog-content]")'
            Assert-Integration ((JS $taskAnalysisProfileIndicator) -eq 'true') ($taskVariant+' Analysis profile foreground at '+$taskWidth+'px')
            $taskScreenshotPath = Join-Path $taskEvidence ('chat-'+$taskVariant+'-'+$taskWidth+'.png')
            $taskScreenshot = [IO.File]::Create($taskScreenshotPath)
            try { Await-Task ($taskBrowser.CoreWebView2.CapturePreviewAsync([Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat]::Png,$taskScreenshot)) | Out-Null }
            finally { $taskScreenshot.Dispose() }
            # WPF cannot capture the WebView child surface. Combine its actual
            # browser capture with the rendered native control at its exact bounds.
            $taskBrowserImage = [Windows.Media.Imaging.BitmapImage]::new()
            $taskBrowserImage.BeginInit(); $taskBrowserImage.CacheOption = [Windows.Media.Imaging.BitmapCacheOption]::OnLoad
            $taskBrowserImage.UriSource = [Uri]$taskScreenshotPath; $taskBrowserImage.EndInit()
            $taskNativeImage = [Windows.Media.Imaging.RenderTargetBitmap]::new([int][Math]::Ceiling($taskControl.ActualWidth),[int][Math]::Ceiling($taskControl.ActualHeight),96,96,[Windows.Media.PixelFormats]::Pbgra32)
            $taskNativeImage.Render($taskControl)
            $taskVisual = [Windows.Media.DrawingVisual]::new(); $taskDrawing = $taskVisual.RenderOpen()
            $taskDrawing.DrawImage($taskNativeImage,[Windows.Rect]::new(0,0,$taskControl.ActualWidth,$taskControl.ActualHeight))
            $taskBrowserOrigin = $taskBrowser.TransformToAncestor($taskControl).Transform([Windows.Point]::new(0,0))
            $taskDrawing.DrawImage($taskBrowserImage,[Windows.Rect]::new($taskBrowserOrigin.X,$taskBrowserOrigin.Y,$taskBrowser.ActualWidth,$taskBrowser.ActualHeight)); $taskDrawing.Close()
            $taskComposite = [Windows.Media.Imaging.RenderTargetBitmap]::new([int][Math]::Ceiling($taskControl.ActualWidth),[int][Math]::Ceiling($taskControl.ActualHeight),96,96,[Windows.Media.PixelFormats]::Pbgra32)
            $taskComposite.Render($taskVisual)
            $taskEncoder = [Windows.Media.Imaging.PngBitmapEncoder]::new(); $taskEncoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($taskComposite))
            $taskScreenshot = [IO.File]::Create((Join-Path $taskEvidence ('assistant-'+$taskVariant+'-'+$taskWidth+'.png')))
            try { $taskEncoder.Save($taskScreenshot) } finally { $taskScreenshot.Dispose() }
        }
    }
    if ((JS 'window.__twinCatChat.state().canManage===true') -eq 'true') {
        . ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Test-ProjectChatNavigation.ps1'),[Text.Encoding]::UTF8)))
        Test-ProjectChatNavigation
    }
    if ((JS 'window.__twinCatChat.state().canManage===true') -eq 'true') {
        . ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Test-ExistingChat.ps1'),[Text.Encoding]::UTF8)))
        Test-ExistingChat
    }
    Write-Output "$taskCount native embedded integration checks passed. Synthetic editor snapshots; no IDE/compiler/model acceptance claimed."
    Write-Output ('Fixture evidence: '+$taskRoot)
} finally {
    $env:ProgramData=$taskOriginalProgramData
    if ($taskControl) { $taskOwnedRuntime = Field '_chatSession'; if ($taskOwnedRuntime) { Await-Task ($taskOwnedRuntime.StopAsync()) | Out-Null } }
    if ($taskControl) { $taskControl.Dispose() }
    if ($taskWindow) { $taskWindow.Close() }
    Await-Task ($taskSession.StopAsync()) | Out-Null
    $taskPassword=$null
    [AppDomain]::CurrentDomain.remove_AssemblyResolve($taskResolver)
}
