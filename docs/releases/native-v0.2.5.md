# TwinCAT Assistant 0.2.5

TwinCAT Assistant 0.2.5 gives provider consent and MCP setup more time on
industrial PCs and sets a WebView2 Runtime minimum for embedded chat. The
application version is `0.2.5` and the native assembly, file and VSIX version
is `0.2.5.0`.

## Changes since 0.2.4

- **Provider consent and MCP setup waits.** `NativeModelConsent.ConfigureAsync`
  now waits up to 180 seconds (previously 15), and `NativeMcpProject.PrepareAsync`
  waits up to 240 seconds (previously 120). The `AllowProviderAsync` WebView
  policy readback deadline rose from 20 to 45 seconds. In
  `src/native-chat-model.mjs`, `main` and `configureNativeModel` run within
  `withPackageVerificationScope`, so provider consent verifies the package
  inventory once per request and avoids repeated verification on slower
  industrial PCs.
  [IPC timeout and verification changes](https://github.com/Auda29/twincat-assistant/commit/f3c819ff62d79f61d725a2ddf51c0e6c903af3ec)
- **WebView2 Runtime 111.0.0.0 or later.** All three supported host targets
  declare `webView2Runtime.minimumVersion = "111.0.0.0"`. The OpenChamber
  UI uses Tailwind CSS v4 layout and `color-mix()`, which require Chromium
  111 or later. Preflight normalizes two-, three- and four-part versions
  before comparison and reports older runtimes such as `105.0.1343.27` on
  older Windows 10 LTSC images as `prerequisite-missing`. Update WebView2
  Runtime on those images before installing.
  [Runtime prerequisite](https://github.com/Auda29/twincat-assistant/commit/dbe6a5a87a4224ff571fde80b6c64098456a8030) ·
  [Version normalization](https://github.com/Auda29/twincat-assistant/commit/5863523eded17d6c521354e513c7e231efe53396)
- **Embedded chat viewport fallback.** `src/embedded-chat.mjs` injects a
  scoped `@supports not (height:100dvh)` rule. Engines without `dvh` use
  `height: 100vh` for `.main-content-safe-area` and `min-height: 100vh`
  for `.min-h-dvh` so the chat layout retains its height. Chromium 108 and
  later already support `dvh` and skip the fallback.
  [Viewport fallback](https://github.com/Auda29/twincat-assistant/commit/dbe6a5a87a4224ff571fde80b6c64098456a8030)
- **Host and installer support.** The dual-architecture Setup EXE and MSI
  support TwinCAT 3.1.4026.29 with TcXaeShell 17.0 (64-bit / Shell64) or
  15.0 (32-bit), and TwinCAT 3.1.4024.78 with TcXaeShell 15.0 (32-bit).
  They carry forward Windows 10 LTSC uninstall fixes and reconnect retained
  settings and project workspaces to the current package after a clean
  uninstall and reinstall into the same managed directory, including across
  an x86-to-amd64 host switch. Faster bounded manifest verification and the
  Remote Desktop loading animation also carry forward.
  [0.2.4 release notes](https://github.com/Auda29/twincat-assistant/blob/main/docs/releases/native-v0.2.4.md)

## Installation and pinned inputs

The [`native-v0.2.5` GitHub Release](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.5)
provides four Windows x64 release assets built with
[Build-Release.ps1](https://github.com/Auda29/twincat-assistant/blob/main/scripts/Build-Release.ps1):

- `TwinCAT-Assistant-0.2.5-x64.msi`
- `TwinCAT-Assistant-0.2.5-x64-setup.exe`
- `SHA256.txt`
- `BUILD_PROVENANCE.json`

Close TcXaeShell, verify the downloaded installer against `SHA256.txt` and run
the MSI or Setup EXE. For a standard managed upgrade, keep the existing
installation directory and host selection.
[Installation](https://github.com/Auda29/twincat-assistant/blob/main/docs/INSTALLATION.md) ·
[Previous GitHub Release](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.4)

- Engineering MCP `0.8.0` is pinned at `4fc76b48dc281676f4833e3253a5a9f56edea0b3`.
  [Engineering lock](https://github.com/Auda29/twincat-assistant/blob/main/upstream/engineering-lock.json)
- Knowledge MCP `0.1.3` is pinned at `8c494a8d73f695cc751c8d1a5146ed55c696b2a1`.
  [Knowledge lock](https://github.com/Auda29/twincat-assistant/blob/main/upstream/knowledge-lock.json)

## Local verification

- The native build passed for x86 and amd64 using .NET SDK 8.0.425.
  Both builds report `0.2.5.0` in the assembly, file and packaged VSIX manifest.
  The amd64 host references `Microsoft.VisualStudio.Threading 17.12.0.0`.
- Host collection, host inventory, embedded chat and native model fixtures
  passed all 60 tests with zero failures or skips.
- The MSI fixture passed extraction and integrity checks, signature checks,
  host selection guards and uninstall staging. WiX reported `WIX1076`
  (`ICE61`) for the same-version upgrade rule.
