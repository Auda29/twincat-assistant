using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using TwinCatAssistant.Native;

internal static class ProjectDocsTests
{
    internal static int Run()
    {
        var root = Path.Combine(Path.GetTempPath(), "tc-docs-native-" + Guid.NewGuid().ToString("N"));
        var workspace = Directory.CreateDirectory(Path.Combine(root, "workspace")).FullName;
        var folder = Directory.CreateDirectory(Path.Combine(root, "Dokumente ä")).FullName;
        var configPath = Path.Combine(workspace, "project-docs.json");
        var lockPath = Path.Combine(workspace, "project-docs.lock");
        try
        {
            var missing = ProjectDocsConfigStore.Read(workspace);
            Check(missing.Folders.Length == 0 && missing.Revision == null, "missing config is off and has no revision");
            var exclusions = ProjectDocsConfigStore.ParseExclusions(" *.bak \r\n\r\narchive/\n **/drafts/** ");
            Check(exclusions.SequenceEqual(new[] { "*.bak", "archive/", "**/drafts/**" }), "exclusions trim and skip blank lines");
            ProjectDocsConfigStore.Write(workspace, new[] { folder, folder + Path.DirectorySeparatorChar }, exclusions, missing.Revision);
            using (var json = JsonDocument.Parse(File.ReadAllBytes(configPath)))
            {
                Check(json.RootElement.GetProperty("version").GetInt32() == 1, "native config uses the MCP schema");
                Check(json.RootElement.GetProperty("folders").GetArrayLength() == 1, "native config deduplicates normalized folders");
            }
            var saved = ProjectDocsConfigStore.Read(workspace);
            Check(saved.Folders.SequenceEqual(new[] { folder }) && saved.Exclusions.SequenceEqual(exclusions), "config round-trip");
            Check(saved.Revision == Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(configPath))).ToLowerInvariant(), "revision hashes raw config bytes");
            Reject("ProjectDocsConflict", () => ProjectDocsConfigStore.Write(workspace, missing.Folders, missing.Exclusions, missing.Revision));
            Reject("ProjectDocsFolderError", () => ProjectDocsConfigStore.Write(workspace, new[] { Path.Combine(root, "missing") }, exclusions, saved.Revision));
            Reject("ProjectDocsFolderError", () => ProjectDocsConfigStore.ValidateFolder("relative"));
            Reject("ProjectDocsExclusionsError", () => ProjectDocsConfigStore.ParseExclusions(new string('a', 257)));
            Reject("ProjectDocsExclusionsError", () => ProjectDocsConfigStore.ParseExclusions(string.Join("\n", Enumerable.Repeat("x", 129))));
            Check(ProjectDocsConfigStore.Read(workspace).Folders.Single() == folder, "invalid write preserves previous state");
            ProjectDocsConfigStore.Write(workspace, Array.Empty<string>(), new[] { "*.private" }, saved.Revision);
            Reject("ProjectDocsConflict", () => ProjectDocsConfigStore.Write(workspace, saved.Folders, saved.Exclusions, saved.Revision));
            var latest = ProjectDocsConfigStore.Read(workspace);
            Check(latest.Folders.Length == 0 && latest.Exclusions.SequenceEqual(new[] { "*.private" })
                && Directory.GetFiles(workspace).Length == 2 && File.Exists(lockPath),
                "atomic replacement persists off state and removes temporary file");

            var link = Path.Combine(root, "redirect");
            MakeDirectoryLink(link, folder);
            Reject("ProjectDocsFolderError", () => ProjectDocsConfigStore.ValidateFolder(link));
            RejectIo(() => ProjectDocsConfigStore.Read(link));
            File.Delete(configPath);
            MakeDirectoryLink(configPath, folder);
            RejectIo(() => ProjectDocsConfigStore.Read(workspace));
            RejectIo(() => ProjectDocsConfigStore.Write(workspace, Array.Empty<string>(), exclusions, latest.Revision));
            Directory.Delete(configPath);
            File.Delete(lockPath);
            MakeDirectoryLink(lockPath, folder);
            RejectIo(() => ProjectDocsConfigStore.Write(workspace, Array.Empty<string>(), exclusions, null));
            Check(!File.Exists(configPath), "redirected lock prevents writing a missing config");
            Directory.Delete(lockPath);
            Directory.Delete(link);
            Check(!Directory.EnumerateFileSystemEntries(folder).Any(), "redirect checks never write to the target");

            var mimeCases = new Dictionary<string, string>
            {
                ["png"] = "image/png", ["jpg"] = "image/jpeg", ["jpeg"] = "image/jpeg", ["webp"] = "image/webp",
                ["gif"] = "image/gif", ["pdf"] = "application/pdf", ["md"] = "text/markdown", ["txt"] = "text/plain",
                ["csv"] = "text/csv", ["tsv"] = "text/csv", ["json"] = "application/json", ["xml"] = "application/xml",
                ["tmc"] = "application/xml", ["tpy"] = "application/xml", ["st"] = "text/plain", ["tcpou"] = "text/plain",
                ["tcdut"] = "text/plain", ["tcgvl"] = "text/plain", ["tcio"] = "text/plain", ["tctto"] = "text/plain",
                ["plcproj"] = "text/plain", ["tsproj"] = "text/plain", ["xti"] = "text/plain"
            };
            foreach (var (extension, mime) in mimeCases)
                Check(ProjectDocsAttachment.MimeType("fixture." + extension.ToUpperInvariant()) == mime, "MIME for " + extension);
            Check(ProjectDocsAttachment.MimeType("fixture.pdf.exe") == null, "unsupported attachment");
            var filePath = Path.Combine(folder, "file.txt");
            File.WriteAllText(filePath, "synthetic");
            Check(Encoding.UTF8.GetString(ProjectDocsAttachment.ReadFile(filePath, false)) == "synthetic", "bounded file read");
            if (OperatingSystem.IsWindows() && new DriveInfo(Path.GetPathRoot(filePath)!).DriveFormat == "NTFS")
            {
                var hardLink = Path.Combine(folder, "hardlink.txt");
                if (!CreateHardLinkW(hardLink, filePath, IntPtr.Zero))
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                RejectIo(() => ProjectDocsAttachment.ReadFile(filePath, false));
                RejectIo(() => ProjectDocsAttachment.ReadFile(hardLink, false));
                File.Delete(hardLink);
            }
            using (var file = File.OpenWrite(filePath)) file.SetLength(4 * 1024 * 1024 + 1);
            Reject("ProjectDocsAttachmentFileLimit", () => ProjectDocsAttachment.ReadFile(filePath, false));

            const string png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/lkAAAAASUVORK5CYII=";
            byte[] Response(object value) => JsonSerializer.SerializeToUtf8Bytes(value);
            var success = Response(new { ok = true, page = 2, pageCount = 3, mimeType = "image/png", width = 1, height = 1, dataBase64 = png });
            Check(ProjectDocsAttachment.ParseRenderedPng(success, 2, 1024) == png, "render response validates the PNG");
            Reject("ProjectDocsPdfRenderError", () => ProjectDocsAttachment.ParseRenderedPng(success, 1, 1024));
            Reject("ProjectDocsPdfRenderError", () => ProjectDocsAttachment.ParseRenderedPng(Response(new
                { ok = true, page = 2, pageCount = 3, mimeType = "image/png", width = 2, height = 1, dataBase64 = png }), 2, 1024));
            Reject("ProjectDocsPdfEncrypted", () => ProjectDocsAttachment.ParseRenderedPng(Response(new { ok = false, code = "pdf_encrypted" }), 1, 1024));
            var range = Reject("ProjectDocsPdfRange", () => ProjectDocsAttachment.ParseRenderedPng(
                Response(new { ok = false, code = "page_out_of_range", pageCount = 2 }), 3, 1536));
            Check(range.PageCount == 2, "out-of-range response retains page count");
            foreach (var script in new[] { "bad\"path.ps1", "bad\npath.ps1" })
                Reject("ProjectDocsPdfRenderError", () => ProjectDocsAttachment.RenderPdfAsync(script, Array.Empty<byte>(), 1, 1024).GetAwaiter().GetResult());
            if (OperatingSystem.IsWindows())
            {
                var script = Path.Combine(root, "early-exit.ps1");
                File.WriteAllText(script, """[Console]::WriteLine('{"ok":false,"code":"pdf_encrypted"}'); exit 1""");
                Reject("ProjectDocsPdfEncrypted", () => ProjectDocsAttachment.RenderPdfAsync(script, new byte[1024 * 1024], 1, 1024).GetAwaiter().GetResult());
            }
            Console.WriteLine("PASS project documents config, redirected paths, MIME mapping, file bounds and PDF response");
            return 1;
        }
        finally { Directory.Delete(root, true); }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool CreateHardLinkW(string newFileName, string existingFileName, IntPtr securityAttributes);

    private static void MakeDirectoryLink(string path, string target)
    {
        if (!OperatingSystem.IsWindows()) { Directory.CreateSymbolicLink(path, target); return; }
        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"),
            "/d /c mklink /J \"" + path + "\" \"" + target + "\"") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
        using var process = Process.Start(start)!;
        var output = process.StandardOutput.ReadToEnd();
        process.WaitForExit();
        if (process.ExitCode != 0) throw new InvalidOperationException("Could not create fixture junction. " + output);
    }

    private static ProjectDocsException Reject(string key, Action action)
    {
        try { action(); }
        catch (ProjectDocsException error) when (error.ResourceKey == key) { return error; }
        throw new InvalidOperationException("Expected " + key);
    }

    private static void RejectIo(Action action)
    {
        try { action(); }
        catch (IOException) { return; }
        throw new InvalidOperationException("Expected a redirected-path rejection.");
    }

    private static void Check(bool success, string name)
    {
        if (!success) throw new InvalidOperationException("Project documents: " + name);
    }
}
