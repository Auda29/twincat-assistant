# Windows release code signing

Run the release builder with Windows PowerShell 5.1. Store the signing JSON
outside the repository and pass its path with `-SigningConfig` or
`TWINCAT_ASSISTANT_SIGNING_CONFIG`. The explicit path takes precedence. Keep
private keys, tokens and certificate identifiers in the signing environment.
Use `-RequireSigning` for a signed release. Without a configuration, the
builder defaults to unsigned `None` mode for local builds.

~~~powershell
.\scripts\Build-Release.ps1 -DotNetRoot 'C:\SDKs\dotnet8' `
  -BuildDirectory 'D:\Builds\TwinCATAssistant' `
  -SigningConfig 'C:\ReleaseConfig\signing.json' -RequireSigning
~~~

The hook requires a trusted embedded Authenticode signature with a SHA-256
file digest, SHA-256 signer digest and a valid RFC 3161 timestamp. It also
runs SignTool verification when the Windows SDK tool is available.
The timestamp token must use a SHA-256, SHA-384 or SHA-512 message imprint
that matches the primary signature. Legacy Authenticode countersignatures
cause verification to fail.
`ExpectedThumbprint` pins a certificate and `ExpectedSubject` pins the exact
certificate subject. Use a subject for providers with short-lived rotating
certificates. CertStore defaults to pinning the selected certificate.
`BUILD_PROVENANCE.json` records the signing mode, verified signer and timestamp
authority, and the number of signed artifacts.

## Signing order and inventory

1. **Before packaging.** Sign `WindowsHost.exe`, `WindowsHost.dll`,
   `TwinCatAssistant.IdeHost.dll` and `en/TwinCatAssistant.IdeHost.resources.dll`
   for the built host architecture. The release builder uses x86 for the IDE
   host. Knowledge runs through the bundled `python.exe -I -B -m twincat_knowledge`.
   Removing `twincat-knowledge.exe` drops one binary from the signing inventory
   and eliminates the Knowledge launcher compilation with `csc.exe`. The
   application manifest still covers the shipped Python runtime. Sign the locally built
   `TwinCatMcp.Engineering.Host.dll` before writing its local SHA-256 receipt and
   Engineering input manifest. Sign the staged installer scripts before
   linking either installer format.

   - `Invoke-Installer.ps1`
   - `Invoke-MsiTransaction.ps1`
   - `MsiPayload.ps1`
   - `HostTransaction.ps1`
   - `Inspect-HostInterop.ps1`
   - `PackageContract.ps1`
   - `RuntimePrerequisites.ps1`
   - `PolicyRollback.ps1`
   - `NativeProfile.ps1`
   - `Get-AssistantHostInventory.ps1`

2. **Before compiling setup.** When signing is enabled, verify the signatures
   of the staged application binaries. Packages that include Engineering must
   contain byte-identical copies of `TwinCatMcp.Engineering.Host.dll` in
   `runtime/mcp/engineering/native/host` and `host/x86`. Both copies count toward
   the signed artifact total.

3. **After linking.** Sign both `TwinCAT-Assistant-<version>-x64-setup.exe`
   and `TwinCAT-Assistant-<version>-x64.msi`. The MSI verifier reads the embedded
   Authenticode CMS from the OLE DigitalSignature stream and applies the same
   signer, SHA-256 digest and RFC 3161 timestamp checks used for the EXE.
   The release verifies the embedded payload and staged signatures by extracting
   each format. It aggregates both results in release provenance and hashes the
   final EXE, MSI and provenance in `SHA256.txt`.

Authenticode changes the file bytes. Signing after a manifest or receipt
has recorded a file invalidates its SHA-256 entry. The upstream Engineering ZIP
and its receipt, Node.js (`node.exe`), Python (`python.exe` and its modules),
OpenCode (`opencode.exe`), WebView2 libraries, and other redistributed
dependencies retain their upstream bytes. The TwinCAT interop DLL comes from
the target machine. Installer script signatures are written to staging copies.

To recheck published bytes locally, run the payload verifier without invoking
the installer.

~~~powershell
.\scripts\Test-WindowsInstallerPayload.ps1 -InstallerPath $setup -RequireSigned
~~~

Pass `-SignatureReportPath` to save a JSON summary of the verified signatures.
The release builder runs the verifier in a separate PowerShell process so it
can read and checksum setup after the verifier has released the file.

## Provider configuration

### Corporate AD CS

Enroll a code-signing certificate with an available private key. Use a
certificate chain trusted on the build and target machines and an RFC 3161
timestamp service. Set `MachineStore` to `true` for the local machine store,
with key access for the build account. Omit it or use `false` for the current
user store.

~~~json
{
  "Mode": "CertStore",
  "CertificateThumbprint": "<40 hexadecimal digits>",
  "StoreName": "My",
  "MachineStore": true,
  "TimestampUrl": "https://timestamp.example.invalid"
}
~~~

[Microsoft SignTool reference](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool)

### Certum SimplySign

Install SimplySign Desktop, sign in under the build account and select the
certificate it exposes in the current user's store. Use a runner session that
can satisfy the provider's authentication and key access requirements.

~~~json
{
  "Mode": "CertStore",
  "CertificateThumbprint": "<40 hexadecimal digits>",
  "StoreName": "My",
  "MachineStore": false,
  "TimestampUrl": "http://time.certum.pl"
}
~~~

[Certum SignTool guide](https://files.certum.eu/documents/manual_en/Signing_with_the_use_of_jarsigner_tool_and_signtool.pdf)

### Azure Artifact Signing

Install compatible x64 SignTool and Artifact Signing client tools. Supply Azure
credentials through the runner's Azure identity and grant it access to the
certificate profile. The metadata JSON supplied to the plugin contains
`Endpoint`, `CodeSigningAccountName` and `CertificateProfileName`.

~~~json
{
  "Mode": "AzureArtifactSigning",
  "SignToolPath": "C:\\SigningTools\\x64\\signtool.exe",
  "DlibPath": "C:\\SigningTools\\x64\\Azure.CodeSigning.Dlib.dll",
  "MetadataPath": "C:\\ReleaseConfig\\azure-metadata.json",
  "TimestampUrl": "http://timestamp.acs.microsoft.com",
  "ExpectedSubject": "<exact signing certificate subject>"
}
~~~

[Microsoft Artifact Signing integrations](https://learn.microsoft.com/en-us/azure/trusted-signing/how-to-signing-integrations)

### SignPath Foundation on GitHub Actions

Configure SignPath for the trusted GitHub workflow and for the PE, MSI and
PowerShell artifact formats. Provide a runner-side wrapper
that submits each staged batch with the approved project, artifact configuration
and signing policy. Pass GitHub run and commit information through the provider's
trusted-build integration. Supply the API token and any required client
certificate through protected runner credentials. The wrapper must wait for
completion, restore the signed files to the same paths and return success only
when all of them are present. `Arguments` are fixed positional values followed
by the batch's absolute file paths. The hook accepts a `.ps1` wrapper or an
`.exe` and verifies the returned files.

~~~json
{
  "Mode": "ExternalCommand",
  "Command": "C:\\ReleaseConfig\\Invoke-SignPath.ps1",
  "Arguments": ["<project slug>", "<policy slug>", "<artifact configuration slug>"],
  "ExpectedSubject": "<exact signing certificate subject>"
}
~~~

Set `TWINCAT_ASSISTANT_SIGNING_CONFIG` in the protected GitHub build job and
run the release command with `-RequireSigning`. For a GitHub artifact-based
workflow, use the SignPath submit action on each signing boundary and resume
the build with its signed output before computing the dependent hashes.
Configure request timeouts and approvals with those boundaries in mind.

[SignPath GitHub action](https://github.com/SignPath/github-action-submit-signing-request)
and [SignPath signing requests](https://docs.signpath.io/powershell/Submit-SigningRequest)

## Windows PowerShell execution policy

The bootstrap retains its existing process-local `-ExecutionPolicy Bypass`
when it starts Windows PowerShell 5.1 with `-NonInteractive`. A valid
Authenticode chain can still trigger a publisher trust prompt under
`AllSigned`. A non-interactive process cannot answer it and may exit before
installer scripts report progress. Test the actual downloaded setup, the
extracted scripts and the separate interop inspector under `AllSigned` and
`RemoteSigned`, including publisher trust and standard-user and elevated
execution, before changing the launch option. Group Policy continues to
take precedence over the process preference.

The MSI launches Windows PowerShell under Local System (`SYSTEM`) with
`-ExecutionPolicy RemoteSigned`. The installer also passes
`-NonInteractive -ExecutionPolicy RemoteSigned` to the separate Windows
PowerShell processes for `Get-AssistantHostInventory.ps1` and
`Inspect-HostInterop.ps1`. Group Policy (`MachinePolicy`) takes precedence
over these process settings. If Group Policy requires `AllSigned`, the
non-interactive MSI processes need script signatures from a publisher
trusted under `SYSTEM`.

[Windows PowerShell 5.1 execution policies](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_execution_policies?view=powershell-5.1)

## Code signing policy, privacy, and uninstall

### Signing status and team roles

- **Current status.** The 0.2.1 MSI and Setup EXE are pending the release
  build and publication. Both are planned to ship unsigned. SignPath
  Foundation prequalification remains open. Signed releases require
  end-to-end verification with the approved provider.
  [0.2.1 release notes](releases/native-v0.2.1.md)
- **Maintainer and signing roles:** Niklas Wecker (`@Auda29`) is the project
  maintainer, copyright holder, author, reviewer and release approver (with
  multi-factor authentication enabled on GitHub). External pull requests are
  reviewed before merge.
- **Signing scope:** TwinCAT Assistant-owned PE binaries, installer scripts
  and the MSI listed in [Signing order and inventory](#signing-order-and-inventory)
  are signed. Bundled third-party runtimes and libraries (`node.exe`, CPython,
  `opencode.exe`, OpenChamber and the Microsoft-signed WebView2 SDK binaries)
  retain their upstream signatures and notices.

### Privacy and external services

- **No telemetry:** TwinCAT Assistant collects no analytics or telemetry.
- **Local tools:** Saved-project analysis, Knowledge search and IDE reads run
  locally against your project files, local InfoSys corpus and local TwinCAT
  XAE session.
- **Configured model providers:** When you connect an external AI model
  provider (such as OpenAI, Anthropic or Google) and confirm source-code
  disclosure, chat prompts, attached snapshots and tool outputs included in
  the conversation are sent to that provider under the provider's own privacy
  policy and terms.

### System changes and uninstall instructions

The installer writes to:

1. The chosen managed application directory (default:
   `C:\Program Files\TwinCatAssistant`), including `.assistant-install-root`,
   `state.json` and versioned `versions\<version>\` payloads.
2. The TwinCAT XAE Shell x86 extension directory
   (`C:\Program Files (x86)\Beckhoff\TcXaeShell\Common7\IDE\Extensions\TwinCatAssistant.Native.X86`)
   and updates `extensions.configurationchanged` so TcXaeShell refreshes its
   extension cache on next start.
3. Per-user runtime data, logs and settings under
   `%LOCALAPPDATA%\TwinCatAssistant`.
4. For MSI installations, a protected setup directory under
   `C:\Program Files\Common Files\Auda29\TwinCAT Assistant` and the saved install
   selection under `HKLM\SOFTWARE\Auda29\TwinCAT Assistant`.

For MSI installations, close TcXaeShell and uninstall **TwinCAT Assistant**
from Windows **Apps & Features**. See [MSI installation](INSTALLATION.md#windows-installer-msi)
for the equivalent unattended command.

Close TcXaeShell and run the Setup Wizard that offers **Deinstallieren**.
Select the managed installation directory and click **Deinstallieren**.
The same action is available from the setup executable:

~~~powershell
& $setup -Action Uninstall -InstallRoot 'C:\Program Files\TwinCatAssistant'
~~~

Uninstall removes the managed application directory with all retained versions
and its owned host extension. It updates the host extension cache marker.
It preserves chats, provider settings, Knowledge data and installer logs under
`%LOCALAPPDATA%\TwinCatAssistant`. Recover any pending installer transaction
before uninstalling. A .NET 8 runtime is unnecessary for this action.

For setup builds without **Deinstallieren**, use the manual fallback:

1. Close all running `TcXaeShell.exe` instances.
2. Verify that the extension belongs to the intended installation. From an
   elevated Administrator prompt, remove the TcXaeShell extension
   folder `C:\Program Files (x86)\Beckhoff\TcXaeShell\Common7\IDE\Extensions\TwinCatAssistant.Native.X86`
   and update the modification timestamp of
   `C:\Program Files (x86)\Beckhoff\TcXaeShell\Common7\IDE\Extensions\extensions.configurationchanged`
   (for example: `(Get-Item '...\extensions.configurationchanged').LastWriteTimeUtc = [DateTime]::UtcNow`).
3. Remove the managed application directory (`C:\Program Files\TwinCatAssistant`).
4. Optionally remove user state, chats and installer logs by deleting
   `%LOCALAPPDATA%\TwinCatAssistant`.

