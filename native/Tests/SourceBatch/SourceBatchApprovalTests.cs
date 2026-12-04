using System;
using System.Collections.Generic;
using System.Linq;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using TwinCatAssistant.Native;

internal static class SourceBatchApprovalTests
{
    private const string Project = @"C:\fixture\PLC.plcproj";
    private const string ObjectId = @"C:\fixture\POUs\Main.TcPOU|POUs^Main";
    private const string Owner = "POUs^FB_Staged";
    private const string ExistingOwner = "POUs^FB_Existing";
    private const string Preview = "f1b18e06-9d5a-49e3-bffe-341f96165432";
    private const string OtherPreview = "22f6e1d7-ae09-4a56-a91d-937c52138ac2";
    private const string Code = "x := 'ä<&>'; // staged\n";
    private static readonly string Baseline = new string('a', 64);
    private static readonly string Proposed = new string('b', 64);
    private static readonly string Revision = new string('c', 64);
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    private static int checks;

    [STAThread]
    private static void Main()
    {
        VerifyPayload();
        VerifyReceipts();
        VerifyDialog();
        Console.WriteLine($"PASS {checks} native batch payload, receipt and WPF checks");
    }

    private static void VerifyPayload()
    {
        var fixture = Fixture();
        var accepted = fixture.Verify();
        Check(accepted?.Count == 4 && accepted[0].Target == ObjectId && accepted[0].ProposedText == Code
            && accepted[0].PreviewId == Preview && accepted[0].ProposedDigest == Proposed,
            "Ordered edit content survives the exact provider payload");
        Check(accepted[2].ParentBatchIndex == 1 && accepted[2].Baseline == null && Equals(accepted[2].Creation["access"], "PUBLIC")
            && Equals(accepted[2].Creation["createGet"], true) && Equals(accepted[2].Creation["createSet"], false),
            "Staged owner and normalized creation defaults");
        Check(accepted[3].ParentBatchIndex == null && accepted[3].Baseline == Baseline, "Existing owner fingerprint");
        Check(fixture.Payload.Contains(@"\u0027ä\u003c\u0026\u003e\u0027"), "Framework serializer escapes the protocol characters");
        Check(fixture.Verify(proposed: Baseline) == null && fixture.Verify(baseline: Proposed) == null, "Both digests are required");
        Check(fixture.Verify(payload: fixture.Payload + "\n") == null, "Reject alternate JSON whitespace with a matching payload hash");
        Check(fixture.Verify(payload: fixture.Payload.Replace("\"index\":0,\"op\":\"edit\"", "\"op\":\"edit\",\"index\":0")) == null,
            "Reject different field order with a matching payload hash");
        Check(fixture.Verify(payload: fixture.Payload.Replace("\"index\":0", "\"index\":0,\"index\":0")) == null,
            "Reject duplicate JSON keys");
        Check(fixture.Verify(payload: "[{") == null, "Reject malformed JSON");
        foreach (var test in new (string Name, Action<ReviewFixture> Tamper)[] {
            ("outer key", f => f.Args.Add("extra", false)),
            ("21 operations", f => f.Args["operations"] = Enumerable.Repeat<object>(f.Specs[0], 21).ToArray()),
            ("zero operations", f => f.Args["operations"] = Array.Empty<object>()),
            ("out of order", f => f.Rows[2]["index"] = 1),
            ("extra edit argument", f => f.Specs[0].Add("objectId", ObjectId)),
            ("changed edit baseline", f => f.Rows[0]["baselineDigest"] = Proposed),
            ("changed edit digest", f => f.Rows[0]["proposedDigest"] = Baseline),
            ("changed project revision", f => f.Rows[0]["projectRevision"] = Proposed),
            ("changed backend source", f => f.Rows[0]["source"] = "liveBuffer"),
            ("changed creation text", f => f.Rows[1]["implementationText"] = Code + "z"),
            ("per-item expiry", f => f.Specs[1].Add("approvalExpiresUtc", "2026-12-04T10:00:00Z")),
            ("changed create default", f => f.Rows[2]["access"] = "PRIVATE"),
            ("future owner", f => f.Rows[2]["parentBatchIndex"] = 3),
            ("owner baseline plus predecessor", f => f.Rows[2]["baselineDigest"] = Baseline),
            ("missing existing owner fingerprint", f => f.Rows[3]["baselineDigest"] = null),
            ("top-level owner fingerprint", f => f.Rows[1]["baselineDigest"] = Baseline),
            ("wrong predecessor kind", f => f.Specs[1]["kind"] = f.Rows[1]["kind"] = "gvl"),
            ("duplicate creation target", f => { f.Specs[3] = f.Specs[2]; f.Rows[3] = Copy(f.Rows[2], 3); }),
        })
        {
            var tampered = Fixture();
            test.Tamper(tampered);
            Check(tampered.Verify() == null, "Reject " + test.Name);
        }

        var twoEdits = Fixture();
        twoEdits.Rows[3] = Copy(twoEdits.Rows[0], 3);
        twoEdits.Specs[3] = Copy(twoEdits.Specs[0]);
        twoEdits.Rows[3]["section"] = "declaration";
        Check(twoEdits.Verify() == null, "Reject a repeated preview even across different sections");
        twoEdits.Rows[3]["previewId"] = twoEdits.Specs[3]["previewId"] = OtherPreview;
        Check(twoEdits.Verify()?.Count == 4, "Accept distinct sections of the same object");
        twoEdits.Rows[3]["section"] = twoEdits.Rows[0]["section"];
        Check(twoEdits.Verify() == null, "Reject a repeated object and section even with different previews");
        twoEdits.Rows[3]["objectId"] = @"C:\fixture\Other.TcPOU|22f6e1d7-ae09-4a56-a91d-937c52138ac2|Other";
        twoEdits.Rows[3]["source"] = "liveBuffer";
        Check(twoEdits.Verify()?[3].Source == "liveBuffer", "Accept a supported live XML edit in a mixed batch");

        foreach (var test in new[] {
            (Name: "Ready", ReturnType: "BOOL", Valid: true),
            (Name: "BOOL", ReturnType: "BOOL", Valid: false),
            (Name: "END_IF", ReturnType: "BOOL", Valid: false),
            (Name: "Ready", ReturnType: "END_IF", Valid: false),
        })
        {
            var creation = Fixture();
            var target = Owner + "^" + test.Name;
            creation.Rows[2]["name"] = creation.Specs[2]["name"] = test.Name;
            creation.Rows[2]["returnType"] = creation.Specs[2]["returnType"] = test.ReturnType;
            creation.Rows[2]["targetPath"] = target;
            var description = $"name {test.Name} and return type {test.ReturnType}";
            Check((creation.Verify() != null) == test.Valid, "Validate batch creation with " + description);

            var single = Copy(creation.Specs[2]);
            single.Remove("op");
            single["approvalExpiresUtc"] = "2026-12-04T10:00:00Z";
            var singlePayload = Json.Serialize(new { parentPath = Owner, name = test.Name, kind = "property",
                returnType = test.ReturnType, access = "PUBLIC", createGet = true, createSet = false,
                declarationText = (string)null, implementationText = (string)null });
            Check((SourceApprovalPayload.ValidateSourceCreation(single, target, "property", singlePayload,
                EngineeringAction.HashRequest(singlePayload)) != null) == test.Valid, "Validate single creation with " + description);
        }
    }

    private static void VerifyReceipts()
    {
        var fixture = Fixture();
        var items = fixture.Verify();
        var id = Guid.NewGuid();
        Check(VerifyReceipt(items, id, "succeeded", Receipt(fixture, id, "succeeded", 4)) == 4, "Full success receipt");
        Check(VerifyReceipt(items, id, "conflict", Receipt(fixture, id, "conflict", 2)) == 2, "Verified partial prefix");
        Check(VerifyReceipt(items, id, "refused", Receipt(fixture, id, "refused", 0)) == 0, "Failure at first item");
        var expired = Parse(new { status = "refused", error = "approval_expired", result = (object)null });
        Check(SourceApprovalPayload.VerifyBatchReceipt(id, items, expired) == 0, "Pre-execution expiry with a null receipt");
        expired.Remove("result");
        Check(SourceApprovalPayload.VerifyBatchReceipt(id, items, expired) == 0, "Pre-execution expiry without a receipt");
        RejectReceipt(items, id, "conflict", null, "receiptless conflict");
        RejectReceipt(items, id, "unsupported", null, "receiptless unsupported");
        RejectReceipt(items, id, "refused", null, "receiptless refusal without an error");
        RejectReceipt(items, id, "refused", null, "receiptless refusal with a different error", "approval_required");
        foreach (var key in new[] { "batchOperationId", "totalCount", "appliedCount", "failedIndex", "results" })
        {
            var corrupt = Receipt(fixture, id, "succeeded", 4);
            corrupt.Remove(key);
            RejectReceipt(items, id, "succeeded", corrupt, "missing " + key);
        }
        var wrongItem = Receipt(fixture, id, "conflict", 2);
        ReceiptRow(wrongItem, 3)["status"] = "succeeded";
        RejectReceipt(items, id, "conflict", wrongItem, "success after a failure");
        RejectReceipt(items, id, "unknown", Receipt(fixture, id, "unknown", 1), "unknown outcome with a reported prefix");
        var unexpectedBuild = Receipt(fixture, id, "succeeded", 4);
        unexpectedBuild["buildOperationId"] = id.ToString("D");
        RejectReceipt(items, id, "succeeded", unexpectedBuild, "unexpected build ownership in the receipt");

        foreach (var test in new (int Index, string Key, object Replacement)[] {
            (0, "index", 1), (0, "op", "create"),
            (0, "previewId", null), (0, "previewId", OtherPreview),
            (0, "baselineDigest", null), (0, "baselineDigest", Proposed),
            (0, "proposedDigest", null), (0, "proposedDigest", Baseline), (0, "proposedDigest", Proposed.ToUpperInvariant()),
            (0, "journalOperationId", null), (0, "journalOperationId", Guid.Empty.ToString("D")),
            (0, "journalOperationId", Preview.ToUpperInvariant()),
            (0, "objectId", @"C:\fixture\Other.TcPOU|Other"), (0, "source", "liveBuffer"), (0, "section", "declaration"),
            (1, "targetPath", "POUs^FB_Different"), (1, "kind", "prg"), (1, "kind", "pou"),
        })
        {
            var corrupt = Receipt(fixture, id, "succeeded", 4);
            var row = ReceiptRow(corrupt, test.Index);
            if (test.Replacement == null) row.Remove(test.Key);
            else row[test.Key] = test.Replacement;
            RejectReceipt(items, id, "succeeded", corrupt, $"invalid row {test.Index} {test.Key}");
        }
        var failed = Receipt(fixture, id, "refused", 0);
        ReceiptRow(failed, 0).Remove("previewId");
        RejectReceipt(items, id, "refused", failed, "failed edit missing its preview");
        failed = Receipt(fixture, id, "refused", 0);
        ReceiptRow(failed, 0)["baselineDigest"] = null;
        RejectReceipt(items, id, "refused", failed, "failed edit with an invalid optional digest");
        var skipped = Receipt(fixture, id, "refused", 0);
        ReceiptRow(skipped, 1)["kind"] = "prg";
        RejectReceipt(items, id, "refused", skipped, "skipped create with a different kind");

        // The second XML edit has a different object ID and an ASCII case variant of the file
        // moniker, and two intervening creation rows do not break its hash chain.
        fixture.Rows[0]["objectId"] = @"C:\fixture\POUs\Main.TcPOU|first|Main";
        fixture.Rows[0]["source"] = "liveBuffer";
        fixture.Rows[3] = Copy(fixture.Rows[0], 3);
        fixture.Specs[3] = Copy(fixture.Specs[0]);
        fixture.Rows[3]["objectId"] = @"c:\FIXTURE\pous\main.tcpou|second|Main";
        fixture.Rows[3]["previewId"] = fixture.Specs[3]["previewId"] = OtherPreview;
        items = fixture.Verify();
        var chained = Receipt(fixture, id, "succeeded", 4);
        RejectReceipt(items, id, "succeeded", chained, "chained baseline using the original digest");
        var lastEdit = ReceiptRow(chained, 3);
        lastEdit["baselineDigest"] = Proposed;
        lastEdit["proposedDigest"] = new string('d', 64);
        Check(VerifyReceipt(items, id, "succeeded", chained) == 4, "Accept the preceding live-buffer post-image as the chained baseline");
        lastEdit["journalOperationId"] = ReceiptRow(chained, 0)["journalOperationId"];
        RejectReceipt(items, id, "succeeded", chained, "duplicate edit journal IDs");
        lastEdit["journalOperationId"] = OtherPreview;
        ReceiptRow(chained, 2)["journalOperationId"] = OtherPreview;
        RejectReceipt(items, id, "succeeded", chained, "duplicate journals across edit and create rows");

        fixture.Rows[0]["objectId"] = @"C:\ΟΣ\Main.TcPOU|first|Main";
        fixture.Rows[3]["objectId"] = @"C:\οσ\Main.TcPOU|second|Main";
        items = fixture.Verify();
        var separate = Receipt(fixture, id, "succeeded", 4);
        ReceiptRow(separate, 3)["baselineDigest"] = Proposed;
        RejectReceipt(items, id, "succeeded", separate, "chained baseline across Greek sigma path variants");
        ReceiptRow(separate, 3)["baselineDigest"] = Baseline;
        Check(VerifyReceipt(items, id, "succeeded", separate) == 4, "Accept each Greek sigma path with its approved baseline");
    }

    private static Dictionary<string, object> Receipt(ReviewFixture fixture, Guid id, string status, int applied)
    {
        var rows = fixture.Rows.Select((item, index) =>
        {
            var row = Parse(new { index, op = item["op"], status = index < applied ? "succeeded" : index == applied ? status : "skipped" });
            var fields = Equals(item["op"], "edit")
                ? new[] { "previewId", "objectId", "section", "source", "baselineDigest", "proposedDigest" }
                : new[] { "targetPath", "kind" };
            foreach (var field in fields) row[field] = item[field];
            if (Equals(item["op"], "edit")) row["journalOperationId"] = index < applied ? Guid.NewGuid().ToString("D") : null;
            return row;
        }).ToArray();
        return Parse(new { batchOperationId = id.ToString("D"), totalCount = rows.Length, appliedCount = applied,
            failedIndex = status == "succeeded" ? (int?)null : applied, results = rows });
    }

    private static Dictionary<string, object> ReceiptRow(Dictionary<string, object> receipt, int index)
    {
        return (Dictionary<string, object>)((object[])receipt["results"])[index];
    }

    private static int VerifyReceipt(IReadOnlyList<SourceBatchItem> items, Guid id, string status, object receipt, string error = null)
    {
        var envelope = new Dictionary<string, object> { { "status", status } };
        if (error != null) envelope.Add("error", error);
        if (receipt != null) envelope.Add("result", receipt);
        return SourceApprovalPayload.VerifyBatchReceipt(id, items, envelope);
    }

    private static void VerifyDialog()
    {
        foreach (var language in new[] { "de", "en" })
        {
            HostText.SetLanguage(language);
            var german = language == "de";
            var window = new SourceBatchApprovalDialog(Fixture().Verify(), Project);
            try
            {
                var panel = (DockPanel)window.Content;
                var header = (StackPanel)panel.Children[0];
                Check(window.ResizeMode == ResizeMode.CanResize && window.Items.Items.Count == 4 && window.Items.SelectedIndex == 0,
                    "Resizable WPF review with first item selected");
                Check(((TextBlock)header.Children[0]).Text == (german
                    ? "Änderungen (4) · Bearbeitungen (1) · Neue Objekte (3)" : "Changes (4) · Edits (1) · New objects (3)")
                    && ((TextBlock)header.Children[1]).Text.Contains(Project), "Localized counts and bound project");
                var actions = (StackPanel)panel.Children[1];
                var cancel = (Button)actions.Children[0];
                Check(actions.Children.Count == 2 && cancel.IsCancel && Equals(cancel.Content, german ? "Abbrechen" : "Cancel")
                    && Equals(window.Approve.Content, german ? "Alle übernehmen" : "Apply all"), "One localized apply action and Cancel");
                var first = (ListBoxItem)window.Items.Items[0];
                Check(AutomationProperties.GetName(first) == (german ? "~ Main [Implementierung]" : "~ Main [Implementation]")
                    && ((string)first.ToolTip).Contains(ObjectId), "Accessible edit row and exact object tooltip");
                Check(((DockPanel)window.Preview.Content).Children.OfType<SourceDiffView>().Count() == 1, "Edit preview embeds the shared diff");
                window.Items.SelectedIndex = 1;
                var create = (StackPanel)((ScrollViewer)window.Preview.Content).Content;
                Check(create.Children.OfType<TextBox>().Single() is TextBox code && code.Text == Code && code.IsReadOnly
                    && code.FontFamily.Source == "Consolas", "Selection immediately shows the read-only, normalized creation preview");
                window.Items.SelectedIndex = 2;
                var member = (StackPanel)((ScrollViewer)window.Preview.Content).Content;
                Check(member.Children.OfType<TextBlock>().Any(label => label.Text == HostText.Format("EngineeringSourceBatchPredecessor", 2, Owner)),
                    "Member preview identifies the earlier staged owner");
                window.Items.SelectedIndex = 3;
                var existing = (StackPanel)((ScrollViewer)window.Preview.Content).Content;
                Check(existing.Children.OfType<TextBlock>().Any(label => label.Text == HostText.Format("EngineeringSourceBatchExistingOwner", ExistingOwner)),
                    "Member preview identifies its existing owner");
                window.Items.SelectedIndex = 0;
                Check(((DockPanel)window.Preview.Content).Children.OfType<SourceDiffView>().Any(), "Selection switches back to the edit diff");
            }
            finally { window.Close(); }
        }
    }

    private static ReviewFixture Fixture()
    {
        var rows = new[] {
            Parse(new { index = 0, op = "edit", previewId = Preview, objectId = ObjectId, section = "implementation",
                source = "automationInterface", baselineDigest = Baseline, proposedDigest = Proposed, projectRevision = Revision,
                beforeText = "x := 0;\n", proposedText = Code }),
            CreateRow(1, "POUs", "FB_Staged", "fb", null, null, false, Code, null, null),
            CreateRow(2, Owner, "Ready", "property", "BOOL", "PUBLIC", true, null, null, 1),
            CreateRow(3, ExistingOwner, "Update", "method", null, "PUBLIC", false, null, Baseline, null),
        };
        var specs = new[] {
            Parse(new { op = "edit", previewId = Preview.ToUpperInvariant(), baselineDigest = Baseline, proposedDigest = Proposed,
                projectRevision = Revision }),
            Parse(new { op = "create", parentPath = "POUs", name = "FB_Staged", kind = "fb",
                implementationText = Code.Replace("\n", "\r\n") }),
            Parse(new { op = "create", parentPath = Owner, name = "Ready", kind = "property", returnType = "BOOL", createGet = true }),
            Parse(new { op = "create", parentPath = ExistingOwner, name = "Update", kind = "method" }),
        };
        return new ReviewFixture(rows, specs);
    }

    private static Dictionary<string, object> CreateRow(int index, string parentPath, string name, string kind, string returnType,
        string access, bool createGet, string implementationText, string baselineDigest, int? parentBatchIndex)
    {
        return Parse(new { index, op = "create", targetPath = parentPath + "^" + name, parentPath, name, kind, returnType, access,
            createGet, createSet = false, declarationText = (string)null, implementationText, baselineDigest, parentBatchIndex });
    }

    private static Dictionary<string, object> Parse(object value) => (Dictionary<string, object>)Json.DeserializeObject(Json.Serialize(value));

    private static Dictionary<string, object> Copy(Dictionary<string, object> value, int? index = null)
    {
        var copy = new Dictionary<string, object>(value);
        if (index != null) copy["index"] = index.Value;
        return copy;
    }

    private static void RejectReceipt(IReadOnlyList<SourceBatchItem> items, Guid id, string status, object receipt, string name, string error = null)
    {
        try { VerifyReceipt(items, id, status, receipt, error); }
        catch (InvalidOperationException) { checks++; return; }
        throw new Exception("Invalid receipt accepted: " + name);
    }

    private static void Check(bool condition, string name)
    {
        if (!condition) throw new InvalidOperationException(name);
        checks++;
    }

    private sealed class ReviewFixture
    {
        internal readonly Dictionary<string, object>[] Rows, Specs;
        internal readonly Dictionary<string, object> Args;
        internal string Payload => Json.Serialize(Rows);

        internal ReviewFixture(Dictionary<string, object>[] rows, Dictionary<string, object>[] specs)
        {
            Rows = rows;
            Specs = specs;
            Args = new Dictionary<string, object> { { "operations", specs }, { "approvalExpiresUtc", "2026-12-04T10:00:00Z" } };
        }

        internal IReadOnlyList<SourceBatchItem> Verify(string payload = null, string baseline = null, string proposed = null)
        {
            payload = payload ?? Payload;
            var baselinePayload = Json.Serialize(Rows.Select(row => new {
                index = row["index"], op = row["op"], target = row[Equals(row["op"], "edit") ? "objectId" : "targetPath"],
                baselineDigest = row["baselineDigest"], parentBatchIndex = row.TryGetValue("parentBatchIndex", out var parent) ? parent : null
            }).ToArray());
            return SourceApprovalPayload.ValidateBatch(Args, payload, baseline ?? EngineeringAction.HashRequest(baselinePayload),
                proposed ?? EngineeringAction.HashRequest(payload));
        }
    }
}
