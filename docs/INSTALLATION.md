# Local development and operator setup

The 0.2.5 MSI, Setup EXE, SHA-256 checksums and build provenance are published
on GitHub.
[0.2.5 GitHub Release](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.5) ·
[0.2.5 release notes](releases/native-v0.2.5.md#installation-and-pinned-inputs)
The development commands below apply to source checkouts.

Run the development commands at the repository root. Windows operator commands
require the built native helper for safe JSON reads and Job Object ownership.
Build it before running `init`, `doctor`, tests or `start` on Windows.

TwinCAT Assistant 0.2.5 supports these installation targets on Windows x64:

| TwinCAT XAE | TcXaeShell | Host target |
| --- | --- | --- |
| 3.1.4024.78 | 15.0 (32-bit) | `tcxaeshell-x86-tc4024` |
| 3.1.4026.29 | 15.0 (32-bit) | `tcxaeshell-x86-tc4026` |
| 3.1.4026.29 | 17.0 (64-bit / Shell64) | `tcxaeshell64-amd64-tc4026` |

All three targets require WebView2 Runtime `>= 111.0.0.0` (Chromium 111+)
for the embedded chat UI. Update WebView2 Runtime before installing on older
Windows 10 LTSC images that ship WebView2 105, such as `105.0.1343.27`.
Host preflight classifies older runtimes as `prerequisite-missing`.

During 0.2.2 acceptance, both 4026 targets passed live MSI install, launch,
clean shutdown and uninstall on Windows 10 IoT Enterprise LTSC 2021
(19044.4046). Shell64 also passed MSI repair. Full Visual Studio remains
outside the supported installation targets.
[Host acceptance and prerequisites](HOST_ACCEPTANCE_MATRIX.md)

The Setup EXE wizard lists eligible hosts. For fresh installs on dual-shell
4026 systems it defaults to Shell64 17.0. For managed upgrades, keep the existing location
and host selection unless you intend to relocate the installation through the
Setup EXE.

Both 0.2.5 installer formats ship unsigned pending Authenticode
signing provider onboarding.
After installation, open the tool window from **TwinCAT → TwinCAT Assistant** or
**View → Other Windows → TwinCAT Assistant**.

Local Windows fixtures cover managed upgrades and rollbacks from C0, Beta
6–17, 0.2.0 and legacy 0.2.1. Rollback requires a complete verified retained
payload and preserves each project's `project-docs.json` selection.
[Project documentation guide](PROJECT_DOCS.md)

Close TcXaeShell before using **Deinstallieren** (**Uninstall**) in the setup wizard or running
`& $setup -Action Uninstall -InstallRoot '<managed installation directory>'`.
Setup removes the managed installation and its IDE extension and preserves
data under `%LOCALAPPDATA%\TwinCatAssistant`. See the
[uninstall policy](CODE_SIGNING.md#system-changes-and-uninstall-instructions).

On a clean reinstall into the same managed installation directory, 0.2.5
updates retained global and project configuration to use the current package
and recovers pending project configuration updates. This also applies when
switching from an x86 host to Shell64. Chats, provider settings and Knowledge
corpus files stay in the operator's existing state.
[Managed relocation requirements](INSTALLER_RELOCATION.md)

## Windows Installer (MSI)

The Windows MSI installs per machine and registers with Windows. Close
TcXaeShell, verify the release checksum and open the MSI to choose the managed
installation directory. The default is `C:\Program Files\TwinCatAssistant`.
The MSI starts Windows PowerShell under Local System with
`-ExecutionPolicy RemoteSigned`. This permits locally staged installer scripts
without a Mark of the Web. Group Policy takes precedence. A policy such as
`AllSigned` requires trusted script signatures.

For unattended installation, run `msiexec` from an elevated prompt and use the
actual release filename. On a fresh install, omit `HOSTID` to choose the
default eligible host. This selects Shell64 17.0 when both 4026 shells are
eligible. Set `HOSTID` to `tcxaeshell:TcXaeShell\15.0` for the 32-bit shell
or `tcxaeshell:TcXaeShell\17.0` for Shell64.

~~~powershell
msiexec.exe /i "TwinCAT-Assistant-<version>-x64.msi" /qn /norestart INSTALLROOT="D:\Applications\TwinCatAssistant" HOSTID="tcxaeshell:TcXaeShell\15.0" /l*v "C:\Logs\assistant-msi.log"
~~~

MSI repair and upgrade reuse the saved host and reject a conflicting
`HOSTID`. An MSI upgrade over an operator-owned
EXE installation keeps the original operator's policy rollback binding. The
operator can still use the EXE rollback with the same Windows account and
state root. A fresh MSI installation creates no per-user binding, so the EXE's
policy-aware rollback is unavailable for that installation.

To remove an MSI installation, close TcXaeShell and select
**TwinCAT Assistant → Uninstall** in Windows **Apps & Features**. An elevated
prompt can also use `msiexec.exe /x "TwinCAT-Assistant-<version>-x64.msi" /qn /norestart`.
Uninstall uses the same saved selection and preserves per-user data under
`%LOCALAPPDATA%\TwinCatAssistant`.

## Development setup

Native chat builds require the locked root and `upstream` Node dependencies.
`Build-Native.ps1` verifies and embeds the adapter against the pinned OpenChamber
assets before compiling. A mismatched distribution is refused.
See [project chat setup and consent](CHAT_INTEGRATION.md) for the native workflow
and `Test-ChatIntegration.ps1` for the actual WPF/WebView2/runtime fixture check.
Candidate `0.1.2` and its active-editor verification boundary are documented in
[M1.2](ACTIVE_EDITOR.md). The real compiled native view can be rendered with
synthetic inputs using `powershell.exe -NoProfile -STA -File scripts/Test-NativeView.ps1`
after building; that check does not attach to an IDE or initialize WebView2.
Native candidate `0.1.3` can also start the protected local runtime from Connect
chat after one-time [native chat configuration](NATIVE_CHAT.md#development-setup).

## Prerequisites and pinned dependencies

- Node.js 22 or newer and npm. Local checks passed with Node `26.11.1` and
  `22.23.3`; the container npm version is `11.20.0`.
- .NET SDK `8.0.425` (see `global.json`; latest 8.0 patch roll-forward allowed).
- Python 3.13 and `uv` for the knowledge upstream integration fixture.
- Chromium installed through Playwright for production-panel contract tests.

| Dependency | Exact pin |
| --- | --- |
| OpenChamber web / SDK | `2.1.1` |
| OpenCode CLI / schema | `2.0.23` |
| Knowledge MCP | `0.1.3`, `8c494a8d73f695cc751c8d1a5146ed55c696b2a1` (MIT) |
| Engineering monorepo MCP | `engineering-v0.8.0`, `4fc76b48dc281676f4833e3253a5a9f56edea0b3` |

Root and `upstream/` npm lockfiles pin their own dependencies. MCP source trees
are deliberately not vendored. Review upstream licenses before redistribution.

## Build and test this repository

```sh
npm ci --no-audit --no-fund
npx playwright install chromium
npm run check

dotnet restore engineering/EngineeringSafety.sln --locked-mode
dotnet build engineering/EngineeringSafety.sln --no-restore --nologo -m:1 /p:UseSharedCompilation=false
dotnet run --project engineering/tests/Engineering.Safety.Tests/Engineering.Safety.Tests.csproj --no-build --no-restore
```

The C# tests are a console regression runner, **not** `dotnet test`. They exit
nonzero on any failure and print the checked count. .NET 8 pipe portability does
not establish native Windows/TwinCAT compatibility.

`npm run build` creates `dist/extension`; installation and test boundaries are in
[the extension guide](EXTENSION.md). Build output is ignored by Git.

## Install real upstreams

The versioned release pins are recorded in `upstream/knowledge-lock.json` and
`upstream/engineering-lock.json`. Build relocatable bundled inputs using
[the input guide](APPLICATION_INPUTS.md). Public builds and the standalone
Knowledge installer continue to refuse any future development-only pin.

Managed packages run `runtime/mcp/knowledge/python/python.exe` with the fixed
arguments `-I -B -m twincat_knowledge`. Saved managed settings follow the
selected package, including upgrades from older launchers and installer
rollback. Standalone operator configurations continue to select a single
Knowledge console executable.

For the Windows Assistant, install the pinned Knowledge release in its own
environment with [Install-Knowledge.ps1](../scripts/Install-Knowledge.ps1):

```powershell
$knowledge = .\scripts\Install-Knowledge.ps1
$knowledge.KnowledgeExecutable
```

This uses `gh` to download the public Knowledge release assets and `uv` to
create the isolated environment. The
[release lock](../upstream/knowledge-lock.json) pins the 0.1.3 wheel, dependency
requirements, tool schema, source receipt and checksums. The script verifies all downloaded artifacts,
installs hashed dependencies and the wheel, and checks the CLI version, package version and embedded MIT license. The default path is
`%LOCALAPPDATA%\TwinCatAssistant\knowledge-runtime\0.1.3`; an absolute
`-InstallRoot` selects another new directory. Completed matching installations
are verified and reused. An incomplete or unrelated directory is refused.
The installer does not change Assistant configuration, existing environments,
the selected corpus, or provider/chat data. A failed installation leaves the
previous executable configured; use a new empty path to retry.

Then use [native MCP setup](NATIVE_MCP.md) to select the returned executable.
For development fixtures or non-Windows setups, use the source instructions
below. The protocol profile is unchanged; five typed tools extend the existing
four topic/status tools. Since version 0.1.1, marked abandoned loader caches recover after process termination;
it does not remove unmarked legacy caches or reduce full-corpus startup time.

Use a new ignored directory; do not reuse/change a customer checkout.

```sh
npm ci --prefix upstream --no-audit --no-fund
mkdir -p local-data/upstream
git clone https://github.com/Auda29/twincat-knowledge-mcp.git local-data/upstream/knowledge
git -C local-data/upstream/knowledge checkout --detach v0.1.3
(cd local-data/upstream/knowledge && uv sync --frozen --no-dev --python 3.13)
git clone https://github.com/Auda29/twincat-mcp-mono.git local-data/upstream/engineering
git -C local-data/upstream/engineering checkout --detach engineering-v0.8.0
(cd local-data/upstream/engineering && npm ci --no-audit --no-fund && npm run build)
```

Use your normal Git credential manager; do not put tokens in URLs or settings.
If an upstream installation already exists, validate its revision and build
instead of overwriting it. An installed knowledge server alone supplies no corpus.

## Real-process integration tests

On Windows, check engineering dialog ownership and placement independently of
the IDE and model provider:

```powershell
powershell.exe -NoProfile -File scripts/Test-EngineeringDialogPlacement.ps1 `
  -DotNetRoot 'C:\path\to\pinned-dotnet'
```

The fixture runs both architectures across the available monitors. See
[dialog placement verification](ENGINEERING_DIALOG_PLACEMENT.md) for its scope
and remaining installed-host acceptance.

```sh
TC_KNOWLEDGE_CHECKOUT="$(pwd)/local-data/upstream/knowledge" TC_ENGINEERING_CHECKOUT="$(pwd)/local-data/upstream/engineering" node --test --test-concurrency=1 tests/integration/upstream.test.mjs
```

Both paths must select the exact pinned, built checkouts. The fixture imports
upstream test builders, which are not a supported production corpus API. Its
fixture corpus and ST project are synthetic. This suite is separate from the
quick `npm run check` and requires installed upstream packages.

To verify the installed Knowledge wheel rather than an editable source install,
set `TC_KNOWLEDGE_EXECUTABLE` to the returned executable and
`TC_KNOWLEDGE_CHECKOUT` to the pinned source checkout, then run
`node --test tests/integration/knowledge-release.test.mjs`. It verifies CLI,
package metadata, MCP version/protocol, search-to-topic retrieval and one shared
broker using a synthetic corpus. The checkout supplies only the fixture builder;
the release environment supplies the imported package. No model call occurs.

## Initialize operator state

Create an operator JSON file outside tracked source (for example under
`local-data/`). `{}` is valid for an unconfigured panel/server bootstrap. To
configure read-only MCPs, use nonempty **absolute** paths:

```json
{
  "knowledge": {
    "executable": "/absolute/knowledge/.venv/bin/twincat-knowledge",
    "config": "/absolute/operator/knowledge.toml"
  },
  "engineering": {
    "entrypoint": "/absolute/engineering/packages/mcp/dist/index.js",
    "config": "/absolute/operator/engineering.json"
  }
}
```

Engineering configuration must explicitly have `readOnly: true` and no nonempty
`writeAllowlist`. The launcher requires `engineering.enabled: true` and
`engineering.backend: "configuredProjectFiles"`; native, implicit and runtime
backends are rejected. The integration test shows a synthetic saved-file configuration.

```sh
npm run assistant -- init --settings /absolute/operator/settings.json --state /absolute/new/assistant-state
npm run assistant -- doctor --state /absolute/new/assistant-state
npm run assistant -- start --state /absolute/new/assistant-state --port 3123
```

`init` never adopts/overwrites an existing directory. `doctor` rejects policy
changes instead of repairing them; corpus status remains `not_probed` until a
real MCP query. Do not equate valid config with corpus or IDE availability.

`start` requires a UI password through `OPENCHAMBER_UI_PASSWORD`. Supply it via
your local secret-management mechanism; do not commit it or place it in command
arguments. The UI is at `http://127.0.0.1:3123`. The command stays in the foreground;
Ctrl+C stops the owned helper group. Never select a PLC project as the launch
working directory; the launcher uses its empty isolated workspace.

No model is enabled by default. Optional `provider: "openai"` allows explicit
provider consent before choosing a model; optional `model: "provider/model"`
also sets the default model. Both require `sourceCodeDisclosureAccepted: true`,
and a provider/model pair must agree. The native Details selector follows this
order because upstream hides denied providers even after sign-in.
Only the selected supported
provider environment key is forwarded (OpenAI, Anthropic or Google); other
credentials and arbitrary OpenCode overrides are discarded. This consent is
not evidence of successful model use or a provider's retention policy.

State contains settings, policy, isolated upstream data/cache/session directories
and the launcher lock. Keep it private; local backups and logs may contain source.
After a supervisor crash, `launcher.lock` deliberately blocks restart. Inspect
its owner PID and the old helper processes; stop only confirmed owned instances
before manually removing that exact lock. No automatic PID-based recovery is
implemented. Operator-selected executables/MCP scripts are trusted code, and a
version check does not verify their provenance; never accept model-supplied paths.
No production retention/installer/update policy is promised. Do not change
security policies through the general upstream UI; initialize a new reviewed
state after intentional configuration changes.
