using System;
using System.Collections.Generic;

namespace TwinCatAssistant.Native
{
    internal static class NativeKnowledgeInventory
    {
        internal const string LegacyLauncher = "runtime/mcp/knowledge/twincat-knowledge.exe";
        internal const string EmbeddedPython = "runtime/mcp/knowledge/python/python.exe";
        internal const string Module = "runtime/mcp/knowledge/site-packages/twincat_knowledge/__main__.py";

        internal static string[] RequiredEntries(IEnumerable<string> paths)
        {
            var entries = new HashSet<string>(paths, StringComparer.Ordinal);
            // Launcher-era packages also included the interpreter and module.
            if (entries.Contains(LegacyLauncher))
                return new[] { LegacyLauncher };
            if (entries.Contains(EmbeddedPython) && entries.Contains(Module))
                return new[] { EmbeddedPython, Module };
            throw new InvalidOperationException("Invalid packaged Knowledge inventory.");
        }
    }
}
