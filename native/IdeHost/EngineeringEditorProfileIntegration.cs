using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using Microsoft.VisualStudio.Shell;
using Task = System.Threading.Tasks.Task;

namespace TwinCatAssistant.Native
{
    public sealed partial class AssistantControl
    {
        private const int EditorActivationResumeMilliseconds = 1000;
        // Automation Interface writes can suspend both the project and the WebView
        // until the editor settles and the same chat receives permission again.
        private const int PostMutationResumeMilliseconds = 1500;
        private EngineeringHostTransport _editorTransport;
        private bool _engineeringEditorEnabled, _engineeringEditorChanging;
        private string _editorChat, _editorWorkspace;
        private string _activeEngineeringProfile;
        private DebugGrant _debugGrant;
        private Guid _editorBinding;
        private long _editorGeneration, _editorSelectionEpoch, _editorDocumentGeneration;
        private string _editorDocument;
        private NativeChatSession _editorOwner;
        private string _editorOwnerProfile;
        private Task _editorRevocation = Task.CompletedTask;
        private bool _editorToggleRequested;
        private DateTime _analysisRetryUtc;
        private SettledChatProfileRequest _settledProfileRequest;
        internal event Action EngineeringEditorModeChanged;
        internal bool EngineeringEditorProfileEnabled { get { return _engineeringEditorEnabled; } }
        internal string EngineeringProfileCaption => _activeEngineeringProfile == "debug" ? "DebugCaption"
            : _activeEngineeringProfile == "editor" ? "EditorCaption" : "ReadOnlyCaption";
        private bool EngineeringEditorSuspended => _engineeringProjectSuspended || _engineeringWebViewSuspended;

        private bool EditorProfileIsCurrent()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            return !_disposed && _engineeringEditorEnabled && !EngineeringEditorSuspended
                && _editorTransport != null && _engineering?.Binding != null
                && _engineering.Binding.SessionId == _editorBinding && _chatSession?.IsRunning == true
                && CanPromptCurrentChat() && _chatBinding?.IsGeneral == false
                && _chatBinding.SameProjectContext(_engineeringProject)
                && EditorSelectionMatches(_chatSelection) && _projectWorkspace == _editorWorkspace;
        }

        private bool EditorSelectionMatches(ChatSelection selection)
        {
            return selection?.IsSelected == true && selection.sessionId == _editorChat
                && selection.documentId == _editorDocument && selection.epoch == _editorSelectionEpoch
                && _chatDocumentGeneration == _editorDocumentGeneration;
        }

        private async Task<bool> WaitForTransientProjectResumeAsync(EngineeringProviderSession session, EngineeringBinding binding,
            CancellationToken cancellation, int milliseconds, long generation)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            bool SameContext() => !_disposed && !cancellation.IsCancellationRequested && session != null && session == _engineering
                && binding != null && binding.Same(session.Binding) && generation == _editorGeneration;
            if (!SameContext()) return false;
            if (!EngineeringEditorSuspended) return true;
            var elapsed = Stopwatch.StartNew();
            while (SameContext() && EngineeringEditorSuspended)
            {
                var remaining = milliseconds - (int)elapsed.ElapsedMilliseconds;
                if (remaining <= 0) return false;
                try { await Task.Delay(Math.Min(50, remaining), cancellation); }
                catch (OperationCanceledException) { return false; }
            }
            return SameContext() && elapsed.ElapsedMilliseconds <= milliseconds;
        }

        private Task<bool> VerifyEngineeringEditorViewAsync(long generation, CancellationToken cancellation, bool waitForResume = false)
            => VerifyEngineeringEditorViewWithWaitAsync(generation, cancellation, waitForResume ? 500 : 0);

        private async Task<bool> VerifyEngineeringEditorViewWithWaitAsync(long generation, CancellationToken cancellation, int suspendWait)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync(cancellation);
            var session = _engineering;
            var binding = session?.Binding;
            var waitForResume = suspendWait > 0;
            const int totalTimeoutMilliseconds = 3000;
            var totalElapsed = Stopwatch.StartNew();
            var timeout = Task.Delay(TimeSpan.FromMilliseconds(totalTimeoutMilliseconds), cancellation);
            while (!timeout.IsCompleted)
            {
                var remainingTotal = totalTimeoutMilliseconds - (int)totalElapsed.ElapsedMilliseconds;
                if (remainingTotal <= 0) return false;
                var waitBudget = Math.Min(Math.Max(0, suspendWait), remainingTotal);
                var elapsed = Stopwatch.StartNew();
                if (!await WaitForTransientProjectResumeAsync(session, binding, cancellation, waitBudget, generation)
                    || timeout.IsCompleted || !EditorProfileIsCurrent()) return false;
                suspendWait = Math.Max(0, suspendWait - (int)elapsed.ElapsedMilliseconds);
                var permissionGeneration = _engineeringPermissionGeneration;
                var pending = ReadChatSelectionAsync();
                var selection = await Task.WhenAny(pending, timeout) == pending ? await pending : null;
                if (selection == null || cancellation.IsCancellationRequested || generation != _editorGeneration) return false;
                if (permissionGeneration != _engineeringPermissionGeneration)
                {
                    // A read that straddled suspension cannot verify the resumed view.
                    if (!waitForResume) return false;
                    continue;
                }
                if (!EditorProfileIsCurrent()) return false;
                if (EditorSelectionMatches(selection)
                    && selection.activeEngineeringProfile == EngineeringProfileOperations.ChatProfile(_activeEngineeringProfile)) return true;
                RevokeEngineeringEditor();
                return false;
            }
            return false;
        }

        private async Task ConsumeChatProfileRequestAsync(ChatSelection selection, long documentGeneration)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            var request = selection?.profileRequest;
            if (selection?.IsSelected != true || request == null || _editorToggleRequested || _engineeringEditorChanging) return;
            _editorToggleRequested = true;
            try
            {
                var fresh = await ReadChatSelectionAsync(includeProfileRequest: true);
                if (_disposed || documentGeneration != _chatDocumentGeneration || !request.Matches(selection, fresh)) return;
                if (_settledProfileRequest != null && await _settledProfileRequest.TryRetryAcknowledgementAsync(
                    fresh, documentGeneration, settled => FinishChatProfileRequestAsync(settled))) return;
                _settledProfileRequest = null;
                var handled = false;
                try
                {
                    if (_engineeringEditorEnabled) RevokeEngineeringEditor();
                    await _editorRevocation;
                    if (documentGeneration != _chatDocumentGeneration
                        || !request.Matches(selection, await ReadChatSelectionAsync(includeProfileRequest: true))) return;
                    handled = true;
                    var profile = request.profile == "twincat-readonly" ? "analysis"
                        : request.profile == "twincat-editor" ? "editor"
                        : request.profile == "twincat-debug" ? "debug" : null;
                    if (profile != null) await EnableEngineeringEditorCoreAsync(profile, selection);
                }
                finally
                {
                    // The success path publishes the grant and acknowledges in
                    // one script. Retry a failed acknowledgement without repeating consent.
                    if (handled && documentGeneration == _chatDocumentGeneration)
                    {
                        _settledProfileRequest = new SettledChatProfileRequest(selection, documentGeneration);
                        await FinishChatProfileRequestAsync(selection);
                    }
                }
            }
            catch { } // A navigation or WebView failure leaves an unread request retryable until expiry.
            finally { _editorToggleRequested = false; }
        }

        private async Task EnsureEngineeringAnalysisAsync(ChatSelection selection)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            if (_disposed || _editorToggleRequested || _engineeringEditorChanging || _engineeringEditorEnabled
                || selection?.IsSelected != true || selection.profileRequest != null
                || selection.activeEngineeringProfile != "twincat-readonly"
                || _chatBinding?.IsGeneral != false || !CanPromptCurrentChat()
                || _engineering?.Binding == null || EngineeringEditorSuspended
                || DateTime.UtcNow < _analysisRetryUtc) return;
            _editorToggleRequested = true;
            try
            {
                await _editorRevocation;
                await EnableEngineeringEditorCoreAsync("analysis", selection);
            }
            catch { } // A missing live session leaves saved-project tools available.
            finally { _editorToggleRequested = false; }
        }

        private static bool EngineeringSelectionMatches(ChatSelection expected, ChatSelection actual)
        {
            if (expected.profileRequest != null) return expected.profileRequest.Matches(expected, actual);
            return actual?.IsSelected == true && actual.sessionId == expected.sessionId && actual.epoch == expected.epoch
                && actual.documentId == expected.documentId && actual.directory == expected.directory
                && actual.profileRequest == null && actual.activeEngineeringProfile == "twincat-readonly";
        }

        private async Task EnableEngineeringEditorCoreAsync(string profile, ChatSelection expected)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            var session = _engineering;
            var binding = session?.Binding;
            var runtime = _chatSession;
            var analysis = profile == "analysis";
            if (_disposed || _chatSelection?.sessionId != expected.sessionId) return;
            var cancellation = _engineeringLifetime?.Token ?? CancellationToken.None;
            var startGeneration = _editorGeneration;
            var resumed = await WaitForTransientProjectResumeAsync(session, binding, cancellation, EditorActivationResumeMilliseconds, startGeneration);
            if (_disposed || session != _engineering || runtime != _chatSession || _chatSelection?.sessionId != expected.sessionId
                || _chatSelection.epoch != expected.epoch || _chatSelection.documentId != expected.documentId
                || startGeneration != _editorGeneration) return;
            var hasProjectChat = HasCurrentChatBinding()
                && (_engineeringProject == null || _chatBinding.SameProjectContext(_engineeringProject));
            if (!hasProjectChat || _engineeringProject == null || session?.Binding == null || runtime?.IsRunning != true
                || !resumed || string.IsNullOrEmpty(_projectWorkspace))
            {
                if (analysis) return;
                var awaitingProject = _engineeringProjectSuspended && _chatBinding?.SameProjectContext(_engineeringProject) == true;
                var key = profile != "debug" ? "EngineeringEditorUnavailable"
                    : hasProjectChat || awaitingProject ? "EngineeringDebugVerificationUnavailable" : "EngineeringDebugProjectRequired";
                SetEngineeringStatus(key);
                Notify(HostText.Get(key), "warning");
                return;
            }
            var chat = _chatSelection.sessionId;
            var workspace = _projectWorkspace;
            var selectedEpoch = _chatSelection.epoch;
            var selectedDocument = _chatSelection.documentId;
            var selectedDocumentGeneration = _chatDocumentGeneration;
            DebugGrant debug = null;
            if (profile == "debug")
            {
                var online = await ObserveDebugLoginAsync(session, cancellation);
                if (_disposed || session != _engineering || _chatSelection?.sessionId != chat
                    || _chatSelection.epoch != selectedEpoch || _chatSelection.documentId != selectedDocument) return;
                if (!expected.profileRequest.Matches(expected, await ReadChatSelectionAsync(includeProfileRequest: true))
                    || _disposed || session != _engineering || _engineeringLifetime == null) return;
                if (online.Login == null)
                {
                    Notify(HostText.Get(online.Notice), "warning");
                    return;
                }
                if (_chatPreferences.AutoDebug)
                    debug = CreateAutomaticDebugGrant(online.Login);
                if (debug == null)
                {
                    debug = ConfirmDebugGrant(online.Login);
                    if (debug == null) return;
                    if (!await WaitForTransientProjectResumeAsync(session, binding, cancellation, EditorActivationResumeMilliseconds, startGeneration)) return;
                    var confirmed = await ObserveDebugLoginAsync(session, cancellation);
                    if (!debug.Matches(confirmed.Login))
                    {
                        if (!_disposed && session == _engineering)
                            Notify(HostText.Get(confirmed.Notice ?? "EngineeringDebugTargetChanged"), "warning");
                        return;
                    }
                }
            }
            else if (!analysis && !ConfirmEngineeringConsent(HostText.Get("EngineeringEditorConsent"), HostText.Get("EngineeringEditorEnable"))) return;
            var afterConsent = await ReadChatSelectionAsync(includeProfileRequest: true);
            if (!await WaitForTransientProjectResumeAsync(session, binding, cancellation, EditorActivationResumeMilliseconds, startGeneration)
                || runtime != _chatSession || _chatSelection?.sessionId != chat
                || _chatDocumentGeneration != selectedDocumentGeneration || !EngineeringSelectionMatches(expected, afterConsent)
                || _projectWorkspace != workspace) return;
            _engineeringEditorChanging = true;
            var generation = ++_editorGeneration;
            _editorChat = chat; _editorWorkspace = workspace; _editorBinding = binding.SessionId; _editorOwner = runtime;
            // Revocation can run while the broker is still binding.
            _editorOwnerProfile = profile;
            _editorSelectionEpoch = selectedEpoch; _editorDocument = selectedDocument; _editorDocumentGeneration = selectedDocumentGeneration;
            var submitted = false;
            EngineeringHostTransport transport = null;
            try
            {
                var configuration = await GetChatConfigurationAsync();
                if (!await WaitForTransientProjectResumeAsync(session, binding, cancellation, EditorActivationResumeMilliseconds, generation)
                    || runtime != _chatSession || _chatSelection?.sessionId != chat || _projectWorkspace != workspace) return;
                transport = new EngineeringHostTransport(binding.SessionId, (request, ct) => DispatchEditorEngineeringAsync(session, profile, request, ct, generation));
                _editorTransport = transport;
                var id = Guid.NewGuid().ToString("D");
                var command = new { kind = "editor.bind", requestId = id, profile,
                    bootstrap = new { kind = "twincat-assistant-engineering-bootstrap", protocolVersion = 1,
                        pipeName = @"\\.\pipe\" + transport.PipeName, sessionId = binding.SessionId.ToString("D"), capability = transport.Capability,
                        expected = new { idePid = binding.IdePid, ideStartedUtc = binding.IdeStartedUtc.ToString("o"),
                            solutionFile = binding.SolutionFile, projectFile = binding.ProjectFile, contextEpoch = binding.ContextEpoch } },
                    workspace, sessionId = chat, entrypoint = Path.Combine(configuration.RepositoryRoot, "runtime", "mcp", "engineering", "packages", "mcp", "dist", "index.js") };
                submitted = true;
                if (!await runtime.EditorControlAsync(command, id, "editor-ready", CancellationToken.None)) throw new InvalidOperationException();
                var freshSelection = await ReadChatSelectionAsync(includeProfileRequest: true);
                if (!await WaitForTransientProjectResumeAsync(session, binding, cancellation, EditorActivationResumeMilliseconds, generation)
                    || !EditorSelectionMatches(freshSelection)
                    || !EngineeringSelectionMatches(expected, freshSelection)
                    || runtime != _chatSession || _chatSelection?.sessionId != chat
                    || _projectWorkspace != workspace) throw new InvalidOperationException();
                _editorTransport = transport; transport = null;
                _editorChat = chat; _editorWorkspace = workspace; _editorBinding = binding.SessionId;
                _activeEngineeringProfile = profile;
                _debugGrant = debug;
                _engineeringEditorEnabled = true;
                if (!EditorProfileIsCurrent() || (!analysis && !await FinishChatProfileRequestAsync(expected, EngineeringProfileOperations.ChatProfile(profile)))
                    || !await WaitForTransientProjectResumeAsync(session, binding, cancellation, EditorActivationResumeMilliseconds, generation)
                    || !EditorProfileIsCurrent()) throw new InvalidOperationException();
                EngineeringEditorModeChanged?.Invoke();
                if (analysis) { _analysisRetryUtc = DateTime.MinValue; return; }
                if (profile == "debug" && debug?.AllowAllSymbols == true)
                    _engineeringStatus.Text = HostText.Format("EngineeringDebugEnabledAuto", debug.Login.AmsNetId, debug.Port);
                else
                    SetEngineeringStatus(profile == "debug" ? "EngineeringDebugEnabled" : "EngineeringEditorEnabled");
            }
            catch
            {
                if (generation == _editorGeneration) RevokeEngineeringEditor();
                if (submitted) await _editorRevocation;
                if (analysis) _analysisRetryUtc = DateTime.UtcNow.AddSeconds(10);
                else if (!_disposed)
                {
                    SetEngineeringStatus(profile == "debug" ? "EngineeringDebugUnavailable" : "EngineeringEditorUnavailable");
                    if (profile == "debug" && session == _engineering && _chatSelection?.sessionId == chat)
                        Notify(HostText.Get("EngineeringDebugUnavailable"), "warning");
                }
            }
            finally
            {
                transport?.Dispose();
                if (!_engineeringEditorEnabled && _editorOwner == runtime) RevokeEngineeringEditor();
                _engineeringEditorChanging = false;
            }
        }

        private void RevokeEngineeringEditor()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            ++_editorGeneration;
            var wasActive = _engineeringEditorEnabled || _editorTransport != null || _editorOwner != null;
            var brokerMayBeBound = _editorTransport != null;
            var runtime = _editorOwner; _editorOwner = null;
            var profile = _editorOwnerProfile; _editorOwnerProfile = null;
            _engineeringEditorEnabled = false;
            _activeEngineeringProfile = null;
            _debugGrant = null;
            _editorTransport?.Dispose(); _editorTransport = null;
            var chat = _editorChat;
            var document = _editorDocument;
            _editorChat = _editorWorkspace = null; _editorBinding = Guid.Empty;
            if (wasActive)
            {
                if (brokerMayBeBound && runtime?.IsRunning == true)
                    _editorRevocation = EngineeringEditorRevocation.RevokeAsync(profile, runtime.EditorControlAsync,
                        () => runtime.EditorControlBroken, runtime.StopAsync);
                EngineeringEditorModeChanged?.Invoke();
                _ = PublishEngineeringEditorRevocationAsync(chat, document);
            }
        }
        private void CheckEngineeringEditorContext()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (!_engineeringEditorEnabled && !_engineeringEditorChanging) return;
            if (!EditorSelectionMatches(_chatSelection) || _projectWorkspace != _editorWorkspace
                || _engineering?.Binding == null || _engineering.Binding.SessionId != _editorBinding)
            { RevokeEngineeringEditor(); return; }
            if (EngineeringEditorSuspended) return;
            if (_engineeringEditorChanging && !_engineeringEditorEnabled) return;
            if (!EditorProfileIsCurrent()) RevokeEngineeringEditor();
        }
        private async Task<bool> FinishChatProfileRequestAsync(ChatSelection selection, string profile = null)
        {
            try
            {
                if (_disposed || _browser.CoreWebView2 == null || !Allowed(_browser.CoreWebView2.Source)) return false;
                var data = EngineeringProviderSession.Json().Serialize(new {
                    selection.sessionId, selection.documentId, selection.epoch, selection.profileRequest.id, profile
                });
                return await _browser.CoreWebView2.ExecuteScriptAsync("window.__twinCatChat?.finishProfileRequest(" + data + ") === true") == "true";
            }
            catch { return false; }
        }

        private async Task PublishEngineeringEditorRevocationAsync(string session, string document)
        {
            try
            {
                if (_disposed || _browser.CoreWebView2 == null || !Allowed(_browser.CoreWebView2.Source)) return;
                var json = EngineeringProviderSession.Json();
                var data = json.Serialize(new { sessionId = session, enabled = false });
                await _browser.CoreWebView2.ExecuteScriptAsync("if (window.__twinCatChat?.documentId === "
                    + json.Serialize(document) + ") window.__twinCatSource?.setEditorProfile(" + data + ")");
            }
            catch { }
        }
    }
}
