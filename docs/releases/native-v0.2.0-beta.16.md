# TwinCAT Assistant 0.2.0 Beta 16

## Windows MSI and Setup EXE

The WiX Toolset v5.0.2 MSI installs per machine and registers TwinCAT Assistant
in Windows **Apps & Features** for uninstall. It persists `INSTALLROOT` and
`HOSTID` in the registry and rejects conflicting selections during repair.
Uninstall stages removal so Windows Installer can roll it back if the MSI
transaction fails. The MSI payload verifier checks the signed WiX 5.0.2 native DLLs
against pinned SHA-256 digests and verifies their Authenticode signatures.

Machine-wide upgrades run as `SYSTEM` and preserve existing operator policy
rollback bindings. The installer checks for overlap with ACL-protected
operator state and refuses unsafe paths. The Setup EXE also supports managed
uninstall through **Deinstallieren** (**Uninstall**) in the wizard or through
its command line. Both uninstall paths preserve per-user data.

The release pipeline builds the MSI and EXE from the same application payload
and verifies the SHA-256 of `application-manifest.json` extracted from each.
`SHA256.txt` lists both installer files. `BUILD_PROVENANCE.json` records the
shared manifest digest and the build and verification steps for both formats.
The release has four planned assets.

- `TwinCAT-Assistant-0.2.0-beta.16-x64.msi`
- `TwinCAT-Assistant-0.2.0-beta.16-x64-setup.exe`
- `SHA256.txt`
- `BUILD_PROVENANCE.json`

Both installer formats remain unsigned pending Authenticode signing provider
onboarding. SignPath Foundation prequalification is in progress.
See the [installer contract](../INSTALLER_CONTRACT.md) and
[code-signing policy](../CODE_SIGNING.md).

## Upgrade after legacy Knowledge launcher quarantine

When upgrading a managed Beta 6–14 installation, migration can rebase operator
state and project workspaces to the bundled Python even if antivirus or EDR
has quarantined `runtime/mcp/knowledge/twincat-knowledge.exe` from the retained
previous version. That narrowly scoped exception applies only to the missing
launcher during forward migration. Tampering, symlinks and missing or modified
files elsewhere still block migration. Installer rollback requires a fully
verified retained payload and refuses one with a missing launcher.

## TwinCAT IDE menu

Open the TwinCAT Assistant tool window from **TwinCAT → TwinCAT Assistant** or
**View → Other Windows → TwinCAT Assistant**. Both placements use the same
command and icon. The menu resource advances from revision `3` in Beta 15 to
revision `4` in Beta 16 so upgraded TcXaeShell installations are eligible to
re-merge the updated menu table. A live Beta 15 upgrade still needs verification.

## Installation and pinned inputs

Application `0.2.0-beta.16` uses native version `0.2.0.22`. The supported
installation target is TcXaeShell 15 x86 with TwinCAT 3.1.4024.78 on Windows x64.
Close TcXaeShell, verify your installer against `SHA256.txt` and run the Windows
MSI or the companion Setup EXE. Update a managed installation in its existing
directory. See [installation](../INSTALLATION.md) and [profiles](../EDITOR_PROFILE.md).

- Engineering MCP `0.7.0` is pinned at `45f52011c48ab571b5c527fb22df4d6273c701c7`.
  [Engineering lock](../../upstream/engineering-lock.json)
- Knowledge MCP `0.1.3` is pinned at `8c494a8d73f695cc751c8d1a5146ed55c696b2a1`.
  Managed installations run the MIT-licensed wheel through bundled Python
  `3.12.10` with `python.exe -I -B -m twincat_knowledge`.
  [Knowledge lock](../../upstream/knowledge-lock.json)

## Local verification

- Both x86 and amd64 Release host builds passed with .NET SDK 8.0.425.
  Each DLL contains the compiled `Menus.ctmenu` resource. Both DLL file
  and assembly versions and both VSIX identities report `0.2.0.22`.
- The standalone .NET runner passed all 1,553 native policy, context and chat
  regressions.
- The serial Node suite passed 243 tests, with zero failures or skips.
- The Windows package and Knowledge migration fixtures passed all 15 tests.
  They covered nine Beta 6–14 round trips and a separate quarantined Beta 13
  launcher case that permitted forward migration and refused rollback.
- The extension build passed with PowerShell as the npm script shell. The root
  dependency audit reported zero vulnerabilities.
- The MSI, Setup wizard, managed installer and signing fixtures passed. The
  MSI fixture emitted WiX warning `WIX1076` (`ICE61`) for the same-version
  upgrade range. Installer checks used synthetic payloads and administrative
  extraction.

The full release artifact build and live installed TwinCAT workflow acceptance
remain open. The TwinCAT 4026 / Shell64 installer target remains disabled.
