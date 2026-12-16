# Assistant host targets, compatibility matrix and host acceptance

The host matrix builds on the [installation variants](HOST_COMPATIBILITY.md)
research. TwinCAT Assistant 0.2.5 supports the original 4024 shell and both
4026 shells. Static preflight and installer transactions cover all three
targets. Live acceptance is recorded below by host and workflow.

All three targets require WebView2 Runtime `>= 111.0.0.0` (Chromium 111+)
for the full embedded chat UI. Host preflight reports older runtimes as
`prerequisite-missing`. Update WebView2 Runtime on older Windows 10 LTSC
images that ship version 105, including the 0.2.2 reference image below.

Machine-readable sources:

- [`native/host-targets.json`](../native/host-targets.json): targets, match
  criteria, payload/installation details, verified environment and per-gate
  acceptance state for static preflight. The 4026 live acceptance below
  records the scope verified for 0.2.2.
- [`scripts/Get-AssistantHostInventory.ps1`](../scripts/Get-AssistantHostInventory.ps1):
  read-only host inventory plus classification against that file.
- `native/Shared/HostIdentity.cs` applies the matching identity criteria in the
  host process. The Assistant shows the result in Diagnose under **IDE-Host**.

## TwinCAT 4024 reference machine (read-only inventory, 2026-11-05)

Collected with `Get-AssistantHostInventory.ps1` under Windows PowerShell 5.1
and PowerShell 7.6, non-elevated. No IDE was started, attached (COM/ROT) or
stopped; the running operator Shell was only listed by PID and start time.
`tcpkg` was not found and nothing was executed. The raw record stays in ignored
local data; the values below are sanitized.

| Item | Observed value |
| --- | --- |
| Windows | Windows 11 Enterprise 25H2, build 26200.9711, amd64 client. The registry `ProductName` still reads "Windows 10 Enterprise"; the build number decides. |
| TwinCAT XAE | **3.1.4024.78**: `TcVersion` registry value, setup entry "Beckhoff TwinCAT 3.1 (Build 4024)" (installed 2026-08-14) and `TwinCAT XAE Base.dll` 3.1.4024.78 agree |
| Installation mechanism | Classic setup; no Package Manager/`tcpkg` |
| Related components | Remote Manager Components (Build 4024) 3.1.4024.11; x64 driver package 3.1.4024.76; `TCatSysManagerLib.dll` 3.4.1.14. TwinCAT 2.11 x64 Engineering is also installed and is not an Assistant host |
| Host A: TcXaeShell | Beckhoff TwinCAT XAE Shell **1.22.0.0**; `TcXaeShell.exe` 15.0.0.0, **x86**; isolated shell base `msenv.dll` 15.0.35826.140 (D15.9); registry root `Software\Beckhoff\TcXaeShell\15.0`; `TcXaeShell.DTE.15.0` registered to this executable; TwinCAT XAE Base/Plc integration present (manifest targets VS 15.0) |
| Assistant in host A | One payload `TwinCatAssistant.Native.X86` 0.1.9 (x86, IntegratedShell `[15.0,17.0)`), a local test build; no duplicate payload discoverable |
| Host B: Visual Studio Community 2019 | 16.11.62 (`devenv.exe` 16.11.37827.8, x86); `VisualStudio.DTE.16.0` registered to it; TwinCAT XAE Base/Plc/Safety integration folders present (manifest targets VS 16.0, same date as the 4024.78 setup). No Assistant payload. Not launched: whether TwinCAT loads there is unobserved |
| Other Visual Studio | Build Tools 2022 17.14.44 (no `devenv.exe`, not a host) |
| Not present | TcXaeShell64, Visual Studio 2022/2026 IDE, TwinCAT 4026 |
| Prerequisites | .NET Framework release 533509 (4.8.1 or later); WebView2 runtime 156.0.4314.58 (machine-wide) |

The documented baseline from 2026-10-09 (TcXaeShell 15.0, x86, XAE 3.1.4024.78)
is confirmed. The Shell is now identified exactly: XAE Shell 1.22.0.0 on the
VS 15.9 isolated shell. The second engineering host (TwinCAT in VS2019
Community) was not recorded before. It is classified `unaccepted`.

## First installable alpha: target host

| Field | Value |
| --- | --- |
| Target id | `tcxaeshell-x86-tc4024` |
| Host | TwinCAT XAE Shell (`TcXaeShell.exe` 15.0.0.0, VS 15 isolated shell), 32-bit process |
| TwinCAT | 3.1 Build 4024, classic setup; **verified build 3.1.4024.78 only** |
| Windows | Verified on Windows 11 Enterprise 25H2 (26200), amd64. Other Windows versions have no record |
| Payload | `TwinCatAssistant.Native.X86`, VSIX target `Microsoft.VisualStudio.IntegratedShell [15.0,17.0)`, x86 |
| Installation | Unpacked into `<ShellRoot>\Common7\IDE\Extensions\TwinCatAssistant.Native.X86`, then update the timestamp of the existing empty `extensions.configurationchanged` marker. Requires elevation and a closed Shell. `/UpdateConfiguration` is not supported by this Shell. VSIXInstaller is untested |
| Prerequisites | .NET Framework 4.7.2 or later; an installed WebView2 runtime (156.0.4314.58 verified; the embedded SDK is 1.0.4258.31) |

Another 4024 sub-build in the same Shell is classified
`alpha-target-unverified-build` and refused by default. It becomes a verified
build only by repeating the acceptance below on that build and adding it to
`twinCat.verifiedBuilds`.

## Compatibility matrix

Only `alpha-target` passes static preflight. Other classifications are
`alpha-target-unverified-build`, `unaccepted`, `blocked`, `out-of-scope`,
`not-usable`, `prerequisite-missing` and `unknown`.

| TwinCAT | Host / base | Arch | Windows | Payload | Classification | Evidence | Needed before release |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 3.1.4024.78 classic | TcXaeShell 1.22.0.0 / VS 15.9 isolated shell | x86 | Win 11 Ent 25H2 26200 | X86 | **alpha-target** | Partial live acceptance (gates below) | Close open gates; installer install/update/rollback |
| 3.1.4024.x, other | TcXaeShell / VS 15 | x86 | none | X86 | alpha-target-unverified-build | none | Own acceptance record per build |
| 3.1.4024.78 classic | Visual Studio Community 2019 16.11.62 | x86 | present here, not launched | none | unaccepted | Integration files only | VSIX target for VS Community/Professional/Enterprise `[16.0,17.0)`, per-user vs. all-users route, full acceptance |
| 3.1.4024 | Visual Studio 2017 | x86 | none | none | unaccepted | none | Same as VS2019 with `[15.0,16.0)` |
| 3.1.4026.29 Package Manager | TcXaeShell 1.23.0.0 (VS 15) | x86 | Win 10 IoT Enterprise LTSC 2021 | X86 | **alpha-target** | Live MSI install, launch, shutdown and uninstall | Provider login, project/editor and live PLC workflows |
| 3.1.4026.29 Package Manager | TcXaeShell64 9.0.2.0 (VS 2022 based) | amd64 | Win 10 IoT Enterprise LTSC 2021 | Amd64 | **alpha-target** | Live MSI install, launch, shutdown, repair and uninstall | Provider login, project/editor and live PLC workflows |
| 3.1.4026.x, other | TcXaeShell or TcXaeShell64 | x86 or amd64 | none | Matching architecture | alpha-target-unverified-build | none | Verification per build |
| 3.1.4026.x | Visual Studio 2022 | amd64 | none | Amd64 | unaccepted | none | Edition-specific targets, full acceptance |
| 3.1.4026.x (build open) | Visual Studio 2026 | amd64 | none | none | out-of-scope | none | Payload for version 18 |

### TwinCAT 4026 reference machine

Live host verification for the 0.2.2 release used Windows 10 IoT Enterprise LTSC 2021
`21H2` build `19044.4046` x64, .NET 8.0.20 Desktop Runtime and WebView2 Runtime
`105.0.1343.27`. Both shells were installed alongside TwinCAT 3.1.4026.29
with TcPkg 2.6.37. Both use the executable name `TcXaeShell.exe`.

| Target | Executable | Shell base (`msenv.dll`) | DTE ProgID | Registry |
| --- | --- | --- | --- | --- |
| `tcxaeshell-x86-tc4026` | 15.0.0.0, x86 | `15.0.35826.140 built by: D15.9` | `TcXaeShell.DTE.15.0` | Registry32, `SOFTWARE\Beckhoff\TcXaeShell\15.0` |
| `tcxaeshell64-amd64-tc4026` | 17.0.0.0, amd64 | `17.0.37328.7 built by: d17.12` | `TcXaeShell.DTE.17.0` | Registry64, `SOFTWARE\Beckhoff\TcXaeShell\17.0` |

Both installations had TwinCAT XAE Base, TwinCAT XAE Plc and the
`Common7\IDE\Extensions\extensions.configurationchanged` marker. Beckhoff's
Shell64 extensions use `Microsoft.VisualStudio.Community` with
`[17.0, 18.0)` and `ProductArchitecture` set to `amd64`.

The 4026.29 Automation Interface assembly was registered in the .NET Framework
4.x GAC as `TCatSysManagerLib, Version=3.4.0.0, Culture=neutral, PublicKeyToken=180016cd49e5e8c3`.
The SHA-256 of `TCatSysManagerLib.dll` was
`ea61aa92e7359761c0dd211c34634b30d17230c173f423888838631be949625c`.
Inventory checks the TwinCAT install directory first and uses the exact GAC
path as a 4026-only fallback, verifying CLR identity and rejecting reparse
points. It records `twincat-install-dir` or `dotnet-gac` in
`automationInterop.source`. Both architecture payloads share the same reviewed
MSIL Engineering provider.

#### `tcxaeshell64-amd64-tc4026` · TcXaeShell 17.0 (64-bit)

- Silent default per-machine MSI install exited `0` and selected
  `tcxaeshell64-amd64-tc4026`. It staged `TwinCatAssistant.Native.Amd64` with
  the Amd64 `TwinCatAssistant.IdeHost.dll` referencing
  `Microsoft.VisualStudio.Threading 17.12.0.0`, the MSIL
  `TwinCatMcp.Engineering.Host.dll`, `runtimes/win-x64/native/WebView2Loader.dll`
  version `1.0.4258.31` and the GAC interop DLL with the matching SHA-256.
  The TcXaeShell 15.0 installation was unchanged.
- TcXaeShell 17.0 loaded and enabled `TwinCatAssistant.Native.Amd64` and
  `AssistantPackage` with zero errors and opened the tool window. The host
  loaded the 64-bit `WebView2Loader.dll` and started `msedgewebview2.exe`,
  `WindowsHost.exe`, `node.exe`, `opencode.exe` and the embedded `python.exe`
  Knowledge broker. `DTE.Quit()` reaped all owned child processes (0 orphans).
- MSI repair (`/fa`) and uninstall (`/x`) each exited `0`. Uninstall left
  zero files in `C:\Program Files\TwinCatAssistant` or
  `TwinCatAssistant.Native.Amd64`.

#### `tcxaeshell-x86-tc4026` · TcXaeShell 15.0 (32-bit)

- Explicit per-machine MSI install with `HOSTID=tcxaeshell:TcXaeShell\15.0`
  exited `0` and recorded `tcxaeshell-x86-tc4026`. It staged
  `TwinCatAssistant.Native.X86` with `runtimes/win-x86/native/WebView2Loader.dll`
  and the GAC interop DLL with the matching SHA-256. The TcXaeShell 17.0
  installation was unchanged.
- TcXaeShell 15.0 loaded and enabled `TwinCatAssistant.Native.X86`. The Assistant
  command ran cleanly and started `WindowsHost.exe`, `node.exe`, `opencode.exe`,
  the embedded `python.exe` and `msedgewebview2.exe`. `DTE.Quit()` reaped all
  owned child processes (0 orphans).
- MSI uninstall (`/x`) exited `0` and left zero files from the installation.

### Remaining acceptance by variant

- **TwinCAT 4026:** live provider login, live PLC online and edit execution,
  and private ST section-editor buffer reads remain unverified. The private
  reader remains gated to `TwinCATPlcControl 3.1.4024.0`. Saved-file ST reading
  and editing use Engineering MCP. See the
  [ST transaction guide](NORMAL_ST_TRANSACTIONS.md).
- **Full Visual Studio:** the x86 payload's `IntegratedShell` target does not
  match Community/Professional/Enterprise. Version 16 is inside the version
  range but not the product id. Per-user extensions live under
  `%LOCALAPPDATA%\Microsoft\VisualStudio\<major>.0_<instance>\Extensions`
  (scanned by the inventory). The ROT probe already accepts
  `VisualStudio.DTE.*` monikers. Binding with non-TwinCAT projects in the same
  IDE is unobserved.
- **Unsaved editor content** is a per-host gate. The current evidence (DTE
  `Saved`, RDT `IsDocDataDirty`, Automation Interface snapshot) was collected
  only in TcXaeShell x86 / 4024.78 and only for one unsaved comment.
- **Editor profile / inline completion (roadmap items 5, 7):** both depend on
  the same editor/RDT access. The host target that gets an editor profile must
  have closed `unsaved-content` and `member-context` gates. Neither is closed
  on any host yet.

## Acceptance state of the TwinCAT 4024 alpha target

Source of truth: `targets[0].acceptance` in `native/host-targets.json`.

| Gate | Status | Open part |
| --- | --- | --- |
| install | partial | First C0 CI installer and installed native backend/restart passed on 2026-11-05; final C1 update/rollback and IDE acceptance remain open. See HOST_INSTALLATION_20261105.md |
| package-load | passed-user-reported | — |
| docking | passed-user-reported | Observed without a loaded solution |
| focus-resize | open | Keyboard focus, resize and theme switch not recorded |
| webview-chat | passed-user-reported | — |
| project-binding | passed-user-reported | — |
| active-pou | passed-user-reported | — |
| member-context | partial | No recorded live member-editor acceptance |
| unsaved-content | partial | Exact buffer-text semantics unverified |
| attachments | passed-user-reported | — |
| engineering-mcp | synthetic-only | Installed project acceptance |
| knowledge-mcp | synthetic-only | Operator corpus in the installed host |
| multi-ide | partial | In-process UI/chat isolation of two IDEs |
| cold-start-restored-editors | open | [Restored-editor hang](SOLUTION_STARTUP_INVESTIGATION.md) observed without the Assistant loaded; cause unproven |
| shutdown | partial | Installed IDE close with a restored pane |
| update-rollback | open | Depends on the installer (roadmap item 3) |

## Host acceptance procedure

Run on the target host with a synthetic project (for example `ContextChecks`
with PLC_A/PLC_B and same-name FBs, methods, actions and a property). No
customer project and no PLC action are involved. Do not build, activate,
download, log in or save anything except the synthetic test edits. The
operator performs the UI steps; this work does not perform them.

1. **Record the host.** Run the inventory with the IDE closed and attach the
   JSON (ignored `local-data/`). The host must be classified `alpha-target`.
   Copy the Assistant's Diagnose report and check its **IDE-Host** row.
2. **Install/update** with the installer (item 3). Verify payload hashes, a
   single discoverable payload, and the preserved previous payload outside the
   extension search path. Operator data in `%LOCALAPPDATA%\TwinCatAssistant`
   must be unchanged.
3. **Start and window:** menu, single-click opening (measure the duration),
   docking, floating, resize, keyboard focus into/out of the WebView, theme switch.
4. **Chat:** sign-in, provider consent, model selection and one real reply;
   close/reopen the pane and the IDE; the selected session and project survive.
5. **Binding and editor:** PLC_A/PLC_B following, method/action/property
   editors, non-ST and no editor, solution close/reopen, same-path reopen and
   two IDE instances.
6. **Unsaved content:** make an unsaved synthetic change, attach it and record
   whether the chat sees the saved, snapshot or editor-buffer text. Record the
   observed labels exactly.
7. **Attachments and MCPs:** explicit POU attachment; an engineering MCP call
   and a Knowledge answer with sources using the operator corpus.
8. **Cold start with restored editors.** Close the IDE normally with two PLC
   editors and the docked Assistant pane open. Start the IDE cold (first start
   after logon) and open the solution. Record the time until "Preparing
   Solution" ends, whether the toolbox initializes, and whether the pane binds
   to the restored editor. Then repeat with the pane closed. For an
   Assistant-disabled comparison, the operator moves the payload folder outside
   `Extensions` with the IDE closed and updates the marker. This needs elevation
   and is reversible. Do not delete `.suo` files or toolbox caches. Use a Shell
   activity log only on a controlled reproduction.
9. **Shutdown:** close the IDE normally; no owned Assistant process remains.
   Unrelated IDEs and TwinCAT services stay untouched.
10. **Update and rollback** to the previous payload (item 3); configuration,
    chats, logins and project bindings remain.

Record input, expected and observed result and exact versions per step. Then
update the gate status in `native/host-targets.json`. A green inventory,
static test or build does not change a gate status.

## Installer integration (contract)

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File Get-AssistantHostInventory.ps1 `
  -RequireAlphaTarget -OutputPath <ignored-path>\host-inventory.json
```

- Exit code `0`: at least one host is eligible. Exit code `3`: no eligible host.
  Any other code is an error and must abort the installation.
- `evaluation.hosts[]` gives `hostId`, `kind`, `architecture`, `targetId`,
  `classification`, `installerDecision` (`eligible`/`refuse`), `reasons`,
  `warnings`, per-gate `gates` and `openGates`. `facts.hosts[]` with the same
  `id` gives `installRoot`, `executable`, `assistantPayloads[]`,
  `configurationChangedMarker` and `running[]`.
- The installer selects a host with `installerDecision = eligible` and a target
  implemented by its transaction. The target's `payload.installDirectory` and
  `payload.configurationChangedMarker` are relative to `installRoot`.
- `running[]` not empty: ask the operator to close that IDE and re-run the
  inventory. Never terminate an IDE.
- Warnings such as "N Assistant payloads are discoverable", a payload
  architecture mismatch or an unexpected installation mechanism must be resolved
  or shown to the operator; never add a second payload next to an existing one.
- `-InventoryPath` re-evaluates a recorded document (any platform), for example
  in CI or for support.
- Paths below the user profile are reported as `%USERPROFILE%`. Process command
  lines, solution paths and AMS Net IDs are not collected.

## Verification performed for the original 4024 record

- Live read-only inventory on this machine under Windows PowerShell 5.1 and
  PowerShell 7.6. The set of IDE processes was identical before and after.
- `node --test tests/host-inventory.test.mjs`: 12 checks, also with
  `TC_TEST_POWERSHELL=pwsh`. They cover target/manifest contracts, a
  read-only source contract, synthetic classification of every matrix row and
  failure mode, re-evaluation and exit codes, and the live collection when
  running on Windows.
- `native/Tests`: 13 host-classification regressions (145 checks in total).
- Both IdeHost payloads compile with the new Diagnose row. The compiled reader
  was loaded in a 32-bit PowerShell outside any IDE: it read TwinCAT
  3.1.4024.78 from the registry and classified the process as `unknown`.
  The payload was not installed, and the IDE-Host row has not been seen in a
  real IDE.

## Open

- Open 4024 acceptance gates and further 4026 verification of provider login,
  project and editor context, and live PLC workflows.
- Full Visual Studio 2022/2026 compatibility.
- TwinCAT inside the installed VS2019 Community: not launched. Whether it loads
  TwinCAT and the Assistant would need a new payload target and an operator
  decision.
- The 4024 acceptance record covers TwinCAT 3.1.4024.78 on Windows 11
  25H2/26200.
- The WebView2 minimum runtime for SDK 1.0.4258.31 is not established. Only
  observed runtime versions are recorded.
