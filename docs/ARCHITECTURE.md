# Architecture and integration boundaries

TwinCAT Assistant 0.2.1 embeds the source-built OpenChamber 2.1.1 interface in a native WPF/WebView2 host and uses OpenCode 2.0.23 for sessions, model access and MCP clients. The IDE host resolves the IDE, solution and exact PLC project. Separate processes provide Knowledge, Engineering and project-document services. See [Runtime integration](RUNTIME_INTEGRATION.md) and [installation](INSTALLATION.md) for build inputs and setup.

The same native tool-window command is available from **TwinCAT → TwinCAT Assistant**
and **View → Other Windows → TwinCAT Assistant**.

```text
TcXaeShell x86 / native host
  WPF + WebView2 -> OpenChamber + OpenCode
  Project binding, context, native source/build approvals and diagnostics
       | authenticated local transport
       +-- Knowledge MCP: local documentation corpus
       +-- Engineering MCP: project reads, approved ST changes/builds, read-only Debug
       +-- Project documentation MCP: project chat, read-only folder access
```

Analysis is the read-only default. All three profiles use the static `engineering` server for saved files, including semantic references and one-hop call hierarchy. A selected project chat automatically binds the read-only `engineering_analysis` broker when its IDE session is available. Editor and Debug each use a separate native grant and tool catalog through `engineering_editor` and `engineering_debug`. Context changes revoke the current broker. Transient IDE attribute and frame events suspend native work until the binding is revalidated and WebView permissions are acknowledged. Profile changes preserve the selected chat and queued follow-ups. Each selective build requires its own approval for the exact project, configuration and platform. Diagnostic navigation checks the build baseline and matching native ErrorItem. See [Profiles and native engineering](EDITOR_PROFILE.md).

Editor discovers ST across the bound project and supports native-approved edits
and creation through the TwinCAT Automation Interface. For staged change-sets,
the Engineering provider stages the ordered operations and the host validates
the approval payload and displays the consolidated review. These edits may persist
directly to disk. Edits to a supported XML buffer remain unsaved. Debug reads
scalar symbols through the local ADS router after checking the existing TwinCAT
login. By default, it connects automatically to the project's configured AMS
Net ID and ADS port in read-only mode (configurable in the `...` menu). It also
supports condition waits of up to 120 seconds and bounded symbol watches. See
[Structured Text transaction paths](NORMAL_ST_TRANSACTIONS.md).

The published dependencies are Engineering 0.8.0 (`engineering-v0.8.0`, `4fc76b48dc281676f4833e3253a5a9f56edea0b3`) and Knowledge 0.1.3 (`v0.1.3`, `8c494a8d73f695cc751c8d1a5146ed55c696b2a1`). Knowledge provides nine read-only tools, including five typed symbol, library and error lookup tools. Its corpus is supplied and activated locally, not bundled; documented metadata and versions do not establish installed libraries. See [Knowledge setup](KNOWLEDGE_SETUP.md) and [native MCP integration](NATIVE_MCP.md).

The native integration uses authenticated local transport, project-bound sessions and explicit disclosure for source attachments. General chat has Knowledge but no project engineering tools. General shell and filesystem mutation are denied by policy. The profiles do not grant PLC activation, download, online change, variable forcing, or runtime start/stop.

The `project_docs` MCP server reads configured local folders only in the
matching project chat. Search keeps its incremental SQLite FTS5 index in the
Assistant's project workspace. Windows renders PDF pages locally through
`Windows.Data.Pdf`. See [Project documentation and context folders](PROJECT_DOCS.md).

## Host and process responsibilities

The native host owns the tool window, WebView2 origin/message checks and exact IDE,
solution and PLC project binding. DTE and Automation Interface work stays on the
required IDE thread. External processes own sessions, model requests and MCP
transport; web content receives no generic COM or shell interface. Session
invalidation handles IDE shutdown, project changes and owned-child failure.

Active-editor tracking coalesces lifecycle events and rejects obsolete results.
Bound project messages carry the focused object's identity and observed change
status. Object names and tab titles alone do not establish identity. Following an editor
locally does not automatically disclose source or retarget a chat or approval.
Explicit snapshot attachments and saved-file tool results remain distinct.

Knowledge's bounded structured results are also delivered as text through the
reviewed compatibility adapter so citations and article content reach the model.
Tool discovery alone is not evidence that content was received. See
[native MCP integration](NATIVE_MCP.md) for protocol and broker details.

## Supported host and verification

The installation target is TwinCAT 3.1.4024.78 / TcXaeShell 15 x86 on Windows x64.
Operator live acceptance for the 0.2.0 release line was completed with Beta 17.
Acceptance for 0.2.1 follows the release build and installation.
TwinCAT 4026 / TcXaeShell64 and Visual Studio 2022 remain disabled. An isolated
Beta 12 run on a synthetic standard PLC project verified clean/unsaved project
detection and a selective build with 0 errors and 0 warnings. See the
[0.2.1 release notes](releases/native-v0.2.1.md) and [status](STATUS.md).
