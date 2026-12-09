# TwinCAT Assistant 0.2.3

TwinCAT Assistant 0.2.3 preserves managed settings and project workspaces
when you uninstall an earlier version and install the new version into the
same managed installation directory. The application version is `0.2.3`
and the native assembly, file and VSIX version is `0.2.3.0`.

## Changes since 0.2.2

- **Managed profiles and projects after reinstall.** When uninstall removes
  `versions/<old>` and preserves `%LOCALAPPDATA%\TwinCatAssistant\operator-state`,
  the new installation automatically rebases managed global settings, project
  workspaces and pending project configuration journals to the current package.
  Chat history, provider settings and Knowledge corpus files stay in place,
  including when switching from an x86 host to amd64.
  [Profile relocation](https://github.com/Auda29/twincat-assistant/commit/8f53b1cedb36d66955ff7dae7a477b48d01616d1) ·
  [Project journal recovery](https://github.com/Auda29/twincat-assistant/commit/1b496046395dd4eab759249d92524a9332d52126)
- **Relocation validation.** Retained sibling directories still require full
  manifest, marker and reparse-point verification. When the old directory is
  absent, relocation requires the parsed policy to serialize identically to
  the reconstructed historical policy, valid user-owned configuration files
  and a version name that Windows does not reserve. Raw `.` and `..` path
  segments are refused.
  An absent version still named by `state.json.previous` is refused.
  [Updated relocation contract](https://github.com/Auda29/twincat-assistant/blob/main/docs/INSTALLER_RELOCATION.md)
- **Host and installer support.** Both the Setup EXE and MSI carry x86 and
  amd64 host payloads. They support TwinCAT 3.1.4026.29 with TcXaeShell 17.0
  (64-bit / Shell64) or 15.0 (32-bit), and TwinCAT 3.1.4024.78 with
  TcXaeShell 15.0 (32-bit). Both installer formats retain the Windows 10
  LTSC uninstall fix.
  [0.2.2 release notes and host verification](https://github.com/Auda29/twincat-assistant/blob/main/docs/releases/native-v0.2.2.md)

## Installation and pinned inputs

The [`native-v0.2.3` GitHub Release](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.3)
provides four Windows x64 release assets built with
[Build-Release.ps1](https://github.com/Auda29/twincat-assistant/blob/main/scripts/Build-Release.ps1):

- `TwinCAT-Assistant-0.2.3-x64.msi`
- `TwinCAT-Assistant-0.2.3-x64-setup.exe`
- `SHA256.txt`
- `BUILD_PROVENANCE.json`

Close TcXaeShell, verify the downloaded installer against `SHA256.txt` and run
the MSI or Setup EXE. For a standard managed upgrade, keep the existing
installation directory and host selection.
[Installation](https://github.com/Auda29/twincat-assistant/blob/main/docs/INSTALLATION.md)

- Engineering MCP `0.8.0` is pinned at `4fc76b48dc281676f4833e3253a5a9f56edea0b3`.
  [Engineering lock](https://github.com/Auda29/twincat-assistant/blob/main/upstream/engineering-lock.json)
- Knowledge MCP `0.1.3` is pinned at `8c494a8d73f695cc751c8d1a5146ed55c696b2a1`.
  [Knowledge lock](https://github.com/Auda29/twincat-assistant/blob/main/upstream/knowledge-lock.json)

## Local verification

- The native build passed for x86 and amd64 using .NET SDK 8.0.425. Both host
  assemblies, file versions and generated VSIX manifests report `0.2.3.0`.
  The amd64 host references `Microsoft.VisualStudio.Threading 17.12.0.0`.
- Managed relocation, host collection and host inventory fixtures passed 17
  tests with zero failures or skips.
- The MSI fixture passed extraction and integrity checks, signature checks,
  host selection guards and uninstall staging. WiX reported `WIX1076`
  (`ICE61`) for the same-version upgrade rule.
