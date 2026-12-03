# Windows installer and integration contract

Both Windows installer formats are built from the same absolute application staging directory.

```powershell
.\scripts\Build-WindowsInstaller.ps1 -PackageDirectory C:\staging\application -OutputDirectory C:\staging\installer
.\scripts\Build-WindowsMsiInstaller.ps1 -PackageDirectory C:\staging\application -OutputDirectory C:\staging\installer
```

The package uses the schema in `a56eb368`: `{schemaVersion:1,version,
platform:'win32',architecture:'x64'|'arm64',files:[{path,size,sha256}]}`. It
must additionally contain the unpacked x86 extension in `host/x86/`, including
`extension.vsixmanifest` and `TwinCatAssistant.IdeHost.dll`. The manifest must
identify `TwinCatAssistant.Native.X86`, IntegratedShell and x86. Host process
architecture is independent of the application architecture. The staging
builder must omit `TCatSysManagerLib.dll` and opaque `.vsix` files; the installer
refuses them. The complete manifest checks file sizes and hashes, path safety,
ordering, inventory and links. It does not authenticate the publisher.

The production EXE accepts `-Action Install|Rollback|Uninstall -InstallRoot <absolute>`
and optionally `-HostId <inventory host id>`. It runs its included
`Get-AssistantHostInventory.ps1 -RequireAlphaTarget` against this machine; no
supplied inventory parameter is accepted. It requires exactly one selected
registered `tcxaeshell-x86-tc4024` instance, matching DTE and executable paths,
TwinCAT `3.1.4024.78`, registered TwinCAT install root, x86 shell, WebView2 and
.NET Framework from inventory. It refuses a running selected shell or one whose
process path cannot be inspected. Close it manually; nothing is terminated.
Other shells and builds remain unaccepted.

Before registration or rollback, the selected application's Windows helper and
its runtime contract are checked. A matching .NET 8 runtime must be installed
in the system Program Files `dotnet` directory; having only a later major
runtime is insufficient. Preflight reports this prerequisite without changing
the application package or installing a system runtime. It requires no SDK.

The interop DLL must be at `Components/TcBlockDiagram/Common/TCatSysManagerLib.dll`
under the registered TwinCAT installation. Its .NET assembly identity must match
the host assembly's reference; the installer copies that local DLL into the
installed extension and the local rollback snapshot. This verifies identity,
not every API or live loader behavior. The source build still uses its explicit
`TwinCatInteropPath` and `Private=true`; the staging builder must remove the
copied DLL from the distribution before generating its manifest. The repository
contains no evidence that redistribution of the Beckhoff DLL is permitted, and
no project license is specified. Retain applicable upstream notices. The
installer does not determine rights for arbitrary nested archives.

The extension is deployed to the target's `Common7/IDE/Extensions/
TwinCatAssistant.Native.X86`; the existing `extensions.configurationchanged`
file's timestamp is updated without changing contents. `/UpdateConfiguration`
is not used. Existing unowned extension directories and other discovered
Assistant payloads are refused; no old installation is adopted or deleted.
The chosen install root must be separate from the host extension search path
and initially empty. A lock serializes operations. Each version retains its
manifest-validated application and extension snapshot there. The extension is
staged outside the search directory, swapped while the host is closed, and
restored after a caught failure; a journal makes an interrupted transaction fail
closed for manual recovery. Current state and the old payload are retained.
Snapshots are checked against application files, local interop and installer
metadata. This does not cover every power-loss or concurrent host-start window;
inspect `transaction.pending` and the paths it records before recovery. Never
delete an unknown extension or user data. Chats, logins, project bindings and license data are not copied or restored.
The new C1 rollback path selectively downgrades only validated managed policy
and packaged paths under existing journals/locks. It requires the new installer,
recorded same-user StateRoot and an exact known C0 capability. See
[policy rollback](POLICY_ROLLBACK.md).

Uninstall uses the same live host and profile preflight. It requires a marked
installation root with valid state for the selected host and no pending
transaction. If the extension exists, its owner marker and application selector
must match the installation. Uninstall refuses reparse points in either tree,
removes the owned extension and all installed versions, and updates the host
marker even when the extension was already removed. It skips application
package and .NET 8 runtime validation and preserves per-user data and policy
state. See [uninstall instructions](CODE_SIGNING.md#system-changes-and-uninstall-instructions).

## Windows Installer package

The per-machine package is named `TwinCAT-Assistant-<version>-<arch>.msi`.
The builder uses the WiX Toolset 5.0.2 SDK and locked UI and Util NuGet
extensions with .NET SDK 8.0.425. Supply `-DotNetRoot` to select an SDK
directory, or use `DOTNET_ROOT` or the `dotnet.exe` on `PATH`. No machine-wide
WiX installation is required.

The MSI stages the payload ZIP, installer scripts and setup metadata under
`[CommonFiles64Folder]Auda29\TwinCAT Assistant\Setup`. Only SYSTEM and
Administrators have access to that directory. The MSI stores `INSTALLROOT`
and an explicitly selected `HOSTID` under `HKLM\SOFTWARE\Auda29\TwinCAT Assistant`.
The default managed root is `[ProgramFiles64Folder]TwinCatAssistant`. The
Windows Installer directory picker sets the managed root on a first install.
The host transaction owns the managed application and TwinCAT extension trees.

The native WiX Util custom action runs the PowerShell transaction as SYSTEM.
It reads the selections from HKLM and passes them as PowerShell parameters.
Install expands the ZIP into a private directory. Uninstall runs from the
staged scripts before Windows Installer removes them. Removing an older MSI
during a major upgrade skips host uninstall so the installed application
remains available as the previous version. MSI repair restores the staged
setup files and leaves the managed application and extension as installed.

`ProductVersion` uses the numeric `FileVersion` from `native/IdeHost/Host.props`
with the same numeric package-version fallback as the EXE. The full package
version is in `ASSISTANTPACKAGEVERSION`. Windows Installer compares the first
three numeric fields, so the major upgrade rule includes equal versions to
support beta-to-beta changes in the fourth field. Use the intended beta
upgrade order. For command-line use and uninstall, see
[MSI installation](INSTALLATION.md#windows-installer-msi).

`Test-WindowsMsiPayload.ps1` checks package tables, extracts an administrative
image with `msiexec /a`, then verifies the manifest, PE metadata and optional
signatures. `Test-InstallerMsi.ps1` builds a synthetic MSI and exercises the
wrapper separately with fixture scripts. Live MSI installation, upgrade,
repair, uninstall and host loading require acceptance on a separate machine.

## Packaged runtime selection

Each installed extension contains `assistant-installation.json` with
`schemaVersion: 1`, `targetId`, `version` and the absolute `applicationRoot`
of the selected version. Rollback deploys the previous snapshot and therefore
its previous selection. The native host now reads this file, validates the
selected manifest and fixed entrypoints and resolves Node, the native launcher,
Windows helper and both MCPs from that package. Existing state and credentials
remain at their operator paths. See [application staging](APPLICATION_STAGING.md)
for the exact layout. Missing or malformed installed selectors are rejected;
without an installer ownership marker, the development configuration remains
available. The full package is checked before preparing user state.

Manifest and selector tests establish these boundaries, not a real installed
host. A startup test after moving a synthetic package passes. The
[managed relocation implementation](INSTALLER_RELOCATION.md) checks both
inventoried sibling versions before rebasing existing MCP paths and known
prompt policies. Synthetic version 1 → version 2 → version 1 startup preserves
profile and project data. Both versions must understand the encountered policy;
unpackaged older prototypes are not installer rollback targets. Full real
package installation, update and rollback still need host acceptance.

The CI workflow now includes a restricted one-job local producer for the exact
reviewed application staging inventory, followed by hosted Windows validation
and EXE build. The producer refreshes Core modules from the reviewed CI commit;
its dependency and native inputs must match the recorded baseline. No synthetic
package, operator state or vendor interop is uploaded. Native host compilation
still depends on the workstation's installed TwinCAT reference. A manual path
also accepts an explicitly selected staging artifact from a named run.
See [CI and host handoff](ALPHA_CI_HOST_HANDOFF.md) for provenance, runner guards,
actual run evidence and the coordinated prototype migration. Neither CI nor
fixture tests establish live host acceptance or release readiness.
The EXE is unsigned; real installation, upgrade, rollback, host loading,
prerequisites, recovery and the license review remain to be checked in a
separate controlled environment. The current test creates synthetic hosts,
assemblies, package and installation roots only.
