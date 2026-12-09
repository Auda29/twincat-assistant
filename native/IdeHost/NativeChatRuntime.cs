using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

namespace TwinCatAssistant.Native
{
    public sealed class NativeChatConfiguration
    {
        public string NodePath { get; set; }
        public string RepositoryRoot { get; set; }
        public string StateRoot { get; set; }
        public string DotNetRoot { get; set; }
        public string McpSettingsPath { get; set; }
        internal bool IsPackagedInstallation { get; private set; }
        public const string TestConfigurationVariable = "TWINCAT_ASSISTANT_TEST_CONFIG";
        public const string MaintenanceMarkerFileName = "assistant-test-maintenance.json";
        private static string LocalData { get { return Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData); } }
        public static string ConfigurationPath { get { return TestProfilePath() == null ? Path.Combine(LocalData, "TwinCatAssistant", "native-chat.json") : Environment.GetEnvironmentVariable(TestConfigurationVariable); } }
        public static string CredentialDirectory { get { return PrivateDirectory("native-chat"); } }
        public static string WebViewUserDataFolder { get { return Path.Combine(PrivateDirectory("WebView2"), Process.GetCurrentProcess().Id.ToString()); } }
        private static string PrivateDirectory(string name)
        {
            var profile = TestProfilePath();
            var directory = Path.Combine(profile ?? Path.Combine(LocalData, "TwinCatAssistant"), name);
            if (profile != null) CheckPrivateTree(directory);
            return directory;
        }

        // Opt-in for a deliberately launched acceptance shell only. A bad override
        // must fail closed even when preferences/credentials load before config.
        internal static string TestProfilePath()
        {
            var path = Environment.GetEnvironmentVariable(TestConfigurationVariable);
            RequireMaintenanceContract(HostDirectory(), path);
            return ResolveTestProfilePath(path);
        }
        private static string ResolveTestProfilePath(string path)
        {
            if (path == null) return null;
            // WebView2 can override CreateAsync's folder via inherited process
            // settings. Do not accept such a shell as an isolated test host.
            if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER"))
                || !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")))
                throw new InvalidOperationException("Remove inherited WebView2 overrides from the private test process.");
            var parent = Path.Combine(LocalData, "TwinCatAssistant", "host-tests");
            if (string.IsNullOrWhiteSpace(path) || !Path.IsPathRooted(path) || path.StartsWith(@"\\", StringComparison.Ordinal)
                || !string.Equals(Path.GetFullPath(path), path, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Invalid private host test configuration path.");
            var profile = Path.GetDirectoryName(path);
            if (!string.Equals(Path.GetFileName(path), "native-chat.json", StringComparison.Ordinal)
                || !string.Equals(Path.GetDirectoryName(profile), parent, StringComparison.OrdinalIgnoreCase)
                || !System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(profile), @"\A[A-Za-z0-9_-]{1,64}\z"))
                throw new InvalidOperationException("Use a private host-tests profile configuration.");
            CheckPrivatePath(profile);
            NativeChatFiles.RequireSingleLink(path);
            return profile;
        }
        private static string HostDirectory()
        {
            // Never use Location: the host may be shadow-copied. The marker and
            // selector belong to the original deployed assembly's CodeBase.
            var uri = new Uri(typeof(NativeChatConfiguration).Assembly.CodeBase);
            if (!uri.IsFile) throw new InvalidOperationException("Invalid host assembly location.");
            return Path.GetDirectoryName(uri.LocalPath);
        }
        private static string Digest(byte[] bytes)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
        }
        private static void RequireMaintenanceContract(string hostDirectory, string overridePath)
        {
            var marker = Path.Combine(hostDirectory, MaintenanceMarkerFileName);
            // File.Exists hides errors and dangling links. Only actual absence
            // opts out; unreadable/malformed lab metadata must never fall back.
            try { File.GetAttributes(marker); }
            catch (FileNotFoundException) { return; }
            catch (DirectoryNotFoundException) { return; }
            CheckPrivatePath(marker);
            var json = new UTF8Encoding(false, true).GetString(NativeChatFiles.Read(marker, true));
            // Flat, exact schema; literal property names and no duplicate keys.
            // Restrict syntax before deserialization, which otherwise accepts
            // duplicate members. Values remain ordinary JSON escaped strings.
            const string member = @"(?:""schemaVersion""\s*:\s*1|""(?:configurationPath|configurationSha256|operatorSid|selectorSha256)""\s*:\s*""(?:[^""\\\x00-\x1f]|\\(?:[""\\/bfnrt]|u[0-9a-fA-F]{4}))*"")";
            if (!System.Text.RegularExpressions.Regex.IsMatch(json, @"\A\s*\{\s*" + member + @"(?:\s*,\s*" + member + @"){4}\s*\}\s*\z"))
                throw new InvalidOperationException("Invalid host maintenance marker schema.");
            var values = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(json);
            if (values == null || values.Count != 5 || !values.ContainsKey("schemaVersion")
                || !values.ContainsKey("configurationPath") || !values.ContainsKey("configurationSha256")
                || !values.ContainsKey("operatorSid") || !values.ContainsKey("selectorSha256"))
                throw new InvalidOperationException("Invalid host maintenance marker schema.");
            var config = (string)values["configurationPath"];
            if (!string.Equals((string)values["operatorSid"], WindowsIdentity.GetCurrent().User.Value, StringComparison.Ordinal)
                || overridePath == null || !string.Equals(config, overridePath, StringComparison.Ordinal))
                throw new InvalidOperationException("This maintenance host requires its exact private configuration and operator SID.");
            ResolveTestProfilePath(config);
            foreach (var key in new[] { "configurationSha256", "selectorSha256" })
                if (!System.Text.RegularExpressions.Regex.IsMatch((string)values[key], @"\A[0-9a-f]{64}\z"))
                    throw new InvalidOperationException("Invalid host maintenance digest.");
            var selector = Path.Combine(hostDirectory, "assistant-installation.json");
            CheckPrivatePath(selector);
            if (!string.Equals(Digest(NativeChatFiles.Read(config, true)), (string)values["configurationSha256"], StringComparison.Ordinal)
                || !string.Equals(Digest(NativeChatFiles.Read(selector, true)), (string)values["selectorSha256"], StringComparison.Ordinal))
                throw new InvalidOperationException("Host maintenance configuration or package selection changed.");
        }
        internal static void CheckPrivatePath(string path)
        {
            for (var current = path; !string.IsNullOrEmpty(current); current = Path.GetDirectoryName(current))
            {
                try { if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) throw new IOException("Redirected private host test path."); }
                catch (FileNotFoundException) { }
                catch (DirectoryNotFoundException) { }
            }
        }
        internal static void CheckPrivateTree(string directory)
        {
            CheckPrivatePath(directory);
            if (!Directory.Exists(directory)) return;
            foreach (var entry in Directory.EnumerateFileSystemEntries(directory))
            {
                CheckPrivatePath(entry);
                if (Directory.Exists(entry)) CheckPrivateTree(entry);
                else NativeChatFiles.RequireSingleLink(entry);
            }
        }

        public static NativeChatConfiguration Load()
        {
            // CodeBase retains the extension location when the IDE shadow-copies
            // an assembly; Location may instead name its temporary cache.
            var hostDirectory = HostDirectory();
            return LoadFrom(hostDirectory, ConfigurationPath, Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                Environment.GetEnvironmentVariable("ProgramW6432") ?? Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles));
        }
        internal static NativeChatConfiguration LoadFrom(string hostDirectory, string configurationPath, string localAppData, string programFiles)
        {
            RequireMaintenanceContract(hostDirectory, Environment.GetEnvironmentVariable(TestConfigurationVariable));
            var testProfile = TestProfilePath();
            if (testProfile != null && !string.Equals(configurationPath, ConfigurationPath, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Private host test configuration mismatch.");
            var selected = NativeInstallationSelection.SelectRoot(Path.Combine(hostDirectory, "assistant-installation.json"));
            if (testProfile != null && selected == null) throw new InvalidOperationException("Private host tests require an installer package selection.");
            if (selected == null && File.Exists(Path.Combine(hostDirectory, ".assistant-owner")))
                throw new InvalidOperationException("Installed extension has no application selection.");
            NativeChatConfiguration result;
            if (File.Exists(configurationPath))
                result = new JavaScriptSerializer().Deserialize<NativeChatConfiguration>(Encoding.UTF8.GetString(NativeChatFiles.Read(configurationPath)));
            else if (selected != null)
                result = new NativeChatConfiguration {
                    StateRoot = Path.Combine(localAppData, "TwinCatAssistant", "operator-state"),
                    DotNetRoot = Path.Combine(programFiles, "dotnet")
                };
            else throw new InvalidOperationException("Native chat configuration is missing.");
            if (result == null) throw new InvalidOperationException("Invalid native chat configuration.");
            if (testProfile != null)
            {
                var fields = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(NativeChatFiles.Read(configurationPath)));
                if (fields == null || fields.Count != 2 || !fields.ContainsKey("StateRoot") || !fields.ContainsKey("DotNetRoot")
                    || !string.Equals(result.StateRoot, Path.Combine(testProfile, "state"), StringComparison.OrdinalIgnoreCase)
                    || !string.Equals(result.DotNetRoot, Path.Combine(programFiles, "dotnet"), StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("Private host config permits only its exact StateRoot and system DotNetRoot.");
                CheckPrivateTree(testProfile);
            }
            if (selected != null) {
                result.IsPackagedInstallation = true;
                result.RepositoryRoot = selected;
                result.NodePath = Path.Combine(selected, "runtime", "node", "node.exe");
                if (string.IsNullOrWhiteSpace(result.DotNetRoot) || !File.Exists(Path.Combine(result.DotNetRoot, "dotnet.exe")))
                    result.DotNetRoot = Path.Combine(programFiles, "dotnet");
                if (string.IsNullOrEmpty(result.McpSettingsPath))
                    result.McpSettingsPath = Path.Combine(selected, "runtime", "mcp", "default-settings.json");
            }
            result.Validate();
            return result;
        }
        public void Validate()
        {
            var testProfile = TestProfilePath();
            if (testProfile != null)
            {
                if (!string.Equals(StateRoot, Path.Combine(testProfile, "state"), StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("Private host StateRoot mismatch.");
                CheckPrivatePath(StateRoot);
                CheckPrivatePath(CredentialDirectory);
                CheckPrivatePath(WebViewUserDataFolder);
            }
            if (!string.IsNullOrEmpty(McpSettingsPath) && (!Path.IsPathRooted(McpSettingsPath)
                || McpSettingsPath.Length > 2048 || !File.Exists(McpSettingsPath)))
                throw new InvalidOperationException("Configure an absolute native MCP settings file.");
            foreach (var value in new[] { NodePath, RepositoryRoot, StateRoot, DotNetRoot })
                if (string.IsNullOrWhiteSpace(value) || value.Length > 2048 || !Path.IsPathRooted(value)
                    || !string.Equals(Path.GetFullPath(value), value, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("Configure absolute native chat paths first.");
            if (!File.Exists(NodePath) || !File.Exists(Path.Combine(RepositoryRoot, "src", "native-chat.mjs"))
                || !File.Exists(Path.Combine(RepositoryRoot, "native", "WindowsHost", "bin", "Release", "net8.0-windows", "WindowsHost.exe"))
                || !File.Exists(Path.Combine(DotNetRoot, "dotnet.exe")))
                throw new InvalidOperationException("Native chat prerequisites are missing. Run Configure-NativeChat.ps1 after building.");
        }
    }

    public sealed class NativeChatCredentials
    {
        private readonly string _directory;
        public NativeChatCredentials(string directory = null) { _directory = directory ?? NativeChatConfiguration.CredentialDirectory; }
        private string FilePath { get { return Path.Combine(_directory, "ui-password.bin"); } }
        public bool Exists { get { return File.Exists(FilePath); } }
        public string Load()
        {
            var bytes = ProtectedData.Unprotect(NativeChatFiles.Read(FilePath), null, DataProtectionScope.CurrentUser);
            try { return Encoding.UTF8.GetString(bytes); }
            finally { Array.Clear(bytes, 0, bytes.Length); }
        }
        // The local UI password only guards the loopback service against other
        // local clients. The host signs in on the operator's behalf, so a
        // random secret replaces a password the operator would have to type.
        public void EnsureGenerated()
        {
            if (Exists) return;
            var bytes = new byte[32];
            using (var random = RandomNumberGenerator.Create()) random.GetBytes(bytes);
            try { Save(Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')); }
            finally { Array.Clear(bytes, 0, bytes.Length); }
        }
        public void Save(string password)
        {
            if (string.IsNullOrWhiteSpace(password) || password.Length < 12 || password.Length > 1024 || password.IndexOf('\0') >= 0)
                throw new ArgumentException("Choose a local chat password with 12 to 1024 characters.");
            var directory = new DirectoryInfo(_directory);
            directory.Create();
            if ((directory.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("Redirected credential directory rejected.");
            var sid = WindowsIdentity.GetCurrent().User;
            var acl = new DirectorySecurity();
            acl.SetOwner(sid);
            acl.SetAccessRuleProtection(true, false);
            acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            directory.SetAccessControl(acl);
            var bytes = Encoding.UTF8.GetBytes(password);
            try
            {
                var encrypted = ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser);
                using (var file = new FileStream(FilePath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                { file.Write(encrypted, 0, encrypted.Length); file.Flush(true); }
            }
            finally { Array.Clear(bytes, 0, bytes.Length); }
        }
    }

    public sealed class NativeChatCookie
    {
        public string Name { get; set; }
        public string Value { get; set; }
        public int MaxAgeSeconds { get; set; }
    }

    // Native sign-in: the password goes from the DPAPI store straight to the
    // loopback service. Only the resulting HttpOnly session cookie is handed
    // to WebView2; page script never sees the password.
    public static class NativeChatLogin
    {
        public static async Task<NativeChatCookie> SignInAsync(int port, string password)
        {
            var origin = "http://127.0.0.1:" + port;
            using (var cancel = new CancellationTokenSource(5000))
            using (var handler = new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false, UseCookies = false })
            using (var client = new HttpClient(handler))
            using (var request = new HttpRequestMessage(HttpMethod.Post, origin + "/auth/session"))
            {
                request.Headers.TryAddWithoutValidation("Origin", origin);
                var body = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(new { password }));
                try
                {
                    request.Content = new ByteArrayContent(body);
                    request.Content.Headers.TryAddWithoutValidation("Content-Type", "application/json");
                    using (var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancel.Token))
                    {
                        if (response.StatusCode != HttpStatusCode.OK) throw new IOException("Local chat sign-in was rejected.");
                        IEnumerable<string> cookies;
                        if (!response.Headers.TryGetValues("Set-Cookie", out cookies)) throw new IOException("Local chat sign-in returned no session.");
                        foreach (var header in cookies)
                        {
                            var cookie = Parse(header, port);
                            if (cookie != null) return cookie;
                        }
                        throw new IOException("Local chat sign-in returned an unexpected session.");
                    }
                }
                finally { Array.Clear(body, 0, body.Length); }
            }
        }
        internal static NativeChatCookie Parse(string header, int port)
        {
            var parts = (header ?? "").Split(';');
            var pair = parts[0].Split(new[] { '=' }, 2);
            if (pair.Length != 2 || pair[0].Trim() != "oc_ui_session_" + port) return null;
            var value = pair[1].Trim();
            if (value.Length == 0 || value.Length > 4096 || !System.Text.RegularExpressions.Regex.IsMatch(value, @"\A[A-Za-z0-9._~+/=%-]+\z")) return null;
            var maxAge = 43200;
            foreach (var part in parts)
            {
                var attribute = part.Split(new[] { '=' }, 2);
                if (attribute.Length == 2 && attribute[0].Trim().Equals("Max-Age", StringComparison.OrdinalIgnoreCase)
                    && int.TryParse(attribute[1].Trim(), out var seconds) && seconds > 0) maxAge = Math.Min(seconds, 7 * 86400);
            }
            return new NativeChatCookie { Name = pair[0].Trim(), Value = value, MaxAgeSeconds = maxAge };
        }
    }

    // Operator preferences of the native bar. No source, credentials or IDs.
    public sealed class NativeChatPreferences
    {
        private readonly string _directory;
        public NativeChatPreferences(string directory = null) { _directory = directory ?? NativeChatConfiguration.CredentialDirectory; }
        private string FilePath { get { return Path.Combine(_directory, "preferences.json"); } }
        public bool AutoAttach { get; set; }
        public bool AutoDebug { get; set; } = true;
        public string Language { get; set; }
        public static NativeChatPreferences Load(string directory = null)
        {
            var result = new NativeChatPreferences(directory);
            try
            {
                if (!File.Exists(result.FilePath)) return result;
                var values = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(NativeChatFiles.Read(result.FilePath)));
                result.AutoAttach = values != null && values.ContainsKey("autoAttach") && values["autoAttach"] is bool enabled && enabled;
                if (values != null && values.TryGetValue("autoDebug", out var autoDebug) && autoDebug is bool autoDebugEnabled) result.AutoDebug = autoDebugEnabled;
                if (values != null && values.TryGetValue("language", out var language) && language is string locale && (locale == "de" || locale == "en")) result.Language = locale;
            }
            catch { /* Unreadable preferences fall back to the explicit default. */ }
            return result;
        }
        public void Save()
        {
            var directory = new DirectoryInfo(_directory);
            directory.Create();
            if ((directory.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("Redirected preference directory rejected.");
            var temporary = Path.Combine(_directory, Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                if (Language != null && Language != "de" && Language != "en") throw new InvalidOperationException("Unsupported UI language.");
                File.WriteAllText(temporary, new JavaScriptSerializer().Serialize(new { autoAttach = AutoAttach, autoDebug = AutoDebug, language = Language }), new UTF8Encoding(false));
                if (File.Exists(FilePath)) File.Replace(temporary, FilePath, null);
                else File.Move(temporary, FilePath);
            }
            finally { if (File.Exists(temporary)) File.Delete(temporary); }
        }
    }

    public sealed class NativeChatSession : IDisposable
    {
        private static readonly HttpClient ReadinessClient = new HttpClient(new HttpClientHandler
        {
            UseProxy = false,
            AllowAutoRedirect = false,
            UseCookies = false
        }) { Timeout = Timeout.InfiniteTimeSpan };
        private readonly SemaphoreSlim _editorControl = new SemaphoreSlim(1, 1);
        private bool _editorControlBroken;
        private Process _process;
        private SafeFileHandle _ownedJob;
        private volatile bool _stopping;
        public event Action Stopped;
        public int Port { get; private set; }
        public bool IsRunning { get { try { return _process != null && !_process.HasExited; } catch { return false; } } }
        internal bool EditorControlBroken => _editorControlBroken;

        public async Task<bool> EditorControlAsync(object command, string requestId, string expectedStatus, CancellationToken cancellation)
        {
            await _editorControl.WaitAsync(cancellation);
            try
            {
                if (_editorControlBroken || !IsRunning) return false;
                var bytes = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(command) + "\n");
                try
                {
                    if (bytes.Length > 32768) return false;
                    await _process.StandardInput.BaseStream.WriteAsync(bytes, 0, bytes.Length, cancellation);
                    await _process.StandardInput.BaseStream.FlushAsync(cancellation);
                }
                finally { Array.Clear(bytes, 0, bytes.Length); }
                var response = ReadReadyAsync(_process.StandardOutput);
                if (await Task.WhenAny(response, Task.Delay(65000, cancellation)) != response)
                { _editorControlBroken = true; return false; }
                var value = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(await response);
                object id, status;
                if (value == null || value.Count != 2 || !value.TryGetValue("requestId", out id) || !Equals(id, requestId)
                    || !value.TryGetValue("status", out status)) { _editorControlBroken = true; return false; }
                if (Equals(status, expectedStatus)) return true;
                // A broker failure acknowledged for this command leaves the
                // stream synchronized, so a revoke or later bind can retry.
                if (!Equals(status, "editor-failed")) _editorControlBroken = true;
                return false;
            }
            catch { _editorControlBroken = true; return false; }
            finally { _editorControl.Release(); }
        }

        public async Task StartAsync(NativeChatConfiguration config, int port, string password)
        {
            config.Validate();
            Port = port;
            var start = new ProcessStartInfo {
                FileName = config.NodePath,
                Arguments = Quote(Path.Combine(config.RepositoryRoot, "src", "native-chat.mjs")),
                WorkingDirectory = config.RepositoryRoot, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
            };
            start.EnvironmentVariables.Clear();
            foreach (var key in new[] { "PATH", "Path", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "LANG", "LC_ALL" })
            {
                var value = Environment.GetEnvironmentVariable(key);
                if (value != null) start.EnvironmentVariables[key] = value;
            }
            start.EnvironmentVariables["DOTNET_ROOT"] = config.DotNetRoot;
            _process = new Process { StartInfo = start };
            _process.Exited += OnExited;
            try
            {
                if (!_process.Start()) throw new IOException("The local chat launcher could not start.");
                // The launcher waits for its first stdin line before it starts any
                // descendant. Assign it before sending that line or credentials.
                _ownedJob = NativeChatProcessJob.Attach(_process);
                if (_stopping) { CloseOwnedJob(); throw new OperationCanceledException("Local chat is stopping."); }
                _process.EnableRaisingEvents = true;
                // Upstream logs are deliberately drained without displaying them or
                // retaining credentials/URLs in an IDE error message.
                var drain = DrainAsync(_process.StandardError);
                var request = new Dictionary<string, object> { { "state", config.StateRoot }, { "port", port }, { "password", password } };
                if (!string.IsNullOrEmpty(config.McpSettingsPath)) request.Add("mcpConfig", config.McpSettingsPath);
                // A GUI .NET Framework process may use an ANSI/OEM encoding for
                // StandardInput. Send UTF-8 bytes explicitly so Unicode passwords
                // and state paths reach the Node protocol without substitution.
                var input = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(request) + "\n");
                try
                {
                    await _process.StandardInput.BaseStream.WriteAsync(input, 0, input.Length);
                    await _process.StandardInput.BaseStream.FlushAsync();
                }
                finally { Array.Clear(input, 0, input.Length); }
                var response = ReadReadyAsync(_process.StandardOutput);
                if (await Task.WhenAny(response, Task.Delay(240000)) != response)
                    throw new IOException("Local chat startup timed out.");
                var value = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(await response);
                if (!value.ContainsKey("status") || (string)value["status"] != "ready"
                    || !value.ContainsKey("port") || Convert.ToInt32(value["port"]) != port)
                    throw new IOException("Local chat startup failed. Check the configured runtime, port and profile lock.");
                if (!IsRunning || !await IsProtectedServiceReadyAsync(port))
                    throw new IOException("The protected local chat service did not become ready.");
            }
            catch { await StopAsync(); throw; }
        }

        public static async Task<bool> IsProtectedServiceReadyAsync(int port)
        {
            if (port < 1024 || port > 65535) return false;
            try
            {
                using (var cancel = new CancellationTokenSource(4000))
                using (var request = new HttpRequestMessage(HttpMethod.Get, "http://127.0.0.1:" + port + "/auth/session"))
                using (var response = await ReadinessClient.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancel.Token))
                {
                    if (response.StatusCode != HttpStatusCode.Unauthorized) return false;
                    using (var stream = await response.Content.ReadAsStreamAsync())
                    using (var data = new MemoryStream())
                    {
                        var buffer = new byte[1024];
                        int length;
                        while ((length = await stream.ReadAsync(buffer, 0, buffer.Length, cancel.Token)) != 0)
                        { if (data.Length + length > 4096) return false; await data.WriteAsync(buffer, 0, length, cancel.Token); }
                        var value = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(data.ToArray()));
                        return value.ContainsKey("authenticated") && value["authenticated"] is bool authenticated && !authenticated
                            && value.ContainsKey("locked") && value["locked"] is bool locked && locked;
                    }
                }
            }
            catch { return false; }
        }

        public async Task StopAsync()
        {
            var process = _process;
            if (process == null) { CloseOwnedJob(); return; }
            _stopping = true;
            try { process.StandardInput.Close(); } catch { }
            await Task.Run(() => {
                try { if (!process.WaitForExit(5000)) { process.Kill(); process.WaitForExit(2000); } } catch { }
            });
            CloseOwnedJob();
            process.Exited -= OnExited;
            process.Dispose();
            if (_process == process) _process = null;
        }
        public void Dispose() { _stopping = true; CloseOwnedJob(); var stop = StopAsync(); }
        private void CloseOwnedJob() { Interlocked.Exchange(ref _ownedJob, null)?.Dispose(); }
        private void OnExited(object sender, EventArgs args) { CloseOwnedJob(); if (!_stopping) Stopped?.Invoke(); }
        internal static async Task DrainAsync(StreamReader reader)
        { try { var buffer = new char[1024]; while (await reader.ReadAsync(buffer, 0, buffer.Length) > 0) { } } catch { } }
        internal static async Task<string> ReadReadyAsync(StreamReader reader, int limit = 4096)
        {
            var result = new StringBuilder();
            var one = new char[1];
            while (await reader.ReadAsync(one, 0, 1) > 0)
            {
                if (one[0] == '\n') return result.ToString();
                if (result.Length >= limit) throw new IOException("Invalid local chat response.");
                result.Append(one[0]);
            }
            throw new IOException("Local chat launcher exited before readiness.");
        }
        internal static string Quote(string argument)
        {
            if (argument.IndexOf('"') >= 0 || argument.IndexOf('\0') >= 0 || argument.EndsWith("\\", StringComparison.Ordinal))
                throw new ArgumentException("Invalid launcher path.");
            return "\"" + argument + "\"";
        }
    }

    // A private job is inherited by all descendants. Closing its last handle on
    // normal shutdown or an IDE crash terminates only this owned process tree.
    internal static class NativeChatProcessJob
    {
        internal static SafeFileHandle Attach(Process process)
        {
            var job = CreateJobObject(IntPtr.Zero, null);
            if (job.IsInvalid) { job.Dispose(); throw new IOException("Local chat ownership could not be established."); }
            try
            {
                var limits = new ExtendedLimits();
                limits.Basic.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                int size = Marshal.SizeOf(typeof(ExtendedLimits));
                var memory = Marshal.AllocHGlobal(size);
                try
                {
                    Marshal.StructureToPtr(limits, memory, false);
                    if (!SetInformationJobObject(job, 9, memory, (uint)size) || !AssignProcessToJobObject(job, process.Handle))
                        throw new IOException("Local chat ownership could not be established.");
                }
                finally { Marshal.FreeHGlobal(memory); }
                return job;
            }
            catch { job.Dispose(); throw; }
        }
        [StructLayout(LayoutKind.Sequential)] private struct BasicLimits
        {
            internal long ProcessTime, JobTime;
            internal uint LimitFlags;
            internal UIntPtr MinWorkingSet, MaxWorkingSet;
            internal uint ActiveProcesses;
            internal UIntPtr Affinity;
            internal uint Priority, Scheduling;
        }
        [StructLayout(LayoutKind.Sequential)] private struct IoCounters
        { internal ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes; }
        [StructLayout(LayoutKind.Sequential)] private struct ExtendedLimits
        {
            internal BasicLimits Basic;
            internal IoCounters Io;
            internal UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
        }
        [DllImport("kernel32.dll", EntryPoint = "CreateJobObjectW", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateJobObject(IntPtr security, string name);
        [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetInformationJobObject(SafeFileHandle job, int type, IntPtr info, uint length);
        [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);
    }

    // Same no-follow, bounded leaf read contract as the existing Windows helper.
    internal static class NativeChatFiles
    {
        internal static void RequireSingleLink(string path)
        {
            using (var handle = CreateFile(path, 0, 1 | 2 | 4, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero))
            {
                FileInformation info;
                if (handle.IsInvalid || !GetFileInformationByHandle(handle, out info) || GetFileType(handle) != 1
                    || (info.Attributes & (0x10u | 0x400u)) != 0 || info.Links != 1)
                    throw new IOException("Private host test file must be regular and singly linked.");
            }
        }
        internal static byte[] Read(string path, bool singleLink = false)
        {
            using (var handle = CreateFile(path, 0x80000000, 1, IntPtr.Zero, 3, 0x02000000 | 0x00200000, IntPtr.Zero))
            {
                FileInformation info;
                if (handle.IsInvalid || !GetFileInformationByHandle(handle, out info) || GetFileType(handle) != 1
                    || (info.Attributes & (0x10u | 0x400u)) != 0 || (singleLink && info.Links != 1)
                    || info.SizeHigh != 0 || info.SizeLow > 65536)
                    throw new IOException("Native chat file is missing, redirected or oversized.");
                using (var stream = new FileStream(handle, FileAccess.Read))
                using (var output = new MemoryStream())
                {
                    var buffer = new byte[4096]; int length;
                    while ((length = stream.Read(buffer, 0, buffer.Length)) > 0)
                    { if (output.Length + length > 65536) throw new IOException(); output.Write(buffer, 0, length); }
                    return output.ToArray();
                }
            }
        }
        [StructLayout(LayoutKind.Sequential)] private struct FileInformation
        {
            internal uint Attributes;
            internal System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
            internal uint VolumeSerial, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern SafeFileHandle CreateFile(string file, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation info);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern uint GetFileType(SafeFileHandle file);
    }
}
