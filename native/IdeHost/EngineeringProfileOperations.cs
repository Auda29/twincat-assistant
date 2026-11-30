namespace TwinCatAssistant.Native
{
    internal static class EngineeringProfileOperations
    {
        internal static string ChatProfile(string profile)
        {
            switch (profile)
            {
                case "analysis": return "twincat-readonly";
                case "editor": return "twincat-editor";
                case "debug": return "twincat-debug";
                default: return null;
            }
        }

        internal static bool Allows(string profile, string operation)
        {
            if (ChatProfile(profile) == null) return false;
            switch (operation)
            {
                case "session.ping":
                case "session.describe":
                case "project.association":
                case "source.targets":
                case "source.read":
                case "ide.diagnostics.read":
                case "ide.output.read":
                    return true;
                case "build.start":
                case "operation.get":
                case "operation.cancel":
                case "diagnostics.read":
                case "output.read":
                    return profile == "editor" || profile == "debug";
                case "debug.context":
                    return profile == "debug";
                case "source.preview":
                case "source.apply":
                case "source.rollback":
                case "source.journal":
                case "source.create":
                    return profile == "editor";
                default:
                    return false;
            }
        }

        internal static bool AllowsOpenSourceRead(string profile, bool enabled)
        {
            return enabled && Allows(profile, "source.read");
        }

        internal static bool AllowsApproval(string profile, string operation)
        {
            if (operation == "build.start") return profile == "editor" || profile == "debug";
            return profile == "editor" && (operation == "source.apply" || operation == "source.rollback" || operation == "source.create");
        }
    }
}
