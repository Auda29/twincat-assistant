# TwinCAT Assistant 0.2.0 Beta 17

## Multi-object Editor Stage 1 — Staged Change-Set

Engineering MCP 0.8.0 stages up to 20 related Structured Text edits and object
creations through `plc_source_apply_batch` / `source.applyBatch`. The WPF
`SourceBatchApprovalDialog` presents the ordered change-set in one review,
with side-by-side `SourceDiffView` diffs and creation options and initial
text. One approval covers the exact sequence. A batch can chain
`declaration` and `implementation` edits in the same file and can create
members under a function block or program staged earlier in the batch.

Execution stops at the first failure. Earlier successful items can remain
applied. Each applied edit has an undo journal and can be rolled back with
separate native approval if its current content matches. Roll back edits to
the same file in reverse execution order. Creations have no source journal.
If the outcome is unknown, the native recovery guard pauses further mutations
until the operator inspects the project and acknowledges the result. Selective
builds still require separate approval. See [Editor profile](../EDITOR_PROFILE.md).

## Active-object focus and chat header

Messages in a matching bound project chat carry active-object identity and a
`Changes` field (`saved`, `unsaved` or `unknown`) in the metadata-only context header.
The assistant uses the identity and status to read the matching saved source
before asking for an attachment. The object pill still opens the local preview.
The **…** overflow menu contains explicit snapshot attachment and project
binding. The open menu refreshes its snapshot action as the active context changes.

## Knowledge MCP cold-start reliability

Knowledge MCP `tools/list` now allows 60 s (previously 15 s) and `tools/call`
allows 90 s (previously 30 s). The broker prewarms the tool catalog and caches
it per active revision. These changes give first-use queries more time when the
local InfoSys SQLite index is cold.

Managed installations from Beta 6–16 retain in-place profile and project
workspace migration and rollback. Forward migration from an older release can
still handle a quarantined legacy Knowledge launcher. Rollback requires the
complete verified retained payload.

## Installation and pinned inputs

Application `0.2.0-beta.17` uses native version `0.2.0.23`. The supported
installation target is TcXaeShell 15 x86 with TwinCAT 3.1.4024.78 on Windows x64.
Close TcXaeShell, verify the installer against `SHA256.txt` and run the Windows
MSI or companion Setup EXE. Update a managed installation in its existing
directory. See [installation](../INSTALLATION.md).

- Engineering MCP `0.8.0` is pinned at `4fc76b48dc281676f4833e3253a5a9f56edea0b3`.
  The 17-tool Editor catalog SHA-256 is `2cd33ebb00f5d0675fe91fd532c2b0efd2360289f91badde7b13cb77387fd411`.
  [Engineering lock](../../upstream/engineering-lock.json)
- Knowledge MCP `0.1.3` is pinned at `8c494a8d73f695cc751c8d1a5146ed55c696b2a1`.
  Managed installations run the MIT-licensed wheel through bundled Python
  `3.12.10` with `python.exe -I -B -m twincat_knowledge`.
  [Knowledge lock](../../upstream/knowledge-lock.json)

The release has four planned assets (published under [`native-v0.2.0-beta.17`](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.0-beta.17) once the release build completes):

- [`TwinCAT-Assistant-0.2.0-beta.17-x64.msi`](https://github.com/Auda29/twincat-assistant/releases/download/native-v0.2.0-beta.17/TwinCAT-Assistant-0.2.0-beta.17-x64.msi)
- [`TwinCAT-Assistant-0.2.0-beta.17-x64-setup.exe`](https://github.com/Auda29/twincat-assistant/releases/download/native-v0.2.0-beta.17/TwinCAT-Assistant-0.2.0-beta.17-x64-setup.exe)
- [`SHA256.txt`](https://github.com/Auda29/twincat-assistant/releases/download/native-v0.2.0-beta.17/SHA256.txt)
- [`BUILD_PROVENANCE.json`](https://github.com/Auda29/twincat-assistant/releases/download/native-v0.2.0-beta.17/BUILD_PROVENANCE.json)

Both installer formats remain unsigned while SignPath Foundation prequalification
and Authenticode provider onboarding are in progress. See the [code-signing policy](../CODE_SIGNING.md).

## Local verification

- Both x86 and amd64 Release host builds passed using .NET SDK 8.0.425.
  The builds emitted compiler and analyzer warnings. Both DLL assembly and
  file versions and both source and packaged VSIX identities report `0.2.0.23`.
- `Native.Tests` passed 1,653 policy, context and chat regressions.
  `Native.SourceBatch.Tests` passed 101 batch payload, receipt and WPF checks.
- The serial Node suite passed 252 tests with zero failures or skips.
- The Windows package and Knowledge migration suite passed 19 tests with zero
  failures or skips. It covered all 13 Beta 6–16 and Slice 1/2 round trips and
  the separate quarantined Beta 13 launcher case.
- The extension build passed with PowerShell as the npm script shell.
  `npm audit --omit=dev` reported zero vulnerabilities.

The full release artifact build and live installed TwinCAT acceptance remain
open. The TwinCAT 4026 / Shell64 installer target remains disabled.
