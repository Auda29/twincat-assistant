# Profiles and native engineering

Choose the profile in the chat composer. Analysis is the default.
These profiles apply to TwinCAT Assistant 0.2.1 with Engineering MCP 0.8.0.
Open the tool window from **TwinCAT → TwinCAT Assistant** or **View → Other Windows → TwinCAT Assistant**.
To use Editor or Debug, open a chat for the active PLC project in this
Assistant window. With the PLC project selected in TwinCAT, click **+**
in the Assistant to create a chat for that project. Selecting Editor or
Debug activates a project-bound grant. Editor asks for native consent; Debug
connects automatically by default as described below. Switching back to Analysis
or changing chat, project or runtime owner revokes the current broker.
Closing the bound project revokes it immediately. Transient IDE attribute
and frame events, including online-mode updates, preserve the selected profile.
Approvals and live-buffer callbacks remain suspended during revalidation and
until the WebView acknowledges the profile permissions. Analysis binds its
read-only broker automatically when the IDE session is available. Switching
profiles within the same chat preserves the selected model, reasoning effort and
queued follow-ups. [0.2.1 release notes](releases/native-v0.2.1.md)

| Profile | Access |
| --- | --- |
| Analysis | Saved code, libraries, tasks, hardware topology and I/O links through `engineering`. The optional six-tool `engineering_analysis` broker reads live IDE source and diagnostics. |
| Editor | Project-wide ST discovery, read and preview, approved source edits and object creation, staged change-sets with a compatible provider, and selective builds via `engineering_editor`. |
| Debug | Read-only ADS samples, symbol discovery, target identity, condition waits and watches, plus shared IDE reads and selective builds via `engineering_debug`. |

Use the live source tools with their returned provenance and dirty evidence. IDE Error List and Output snapshots can include other projects or earlier activity. Build-owned diagnostics and output carry the build operation ID. Saved-project tools remain available when the live Analysis broker is unavailable.

All three profiles can follow semantic references and one-hop caller or callee
edges through the saved-project server. Results report binding confidence and
coverage, including skipped graphical bodies. See [Native MCP integration](NATIVE_MCP.md#saved-project-references).
The profiles also share read-only access to the configured
[project documentation folders](PROJECT_DOCS.md) in the matching project chat.

## Editor

Select **Editor** in the composer and approve the project chat. Ask the
Assistant to find a Structured Text object in the bound project or limit
discovery to a file. Review the exact before and proposed text in the native
side-by-side approval dialog, with additions and removals highlighted in color.

Engineering MCP 0.8.0 sends tool approvals with a 90-second expiry, within
the native host's 120-second ceiling. The Engineering MCP client and native
host allow 125 seconds for a mutation. The pipe exchange allows 130 seconds.
The broker allows 150 seconds for a child exchange and 155 seconds for MCP
execution over HTTP, leaving time for grant checks, ADS connection and teardown
around a 120-second Debug wait.

- TwinCAT Automation Interface edits support closed and open ST POUs,
  members, DUTs, interfaces and GVLs. Changes may persist directly to disk.
  The provider refuses conflicting or unverified unsaved editor changes.
- Edits to a supported open XML editor buffer remain unsaved.
- The creation dialog shows the project tree path, kind, options and initial
  text. Supported creation kinds are `fb`, `prg`, `fun`, `method`, `action`,
  `property`, `dut_struct` and `gvl`. TwinCAT writes the object file or updates
  the owning POU file immediately. Changes to the `.plcproj` remain pending save.
- Applied edits have a session journal and can be rolled back after another
  native approval if the current content still matches the applied change.
  When rollback reports `unsaved_editor_changes`, save the open document in
  TwinCAT before requesting another attempt. Creation has no source journal.
  If any mutation reports an unknown outcome, inspect the project before
  continuing and do not retry that operation.

Editor has no rename, delete, save or PLC runtime operations.

### Staged change-sets

Engineering MCP 0.8.0 exposes `plc_source_apply_batch` alongside the individual
approvals described above. A change-set can chain declaration and implementation
edits to the same file.

1. Stage each planned declaration or implementation edit with
   `engineering_editor_plc_source_preview`. Collect the resulting preview
   IDs, digests and project revisions along with any creation arguments.
2. Submit the related changes in one ordered `engineering_editor_plc_source_apply_batch`
   call with up to 20 items and one approval expiry. Put a new function block
   or program before any members it owns. Use `engineering_editor_plc_source_apply`
   or `engineering_editor_plc_source_create` for a single edit or creation.
3. Review the bound project, all items in execution order, side-by-side edit
   diffs and creation options and text in one native dialog. **Apply all**
   approves the exact ordered change-set. **Cancel** leaves it unapplied.

The provider stages the full batch before asking for approval. During
execution it stops at the first failure. Earlier successful items can
remain applied and later items are skipped. Inspect the returned per-item
statuses and the applied count. For each edit, use its `journalOperationId`
with `engineering_editor_plc_source_journal` and
`engineering_editor_plc_source_rollback`. Roll back edits to the same file
in reverse execution order. Each rollback requires native approval and
matching current content. Creations have no source journal or batch undo.

If the outcome is unknown, inspect the PLC project tree, affected files,
editor contents and any available edit journals. Acknowledge the inspection
in the native recovery dialog before making further changes. Start any
subsequent change-set with fresh previews based on the observed project state.

Automation Interface operations may write object files immediately. Project
changes remain pending save in the IDE and edits in open XML editors stay in
memory. A selective build is a separate, explicitly approved operation.

## Debug

Log in to the intended PLC from TwinCAT and select **Debug** in the bound
project chat.

By default, **Connect Debug automatically** is enabled in the Assistant's
`...` menu (persisted in `preferences.json` as `autoDebug: true`). When
enabled and the PLC project provides a valid configured AMS Net ID and ADS port
(`851–899`), selecting **Debug** connects directly in read-only mode for all
symbols (`symbolScope: "all"`). Diagnostics records the configured AMS Net ID
and ADS port. Warnings and errors still appear in the chat banner.

If you turn **Connect Debug automatically** off (or if the project does not
report a configured ADS port), selecting **Debug** falls back to the manual
confirmation dialog (with any detected ADS port pre-filled), where you confirm
the endpoint and list exact symbol names to disclose.

The host rechecks the project's login, association and configured target
address during live reads. Configured AMS Net ID and ADS port are project
configuration evidence, not independent proof of a different runtime port
after a logout/relogin between observations; re-select Debug after changing
targets. The Debug process uses a strictly read-only ADS connection
(`readOnly: true`, empty write allowlist, up to 8 scalar symbols per read)
through the local ADS router and returns timestamped scalar samples. Use
`engineering_debug_plc_wait_until` to wait up to 120 seconds for a
condition on approved symbols. Set `stableForMs` when the condition must stay
true for a minimum duration. Use `engineering_debug_plc_watch` to
register or reuse a bounded watch, `engineering_debug_plc_list_watches`
to see active watches and their latest observations, and
`engineering_debug_plc_unwatch` to release a watch. Debug does not
offer source edits, PLC writes, breakpoints, stepping, forcing, login or
runtime control. Use `engineering_debug_target_info` to verify the target identity and inspect source and project dirty evidence before relating runtime observations to code. An IDE source snapshot does not prove what is running on the PLC.

## Builds

Editor uses `engineering_editor_plc_build_project` and Debug uses `engineering_debug_plc_build_project` to build the exact PLC project using its verified configuration and platform. Each build asks for separate
native approval. Build output and diagnostics are bound to that operation.
Diagnostic navigation requires a current native error item and the recorded
build evidence. A build never widens to the whole TwinCAT solution.
If build preflight reports `unsaved_project_changes`, save the pending project
changes in TwinCAT XAE before asking for another build.

The host supplies the host's compiled interop types to the provider's
authoritative factory. An unavailable reference can still block build or
Debug preflight. The engineering profiles do not grant automatic saving,
activation, download or configuration switching.


## Runtime ownership

The native owner joins its Node launcher to a private kill-on-close Windows job
before sending the initial plan. Editor bootstrap enters the owned child through
stdin. A separate frontend bearer token exists only in Core's ephemeral MCP
configuration; it is absent from configuration GET results and durable files.
The host HMAC capability never enters that configuration, arguments, environment
or model tools. The broker additionally checks Core's actual chat metadata.

Revocation closes the native transport first and removes the temporary MCP
registration before the runtime registers the next profile. A broken control channel stops only this window's owned runtime,
whose job reaps the broker. Pending bind generations, fresh chat epochs and
single-flight toggling prevent late activation after a context switch.

## Supported host and verification

The supported host is exactly TcXaeShell x86 / TwinCAT 3.1.4024.78.
Operator live acceptance on that host was completed with Beta 17. The
[0.2.0 release notes](releases/native-v0.2.0.md) record the subsequent fixes
and local verification.

The attached native ST buffer and Automation Interface boundaries are documented in
[NORMAL_ST_TRANSACTIONS.md](NORMAL_ST_TRANSACTIONS.md). The three-project
integration record is [MCP_P1_INTEGRATION_20261112.md](MCP_P1_INTEGRATION_20261112.md).
