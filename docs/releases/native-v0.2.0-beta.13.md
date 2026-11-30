# TwinCAT Assistant 0.2.0 Beta 13

- Project chats in Analysis automatically get the read-only
  `engineering_analysis` server when the bound IDE session is available. All
  three chat profiles can discover and read live PLC source and take snapshots
  of the IDE Error List and Output pane. The snapshots carry no build
  operation ID. Saved files and build-owned diagnostics have their own tools.
- The static `engineering` server can read saved hardware topology, I/O links
  and PLC tasks alongside POUs and libraries. The workspace includes the
  verified owning `.tsproj` when available. Managed Beta 6–12 configurations
  and PLC-only Engineering files migrate in place, retaining chat history.
- Editor and Debug each expose one selective PLC build tool,
  `plc_build_project`, with native approval for every build. Debug uses shorter
  ADS tool names and adds symbol discovery, symbol metadata and target
  identity. A live IDE source read does not establish which code is running on
  a PLC.
- The native host allows only the operations assigned to the active profile.
  Switching profiles or chats, changing projects, and suspending the
  project context revoke the active broker before the next binding.
- Engineering approval dialogs and source diffs open on the owning TwinCAT IDE
  monitor.

## Scope and pinned inputs

Application `0.2.0-beta.13` uses native version `0.2.0.19`. The supported
installation target is TwinCAT 3.1.4024.78 with TcXaeShell 15 x86 on Windows
x64. See [installation](../INSTALLATION.md) and [profiles](../EDITOR_PROFILE.md).

Engineering MCP `0.6.0` is pinned at
`3bf4952cf582199c84ccd585ada8d5eff34fa211`, with native source tree SHA-256
`7de1b99187f0f4ae97c1796d1b0303a6d3d203dceb0919654d5013d253c1d055`.
The [Engineering lock](../../upstream/engineering-lock.json) records the
published receipt, archives and four catalogs. Analysis exposes 6 tools,
Build 11, Editor 16 and Debug 20.

After integrating the monitor placement fix, verification passed 231 Node tests,
1,546 native regressions, 125 WPF/WebView2 checks and three backend startup
checks. The standalone dialog placement fixture passed 102 checks per
architecture (x86 and x64) across two monitors. The x86 and amd64 Release
DLLs rebuilt with .NET SDK 8.0.425 and both embed adapter SHA-256 `f9b70e296952b5156c4793bf204f16cf085a3e822000d031d40a77b1cbdbf19b`.

Earlier Beta 13 package verification passed catalog and bound-operation checks
for all four brokers. The pinned Core test verified that Analysis → Editor →
Debug → Analysis leaves exactly the selected broker registered.

## Isolated live verification

On 2026-11-30 a private TcXaeShell 15 x86 process loaded TwinCAT 3.1.4024.78
and created a synthetic project from Beckhoff's standard PLC template.
The probe used the rebuilt x86 host and the provider from the hash-verified
Engineering 0.6.0 runtime. The packaged MCP broker checks separately verified
the mapping from tool names to the corresponding host operations.

| Case | Result |
| --- | --- |
| Saved project and tasks | The host resolved the owning `.tsproj`. `plc_list_tasks` reported the 10 ms `PlcTask` and the `MAIN` program call from `.TcTTO`. Topology and I/O links returned empty lists for the stock project. `EngineeringDirtyState.GetDirty` returned `false` for the solution, TwinCAT project and PLC project. `session.describe` reported `plcBuild: supported` with `Release` and `TwinCAT RT (x64)`. |
| Deliberate ST error | The selective build failed with `LastBuildInfo = 1`. `ide.diagnostics.read` returned one Error List item for `MAIN.TcPOU` with source `ide_error_list_snapshot`. `ide.output.read` returned the compiler output with source `ide_output_snapshot`. Both snapshots omitted `buildOperationId`. |
| After correction and Save All | The selective build returned `succeeded` through `operation.get` with `LastBuildInfo = 0`. The live Error List returned zero errors. |

The probe called `dte.Quit()` on the private IDE and verified it exited.
The temporary project directories were removed.
The pre-existing TcXaeShell and WindowsHost retained their PIDs and start
times. The live build was offline. Installed-host workflow acceptance remains
open.
