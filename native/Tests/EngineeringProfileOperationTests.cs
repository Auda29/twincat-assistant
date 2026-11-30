using TwinCatAssistant.Native;

internal static class EngineeringProfileOperationTests
{
    internal static int Run()
    {
        string[] read = ["session.ping", "session.describe", "project.association", "source.targets", "source.read",
            "ide.diagnostics.read", "ide.output.read"];
        string[] build = ["build.start", "operation.get", "operation.cancel", "diagnostics.read", "output.read"];
        string[] source = ["source.preview", "source.apply", "source.rollback", "source.journal", "source.create"];
        string[] operations = [..read, ..build, ..source, "debug.context", "source.unknown", "build.unknown", "plc.write", ""];
        var checks = 0;
        foreach (var (profile, chat, allowed, approvals) in new (string, string, string[], string[])[]
        {
            ("analysis", "twincat-readonly", read, []),
            ("editor", "twincat-editor", [..read, ..build, ..source], ["build.start", "source.apply", "source.rollback", "source.create"]),
            ("debug", "twincat-debug", [..read, ..build, "debug.context"], ["build.start"]),
            ("unknown", null, [], []),
        })
        {
            if (EngineeringProfileOperations.ChatProfile(profile) != chat) throw new InvalidOperationException(profile);
            checks++;
            foreach (var operation in operations)
            {
                if (EngineeringProfileOperations.Allows(profile, operation) != allowed.Contains(operation)
                    || EngineeringProfileOperations.AllowsApproval(profile, operation) != approvals.Contains(operation))
                    throw new InvalidOperationException(profile + " unexpectedly classified " + operation);
                checks += 2;
            }
        }
        Console.WriteLine($"PASS Engineering profile dispatch and approval allowlists ({checks} checks)");
        return checks;
    }
}
