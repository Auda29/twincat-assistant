using System;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.IO;
using System.Threading.Tasks;

namespace TwinCatAssistant.Native
{
    // Failed reads do not consume the same revision forever. Successful
    // staging still respects removal by the operator until the context changes.
    public sealed class AutoAttachmentAttempts
    {
        private string _key;
        private int _attempts;
        private bool _confirmed;
        private DateTime _retryAfter;
        public bool CanAttempt(string key, DateTime now) { return key != null && (key != _key || (!_confirmed && _attempts < 3 && now >= _retryAfter)); }
        public void Begin(string key, DateTime now)
        {
            if (key != _key) { Reset(); _key = key; }
            _attempts++;
            _retryAfter = now.AddSeconds(1);
        }
        public void Confirm(string key) { if (key == _key) _confirmed = true; }
        public bool Exhausted(string key) { return key == _key && !_confirmed && _attempts >= 3; }
        public void Reset() { _key = null; _attempts = 0; _confirmed = false; _retryAfter = DateTime.MinValue; }
    }

    public sealed class ChatProviderChoice
    {
        public string id { get; set; }
        public string name { get; set; }
    }
    public sealed class ChatTheme
    {
        public bool dark { get; set; }
        public string background { get; set; }
        public string foreground { get; set; }
        public string muted { get; set; }
        public string border { get; set; }
        public string surface { get; set; }
        public string primary { get; set; }
        public string primaryForeground { get; set; }
        public string error { get; set; }
        public string warning { get; set; }
        public string success { get; set; }
    }
    public sealed class ChatSessionEntry
    {
        public string id { get; set; }
        public double updated { get; set; }
        public string directory { get; set; }
        public string title { get; set; }
        public bool archived { get; set; }
        public bool busy { get; set; }
    }
    public sealed class ChatHistoryResult
    {
        public string id { get; set; }
        public string phase { get; set; }
        public ChatSessionEntry[] items { get; set; }
    }
    public sealed class ChatMcpStatus
    {
        public string name { get; set; }
        public string status { get; set; }
    }
    public sealed class ChatMcpObservation
    {
        public string directory { get; set; }
        public bool observed { get; set; }
        public bool stale { get; set; }
    }
    // A TwinCAT chip currently staged in the composer (reference ID and revision).
    public sealed class ChatAttachment
    {
        public string id { get; set; }
        public string title { get; set; }
        public string revision { get; set; }
        public string reference { get; set; }
        public string mode { get; set; }
    }

    public sealed class ChatSelection
    {
        public ChatProfileRequest profileRequest { get; set; }
        public int version;
        public bool ready;
        public bool presentationReady;
        public bool canExport;
        public bool canAttachFile;
        public bool canManage;
        public bool authenticated;
        public bool? authenticationKnown;
        public string language;
        public string sessionId;
        public string directory;
        public string documentId;
        public string activeEngineeringProfile;
        public long epoch;
        public bool creating;
        public bool manualAttachmentPending;
        public string attachedObject;
        public string attachedRevision;
        public ChatAttachment[] attachments;
        public ChatAttachment[] submittedAttachments;
        public string attachmentState;
        public string submittedObject;
        public string submittedRevision;
        public string model;
        public ChatProviderChoice[] providers;
        public string[] allowedProviders;
        public ChatTheme theme;
        public ChatMcpStatus[] mcp;
        public ChatMcpObservation mcpObservation;
        public bool IsSelected { get { return version == 1 && ready && authenticated && ValidSession(sessionId) && Guid.TryParse(documentId, out _) && epoch >= 0; } }
        public static bool ValidSession(string value) { return value != null && Regex.IsMatch(value, @"\A[a-zA-Z0-9_:-]{1,160}\z"); }
    }

    public sealed class ChatProfileRequest
    {
        public long id { get; set; }
        public string profile { get; set; }

        internal bool Matches(ChatSelection selected, ChatSelection fresh)
        {
            return id > 0 && selected?.IsSelected == true && fresh?.IsSelected == true
                && fresh.sessionId == selected.sessionId && fresh.documentId == selected.documentId
                && fresh.epoch == selected.epoch && fresh.directory == selected.directory
                && fresh.profileRequest?.id == id && fresh.profileRequest.profile == profile;
        }
    }

    internal sealed class SettledChatProfileRequest
    {
        private readonly long _generation, _epoch, _id;
        private readonly string _documentId;

        internal SettledChatProfileRequest(ChatSelection selection, long generation)
        {
            _generation = generation;
            _documentId = selection.documentId;
            _epoch = selection.epoch;
            _id = selection.profileRequest.id;
        }

        // A settled request only needs acknowledgement, even if that attempt also fails.
        internal async Task<bool> TryRetryAcknowledgementAsync(ChatSelection selection, long generation,
            Func<ChatSelection, Task> acknowledge)
        {
            if (generation != _generation || selection.documentId != _documentId
                || selection.epoch != _epoch || selection.profileRequest?.id != _id) return false;
            await acknowledge(selection);
            return true;
        }
    }

    public sealed class ChatContextBinding
    {
        public int Version { get; set; } = 1;
        public string Origin { get; set; }
        public string SessionId { get; set; }
        public string IdeInstanceId { get; set; }
        public int IdeProcessId { get; set; }
        public string SolutionFile { get; set; }
        public string ProjectFile { get; set; }
        public string StateRoot { get; set; }
        public bool IsGeneral { get; set; }

        public bool SameProject(ActiveEditorIdentity identity)
        {
            return SameProjectContext(identity?.ProjectIdentity);
        }
        public bool SameProjectContext(NativeProjectIdentity identity)
        {
            return Version == 1 && !IsGeneral && identity != null
                && string.Equals(SolutionFile, identity.SolutionFile, StringComparison.OrdinalIgnoreCase)
                && string.Equals(ProjectFile, identity.ProjectFile, StringComparison.OrdinalIgnoreCase);
        }
        public bool MatchesGeneral(string instanceId, int processId, string origin, string sessionId)
        {
            return IsGeneral && Version == 1 && IdeInstanceId == instanceId && IdeProcessId == processId
                && Origin == origin && SessionId == sessionId && ChatSelection.ValidSession(sessionId);
        }
        public static ChatContextBinding CreateGeneral(string instanceId, int processId, string origin, string sessionId)
        {
            ValidateSession(processId, instanceId, origin, sessionId);
            return new ChatContextBinding { IsGeneral = true, Origin = origin, SessionId = sessionId,
                IdeInstanceId = instanceId, IdeProcessId = processId };
        }
        public bool Matches(ActiveEditorIdentity identity, string instanceId, string origin, string sessionId)
        {
            return MatchesProject(identity?.ProjectIdentity, instanceId, origin, sessionId);
        }
        public bool MatchesProject(NativeProjectIdentity identity, string instanceId, string origin, string sessionId)
        {
            return SameProjectContext(identity) && IdeProcessId == identity.IdeProcessId
                && IdeInstanceId == instanceId && Origin == origin && SessionId == sessionId && ChatSelection.ValidSession(sessionId);
        }
        public static ChatContextBinding Create(ActiveEditorIdentity identity, string instanceId, string origin, string sessionId)
        {
            return CreateProject(identity?.ProjectIdentity, instanceId, origin, sessionId);
        }
        public static ChatContextBinding CreateProject(NativeProjectIdentity identity, string instanceId, string origin, string sessionId)
        {
            if (identity == null) throw new InvalidOperationException("An exact project identity is required.");
            ValidateSession(identity.IdeProcessId, instanceId, origin, sessionId);
            return new ChatContextBinding { Origin = origin, SessionId = sessionId, IdeInstanceId = instanceId,
                IdeProcessId = identity.IdeProcessId, SolutionFile = identity.SolutionFile, ProjectFile = identity.ProjectFile };
        }
        private static void ValidateSession(int processId, string instanceId, string origin, string sessionId)
        {
            if (processId <= 0 || string.IsNullOrEmpty(instanceId) || !ChatSelection.ValidSession(sessionId)
                || !Uri.TryCreate(origin, UriKind.Absolute, out var uri) || uri.Scheme != "http" || uri.Host != "127.0.0.1"
                || uri.AbsolutePath != "/" || uri.Query != "" || uri.Fragment != "" || uri.UserInfo != "")
                throw new InvalidOperationException("An exact project, IDE and local chat session are required.");
        }
    }

    public sealed class ChatContextAttachment
    {
        public string Text { get; set; }
        public bool IsSavedReference { get; set; }
    }

    public static class ChatContextPolicy
    {
        public const int DirectAttachmentLimit = 16000;
        public static string ProjectSelectionKey(string stateRoot, NativeProjectIdentity project)
        {
            if (string.IsNullOrWhiteSpace(stateRoot) || project == null) throw new ArgumentException("Exact profile and project required.");
            Func<string, string> normalize = value => value.Replace('\\', '/').TrimEnd('/').ToLowerInvariant();
            return Hash(normalize(Path.GetFullPath(stateRoot)) + "\0" + normalize(project.SolutionFile) + "\0" + normalize(project.ProjectFile));
        }
        public static string Hash(string text)
        {
            using (var algorithm = SHA256.Create())
                return BitConverter.ToString(algorithm.ComputeHash(Encoding.UTF8.GetBytes(text))).Replace("-", "").ToLowerInvariant();
        }
        public static string Revision(ActiveEditorSnapshot snapshot)
        {
            if (snapshot?.Identity == null) return null;
            var identity = snapshot.Identity;
            return Hash(identity.IdeProcessId + "\0" + identity.SolutionFile + "\0" + identity.ProjectFile + "\0"
                + identity.DocumentMoniker + "\0" + identity.TreePath + "\0" + snapshot.Declaration + "\0" + snapshot.Implementation
                + "\0" + snapshot.Dirty?.State + "\0" + snapshot.SourceKind + "\0" + snapshot.ContextGeneration);
        }
        public static string AttachmentText(ActiveEditorSnapshot snapshot)
        {
            return CreateAttachment(snapshot).Text;
        }
        public static ChatContextAttachment CreateAttachment(ActiveEditorSnapshot snapshot)
        {
            if (snapshot?.Identity == null) throw new InvalidOperationException("No active POU available.");
            var result = "TwinCAT context snapshot\nObject: " + snapshot.ObjectName
                + "\nObject kind: " + (snapshot.ObjectKind ?? "POU") + "\nOwning POU: " + (snapshot.OwnerName ?? snapshot.ObjectName)
                + "\nMember: " + (string.IsNullOrEmpty(snapshot.MemberPath) ? "POU body" : snapshot.MemberPath)
                + "\nIDE PID: " + snapshot.Identity.IdeProcessId + "\nSolution: " + snapshot.Identity.SolutionFile
                + "\nPLC project: " + snapshot.Identity.ProjectFile + "\nTree path: " + snapshot.Identity.TreePath
                + "\nSource: " + snapshot.SourceKind + "\nChanges: " + (snapshot.Dirty?.State ?? "unknown")
                + "\nUnsaved editor text is not verified. This snapshot is read-only and may be outdated."
                + "\nRevision: " + Revision(snapshot) + "\n\nDeclaration:\n" + snapshot.Declaration
                + "\n\nStructured Text implementation:\n" + snapshot.Implementation;
            if (result.Length <= DirectAttachmentLimit)
                return new ChatContextAttachment { Text = result };

            // Keep the exact identity, never a truncated source body. The saved
            // object must be resolved within the already bound project by MCP.
            var reference = "TwinCAT saved-object reference (no source code attached)"
                + "\nObject: " + snapshot.ObjectName
                + "\nObject kind: " + (snapshot.ObjectKind ?? "POU")
                + "\nOwning POU: " + (snapshot.OwnerName ?? snapshot.ObjectName)
                + "\nMember: " + (string.IsNullOrEmpty(snapshot.MemberPath) ? "POU body" : snapshot.MemberPath)
                + "\nSolution: " + snapshot.Identity.SolutionFile
                + "\nPLC project: " + snapshot.Identity.ProjectFile
                + "\nDocument moniker: " + snapshot.Identity.DocumentMoniker
                + "\nTree path: " + snapshot.Identity.TreePath
                + "\nEditor changes: " + (snapshot.Dirty?.State ?? "unknown")
                + "\nThe direct snapshot exceeded the attachment limit. No declaration or implementation is included."
                + "\nRead the saved object through the engineering MCP in this bound PLC project."
                + " Resolve the exact object using engineering_plc_list_pous and match its project, sourceFile, owning POU and member."
                + " Then call engineering_plc_read_pou with the returned object ID; verify the returned identity before using its source."
                + " Do not substitute a same-named object from another file, project or member."
                + " If the tools are unavailable or no exact saved object exists, report that it could not be read; do not guess its contents."
                + "\nThis reference reads disk state at tool-call time, not a frozen snapshot or live IDE buffer."
                + " Unsaved editor changes are not included. Do not save or edit the project."
                + " Cite the saved object actually returned by the tool and distinguish it from editor state.";
            if (reference.Length > DirectAttachmentLimit)
                throw new InvalidOperationException("Die Baustein-Referenz überschreitet das Anhanglimit. Es wurde kein Quelltext angehängt.");
            return new ChatContextAttachment { Text = reference, IsSavedReference = true };
        }
        // Automatic attachment always uses this chip ID. The composer then
        // replaces the chip in place when another POU becomes active.
        public const string ActiveReferenceId = "Aktiver Baustein";

        public static string ReferenceId(ActiveEditorSnapshot snapshot)
        {
            var name = snapshot.ObjectName ?? "POU";
            var project = Path.GetFileNameWithoutExtension(snapshot.Identity.ProjectFile);
            // This is only the composer's display/deduplication key. Native
            // authorization always uses full identity and the full revision.
            return name.Substring(0, Math.Min(name.Length, 24)) + "@" + project.Substring(0, Math.Min(project.Length, 24))
                + "#" + Hash(snapshot.Identity.DocumentMoniker + "\0" + snapshot.Identity.TreePath).Substring(0, 16);
        }
        // Connecting a provider in OpenChamber is the operator's consent. Enable
        // exactly one connected provider when none of them is enabled yet,
        // preferring the provider of the model already chosen in the composer.
        public static string ProviderToEnable(ChatSelection selection)
        {
            var connected = new System.Collections.Generic.List<string>();
            foreach (var choice in selection?.providers ?? new ChatProviderChoice[0])
                if (choice?.id != null && Regex.IsMatch(choice.id, @"\A[a-zA-Z0-9_-]{1,80}\z") && !connected.Contains(choice.id)) connected.Add(choice.id);
            if (connected.Count == 0) return null;
            foreach (var allowed in selection.allowedProviders ?? new string[0])
                if (connected.Contains(allowed)) return null;
            var slash = selection.model?.IndexOf('/') ?? -1;
            var modelProvider = slash > 0 ? selection.model.Substring(0, slash) : null;
            return modelProvider != null && connected.Contains(modelProvider) ? modelProvider : connected[0];
        }
        public static bool IsPromptRequest(string method, Uri uri, out string sessionId)
        {
            sessionId = null;
            if (method != "POST" || uri == null) return false;
            var match = Regex.Match(Uri.UnescapeDataString(uri.AbsolutePath), @"\A/api/session/([a-zA-Z0-9_:-]+)/(message|prompt|prompt_async|command|shell)/?\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            if (!match.Success) return false;
            sessionId = match.Groups[1].Value;
            return true;
        }
        public static bool BlocksMutatingFeature(string method, Uri uri)
        {
            if (uri == null || method == "GET" || method == "HEAD" || method == "OPTIONS") return false;
            var path = Uri.UnescapeDataString(uri.AbsolutePath).ToLowerInvariant();
            foreach (var prefix in new[] { "/api/fs", "/api/git", "/api/source-control", "/api/terminal", "/api/shell", "/api/dev-servers" })
                if (path == prefix || path.StartsWith(prefix + "/", StringComparison.Ordinal)) return true;
            return Regex.IsMatch(path, @"\A/api/session/[^/]+/shell/?\z")
                || path.StartsWith("/api/opencode/upgrade", StringComparison.Ordinal)
                || path.StartsWith("/api/opencode/install", StringComparison.Ordinal)
                || path.StartsWith("/api/openchamber/update", StringComparison.Ordinal);
        }
    }
}
