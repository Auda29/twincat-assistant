# TwinCAT Assistant 0.2.0 Beta 15

## MIT licensing and Knowledge MCP 0.1.3

TwinCAT Assistant, `twincat-mcp-mono` and `twincat-knowledge-mcp` now use the
MIT License. Redistributed components retain their upstream licenses and
notices. The [Knowledge lock](../../upstream/knowledge-lock.json) pins release
`v0.1.3` at `8c494a8d73f695cc751c8d1a5146ed55c696b2a1`. The build verifies
the embedded `LICENSE` in the wheel against its pinned SHA-256. This license
replaces the version-specific redistribution permission used for Knowledge 0.1.2.

Managed installations launch Knowledge MCP directly through
`runtime/mcp/knowledge/python/python.exe -I -B -m twincat_knowledge`.
Removing `twincat-knowledge.exe` eliminates the `KnowledgeLauncher.cs` wrapper
and its `csc.exe` compilation step, reducing behaviors that can trigger
endpoint detection. Managed configurations follow the selected payload across
Beta 6–14 upgrades and rollbacks, including rollback to the older launcher.
Standalone operator installations can still select a single Knowledge executable.

## Managed uninstall

Close TcXaeShell, run Setup, select the existing managed directory and choose
**Deinstallieren** (**Uninstall**). The same action is available from the
installer command line.

```powershell
& $setup -Action Uninstall -InstallRoot 'C:\Program Files\TwinCatAssistant'
```

Setup removes the managed application, retained versions and owned host
extension. It refreshes the TcXaeShell extension cache and preserves chats,
provider settings, Knowledge data and logs under `%LOCALAPPDATA%\TwinCatAssistant`.

Removal refuses ambiguous ownership or unsafe paths. The transaction verifies
the volume path, rejects unsafe SUBST aliases and junctions, binds the live
extension to a retained managed version, and pins directory handles to guard
against path replacement between verification and removal. Recover pending
installer transactions before uninstalling. See the [installer contract](../INSTALLER_CONTRACT.md).

## Installer hardening and code signing

- The Assistant's own PE binaries include VersionInfo with company `Auda29`
  and product `TwinCAT Assistant`.
- Plaintext `Inspect-HostInterop.ps1` replaces the encoded PowerShell command
  and `ReflectionOnlyLoad(ReadAllBytes)` metadata inspection.
- `Bootstrap.cs` uses an ACL-protected private extraction directory. The
  builder publishes the finished setup EXE by atomic rename after staging cleanup.
- The provider-agnostic signing hook signs staged artifacts before packaging
  and the final setup executable after linking. `Sign-ReleaseArtifact.ps1`
  verifies the Authenticode signature and its bound RFC 3161 timestamp before
  checksums are generated. See the [code signing, privacy and uninstall policy](../CODE_SIGNING.md).

Beta 15 installers are unsigned pending Authenticode signing provider
onboarding. SignPath Foundation prequalification is in progress.

## Hosted CI and dependency maintenance

The root lockfile updates `cross-spawn` from `7.0.6` to `7.1.2` to address
[GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m).
The OpenChamber overlay validates deferred-send errors with an explicit schema
for pending profile switches and changed chat selection. This fixes the
source-contract lint check.
Hosted [Portable checks](https://github.com/Auda29/twincat-assistant/actions/runs/47087689058)
passed on `main` after these fixes.

## Installation and pinned inputs

Application `0.2.0-beta.15` uses native version `0.2.0.21`. The supported
installation target is TcXaeShell 15 x86 with TwinCAT 3.1.4024.78 on Windows x64.
Close the IDE and update a managed installation in its existing directory.
Verify the setup EXE against `SHA256.txt` before running it. See
[installation](../INSTALLATION.md) and [profiles](../EDITOR_PROFILE.md).

Engineering MCP remains pinned at `0.7.0`
(`45f52011c48ab571b5c527fb22df4d6273c701c7`). The
[Engineering lock](../../upstream/engineering-lock.json) records the release
receipt, archives and tool catalogs.

## Local verification

- All 240 Node tests passed. The extension build succeeded, and the root
  dependency audit reported zero vulnerabilities.
- The Windows Knowledge rollback fixture passed all nine Beta 6–14 cases.
  Each case upgraded to Beta 15, rolled back to the original launcher and
  upgraded again with its project workspace and history intact.
- Both x86 and amd64 Release host builds succeeded with .NET SDK 8.0.425.
  The .NET 8 runner passed 1,553 native policy, context and chat regressions.
  Both VSIX manifests and host DLL file versions reported `0.2.0.21`.
- The signing, installer, profile and wizard fixtures passed, including
  timestamp validation, update and rollback, uninstall ownership checks,
  user-data preservation and forwarding of the Uninstall action.

Verification used synthetic projects and standalone fixtures.
Full workflow acceptance in the installed TwinCAT 3.1.4024.78 host remains
open. The TwinCAT 4026 / Shell64 installer target remains disabled.
