param(
 [Parameter(Mandatory=$true)][string]$FixtureDirectory,
 [string]$HostAssembly,
 [string]$OutputDirectory
)
$ErrorActionPreference='Stop'
if([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA'){throw 'Use Windows PowerShell -STA.'}
$root=Split-Path $PSScriptRoot -Parent
if(!$HostAssembly){$HostAssembly=Join-Path $root 'native/IdeHost/X86/bin/Release/net472/TwinCatAssistant.IdeHost.dll'}
if(!$OutputDirectory){$OutputDirectory=Join-Path $root ('local-data/startup-view-'+[guid]::NewGuid().ToString('N'))}
# Standalone synthetic fixture; no IDE attach or model request.
$FixtureDirectory=[IO.Path]::GetFullPath($FixtureDirectory)
$fixtureParent=[IO.Path]::GetFullPath((Join-Path $root 'local-data'))
if((Split-Path $FixtureDirectory -Parent) -cne $fixtureParent -or (Split-Path $FixtureDirectory -Leaf) -cnotmatch '^chat-startup-smoke-[a-zA-Z0-9-]+$'){throw 'Use an isolated startup fixture below local-data.'}
$fixtureConnection=Get-Content (Join-Path $FixtureDirectory 'connection.json') -Raw -Encoding UTF8|ConvertFrom-Json
$fixtureUri=[Uri]$fixtureConnection.origin
if($fixtureConnection.password -cne 'synthetic-product-ui-only-not-an-operator-credential' -or $fixtureUri.Scheme -cne 'http' -or $fixtureUri.Host -cne '127.0.0.1' -or $fixtureUri.Port -lt 1024 -or $fixtureUri.UserInfo -or $fixtureUri.AbsolutePath -cne '/' -or $fixtureUri.Query -or $fixtureUri.Fragment){throw 'Only the synthetic startup backend is accepted.'}
$HostAssembly=[IO.Path]::GetFullPath($HostAssembly)
$bin=Split-Path $HostAssembly -Parent
if($env:TWINCAT_ASSISTANT_TEST_CONFIG){throw 'Run the standalone startup fixture without an IDE test profile override.'}
$control=$null
$checks=[Collections.Generic.List[string]]::new()
function Check([bool]$value,[string]$label){if(!$value){throw ('FAIL '+$label)};$checks.Add($label);Write-Output ('PASS '+$label)}
# Keep the credential and hashed binding files below the .NET Framework path
# limit even when the workspace itself has a long path.
$fixtureProfile=Join-Path $fixtureParent ('startup-profile-'+[guid]::NewGuid().ToString('N').Substring(0,16))
$profileInfo=@{StateRoot=(Join-Path $fixtureProfile 'state');CredentialDirectory=(Join-Path $fixtureProfile 'native-chat')}
[IO.Directory]::CreateDirectory($OutputDirectory)|Out-Null
$assets=Get-Content (Join-Path $root 'native/IdeHost/X86/obj/project.assets.json') -Raw | ConvertFrom-Json
$packageRoot=@($assets.packageFolders.PSObject.Properties)[0].Name
$global:projectFixtureReferences=@{}
foreach($package in @($assets.targets.PSObject.Properties)[0].Value.PSObject.Properties){
 foreach($reference in $package.Value.compile.PSObject.Properties){if($reference.Name.EndsWith('.dll')){
  $path=Join-Path $packageRoot ($package.Name.ToLowerInvariant()+'/'+$reference.Name)
  $global:projectFixtureReferences[[IO.Path]::GetFileNameWithoutExtension($path)]=$path
 }}
}
foreach($dll in Get-ChildItem -LiteralPath $bin -Filter *.dll){$global:projectFixtureReferences[$dll.BaseName]=$dll.FullName}
$resolver=[ResolveEventHandler]{param($sender,$eventArgs)
 $name=(New-Object Reflection.AssemblyName($eventArgs.Name)).Name
 if($global:projectFixtureReferences.ContainsKey($name)){return [Reflection.Assembly]::LoadFrom($global:projectFixtureReferences[$name])};return $null
}
[AppDomain]::CurrentDomain.add_AssemblyResolve($resolver)
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase,System.Web.Extensions
$flags=[Reflection.BindingFlags]'Instance,NonPublic'
function Field([string]$name){return ,($control.GetType().GetField($name,$flags).GetValue($control))}
function Make-Control {
 $constructor=$assembly.GetType('TwinCatAssistant.Native.AssistantControl').GetConstructor($flags,$null,[type[]]@([string]),$null)
 $script:control=$constructor.Invoke([object[]]@([string]$profileInfo.CredentialDirectory))
 $control.GetType().GetField('_autoConnectAttempted',$flags).SetValue($control,$true)
 (Field '_chatHealth').Stop();(Field '_automationKick').Stop();(Field '_chatReconnect').Stop()
}
function Put([string]$name,$value){$control.GetType().GetField($name,$flags).SetValue($control,$value)}
function Call([string]$name){$control.GetType().GetMethod($name,$flags).Invoke($control,@())}Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Threading; using System.Threading.Tasks; using System.Web.Script.Serialization; using System.Windows.Threading;
public sealed class StartupBatchProvider {
 readonly Action approveAndSuspend;
 readonly string receipt;
 public StartupBatchProvider(Action approveAndSuspend, string receipt) {this.approveAndSuspend=approveAndSuspend;this.receipt=receipt;}
 public Task<string> Dispatch(string request, CancellationToken token) {
  token.ThrowIfCancellationRequested();
  approveAndSuspend();
  return Task.FromResult(receipt);
 }
}
public static class StartupPump {
 public static int ConfigurationLoads, ConfigurationThread;
 static readonly ManualResetEventSlim ConfigurationGate = new ManualResetEventSlim(false);
 public static object LoadConfiguration(object value) {Interlocked.Increment(ref ConfigurationLoads);ConfigurationThread=Thread.CurrentThread.ManagedThreadId;ConfigurationGate.Wait();return value;}
 public static void ReleaseConfiguration() {ConfigurationGate.Set();}
 public static void ResetConfiguration() {ConfigurationGate.Reset();}
 public static Delegate ConfigurationFactory(Type type,object value) {return System.Linq.Expressions.Expression.Lambda(typeof(Func<>).MakeGenericType(type),System.Linq.Expressions.Expression.Convert(System.Linq.Expressions.Expression.Call(typeof(StartupPump).GetMethod("LoadConfiguration"),System.Linq.Expressions.Expression.Constant(value)),type)).Compile();}
 public static Delegate InvalidConfigurationFactory(Type type) {return System.Linq.Expressions.Expression.Lambda(typeof(Func<>).MakeGenericType(type),System.Linq.Expressions.Expression.Throw(System.Linq.Expressions.Expression.New(typeof(InvalidOperationException)),type)).Compile();}
 public static object Await(Task t) {var until=DateTime.UtcNow.AddSeconds(90);while(!t.IsCompleted){if(DateTime.UtcNow>until)throw new TimeoutException("Fixture await timed out"); var f=new DispatcherFrame();Dispatcher.CurrentDispatcher.BeginInvoke(DispatcherPriority.Background,new Action(()=>f.Continue=false));Dispatcher.PushFrame(f);Thread.Sleep(10);}t.GetAwaiter().GetResult();return t.GetType().IsGenericType?t.GetType().GetProperty("Result").GetValue(t,null):null;}
 public static Func<string> Constant(string s){return ()=>s;}
 public static Delegate ConstantObject(Type type, object value){return System.Linq.Expressions.Expression.Lambda(typeof(Func<>).MakeGenericType(type),System.Linq.Expressions.Expression.Constant(value,type)).Compile();}
 public static Task<string> ObserveFixtureLogin(string request, CancellationToken token) {
  token.ThrowIfCancellationRequested();
  var json = new JavaScriptSerializer();
  var command = json.Deserialize<Dictionary<string, object>>(request);
  if (!Equals(command["operation"], "project.online")) throw new InvalidOperationException("Unexpected fixture dispatch.");
  var context = (Dictionary<string, object>)command["expected"];
  context.Add("sessionId", command["sessionId"]);
  return Task.FromResult(json.Serialize(new { protocolVersion = 1, sessionId = command["sessionId"],
   operationId = command["operationId"], status = "succeeded", provenance = new { context },
   result = new { loggedIn = true, configuredAmsNetId = "1.2.3.4.5.6", configuredAdsPort = 851, mappingDigest = new string('a', 64) } }));
 }
}
"@ -ReferencedAssemblies WindowsBase,System.Core,System.Web.Extensions
function Await($task){[StartupPump]::Await($task)}
function Invoke-Private([string]$name,[object[]]$arguments=@()){$control.GetType().GetMethod($name,$flags).Invoke($control,$arguments)}
$window=$null
try{
 $assembly=[Reflection.Assembly]::LoadFrom($HostAssembly)
 $bundleStream=$assembly.GetManifestResourceStream('TwinCatAssistant.EmbeddedChat.js')
 if($null -eq $bundleStream){throw 'The tested host is missing TwinCatAssistant.EmbeddedChat.js.'}
 $bundleReader=[IO.StreamReader]::new($bundleStream)
 try {
  $bundleSha256=(Get-FileHash -InputStream $bundleStream -Algorithm SHA256).Hash.ToLowerInvariant()
  $bundleStream.Position=0
  $bundle=$bundleReader.ReadToEnd()
 } finally { $bundleReader.Dispose() }
 $bundlePath=Join-Path $root 'native/IdeHost/obj/EmbeddedChat.js'
 if(Test-Path -LiteralPath $bundlePath -PathType Leaf){
  Check ($bundleSha256 -eq (Get-FileHash -LiteralPath $bundlePath -Algorithm SHA256).Hash) 'host embedded adapter SHA-256 matches the generated bundle'
 }
 $shell=[Reflection.Assembly]::LoadFrom($global:projectFixtureReferences['Microsoft.VisualStudio.Shell.15.0'])
 $thread=$shell.GetType('Microsoft.VisualStudio.Shell.ThreadHelper');$thread.GetMethod('SetUIThread',[Reflection.BindingFlags]'Static,NonPublic,Public').Invoke($null,@())
 $contextType=$thread.GetField('_joinableTaskContextCache',[Reflection.BindingFlags]'Static,NonPublic').FieldType
 $sync=New-Object Windows.Threading.DispatcherSynchronizationContext([Windows.Threading.Dispatcher]::CurrentDispatcher)
 [Threading.SynchronizationContext]::SetSynchronizationContext($sync)
 $context=[Activator]::CreateInstance($contextType)
 $thread.GetField('_joinableTaskContextCache',[Reflection.BindingFlags]'Static,NonPublic').SetValue($null,$context)
 $diffBuilder=$assembly.GetType('TwinCatAssistant.Native.SourceDiffView').GetMethod('Build',[Reflection.BindingFlags]'Static,NonPublic')
 $prefix=(1..48|ForEach-Object { "(* line $_ *)" }) -join "`n"
 $suffix=(1..48|ForEach-Object { "(* trailing line $_ *)" }) -join "`n"
 $longLine='long := '+('AB' * 150)+';'
 $leftSource="$prefix`nx := 1;`n$longLine`nremove;`n$suffix"
 $rightSource="$prefix`nx := 20;`n$longLine`n$suffix"
 $diff=$diffBuilder.Invoke($null,@($leftSource,$rightSource,$false))
 $diffPaneGrid=$diff.Children[1]
 $leftDiff=$diffPaneGrid.Children[0].Children[1]
 $rightDiff=$diffPaneGrid.Children[1].Children[1]
 $leftRows=@($leftDiff.Document.Blocks)
 $rightRows=@($rightDiff.Document.Blocks)
 Check ($leftDiff.IsReadOnly -and $rightDiff.IsReadOnly -and $leftDiff.Document.FontFamily.Source -eq 'Consolas' -and $leftRows.Count -eq $rightRows.Count) 'source diff panes are aligned selectable monospace documents'
 Check ($leftRows[48].Background.Color.ToString() -eq '#FFFDECEF' -and $rightRows[48].Background.Color.ToString() -eq '#FFEBF9EE' -and $rightRows[50].Background.Color.ToString() -eq '#FFF4F6F8') 'source diff distinguishes changed rows and filler by color'
 $leftInline=@($leftRows[48].Inlines)[1];$rightInline=@($rightRows[48].Inlines)[1]
 Check ($leftInline.Text -ceq '1' -and $rightInline.Text -ceq '20' -and $leftInline.Background.Color.ToString() -eq '#FFF9C6CE' -and $rightInline.Background.Color.ToString() -eq '#FFB8EBC4') 'source diff highlights the exact before and after characters'
 $endingDiff=$diffBuilder.Invoke($null,@("A`r`nB","A`nB",$false))
 $endingLeft=@($endingDiff.Children[1].Children[0].Children[1].Document.Blocks)
 $endingRight=@($endingDiff.Children[1].Children[1].Children[1].Document.Blocks)
 $crlf=@($endingLeft[0].Inlines)[1];$lf=@($endingRight[0].Inlines)[1]
 Check ($crlf.Text -ceq ' [CRLF]' -and $lf.Text -ceq ' [LF]' -and $crlf.Background.Color.ToString() -eq '#FFF9C6CE' -and $lf.Background.Color.ToString() -eq '#FFB8EBC4' -and $endingLeft[1].Inlines.Count -eq 1 -and $endingRight[1].Inlines.Count -eq 1) 'source diff highlights only line-ending labels on a pure CRLF to LF edit'
 $reversed=$diffBuilder.Invoke($null,@($leftSource,$rightSource,$true))
 $rollbackLeft=@($reversed.Children[1].Children[0].Children[1].Document.Blocks)
 Check (@($rollbackLeft[48].Inlines)[1].Text -ceq '20' -and $rollbackLeft[50].Background.Color.ToString() -eq '#FFF4F6F8') 'rollback reverses the source diff panes'
 $diffWindow=[Windows.Window]::new();$diffWindow.Content=$diff;$diffWindow.Width=680;$diffWindow.Height=300
 $diffWindow.ShowInTaskbar=$false;$diffWindow.ShowActivated=$false;$diffWindow.Opacity=0.02
 try {
  $diffWindow.Show()
  Await ([Threading.Tasks.Task]::Delay(150))|Out-Null
  Check ($leftDiff.VerticalOffset -eq 48*19 -and $rightDiff.VerticalOffset -eq $leftDiff.VerticalOffset) 'both source panes initially jump to the first hunk'
  $longStart=$leftRows[49].ContentStart.GetCharacterRect([Windows.Documents.LogicalDirection]::Forward)
  $longEnd=$leftRows[49].ContentEnd.GetCharacterRect([Windows.Documents.LogicalDirection]::Backward)
  $copy=[Windows.Documents.TextRange]::new($leftRows[49].ContentStart,$leftRows[49].ContentEnd)
  Check ($longStart.Top -eq $longEnd.Top -and $longEnd.X -gt 1000 -and $copy.Text -ceq $longLine) 'a long ST line stays unwrapped and source selection excludes the gutter'
  $navigation=$diff.Children[0].Children[1].Children[1]
  $next=$navigation.Children[0];$previous=$navigation.Children[1]
  $next.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
  Await ([Threading.Tasks.Task]::Delay(100))|Out-Null
  Check ($leftDiff.VerticalOffset -eq 50*19 -and $rightDiff.VerticalOffset -eq $leftDiff.VerticalOffset -and $previous.IsEnabled -and !$next.IsEnabled) 'next change scrolls both source panes to the next hunk'
  $leftDiff.ScrollToHorizontalOffset(150)
  $rightDiff.ScrollToVerticalOffset(100)
  Await ([Threading.Tasks.Task]::Delay(100))|Out-Null
  Check ($leftDiff.HorizontalOffset -eq 150 -and $rightDiff.HorizontalOffset -eq 150 -and $leftDiff.VerticalOffset -eq 100 -and $rightDiff.VerticalOffset -eq 100) 'source pane scrolling stays synchronized on both axes'
  $largeBefore=(0..1199|ForEach-Object { "A[$_] := 1;" }) -join "`n"
  $largeAfter=(0..1199|ForEach-Object { if($_ % 2 -eq 0){"A[$_] := 20;"}else{"A[$_] := 1;"} }) -join "`n"
  $layoutTime=[Diagnostics.Stopwatch]::StartNew()
  $largeDiff=$diffBuilder.Invoke($null,@($largeBefore,$largeAfter,$false))
  $largePane=$largeDiff.Children[1]
  $leftSurface=$largePane.Children[0].Children[1]
  $largeLeft=$leftSurface.Children[1]
  $largeRight=$largePane.Children[1].Children[1].Children[1]
  $diffWindow.Content=$largeDiff
  $diffWindow.UpdateLayout()
  Await ([Threading.Tasks.Task]::Delay(100))|Out-Null
  $layoutTime.Stop()
  Check ($largeLeft.Document.Blocks.Count -eq 19 -and $largeRight.Document.Blocks.Count -eq 19 -and $layoutTime.Elapsed.TotalSeconds -lt 3) "1,200 alternating source rows lay out in 19 blocks per pane in $($layoutTime.ElapsedMilliseconds) ms"
  $largeNext=$largeDiff.Children[0].Children[1].Children[1].Children[0]
  $largeNext.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
  Await ([Threading.Tasks.Task]::Delay(100))|Out-Null
  $rowPaint=[Windows.Media.VisualTreeHelper]::GetDrawing($leftSurface.Children[0])
  Check ($largeLeft.VerticalOffset -eq 38 -and $largeRight.VerticalOffset -eq 38 -and $rowPaint.Children[0].Brush.Color.ToString() -eq '#FFFDECEF' -and $rowPaint.Children[1].Geometry.Bounds.Top -eq 38) 'large source diff navigation keeps alternating row colors and offsets aligned'
 } finally { $diffWindow.Close() }
 Make-Control
 $projectType=$assembly.GetType('TwinCatAssistant.Native.NativeProjectIdentity')
 $editorType=$assembly.GetType('TwinCatAssistant.Native.ActiveEditorIdentity')
 $capturedProject=[Activator]::CreateInstance($projectType,@([int]$PID,'C:\Synthetic\Fixture.sln','C:\Synthetic\Fixture.plcproj','C:\Synthetic\Fixture.tsproj'))
 $editorSnapshot=[Activator]::CreateInstance($assembly.GetType('TwinCatAssistant.Native.ActiveEditorSnapshot'))
 $editorSnapshot.ObjectName='MAIN';$editorSnapshot.Declaration='PROGRAM MAIN';$editorSnapshot.Implementation='bRun := TRUE;'
 $editorSnapshot.Identity=[Activator]::CreateInstance($editorType,@($capturedProject,'MAIN.TcPOU','TIPC^PLC^MAIN'))
 Invoke-Private 'RenderProjectContext' @($capturedProject,$null)
 Invoke-Private 'RenderContext' @($editorSnapshot,$null)
 Check ((Field '_chatProject').TwinCatProjectFile -ceq $capturedProject.TwinCatProjectFile) 'rendering the ST editor snapshot carries its owning TwinCAT project into chat'
 $editorSnapshot.Identity=[Activator]::CreateInstance($editorType,@([int]$PID,$capturedProject.SolutionFile,$capturedProject.ProjectFile,'MAIN.TcPOU','TIPC^PLC^MAIN'))
 Invoke-Private 'RenderContext' @($editorSnapshot,$null)
 Check ([object]::ReferenceEquals((Field '_chatProject'),$capturedProject)) 'a same-project ST snapshot without owner metadata keeps the captured chat project'
 Invoke-Private 'RenderProjectContext' @($null,$null)
 $chatNavigationUrl=$control.GetType().GetMethod('ChatNavigationUrl',[Reflection.BindingFlags]'Static,NonPublic')
 $testOrigin=[Uri]'http://127.0.0.1:3123/'
 Put '_origin' $testOrigin
 $testUrl=$chatNavigationUrl.Invoke($null,@($testOrigin))
 Check ($testUrl -ceq 'http://127.0.0.1:3123/?surface=desktop') 'chat navigation explicitly pins the desktop surface'
 Check ((Invoke-Private 'Allowed' @($testUrl)) -and (Invoke-Private 'AllowedResource' @($testUrl))) 'desktop surface URL passes the navigation and resource origin checks'
 function Is-InDiagnosticTools($element) {
  for($depth=0;$null -ne $element -and $depth -lt 20;$depth++){
   if([object]::ReferenceEquals($element,(Field '_diagnosticAdvanced'))){return $true}
   $element=[Windows.LogicalTreeHelper]::GetParent($element)
  }
  return $false
 }
 Check ((Is-InDiagnosticTools (Field '_engineeringBuildButton')) -and (Is-InDiagnosticTools (Field '_engineeringRefreshButton')) -and (Is-InDiagnosticTools (Field '_engineeringStatus')) -and (Field '_diagnostics').Visibility -eq 'Collapsed') 'build controls and technical readiness are confined to opt-in advanced diagnostics'
 Check ((Field '_toolbar').Children.Count -eq 4) 'normal chat has no build toolbar or separate profile banner'
 Check (!(Field '_engineeringEditorEnabled')) 'the chat opens in Analysis without an engineering grant'
 Check ((Is-InDiagnosticTools (Field '_sourceRecoveryButton')) -and (Field '_sourceRecoveryButton').Visibility -eq 'Collapsed') 'source recovery is hidden in advanced diagnostics until a creation outcome is unknown'
 $sourceGuard=$control.GetType().GetField('EngineeringSourceGuard',[Reflection.BindingFlags]'Static,NonPublic').GetValue($null)
 $sourceGuardType=$sourceGuard.GetType()
 $creationId=[Guid]::NewGuid()
 $creationType=$assembly.GetType('TwinCatAssistant.Native.EngineeringSourceCreation')
 $creation=$creationType.GetConstructors($flags)[0].Invoke(@($creationId,'C:\Synthetic\Original.plcproj','POUs^Synthetic'))
 $requestType=$control.GetType().GetNestedType('EditorRequest',[Reflection.BindingFlags]'NonPublic')
 $request=[Activator]::CreateInstance($requestType,$true)
 $requestType.GetField('Id',$flags).SetValue($request,$creationId)
 $requestType.GetField('Operation',$flags).SetValue($request,'source.create')
 $hostText=$assembly.GetType('TwinCatAssistant.Native.HostText')
 $recoveryText=$hostText.GetMethod('Format').Invoke($null,[object[]]@('EngineeringSourceCreateUnknown',[object[]]@($creationId.ToString('D'))))
 $recoveryLabel=$hostText.GetMethod('Get').Invoke($null,@('EngineeringSourceCreateRecover'))
 $acknowledgedText=$hostText.GetMethod('Format').Invoke($null,[object[]]@('EngineeringSourceCreateAcknowledged',[object[]]@($creationId.ToString('D'))))
 $acknowledgeLabel=$hostText.GetMethod('Get').Invoke($null,@('EngineeringSourceCreateInspected'))
 Check ($sourceGuardType.GetMethod('TryBegin',$flags).Invoke($sourceGuard,@($creationId,$creation,$null))) 'synthetic source creation reserves the process-wide guard'
 try {
  Put '_holdingView' $true
  Invoke-Private 'MarkEditorUnknown' @($request)
  Check ((Field '_holdingView') -and (Field '_toolbar').Children.Count -eq 4 -and (Field '_diagnostics').Visibility -eq 'Collapsed' -and (Field '_banner').Visibility -eq 'Visible' -and (Field '_bannerText').Text -ceq $recoveryText -and (Field '_banner').Background.Color -eq $control.Resources['Tc.ErrorSurface'].Color) 'unknown creation immediately shows an error banner during the view hold with four toolbar children'
  Check ((Field '_bannerAction').Visibility -eq 'Visible' -and (Field '_bannerAction').Content -ceq $recoveryLabel -and $null -ne (Field '_bannerCommand') -and (Field '_bannerDismiss').Visibility -eq 'Collapsed' -and $null -eq (Field '_noticeText')) 'unknown creation offers a recovery action without a dismissable notice'
  Put '_holdingView' $false
  $otherProject=[Activator]::CreateInstance($assembly.GetType('TwinCatAssistant.Native.NativeProjectIdentity'),@($PID,'C:\Synthetic\Other.sln','C:\Synthetic\Other.plcproj'))
  Invoke-Private 'RenderProjectContext' @($otherProject,$null)
  Check ((Field '_bannerText').Text -ceq $recoveryText -and (Field '_bannerAction').Content -ceq $recoveryLabel -and (Field '_sourceRecoveryButton').Visibility -eq 'Visible') 'source recovery survives a project switch'
  Put '_holdingView' $true
  # Supply a real native parent for this standalone control, just as the IDE
  # does in production. An unhosted control must not show unowned approvals.
  $recoveryOwner=[Windows.Window]::new();$recoveryOwner.Width=820;$recoveryOwner.Height=550;$recoveryOwner.Opacity=0.02;$recoveryOwner.ShowActivated=$false;$recoveryOwner.ShowInTaskbar=$false;$recoveryOwner.Content=$control
  $window=$recoveryOwner
  $recoveryOwner.Show()
  $acknowledge=[Windows.Threading.Dispatcher]::CurrentDispatcher.BeginInvoke([Action]{
   $dialog=@([Windows.PresentationSource]::CurrentSources | ForEach-Object {$_.RootVisual} | Where-Object {$_ -is [Windows.Window] -and $_.IsVisible -and $_.Title -ceq $recoveryLabel})[0]
   if(!$dialog){throw 'Source recovery dialog was not shown'}
   try {
    if($dialog.Title -cne $recoveryLabel){throw 'Unexpected source recovery dialog title'}
    if([Windows.Interop.WindowInteropHelper]::new($dialog).Owner -ne [Windows.Interop.WindowInteropHelper]::new($recoveryOwner).Handle){throw 'Source recovery dialog is not owned by its host'}
    $button=$dialog.Content.Children[1].Children | Where-Object {$_.Content -ceq $acknowledgeLabel}
    if(!$button){throw 'Source recovery acknowledgement button was not shown'}
    $button.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
   } finally {if($dialog.IsVisible){$dialog.Close()}}
  })
  Await (Invoke-Private 'ReconcileSourceAsync')|Out-Null
  Await $acknowledge.Task|Out-Null
  Check $true 'actual source recovery dialog is owned by its native host window'
  Check ((Field '_holdingView') -and (Field '_toolbar').Children.Count -eq 4 -and (Field '_banner').Visibility -eq 'Visible' -and (Field '_bannerText').Text -ceq $acknowledgedText -and (Field '_bannerAction').Visibility -eq 'Collapsed' -and $null -eq (Field '_bannerCommand')) 'acknowledgement immediately replaces the recovery banner during the view hold with four toolbar children'
  Check (!$sourceGuardType.GetProperty('HasUnresolved',$flags).GetValue($sourceGuard,$null) -and (Field '_sourceRecoveryButton').Visibility -eq 'Collapsed') 'acknowledgement clears the source guard and hides diagnostic recovery'
 } finally {
  Put '_holdingView' $false
  $null=$sourceGuardType.GetMethod('Reconcile',$flags).Invoke($sourceGuard,@($creationId))
  Call 'DismissNotice'|Out-Null
  Invoke-Private 'RenderProjectContext' @($null,$null)
 }
 Check ((Field '_banner').Visibility -eq 'Collapsed' -and (Field '_sourceRecoveryButton').Visibility -eq 'Collapsed') 'source recovery is hidden after the creation guard clears'
 $parseOnline=$control.GetType().GetMethod('ParseDebugLogin',[Reflection.BindingFlags]'Static,NonPublic')
 Add-Type -AssemblyName System.Web.Extensions
 $serializer=New-Object System.Web.Script.Serialization.JavaScriptSerializer
 $onlineCases=@(
  @{json='{"status":"succeeded","result":{"loggedIn":false}}';notice='EngineeringDebugLoginRequired';label='actual offline status requests TwinCAT login'},
  @{json='{"status":"succeeded","result":{"loggedIn":"true"}}';notice='EngineeringDebugVerificationUnavailable';label='invalid login data does not claim TwinCAT is offline'},
  @{json='{"status":"unsupported","error":"online_observation_unavailable"}';notice='EngineeringDebugVerificationUnavailable';label='unavailable COM observation has its own message'},
  @{json='{"status":"unsupported","error":"association_interop_unavailable"}';notice='EngineeringDebugAssociationUnavailable';label='project association failure does not request TwinCAT login'}
 )
 foreach($case in $onlineCases){
  $envelope=$serializer.DeserializeObject($case.json)
  $observation=$parseOnline.Invoke($null,[object[]]@($envelope,'C:SyntheticProbe.plcproj'))
  Check ($null -eq $observation.Item1 -and $observation.Item2 -ceq $case.notice) $case.label
 }
 $verifiedOnline=$serializer.DeserializeObject(('{"status":"succeeded","result":{"loggedIn":true,"configuredAmsNetId":"1.2.3.4.5.6","configuredAdsPort":851,"mappingDigest":"'+('a'*64)+'"}}'))
 $observation=$parseOnline.Invoke($null,[object[]]@($verifiedOnline,'C:SyntheticProbe.plcproj'))
 $debugLoginType=$control.GetType().GetNestedType('DebugLogin',[Reflection.BindingFlags]'NonPublic')
 $debugGrantType=$control.GetType().GetNestedType('DebugGrant',[Reflection.BindingFlags]'NonPublic')
 $adsPortField=$debugLoginType.GetField('AdsPort',$flags)
 $grantPortField=$debugGrantType.GetField('Port',$flags)
 $grantAllField=$debugGrantType.GetField('AllowAllSymbols',$flags)
 $grantSymbolsField=$debugGrantType.GetField('Symbols',$flags)
 $grantMatchesMethod=$debugGrantType.GetMethod('Matches',$flags)
 Check ($null -ne $observation.Item1 -and $null -eq $observation.Item2 -and $adsPortField.GetValue($observation.Item1) -eq 851) 'verified login parses configured ADS port'
 $createAutoDebug=$control.GetType().GetMethod('CreateAutomaticDebugGrant',[Reflection.BindingFlags]'Static,NonPublic')
 $autoGrant=$createAutoDebug.Invoke($null,[object[]]@($observation.Item1))
 Check ($null -ne $autoGrant -and $grantPortField.GetValue($autoGrant) -eq 851 -and $grantAllField.GetValue($autoGrant) -eq $true -and $null -eq $grantSymbolsField.GetValue($autoGrant)) 'automatic Debug creates a read-only all-symbol grant from configured NetID and port'
 $changedPort=$serializer.DeserializeObject(('{"status":"succeeded","result":{"loggedIn":true,"configuredAmsNetId":"1.2.3.4.5.6","configuredAdsPort":852,"mappingDigest":"'+('a'*64)+'"}}'))
 $changedObservation=$parseOnline.Invoke($null,[object[]]@($changedPort,'C:SyntheticProbe.plcproj'))
 Check ($grantMatchesMethod.Invoke($autoGrant,[object[]]@($observation.Item1)) -and !$grantMatchesMethod.Invoke($autoGrant,[object[]]@($changedObservation.Item1))) 'Debug grant detects configured ADS port changes'
 $verifiedOnline['result']['configuredAdsPort']=$null
 $observationNoPort=$parseOnline.Invoke($null,[object[]]@($verifiedOnline,'C:SyntheticProbe.plcproj'))
 Check ($null -ne $observationNoPort.Item1 -and $null -eq $adsPortField.GetValue($observationNoPort.Item1) -and $null -eq $createAutoDebug.Invoke($null,[object[]]@($observationNoPort.Item1))) 'missing configured ADS port falls back to manual dialog instead of auto-granting'
 $verifiedOnline['result']['configuredAdsPort']=850
 $observationBadPort=$parseOnline.Invoke($null,[object[]]@($verifiedOnline,'C:SyntheticProbe.plcproj'))
 Check ($null -eq $observationBadPort.Item1 -and $observationBadPort.Item2 -ceq 'EngineeringDebugVerificationUnavailable') 'out-of-range configured ADS port is rejected'
 $verifiedOnline['result']['configuredAdsPort']=851
 $verifiedOnline['result']['configuredAmsNetId']=$null
 $observation=$parseOnline.Invoke($null,[object[]]@($verifiedOnline,'C:SyntheticProbe.plcproj'))
 Check ($null -eq $observation.Item1 -and $observation.Item2 -ceq 'EngineeringDebugTargetUnavailable') 'verified online status with missing target has a separate message'
 $debugLogin=[Activator]::CreateInstance($debugLoginType,$true)
 $parseDebug=$control.GetType().GetMethod('ParseDebugGrant',[Reflection.BindingFlags]'Static,NonPublic')
 $debugGrant=$parseDebug.Invoke($null,[object[]]@($debugLogin,'851',"MAIN.Counter`nMAIN.Ready",$true))
 Check ($null -ne $debugGrant) 'Debug consent accepts an explicit PLC port and exact symbols'
 Check ($null -eq $parseDebug.Invoke($null,[object[]]@($debugLogin,'851','MAIN.Counter',$false))) 'Debug consent requires endpoint confirmation'
 Check ($null -eq $parseDebug.Invoke($null,[object[]]@($debugLogin,'850','MAIN.Counter',$true))) 'Debug rejects ports outside the PLC range'
 Check ($null -eq $parseDebug.Invoke($null,[object[]]@($debugLogin,'851',"MAIN.Counter`nMAIN.Counter",$true))) 'Debug rejects duplicate symbols'
 $configuration=[Activator]::CreateInstance($assembly.GetType('TwinCatAssistant.Native.NativeChatConfiguration'))
 $configuration.StateRoot=$profileInfo.StateRoot
 Put '_chatConfiguration' ([StartupPump]::ConfigurationFactory($configuration.GetType(),$configuration))
 $first=Invoke-Private 'GetChatConfigurationAsync' ([object[]]@($false))
 $second=Invoke-Private 'GetChatConfigurationAsync' ([object[]]@($false))
 Check (!$first.IsCompleted -and !$second.IsCompleted) 'configuration verification yields while its worker is pending'
 [Windows.Threading.Dispatcher]::CurrentDispatcher.BeginInvoke([Action]{[StartupPump]::ReleaseConfiguration()})|Out-Null
 $null=Await $first;$null=Await $second
 Check ([StartupPump]::ConfigurationLoads -eq 1 -and [StartupPump]::ConfigurationThread -ne [Threading.Thread]::CurrentThread.ManagedThreadId) 'parallel configuration requests share one background load and the dispatcher remains responsive'
 $defaultStore=Field '_chatBindings'
 $stateProperty=$defaultStore.GetType().GetProperty('StateRoot',$flags)
 $hotClock=[Diagnostics.Stopwatch]::StartNew()
 1..100|ForEach-Object {
  $null=Await (Invoke-Private 'GetChatConfigurationAsync' ([object[]]@($false)))
  if($stateProperty.GetValue($defaultStore,$null) -cne $profileInfo.StateRoot){throw 'Default binding store changed state root'}
  if((Field '_chatWorkspace').Invoke() -cne (Join-Path $profileInfo.StateRoot 'workspace')){throw 'Default workspace changed state root'}
 }
 $hotClock.Stop()
 Check ([StartupPump]::ConfigurationLoads -eq 1) '100 configuration, binding-root and workspace lookups do not reload or hash the package'
 Write-Output ('Cached native lookups (100 iterations): '+[Math]::Round($hotClock.Elapsed.TotalMilliseconds,1)+' ms')
 $null=Await (Invoke-Private 'GetChatConfigurationAsync' ([object[]]@($true)))
 Check ([StartupPump]::ConfigurationLoads -eq 2) 'explicit reconnect reloads and verifies configuration'
 $configurationFactory=Field '_chatConfiguration'
 Put '_chatConfiguration' ([StartupPump]::InvalidConfigurationFactory($configuration.GetType()))
 $refused=$false;$oldSnapshotRefused=$false
 try{$null=Await (Invoke-Private 'GetChatConfigurationAsync' ([object[]]@($true)))}catch{$refused=$true}
 try{$null=Invoke-Private 'ConnectedChatConfiguration'}catch{$oldSnapshotRefused=$true}
 Check ($refused -and $oldSnapshotRefused) 'a failed refreshed configuration cannot fall back to the previous connection snapshot'
 Put '_chatConfiguration' $configurationFactory
 $null=Await (Invoke-Private 'GetChatConfigurationAsync' ([object[]]@($true)))
 $workspace=Join-Path $FixtureDirectory 'state/workspace'
 Put '_chatWorkspace' ([StartupPump]::Constant($workspace))
 Put '_automating' $true
 $bindingType=$assembly.GetType('TwinCatAssistant.Native.ChatBindingStore')
 $binding=[Activator]::CreateInstance($bindingType,[object[]]@([string](Join-Path $profileInfo.CredentialDirectory 'threads'),[string](Split-Path $workspace -Parent)))
 Put '_chatBindings' $binding
 $connectionInfo=Get-Content (Join-Path $FixtureDirectory 'connection.json') -Raw -Encoding UTF8|ConvertFrom-Json
 $origin=$connectionInfo.origin;Put '_origin' ([Uri]$origin)
 # Keep the recovery fixture's HWND: reparenting WebView2 after its first load
 # would invalidate its native controller before startup acceptance.
 $browser=Field '_browser'
 $webType=[Microsoft.Web.WebView2.Core.CoreWebView2Environment]
 $environment=Await ($webType::CreateAsync($null,(Join-Path $fixtureProfile ('WebView2/'+$PID)),$null))
 Await ($browser.EnsureCoreWebView2Async($environment))|Out-Null
 $core=$browser.CoreWebView2
 (Field '_chatCredentials').Save('synthetic-product-ui-only-not-an-operator-credential')
 Check ((Await(Invoke-Private 'SignInBrowserAsync' ([object[]]@([int]([Uri]$origin).Port)))) -eq $true) 'synthetic native login accepted before navigation'
 Await ($core.AddScriptToExecuteOnDocumentCreatedAsync(@'
window.__fixtureStartupErrors = [];
const captureStartupError = error => {
  if (window.__fixtureStartupErrors.length < 4) window.__fixtureStartupErrors.push(String(error?.stack ?? error).slice(0, 1600));
};
window.addEventListener("error", event => captureStartupError(event.error ?? event.message));
window.addEventListener("unhandledrejection", event => captureStartupError(event.reason));
'@))|Out-Null
 $core.Navigate($chatNavigationUrl.Invoke($null,@([Uri]$origin)))
 $deadline=[DateTime]::UtcNow.AddSeconds(30)
 do{Await ([Threading.Tasks.Task]::Delay(100))|Out-Null;$ok=Await($core.ExecuteScriptAsync('!!window.__twinCatSource'))}while($ok -ne 'true' -and [DateTime]::UtcNow -lt $deadline)
 if($ok -ne 'true'){
  $startupErrors=Await ($core.ExecuteScriptAsync('window.__fixtureStartupErrors ?? []'))
  throw ('FAIL source contract loaded. Browser errors: '+$startupErrors)
 }
 Check $true 'source contract loaded'
 Await ($core.ExecuteScriptAsync(@'
window.__fixtureAuthUnavailable = true;
const fixtureFetch = window.fetch;
window.fetch = function(path, options) {
  if (window.__fixtureAuthUnavailable && path === '/auth/session' && options?.redirect === 'error') {
    return Promise.resolve(new Response(null, { status: 503 }));
  }
  return fixtureFetch.call(this, path, options);
};
'@))|Out-Null
 Await ($core.ExecuteScriptAsync($bundle+';window.__fixtureInstall=false;TwinCatEmbedded.installEmbeddedChat().then(()=>window.__fixtureInstall=true);'))|Out-Null
 $deadline=[DateTime]::UtcNow.AddSeconds(30)
 do{Await ([Threading.Tasks.Task]::Delay(100))|Out-Null;$ok=Await($core.ExecuteScriptAsync('window.__fixtureInstall === true'))}while($ok -ne 'true' -and [DateTime]::UtcNow -lt $deadline)
 Check ($ok -eq 'true') 'embedded adapter installs while the first authentication poll returns HTTP 503'
 $connection=Field '_chatConnection';$generation=$connection.Begin();$connection.Navigating([UInt64]1);$connection.Completed([UInt64]1,$true,200,$null)
 Put '_chatAdapterReady' $true
 $unknownSelection=Await (Invoke-Private 'ReadChatSelectionAsync' ([object[]]@($false)))
 Check ($null -ne $unknownSelection -and !$unknownSelection.authenticated -and $unknownSelection.authenticationKnown -eq $false -and $unknownSelection.mcpObservation.stale) 'native selection reads the first authentication failure as unknown'
 $originalSelection=Field '_chatSelection';$originalAttempts=Field '_signInAttempts'
 $originalCredentials=Field '_chatCredentials';$originalKnowledgeChecked=Field '_knowledgeChecked'
 $originalPresented=Field '_chatPresented';$originalAutomating=Field '_automating'
 try {
  Put '_automating' $false;Put '_knowledgeChecked' ([DateTime]::UtcNow)
  Put '_chatSelection' $unknownSelection;Put '_signInAttempts' 0
  Await (Invoke-Private 'RunAutomationAsync')|Out-Null
  Check ((Field '_signInAttempts') -eq 0 -and !(Invoke-Private 'CanPresentChat') -and !(Field '_chatPresented')) 'unknown authentication keeps startup covered without attempting sign-in'
  $confirmedSelection=[Activator]::CreateInstance($unknownSelection.GetType())
  $confirmedSelection.authenticated=$false
  $confirmedSelection.authenticationKnown=$true
  # Exercise the recovery branch without reloading the shared fixture document.
  $missingCredentials=[Activator]::CreateInstance($originalCredentials.GetType(),[object[]]@([string]$FixtureDirectory))
  Put '_chatCredentials' $missingCredentials;Put '_chatSelection' $confirmedSelection
  Await (Invoke-Private 'RunAutomationAsync')|Out-Null
  Check ((Field '_signInAttempts') -eq 1) 'confirmed sign-out attempts sign-in recovery'

  Put '_signInAttempts' 3;Put '_chatSelection' $unknownSelection;Put '_chatPresented' $false
  $canPresentUnknown=Invoke-Private 'CanPresentChat'
  Invoke-Private 'RenderLoading'|Out-Null
  Check (!$canPresentUnknown -and !(Field '_chatPresented') -and (Field '_splash').Visibility -eq 'Visible') 'unknown authentication keeps startup covered after three sign-in attempts'
  Put '_chatSelection' $confirmedSelection
  Check (Invoke-Private 'CanPresentChat') 'confirmed sign-out allows manual login after three sign-in attempts'
  $unreadySelection=[Activator]::CreateInstance($unknownSelection.GetType())
  $unreadySelection.authenticated=$true
  $unreadySelection.authenticationKnown=$true
  $unreadySelection.presentationReady=$false
  Put '_chatSelection' $unreadySelection
  Check (!(Invoke-Private 'CanPresentChat')) 'recovered authentication waits for presentation readiness after three sign-in attempts'
 } finally {
  Put '_automating' $originalAutomating;Put '_knowledgeChecked' $originalKnowledgeChecked
  Put '_chatCredentials' $originalCredentials;Put '_chatSelection' $originalSelection;Put '_signInAttempts' $originalAttempts
  Put '_chatPresented' $originalPresented
 }
 Await ($core.ExecuteScriptAsync('window.__fixtureAuthUnavailable=false;window.fetch=fixtureFetch;'))|Out-Null
 $deadline=[DateTime]::UtcNow.AddSeconds(15)
 do{
  Await ([Threading.Tasks.Task]::Delay(100))|Out-Null
  $selection=Await (Invoke-Private 'ReadChatSelectionAsync' ([object[]]@($false)))
 }while(!$selection.authenticated -and [DateTime]::UtcNow -lt $deadline)
 Check ($selection.authenticated -and $selection.authenticationKnown -eq $true -and $selection.documentId -ceq $unknownSelection.documentId -and (Field '_signInAttempts') -eq 0) 'real OpenChamber authentication recovers in the same WebView document without sign-in retries'
 Check ((Await ($core.ExecuteScriptAsync('new URLSearchParams(location.search).get("surface") === "desktop" && window.__OPENCHAMBER_SURFACE__ === "desktop"'))) -eq 'true') 'the source app boots in explicit desktop mode'
 Put '_chatSelection' $selection
 Await ($core.ExecuteScriptAsync('window.__fixtureHoldMount=true;const originalQuery=document.querySelector.bind(document);document.querySelector=function(s){return window.__fixtureHoldMount && s.replace(/"/g,"")==="[data-testid=chat-input],.oc-draft-center"?null:originalQuery(s);};'))|Out-Null
 Await (Invoke-Private 'NewChatAsync' ([object[]]@($true)))|Out-Null
 Check ((Field '_chatBinding').IsGeneral -eq $true) 'valid chat metadata binds before the composer mounts'
 Check (!(Field '_chatPresented') -and !(Field '_browser').IsHitTestVisible -and !(Field '_browser').Focusable) 'rendering stays covered and input stays disabled until presentation is ready'
 Await ($core.ExecuteScriptAsync('window.__fixtureHoldMount=false'))|Out-Null


 $deadline=[DateTime]::UtcNow.AddSeconds(12)
 do{Await ([Threading.Tasks.Task]::Delay(150))|Out-Null;Await(Invoke-Private 'PollChatSelectionStateAsync')|Out-Null}while(!(Field '_chatPresented') -and [DateTime]::UtcNow -lt $deadline)
 Check ((Field '_chatPresented') -eq $true) 'actual WebView creates, binds and presents a general chat'
 $profileTrigger='button[aria-label="Profil"],button[aria-label="Profile"]'
 $profileSelector=Await ($core.ExecuteScriptAsync('(()=>{const triggers=document.querySelectorAll('+($profileTrigger|ConvertTo-Json -Compress)+');if(triggers.length!==1)return false;triggers[0].click();return true;})()'))
 Check ($profileSelector -eq 'true') 'one shared profile menu opens in a general chat'
 $deadline=[DateTime]::UtcNow.AddSeconds(5)
 do{
  Await ([Threading.Tasks.Task]::Delay(100))|Out-Null
  $profileItems=Await ($core.ExecuteScriptAsync('(()=>{const items=[...document.querySelectorAll("[data-slot=dropdown-menu-radio-item]")];return items.length===3 && items[0].getAttribute("aria-checked")==="true" && ["Editor","Debug"].every(name=>items.some(item=>item.textContent.trim()===name && item.hasAttribute("data-disabled")));})()'))
 }while($profileItems -ne 'true' -and [DateTime]::UtcNow -lt $deadline)
 Check ($profileItems -eq 'true') 'profile menu marks Analysis and disables Editor and Debug outside a PLC project chat'
 Await ($core.ExecuteScriptAsync('document.querySelector('+($profileTrigger|ConvertTo-Json -Compress)+')?.click()'))|Out-Null
 Check ((Field '_bannerText').Text -ne 'Zuerst eine Unterhaltung öffnen.') 'no false missing conversation error'
 $project=[Activator]::CreateInstance($assembly.GetType('TwinCatAssistant.Native.NativeProjectIdentity'),@([int]$PID,'C:/Synthetic/Startup.sln','C:/Synthetic/Startup.plcproj'))
 $projectReader=[StartupPump]::ConstantObject($project.GetType(),$project)
 Put '_chatProject' $project;Put '_chatProjectReader' $projectReader;Put '_preparedProject' $project
 Put '_projectWorkspace' $workspace;Put '_projectWorkspaces' ([string[]]@($workspace));Put '_preparedMcpSettings' $null
 $config=[Activator]::CreateInstance($assembly.GetType('TwinCatAssistant.Native.NativeChatConfiguration'))
 $config.StateRoot=$profileInfo.StateRoot;$config.DotNetRoot=Join-Path $env:ProgramFiles 'dotnet'
 Put '_chatConfiguration' ([StartupPump]::ConstantObject($config.GetType(),$config))
 Put '_knowledgeChecked' ([DateTime]::UtcNow);Put '_autoProjectKey' $null;Put '_explicitGeneralRequested' $false
 (Field '_consentAttempted').Add('openai')|Out-Null
 Put '_chatPresented' $false;Put '_automating' $false
 Await ($core.ExecuteScriptAsync('window.__fixtureHoldMount=true'))|Out-Null
 Await (Invoke-Private 'RunAutomationAsync')|Out-Null
 Put '_automating' $true
 Check ((Invoke-Private 'HasCurrentChatBinding') -eq $true -and !(Field '_chatPresented')) 'project identity binds while its composer is still mounting'
 Await ($core.ExecuteScriptAsync('window.__fixtureHoldMount=false'))|Out-Null
 $deadline=[DateTime]::UtcNow.AddSeconds(12)
 do{Await ([Threading.Tasks.Task]::Delay(150))|Out-Null;Await(Invoke-Private 'PollChatSelectionStateAsync')|Out-Null}while(!(Field '_chatPresented') -and [DateTime]::UtcNow -lt $deadline)
 Check ((Invoke-Private 'HasCurrentChatBinding') -eq $true) 'automatic project startup binds its confirmed conversation'
 Check ((Field '_chatPresented') -eq $true) 'automatic project startup reaches the visible chat'
 (Field '_profilePoll').Stop()
 function Request-FixtureProfile([string]$profileLabel) {
  $script='(()=>{const trigger=document.querySelector('+($profileTrigger|ConvertTo-Json -Compress)+');if(trigger?.getAttribute("aria-expanded")==="false"){trigger.click();return false;}const item=[...document.querySelectorAll("[data-slot=dropdown-menu-radio-item]")].find(i=>i.textContent.trim()==='+($profileLabel|ConvertTo-Json -Compress)+');if(!item||item.hasAttribute("data-disabled"))return false;item.click();return true;})()'
  $deadline=[DateTime]::UtcNow.AddSeconds(5)
  do{Await ([Threading.Tasks.Task]::Delay(50))|Out-Null;$picked=Await ($core.ExecuteScriptAsync($script))}while($picked -ne 'true' -and [DateTime]::UtcNow -lt $deadline)
  if($picked -ne 'true'){throw ('Could not select synthetic profile '+$profileLabel)}
 }
 Request-FixtureProfile 'Editor'
 $requested=Await (Invoke-Private 'ReadChatSelectionAsync' @($true))
 $repeated=Await (Invoke-Private 'ReadChatSelectionAsync' @($true))
 Check ($requested.profileRequest.profile -ceq 'twincat-editor' -and $requested.profileRequest.id -eq $repeated.profileRequest.id -and $requested.activeEngineeringProfile -ceq 'twincat-readonly') 'native selection peeks the same Editor request without activating it'
 $requested.epoch++
 Check (!(Await (Invoke-Private 'FinishChatProfileRequestAsync' @($requested,$null)))) 'stale selection cannot acknowledge a profile switch'
 $requested.epoch--
 Await ($core.ExecuteScriptAsync('window.__fixtureProfileSend=null;window.__twinCatSource.stores.sessions.getState().sendMessage("fixture","openai","fixture").then(()=>window.__fixtureProfileSend="sent",error=>window.__fixtureProfileSend=error?.code);'))|Out-Null
 Check ((Await ($core.ExecuteScriptAsync('window.__fixtureProfileSend === "twincat_profile_switch_pending"'))) -eq 'true') 'the actual send path returns twincat_profile_switch_pending during profile approval'
 Put '_editorToggleRequested' $true
 (Field '_profilePoll').Start()
 Await ([Threading.Tasks.Task]::Delay(350))|Out-Null
 $busy=Await (Invoke-Private 'ReadChatSelectionAsync' @($true))
 Check ($busy.profileRequest.id -eq $requested.profileRequest.id) 'a busy native profile handler leaves the exact request pending'
 Put '_editorToggleRequested' $false
 $deadline=[DateTime]::UtcNow.AddSeconds(3)
 do{Await ([Threading.Tasks.Task]::Delay(55))|Out-Null;$settled=Await (Invoke-Private 'ReadChatSelectionAsync' @($true))}while($null -ne $settled.profileRequest -and [DateTime]::UtcNow -lt $deadline)
 Check ($null -eq $settled.profileRequest -and $settled.activeEngineeringProfile -eq 'twincat-readonly') 'the lightweight poll picks up a pending request and releases the composer after rejection'
 (Field '_profilePoll').Stop()
 Request-FixtureProfile 'Debug'
 $debugRequest=Await (Invoke-Private 'ReadChatSelectionAsync' @($true))
 Check ($debugRequest.profileRequest.id -gt $requested.profileRequest.id -and $debugRequest.profileRequest.profile -ceq 'twincat-debug') 'the picker can request Debug after rejection'
 # Exercise only the completed-grant publication, without a provider or any PLC login.
 Check (Await (Invoke-Private 'FinishChatProfileRequestAsync' @($debugRequest,'twincat-debug'))) 'native publication activates and acknowledges the exact Debug request'
 Await (Invoke-Private 'PollChatSelectionStateAsync')|Out-Null
 Check ((Await ($core.ExecuteScriptAsync('(()=>{const s=window.__twinCatSource;return s.activeProfile()==="twincat-debug" && s.contextTexts(s.stores.sessions.getState().currentSessionId)[0].includes("Active profile: Debug (twincat-debug)")})()'))) -eq 'true') 'a context refresh keeps Debug active and the agent context identifies it'
 Await (Invoke-Private 'PublishEngineeringEditorRevocationAsync' @($debugRequest.sessionId,$debugRequest.documentId))|Out-Null
 $selected=(Field '_chatSelection').sessionId
 Put '_automating' $false;Await(Invoke-Private 'RunAutomationAsync')|Out-Null;Put '_automating' $true
 Check ((Field '_chatSelection').sessionId -ceq $selected) 'a later automation pass does not create another chat'
 Check ($null -eq (Field '_reader') -and $null -eq (Field '_chatSession')) 'no IDE or operator backend was used'
 # Build/save notifications clear project context before the tracker republishes
 # it. Keep a pinned list visible, but make its old scope unusable meanwhile.
 $picker=Invoke-Private 'EnsureProjectChatPicker'
 $picker.ShowLoading('Startup',$false,$true)
 $scope=[Activator]::CreateInstance($control.GetType().GetNestedType('PickerScope',[Reflection.BindingFlags]'NonPublic'),$true)
 $scope.GetType().GetField('Project').SetValue($scope,$project)
 $scope.GetType().GetField('Document').SetValue($scope,(Field '_chatDocumentGeneration'))
 $scope.GetType().GetField('Request').SetValue($scope,(Field '_pickerRequest'))
 Put '_pickerScope' $scope;Put '_sidebarProject' $project
 Invoke-Private 'RememberSidebarPin' @($true)|Out-Null
 Invoke-Private 'RenderProjectContext' @($null,'Updating active editor context...')|Out-Null
 Check ($picker.IsOpen -and $picker.Pinned -and !$picker.View.IsEnabled -and $null -eq (Field '_chatProject')) 'build-style transient invalidation preserves the pinned list without retaining project authority'
 Check (!(Invoke-Private 'PickerCurrent' @($scope))) 'old sidebar actions are refused while project context is suspended'
 Invoke-Private 'RenderProjectContext' @($project,$null)|Out-Null
 Check ($picker.IsOpen -and $picker.View.IsEnabled -and [object]::ReferenceEquals((Field '_pickerScope'),$scope)) 'same-project resolution restores the existing pinned list and scope'
 Check ((Invoke-Private 'PickerCurrent' @($scope))) 'sidebar actions resume only after the exact project is revalidated'
 Invoke-Private 'CloseProjectChatsOnChange' @($null,$false)|Out-Null
 Check (!$picker.IsOpen) 'actual project loss still closes the pinned project list'
 Put '_chatProject' $project
 # Exercise the real project callback boundary without a provider or IDE.
 # Ordinary tracker invalidation must retain observation state and session epoch.
 $operationGuard=$control.GetType().GetField('EngineeringBuildGuard',$flags -bor [Reflection.BindingFlags]::Static).GetValue($null)
 $guardType=$operationGuard.GetType()
 $buildId=[Guid]::NewGuid()
 Check ($guardType.GetMethod('TryBegin',$flags).Invoke($operationGuard,@($buildId,$null,$null))) 'synthetic operation reserves the process-wide engineering guard'
 try {
  Put '_engineeringProject' $project;Put '_engineeringBusy' $true;Put '_engineeringUncertain' $true;Put '_engineeringBuildId' $buildId
  $epoch=Field '_engineeringEpoch'
  $previewType=$control.GetType().GetNestedType('SourcePreview',[Reflection.BindingFlags]'NonPublic')
  $preview=[Activator]::CreateInstance($previewType,$true)
  Put '_sourcePreview' $preview
  1..3|ForEach-Object{Invoke-Private 'RenderEngineeringProject' @($project,$false)|Out-Null}
  Check ([object]::ReferenceEquals((Field '_sourcePreview'),$preview)) 'unchanged project polling preserves an existing source preview'
  Invoke-Private 'RenderEngineeringProject' @($null,$true)|Out-Null
  Check ($null -eq (Field '_sourcePreview')) 'a real transient editor invalidation revokes the source preview'
  Check ((Field '_engineeringEpoch') -eq $epoch -and (Field '_engineeringProject').Equals($project) -and (Field '_engineeringBusy') -and (Field '_engineeringBuildId') -eq $buildId) 'transient editor invalidation preserves engineering observation and epoch'
  Invoke-Private 'RenderEngineeringProject' @($project,$false)|Out-Null
  Check ((Field '_engineeringEpoch') -eq $epoch -and (Field '_engineeringUncertain') -and (Field '_engineeringBuildId') -eq $buildId) 'same-project resolution retains unresolved operation state'
  Check (!(Field '_engineeringRefreshDelay').IsEnabled) 'context restoration without a provider does not queue work'
  Call 'DisposeEngineering'|Out-Null
  Check ((Field '_engineeringUncertain') -and (Field '_engineeringBuildId') -eq $buildId -and $guardType.GetProperty('HasUnresolved',$flags).GetValue($operationGuard,$null)) 'actual lifecycle revocation cannot erase an unresolved engineering operation'
 } finally { $guardType.GetMethod('Reconcile',$flags).Invoke($operationGuard,@($buildId))|Out-Null }
 # Test only the real response renderer with a synthetic binding; no provider is constructed or invoked.
 $bindingType=$assembly.GetType('TwinCatAssistant.Native.EngineeringBinding')
 $sessionId=[Guid]::NewGuid();$started=[DateTime]::UtcNow
 $binding=$bindingType.GetConstructors($flags)[0].Invoke([object[]]@($sessionId,[int]$PID,$started,'C:\Synthetic\Build.sln','C:\Synthetic\Build.plcproj','fixture'))
 $sessionType=$assembly.GetType('TwinCatAssistant.Native.EngineeringProviderSession')
 $renderSession=[Runtime.Serialization.FormatterServices]::GetUninitializedObject($sessionType)
 $authorization=[Activator]::CreateInstance($assembly.GetType('TwinCatAssistant.Native.EngineeringAuthorization'),$true)
 $sessionType.GetField('authorization',$flags).SetValue($renderSession,$authorization)
 $sessionType.GetField('binding',$flags).SetValue($renderSession,$binding)
 Put '_engineering' $renderSession;Put '_engineeringProject' $project;Put '_engineeringProjectSuspended' $true
 try {
  Invoke-Private 'RenderEngineeringProject' @($project,$false)|Out-Null
  Check ((Field '_engineeringRefreshDelay').IsEnabled) 'settled context with an existing provider automatically schedules a read-only readiness refresh'
  for($queue=0;$queue -lt 10;$queue++){Call 'QueueEngineeringCapabilityRefresh'|Out-Null}
  Check ((Field '_engineeringRefreshDelay').IsEnabled -and !(Field '_engineeringRefreshBusy') -and !(Field '_engineeringEditorEnabled')) 'editor bursts coalesce without starting a check inline or granting profile authority'
 } finally {(Field '_engineeringRefreshDelay').Stop();Put '_engineering' $null;Put '_engineeringProject' $null}
 # Run the real host activation and WebView verification against an isolated
 # control peer and a synthetic login observation.
 $controlPeer=Join-Path $FixtureDirectory 'profile-control.cjs'
 @'
const { existsSync, unlinkSync } = require('node:fs');
const { createInterface } = require('node:readline');
const gate = process.argv[2];
createInterface({ input: process.stdin }).on('line', line => {
  const { kind, requestId } = JSON.parse(line);
  const reply = status => console.log(JSON.stringify({ status, requestId }));
  if (kind === 'editor.revoke') return reply('editor-revoked');
  const timer = setInterval(() => {
    if (!existsSync(gate)) return;
    try { unlinkSync(gate); }
    catch (error) {
      if (error.code === 'EBUSY') return; // Windows can still hold the gate file open.
      throw error;
    }
    clearInterval(timer);
    reply('editor-ready');
  }, 20);
});
'@ | Set-Content -LiteralPath $controlPeer -Encoding ASCII
 $controlGate=Join-Path $FixtureDirectory 'profile-control-ready'
 $peerStart=[Diagnostics.ProcessStartInfo]::new((Get-Command node.exe).Source, ('"{0}" "{1}"' -f $controlPeer,$controlGate))
 $peerStart.UseShellExecute=$false;$peerStart.CreateNoWindow=$true
 $peerStart.RedirectStandardInput=$true;$peerStart.RedirectStandardOutput=$true
 $peer=[Diagnostics.Process]::Start($peerStart)
 $runtime=[Activator]::CreateInstance($assembly.GetType('TwinCatAssistant.Native.NativeChatSession'))
 $runtime.GetType().GetField('_process',$flags).SetValue($runtime,$peer)
 $config.RepositoryRoot=$root
 Put '_chatSession' $runtime
 (Field '_chatPreferences').AutoDebug=$true
 $token=[Threading.CancellationToken]::None
 $otherProject=[Activator]::CreateInstance($project.GetType(),@([int]$PID,'C:/Synthetic/Other.sln','C:/Synthetic/Other.plcproj'))
 try {
  foreach($scenario in @('analysis','editor','debug','switch','close')){
   $profile=if($scenario -eq 'switch'){'analysis'}else{$scenario}
   if($scenario -eq 'close'){$profile='debug'}
   $fixtureSession=[Runtime.Serialization.FormatterServices]::GetUninitializedObject($sessionType)
   $fixtureBinding=$bindingType.GetConstructors($flags)[0].Invoke([object[]]@([Guid]::NewGuid(),[int]$PID,$started,$project.SolutionFile,$project.ProjectFile,'profile-fixture'))
   $sessionType.GetField('binding',$flags).SetValue($fixtureSession,$fixtureBinding)
   $sessionType.GetField('authorization',$flags).SetValue($fixtureSession,[Activator]::CreateInstance($authorization.GetType(),$true))
   $sessionType.GetField('dispatch',$flags).SetValue($fixtureSession,[StartupPump].GetMethod('ObserveFixtureLogin'))
   Put '_engineering' $fixtureSession;Put '_engineeringProject' $project
   Put '_engineeringLifetime' ([Threading.CancellationTokenSource]::new())
   if($profile -ne 'analysis'){Request-FixtureProfile (@{editor='Editor';debug='Debug'}[$profile])}
   $selection=Await (Invoke-Private 'ReadChatSelectionAsync' @($true))
   Put '_chatSelection' $selection
   Await (Invoke-Private 'PermitCurrentChatAsync')|Out-Null
   if($scenario -eq 'analysis'){
    Invoke-Private 'RenderEngineeringProject' @($null,$true)|Out-Null
    Await (Invoke-Private 'EnableEngineeringEditorCoreAsync' @($profile,$selection))|Out-Null
    Check (!(Field '_engineeringEditorEnabled') -and $null -eq (Field '_editorTransport')) 'activation fails closed when suspension exceeds its resume budget'
    Invoke-Private 'RenderEngineeringProject' @($project,$false)|Out-Null
    (Field '_engineeringRefreshDelay').Stop()
   }
   $consent=$null
   if($profile -eq 'editor'){
    $consentTitle=$hostText.GetMethod('Get').Invoke($null,@('EngineeringEditorEnable'))
    $consent=[Windows.Threading.Dispatcher]::CurrentDispatcher.BeginInvoke([Action]{
     $dialog=@([Windows.PresentationSource]::CurrentSources | ForEach-Object {$_.RootVisual} |
      Where-Object {$_ -is [Windows.Window] -and $_.IsVisible -and $_.Title -ceq $consentTitle})[0]
     if(!$dialog){throw 'Editor fixture consent dialog was not shown'}
     try {
      $button=$dialog.Content.Children[1].Children | Where-Object {$_.Content -ceq $consentTitle}
      if(!$button){throw 'Editor fixture consent button was not shown'}
      $button.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
     } finally {if($dialog.IsVisible){$dialog.Close()}}
    })
   }
   if($scenario -eq 'debug'){Call 'DismissNotice'|Out-Null}
   $activation=Invoke-Private 'EnableEngineeringEditorCoreAsync' @($profile,$selection)
   if($consent){Await $consent.Task|Out-Null}
   $deadline=[DateTime]::UtcNow.AddSeconds(5)
   while($null -eq (Field '_editorTransport') -and !$activation.IsCompleted -and [DateTime]::UtcNow -lt $deadline){
    Await ([Threading.Tasks.Task]::Delay(25))|Out-Null
   }
   Check (!$activation.IsCompleted -and $null -ne (Field '_editorTransport')) "$profile fixture reaches the native bind"
   if($scenario -eq 'close'){
    Invoke-Private 'RenderEngineeringProject' @($null,$false)|Out-Null
    Check (!$activation.IsCompleted -and !(Field '_engineeringEditorEnabled') -and $null -eq (Field '_editorTransport')) 'a real project close revokes the in-flight bind before its reply'
    New-Item -ItemType File -Path $controlGate|Out-Null
    Await $activation|Out-Null
    Await (Field '_editorRevocation')|Out-Null
    $afterClose=Await (Invoke-Private 'ReadChatSelectionAsync' @($false))
    Check (!(Test-Path -LiteralPath $controlGate) -and $runtime.IsRunning -and !(Field '_engineeringEditorEnabled') -and $null -eq (Field '_activeEngineeringProfile') -and $null -eq (Field '_debugGrant') -and $null -eq (Field '_editorTransport') -and $afterClose.activeEngineeringProfile -ceq 'twincat-readonly') 'a late editor-ready reply after project close leaves both native and WebView profile authority revoked'
    Await (Invoke-Private 'FinishChatProfileRequestAsync' @($selection,$null))|Out-Null
    continue
   }
   Invoke-Private 'RenderEngineeringProject' @($null,$true)|Out-Null
   if($scenario -eq 'switch'){
    Invoke-Private 'RenderEngineeringProject' @($otherProject,$false)|Out-Null
    New-Item -ItemType File -Path $controlGate|Out-Null
    Await $activation|Out-Null
    Await (Field '_editorRevocation')|Out-Null
    Check (!(Field '_engineeringEditorEnabled') -and $null -eq (Field '_editorTransport') -and $runtime.IsRunning) 'a project switch during bind rejects the old activation and serializes revocation after its reply'
    continue
   }
   New-Item -ItemType File -Path $controlGate|Out-Null
   Await ([Threading.Tasks.Task]::Delay(150))|Out-Null
   Check (!$activation.IsCompleted) "$profile fixture activation waits during transient suspension"
   Invoke-Private 'RenderEngineeringProject' @($project,$false)|Out-Null
   (Field '_engineeringRefreshDelay').Stop()
   Await $activation|Out-Null
   Check ((Field '_activeEngineeringProfile') -ceq $profile) "$profile fixture completes the bind after same-project resume"
   if($scenario -eq 'debug'){
    $expectedDebugStatus=$hostText.GetMethod('Format').Invoke($null,[object[]]@('EngineeringDebugEnabledAuto',[object[]]@('1.2.3.4.5.6',851)))
    Check ((Field '_engineeringStatus').Text -ceq $expectedDebugStatus) 'automatic debug activation records the ADS target in diagnostics'
    Check ($null -eq (Field '_noticeText')) 'automatic debug activation does not show a persistent chat banner'
   }
   $generation=Field '_editorGeneration'
   $epoch=Field '_engineeringEpoch'
   $transport=Field '_editorTransport'
   $editorControl=Field '_editorRevocation'
   $approval=$sessionType.GetMethod('ApproveBuild',$flags)
   $approvalArgs=[object[]]@([Guid]::NewGuid(),'synthetic exact request',[DateTime]::UtcNow.AddSeconds(20))
   $verification=Invoke-Private 'VerifyEngineeringEditorViewAsync' @($generation,$token,$true)
   Check (!$verification.IsCompleted) "$profile fixture has a WebView read in flight"
   1..10|ForEach-Object{
    Invoke-Private 'RenderEngineeringProject' @($null,$true)|Out-Null
    Call 'CheckEngineeringEditorContext'|Out-Null
   }
   $approvalBlocked=$false
   try {$approval.Invoke($fixtureSession,$approvalArgs)|Out-Null}
   catch {$approvalBlocked=$_.Exception.InnerException -is [InvalidOperationException]}
   Check ($approvalBlocked -and !(Invoke-Private 'ConfirmEditorEngineeringApproval' @([object]::new())) -and !(Invoke-Private 'EngineeringOpenSourceIsCurrent' @($fixtureBinding,$epoch))) "$profile suspends approvals and both live source callbacks"
   Check (!(Await (Invoke-Private 'VerifyEngineeringEditorViewAsync' @($generation,$token,$false)))) "$profile strict verification fails closed during suspension"
   Check (!$verification.IsCompleted -and (Field '_activeEngineeringProfile') -ceq $profile -and [object]::ReferenceEquals((Field '_editorTransport'),$transport) -and [object]::ReferenceEquals((Field '_editorRevocation'),$editorControl)) "$profile survives ten transient notifications without control churn"
   Invoke-Private 'RenderEngineeringProject' @($project,$false)|Out-Null
   (Field '_engineeringRefreshDelay').Stop()
   Check (!(Field '_engineeringProjectSuspended') -and (Field '_engineeringWebViewSuspended') -and !(Invoke-Private 'EngineeringOpenSourceIsCurrent' @($fixtureBinding,$epoch))) "$profile keeps both live source callbacks closed while WebView permission is pending after native resume"
   $approval.Invoke($fixtureSession,$approvalArgs)|Out-Null
   Check ((Await $verification) -and (Invoke-Private 'EngineeringOpenSourceIsCurrent' @($fixtureBinding,$epoch))) "$profile resumes WebView verification, new approvals and buffer eligibility"
   if($profile -eq 'editor'){
    $sourceGuard=$control.GetType().GetField('EngineeringSourceGuard',[Reflection.BindingFlags]'Static,NonPublic').GetValue($null)
    $guardPending=$sourceGuard.GetType().GetProperty('HasUnresolved',$flags)
    $batchItemType=$assembly.GetType('TwinCatAssistant.Native.SourceBatchItem')
    $batchItemConstructor=$batchItemType.GetConstructor($flags,$null,[type[]](@([string])*9),$null)
    $batchGuardType=$assembly.GetType('TwinCatAssistant.Native.EngineeringSourceBatch')
    $batchGuardConstructor=$batchGuardType.GetConstructors($flags)[0]
    $requestType=$control.GetType().GetNestedType('EditorRequest',[Reflection.BindingFlags]::NonPublic)
    $sessionType.GetField('sourceAccess',$flags).SetValue($fixtureSession,$true)
    $sessionType.GetField('dispatch',$flags).SetValue($fixtureSession,[StartupBatchProvider].GetMethod('Dispatch'))
    function Start-FixtureBatch {
     $batchId=[Guid]::NewGuid()
     $batchRequest=$sessionType.GetMethod('CreateRequest',$flags).Invoke($fixtureSession,@('source.applyBatch',$batchId,@{}))
     $command=$batchRequest|ConvertFrom-Json
     $context=$command.expected
     $context|Add-Member -NotePropertyName sessionId -NotePropertyValue $command.sessionId
     $baseline='a'*64;$proposed='b'*64
     $items=[Array]::CreateInstance($batchItemType,3)
     $rows=@(for($index=0;$index -lt $items.Length;$index++){
      $previewId=[Guid]::NewGuid().ToString('D')
      $target="FB_Fixture$index|fixture"
      $item=$batchItemConstructor.Invoke(@($previewId,$target,'declaration','automationInterface','fixture','before','after',$baseline,$proposed))
      $items.SetValue($item,$index)
      @{index=$index;op='edit';status='succeeded';previewId=$previewId;objectId=$target;source='automationInterface'
       section='declaration';baselineDigest=$baseline;proposedDigest=$proposed;journalOperationId=[Guid]::NewGuid().ToString('D')}
     })
     $receipt=@{protocolVersion=1;sessionId=$command.sessionId;operationId=$command.operationId;status='succeeded'
      provenance=@{context=$context};result=@{batchOperationId=$command.operationId;totalCount=3;appliedCount=3;failedIndex=$null;results=$rows}}
     $receiptJson=$receipt|ConvertTo-Json -Depth 8 -Compress
     $provider=[StartupBatchProvider]::new([Action]{
      # Stand in for completed operator consent. Dispatch and receipt validation run in the real host.
      $pending=(Field '_editorRequests')[$batchId]
      $requestType.GetField('Batch',$flags).SetValue($pending,$items)
      $batchGuard=$batchGuardConstructor.Invoke(@($batchId,$context.projectFile,[string[]]($rows|ForEach-Object {$_.objectId})))
      if(!$sourceGuard.GetType().GetMethod('TryBegin',$flags).Invoke($sourceGuard,@($batchId,$null,$batchGuard))){
       throw 'Could not begin the fixture source batch'
      }
      $requestType.GetField('Approved',$flags).SetValue($pending,$true)
      Put '_sourceBusy' $true
      Invoke-Private 'RenderEngineeringProject' @($null,$true)|Out-Null
     },$receiptJson)
     $sessionType.GetField('provider',$flags).SetValue($fixtureSession,$provider)
     $dispatch=Invoke-Private 'DispatchEditorEngineeringAsync' @($fixtureSession,'editor',$batchRequest,$token,$generation)
     while(!$dispatch.IsCompleted -and (!(Field '_engineeringProjectSuspended') -or $guardPending.GetValue($sourceGuard,$null))){
      Await ([Threading.Tasks.Task]::Delay(10))|Out-Null
     }
     if($dispatch.IsFaulted){Await $dispatch|Out-Null}
     return @{Task=$dispatch;Receipt=$receiptJson}
    }
    $batch=Start-FixtureBatch
    Check (!$batch.Task.IsCompleted -and (Field '_engineeringWebViewSuspended') -and !$guardPending.GetValue($sourceGuard,$null)) 'approved source batch reconciles its receipt and waits through transient suspension'
    Invoke-Private 'RenderEngineeringProject' @($project,$false)|Out-Null
    (Field '_engineeringRefreshDelay').Stop()
    $returnedReceipt=Await $batch.Task
    $batchResult=$returnedReceipt|ConvertFrom-Json
    Check ($returnedReceipt -ceq $batch.Receipt -and $batchResult.status -ceq 'succeeded' -and $batchResult.result.results.Count -eq 3 -and @($batchResult.result.results|Where-Object {$_.journalOperationId}).Count -eq 3) 'same-project resume returns all three source batch rows and journal IDs'
    $batch=Start-FixtureBatch
   }
   if($profile -eq 'debug'){
    $createRequest=$sessionType.GetMethod('CreateRequest',$flags)
    $debugContext=$createRequest.Invoke($fixtureSession,@('debug.context',[Guid]::NewGuid(),@{}))
    $beforeSuspend=(Await (Invoke-Private 'DispatchEditorEngineeringAsync' @($fixtureSession,'debug',$debugContext,$token,$generation)))|ConvertFrom-Json
    $grantId=$beforeSuspend.result.grantId
    Check ($beforeSuspend.status -ceq 'succeeded' -and $beforeSuspend.result.loggedIn -and $grantId) 'Debug context returns the original grant before suspension'
    Invoke-Private 'RenderEngineeringProject' @($null,$true)|Out-Null
    Await (Invoke-Private 'PermitCurrentChatAsync')|Out-Null
    $suspendedView=Await (Invoke-Private 'ReadChatSelectionAsync' @($false))
    Check ($suspendedView.activeEngineeringProfile -ceq 'twincat-readonly' -and (Field '_activeEngineeringProfile') -ceq 'debug') 'suspended WebView permission masks the retained Debug profile'
    $debugContext=$createRequest.Invoke($fixtureSession,@('debug.context',[Guid]::NewGuid(),@{}))
    Invoke-Private 'RenderEngineeringProject' @($project,$false)|Out-Null
    (Field '_engineeringRefreshDelay').Stop()
    # Start the poll before pumping the dispatcher that publishes the permit.
    $watch=Invoke-Private 'DispatchEditorEngineeringAsync' @($fixtureSession,'debug',$debugContext,$token,$generation)
    Check (!(Field '_engineeringProjectSuspended') -and !(Invoke-Private 'EditorProfileIsCurrent') -and !$watch.IsCompleted) 'Debug context grants no access after native resume while WebView permission is pending'
    $watchResult=(Await $watch)|ConvertFrom-Json
    Check ($watchResult.status -ceq 'succeeded' -and $watchResult.result.loggedIn -and $watchResult.result.grantId -ceq $grantId -and (Field '_editorGeneration') -eq $generation) 'Debug context waits for WebView permission and returns the pre-suspension grant'
    $debugContext=$createRequest.Invoke($fixtureSession,@('debug.context',[Guid]::NewGuid(),@{}))
    $subsequent=(Await (Invoke-Private 'DispatchEditorEngineeringAsync' @($fixtureSession,'debug',$debugContext,$token,$generation)))|ConvertFrom-Json
    Check ($subsequent.status -ceq 'succeeded' -and $subsequent.result.grantId -ceq $grantId) 'subsequent Debug context polls succeed with the original grant'
   }
   Invoke-Private 'RenderEngineeringProject' @($null,$true)|Out-Null
   $stalled=Invoke-Private 'VerifyEngineeringEditorViewAsync' @($generation,$token,$true)
   Check (!(Await $stalled) -and (Field '_activeEngineeringProfile') -ceq $profile) "$profile fails closed after the bounded wait and retains the grant"
   $stale=Invoke-Private 'VerifyEngineeringEditorViewAsync' @($generation,$token,$true)
   if($profile -eq 'editor'){
    if($batch.Task.IsCompleted){throw 'Expected a pending source batch at project switch'}
    $switchElapsed=[Diagnostics.Stopwatch]::StartNew()
   }
   $nextProject=if($profile -eq 'editor'){$otherProject}else{$null}
   Invoke-Private 'RenderEngineeringProject' @($nextProject,$false)|Out-Null
   Check (!(Field '_engineeringEditorEnabled') -and $null -eq (Field '_editorTransport') -and $null -eq (Field '_activeEngineeringProfile') -and !(Await $stale)) "$profile revokes immediately on a real project close or switch"
   if($profile -eq 'editor'){
    $batchError=$null
    try {Await $batch.Task|Out-Null} catch {
     $batchError=$_.Exception
     while($batchError.InnerException){$batchError=$batchError.InnerException}
    }
    Check ($batchError -is [InvalidOperationException] -and $batchError.Message -ceq 'Engineering grant changed.') 'project switch rejects the approved batch response during the resume wait'
    Check ($switchElapsed.ElapsedMilliseconds -lt 750) 'project switch rejects the batch response before the resume wait expires'
   }
   Await (Field '_editorRevocation')|Out-Null
   if($profile -ne 'analysis'){Await (Invoke-Private 'PublishEngineeringEditorRevocationAsync' @($selection.sessionId,$selection.documentId))|Out-Null}
  }
 } finally {
  Call 'DisposeEngineering'|Out-Null
  Put '_chatSession' $null
  Await ($runtime.StopAsync())|Out-Null
 }
 Check (!$sessionType.GetField('DevelopmentSourceAccess',[Reflection.BindingFlags]'Static,NonPublic').GetValue($null) -and $null -eq (Field '_sourceDiscover')) 'release mode has no experimental source panel or runtime source opt-in'
 $sourceRefused=$true
 foreach($sourceOperation in @('source.targets','source.read','source.preview','source.apply','source.rollback','source.journal')){
  try {
   $sourceCall=@{operation=$sourceOperation}|ConvertTo-Json -Compress
   $sessionType.GetMethod('DispatchAsync',$flags).Invoke($renderSession,[object[]]@([string]$sourceCall,[Threading.CancellationToken]::None))|Out-Null
   $sourceRefused=$false
  } catch {
   $taskSourceError=$_.Exception
   while($taskSourceError.InnerException){$taskSourceError=$taskSourceError.InnerException}
   if($taskSourceError -isnot [InvalidOperationException] -or $taskSourceError.Message -cne 'Source operations are unavailable in this release.'){$sourceRefused=$false}
  }
 }
 Check $sourceRefused 'all source operations are refused before any provider or approval can run'
 $context=@{sessionId=$sessionId.ToString('D');idePid=[int]$PID;ideStartedUtc=$started.ToString('o');solutionFile='C:\Synthetic\Build.sln';projectFile='C:\Synthetic\Build.plcproj';contextEpoch='fixture'}
 function Build-Response([Guid]$build,[Guid]$request,[string]$status,[bool]$hasResult){
  $reply=@{protocolVersion=1;sessionId=$sessionId.ToString('D');operationId=$request.ToString('D');status=$status;provenance=@{context=$context;buildOperationId=$build.ToString('D')}}
  if($hasResult){$reply.result=@{buildOperationId=$build.ToString('D');cancellationRequested=$true};$reply.output=$null;$reply.diagnostics=@()}
  return $reply|ConvertTo-Json -Depth 8 -Compress
 }
 $buildId=[Guid]::NewGuid();$null=$guardType.GetMethod('TryBegin',$flags).Invoke($operationGuard,@($buildId,$null,$null))
 try{
  $request=[Guid]::NewGuid()
  $observing=Invoke-Private 'RenderEngineeringResponse' @($renderSession,$buildId,$request,([string](Build-Response $buildId $request 'unknown' $true)))
  Check ($observing -and $guardType.GetProperty('HasUnresolved',$flags).GetValue($operationGuard,$null)) 'cancellation acknowledgement retains the guard and continues bounded build observation'
  $request=[Guid]::NewGuid()
  $observing=Invoke-Private 'RenderEngineeringResponse' @($renderSession,$buildId,$request,([string](Build-Response $buildId $request 'succeeded' $true)))
  Check (!$observing -and !$guardType.GetProperty('HasUnresolved',$flags).GetValue($operationGuard,$null)) 'later correlated completion reconciles a cancellation request'
  foreach($case in @(@{status='conflict';hasResult=$false},@{status='refused';hasResult=$true})){
   $null=$guardType.GetMethod('TryBegin',$flags).Invoke($operationGuard,@($buildId,$null,$null))
   $null=Invoke-Private 'RenderEngineeringResponse' @($renderSession,$buildId,$buildId,([string](Build-Response $buildId $buildId $case.status $case.hasResult)))
   Check (!$guardType.GetProperty('HasUnresolved',$flags).GetValue($operationGuard,$null)) ('validated pre-submission '+$case.status+' does not leave an unresolved build')
  }
  $null=$guardType.GetMethod('TryBegin',$flags).Invoke($operationGuard,@($buildId,$null,$null))
  $request=[Guid]::NewGuid()
  $null=Invoke-Private 'RenderEngineeringResponse' @($renderSession,$buildId,$request,([string](Build-Response $buildId $request 'conflict' $false)))
  Check ($guardType.GetProperty('HasUnresolved',$flags).GetValue($operationGuard,$null)) 'a later observation conflict cannot clear a submitted build'
 }finally{$guardType.GetMethod('Reconcile',$flags).Invoke($operationGuard,@($buildId))|Out-Null}
 $capabilityId=[Guid]::NewGuid()
 $capability=@{protocolVersion=1;sessionId=$sessionId.ToString('D');operationId=$capabilityId.ToString('D');status='succeeded';result=@{contextValidated=$true;capabilities=@{plcBuild='supported'};buildScope='plcProject';targetProjectFile='C:\Synthetic\Build.plcproj';configuration='Release';platform='TwinCAT RT (x64)'}}
 $capabilityMethod=$control.GetType().GetMethod('EngineeringSupportsPlcOnlyBuild',[Reflection.BindingFlags]'Static,NonPublic')
 $capabilityArgs=[object[]]@([string]($capability|ConvertTo-Json -Depth 8 -Compress),$binding,$capabilityId,$null,$null)
 Check ($capabilityMethod.Invoke($null,$capabilityArgs) -and $capabilityArgs[3] -ceq 'Release' -and $capabilityArgs[4] -ceq 'TwinCAT RT (x64)') 'fresh model capability results supply the exact current build configuration and platform'
 $capability.result.buildScope='twinCatProject'
 $capabilityArgs=[object[]]@([string]($capability|ConvertTo-Json -Depth 8 -Compress),$binding,$capabilityId,$null,$null)
 Check (!$capabilityMethod.Invoke($null,$capabilityArgs)) 'a broader TwinCAT build scope cannot enable PLC approval'
 $capability.result.buildScope='plcProject';$capability.result.configuration=$null
 $capabilityArgs=[object[]]@([string]($capability|ConvertTo-Json -Depth 8 -Compress),$binding,$capabilityId,$null,$null)
 Check (!$capabilityMethod.Invoke($null,$capabilityArgs)) 'missing configuration cannot enable PLC approval'
 $reasonMethod=$control.GetType().GetMethod('EngineeringBuildUnavailableReason',[Reflection.BindingFlags]'Static,NonPublic')
 $capability.result.capabilities.plcBuild='unsupported'
 $capability.result.buildUnavailableReason='association_interop_unavailable'
 function Read-BuildReason { return $reasonMethod.Invoke($null,@([string]($capability|ConvertTo-Json -Depth 8 -Compress),$binding,$capabilityId)) }
 Check ((Read-BuildReason) -ceq 'association_interop_unavailable') 'current unsupported PLC preflight retains its specific reason'
 $capability.result.buildUnavailableReason='association_interop_missing_tcatsysmanagerlib_itcsysmanager'
 Check ((Read-BuildReason) -ceq $capability.result.buildUnavailableReason) 'per-interface interop diagnosis survives without paths or exception text'
 Put '_engineeringPlcBuildVerified' $false
 Put '_engineeringUncertain' $false
 Put '_engineeringBusy' $false
 Put '_sourceBusy' $false
 (Field '_engineeringBuildButton').IsEnabled=$false
 Invoke-Private 'SetEngineeringCapabilityStatus' @([string]($capability|ConvertTo-Json -Depth 8 -Compress),$binding,$capabilityId)|Out-Null
 Check ((Field '_engineeringStatus').Text.Contains($capability.result.buildUnavailableReason) -and !(Field '_engineeringBuildButton').IsEnabled) 'native build readiness shows the actual reason without enabling a build'
 $reasonGuardId=[Guid]::NewGuid()
 Check ($guardType.GetMethod('TryBegin',$flags).Invoke($operationGuard,@($reasonGuardId,$null,$null))) 'synthetic unresolved operation reserves the guard before a readiness refresh'
 try {
  Invoke-Private 'SetEngineeringCapabilityStatus' @([string]($capability|ConvertTo-Json -Depth 8 -Compress),$binding,$capabilityId)|Out-Null
  Check (!(Field '_engineeringStatus').Text.Contains($capability.result.buildUnavailableReason) -and $guardType.GetProperty('HasUnresolved',$flags).GetValue($operationGuard,$null)) 'an unavailable reason cannot replace unresolved-operation status or clear its guard'
 }finally{$guardType.GetMethod('Reconcile',$flags).Invoke($operationGuard,@($reasonGuardId))|Out-Null}
 (Field '_engineeringStatus').Text='synthetic-running-operation';Put '_engineeringBusy' $true
 Invoke-Private 'SetEngineeringCapabilityStatus' @([string]($capability|ConvertTo-Json -Depth 8 -Compress),$binding,$capabilityId)|Out-Null
 Check ((Field '_engineeringStatus').Text -ceq 'synthetic-running-operation') 'a describe response cannot replace a running-operation status'
 Put '_engineeringBusy' $false
 $originalSession=$capability.sessionId;$capability.sessionId=[Guid]::NewGuid().ToString('D')
 Check ($null -eq (Read-BuildReason)) 'another session cannot supply the displayed build reason'
 $capability.sessionId=$originalSession;$capability.operationId=[Guid]::NewGuid().ToString('D')
 Check ($null -eq (Read-BuildReason)) 'a stale describe operation cannot supply the displayed build reason'
 $capability.operationId=$capabilityId.ToString('D');$capability.result.contextValidated=$false
 Check ($null -eq (Read-BuildReason)) 'unvalidated context cannot supply a displayed build reason'
 $capability.result.contextValidated=$true;$capability.result.targetProjectFile='C:\Synthetic\Other.plcproj'
 Check ($null -eq (Read-BuildReason)) 'another project cannot supply a displayed build reason'
 $capability.result.targetProjectFile='C:\Synthetic\Build.plcproj';$capability.result.buildScope='twinCatProject'
 Check ($null -eq (Read-BuildReason)) 'broader build scope cannot supply a PLC preflight reason'
 $capability.result.buildScope='plcProject'
 foreach($invalidReason in @('',('a'*97),"bad`nmessage",'<b>loader</b>','C:\Private\loader.dll')){
  $capability.result.buildUnavailableReason=$invalidReason
  Check ($null -eq (Read-BuildReason)) 'non-code or oversized preflight detail is not displayed'
 }
 $capability.result.buildUnavailableReason='association_interop_unavailable';$capability.result.capabilities.plcBuild='supported'
 Check ($null -eq (Read-BuildReason)) 'a supported response cannot carry an unavailable reason into the UI'
 Check ($null -eq $reasonMethod.Invoke($null,@('{invalid',$binding,$capabilityId))) 'malformed preflight evidence has no displayed reason'

 function Poll-ChatHealth {
  Invoke-Private 'CheckChatHealth' @($null,[EventArgs]::Empty)
  $deadline=[DateTime]::UtcNow.AddSeconds(10)
  while((Field '_checkingChatHealth') -and [DateTime]::UtcNow -lt $deadline){$null=Await ([Threading.Tasks.Task]::Delay(10))}
  if(Field '_checkingChatHealth'){throw 'Health probe did not complete'}
 }
 $healthTimer=Field '_chatHealth';$reconnectTimer=Field '_chatReconnect'
 $healthTimer.Interval=[TimeSpan]::FromMinutes(1)
 $healthTimer.Start()
 # Port 80 is rejected by the readiness probe before any network request.
 Put '_origin' ([Uri]'http://127.0.0.1:80/')
 foreach($failure in 1..2){
  Poll-ChatHealth
  Check ((Field '_chatHealthFailures') -eq $failure -and $connection.PageLoaded -and (Field '_chatPresented') -and $browser.Visibility -eq 'Visible' -and $healthTimer.IsEnabled -and !$reconnectTimer.IsEnabled) "health failure $failure keeps the presented chat alive"
 }
 Put '_origin' $fixtureUri
 Poll-ChatHealth
 Check ((Field '_chatHealthFailures') -eq 0 -and $connection.PageLoaded -and !$reconnectTimer.IsEnabled) 'a successful health probe clears the consecutive failure count'
 Put '_origin' ([Uri]'http://127.0.0.1:80/')
 Poll-ChatHealth;Poll-ChatHealth
 Check ((Field '_chatHealthFailures') -eq 2 -and $connection.PageLoaded) 'a successful probe separates failure streaks'
 Poll-ChatHealth
 Check ((Field '_chatHealthFailures') -eq 3 -and $connection.Phase -eq 'failed' -and $browser.Visibility -eq 'Collapsed' -and !$healthTimer.IsEnabled -and $reconnectTimer.IsEnabled) 'three consecutive failures collapse chat and schedule reconnect'
 $reconnectTimer.Stop()
 $null=$connection.Begin();$connection.Navigating([UInt64]2);$connection.Completed([UInt64]2,$true,200,$null)
 Put '_origin' $fixtureUri
 Put '_chatSession' ([Activator]::CreateInstance($assembly.GetType('TwinCatAssistant.Native.NativeChatSession')))
 $healthTimer.Start()
 Poll-ChatHealth
 Check ((Field '_chatHealthFailures') -eq 0 -and $connection.Phase -eq 'failed' -and !$healthTimer.IsEnabled -and $reconnectTimer.IsEnabled) 'a dead owned session immediately schedules reconnect even when the port is healthy'
 $reconnectTimer.Stop()
 [pscustomobject]@{passed=$checks.Count;checks=@($checks);hostSha256=(Get-FileHash -LiteralPath $HostAssembly -Algorithm SHA256).Hash.ToLowerInvariant();embeddedChatSha256=$bundleSha256;installedIdeAcceptance=$false}|ConvertTo-Json -Depth 4|Set-Content -LiteralPath (Join-Path $OutputDirectory 'result.json') -Encoding UTF8
}finally{if($control){$control.Dispose()};if($window){$window.Close()};[AppDomain]::CurrentDomain.remove_AssemblyResolve($resolver)}
