# TwinCAT Assistant 0.2.1

TwinCAT Assistant 0.2.1 targets TwinCAT 3.1.4024.78 with TcXaeShell 15 x86 on
Windows x64. The application version is `0.2.1` and the native assembly, file
and VSIX version is `0.2.1.0`.

## Changes since 0.2.0

- **Project documentation and context folders.** Stages 1–3 add per-project
  folder selection with optional exclusions, read-only document tools across
  Analysis, Editor and Debug, ad-hoc file and PDF-page attachments, and an
  incremental SQLite FTS5 search index. Schematics can be rendered as PNG
  with Windows' built-in PDF renderer. No external dependencies were added.
  [Project documentation guide](https://github.com/Auda29/twincat-assistant/blob/main/docs/PROJECT_DOCS.md)
- **Model and reasoning effort.** Switching among Analysis, Editor and Debug
  keeps the selected model and reasoning effort in the same chat.
- **Embedded slash commands.** The composer keeps TwinCAT commands plus
  `/undo`, `/redo`, `/compact` and `/timeline`. It hides upstream OpenChamber
  workflow commands and OpenCode's built-in `/init`. The built-in command
  also cannot be dispatched by typing it directly. User- and project-defined
  `/init` commands remain available.
- **Managed upgrade and rollback.** Local Windows fixtures cover C0, Beta
  6–17 and the `0.2.0` ↔ `0.2.1` upgrade and rollback. The project workspace's
  `project-docs.json` is preserved on rollback. A rollback requires the
  complete verified retained payload.
  [Installation](https://github.com/Auda29/twincat-assistant/blob/main/docs/INSTALLATION.md)

## Installation and pinned inputs

The four Windows x64 release assets below are pending the release build.
The `native-v0.2.1` GitHub Release will list the verified SHA-256 hashes for
both installers at publication.
[Build-Release.ps1](https://github.com/Auda29/twincat-assistant/blob/main/scripts/Build-Release.ps1)

- `TwinCAT-Assistant-0.2.1-x64.msi`
- `TwinCAT-Assistant-0.2.1-x64-setup.exe`
- `SHA256.txt`
- `BUILD_PROVENANCE.json`

Once published, close TcXaeShell, verify the installer against `SHA256.txt`
and run the MSI or Setup EXE. For a managed upgrade, keep the existing
installation directory.

- Engineering MCP `0.8.0` is pinned at `4fc76b48dc281676f4833e3253a5a9f56edea0b3`.
  [Engineering lock](https://github.com/Auda29/twincat-assistant/blob/main/upstream/engineering-lock.json)
- Knowledge MCP `0.1.3` is pinned at `8c494a8d73f695cc751c8d1a5146ed55c696b2a1`.
  [Knowledge lock](https://github.com/Auda29/twincat-assistant/blob/main/upstream/knowledge-lock.json)

## Local verification

- The OpenChamber UI source build and type check passed. UI lint reported
  zero errors and 11 warnings. The editor overlay suite passed 41 tests,
  including cached and fresh lookup of built-in and configured `/init`.
- The serial Node.js suite passed 324 tests with zero failures or skips.
- The Windows package-builder and rollback suite passed 18 tests with zero
  failures or skips. It verified 16 round trips, including
  `0.2.0` ↔ `0.2.1` with `project-docs.json` preserved.
- The x86 and amd64 host projects evaluated to assembly and file version
  `0.2.1.0` and informational version `0.2.1` using .NET SDK 8.0.425.
  Both source VSIX manifests declare `0.2.1.0`.

## Remaining work

The prior release's live operator acceptance on TwinCAT 3.1.4024.78 applies
to the [0.2.0 release line](https://github.com/Auda29/twincat-assistant/blob/main/docs/releases/native-v0.2.0.md) and was completed with
[Beta 17](https://github.com/Auda29/twincat-assistant/blob/main/docs/releases/native-v0.2.0-beta.17.md). Live operator acceptance for 0.2.1
follows the release build and installation.

SignPath Foundation prequalification remains open. Both installer formats are
planned to ship unsigned. TwinCAT 4026 / TcXaeShell64 and Visual Studio 2022
installation targets remain disabled in 0.2.1. **TwinCAT 4026 / TcXaeShell64**
is the first priority for the next release.
[Code signing](https://github.com/Auda29/twincat-assistant/blob/main/docs/CODE_SIGNING.md) ·
[Roadmap](https://github.com/Auda29/twincat-assistant/blob/main/docs/ROADMAP.md)
