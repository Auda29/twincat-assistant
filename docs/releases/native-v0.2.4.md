# TwinCAT Assistant 0.2.4

TwinCAT Assistant 0.2.4 speeds up package verification and gives local chat
more time to start on industrial PCs. The application version is `0.2.4`
and the native assembly, file and VSIX version is `0.2.4.0`.

## Changes since 0.2.3

- **Faster package manifest verification.** `scripts/application-manifest.mjs`
  hashes up to 16 files concurrently to reduce startup verification time on
  slower IPC and VM disks. For files up to 256 KiB, the buffered read is
  bounded to the recorded size plus one byte to detect growth. Streamed reads
  verify the hashed byte count against the recorded size. Traversal keeps
  deterministic code-unit order, refuses symlinks and junctions, and produces
  identical manifest output for unchanged files.
  [Concurrent hashing](https://github.com/Auda29/twincat-assistant/commit/9903c3a73ad7912313641fa579cb7ef3cc31108c) ·
  [Bounded reads and byte-count checks](https://github.com/Auda29/twincat-assistant/commit/9ed8e8aa35ec8d9187157492408d61e406a66f45)
- **Longer cold-start waits.** `NativeChatRuntime.cs` raises the local chat
  startup wait from 80 to 240 seconds. `SplashIntegration.cs` raises the
  WebView2 navigation readiness wait from 60 to 90 seconds. These waits give
  cold-cache verification and antivirus scanning on industrial PCs more time
  before startup times out.
  [Startup changes](https://github.com/Auda29/twincat-assistant/commit/9903c3a73ad7912313641fa579cb7ef3cc31108c)
- **Loading animation over Remote Desktop.** `SplashIntegration.cs` animates
  the indeterminate loading indicator while the splash is loading, including
  when Windows disables `SystemParameters.ClientAreaAnimation` in Remote
  Desktop sessions.
  [Splash changes](https://github.com/Auda29/twincat-assistant/commit/9903c3a73ad7912313641fa579cb7ef3cc31108c)
- **Host and installer support.** Both the Setup EXE and MSI carry x86 and
  amd64 host payloads. They support TwinCAT 3.1.4026.29 with TcXaeShell 17.0
  (64-bit / Shell64) or 15.0 (32-bit), and TwinCAT 3.1.4024.78 with
  TcXaeShell 15.0 (32-bit). Both installer formats retain the Windows 10
  LTSC uninstall fix. A clean reinstall into the same managed directory
  reconnects retained settings and project workspaces to the current package,
  including across an x86-to-amd64 host switch.
  [0.2.3 release notes](https://github.com/Auda29/twincat-assistant/blob/main/docs/releases/native-v0.2.3.md)

## Installation and pinned inputs

The [`native-v0.2.4` GitHub Release](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.4)
provides four Windows x64 release assets built with
[Build-Release.ps1](https://github.com/Auda29/twincat-assistant/blob/main/scripts/Build-Release.ps1):

- `TwinCAT-Assistant-0.2.4-x64.msi`
- `TwinCAT-Assistant-0.2.4-x64-setup.exe`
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
  assemblies, file versions and generated VSIX manifests report `0.2.4.0`.
  The amd64 host references `Microsoft.VisualStudio.Threading 17.12.0.0`.
- Application manifest, managed relocation, host collection and host inventory
  fixtures passed 23 tests with zero failures or skips.
- The MSI fixture passed extraction and integrity checks, signature checks,
  host selection guards and uninstall staging. WiX reported `WIX1076`
  (`ICE61`) for the same-version upgrade rule.
