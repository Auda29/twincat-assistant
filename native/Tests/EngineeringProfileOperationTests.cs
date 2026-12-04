using TwinCatAssistant.Native;

internal static class EngineeringProfileOperationTests
{
    internal static int Run()
    {
        string[] read = ["session.ping", "session.describe", "project.association", "source.targets", "source.read",
            "ide.diagnostics.read", "ide.output.read"];
        string[] build = ["build.start", "operation.get", "operation.cancel", "diagnostics.read", "output.read"];
        string[] source = ["source.preview", "source.apply", "source.rollback", "source.journal", "source.create", "source.applyBatch"];
        string[] operations = [..read, ..build, ..source, "debug.context", "source.unknown", "build.unknown", "plc.write", ""];
        var checks = 0;
        foreach (var (profile, chat, allowed, approvals) in new (string, string, string[], string[])[]
        {
            ("analysis", "twincat-readonly", read, []),
            ("editor", "twincat-editor", [..read, ..build, ..source], ["build.start", "source.apply", "source.rollback", "source.create", "source.applyBatch"]),
            ("debug", "twincat-debug", [..read, ..build, "debug.context"], ["build.start"]),
            ("unknown", null, [], []),
        })
        {
            if (EngineeringProfileOperations.ChatProfile(profile) != chat) throw new InvalidOperationException(profile);
            checks++;
            if (EngineeringProfileOperations.AllowsOpenSourceRead(profile, enabled: true) != (chat != null)
                || EngineeringProfileOperations.AllowsOpenSourceRead(profile, enabled: false))
                throw new InvalidOperationException(profile + " unexpectedly authorized open PLC text buffers or attached ST editors");
            checks += 2;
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

    internal static async Task<int> RunRevocationAsync()
    {
        var checks = 0;
        foreach (var profile in new[] { "analysis", "editor", "debug" })
        {
            foreach (var acknowledged in new[] { false, true })
            {
                var stopped = false;
                var reply = new TaskCompletionSource<bool>();
                var attempts = 0;
                var revocation = EngineeringEditorRevocation.RevokeAsync(profile, (_, id, status, _) =>
                {
                    if (!Guid.TryParse(id, out _) || status != "editor-revoked") throw new InvalidOperationException("Invalid revoke command");
                    attempts++;
                    return reply.Task;
                }, () => false, () =>
                {
                    stopped = true;
                    return Task.CompletedTask;
                });
                if (stopped || attempts != 1) throw new InvalidOperationException(profile + " did not wait for the revoke result");
                reply.SetResult(acknowledged);
                await revocation;
                if (stopped != (!acknowledged && profile != "analysis"))
                    throw new InvalidOperationException(profile + " had an unexpected chat runtime shutdown after revocation");
                checks += 2;
            }
        }
        var stoppedOnDesync = false;
        await EngineeringEditorRevocation.RevokeAsync("analysis", (_, _, _, _) => Task.FromResult(false), () => true, () =>
        {
            stoppedOnDesync = true;
            return Task.CompletedTask;
        });
        if (!stoppedOnDesync) throw new InvalidOperationException("Analysis runtime remained active with a broken editor control channel");
        checks++;
        Console.WriteLine($"PASS Engineering revocation recovers from control desync and keeps Analysis alive on a synchronized broker refusal ({checks} checks)");
        return checks;
    }
}
