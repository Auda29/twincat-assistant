# TwinCAT Assistant

[Website (DE)](https://auda29.github.io/twincat-assistant/) · [Website (EN)](https://auda29.github.io/twincat-assistant/en.html)

AI assistance for TwinCAT projects, inside your IDE.

Explain Structured Text, explore PLC project code and find relevant Beckhoff
documentation in a docked chat window. TwinCAT Assistant connects the active
project and POU to a conversation that you can return to later.

**0.2.5 · Analysis, Editor and Debug · Windows x64 MSI & Setup EXE**

[Get started](#getting-started) · [Documentation](docs/README.md) · [Releases](https://github.com/Auda29/twincat-assistant/releases)

## What you can do

- Understand function blocks, declarations and ST implementations with an
  attached POU snapshot.
- Explore saved PLC projects, search code, inspect actions and methods, and
  look up library references through the Engineering MCP.
- Search locally installed Beckhoff InfoSys documentation and open the
  matching articles with sources through the Knowledge MCP. Look up documented
  symbols, libraries and error codes with explicit ambiguity and missing fields.
- Add [project documentation folders](docs/PROJECT_DOCS.md) to search local
  specifications and I/O lists, read documents and render PDF schematics.
  Attach an individual file or PDF page from **More actions**.
- Review Structured Text edits and rollbacks in a color-highlighted side-by-side
  diff, and approve edits and new PLC objects in **Editor**.
- Use **Debug** to sample and watch live PLC symbols read-only from an existing
  TwinCAT login, or wait up to 120 seconds for a condition. It connects to the
  configured PLC target by default; configure this in the `...` menu.
- Approve a selective PLC build from Editor or Debug and inspect its diagnostics.
- Keep conversations associated with their PLC project, switch profiles without
  losing the selected model, reasoning effort or queued follow-ups, and use a
  general chat for questions without a project.

Host and chat support German and English with a shared, saved language choice.

The chat includes model selection, streamed responses, tool activity, code
blocks and attachments. Model requests go to the provider you configure.

## TwinCAT Assistant 0.2.5

Provider consent and MCP setup have more time to finish on industrial PCs.
The embedded chat requires WebView2 Runtime 111.0.0.0 or later and includes a
viewport-height fallback for older rendering engines. Faster package
verification and the Remote Desktop loading animation carry forward.

After a clean reinstall into the same managed installation directory, the
Assistant reconnects retained settings and project workspaces to the current
package, including when switching from a 32-bit host to Shell64. Chats,
provider settings and Knowledge corpus files are preserved.

The release supports TwinCAT 3.1.4026.29 with TcXaeShell 17.0 (64-bit /
Shell64) or TcXaeShell 15.0 (32-bit), and TwinCAT 3.1.4024.78 with
TcXaeShell 15.0 (32-bit). On dual-shell 4026 systems the installer defaults
to Shell64. During 0.2.2 acceptance, both 4026 shells passed live MSI install,
launch, clean shutdown and uninstall on Windows 10 IoT Enterprise LTSC 2021
(19044.4046). Shell64 also passed MSI repair. Live provider sign-in and PLC
online and edit workflows on 4026 remain open.

The 0.2.5 MSI, Setup EXE, SHA-256 checksums and build provenance are published
on the [0.2.5 GitHub Release](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.5).
[0.2.5 release notes](docs/releases/native-v0.2.5.md) ·
[Host acceptance](docs/HOST_ACCEPTANCE_MATRIX.md) · [Roadmap](docs/ROADMAP.md)

## New in Beta 14

Engineering MCP **0.7.0** adds semantic cross-references and one-hop call
hierarchies for saved PLC projects in Analysis, Editor and Debug. Trace variable
uses, callers and callees, configured tasks and I/O mappings. Results report
binding confidence and identify skipped graphical bodies.

Transient TwinCAT XAE events, including online-mode updates, preserve the
active engineering profile. A real project switch or closure still revokes it
immediately. Managed Beta 6–13 configurations upgrade in place.

[Beta 14 release notes and verification](docs/releases/native-v0.2.0-beta.14.md)

## New in Beta 13

Engineering MCP **0.6.0** adds saved hardware topology, I/O links and PLC tasks.
Project chats in Analysis connect to read-only live IDE tools automatically
when the bound IDE session is available. All three profiles can read live
source and take snapshots of the IDE Error List and Output pane. Engineering
approvals and source diffs open on the owning TwinCAT IDE monitor.

[Beta 13 release notes and verification](docs/releases/native-v0.2.0-beta.13.md)

## New in Beta 12

Engineering MCP **0.5.13** adds Debug condition waits and bounded symbol watches.
Editor and Debug now register separate temporary tool servers, and profile
switches preserve the current conversation and queued follow-ups. Source-edit
and rollback approvals show additions and removals side by side.

Selective build preflight recognizes saved and unsaved TwinCAT project entries,
including standard PLC projects with no MSBuild imports. If it reports
`unsaved_project_changes`, save the pending changes in TwinCAT XAE and request
the build again. An isolated live run on TwinCAT 3.1.4024.78 verified detection
and a selective build with **0 errors and 0 warnings**. Full installed-host
workflow acceptance remains open.

[Release notes and verification](docs/releases/native-v0.2.0-beta.12.md) ·
[Checksums](https://github.com/Auda29/twincat-assistant/releases/download/native-v0.2.0-beta.12/SHA256.txt) ·
[Build provenance](https://github.com/Auda29/twincat-assistant/releases/download/native-v0.2.0-beta.12/BUILD_PROVENANCE.json)

## Getting started

Install on Windows x64 with one of the supported TwinCAT and TcXaeShell
combinations above, the .NET 8 Desktop Runtime, .NET Framework and
WebView2 Runtime 111.0.0.0 or later.
Chat requires access to a supported model provider.
[0.2.5 installers](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.5) ·
[0.2.5 release notes](docs/releases/native-v0.2.5.md)

1. Close TcXaeShell, verify the installer checksum and run the MSI or Setup EXE.
   For an EXE installation, confirm UAC with your normal Windows account.
   See the [installation instructions](docs/INSTALLATION.md)
   and the [migration notes for old unpackaged prototypes](docs/PROTOTYPE_PROFILE_MIGRATION_20261109.md).
2. Open the TwinCAT Assistant tool window from **TwinCAT → TwinCAT Assistant** or
   **View → Other Windows → TwinCAT Assistant**, connect your model provider and select a model.
3. Open a PLC project and select a Structured Text POU. Ask about the focused
   object in its bound chat. To attach a snapshot explicitly, choose the action
   in **More actions**.
4. For documentation questions, use **Knowledge search** to discover and prepare
   your installed InfoSys help. See [documentation setup](docs/KNOWLEDGE_SETUP.md).
5. In a bound project chat, choose **Editor** or **Debug** in the composer.
   Editor requires native consent. Debug connects read-only to the configured
   target by default, with manual confirmation available in settings.
   Review and approve individual edits, creations and rollbacks or one staged
   change-set. Each selective build requires its own approval.
   See the [profile guide](docs/EDITOR_PROFILE.md).

The native host has separate x86 and amd64 builds. Live IDE testing currently
focuses on x86; the [verification notes](docs/WINDOWS_ACCEPTANCE.md) track the
compatibility and acceptance boundaries.

For development builds, use the [development setup](docs/INSTALLATION.md) and
[pinned source runtime guide](upstream/README.md).

Windows release builds also produce `TwinCAT-Assistant-<version>-x64.msi`
alongside the setup EXE. The MSI supports unattended `msiexec` deployment
with `INSTALLROOT` and `HOSTID`, plus removal through Windows **Apps & Features**.
See [MSI installation](docs/INSTALLATION.md#windows-installer-msi) and the
[installer build contract](docs/INSTALLER_CONTRACT.md#windows-installer-package).

## Release scope

Analysis reads documentation, saved project code, PLC tasks, hardware topology and I/O links. A project chat can also use read-only live IDE source, Error List and Output snapshots. Editor discovers Structured Text
across the bound PLC project. Review single edits and creations individually,
or approve up to 20 staged operations together in one native dialog.
Automation Interface edits may persist directly to disk. Edits to a
supported open XML buffer remain unsaved. Creating an object writes its file
or updates its owning POU file immediately, with project changes pending save.
Debug reads and watches scalar symbols from the already logged-in PLC. Editor
and Debug can each request a separately approved selective PLC build.

PLC activation, download, Online Change and runtime control are outside the
profile permissions. Further validation of Knowledge extraction quality and
parallel cold queries on real documentation corpora remains on the roadmap.

Engineering tools read saved project files. An attached POU is a separate
snapshot and does not guarantee complete access to unsaved editor changes or
all child actions and methods. The
[context and attachment guide](docs/RUNTIME_INTEGRATION.md) explains these
source boundaries.

## Built on

TwinCAT Assistant reuses existing chat and agent implementations and connects
two dedicated local MCP services.

| Component | Role | Foundation |
| --- | --- | --- |
| Assistant Host | Native tool window, IDE context and WebView2 integration | C# / WPF |
| Assistant Chat | Messages, input, attachments and conversation display | [OpenChamber](https://github.com/openchamber/openchamber) |
| Assistant Core | Model providers, agent execution, MCP client and conversation storage | [OpenCode](https://github.com/anomalyco/opencode) |
| Engineering MCP 0.8.0 | Saved project analysis and live IDE tools for Analysis, Build, Editor and Debug | [Released runtime and sources](https://github.com/Auda29/twincat-mcp-mono/releases/tag/engineering-v0.8.0) |
| Knowledge MCP 0.1.3 | Nine documentation tools, including symbol/library/error lookup | [Released package](https://github.com/Auda29/twincat-knowledge-mcp/releases/tag/v0.1.3) |

Model execution and MCP processes run outside the IDE. Documentation, generated
indexes and user project files are not bundled with the application.

## Documentation

- [0.2.5 — Provider consent, MCP setup and WebView2 compatibility](docs/releases/native-v0.2.5.md)
- [0.2.4 — Faster package verification and more time for chat startup](docs/releases/native-v0.2.4.md)
- [0.2.3 — Managed profile and project recovery after reinstall](docs/releases/native-v0.2.3.md)
- [0.2.2 — TwinCAT 4026 and Shell64 support](docs/releases/native-v0.2.2.md)
- [0.2.1 — Project documentation, model selection and embedded slash commands](docs/releases/native-v0.2.1.md)
- [0.2.0 — Release notes and verification](docs/releases/native-v0.2.0.md)
- [0.2.0 Beta 17 — Staged Editor change-sets, active-object focus and Knowledge startup](docs/releases/native-v0.2.0-beta.17.md)
- [0.2.0 Beta 16 — Windows MSI, TwinCAT menu and Knowledge migration](docs/releases/native-v0.2.0-beta.16.md)
- [0.2.0 Beta 15 — Managed uninstall, Knowledge 0.1.3 and installer hardening](docs/releases/native-v0.2.0-beta.15.md)
- [0.2.0 Beta 14 — Semantic cross-references, call hierarchy and profile stability](docs/releases/native-v0.2.0-beta.14.md)
- [0.2.0 Beta 13 — Saved hardware and tasks, live IDE snapshots and Engineering 0.6.0](docs/releases/native-v0.2.0-beta.13.md)
- [0.2.0 Beta 12 — Debug watches, source diffs and selective builds](docs/releases/native-v0.2.0-beta.12.md)
- [0.2.0 Beta 11 — Structured Text edits and object creation](docs/releases/native-v0.2.0-beta.11.md)
- [0.2.0 Beta 10 — automatic read-only Debug connection and Engineering 0.5.8](docs/releases/native-v0.2.0-beta.10.md)
- [0.2.0 Beta 9 — Engineering 0.5.7 PLC association and COM invocation fixes](docs/releases/native-v0.2.0-beta.9.md)
- [0.2.0 Beta 8 — unified composer profile menu and Debug diagnostics](docs/releases/native-v0.2.0-beta.8.md)
- [0.2.0 Beta 7 — Analysis, Editor and Debug](docs/releases/native-v0.2.0-beta.7.md)
- [0.2.0 Beta 6: chat restart recovery and background build readiness](docs/releases/native-v0.2.0-beta.6.md)

- [0.2.0 Beta 5: build tools, typed Knowledge and pinned-history fix](docs/releases/native-v0.2.0-beta.5.md)
- [Profiles and native approvals](docs/EDITOR_PROFILE.md)
- [0.2.0 Beta 4: startup, context and Knowledge improvements](docs/releases/native-v0.2.0-beta.4.md)
- [0.2.0 Beta 3: startup performance and shared product icon](docs/releases/native-v0.2.0-beta.3.md)
- [0.2.0 Beta 2: integrated fixes and version-aware setup](docs/releases/native-v0.2.0-beta.2.md)
- [Beta 1 Setup 1: extraction fix and version overview](docs/releases/native-v0.2.0-beta.1-setup.1.md)
- [0.2.0 Beta 1 release notes](docs/releases/native-v0.2.0-beta.1.md)
- [German/English UI and saved language selection](docs/LANGUAGE_SUPPORT.md)
- [Installation and configuration](docs/INSTALLATION.md)
- [Using project chats and attachments](docs/CHAT_INTEGRATION.md)
- [Setting up Beckhoff documentation search](docs/KNOWLEDGE_SETUP.md)
- [Architecture and integration boundaries](docs/ARCHITECTURE.md)
- [Detailed implementation status](docs/STATUS.md) and [roadmap](docs/ROADMAP.md)

See the [documentation index](docs/README.md) for development and verification
references.

## Development and licensing

Build prerequisites and test commands are documented in the
[installation guide](docs/INSTALLATION.md). Reproducible upstream builds use
[source-lock.json](upstream/source-lock.json); local runtime data and generated
source checkouts stay outside tracked files.

Reused components retain their upstream licenses and copyright notices.
TwinCAT Assistant is licensed under the [MIT License](LICENSE). See the
[code signing, privacy and uninstall policy](docs/CODE_SIGNING.md#code-signing-policy-privacy-and-uninstall)
for signing status, system changes, external provider privacy boundaries and
removal steps.

TwinCAT Assistant is an independent project and is not an official Beckhoff
product.
