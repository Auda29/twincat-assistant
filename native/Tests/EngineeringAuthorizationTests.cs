using TwinCatAssistant.Native;

internal static class EngineeringAuthorizationTests
{
    internal static int Run()
    {
        var now = DateTime.UtcNow;
        var binding = new EngineeringBinding(Guid.NewGuid(), 42, now, @"C:\synthetic\a.sln", @"C:\synthetic\a.plcproj", "1");
        var other = new EngineeringBinding(binding.SessionId, 42, now, binding.SolutionFile, binding.ProjectFile, "2");
        var digest = EngineeringAction.HashRequest("{\"operation\":\"build.start\"}");
        var approval = new EngineeringAction(binding, Guid.NewGuid(), "build.start", null, null, null, null, now.AddSeconds(30), digest, null, null);
        var store = new EngineeringAuthorization();
        var count = 0;
        void Check(bool value, string name) { if (!value) throw new Exception(name); count++; }
        Check(!store.Consume(approval, binding, now), "Unapproved operation refused");
        store.Grant(approval, now);
        Check(store.Consume(approval, binding, now), "Exact user-approved operation accepted");
        Check(!store.Consume(approval, binding, now), "Approval cannot be replayed");
        store.Grant(approval, now);
        Check(!store.Consume(approval, other, now), "Same paths with changed epoch refused");
        store.Grant(approval, now);
        Check(!store.Consume(approval, binding, now.AddSeconds(30)), "Expired approval refused");
        store.Grant(approval, now); store.Revoke();
        Check(!store.Consume(approval, binding, now), "Close/rebind revocation refused");
        var apply = new EngineeringAction(binding, Guid.NewGuid(), "source.apply", "POU:A/M:M", "implementation", "preview1", null, now.AddSeconds(30), digest, digest, digest);
        var substituted = new EngineeringAction(binding, apply.OperationId, "source.apply", "POU:B/M:M", "implementation", "preview1", null, apply.ExpiresUtc, digest, digest, digest);
        store.Grant(apply, now);
        Check(!store.Consume(substituted, binding, now), "Identical content in a different member refused");
        Check(!store.Consume(apply, binding, now), "Mismatch consumes pending approval");
        store.Grant(apply, now);
        var changedRequest = new EngineeringAction(binding, apply.OperationId, apply.Operation, apply.TargetObjectId, apply.Section, apply.PreviewId, null, apply.ExpiresUtc, EngineeringAction.HashRequest("different bytes"), digest, digest);
        Check(!store.Consume(changedRequest, binding, now), "Changed request bytes refused");
        store.Grant(apply, now);
        var reopened = new EngineeringBinding(Guid.NewGuid(), binding.IdePid, binding.IdeStartedUtc, binding.SolutionFile, binding.ProjectFile, binding.ContextEpoch);
        Check(!store.Consume(apply, reopened, now), "Same project with new session refused");
        Check(EngineeringAction.HashRequest("é") != EngineeringAction.HashRequest("e"), "Digest binds exact UTF8 bytes");
        try { store.Grant(new EngineeringAction(binding, Guid.NewGuid(), "build.start", null, null, null, null, now.AddMinutes(3), digest, null, null), now); throw new Exception("Overlong approval accepted"); }
        catch (ArgumentException) { count++; }
        EngineeringAction Create(string kind, string target = "POUs^FB_Test", string preview = null,
            string journal = null, string baseline = EngineeringAction.EmptyDigest, string proposed = null)
        {
            return new EngineeringAction(binding, Guid.NewGuid(), "source.create", target, kind, preview, journal,
                now.AddSeconds(30), digest, baseline, proposed ?? digest);
        }
        foreach (var kind in new[] { "fb", "prg", "fun", "method", "action", "property", "dut_struct", "gvl" })
        {
            var creation = Create(kind);
            store.Grant(creation, now);
            Check(store.Consume(creation, binding, now) && !store.Consume(creation, binding, now), "Creation is one-shot for " + kind);
        }
        foreach (var invalid in new Action[] {
            () => Create("dut"), () => Create("fb", target: " "), () => Create("fb", preview: ""),
            () => Create("fb", journal: "journal"), () => Create("fb", baseline: digest), () => Create("fb", proposed: "invalid"),
            () => new EngineeringAction(binding, Guid.NewGuid(), "source.apply", "target", "implementation", "preview", "journal", now, digest, digest, digest),
            () => new EngineeringAction(binding, Guid.NewGuid(), "source.rollback", "target", "implementation", null, "journal", now, digest, digest, digest),
            () => new EngineeringAction(binding, Guid.NewGuid(), "source.rollback", "target", "implementation", "preview", null, now, digest, digest, digest),
        })
        {
            try { invalid(); throw new Exception("Invalid source action accepted"); }
            catch (ArgumentException) { count++; }
        }
        var unresolved = new EngineeringOperationGuard();
        var build = Guid.NewGuid();
        Check(unresolved.TryBegin(build), "First native operation reserves the guard");
        Check(unresolved.HasUnresolved && unresolved.OperationId == build, "Operation remains unresolved until terminal evidence");
        Check(!unresolved.TryBegin(Guid.NewGuid()), "A new session cannot bypass unresolved work");
        Check(!unresolved.Reconcile(Guid.NewGuid()) && unresolved.OperationId == build, "Unrelated terminal evidence cannot clear the guard");
        Check(unresolved.Reconcile(build) && !unresolved.HasUnresolved, "Exact terminal evidence clears the guard");
        Check(unresolved.TryBegin(Guid.NewGuid()), "A later operation can start after reconciliation");

        var sourceGuard = new EngineeringOperationGuard();
        var create = Create("fb");
        var recovery = new EngineeringSourceCreation(create.OperationId, binding.ProjectFile, create.TargetObjectId);
        Check(sourceGuard.TryBegin(create.OperationId, recovery), "Source creation reserves the guard");
        Check(sourceGuard.UnknownSourceCreation == null && !sourceGuard.AcknowledgeSourceCreation(recovery, true),
            "Recovery cannot acknowledge an in-flight creation");
        sourceGuard.MarkSourceCreationUnknown(Guid.NewGuid());
        Check(sourceGuard.UnknownSourceCreation == null, "An unrelated failure cannot mark the creation unknown");
        sourceGuard.MarkSourceCreationUnknown(create.OperationId);
        var inspected = sourceGuard.UnknownSourceCreation;
        Check(inspected.OperationId == create.OperationId && inspected.ProjectFile == binding.ProjectFile
            && inspected.TargetPath == create.TargetObjectId, "Recovery exposes the exact operation, project and target");
        Check(!sourceGuard.TryBegin(apply.OperationId) && !sourceGuard.AcknowledgeSourceCreation(inspected, false)
            && sourceGuard.HasUnresolved, "Cancelling recovery keeps source changes blocked");
        Check(!sourceGuard.AcknowledgeSourceCreation(new EngineeringSourceCreation(create.OperationId, binding.ProjectFile, "POUs^Other"), true),
            "Recovery requires the exact inspected creation");
        Check(sourceGuard.AcknowledgeSourceCreation(inspected, true) && !sourceGuard.HasUnresolved
            && sourceGuard.UnknownSourceCreation == null, "Explicit acknowledgment clears the unknown outcome guard");
        Check(sourceGuard.TryBegin(apply.OperationId) && !sourceGuard.AcknowledgeSourceCreation(inspected, true)
            && sourceGuard.OperationId == apply.OperationId, "Stale confirmation cannot clear a later operation");
        var next = Create("fb");
        sourceGuard.Reconcile(apply.OperationId);
        Check(sourceGuard.TryBegin(next.OperationId, new EngineeringSourceCreation(next.OperationId, binding.ProjectFile, next.TargetObjectId))
            && sourceGuard.Reconcile(next.OperationId), "Terminal result clears in-flight creation");
        sourceGuard.MarkSourceCreationUnknown(next.OperationId);
        Check(sourceGuard.UnknownSourceCreation == null, "A late failure cannot reopen a resolved creation");

        EngineeringAction Batch(string target, string section = "batch", string preview = null, string journal = null,
            string request = null, string baseline = null, string proposed = null)
        {
            return new EngineeringAction(binding, Guid.NewGuid(), "source.applyBatch", target, section, preview, journal,
                now.AddSeconds(30), request ?? digest, baseline ?? digest, proposed ?? digest);
        }
        var batch = Batch(binding.ProjectFile);
        store.Grant(batch, now);
        Check(store.Consume(batch, binding, now) && !store.Consume(batch, binding, now), "Batch approval is one-shot");
        foreach (var invalid in new Action[] {
            () => Batch(" "), () => Batch(binding.ProjectFile, section: "implementation"),
            () => Batch(binding.ProjectFile, preview: ""), () => Batch(binding.ProjectFile, journal: ""),
            () => Batch(binding.ProjectFile, request: "invalid"), () => Batch(binding.ProjectFile, baseline: ""),
            () => Batch(binding.ProjectFile, proposed: digest.ToUpperInvariant()),
        })
        {
            try { invalid(); throw new Exception("Invalid batch action accepted"); }
            catch (ArgumentException) { count++; }
        }
        var targets = new[] { "POUs^FB_New", "POUs^Main [implementation]" };
        var batchRecovery = new EngineeringSourceBatch(batch.OperationId, binding.ProjectFile, targets);
        Check(sourceGuard.TryBegin(batch.OperationId, sourceBatch: batchRecovery)
            && !sourceGuard.AcknowledgeSourceBatch(batchRecovery, true), "In-flight batch cannot be acknowledged");
        sourceGuard.MarkSourceBatchUnknown(Guid.NewGuid());
        Check(sourceGuard.UnknownSourceBatch == null, "An unrelated operation cannot mark the batch unknown");
        sourceGuard.MarkSourceBatchUnknown(batch.OperationId);
        var unknownBatch = sourceGuard.UnknownSourceBatch;
        Check(unknownBatch == batchRecovery && unknownBatch.ProjectFile == binding.ProjectFile && unknownBatch.Targets.SequenceEqual(targets)
            && sourceGuard.UnknownSourceCreation == null, "Batch recovery keeps the project and ordered targets");
        Check(!sourceGuard.TryBegin(Guid.NewGuid()) && !sourceGuard.Reconcile(batch.OperationId)
            && !sourceGuard.AcknowledgeSourceBatch(unknownBatch, false)
            && !sourceGuard.AcknowledgeSourceBatch(new EngineeringSourceBatch(batch.OperationId, binding.ProjectFile, targets), true),
            "Unknown batch stays blocked until the exact inspection is confirmed");
        Check(sourceGuard.AcknowledgeSourceBatch(unknownBatch, true) && sourceGuard.UnknownSourceBatch == null
            && !sourceGuard.HasUnresolved, "Acknowledgment clears batch recovery");
        var later = Batch(binding.ProjectFile);
        Check(sourceGuard.TryBegin(later.OperationId, sourceBatch: new EngineeringSourceBatch(later.OperationId, binding.ProjectFile, targets))
            && !sourceGuard.AcknowledgeSourceBatch(unknownBatch, true) && sourceGuard.Reconcile(later.OperationId),
            "Known terminal batch result clears its guard, while stale acknowledgment has no effect");
        return count;
    }
}
