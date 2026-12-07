# Native MCP integration

TwinCAT Assistant 0.2.1 uses published Knowledge 0.1.3 and Engineering 0.8.0, pinned in [knowledge-lock.json](../upstream/knowledge-lock.json) and [engineering-lock.json](../upstream/engineering-lock.json). Analysis reads documentation and saved project files. For a selected project chat it registers the read-only `engineering_analysis` server when the IDE session is available. The temporary `engineering_editor` server adds native source operations. The temporary `engineering_debug` server adds configurable read-only ADS sampling, condition waits and watches for the connected PLC target. Both profiles require separate native approval for each build. See the [0.2.1 release notes](releases/native-v0.2.1.md) and [Profiles and native engineering](EDITOR_PROFILE.md).

Editor exposes `plc_source_apply_batch` for staged change-sets through the
native `source.applyBatch` operation. The Knowledge broker prewarms its tool
catalog, caches it per active revision and allows 60 s for `tools/list` and
90 s for `tools/call`.

The local `project_docs` server exposes `project_docs_list`,
`project_docs_search`, `project_docs_read` and `project_docs_render_page` across
Analysis, Editor and Debug in project chats only. It reads the project's
`project-docs.json` and returns bounded evidence identified by relative path
and location in the document. [Project documentation guide](PROJECT_DOCS.md)

Native 0.1.9 adds [automatic documentation setup](KNOWLEDGE_SETUP.md). Users can
prepare installed Beckhoff help from **Wissenssuche einrichten**; a manual TOML
is an optional advanced configuration. The 0.1.8 installation record below is
historical.

Preview release **0.1.8** connects the existing Knowledge and TwinCAT MCP servers to
the native OpenChamber/OpenCode chat. It also includes the 0.1.7 docked-window
editor-binding fix. The x86 operator payload was updated to 0.1.8 on 2026-10-28.
All 13 installed payload hashes and the preserved 0.1.7 rollback copy are
verified. Both MCP paths are configured without a Knowledge TOML; actual server
calls using those paths pass with a synthetic project and no model request.
Installed IDE startup and project-context acceptance remain open. See the
[source-only release notes](releases/native-v0.1.8.md).

## Saved-project references

Analysis, Editor and Debug can use `engineering_plc_find_references` and
`engineering_plc_get_call_hierarchy` on the static `engineering` server.
Find variable usages or inspect one hop of callers or callees for a POU or
member. Configured task calls can appear as `task_entry` edges from `.TcTTO`
files. The reference tool can also report `io_mapping` usages when the owning
TwinCAT project supplies link evidence.

Check `coverage.status` and `coverage.nonStObjects` before interpreting an
empty or partial result. Graphical FBD, LD, CFC and SFC bodies are skipped.
Treat `exact_semantic` as a confirmed static binding in the indexed source and
preserve the qualifier on `qualified_match`. An `ambiguous` or `unresolved`
binding remains uncertain. For interface calls, `dynamic_dispatch` is an
unresolved reason about the runtime target, even when the interface member
itself binds exactly. Pagination cursors are authenticated and scoped to the
saved snapshot and query.

## Setup

### Large-object attachment fallback

Native chat attaches a complete context snapshot up to 16,000 characters,
including metadata. Above that limit it stages a **gespeicherte Referenz**
instead of refusing the attachment or truncating source. This reference carries
the solution, PLC project, document moniker, tree path, owning POU and member,
but no declaration or implementation. The same explicit attachment/automatic
attachment setting and project/session checks apply. Staging alone does not
submit a message or call an MCP tool.

After submission, the model is instructed to resolve the exact saved object
through `engineering_plc_list_pous` and read its returned ID with
`engineering_plc_read_pou`, checking project, source file and member identity.
Unavailable tools or a missing/ambiguous saved object must be reported rather
than replaced by another object. The reference reads saved files at tool-call
time; it does not freeze their contents, save the editor or include unsaved
changes. Small objects continue to use the existing direct snapshot format.

Portable policy and composer regressions cover this fallback. Run
`node --test tests/integration/saved-object-reference.test.mjs` with
`TC_ENGINEERING_CHECKOUT` pointing to the built pinned engineering checkout
to verify actual MCP listing and ID-based reads of a large synthetic POU and
its method. This test uses no provider or PLC runtime. Actual model tool
selection and the installed native UI still require host acceptance.

### Configuration

The following setup example describes the historical 0.1.8/0.1.9 release. For current installation and dependency pins use [Installation](INSTALLATION.md) and the lock files above.

First configure the protected chat runtime using
[Configure-NativeChat.ps1](../scripts/Configure-NativeChat.ps1). Install Knowledge
and build the engineering checkout at the revisions in [Installation](INSTALLATION.md):
Knowledge `0.1.1` at `fff24f410efa687bf39fe6829f5d068b1e80cf8f`, engineering
`3c303837e6d6f72bec1b9d38e778a7c32c61ae5c`. Engineering needs its built workspace
dependencies, not only a copied `dist/index.js`.

The Windows Knowledge release can be installed independently of a development
checkout. Run from the Assistant checkout:

```powershell
$knowledge = .\scripts\Install-Knowledge.ps1
.\scripts\Configure-NativeMcp.ps1 `
  -KnowledgeExecutable $knowledge.KnowledgeExecutable `
  -EngineeringEntrypoint 'C:\dev\twincat-mcp\packages\mcp\dist\index.js'
```

If an activated documentation corpus exists, add
`-KnowledgeConfig 'C:\corpora\knowledge.toml'`. This is an optional advanced
configuration. Setup neither downloads documentation nor imports a corpus.
Without an explicit TOML, native 0.1.9 creates its private configuration and
offers **Wissenssuche einrichten** for installed help. Before activation, the
server reports `not_available`; saved-project tools remain usable. An earlier local German help fixture contained 49,970 articles; this does not establish a current operator corpus.

The script writes `%LOCALAPPDATA%\TwinCatAssistant\native-mcp.json` and adds its
path as `McpSettingsPath` in `native-chat.json`. It preserves the other host
settings and backs up replaced JSON files. Existing unrelated JSON files are
refused. MCP settings contain paths only, with this exact schema:

```json
{
  "knowledge": {
    "executable": "C:\\Users\\example\\AppData\\Local\\TwinCatAssistant\\knowledge-runtime\\0.1.3\\.venv\\Scripts\\twincat-knowledge.exe"
  },
  "engineering": {
    "entrypoint": "C:\\dev\\twincat-mcp\\packages\\mcp\\dist\\index.js"
  }
}
```

Reconnect the Assistant after setup or configuration changes. A connected
Knowledge process does not establish that an activated corpus is available.
Connection states appear under **Diagnostics**; the project agent checks corpus status
before documentation research and uses the server's returned sources.

For an upgrade, retain an existing `KnowledgeConfig` argument if one is
configured, and keep the same engineering entrypoint. The previous executable
and corpus remain in place. The selected release is recorded in
[knowledge-lock.json](../upstream/knowledge-lock.json); a CLI version probe and
an MCP initialization response must both identify the pinned release. Changing a development
checkout alone is not a release installation. Package metadata can otherwise
remain at the old version while editable source already reports a new one.

## Project and disclosure boundaries

The native host resolves a project identity independently of a supported ST
source editor: IDE PID, solution path, exact `.plcproj` path and, when resolved, its owning `.tsproj`. It first uses
the active document's project, then selected project metadata, then a bounded
unique-PLC fallback. Ambiguous/incomplete resolution clears project context.
The fallback visits project metadata only; it does not enumerate POU source.
COM access stays on the IDE UI thread. DUTs/methods can therefore retain project
context without becoming supported native source attachments.

Each solution/project/MCP-configuration combination gets an immutable private
chat location under `<StateRoot>\projects\<hash>`. OpenCode never runs with the
customer PLC folder as its chat working directory. Generated configuration
selects `configuredProjectFiles`, `readOnly: true`, an empty write allowlist and
exactly one `.plcproj`. It includes the verified owning `.tsproj` as a `sysManager` entry when available. Engineering reads saved POUs, libraries, configured tasks, hardware topology and I/O links. Beta 6–12 workspaces upgrade in place when their policies match the managed templates. This is
the existing backend's project boundary, not a filesystem sandbox; legitimate
project references can point outside the project folder.

Project chats bind both their metadata and actual OpenCode directory to the
current IDE/project. Delayed setup, session creation and attachment recheck
identity. A different project, closed solution, another live IDE owner or older
workspace prevents prompting in that thread. History stays readable; a new
project chat uses the current configuration. Unknown changes to generated
policies are refused rather than overwritten.

General chats use the original private workspace and have only Knowledge MCP
tools. Native setup removes a legacy global engineering configuration before
launch, preserving provider/model settings and profile-integrity checks. A
native launch without MCP setup refuses a legacy global engineering profile.
An existing project conversation cannot be relabelled as general to retain its
engineering tools.

Submitting a project question authorizes the selected model to use the reviewed saved-file and available live tools for the active profile. IDE Error List and Output snapshots report the current view separately from diagnostics and output owned by a build operation. Opening a project does not submit
source to a model. **Attach** separately stages the supported active POU's
Automation Interface snapshot; optional automatic attachment remains off by
default. This snapshot is not verified unsaved editor-buffer text and can differ
from the saved files returned by engineering tools. Analysis is read-only. Editor and Debug require native approval for each selective build. Editor changes require approval of the exact diff or creation. Automation Interface edits may persist to disk, and creations write object files immediately with project changes pending save. Supported open XML buffers remain unsaved after edits. Debug reads only approved scalar symbols from the operator-confirmed PLC endpoint. Shell
and general filesystem tools remain denied by the existing agent policy.

## Historical verification (0.1.8)

Local candidate checks on 2026-10-27 pass: 51 Node tests, 8 browser contracts,
80 shared native policy/context/chat checks, 28 WPF view checks, and both x86
and amd64 host builds without warnings/errors. The real MCP process test passes,
as do 37 compiled-control/WebView2/runtime checks with no Knowledge corpus.
Earlier real MCP checks also use the synthetic activated corpus. These counts
describe component evidence, not installed host acceptance.

Portable checks include generated-policy integrity, separate same-name PLC
projects, provider-policy preservation, MCP metadata filtering and invalid-path
refusal. On Windows, the setup test uses a temporary `LOCALAPPDATA` and confirms
that host settings survive and unrelated JSON cannot be overwritten.

```powershell
npm run check
# Optional real-process test; skipped unless both checkouts are supplied:
$env:TC_KNOWLEDGE_CHECKOUT = 'C:\dev\twincat-knowledge-mcp'
$env:TC_ENGINEERING_CHECKOUT = 'C:\dev\twincat-mcp'
npm run test:native-mcp
```

The real-process test prepares a synthetic activated Knowledge corpus and two
synthetic PLC projects containing identically named POUs. It checks actual
source returns, foreign-project refusal, structured documentation sources,
missing-corpus status and both MCP connections through the protected native
runtime. The compiled WPF/WebView2 fixture additionally checks project switching,
reconnection, project-only context and general-chat isolation:

```powershell
powershell.exe -NoProfile -STA -ExecutionPolicy Bypass `
  -File scripts/Test-ChatIntegration.ps1 `
  -DotNetRoot 'C:\path\to\pinned-dotnet' `
  -McpSettingsPath 'C:\fixtures\native-mcp.json'
```

All fixtures use isolated state, synthetic PLC files and synthetic provider
credentials. They make no model request. Passing these tests does not prove
installed IDE lifecycle behavior, actual documentation quality, live unsaved
buffer semantics, PLC compilation or machine behavior. Operator acceptance with
a real activated corpus and the supported live x86 host remains open. These
fixture limits are separate from the isolated live build verification recorded
in the [Beta 12 release scope](releases/native-v0.2.0-beta.12.md).
