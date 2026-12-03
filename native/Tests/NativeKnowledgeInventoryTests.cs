using TwinCatAssistant.Native;

internal static class NativeKnowledgeInventoryTests
{
    internal static int Run()
    {
        var direct = new[] { NativeKnowledgeInventory.EmbeddedPython, NativeKnowledgeInventory.Module };
        var launcher = new[] { NativeKnowledgeInventory.LegacyLauncher };
        var legacy = launcher.Concat(direct).ToArray();
        foreach (var (paths, expected) in new[] { (legacy, launcher), (direct, direct), (legacy, launcher) })
        {
            if (!NativeKnowledgeInventory.RequiredEntries(paths).SequenceEqual(expected))
                throw new InvalidOperationException("Knowledge entry differs after upgrade or rollback.");
        }
        foreach (var paths in new[] { direct[..1], Array.Empty<string>(), new[] { "external/python.exe", NativeKnowledgeInventory.Module } })
        {
            try { NativeKnowledgeInventory.RequiredEntries(paths); }
            catch (InvalidOperationException) { continue; }
            throw new InvalidOperationException("Unexpected Knowledge entry accepted.");
        }
        return 6;
    }
}
