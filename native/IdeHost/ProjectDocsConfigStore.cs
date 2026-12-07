using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Microsoft.Win32.SafeHandles;

namespace TwinCatAssistant.Native
{
    internal sealed class ProjectDocsException : Exception
    {
        internal string ResourceKey { get; }
        internal int? PageCount { get; }

        internal ProjectDocsException(string resourceKey, int? pageCount = null)
        {
            ResourceKey = resourceKey;
            PageCount = pageCount;
        }
    }

    internal static class ProjectDocsPaths
    {
        private static readonly bool Windows = Path.DirectorySeparatorChar == '\\';
        private static readonly Regex WindowsAbsolute = new Regex(@"^(?:[a-z]:[\\/]|[\\/]{2}[^?./\\][^/\\]*[\\/][^/\\]+)",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        private const FileAttributes Special = FileAttributes.ReparsePoint | FileAttributes.Device;

        internal static string Absolute(string path)
        {
            if (string.IsNullOrWhiteSpace(path) || !Path.IsPathRooted(path)
                || (Windows && (!WindowsAbsolute.IsMatch(path) || path.IndexOf(':', 2) >= 0)))
                throw new IOException("An absolute path is required.");
            var full = Path.GetFullPath(path);
            return full.Length == Path.GetPathRoot(full).Length ? full : full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        }

        internal static string DirectoryPath(string path)
        {
            var full = Absolute(path);
            var ancestry = new Stack<string>();
            for (var directory = new DirectoryInfo(full); directory != null; directory = directory.Parent)
                ancestry.Push(directory.FullName);
            foreach (var directory in ancestry)
                if ((File.GetAttributes(directory) & (Special | FileAttributes.Directory)) != FileAttributes.Directory)
                    throw new IOException("Redirected or invalid directory.");
            return full;
        }

        internal static bool RegularFileExists(string path)
        {
            DirectoryPath(Path.GetDirectoryName(path));
            FileAttributes attributes;
            try { attributes = File.GetAttributes(path); }
            catch (FileNotFoundException) { return false; }
            if ((attributes & (Special | FileAttributes.Directory)) != 0)
                throw new IOException("Redirected or invalid file.");
            return true;
        }

        internal static FileStream OpenRegularFile(string path, FileShare share)
        {
            path = Absolute(path);
            if (!RegularFileExists(path)) throw new FileNotFoundException();
            if (!Windows) return new FileStream(path, FileMode.Open, FileAccess.Read, share);

            // Inspect the opened handle too, so a final-component symlink
            // substituted after the attribute check is never followed.
            var handle = CreateFile(path, 0x80000000, share, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero);
            try
            {
                if (handle.IsInvalid || GetFileType(handle) != 1 || !GetFileInformationByHandle(handle, out var info)
                    || (info.Attributes & (Special | FileAttributes.Directory)) != 0)
                    throw new IOException("Could not open a regular file.");
                return new FileStream(handle, FileAccess.Read);
            }
            catch { handle.Dispose(); throw; }
        }

        internal static byte[] ReadBounded(FileStream file, int maximum, string error)
        {
            if (file.Length > maximum) throw new ProjectDocsException(error);
            using (var output = new MemoryStream((int)file.Length))
            {
                var buffer = new byte[8192];
                int count;
                while ((count = file.Read(buffer, 0, buffer.Length)) != 0)
                {
                    if (output.Length + count > maximum) throw new ProjectDocsException(error);
                    output.Write(buffer, 0, count);
                }
                return output.ToArray();
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct FileInformation
        {
            internal FileAttributes Attributes;
            internal System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
            internal uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(string path, uint access, FileShare share, IntPtr security,
            uint creation, uint flags, IntPtr template);
        [DllImport("kernel32.dll")]
        private static extern uint GetFileType(SafeFileHandle file);
        [DllImport("kernel32.dll")]
        private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation information);
    }

    internal static class ProjectDocsJson
    {
        internal static XElement Read(byte[] bytes)
        {
            var start = bytes.Length >= 3 && bytes[0] == 0xef && bytes[1] == 0xbb && bytes[2] == 0xbf ? 3 : 0;
            var quotas = new XmlDictionaryReaderQuotas { MaxDepth = 8, MaxStringContentLength = bytes.Length, MaxArrayLength = bytes.Length };
            using (var reader = JsonReaderWriterFactory.CreateJsonReader(bytes, start, bytes.Length - start, new UTF8Encoding(false, true), quotas, null))
            {
                var root = XDocument.Load(reader).Root;
                if ((string)root?.Attribute("type") != "object" || root.Elements().GroupBy(item => item.Name).Any(group => group.Count() != 1))
                    throw new FormatException("Invalid JSON object.");
                return root;
            }
        }

        internal static XElement Value(string name, string type, object value) => new XElement(name, new XAttribute("type", type), value);

        internal static string Text(XElement element, string type) => (string)element?.Attribute("type") == type ? element.Value : null;
    }

    internal sealed class ProjectDocsConfig
    {
        internal string[] Folders { get; }
        internal string[] Exclusions { get; }

        internal ProjectDocsConfig(string[] folders, string[] exclusions)
        {
            Folders = folders;
            Exclusions = exclusions;
        }
    }

    internal static class ProjectDocsConfigStore
    {
        private const int ConfigLimit = 512 * 1024;
        internal const int FolderLimit = 16;
        internal const int ExclusionLimit = 128;
        internal const int PatternLimit = 256;
        private const string ConfigName = "project-docs.json";

        internal static ProjectDocsConfig Read(string workspace)
        {
            var path = Path.Combine(ProjectDocsPaths.DirectoryPath(workspace), ConfigName);
            if (!ProjectDocsPaths.RegularFileExists(path)) return new ProjectDocsConfig(Array.Empty<string>(), Array.Empty<string>());
            byte[] bytes;
            using (var file = ProjectDocsPaths.OpenRegularFile(path, FileShare.Read | FileShare.Delete))
                bytes = ProjectDocsPaths.ReadBounded(file, ConfigLimit, "ProjectDocsConfigError");
            if (string.IsNullOrWhiteSpace(new UTF8Encoding(false, true).GetString(bytes).TrimStart('\ufeff')))
                return new ProjectDocsConfig(Array.Empty<string>(), Array.Empty<string>());
            var root = ProjectDocsJson.Read(bytes);
            if (root.Elements().Any(item => item.Name != "version" && item.Name != "folders" && item.Name != "exclusions")
                || ProjectDocsJson.Text(root.Element("version"), "number") != "1")
                throw new FormatException("Invalid project documents configuration.");
            var folders = ReadStrings(root.Element("folders"), FolderLimit).Select(ProjectDocsPaths.Absolute)
                .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            // Unavailable folders remain visible so the user can remove them.
            var exclusions = root.Element("exclusions") == null ? Array.Empty<string>()
                : NormalizeExclusions(ReadStrings(root.Element("exclusions"), ExclusionLimit));
            return new ProjectDocsConfig(folders, exclusions);
        }

        private static string[] ReadStrings(XElement array, int maximum)
        {
            if ((string)array?.Attribute("type") != "array") throw new FormatException("Expected a JSON array.");
            var values = array.Elements("item").Select(item => ProjectDocsJson.Text(item, "string")).ToArray();
            if (values.Length > maximum || values.Any(value => string.IsNullOrWhiteSpace(value)))
                throw new FormatException("Invalid project documents array.");
            return values;
        }

        internal static string ValidateFolder(string path)
        {
            try { return ProjectDocsPaths.DirectoryPath(path); }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is ArgumentException || error is NotSupportedException)
            { throw new ProjectDocsException("ProjectDocsFolderError"); }
        }

        internal static string[] ParseExclusions(string text) => NormalizeExclusions(text.Split(new[] { '\r', '\n' }));

        private static string[] NormalizeExclusions(IEnumerable<string> lines)
        {
            var values = lines.Select(line => line.Trim()).Where(line => line.Length != 0).ToArray();
            if (values.Length > ExclusionLimit || values.Any(value => value.Length > PatternLimit || value.Any(char.IsControl)))
                throw new ProjectDocsException("ProjectDocsExclusionsError");
            return values;
        }

        internal static void Write(string workspace, IEnumerable<string> folders, IEnumerable<string> exclusions)
        {
            var directory = ProjectDocsPaths.DirectoryPath(workspace);
            var path = Path.Combine(directory, ConfigName);
            ProjectDocsPaths.RegularFileExists(path);
            var selected = folders.Select(ValidateFolder).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            if (selected.Length > FolderLimit) throw new ProjectDocsException("ProjectDocsFolderLimit");
            var patterns = NormalizeExclusions(exclusions);
            var root = ProjectDocsJson.Value("root", "object", new[]
            {
                ProjectDocsJson.Value("version", "number", 1),
                ProjectDocsJson.Value("folders", "array", selected.Select(folder => ProjectDocsJson.Value("item", "string", folder))),
                ProjectDocsJson.Value("exclusions", "array", patterns.Select(pattern => ProjectDocsJson.Value("item", "string", pattern)))
            });
            var temporary = Path.Combine(directory, ".project-docs-" + Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    using (var writer = JsonReaderWriterFactory.CreateJsonWriter(file, new UTF8Encoding(false), false, true))
                        root.WriteTo(writer);
                    if (file.Length > ConfigLimit) throw new ProjectDocsException("ProjectDocsConfigError");
                    file.Flush(true);
                }
                if (ProjectDocsPaths.RegularFileExists(path)) File.Replace(temporary, path, null);
                else File.Move(temporary, path);
            }
            finally
            {
                // Recheck the directory before touching the temporary name.
                ProjectDocsPaths.DirectoryPath(directory);
                File.Delete(temporary);
            }
        }
    }
}
