# TwinCAT Assistant 0.2.2

TwinCAT Assistant 0.2.2 supports TwinCAT 3.1.4026.29 with TcXaeShell 17.0
(64-bit / Shell64) or TcXaeShell 15.0 (32-bit) on Windows x64. TwinCAT
3.1.4024.78 with TcXaeShell 15.0 (32-bit) remains supported. The application
version is `0.2.2` and the native assembly, file and VSIX version is `0.2.2.0`.

## Changes since 0.2.1

- **TwinCAT 4026 and Shell64.** The application package carries both
  `host/x86` and `host/amd64`, with the same reviewed MSIL Engineering host
  provider in both payloads. The amd64 host uses the Visual Studio 17.12 Shell
  SDK baseline and references `Microsoft.VisualStudio.Threading 17.12.0.0`.
  [Host acceptance matrix](https://github.com/Auda29/twincat-assistant/blob/main/docs/HOST_ACCEPTANCE_MATRIX.md)
- **Host and interop discovery.** Preflight checks the exact registry view
  and key for each shell. The 4026-only fallback resolves
  `TCatSysManagerLib.dll` at its exact .NET Framework 4.x GAC path, verifies
  CLR identity and rejects reparse points along the path.
- **Setup host selection.** The Setup EXE wizard lists eligible hosts and
  defaults to Shell64 17.0 for fresh installs when both 4026 shells are eligible. A fresh MSI
  install uses the same default and accepts an explicit `HOSTID`. MSI
  repair and upgrade reject a selection that conflicts with the saved host.
  [Installation](https://github.com/Auda29/twincat-assistant/blob/main/docs/INSTALLATION.md)
- **Managed relocation and policy rollback.** Host-aware checks cover all
  three targets, with rollback compatibility for retained 0.2.1 payloads.
  Rollback requires a complete verified retained payload.
- **Windows 10 LTSC uninstall.** MSI and Setup EXE use Win32 enumeration for
  volume paths during uninstall, fixing cleanup on Windows build `19044`
  with .NET Framework 4.x.

## Installation and pinned inputs

The four Windows x64 release assets below are pending the release build.
The [`native-v0.2.2` GitHub Release](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.2)
will list the verified SHA-256 hashes for both installers at publication.
[Build-Release.ps1](https://github.com/Auda29/twincat-assistant/blob/main/scripts/Build-Release.ps1)

- `TwinCAT-Assistant-0.2.2-x64.msi`
- `TwinCAT-Assistant-0.2.2-x64-setup.exe`
- `SHA256.txt`
- `BUILD_PROVENANCE.json`

Once published, close TcXaeShell, verify the installer against `SHA256.txt`
and run the MSI or Setup EXE. For a standard managed upgrade, keep the
existing installation directory and host selection.
[0.2.1 GitHub Release](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.1)

- Engineering MCP `0.8.0` is pinned at `4fc76b48dc281676f4833e3253a5a9f56edea0b3`.
  [Engineering lock](https://github.com/Auda29/twincat-assistant/blob/main/upstream/engineering-lock.json)
- Knowledge MCP `0.1.3` is pinned at `8c494a8d73f695cc751c8d1a5146ed55c696b2a1`.
  [Knowledge lock](https://github.com/Auda29/twincat-assistant/blob/main/upstream/knowledge-lock.json)

## Local verification

- The native build passed for x86 and amd64 using .NET SDK 8.0.425.
  Both built host assemblies and generated VSIX manifests report `0.2.2.0`.
  The built amd64 host references `Microsoft.VisualStudio.Threading 17.12.0.0`.
- Host collection, inventory and acceptance fixtures passed 20 tests with
  zero failures or skips.
- The MSI fixture passed package extraction and integrity checks, signature
  checks, host selection guards and uninstall staging. WiX reported
  `WIX1076` (`ICE61`) for the same-version upgrade rule.

## Live host verification

On Windows 10 IoT Enterprise LTSC 2021 (`19044.4046`) with TwinCAT 3.1.4026.29,
both shells passed MSI installation, extension launch, child-process cleanup
on IDE exit and MSI uninstall. Shell64 also passed MSI repair. The default MSI
selected the 64-bit shell, and explicit `HOSTID=tcxaeshell:TcXaeShell\15.0`
selected the 32-bit shell. Each install left the other shell untouched. The
verification involved zero provider logins or PLC runtime changes.
[Reference machine and evidence](https://github.com/Auda29/twincat-assistant/blob/main/docs/HOST_ACCEPTANCE_MATRIX.md#twincat-4026-reference-machine)

## Remaining work

Live provider login and PLC online and edit execution on 4026 remain unverified.
The private ST section-editor buffer reader remains gated to
`TwinCATPlcControl 3.1.4024.0`. Saved-file ST reading and editing use
Engineering MCP.
[ST transactions](https://github.com/Auda29/twincat-assistant/blob/main/docs/NORMAL_ST_TRANSACTIONS.md)

Full Visual Studio 2022 requires separate host acceptance. SignPath Foundation
prequalification remains open. Both installer formats are planned to ship
unsigned.
[Code signing](https://github.com/Auda29/twincat-assistant/blob/main/docs/CODE_SIGNING.md) ·
[Roadmap](https://github.com/Auda29/twincat-assistant/blob/main/docs/ROADMAP.md)
