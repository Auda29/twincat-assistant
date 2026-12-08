using System;
using System.ComponentModel;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Windows.Forms;
using System.Web.Script.Serialization;

class Bootstrap {
 [DllImport("kernel32.dll")] static extern bool AttachConsole(int processId);
 [StructLayout(LayoutKind.Sequential)]
 struct SecurityAttributes {
  internal int Length;
  internal IntPtr Descriptor;
  internal int InheritHandle;
 }
 [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
 static extern bool CreateDirectory(string path, ref SecurityAttributes attributes);
 internal static void CreatePrivateExtractionDirectory(string path) {
  NoRedirects(Path.GetDirectoryName(path));
  var acl = new DirectorySecurity();
  acl.SetAccessRuleProtection(true, false);
  using (var identity = WindowsIdentity.GetCurrent()) {
   foreach (var sid in new[] { new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
    new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null), identity.User }) {
    acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl,
     InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
   }
  }
  byte[] descriptor = acl.GetSecurityDescriptorBinaryForm();
  var pinned = GCHandle.Alloc(descriptor, GCHandleType.Pinned);
  try {
   var attributes = new SecurityAttributes { Length = Marshal.SizeOf(typeof(SecurityAttributes)), Descriptor = pinned.AddrOfPinnedObject() };
   if (!CreateDirectory(path, ref attributes)) throw new Win32Exception(Marshal.GetLastWin32Error());
  } finally { pinned.Free(); }
 }
 internal static string Quote(string s) {
  var b = new StringBuilder("\""); int slash = 0;
  foreach (char c in s) { if (c == '\\') { slash++; continue; } if (c == '"') { b.Append('\\', slash * 2 + 1); b.Append(c); } else { b.Append('\\', slash); b.Append(c); } slash = 0; }
  b.Append('\\', slash * 2); b.Append('"'); return b.ToString();
 }
 internal static string DefaultInstallRoot() {
  return Path.Combine(Environment.GetEnvironmentVariable("ProgramW6432") ?? Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "TwinCatAssistant");
 }
 internal static bool ValidVersion(object value) {
  var version = value as string;
  return version != null && version.Length <= 128 && !version.EndsWith(".") && System.Text.RegularExpressions.Regex.IsMatch(version, @"^[0-9A-Za-z][0-9A-Za-z.+-]*$");
 }
 internal static Dictionary<string, object> ReadMetadata(Stream stream) {
  if (stream == null || stream.Length > 65536) throw new IOException("Versionsinformation konnte nicht gelesen werden.");
  using (var reader = new StreamReader(stream, new UTF8Encoding(false, true))) {
   var json = new JavaScriptSerializer { MaxJsonLength = 65536, RecursionLimit = 8 };
   var value = json.DeserializeObject(reader.ReadToEnd()) as Dictionary<string, object>;
   if (value == null) throw new IOException("Versionsinformation konnte nicht gelesen werden.");
   return value;
  }
 }
 internal static string ReadSetupVersion() {
  using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("setup-info.json")) {
   var value = ReadMetadata(stream);
   if (value.Count != 2 || !value.ContainsKey("schemaVersion") || !(value["schemaVersion"] is int) || (int)value["schemaVersion"] != 1 || !value.ContainsKey("version") || !ValidVersion(value["version"])) throw new IOException("Setup-Version konnte nicht gelesen werden.");
   return (string)value["version"];
  }
 }
 internal static void NoRedirects(string path) {
  for (var current = Path.GetFullPath(path); current != null; current = Path.GetDirectoryName(current)) {
   try { if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) throw new IOException("Verknuepfte Installationspfade werden nicht unterstuetzt."); }
   catch (FileNotFoundException) { } catch (DirectoryNotFoundException) { }
  }
 }
 internal sealed class InstallationInfo {
  internal string Current, Previous, HostId, TargetId;
  internal bool Pending;
 }
 // Display-only metadata. The transaction repeats all ownership, Host and hash checks.
 internal static InstallationInfo ReadInstallation(string directory) {
  if (!System.Text.RegularExpressions.Regex.IsMatch(directory, @"^[A-Za-z]:[\\/]")) throw new IOException("Bitte einen absoluten lokalen Installationsordner waehlen.");
  var root = Path.GetFullPath(directory);
  NoRedirects(root);
  try { if ((File.GetAttributes(root) & FileAttributes.Directory) == 0) throw new IOException("Bitte einen Installationsordner waehlen."); }
  catch (FileNotFoundException) { return null; } catch (DirectoryNotFoundException) { return null; }
  var marker = Path.Combine(root, ".assistant-install-root");
  var state = Path.Combine(root, "state.json");
  if (!File.Exists(marker) && !File.Exists(state)) {
   using (var entries = Directory.EnumerateFileSystemEntries(root).GetEnumerator()) {
    if (!entries.MoveNext()) return null;
   }
   throw new IOException("Der Ordner enthaelt keine erkannte Assistant-Installation. Bitte einen anderen Ordner waehlen.");
  }
  NoRedirects(marker); NoRedirects(state);
  using (var stream = new FileStream(marker, FileMode.Open, FileAccess.Read, FileShare.Read)) {
   if (stream.Length > 128) throw new IOException("Installationsstatus ist unvollstaendig oder beschaedigt.");
   using (var reader = new StreamReader(stream, new UTF8Encoding(false, true)))
    if (reader.ReadToEnd() != "TwinCatAssistant installation v1") throw new IOException("Installationsstatus ist unvollstaendig oder beschaedigt.");
  }
  Dictionary<string, object> value;
  using (var stream = new FileStream(state, FileMode.Open, FileAccess.Read, FileShare.Read)) value = ReadMetadata(stream);
  if (!value.ContainsKey("current") || !ValidVersion(value["current"])) throw new IOException("Installierte Version konnte nicht gelesen werden.");
  object previous; value.TryGetValue("previous", out previous);
  if (previous != null && !ValidVersion(previous)) throw new IOException("Vorherige Version konnte nicht gelesen werden.");
  var pending = Path.Combine(root, "transaction.pending");
  object hostId, targetId;
  value.TryGetValue("hostId", out hostId); value.TryGetValue("targetId", out targetId);
  return new InstallationInfo { Current = (string)value["current"], Previous = previous as string,
   HostId = hostId as string, TargetId = targetId as string, Pending = File.Exists(pending) || Directory.Exists(pending) };
 }
 // Shared with payload verification; this helper never starts installation.
 internal static void ExtractPayload(Stream input, string dir) {
  ExtractArchive(input, dir, null);
 }
 static void ExtractArchive(Stream input, string dir, HashSet<string> include) {
  Directory.CreateDirectory(dir);
  using (var archive = new ZipArchive(input, ZipArchiveMode.Read)) {
   foreach (var e in archive.Entries) {
    // Framework ZIPs on Windows can use backslashes, including empty folders.
    // Classify and resolve the same normalized name before opening any file.
    var name = e.FullName.Replace('\\', '/');
    if (include != null && !include.Contains(name)) continue;
    var target = Path.GetFullPath(Path.Combine(dir, name.Replace('/', Path.DirectorySeparatorChar)));
    if (!target.StartsWith(dir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new Exception("Invalid archive path");
    if (name.EndsWith("/")) { Directory.CreateDirectory(target); continue; }
    Directory.CreateDirectory(Path.GetDirectoryName(target));
    using (var src = e.Open()) using (var dst = new FileStream(target, FileMode.CreateNew)) src.CopyTo(dst);
   }
  }
 }
 // Wizard and command line share the existing package/host transaction.
 internal static int Run(string[] args, Action<string> report) {
  return RunInstaller(args, report, false);
 }
 internal sealed class HostOption {
  public string hostId { get; set; }
  public string targetId { get; set; }
  public string architecture { get; set; }
  public string shellVersion { get; set; }
  public override string ToString() { return "TcXaeShell " + shellVersion + (architecture == "amd64" ? " (64-bit)" : " (32-bit)"); }
 }
 internal static HostOption[] ListHosts() {
  var output = new StringBuilder();
  if (RunInstaller(new[] { "-ListHosts" }, line => { lock (output) { output.AppendLine(line); } }, true) != 0)
   throw new IOException("Host discovery failed.");
  var options = new JavaScriptSerializer().Deserialize<HostOption[]>(output.ToString());
  Array.Sort(options, (a, b) => (b.architecture == "amd64").CompareTo(a.architecture == "amd64"));
  return options;
 }
 static int RunInstaller(string[] args, Action<string> report, bool inventoryOnly) {
  string dir = Path.Combine(Path.GetTempPath(), "twincat-installer-" + Guid.NewGuid().ToString("N"));
  bool created = false;
  try {
   if (!inventoryOnly) report("Anwendungspaket wird entpackt. Das kann einige Minuten dauern ...");
   CreatePrivateExtractionDirectory(dir);
   created = true;
   var inventoryFiles = inventoryOnly ? new HashSet<string>(StringComparer.Ordinal) {
    "Invoke-Installer.ps1", "HostSelection.ps1", "Get-AssistantHostInventory.ps1", "host-targets.json"
   } : null;
   using (var input = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip")) ExtractArchive(input, dir, inventoryFiles);
   if (!inventoryOnly) report("Voraussetzungen und Paket werden geprueft ...");
   var arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File " + Quote(Path.Combine(dir, "Invoke-Installer.ps1"));
   foreach (var arg in args) arguments += " " + Quote(arg);
   var start = new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell\\v1.0\\powershell.exe"), arguments) {
    UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true
   };
   start.EnvironmentVariables.Remove("PSModulePath");
   using (var p = new Process { StartInfo = start }) {
    p.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data != null) report(e.Data); };
    p.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data != null) report(e.Data); };
    p.Start(); p.BeginOutputReadLine(); p.BeginErrorReadLine(); p.WaitForExit(); return p.ExitCode;
   }
  } catch (Exception e) { report(e.Message); return 1; }
  finally { if (created) { try { Directory.Delete(dir, true); } catch { report("Temporaeres Verzeichnis konnte nicht entfernt werden: " + dir); } } }
 }
 [STAThread]
 static int Main(string[] args) {
  if (args.Length != 0) { AttachConsole(-1); return Run(args, Console.WriteLine); }
  Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
  using (var wizard = new InstallerWizard()) { Application.Run(wizard); return wizard.ExitCode; }
 }
}

class InstallerWizard : Form {
 readonly TextBox destination = new TextBox();
 readonly ComboBox action = new ComboBox(), host = new ComboBox();
 readonly Button browse = new Button(), install = new Button(), close = new Button(), openLog = new Button();
 readonly Label status = new Label();
 readonly Label packageVersion = new Label(), installedVersion = new Label(), operation = new Label();
 readonly string offeredVersion, logDirectory;
 readonly TextBox details = new TextBox();
 readonly ProgressBar progress = new ProgressBar();
 bool running; string logPath;
 public int ExitCode = 0;
 public InstallerWizard() : this(Bootstrap.DefaultInstallRoot()) { }
 public InstallerWizard(string initialRoot) : this(initialRoot, Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TwinCatAssistant", "installer-logs")) { }
 protected InstallerWizard(string initialRoot, string logDirectory) {
  this.logDirectory = logDirectory;
  using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("setup.ico"))
  using (var icon = new Icon(stream)) { Icon = (Icon)icon.Clone(); }
  Text = "TwinCAT Assistant Setup"; Font = new Font("Segoe UI", 9F);
  AutoScaleMode = AutoScaleMode.Dpi; ClientSize = new Size(650, 680);
  FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = false; StartPosition = FormStartPosition.CenterScreen;
  var title = new Label { Text = "TwinCAT Assistant Setup", Font = new Font(Font.FontFamily, 17F), AutoSize = true, Location = new Point(24, 22) };
  var intro = new Label { Text = "Setup fuer TwinCAT 3.1 (4024 / 4026) und TcXaeShell (x86 / 64-Bit).\r\nBitte den ausgewaehlten Host vor der Installation schliessen.", Location = new Point(24, 65), Size = new Size(600, 45) };
  try { offeredVersion = Bootstrap.ReadSetupVersion(); } catch { offeredVersion = null; }
  packageVersion.Text = offeredVersion == null ? "Setup-Version: nicht verfuegbar" : "Setup enthaelt: " + offeredVersion;
  packageVersion.Font = new Font(Font, FontStyle.Bold); packageVersion.SetBounds(24, 116, 600, 20);
  installedVersion.SetBounds(24, 138, 600, 20); operation.SetBounds(24, 160, 600, 32);
  var actionLabel = new Label { Text = "Aktion", Location = new Point(24, 200), AutoSize = true };
  action.SetBounds(24, 223, 600, 27); action.DropDownStyle = ComboBoxStyle.DropDownList;
  action.Items.AddRange(new object[] { "Installieren / aktualisieren", "Vorherige installierte Version wiederherstellen", "Deinstallieren" }); action.SelectedIndex = 0;
  var pathLabel = new Label { Text = "Installationsordner", Location = new Point(24, 262), AutoSize = true };
  destination.SetBounds(24, 285, 485, 27);
  destination.Text = initialRoot;
  browse.Text = "Durchsuchen ..."; browse.SetBounds(519, 283, 105, 29);
  browse.Click += delegate { using (var dialog = new FolderBrowserDialog { Description = "Installationsordner auswaehlen", SelectedPath = destination.Text }) { if (dialog.ShowDialog(this) == DialogResult.OK) destination.Text = dialog.SelectedPath; } };
  var hostLabel = new Label { Text = "TwinCAT-Host", Location = new Point(24, 322), AutoSize = true };
  host.SetBounds(24, 345, 600, 27); host.DropDownStyle = ComboBoxStyle.DropDownList;
  try { host.Items.AddRange(Bootstrap.ListHosts()); }
  catch { status.Text = "Die TwinCAT-Hosts konnten nicht ermittelt werden."; }
  if (host.Items.Count > 0) host.SelectedIndex = 0;
  var prerequisites = new Label { Text = "Setup prueft den Host. Installation, Update und Wiederherstellung brauchen\r\ndie passende .NET-8-Laufzeit. Zur Wiederherstellung muss eine kompatible\r\nVersion mit diesem Installer installiert worden sein.", Location = new Point(24, 385), Size = new Size(600, 60) };
  if (status.Text.Length == 0) status.Text = "Bereit.";
  status.SetBounds(24, 455, 600, 42);
  progress.SetBounds(24, 500, 600, 12);
  details.SetBounds(24, 525, 600, 90); details.Multiline = true; details.ReadOnly = true; details.ScrollBars = ScrollBars.Vertical; details.BackColor = SystemColors.Window;
  openLog.Text = "Protokoll oeffnen"; openLog.SetBounds(24, 633, 135, 30); openLog.Visible = false;
  openLog.Click += delegate { try { Process.Start(new ProcessStartInfo("notepad.exe", Bootstrap.Quote(logPath)) { UseShellExecute = false }); } catch (Exception e) { MessageBox.Show(this, e.Message, "Protokoll"); } };
  install.Text = "Installieren"; install.SetBounds(354, 633, 130, 30); install.Click += BeginInstallation;
  close.Text = "Abbrechen"; close.SetBounds(494, 633, 130, 30); close.Click += delegate { Close(); };
  action.SelectedIndexChanged += delegate { RefreshSelection(); };
  destination.TextChanged += delegate { RefreshSelection(); };
  Controls.AddRange(new Control[] { title, intro, packageVersion, installedVersion, operation, actionLabel, action, pathLabel, destination, browse, hostLabel, host, prerequisites, status, progress, details, openLog, install, close });
  AcceptButton = install; CancelButton = close;
  RefreshSelection();
  FormClosing += delegate(object sender, FormClosingEventArgs e) { if (running) { e.Cancel = true; MessageBox.Show(this, "Bitte warten, bis der laufende Vorgang abgeschlossen ist.", "Installation laeuft"); } };
 }
 void RefreshSelection() {
  if (running) return;
  install.Enabled = false;
  install.Text = action.SelectedIndex == 0 ? "Installieren" : action.SelectedIndex == 1 ? "Wiederherstellen" : "Deinstallieren";
  installedVersion.Text = "Vorhandene Version: wird geprueft ...";
  try {
   if (offeredVersion == null && action.SelectedIndex != 2) throw new IOException("Setup-Version ist nicht verfuegbar. Bitte Setup erneut herunterladen.");
   var root = Path.GetFullPath(destination.Text.Trim());
   var existing = Bootstrap.ReadInstallation(destination.Text.Trim());
   if (existing != null) {
    host.Enabled = false;
    host.SelectedIndex = -1;
    for (int i = 0; i < host.Items.Count; i++) {
     var option = (Bootstrap.HostOption)host.Items[i];
     if (option.targetId == existing.TargetId && (existing.HostId == null || option.hostId == existing.HostId)) {
      host.SelectedIndex = i;
      break;
     }
    }
   } else {
    if ((!host.Enabled || host.SelectedIndex < 0) && host.Items.Count > 0) host.SelectedIndex = 0;
    host.Enabled = host.Items.Count > 1;
   }
   installedVersion.Text = existing == null ? "Im gewaehlten Ordner ist noch keine Installation vorhanden." : "Installiert: " + existing.Current;
   if (existing != null && existing.Pending) { operation.Text = "Eine unterbrochene Installation muss zuerst wiederhergestellt werden."; return; }
   if (action.SelectedIndex == 1) {
    if (existing == null || existing.Previous == null) { operation.Text = "Keine vorherige installierte Version zur Wiederherstellung vorhanden."; return; }
    operation.Text = "Wiederherstellung: " + existing.Current + " -> " + existing.Previous;
   } else if (action.SelectedIndex == 2) {
    if (existing == null) { operation.Text = "Im gewaehlten Ordner ist keine erkannte Installation zum Deinstallieren vorhanden."; return; }
    operation.Text = "Deinstallation: " + existing.Current + " (Nutzerdaten bleiben erhalten)";
   } else if (existing == null) {
    operation.Text = "Neuinstallation von " + offeredVersion;
   } else {
    if (existing.Current == offeredVersion) { operation.Text = "Diese Version ist bereits installiert."; return; }
    var retained = Path.Combine(root, "versions", offeredVersion);
    if (File.Exists(retained) || Directory.Exists(retained)) { operation.Text = "Die Setup-Version ist bereits vorhanden. Gegebenenfalls Wiederherstellung waehlen."; return; }
    operation.Text = "Update: " + existing.Current + " -> " + offeredVersion;
    install.Text = "Aktualisieren";
   }
   if (host.SelectedItem == null) { operation.Text = "Kein passender TcXaeShell-Host fuer diesen Vorgang gefunden."; return; }
   install.Enabled = true;
  } catch {
   installedVersion.Text = "Vorhandene Version: nicht sicher ermittelbar.";
   operation.Text = "Installationsordner oder gespeicherten Installationsstatus pruefen.";
  }
 }
 internal string[] InstallerArguments(string selectedAction, string root) {
  var selected = (Bootstrap.HostOption)host.SelectedItem;
  return new[] { "-Action", selectedAction, "-InstallRoot", root, "-HostId", selected.hostId };
 }
 void BeginInstallation(object sender, EventArgs args) {
  RefreshSelection();
  if (!install.Enabled) return;
  string root = destination.Text.Trim();
  try {
   if (!System.Text.RegularExpressions.Regex.IsMatch(root, @"^[A-Za-z]:[\\/]")) throw new Exception("Bitte einen absoluten lokalen Installationsordner angeben.");
   root = Path.GetFullPath(root);
  } catch (Exception e) { MessageBox.Show(this, e.Message, "Installationsordner"); return; }
  string selectedAction = action.SelectedIndex == 0 ? "Install" : action.SelectedIndex == 1 ? "Rollback" : "Uninstall";
  var arguments = InstallerArguments(selectedAction, root);
  StreamWriter log;
  try {
   Directory.CreateDirectory(logDirectory);
   logPath = Path.Combine(logDirectory, "setup-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N") + ".log");
   log = new StreamWriter(logPath, false, new UTF8Encoding(false)) { AutoFlush = true };
   log.WriteLine("TwinCAT Assistant Setup: " + selectedAction + " / " + root);
  } catch (Exception e) { MessageBox.Show(this, "Protokoll konnte nicht angelegt werden: " + e.Message, "Setup"); return; }
  running = true; destination.Enabled = action.Enabled = host.Enabled = browse.Enabled = install.Enabled = close.Enabled = false;
  progress.Style = ProgressBarStyle.Marquee; status.Text = "Vorgang wird vorbereitet ...";
  var worker = new BackgroundWorker();
  worker.DoWork += delegate(object s, DoWorkEventArgs e) {
   Action<string> report = delegate(string line) {
    lock (log) { log.WriteLine(line); }
    BeginInvoke((Action)delegate { details.AppendText(line + Environment.NewLine); status.Text = "Vorgang laeuft. Bitte warten ..."; });
   };
   try { e.Result = Bootstrap.Run(arguments, report); }
   finally { log.Dispose(); }
  };
  worker.RunWorkerCompleted += delegate(object s, RunWorkerCompletedEventArgs e) {
   running = false; ExitCode = e.Error == null ? (int)e.Result : 1;
   progress.Style = ProgressBarStyle.Blocks; progress.Value = ExitCode == 0 ? 100 : 0;
   if (ExitCode != 0) status.Text = "Der Vorgang ist fehlgeschlagen. Details stehen unten und im gespeicherten Protokoll.";
   else if (selectedAction == "Uninstall") status.Text = "Deinstallation abgeschlossen. Nutzerdaten wurden beibehalten.";
   else status.Text = "Abgeschlossen. Sie koennen TcXaeShell jetzt starten und TwinCAT Assistant oeffnen.";
   if (e.Error != null) details.AppendText(e.Error.Message + Environment.NewLine);
   details.AppendText("Protokoll: " + logPath + Environment.NewLine);
   close.Enabled = true; close.Text = "Schliessen"; openLog.Visible = true; install.Visible = false; AcceptButton = close; worker.Dispose();
  };
  worker.RunWorkerAsync();
 }
}
