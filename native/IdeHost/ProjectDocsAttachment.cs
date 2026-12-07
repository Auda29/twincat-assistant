using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;

namespace TwinCatAssistant.Native
{
    internal static class ProjectDocsAttachment
    {
        private const int MiB = 1024 * 1024;
        private const int ImageLimit = 3 * MiB;
        private const int OutputLimit = 6 * MiB;
        internal const int StandardDimension = 1536;
        internal const int CompactDimension = 1024;
        internal const string PdfMime = "application/pdf";
        internal const string PngMime = "image/png";
        internal const string PdfScript = "src/project-docs-render-pdf.ps1";
        private static readonly Dictionary<string, string> MimeTypes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            [".png"] = PngMime, [".jpg"] = "image/jpeg", [".jpeg"] = "image/jpeg", [".webp"] = "image/webp",
            [".gif"] = "image/gif", [".pdf"] = PdfMime, [".md"] = "text/markdown", [".txt"] = "text/plain",
            [".csv"] = "text/csv", [".tsv"] = "text/csv", [".json"] = "application/json", [".xml"] = "application/xml",
            [".tmc"] = "application/xml", [".tpy"] = "application/xml", [".st"] = "text/plain", [".tcpou"] = "text/plain",
            [".tcdut"] = "text/plain", [".tcgvl"] = "text/plain", [".tcio"] = "text/plain", [".tctto"] = "text/plain",
            [".plcproj"] = "text/plain", [".tsproj"] = "text/plain", [".xti"] = "text/plain"
        };
        private static readonly byte[] PngSignature = { 137, 80, 78, 71, 13, 10, 26, 10 };

        internal static string Filter => "*" + string.Join(";*", MimeTypes.Keys);
        internal static string MimeType(string filename) => MimeTypes.TryGetValue(Path.GetExtension(filename), out var mime) ? mime : null;

        internal static byte[] ReadFile(string path, bool pdf)
        {
            using (var file = ProjectDocsPaths.OpenRegularFile(path, FileShare.Read))
            {
                var bytes = ProjectDocsPaths.ReadBounded(file, (pdf ? 25 : 4) * MiB,
                    pdf ? "ProjectDocsAttachmentPdfLimit" : "ProjectDocsAttachmentFileLimit");
                if (bytes.Length == 0) throw new ProjectDocsException("ProjectDocsAttachmentFileError");
                return bytes;
            }
        }

        internal static string ParseRenderedPng(byte[] response, int page, int dimension)
        {
            if (response.Length == 0 || response.Length > OutputLimit) throw new ProjectDocsException("ProjectDocsPdfRenderError");
            try
            {
                var root = ProjectDocsJson.Read(response);
                var ok = ProjectDocsJson.Text(root.Element("ok"), "boolean");
                var pageCount = Number(root, "pageCount");
                if (ok == "false")
                {
                    switch (ProjectDocsJson.Text(root.Element("code"), "string"))
                    {
                        case "pdf_encrypted": throw new ProjectDocsException("ProjectDocsPdfEncrypted");
                        case "pdf_input_limit": throw new ProjectDocsException("ProjectDocsAttachmentPdfLimit");
                        case "png_size_limit": throw new ProjectDocsException("ProjectDocsPdfImageLimit");
                        case "page_out_of_range" when pageCount >= 0: throw new ProjectDocsException("ProjectDocsPdfRange", pageCount);
                    }
                }
                if (ok != "true" || page < 1 || Number(root, "page") != page || pageCount < page
                    || ProjectDocsJson.Text(root.Element("mimeType"), "string") != PngMime)
                    throw new FormatException();
                var data = ProjectDocsJson.Text(root.Element("dataBase64"), "string");
                if (data == null) throw new FormatException();
                if (data.Length > ImageLimit * 4 / 3) throw new ProjectDocsException("ProjectDocsPdfImageLimit");
                var png = Convert.FromBase64String(data);
                if (png.Length < 45 || Convert.ToBase64String(png) != data || !ValidPng(png, dimension,
                    Number(root, "width"), Number(root, "height"))) throw new FormatException();
                return data;
            }
            catch (Exception error) when (!(error is ProjectDocsException))
            { throw new ProjectDocsException("ProjectDocsPdfRenderError"); }
        }

        private static int Number(System.Xml.Linq.XElement root, string name) =>
            int.TryParse(ProjectDocsJson.Text(root.Element(name), "number"), NumberStyles.None, CultureInfo.InvariantCulture, out var value)
                ? value : -1;

        private static uint BigEndian(byte[] bytes, int offset) =>
            ((uint)bytes[offset] << 24) | ((uint)bytes[offset + 1] << 16) | ((uint)bytes[offset + 2] << 8) | bytes[offset + 3];

        private static bool ValidPng(byte[] png, int dimension, int width, int height)
        {
            for (var index = 0; index < PngSignature.Length; index++)
                if (png[index] != PngSignature[index]) return false;
            if (BigEndian(png, 8) != 13 || BigEndian(png, 12) != 0x49484452
                || width < 1 || height < 1 || width > dimension || height > dimension
                || BigEndian(png, 16) != width || BigEndian(png, 20) != height) return false;
            var hasImageData = false;
            for (var offset = 33; offset <= png.Length - 12;)
            {
                var length = BigEndian(png, offset);
                if (length > png.Length - 12 - offset) return false;
                var type = BigEndian(png, offset + 4);
                if (type == 0x49454e44) return length == 0 && offset == png.Length - 12 && hasImageData;
                if (type == 0x49444154 && length != 0) hasImageData = true;
                offset += (int)length + 12;
            }
            return false;
        }

        internal static async Task<string> RenderPdfAsync(string script, byte[] pdf, int page, int dimension)
        {
            if (string.IsNullOrEmpty(script) || script.Any(character => character == '"' || char.IsControl(character)))
                throw new ProjectDocsException("ProjectDocsPdfRenderError");
            var shell = Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0");
            var executable = Path.Combine(shell, "powershell.exe");
            var arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\" -Page "
                + page.ToString(CultureInfo.InvariantCulture) + " -MaxDimension " + dimension.ToString(CultureInfo.InvariantCulture);
            var start = new ProcessStartInfo(executable, arguments)
            {
                WorkingDirectory = shell, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8
            };
            start.EnvironmentVariables.Clear();
            foreach (var key in new[] { "SystemRoot", "WINDIR", "TEMP", "TMP" })
            {
                var value = Environment.GetEnvironmentVariable(key);
                if (value != null) start.EnvironmentVariables[key] = value;
            }
            start.EnvironmentVariables["PSModulePath"] = Path.Combine(shell, "Modules");
            using (var process = Process.Start(start))
            {
                var input = WritePdfAsync(process.StandardInput.BaseStream, pdf);
                var output = ReadResponseAsync(process.StandardOutput.BaseStream);
                var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null);
                var exit = Task.Run(() => process.WaitForExit());
                var complete = Task.WhenAll(input, output, errors, exit);
                using (var deadline = new System.Threading.CancellationTokenSource())
                {
                    var timeout = Task.Delay(TimeSpan.FromSeconds(15), deadline.Token);
                    try
                    {
                        var read = await Task.WhenAny(output, timeout).ConfigureAwait(false);
                        if (read == timeout) throw new ProjectDocsException("ProjectDocsPdfTimeout");
                        var response = await output.ConfigureAwait(false);
                        if (await Task.WhenAny(complete, timeout).ConfigureAwait(false) == timeout)
                            throw new ProjectDocsException("ProjectDocsPdfTimeout");
                        await complete.ConfigureAwait(false);
                        var png = ParseRenderedPng(response, page, dimension);
                        if (process.ExitCode != 0) throw new ProjectDocsException("ProjectDocsPdfRenderError");
                        return png;
                    }
                    finally
                    {
                        deadline.Cancel();
                        if (!process.HasExited)
                        {
                            try { process.Kill(); } catch (InvalidOperationException) { }
                        }
                        // Collect pipe errors after killing a stalled renderer.
                        try { await complete.ConfigureAwait(false); } catch { }
                    }
                }
            }
        }

        private static async Task WritePdfAsync(Stream input, byte[] bytes)
        {
            try { using (input) await input.WriteAsync(bytes, 0, bytes.Length).ConfigureAwait(false); }
            // The renderer may close stdin early and still report a structured error on stdout.
            catch (IOException) { }
        }

        private static async Task<byte[]> ReadResponseAsync(Stream stream)
        {
            using (var output = new MemoryStream())
            {
                var buffer = new byte[8192];
                int count;
                while ((count = await stream.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false)) != 0)
                {
                    if (output.Length + count > OutputLimit) throw new ProjectDocsException("ProjectDocsPdfImageLimit");
                    output.Write(buffer, 0, count);
                }
                return output.ToArray();
            }
        }
    }
}
