using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace TwinCatAssistant.Native
{
    internal sealed class SourceBatchItem
    {
        internal readonly string Target, Op, Section, Source, Revision, BeforeText, ProposedText, Baseline;
        internal readonly IReadOnlyDictionary<string, object> Creation;
        internal readonly int? ParentBatchIndex;

        internal SourceBatchItem(string target, string section, string source, string revision, string before,
            string proposed, string baseline)
        {
            Op = "edit"; Target = target; Section = section; Source = source; Revision = revision;
            BeforeText = before; ProposedText = proposed; Baseline = baseline;
        }

        internal SourceBatchItem(string target, Dictionary<string, object> creation, string baseline, int? parentBatchIndex)
        {
            Op = "create"; Target = target; Source = SourceApprovalPayload.AutomationSource;
            Creation = new System.Collections.ObjectModel.ReadOnlyDictionary<string, object>(creation);
            Baseline = baseline; ParentBatchIndex = parentBatchIndex;
        }
    }

    internal static class SourceApprovalPayload
    {
        private const int ReviewLimit = 1024 * 1024;
        internal const int SourceTextLimit = 65536;
        internal const string AutomationSource = "automationInterface", LiveBufferSource = "liveBuffer";

        private static JavaScriptSerializer ReviewJson()
        {
            return new JavaScriptSerializer { MaxJsonLength = ReviewLimit, RecursionLimit = 32 };
        }

        internal static string NormalizeSourceText(string text) { return text?.Replace("\r\n", "\n").Replace('\r', '\n'); }

        internal static IReadOnlyList<SourceBatchItem> ValidateBatch(Dictionary<string, object> args,
            string payload, string baselineDigest, string proposedDigest)
        {
            if (!EditorKeys(args, "operations", "approvalExpiresUtc") || !(args["operations"] is object[] operations)
                || operations.Length < 1 || operations.Length > 20 || string.IsNullOrEmpty(payload)
                || payload.Length > ReviewLimit || new UTF8Encoding(false, true).GetByteCount(payload) > ReviewLimit
                || EngineeringAction.HashRequest(payload) != proposedDigest) return null;

            var json = ReviewJson();
            object[] review;
            try { review = json.DeserializeObject(payload) as object[]; }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
            if (review == null || review.Length != operations.Length) return null;
            var items = new SourceBatchItem[operations.Length];
            var canonical = new object[items.Length];
            var baselines = new object[items.Length];
            var previews = new HashSet<Guid>();
            var editTargets = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var creations = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            for (var index = 0; index < items.Length; index++)
            {
                if (!(operations[index] is Dictionary<string, object> spec)
                    || !(review[index] is Dictionary<string, object> row)
                    || !row.TryGetValue("index", out var reviewIndex) || !Equals(reviewIndex, index)) return null;
                var op = EditorText(spec, "op", 6);
                var baseline = EditorText(row, "baselineDigest", 64);
                if (op == "edit")
                {
                    if (!EditorKeys(spec, "op", "previewId", "baselineDigest", "proposedDigest", "projectRevision")) return null;
                    var previewId = EditorText(row, "previewId", 36);
                    var objectId = EditorText(row, "objectId", 1024);
                    var section = EditorText(row, "section", 16);
                    var source = EditorText(row, "source", 32);
                    var proposed = EditorText(row, "proposedDigest", 64);
                    var revision = EditorText(row, "projectRevision", 64);
                    var before = EditorText(row, "beforeText", SourceTextLimit);
                    var after = EditorText(row, "proposedText", SourceTextLimit);
                    var parts = objectId?.Split('|');
                    if (!EditorUuid(previewId) || !Guid.TryParseExact(EditorText(spec, "previewId", 36), "D", out var requestedId)
                        || requestedId.ToString("D") != previewId || !previews.Add(requestedId)
                        || parts == null || parts.Any(string.IsNullOrWhiteSpace)
                        || !((parts.Length == 2 && source == AutomationSource) || (parts.Length == 3 && source == LiveBufferSource))
                        || (section != "declaration" && section != "implementation") || !editTargets.Add(objectId + "|" + section)
                        || !EngineeringAction.IsDigest(baseline) || !Equals(baseline, spec["baselineDigest"])
                        || !EngineeringAction.IsDigest(proposed) || !Equals(proposed, spec["proposedDigest"])
                        || !EngineeringAction.IsDigest(revision) || !Equals(revision, spec["projectRevision"])
                        || before == null || after == null || before.IndexOf('\0') >= 0 || after.IndexOf('\0') >= 0) return null;

                    items[index] = new SourceBatchItem(objectId, section, source, revision, before, after, baseline);
                    canonical[index] = new { index, op, previewId, objectId, section, source, baselineDigest = baseline,
                        proposedDigest = proposed, projectRevision = revision, beforeText = before, proposedText = after };
                }
                else if (op == "create")
                {
                    var targetPath = EditorText(row, "targetPath", 512);
                    var kind = EditorText(row, "kind", 16);
                    var creation = NormalizeCreation(spec, targetPath, kind, "op");
                    if (creation == null || creations.ContainsKey(targetPath)
                        || !row.TryGetValue("baselineDigest", out var rawBaseline) || (rawBaseline != null && !EngineeringAction.IsDigest(baseline))
                        || !row.TryGetValue("parentBatchIndex", out var rawParent) || (rawParent != null && !(rawParent is int))) return null;
                    var parentBatchIndex = (int?)rawParent;
                    var parentPath = (string)creation["parentPath"];
                    var member = kind == "method" || kind == "action" || kind == "property";
                    if (member && creations.TryGetValue(parentPath, out var ownerIndex))
                    {
                        var owner = items[ownerIndex];
                        var ownerKind = (string)owner.Creation["kind"];
                        if (parentBatchIndex != ownerIndex || baseline != null || owner.Target != parentPath
                            || (ownerKind != "fb" && ownerKind != "prg")) return null;
                    }
                    else if (parentBatchIndex != null || member != (baseline != null)) return null;

                    creations.Add(targetPath, index);
                    items[index] = new SourceBatchItem(targetPath, creation, baseline, parentBatchIndex);
                    canonical[index] = new { index, op, targetPath, parentPath, name = creation["name"], kind,
                        returnType = creation["returnType"], access = creation["access"], createGet = creation["createGet"],
                        createSet = creation["createSet"], declarationText = creation["declarationText"],
                        implementationText = creation["implementationText"], baselineDigest = baseline, parentBatchIndex };
                }
                else return null;

                var item = items[index];
                baselines[index] = new { index, op, target = item.Target, baselineDigest = item.Baseline,
                    parentBatchIndex = item.ParentBatchIndex };
            }

            return json.Serialize(canonical) == payload && EngineeringAction.HashRequest(json.Serialize(baselines)) == baselineDigest
                ? Array.AsReadOnly(items) : null;
        }

        internal static bool IsDefiniteBatchFailure(string status)
        {
            return status == "conflict" || status == "refused" || status == "unsupported";
        }

        internal static int VerifyBatchReceipt(Guid id, IReadOnlyList<SourceBatchItem> items, string status, object result)
        {
            var success = status == "succeeded";
            if (!success && !IsDefiniteBatchFailure(status)) throw new InvalidOperationException("Unknown source batch outcome.");
            // Some refusals, such as an expiry before execution, have no receipt.
            if (!success && result == null) return 0;
            if (!(result is Dictionary<string, object> receipt)
                || EditorText(receipt, "batchOperationId", 36) != id.ToString("D")
                || !receipt.TryGetValue("totalCount", out var total) || !Equals(total, items.Count)
                || !receipt.TryGetValue("appliedCount", out var count) || !(count is int applied)
                || applied < 0 || (success ? applied != items.Count : applied >= items.Count)
                || !receipt.TryGetValue("failedIndex", out var failed) || (success ? failed != null : !Equals(failed, applied))
                || !receipt.TryGetValue("results", out var results) || !(results is object[] rows) || rows.Length != items.Count)
                throw new InvalidOperationException("Unverified source batch receipt.");

            for (var index = 0; index < rows.Length; index++)
            {
                var expectedStatus = index < applied ? "succeeded" : index == applied ? status : "skipped";
                if (!(rows[index] is Dictionary<string, object> row)
                    || !row.TryGetValue("index", out var reportedIndex) || !Equals(reportedIndex, index)
                    || EditorText(row, "op", 6) != items[index].Op || EditorText(row, "status", 32) != expectedStatus)
                    throw new InvalidOperationException("Unverified source batch item receipt.");
            }
            return applied;
        }

        internal static Dictionary<string, object> ValidateSourceCreation(Dictionary<string, object> args,
            string target, string kind, string payload, string digest)
        {
            var creation = NormalizeCreation(args, target, kind, "approvalExpiresUtc");
            return creation != null && payload == ReviewJson().Serialize(creation)
                && EngineeringAction.HashRequest(payload) == digest ? creation : null;
        }

        private static Dictionary<string, object> NormalizeCreation(Dictionary<string, object> args,
            string target, string kind, string extraKey)
        {
            var parent = EditorText(args, "parentPath", 512);
            var name = EditorText(args, "name", 64);
            var returnType = EditorText(args, "returnType", 64);
            var access = EditorText(args, "access", 16);
            var declaration = EditorText(args, "declarationText", SourceTextLimit);
            var implementation = EditorText(args, "implementationText", SourceTextLimit);
            var hasGet = args.TryGetValue("createGet", out var get);
            var hasSet = args.TryGetValue("createSet", out var set);
            var memberWithAccess = kind == "method" || kind == "property";
            if (!EngineeringAction.IsCreateKind(kind) || kind != EditorText(args, "kind", 16)
                || !EditorTreePath(target) || !EditorTreePath(parent) || !EditorSourceIdentifier(name) || target != parent + "^" + name
                || args.Keys.Except(new[] { "parentPath", "name", "kind", "returnType", "access", "createGet", "createSet",
                    "declarationText", "implementationText", extraKey }, StringComparer.Ordinal).Any()
                || (args.ContainsKey("returnType") ? (!memberWithAccess && kind != "fun") || !EditorSourceIdentifier(returnType) : kind == "fun" || kind == "property")
                || (args.ContainsKey("access") && (!memberWithAccess || (access != "PUBLIC" && access != "PRIVATE" && access != "PROTECTED" && access != "INTERNAL")))
                || ((hasGet || hasSet) && kind != "property") || (hasGet && !(get is bool)) || (hasSet && !(set is bool))
                || (args.ContainsKey("declarationText") && (kind == "action" || declaration == null || declaration.IndexOf('\0') >= 0))
                || (args.ContainsKey("implementationText") && (kind == "dut_struct" || kind == "gvl" || kind == "property"
                    || implementation == null || implementation.IndexOf('\0') >= 0))
                || ((Equals(get, true) || Equals(set, true)) && !EditorTreePath(target + "^Get"))) return null;

            return new Dictionary<string, object> {
                { "parentPath", parent }, { "name", name }, { "kind", kind }, { "returnType", returnType },
                { "access", memberWithAccess ? access ?? "PUBLIC" : null },
                { "createGet", Equals(get, true) }, { "createSet", Equals(set, true) },
                { "declarationText", NormalizeSourceText(declaration) },
                { "implementationText", NormalizeSourceText(implementation) }
            };
        }

        private static bool EditorSourceIdentifier(string value)
        { return value != null && Regex.IsMatch(value, @"\A[A-Za-z_][A-Za-z0-9_]{0,63}\z", RegexOptions.CultureInvariant); }

        internal static bool EditorTreePath(string value)
        {
            return !string.IsNullOrEmpty(value) && value.Length <= 512 && value.Count(c => c == '^') < 32
                && value.Split('^').All(part => part.Length > 0 && part.Trim() == part && part != "." && part != ".."
                    && part.IndexOfAny(new[] { '\\', '/', ':', '|' }) < 0 && !part.Any(char.IsControl));
        }

        internal static bool EditorKeys(Dictionary<string, object> obj, params string[] names) { return obj != null && obj.Count == names.Length && names.All(obj.ContainsKey); }
        internal static string EditorText(Dictionary<string, object> obj, string key, int max) { object value; var text = obj != null && obj.TryGetValue(key, out value) ? value as string : null; return text != null && text.Length <= max ? text : null; }
        internal static bool EditorUuid(string value) { Guid id; return Guid.TryParseExact(value, "D", out id) && id != Guid.Empty && value == id.ToString("D"); }
    }
}
