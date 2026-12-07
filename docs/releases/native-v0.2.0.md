# TwinCAT Assistant 0.2.0

TwinCAT Assistant 0.2.0 is the first non-beta release for TwinCAT 3.1.4024.78
with TcXaeShell 15 x86 on Windows x64. The operator completed live acceptance on
that host with [Beta 17](native-v0.2.0-beta.17.md).

## Fixes since Beta 17

- After an approved staged change-set (`plc_source_apply_batch`), single source
  mutation or selective build, the host allows up to 1,500 ms for the same
  project chat to resume, within the three-second view verification deadline.
  This lets verified receipts survive the 180 ms TwinCAT document/save debounce.
  Project or chat switches and permission revocations still fail closed
  immediately. [`1eb9297`](https://github.com/Auda29/twincat-assistant/commit/1eb92974b8a1e2d147f9a1da6ed31f313f246358) ·
  [`ce95189`](https://github.com/Auda29/twincat-assistant/commit/ce95189d26bf3c15c26f8d4968feff3420f1c26f)
- Automatic Debug activation records the configured AMS Net ID and ADS port in
  Diagnostics and suppresses the persistent success banner in chat. Warning
  and error banners remain active. [`d71f26a`](https://github.com/Auda29/twincat-assistant/commit/d71f26ad473638bcce03b51b6771bc930fca1d82)

## Release scope

- **Analysis, Editor and Debug.** Explore saved code with semantic
  cross-references, call hierarchy, hardware topology, I/O links and PLC tasks.
  Editor and Debug support separately approved selective PLC builds and
  navigation to verified diagnostics. Debug uses read-only ADS to read and
  watch PLC variables or wait for conditions in an existing TwinCAT online session.
- **Staged Editor change-sets.** Engineering MCP 0.8.0 stages up to 20 related
  Structured Text edits and object creations in one WPF review with side-by-side
  diffs and creation details. Each applied edit has an undo journal and can be
  rolled back with separate native approval when its post-image still matches.
  If a batch stops partway through, prior successful items can remain applied.
  [Editor profile](../EDITOR_PROFILE.md)
- **Active-object focus and compact top bar.** The bound project chat carries
  the focused object identity and its saved, unsaved or unknown change status
  as metadata. Click the object pill to preview source, or use **More actions**
  to attach an explicit snapshot or bind the project. The tool window opens
  from **TwinCAT → TwinCAT Assistant**. Host and chat share a saved German or
  English language choice.
- **Local Knowledge search.** Knowledge MCP 0.1.3 searches a prepared corpus
  from locally installed Beckhoff InfoSys help. The broker prewarms the tool
  catalog for the active revision and allows 60 s for `tools/list` and 90 s for
  `tools/call` on cold starts. Managed installations run the wheel directly
  through bundled Python 3.12.10. [Knowledge setup](../KNOWLEDGE_SETUP.md)
- **Managed installation.** The per-machine Windows MSI supports uninstall
  through **Apps & Features**. The companion Setup EXE supports uninstall from
  the wizard or command line. Managed Beta 6–17 installations upgrade in place
  and can roll back with a complete verified retained payload. Profile data,
  chats and the prepared Knowledge corpus are preserved. [Installation](../INSTALLATION.md)

## Installation and pinned inputs

Application `0.2.0` uses native version `0.2.0.24`. Close TcXaeShell, verify
the installer against `SHA256.txt` and run the Windows MSI or companion
Setup EXE. For a managed upgrade, keep the existing installation directory.

- Engineering MCP `0.8.0` is pinned at `4fc76b48dc281676f4833e3253a5a9f56edea0b3`.
  [Engineering lock](../../upstream/engineering-lock.json)
- Knowledge MCP `0.1.3` is pinned at `8c494a8d73f695cc751c8d1a5146ed55c696b2a1`.
  [Knowledge lock](../../upstream/knowledge-lock.json)

The four planned assets are built by `scripts/Build-Release.ps1` and published under
[`native-v0.2.0`](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.0).

- [`TwinCAT-Assistant-0.2.0-x64.msi`](https://github.com/Auda29/twincat-assistant/releases/download/native-v0.2.0/TwinCAT-Assistant-0.2.0-x64.msi)
- [`TwinCAT-Assistant-0.2.0-x64-setup.exe`](https://github.com/Auda29/twincat-assistant/releases/download/native-v0.2.0/TwinCAT-Assistant-0.2.0-x64-setup.exe)
- [`SHA256.txt`](https://github.com/Auda29/twincat-assistant/releases/download/native-v0.2.0/SHA256.txt)
- [`BUILD_PROVENANCE.json`](https://github.com/Auda29/twincat-assistant/releases/download/native-v0.2.0/BUILD_PROVENANCE.json)

## Local verification

- The x86 and amd64 Release builds passed with .NET SDK 8.0.425 and emitted
  compiler and analyzer warnings. Both DLL assembly and file versions and
  both source and packaged VSIX manifest identities report `0.2.0.24`.
  Each DLL inside the VSIX matches its compiled build output.
- `Native.Tests` passed 1,653 policy, context and chat regressions.
  `Native.SourceBatch.Tests` passed 101 batch payload, receipt and WPF checks.
- `Test-ChatIntegration.ps1` passed 184 WPF/WebView2 checks with isolated
  state, including the profile picker, overflow snapshot action and composer
  attachment readback.
- `test-native-chat-startup.mjs` passed 175 native startup and guard checks,
  including transient suspension after an approved batch and automatic Debug
  diagnostics.
- The serial Node suite passed 252 tests with zero failures or skips.
- The Windows package and Knowledge rollback suite passed 20 tests with zero
  failures, cancellations or skips. It covered all 14 Beta 6–17 and Slice 1/2
  round trips plus the quarantined Beta 13 launcher case.
- The extension build passed with PowerShell as the npm script shell.
  `npm audit --omit=dev` reported zero vulnerabilities.

## Remaining work

Both installer formats remain unsigned pending SignPath Foundation
prequalification and Authenticode signing provider onboarding. The TwinCAT
4026 / TcXaeShell64 and Visual Studio 2022 installation targets remain disabled.
Editor Stage 2 (opt-in chat-scoped autopilot) and inline completion are planned
for 0.3.0 or later. [Code signing](../CODE_SIGNING.md) · [Roadmap](../ROADMAP.md)
