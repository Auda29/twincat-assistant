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
        internal readonly string PreviewId, ProposedDigest;
        internal readonly IReadOnlyDictionary<string, object> Creation;
        internal readonly int? ParentBatchIndex;

        internal SourceBatchItem(string previewId, string target, string section, string source, string revision,
            string before, string proposed, string baseline, string proposedDigest)
        {
            Op = "edit"; Target = target; Section = section; Source = source; Revision = revision;
            BeforeText = before; ProposedText = proposed; Baseline = baseline;
            PreviewId = previewId; ProposedDigest = proposedDigest;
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
        private static readonly HashSet<string> ElementaryTypes = Words(
            @"BIT BOOL BYTE WORD DWORD LWORD SINT USINT INT UINT DINT UDINT LINT ULINT REAL LREAL
              STRING WSTRING TIME LTIME DATE DATE_AND_TIME DT TIME_OF_DAY TOD PVOID UXINT XINT XWORD
              LDATE LDATE_AND_TIME LDT LTIME_OF_DAY LTOD");
        // Keep the IEC and TwinCAT keywords in sync with AutomationSourceCreation.
        private static readonly HashSet<string> Keywords = Words(
            @"ABS ABSTRACT ACOS ACTION ADD ADR AND AND_THEN ANDN ANY ANY_BIT ANY_DATE ANY_DERIVED ANY_ELEMENTARY ANY_INT
              ANY_MAGNITUDE ANY_NUM ANY_REAL ANY_SIGNED ANY_STRING ANY_UNSIGNED ARRAY ASIN AT ATAN BITADR BY
              CAL CALC CALCN CASE CLASS CONFIGURATION CONSTANT CONTINUE COS CYCLE DELETE DIV DO ELSE ELSIF
              END_ACTION END_CASE END_CLASS END_CONFIGURATION END_FOR END_FUNCTION END_FUNCTION_BLOCK
              END_IF END_INTERFACE END_METHOD END_NAMESPACE END_PROGRAM END_PROPERTY END_REPEAT END_RESOURCE
              END_STEP END_STRUCT END_TRANSITION END_TYPE END_UNION END_VAR END_WHILE EQ EXIT EXP EXPT
              EXTENDS FALSE FINAL FOR FUNCTION FUNCTION_BLOCK GE GT IF IMPLEMENTS INDEXOF INITIAL_STEP
              INTERFACE INTERNAL JMP JMPC JMPCN LD LDN LE LN LOG LT MAX METHOD MIN MOD MOVE MUL MUX NAMESPACE
              NE NEW NON_RETAIN NOT NULL OF ON OR OR_ELSE ORN OVERRIDE PARAMS PERSISTENT POINTER PRIVATE PROGRAM
              PROPERTY PROTECTED PUBLIC R READ_ONLY READ_WRITE REFERENCE REPEAT RESOURCE RET RETAIN RETC
              RETCN RETURN ROL ROR S SEL SHL SHR SIN SIZEOF SQRT ST STEP STN STRUCT SUB SUPER TAN TASK
              THEN THIS TO TRANSITION TRUE TRUNC TYPE UNION UNTIL VAR VAR_ACCESS VAR_CONFIG VAR_EXTERNAL
              VAR_GLOBAL VAR_INST VAR_IN_OUT VAR_INPUT VAR_OUTPUT VAR_STAT VAR_TEMP WHILE WITH XOR XORN
              __CATCH __DELETE __ENDTRY __FINALLY __ISVALIDREF __NEW __QUERYINTERFACE __QUERYPOINTER __TRY __UXINT __XINT __XWORD");

        private static HashSet<string> Words(string values)
        {
            return new HashSet<string>(values.Split((char[])null, StringSplitOptions.RemoveEmptyEntries), StringComparer.OrdinalIgnoreCase);
        }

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

                    items[index] = new SourceBatchItem(previewId, objectId, section, source, revision, before, after, baseline, proposed);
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

        internal static int VerifyBatchReceipt(Guid id, IReadOnlyList<SourceBatchItem> items, Dictionary<string, object> envelope)
        {
            var status = EditorText(envelope, "status", 32);
            var success = status == "succeeded";
            if (!success && !IsDefiniteBatchFailure(status)) throw new InvalidOperationException("Unknown source batch outcome.");
            envelope.TryGetValue("result", out var result);
            // MCP rejects build evidence on source responses.
            if (envelope.ContainsKey("buildOperationId")
                || (envelope.TryGetValue("provenance", out var provenance) && provenance is Dictionary<string, object> observed
                    && observed.ContainsKey("buildOperationId"))
                || (envelope.TryGetValue("output", out var output) && output != null)
                || (envelope.TryGetValue("diagnostics", out var diagnostics)
                    && (!(diagnostics is object[] entries) || entries.Length != 0)))
                throw new InvalidOperationException("Unexpected build evidence in source batch response.");
            // The provider checks expiry again after approval and before execution.
            if (result == null && status == "refused" && EditorText(envelope, "error", 64) == "approval_expired") return 0;
            if (!(result is Dictionary<string, object> receipt)
                || receipt.ContainsKey("buildOperationId")
                || EditorText(receipt, "batchOperationId", 36) != id.ToString("D")
                || !receipt.TryGetValue("totalCount", out var total) || !Equals(total, items.Count)
                || !receipt.TryGetValue("appliedCount", out var count) || !(count is int applied)
                || applied < 0 || (success ? applied != items.Count : applied >= items.Count)
                || !receipt.TryGetValue("failedIndex", out var failed) || (success ? failed != null : !Equals(failed, applied))
                || !receipt.TryGetValue("results", out var results) || !(results is object[] rows) || rows.Length != items.Count)
                throw new InvalidOperationException("Unverified source batch receipt.");

            var journals = new HashSet<string>(StringComparer.Ordinal);
            var xmlPostImages = new Dictionary<string, string>(StringComparer.Ordinal);
            for (var index = 0; index < rows.Length; index++)
            {
                var item = items[index];
                var expectedStatus = index < applied ? "succeeded" : index == applied ? status : "skipped";
                if (!(rows[index] is Dictionary<string, object> row)
                    || !row.TryGetValue("index", out var reportedIndex) || !Equals(reportedIndex, index)
                    || EditorText(row, "op", 6) != item.Op || EditorText(row, "status", 32) != expectedStatus)
                    throw new InvalidOperationException("Unverified source batch item receipt.");

                row.TryGetValue("journalOperationId", out var journal);
                if (journal != null && (!EditorUuid(journal as string) || !journals.Add((string)journal)))
                    throw new InvalidOperationException("Invalid or duplicate source batch journal.");

                if (item.Op == "create")
                {
                    if (EditorText(row, "targetPath", 512) != item.Target || !Equals(EditorText(row, "kind", 16), item.Creation["kind"]))
                        throw new InvalidOperationException("Unverified source batch creation receipt.");
                    continue;
                }

                var baseline = EditorText(row, "baselineDigest", 64);
                var proposed = EditorText(row, "proposedDigest", 64);
                if (EditorText(row, "previewId", 36) != item.PreviewId
                    || (row.TryGetValue("objectId", out var objectId) && !Equals(objectId, item.Target))
                    || (row.TryGetValue("source", out var source) && !Equals(source, item.Source))
                    || (row.TryGetValue("section", out var section) && !Equals(section, item.Section))
                    || (row.ContainsKey("baselineDigest") && !EngineeringAction.IsDigest(baseline))
                    || (row.ContainsKey("proposedDigest") && !EngineeringAction.IsDigest(proposed)))
                    throw new InvalidOperationException("Unverified source batch edit receipt.");
                if (expectedStatus != "succeeded") continue;
                if (journal == null || baseline == null || proposed == null)
                    throw new InvalidOperationException("Missing source batch edit evidence.");

                // MCP uses receipt object IDs to chain whole-buffer hashes for XML edits.
                string file = null, predecessor = null;
                if (item.Source == LiveBufferSource)
                {
                    if (source == null || objectId == null)
                        throw new InvalidOperationException("Missing live buffer receipt identity.");
                    file = AsciiLower(item.Target.Split('|')[0]);
                    xmlPostImages.TryGetValue(file, out predecessor);
                }
                if (baseline != (predecessor ?? item.Baseline) || (predecessor == null && proposed != item.ProposedDigest))
                    throw new InvalidOperationException("Source batch edit receipt digest mismatch.");
                if (file != null) xmlPostImages[file] = proposed;
            }
            return applied;
        }

        // Ordinal equality after ASCII folding implies equality after MCP's JavaScript toLowerCase().
        private static string AsciiLower(string value)
        {
            var chars = value.ToCharArray();
            for (int i = 0; i < chars.Length; i++)
            {
                if (chars[i] >= 'A' && chars[i] <= 'Z')
                    chars[i] = (char)(chars[i] + ('a' - 'A'));
            }
            return new string(chars);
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
                || !EditorTreePath(target) || !EditorTreePath(parent) || !ValidSourceName(name) || target != parent + "^" + name
                || args.Keys.Except(new[] { "parentPath", "name", "kind", "returnType", "access", "createGet", "createSet",
                    "declarationText", "implementationText", extraKey }, StringComparer.Ordinal).Any()
                || (args.ContainsKey("returnType") ? (!memberWithAccess && kind != "fun") || !ValidSourceReturnType(returnType) : kind == "fun" || kind == "property")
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

        private static bool ValidSourceName(string value)
        { return EditorSourceIdentifier(value) && !Keywords.Contains(value) && !ElementaryTypes.Contains(value); }

        private static bool ValidSourceReturnType(string value)
        { return EditorSourceIdentifier(value) && (ElementaryTypes.Contains(value) || !Keywords.Contains(value)); }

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
