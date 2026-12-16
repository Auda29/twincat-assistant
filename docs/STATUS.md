# Implementation status

## 0.2.5

Application `0.2.5` / native `0.2.5.0` supports TwinCAT 3.1.4026.29
with TcXaeShell 17.0 (64-bit / Shell64) or TcXaeShell 15.0 (32-bit), and
retains TwinCAT 3.1.4024.78 with TcXaeShell 15.0 (32-bit). The package
contains both host architectures. Setup and fresh MSI install default to
Shell64 on dual-shell 4026 systems. MSI repair and upgrade protect the saved
host selection. Managed relocation and policy rollback cover both
architectures, including compatibility with the 0.2.1 legacy payload.

Provider consent waits up to 180 seconds, MCP project preparation up to
240 seconds, and WebView2 policy readback up to 45 seconds. Native model
configuration verifies the package inventory once per request. All three
hosts require WebView2 Runtime `>= 111.0.0.0`. Embedded chat provides a
scoped `100vh` fallback for engines without `dvh` support.

Manifest verification hashes up to 16 files concurrently. Native chat startup
can wait up to 240 seconds and WebView2 navigation readiness up to 90 seconds.
The indeterminate splash indicator animates during loading over Remote Desktop.

After a clean uninstall and reinstall into the same managed root, retained
profiles, project workspaces and pending project configuration journals
rebase to the current package, including across an x86-to-amd64 host switch.
[Managed relocation contract](INSTALLER_RELOCATION.md)

During 0.2.2 acceptance, live 4026 installation, extension launch,
child-process cleanup and MSI uninstall passed on Windows 10 IoT Enterprise
LTSC 2021 (19044.4046) for both shells. Shell64 also passed MSI repair.
Provider login and live PLC online and edit workflows remain open. The private
ST section-editor reader remains gated to `TwinCATPlcControl 3.1.4024.0`.
Saved-file ST reading and editing use Engineering MCP.

The MSI, Setup EXE, build provenance and checksums are published on the
[0.2.5 GitHub Release](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.5).
SignPath Foundation prequalification remains open.
[0.2.5 release notes](releases/native-v0.2.5.md) ·
[Host acceptance](HOST_ACCEPTANCE_MATRIX.md)

## 0.2.1

Application `0.2.1` / native `0.2.1.0` targets TwinCAT 3.1.4024.78 /
TcXaeShell 15 x86. [Project documentation and context folders](PROJECT_DOCS.md)
Stages 1–3 are included. Switching profiles within the same chat preserves
the selected model and reasoning effort. Embedded chat hides OpenCode's
built-in `/init` and filters it before command dispatch.

The 4026 installation targets were disabled in 0.2.1.
[0.2.1 release notes](releases/native-v0.2.1.md) ·
[0.2.1 GitHub Release](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.1)

## 0.2.0

Application `0.2.0` / native `0.2.0.24` is the first non-beta release for
TwinCAT 3.1.4024.78 / TcXaeShell 15 x86. Operator live acceptance on the
supported host was completed with Beta 17. Engineering MCP remains at 0.8.0
and Knowledge MCP at 0.1.3.

Verified staged change-set, source and build receipts survive transient
document/save suspension when the same bound project chat resumes. Automatic
Debug activation records the configured AMS Net ID and ADS port in Diagnostics.
Managed Beta 6–17 migration and rollback are covered by local Windows fixtures.
Both installers remain unsigned pending signing provider onboarding. The
TwinCAT 4026 / TcXaeShell64 and Visual Studio 2022 targets remain disabled.
See the [0.2.0 release notes](releases/native-v0.2.0.md) for assets and verification.

## Beta 17

Application `0.2.0-beta.17` / native `0.2.0.23` pins Engineering MCP
0.8.0 and Knowledge MCP 0.1.3. Editor submits up to 20 staged ST edits and
creations for one native approval. Bound project chats carry active-object
change status and offer explicit snapshot and binding actions under **More
actions**. Knowledge prewarms its tool catalog per revision and uses 60 s list
and 90 s call timeouts for cold startup.

Local fixtures covered managed Beta 6–16 migration and rollback. The release
notes listed an unsigned MSI and Setup EXE, checksums and build provenance.
The operator subsequently completed live acceptance on TwinCAT 3.1.4024.78 /
TcXaeShell 15 x86. See the [Beta 17 release notes](releases/native-v0.2.0-beta.17.md)
for the original scope.

## Beta 16

Application `0.2.0-beta.16` / native `0.2.0.22` adds a per-machine
Windows MSI alongside the Setup EXE. Use **Apps & Features** to remove an
MSI installation. Both installers are unsigned pending provider onboarding.

The tool window opens from **TwinCAT → TwinCAT Assistant** or **View → Other Windows → TwinCAT Assistant**.
Managed Beta 6–14 profiles can migrate to bundled Python when the previous
Knowledge launcher is missing. Rollback retains full payload validation.
Engineering MCP remains at 0.7.0 and Knowledge MCP at 0.1.3.

Installed-host acceptance on TwinCAT 3.1.4024.78 remains open. An initial live
smoke check on 2026-12-04 confirmed the MSI upgrade from Beta 15, the
**TwinCAT → TwinCAT Assistant** menu entry (merge revision 4), forward chat
migration after a missing Beta 13 Knowledge launcher, Knowledge MCP 0.1.3 via
bundled Python, Debug `ads_live` reads and Editor approval/diff dialogs.
Open observation: two parallel first-use Knowledge MCP calls
(`tc_find_symbols` and `tc_search`) hit the 30 s tool-call timeout
(`timeout: 30000`) against a cold local InfoSys SQLite index before subsequent
warm calls (`tc_search`, `tc_get_topic`) succeeded. TwinCAT 4026 / Shell64
remains disabled. See the [Beta 16 release notes](releases/native-v0.2.0-beta.16.md)
for verification.

## Beta 15

Application `0.2.0-beta.15` / native `0.2.0.21` pins the MIT-licensed
Knowledge MCP 0.1.3 wheel and starts it through bundled Python. Managed Beta
6–14 configurations can upgrade in place and roll back. Engineering MCP
remains at 0.7.0.

Windows Setup adds managed uninstall, preserves per-user data and refreshes
the IDE extension cache. It also adds installer hardening and a two-phase
signing hook. Beta 15 installers are unsigned pending provider onboarding.
Installed-host workflow acceptance on TwinCAT 3.1.4024.78 remains open, and
TwinCAT 4026 / Shell64 remains disabled. See the [Beta 15 release notes](releases/native-v0.2.0-beta.15.md)
for verification.

## Beta 14

Application `0.2.0-beta.14` / native `0.2.0.20` uses Engineering MCP 0.7.0
for saved semantic cross-references and one-hop call hierarchy across all
three chat profiles. The tools report coverage and disclose skipped graphical
bodies. Managed Beta 6–13 policies migrate in place. Transient TwinCAT XAE
events preserve the selected profile while native actions wait for WebView
permission acknowledgement. See the [Beta 14 release notes](releases/native-v0.2.0-beta.14.md)
for verification and remaining acceptance work.

## Beta 13

Application `0.2.0-beta.13` / native `0.2.0.19` adds saved hardware topology,
I/O links and PLC tasks, plus read-only live IDE snapshots across the three chat
profiles. Managed Beta 6–12 policies migrate in place. See the
[Beta 13 release notes](releases/native-v0.2.0-beta.13.md) for verification and
remaining acceptance work.

### Engineering dialog placement

Engineering consent, edit/rollback diffs, object creation, build approval,
manual Debug consent and creation recovery now resolve a native owner from the
bound IDE before display. Dialogs appear on that owner's monitor and remain
inside its working area. Missing or foreign-process owners refuse approval.
This replaces ownerless `CenterScreen` windows and message boxes.

The original dialog placement change passed both Release host builds, 1,343
native regressions, 123 WPF/WebView2 startup
checks and three backend startup checks pass. The standalone
placement fixture passes 102 checks in x86 and 102 in x64 across two monitors.
Installed-IDE acceptance of this fix remains open. See
[dialog placement and verification](ENGINEERING_DIALOG_PLACEMENT.md).

## Beta 12, published 2026-11-27

**Beta 12 published.** Application `0.2.0-beta.12` / native `0.2.0.18` is
[available on GitHub](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.0-beta.12).
[Beta 12](releases/native-v0.2.0-beta.12.md) adopts Engineering MCP 0.5.13 with
read-only Debug waits and watches, separate dynamic Editor and Debug tool
names, color-highlighted side-by-side source approvals, reliable profile
switching and corrected selective build preflight. An isolated live run on
TwinCAT 3.1.4024.78 x86 verified clean and unsaved project detection and a
selective build with 0 errors on a standard zero-import PLC project.
Installed-host workflow acceptance remains open.

| Area | Released behavior and limits |
| --- | --- |
| Analysis | Read-only saved project and documentation tools; explicit context snapshots |
| Editor | Project-wide ST discovery, read/preview, individually approved edits, conditional rollback and object creation |
| Debug | Read-only scalar samples, condition waits up to 120 seconds, bounded symbol watches; existing PLC login required |
| Builds | Individually approved selective PLC builds, build-owned output/diagnostics and guarded native navigation; no implicit saving or deployment |
| Chat and UI | Persistent project/general chats, DE/EN language, profile changes preserving the selected chat and queued follow-ups |
| Delivery | Windows x64 installer for TcXaeShell 15 x86 / TwinCAT 3.1.4024.78; Engineering 0.5.13 and Knowledge 0.1.2 |

The release tag and build source are
`201a9f0ccbbbc099ef5edc6a3675168c2f70536b`. The official
`scripts/Build-Release.ps1` local Windows pipeline passed all **23 stages**,
including packaged startup with both MCPs, restart/state preservation, installer
recovery fixtures and extraction verification of **21,623 files**. All three
published assets matched the local files by size and SHA-256. The published
[build provenance](https://github.com/Auda29/twincat-assistant/releases/download/native-v0.2.0-beta.12/BUILD_PROVENANCE.json)
records `local-windows-source-build`, `sourceClean: true`,
`realHostInstallation: false` and `realProviderLogin: false`.

The pre-release checks passed 230 Node tests, 1,343 native regressions,
122 WPF/WebView2 startup checks and three backend startup checks.
The [release notes](releases/native-v0.2.0-beta.12.md) separate these checks from
the isolated live TwinCAT proof. GitHub Pages built both language pages from
the release commit.

Hosted source CI is separate from that local release pipeline. The
[Portable checks run for the release commit](https://github.com/Auda29/twincat-assistant/actions/runs/45994936596)
failed the `source-runtime` lint gate at
`packages/ui/src/lib/twincat/twincat.ts:114:46`: the `error` parameter was reported
as leaving input unparsed instead of using a named domain type and boundary
parser. That source-lint failure remains unresolved by this documentation update;
the local release checks are not a claim of fully green hosted CI.

Remaining work includes full installed-host Editor/Debug/build workflows,
diagnostic navigation, lifecycle/provider-login/update/rollback acceptance,
real-corpus extraction quality and performance, and real-host 4026/Shell64
compatibility. Inline completion is not implemented. PLC activation, download,
Online Change, variable writes/forcing and runtime control are outside the
profile permissions. See [Roadmap](ROADMAP.md) for exit gates.

## Historical release and development evidence

The entries below describe their original versions and test conditions. In
particular, references to inactive source tools, unimplemented builds or
unpublished installers apply to their original releases. The Beta 13 summary
above and [profile guide](EDITOR_PROFILE.md) define the active scope.

**Beta 11.** Application `0.2.0-beta.11` / native `0.2.0.17`.
Adopts Engineering MCP 0.5.11 for project-wide Structured Text discovery,
approved source edits and object creation.
See [release scope](releases/native-v0.2.0-beta.11.md).

**Beta 10.** Application `0.2.0-beta.10` / native `0.2.0.16`.
Adopts Engineering MCP 0.5.8 (`engineering-v0.5.8`, `4869c39260a88c031c3dbccb72750ce10222edfd`) and connects **Debug** automatically (read-only, all symbols via `symbolScope: "all"`) to the logged-in PLC project's configured AMS Net ID and ADS port (`configuredAdsPort`), without a modal confirmation dialog. An opt-out toggle (**Connect Debug automatically**) is persisted in `preferences.json` (`autoDebug`, default `true`) under the `...` menu. Isolated synthetic TcXaeShell verification confirmed `configuredAdsPort` observation alongside `session.describe`, `project.association` and `project.online`. Full installed-host workflow acceptance remains open.
See [release scope](releases/native-v0.2.0-beta.10.md).

**Beta 9.** Application `0.2.0-beta.9` / native `0.2.0.15`.
Adopts Engineering MCP 0.5.7 (`engineering-v0.5.7`, `375dcfe8102a20baebe8c542fc7d4d837107ecff`), fixing `<PlcProjectDef>` mapping and COM `InvokeMember` invocation on real TwinCAT 3.1.4024.78. Isolated synthetic TcXaeShell verification confirmed `session.describe`, `project.association` and `project.online`. Full installed-host workflow acceptance remains open.
See [release scope](releases/native-v0.2.0-beta.9.md).

**Beta 8.** Application `0.2.0-beta.8` / native `0.2.0.14`.
Consolidates `main` with the shared composer profile menu and clearer Debug availability feedback on top of Beta 7. Live host acceptance remains open.
See [release scope](releases/native-v0.2.0-beta.8.md).

**Beta 7.** Application `0.2.0-beta.7` / native `0.2.0.13`.
The composer offers Analysis, Editor and Debug. XML-buffer changes and selective PLC builds require individual approval. Debug reads approved symbols from an existing TwinCAT login. Live host acceptance remains open.
See [release scope](releases/native-v0.2.0-beta.7.md).

**Beta 6, 2026-11-17.** Application `0.2.0-beta.6` / native `0.2.0.12`
combines the native readiness diagnostics, background checks/quiet toolbar, and
Windows runtime-lease recovery from PRs #32–#34. Engineering 0.5.4 adds bounded
per-interface inspection diagnostics; Knowledge remains 0.1.2. The installed
Beta 5 chat reconnected after manual backup of a verified dead-owner lock.
That operator observation is separate from fixture verification of the new
kernel-held lease. Actual release build checks and exact source identity are
recorded in `BUILD_PROVENANCE.json`; see [release scope](releases/native-v0.2.0-beta.6.md).
The Engineering interop incident is not claimed fixed. Source-editor operations,
4026/Shell64 and remaining live-host/corpus acceptance stay closed or open as
previously documented.

**Beta 5 published, 2026-11-12.** [GitHub Latest](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.0-beta.5)
is application `0.2.0-beta.5` / native `0.2.0.11`, built from reviewed source
`f73b8e474ffb7e5981ecb95990f3ae0a09b68648`, merged by PR #30 into main
`87b1d51c0bb8fdbba64125c8f18bd32ec132799d` with an identical source tree.
It integrates versioned
Engineering 0.5.3 and Knowledge 0.1.2 with selective PLC builds, build-owned
diagnostics, native navigation and the pinned-chat-list fix. The full ST source
development is retained but inactive: no source tools, source panel or editor
accessor are supplied, and native source dispatch is refused. The original
read-only editor attachment remains available. C4 migrates exact historical
policies to the nine-tool build profile. The owner performs live host acceptance
after publication. All 191 Node tests, 1,086 native checks and 38 standalone
WPF/WebView checks passed. The complete local Windows source-to-installer
pipeline includes published MCP input verification, owned-child authentication,
package startup/restart/state preservation, synthetic update/rollback and actual
EXE extraction with all 21,617 file hashes checked. Uploaded asset sizes and
SHA-256 digests match the local outputs. Hosted source CI is green; this does
not claim a hosted installer build or real provider-login rollback.
[Release scope](releases/native-v0.2.0-beta.5.md).

**Earlier private MCP-first checkpoint, 2026-11-12.** Assistant [PR #30](https://github.com/Auda29/twincat-assistant/pull/30)
integrates Engineering [PR #2](https://github.com/Auda29/twincat-mcp-mono/pull/2)
and Knowledge [PR #27](https://github.com/Auda29/twincat-knowledge-mcp/pull/27).
The candidate adds explicit per-chat Editor activation, native approvals,
selective PLC builds, build-owned output/diagnostics, exact native compiler
navigation and normal TwinCAT ST discovery/live read/preview. Knowledge adds
five typed symbol/library/error tools alongside its four existing tools.
Supported ordinary XML buffers have conditional apply and post-image rollback.
Normal-ST apply/rollback remains blocked by the vendor adapter's missing
exact-section transaction contract; it is not merely awaiting a live test.
The rebuilt private candidate passes 191 Node tests, 1,076 native policy/context
checks, 36 standalone WPF/WebView checks and 112 chat-list component checks.
Pinned history remains visible but inactive during transient build/save/frame
context invalidation, then resumes after exact project revalidation.
Installed-host and real-corpus
acceptance remain open. No merge, release, installation or IDE/PLC operation was
performed. The published Beta 4 below is unchanged. Exact inputs, scope and
evidence are in [the integration record](MCP_P1_INTEGRATION_20261112.md).

**Beta 4, 2026-11-11.** PR #26 and #27 and release PR #28 are merged after green source CI. Application `0.2.0-beta.4` / native `0.2.0.10` is [GitHub Latest](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.0-beta.4). It reduces unchanged project-setup lock contention, rejects torn member correlation and includes the hash-bound Knowledge validator overlay. The fresh x86 build passes 944 native regressions and 17 standalone WPF/WebView checks. Its actual packaged native launcher reaches protected readiness in 11865 ms under the unchanged 80-second deadline with private state. Package smoke with both real MCPs, restart/state preservation, synthetic installer/DPAPI rollback, wizard/icon checks and actual EXE extraction pass. Uploaded assets match local SHA-256 digests. Pinned runtime inputs were reused after receipt/hash validation; this is a local Windows release build, not execution of the full trusted-runner workflow. No workstation installation or operator-profile change was performed. The Knowledge 15-second target, installed normal-use/member/unsaved-buffer and real provider-login rollback acceptance remain open. Shell64/4026 groundwork is included, but installation support remains blocked pending a real host. Explicit PLC builds/navigable diagnostics remain planned. [Release scope](releases/native-v0.2.0-beta.4.md).

**Beta 3, 2026-11-10.** PR #24 and release PR #25 are merged after green
source CI. Application `0.2.0-beta.3` / native `0.2.0.9` is published as
[GitHub Latest](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.0-beta.3). It includes PR #23's shared setup/Chat/menu icon and
removes repeated packaged configuration work from the IDE dispatcher. Knowledge
status is independent of chat selection, and complete inventory hashing uses
bounded parallel reads. Configuration, policy, hash and lock checks remain.
The fresh build passes 940 native regressions, 17 actual standalone WPF/WebView
startup checks and wizard/icon checks. The actual packaged x86 launcher reaches
protected readiness in 17,327 ms under its unchanged 80-second ceiling, using
an isolated test profile. Package smoke with both real MCPs on synthetic files,
restart/state preservation, actual setup icon inspection and actual EXE
extraction with all 21,538 file hashes pass. Uploaded digests match local artifacts.
This is a local Windows installer build with verified pinned runtime inputs;
hosted portable/source CI is separate. No workstation installation or operator
profile modification was performed. The intermittent installed initialization
failure was not reproduced or conclusively attributed; installed editor/startup
and real update/rollback acceptance remain open. See [release scope](releases/native-v0.2.0-beta.3.md)
and the [performance investigation](STARTUP_PERFORMANCE_20261110.md).

**Beta 2, 2026-11-10.** PR #22 is merged after all three source checks passed on
`5525e1b`. The complete application `0.2.0-beta.2` / native `0.2.0.8` and its
installer are published as [GitHub Latest](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.0-beta.2).
This distinct application version combines PRs #16–#21 and can update Preview 6
or Beta 1 through the normal managed installer. The fresh x86 build passes 940
native regressions and 12 actual standalone WPF/WebView startup checks. Wizard
version/operation/refusal checks, protected package startup with both real MCPs
on synthetic files, restart/state preservation and actual EXE extraction with
all 21,538 file hashes pass. Uploaded asset sizes and SHA-256 digests match the
local results. Unchanged pinned runtime inputs were reused after receipt/hash
validation; this was a local Windows installer build, not a hosted installer
build. No workstation installation, operator-profile change or model request
was performed. Installed Beta 2/language, member/paste/first-after-logon and real
managed update/rollback acceptance remain open.
[Release scope and installation](releases/native-v0.2.0-beta.2.md).

**Beta 1 Setup 1, 2026-11-10.** PR #21 is merged and the corrected installer is
published as Latest. It recognizes empty ZIP directories with either separator,
shows bundled/current/rollback versions and identifies fresh install versus
update before starting. Same/retained versions and unknown/pending state are not
offered as new installations. The actual EXE extraction and manifest verification
of all 21,538 files pass; all six source CI checks pass. The application remains
Beta 1/native 0.2.0.7 with its original manifest. A read-only discovery probe
reported installed Preview 6 and bundled Beta 1; no installation was executed.
[Setup revision and limits](releases/native-v0.2.0-beta.1-setup.1.md).

**Beta 1, 2026-11-10.** PR #16 and #17 are merged. Product cleanup and saved DE/EN
selection are published as GitHub Latest with Preview 6 startup/MCP fixes. The
integrated state passes 163 Node tests without skips, 940 native checks,
WPF/WebView startup, language checks and full package/installer-payload smoke.
The operator confirmed Preview 6 Chat startup in installed TcXaeShell. This does
not close language/member/paste/first-after-logon acceptance.
[Beta scope and installation](releases/native-v0.2.0-beta.1.md).

**German/English, 2026-11-09.** Roadmap item 6 is implemented on
`feat/de-en-localization`: central native resources, synchronized Host/Chat
selection and persistence alongside existing Host preferences. Built Chat was
checked in-browser and the actual WPF control outside the IDE with private state.
Source, chat titles, drafts and attachments are not translated.
[Scope/evidence](LANGUAGE_SUPPORT.md) separates these checks from installed IDE
acceptance. That change performed no installation, release or operator-profile
modification.

**Product cleanup branch, 2026-11-09.** The next source/runtime change removes
unused server services, specializes the foreground CLI, prunes unreachable
feature files and native dependencies, and applies TwinCAT Assistant identity
to product text, the logo and the About page. See
[the cleanup record](PRODUCT_CLEANUP_20261109.md) for its exact scope and checks.
It is separate from published Preview 3 and has not been installed on the
operator workstation. Remaining shared helpers and generic client entry points
are explicitly recorded; this does not close roadmap item 2 or installed UI gates.

**Preview 6 correction, 2026-11-10.** Confirmed chats bind before composer mount.
WebView2 renders behind the WPF splash with input disabled. Twelve actual native
WPF/WebView startup checks pass. Installed IDE acceptance remained open at this
checkpoint. [Scope/evidence](releases/native-v0.2.0-preview.6.md).

**Preview 5 correction, 2026-11-10.** Native MCP output is explicitly decoded as
UTF-8. Focused before/after checks establish the former corruption of umlauts/`ß`
in project paths under Windows code pages 850/1252.
[Scope/evidence](releases/native-v0.2.0-preview.5.md). Installed IDE acceptance
remained open at this checkpoint.

**Preview 4, 2026-11-10.** PR #18 is merged. Project setup errors are separated
from Chat connection state, with distinct application `0.2.0-preview.4` / native
`0.2.0.4` identity for updates from Preview 3. The
[release notes](releases/native-v0.2.0-preview.4.md) distinguish local build evidence
from pending installed UI acceptance. PR #16/#17 are not included.

**Preview 3 follow-up, 2026-11-09.** The first-menu-click defect has been traced
to the installed SDK 15 synchronous tool-window creation fallback and fixed with
an explicit frame-show call. The x86 host is rebuilt as `0.2.0.3`; the complete
`0.2.0-preview.3` application package passes protected startup, both real MCP
probes on synthetic files, restart, state preservation and unchanged-package
verification. See the [Preview 3 release notes](releases/native-v0.2.0-preview.3.md).
The installer retains the graphical setup and automatic administrator request.
This candidate uses a local Windows package/installer build, reusing the pinned
Core/Chat/MCP inputs; it is not claimed as a new hosted-CI installer artifact.

The unmanaged workstation prototype was removed with verified backups before
ordinary installer use. The operator installed Preview 2 Setup 1. Its inherited
developer-path profile was rejected by packaged policy verification; a bounded,
backed-up migration changed only twenty managed configuration/receipt files for
the global profile and nine project workspaces. Strict installed profile
verification now reports current configuration. Chats, credentials, cookies and
PLC source files were not migrated or reset. See the [local migration record](PROTOTYPE_PROFILE_MIGRATION_20261109.md).
Live reconnection, the installed Preview 3 first-click behavior, real managed
update/rollback and first-after-logon remain unconfirmed. Points 5–7 remain open.

**Publication completed, 2026-11-09.** PR #15 merged as `b82f19a`; the saved
preparation helper/handoff was integrated as `edd68ea`. The exact source
`3292137` passed the actual [Windows installer pipeline](https://github.com/Auda29/twincat-assistant/actions/runs/42220003076)
and portable/source checks. The [0.2.0 Preview 2 alpha release](https://github.com/Auda29/twincat-assistant/releases/tag/native-v0.2.0-preview.2)
is published with its CI-built EXE, SHA256.txt and CI provenance. The downloaded
EXE is 240,836,096 bytes, SHA-256
`91b490bf40b6c8f9c64868de1a4b84e34fff188a97b967c08f19b75682472402`,
matching the CI checksum; provenance binds source `3292137`, base `b0bf7c2` and
application input manifest `6ee4eb9b...`.

Only `main` and the still-needed recovery branch remain on the remote. Local
worktrees, build outputs and recovery backups were retained. The normal working
checkout is still `f6e018a`/runtime `491ed3a`; no new workstation installation
was performed. Existing unmanaged prototypes require a verified one-time
migration before ordinary installer use. Installed host/UI/member/paste,
real update/rollback and first-after-logon acceptance remain open for Roadmap
1–4; publication does not close them. Points 5–7 were not started.

The dated entries below retain the earlier integration/acceptance history.

**Resumed on operator request, 2026-11-06.** The isolated integration checkout now
contains the private native test configuration, completed scoped package
verification, and the P2 recovery preflight fix. Its complete serial Node suite
passes 159/159 with no skips; the rebuilt x86 host passes 151 native regressions
and 29 private-configuration checks. The fresh complete package passes real
protected startup, both MCPs on synthetic data, restart and state preservation.
See [the integration record](INTEGRATED_ACCEPTANCE_20261106.md) for artifact
identity and remaining checks. Hosted portable/source CI for `c1f080e` has now
passed all three jobs. The subsequent native maintenance guard `c5790d6` passes
65 synthetic guard checks and 29 private-configuration checks and requires its
own final package/startup verification. The
[local maintenance proposal](LOCAL_MAINTENANCE_ACCEPTANCE_PLAN.md) is being
prepared without changing the working installation. Roadmap items 1, 3 and 4
retain their uncompleted installed-host/UI gates.

The normal working installation was restored after yesterday's experiment.
The original native prototype, original user configuration and verified backend
source remain active; the primary checkout stays on recovery `f6e018a`, with
runtime source `491ed3a`. Today builds and tests use a separate checkout and
synthetic state. See [the recovery record](LOCAL_RUNTIME_RECOVERY_20261105.md).
The [pause handoff](PAUSE_20261105.md) remains a historical snapshot.

Actual installation update, **2026-11-05**: the first CI C0 EXE was installed
with operator-confirmed same-user UAC into the real x86 alpha host. All 22443
application inventory entries and the installed extension snapshot were checked;
the original 13-file prototype remains unchanged in backup. The actual installed
x86 configuration loader selected the package and separate synthetic state.
Its native session reached protected backend readiness twice; restart preserved
the sentinel and an independent observer recorded launcher exit 0. These were
outside-IDE checks, not visible host acceptance. C1 update/rollback and IDE gates
remain open. See [the actual installation record](HOST_INSTALLATION_20261105.md).

Completion-round update, **2026-11-05**: the real
[Windows CI run 42034006930](https://github.com/Auda29/twincat-assistant/actions/runs/42034006930)
passed reviewed input import, protected package startup, both actual MCP probes
on synthetic data, restart/state preservation, EXE build and embedded inventory
verification. Its downloaded EXE matches the CI checksum. This proves that
candidate's CI chain, not a real host installation. The later integrated
candidate is `0.2.0-preview.2`, native version `0.2.0.2`; its own package/CI
evidence must be recorded separately.

The [delivery scope](DELIVERY_SCOPE.md) now blocks excluded runtime endpoints,
removes the redundant distribution Core and server tests, and replaces our
product labels while retaining third-party contracts and notices. The
[direct-host evidence](HOST_ACCEPTANCE_20261105.md) covers isolated project
switches, dirty/save semantics, oversized POU references, reopen and two IDEs.
It does not close visible UI, member-editor, actual install/update/rollback or
first-after-logon gates. The integrated C1 prompt has 17 real model answers,
34 pinned-renderer renderings in an x86 WPF WebView2 fixture and 40 exact
code-copy payloads; the offline evidence verifier, 21 combined
prompt/migration/recovery tests and the subsequent complete serial Node suite
(145/145, no skips, 166.79 seconds) pass. Installed IDE UI and actual TwinCAT paste
remain open. C1 is forward-compatible with exact scoped C0 policies; the old C0
runtime cannot read C1. Installer rollback policy compatibility is still being
implemented and is not proven by the prompt tests. See
[prompt acceptance](PROMPT_ACCEPTANCE_20261105.md).
The separate hosted [Portable checks run 42042008010](https://github.com/Auda29/twincat-assistant/actions/runs/42042008010)
completed successfully for exact source `491ed3aa687248a46021830d93e9c0e09e209a99`:
Linux components, Windows lifecycle and source-runtime jobs all passed. This
includes the fixture portability/Windows temp fixes, actual source build,
runtime/data compatibility and original provider/login/streaming/tool/MCP
regressions. It precedes the new installer policy-downgrade implementation,
which still needs its own tests and final package CI.
[The handoff](ALPHA_CI_HOST_HANDOFF.md) contains the isolated
state, backup, UAC and unmanaged-prototype recovery boundaries.

Integration update, **2026-11-05**: the Windows installer candidate now builds
from an explicit application package and implements host registration, update
and rollback for the alpha target. Synthetically tested transactions preserve
operator data and restore the previous extension after staging/swap failures.
The native host now consumes the selected packaged runtime and validates its
entrypoints before launch. The combined implementation passes all 129 Node
tests, and the x86 host builds. Manifest-checked sibling package relocation now
supports existing global and project MCP configuration on update and rollback;
both versions must recognize the precise prompt policy. Relocatable MCP input
builds are implemented and real Engineering/Knowledge relocation probes passed.
The owner has confirmed Knowledge bundling permission, recorded under
`upstream/permissions/knowledge-0.1.1.txt`. Both MCP runtimes and exact runtime
notices are staged. The full application and 524 MB installer candidate now
build; real protected startup, both MCP calls, preserved restart state and all
22,442 embedded file hashes pass. Real-host acceptance remains open. See the
[local delivery build record](ALPHA_DELIVERY_BUILD.md),
[application inputs](APPLICATION_INPUTS.md),
[installer contract](INSTALLER_CONTRACT.md) and [relocation limits](INSTALLER_RELOCATION.md).

The revised Analysis system prompt is integrated into global and project chats,
with exact recognition/migration of the two previous managed prompts. Thirteen
prompt/migration tests pass; actual model answer quality and embedded renderer
acceptance remain open. The large-object saved-reference fallback is now also
covered by the system prompt. A rollback to an older prompt implementation needs
compatible managed configurations; extension-file rollback alone does not prove
this. See [profile prompts](PROFILE_PROMPTS.md).

Host inventory update, **2026-11-05**: read-only machine discovery confirms
TwinCAT 3.1.4024.78 and TcXaeShell 15.0.0.0/x86 as the first alpha installation
target. Full VS2019 with XAE integration is present but unaccepted; Shell64,
4026 and full VS2022/2026 are not installed. The
[host acceptance matrix](HOST_ACCEPTANCE_MATRIX.md) records remaining live
gates, including restored-editor cold startup. The inventory script, target
description and native diagnostic row are implemented; no host payload was
installed or real-host acceptance performed for this update. After integration
with the large-object reference fallback, 12 host-inventory tests and 151 native
policy/context/chat regressions pass. This does not close roadmap item 1.

Updated: **2026-10-29**. Operator package: `0.1.0-dev.1`; installed x86 prototype:
`0.1.9`, installed after operator coordination. The source prerelease version is
`0.1.9`, described in [release notes](releases/native-v0.1.9.md). It adds automatic
documentation setup and a shared Knowledge connection to the read-only MCP
integration in 0.1.8 and the UI redesign in 0.1.6.
These versions describe different
components, not a TwinCAT product release.

Candidate **0.1.4** on `feat/project-bound-chat` implements the next chat-integration
goal. It retains OpenChamber's chat, adds an exact persistent project/session
binding, explicit POU composer attachments, provider consent and bounded
reconnection. Local checks pass: 42 Node tests, 8 browser contracts, 69 native
policy/context/chat checks, 21 WPF view checks, 20 compiled-control/WebView2/runtime
integration checks and 3 Windows/native Node runtime checks. Both VSIX targets build
without warnings/errors. These are synthetic/component checks, with no model call.
The x86 update is installed with all 13 payload hashes verified and 0.1.3 backed
up outside the extension search path. A normally launched `ContextChecks` host
loads the command/tool window, resolves both same-name POUs distinctly and starts
the local listener. Current Linux and Windows CI checks pass at `6310628`.
The operator confirms the compact header, PLC_B project-chat binding and visible
FB_Motor composer reference after an explicit attachment in the installed host,
without submitting a message. The operator also confirms the PLC_A mismatch
refusal and restored PLC_B assignment after switching back. The subsequent 0.1.5
provider fix and real model response below complete the scoped x86 chat goal.
Computer Use fails with
`native pipe unavailable` / `os error 2`; component checks remain separate evidence.
See [the integration contract](CHAT_INTEGRATION.md).

## Historical position and next action, pre-beta

- `feat/twincat-runtime-ui` now builds the pinned OpenCode implementation
  unchanged and connects the existing OpenChamber composer through a source
  contract. Durable project identity, authoritative history restoration, legacy
  chat compatibility and explicit attachment observations are implemented.
  Runtime/provider/MCP checks use isolated profiles and synthetic credentials.
  This source candidate has not replaced the installed release. Module removal
  remains a joint next step. See [Runtime integration](RUNTIME_INTEGRATION.md).

- Native 0.1.9 on `feat/knowledge-auto-setup` adds bounded local help discovery,
  source/version selection, background setup, cancellation/retry, changed-source
  detection and Knowledge reconnection without replacing the project chat.
  Import, validation and activation reuse the pinned Knowledge CLI. The local
  German InfoSys `.47` archive is imported and activated with 49,970 articles;
  the actual MCP status and protected native runtime connection pass. Fixtures
  use synthetic archives and no model request. Exact implementation and
  verification boundaries are in [documentation setup](KNOWLEDGE_SETUP.md).
  The x86 0.1.9 candidate is installed with all 13 payload hashes and the 0.1.8
  rollback copy verified. The operator profile now selects the managed German
  documentation with provider/model policy preserved. The operator confirmed
  installed Knowledge readiness, then found missing model-visible search details.
  A follow-up Node adapter now shares one backend across native chat contexts,
  avoids a disposable full-load process during protocol negotiation and retains
  structured results as complete model-visible text. Search and source-topic
  retrieval pass with the full corpus. Three warm searches take 617 ms and one
  topic read 452 ms; a fresh full load still takes about 108 seconds. The running
  IDE needs one restart to select the adapter; VSIX payloads are unchanged.
  The operator reports that the combined model test now reads saved project
  code and library references, opens the matching documentation using its
  returned topic ID and cites it. Live PLC behavior and resolved library
  versions remain outside this evidence.
  Local checks pass: 59 Node, 8 browser, 33 WPF view
  and 43 compiled-control/runtime checks; both VSIX targets and the Windows
  ownership helper build without warnings/errors.

- Preview release 0.1.8 connects the existing Knowledge and TwinCAT MCPs to native
  project chats. Project identity is independent of supported POU attachment;
  each exact saved PLC project gets a private immutable OpenCode workspace.
  General chats have Knowledge tools only. The operator has no documentation
  corpus configured; the UI and corpus-status tool report that state. Real MCP
  process checks pass with two synthetic PLCs and a synthetic activated corpus,
  including same-name source isolation, foreign-project refusal and structured
  documentation sources. Compiled native tests cover project switching,
  reconnection and project-only context without making a model call. Local
  checks pass: 51 Node tests, 8 browser contracts, 80 native shared checks,
  28 WPF view checks and 37 compiled-control/runtime checks without a corpus;
  both VSIX targets build without warnings/errors. Linux and Windows CI pass for
  the implementation. Distribution is source-only. On 2026-10-28, the local x86
  payload is updated to 0.1.8 with all 13 payload hashes and the 0.1.7 rollback
  copy verified. The old payload remains outside extension discovery. Both MCP
  paths are configured without a corpus, preserving existing host settings.
  Actual calls through these configured server paths read a synthetic saved POU
  and return Knowledge corpus status `not_available`, without a model request.
  The IDE remained closed; installed startup/project-context acceptance and a
  real documentation corpus remain open. See
  [setup, boundaries and checks](NATIVE_MCP.md) and
  [release notes](releases/native-v0.1.8.md).

- Candidate 0.1.7 on `fix/restored-editor-binding` binds native editor services
  when the shell restores its docked Assistant pane. Version 0.1.6 only bound
  those services through the menu command, so automatic chat startup could leave
  the pane without a tracker despite a readable active ST POU. Both 0.1.7 host
  packages build without warnings/errors. Local checks pass: 47 Node tests,
  8 browser contracts, 28 WPF view checks and 31 compiled-control/runtime checks.
  The new compiled-pane regression
  reproduces the omission in installed 0.1.6 and passes in 0.1.7; missing-service
  binding also clears stale local source. The operator confirms that rerunning
  the existing Assistant menu command restores the active FB in installed 0.1.6.
  The x86 0.1.7 fix is then installed with all 13 payload hashes verified and
  0.1.6 preserved outside extension discovery. Automatic restoration after
  restarting the installed IDE still needs acceptance. See
  [active-editor details](ACTIVE_EDITOR.md).

- Candidate 0.1.6 implements the selected mockup A. One native context bar follows
  OpenChamber's palette, with ST preview on the POU name and diagnostics in the
  overflow menu. Local sign-in, project-chat creation/reopening and connected
  provider enablement are automatic. Automatic POU attachment is an optional,
  persisted setting, off by default; provider transfer still requires submitting
  a message. Local checks pass: 47 Node, 8 browser, 76 native policy/context/chat,
  26 WPF view, 31 compiled-control/WebView2/runtime and 2 native Node runtime
  checks. Synthetic fixtures make no model call. The x86 package is installed
  with all 13 payload hashes verified; 0.1.5 is preserved outside extension
  discovery. Only the existing empty extension marker's timestamp was refreshed.
  The IDE stayed closed, so startup and live UI acceptance of this candidate
  remain open. See [the current
  workflow](CHAT_INTEGRATION.md).

- Candidate 0.1.5 fixes the reproduced provider/model consent deadlock in 0.1.4:
  an authenticated provider hidden by `provider.use` deny can be explicitly
  selected/granted before choosing a model. The operator's OpenAI sign-in is
  preserved. It also fixes the wrong config-store export in the embedded adapter;
  the strengthened fixture verifies the actual picker catalog without injecting
  a synthetic model selection. Local checks pass: 44 Node, 8 browser, 69 native,
  21 WPF view, 22 compiled-control/runtime and 3 Windows/native runtime checks.
  Both VSIX variants build without warnings/errors. The unchanged Windows helper
  was built to a separate local output because its current binary belongs to the
  running chat. The x86 0.1.5 update is now installed with all 13 hashes verified
  and 0.1.4 backed up outside extension discovery. Its Assistant command/window,
  distinct PLC_A/PLC_B direct reads and chat listener pass the installed smoke.
  Linux and Windows CI pass at `6902f0c`. The operator confirms that OpenAI is
  visible in the new selector, explicit consent succeeds and a chat model can
  be selected. The operator confirms the actual reply `bRun := TRUE;` after
  explicitly attaching PLC_B/FB_Motor and asking for its assigned value. The
  scoped x86 chat-integration goal is complete; this does not close the wider
  native MVP, extended lifecycle, amd64 or MCP/corpus acceptance gates.

- Foundation PR #1 and native foundation PR [#2](https://github.com/Auda29/twincat-assistant/pull/2)
  are merged. PR #2 merged on 2026-10-23; this is not native MVP acceptance.
- Both `0.1.3` VSIX variants build locally without warnings/errors. Current local
  checks pass: 36 Node tests, 8 production-panel browser contracts, 49 native
  policy/context/chat checks and 20 synthetic WPF view checks. Real native Node
  transport and C# owner/credential checks also pass. Earlier CI evidence belongs
  to the merged foundation. Check the workflow runs for the release commit for
  its CI result; local results do not establish native acceptance.
- A source follow-up to `native-v0.1.3` addresses missing first-login chat roots:
  the launcher prepares both isolated chat roots before startup. A synthetic
  authenticated browser reproduced the missing-directory error and confirmed
  its removal after repair; real-runtime regressions cover the directory-scoped
  bootstrap reads. After repair of the running operator profile, the user
  confirmed that **try again** removed the error in the installed x86 Assistant
  on 2026-10-26, but subsequently reported its recurrence with both roots still
  present. A full page reload with **Connect chat** then kept the message absent
  for about a minute according to the user. Real WPF/WebView2 synthetic checks
  also pass across three full page loads. The precise recurrence request was not
  captured; extended lifecycle acceptance remains open. See
  [native chat](NATIVE_CHAT.md#workspace-initialization-follow-up).
- The x86 0.1.3 package is installed after coordinated shell close/UAC approval.
  All 13 files were verified and the old payload was preserved outside the
  extension search path. Extension discovery/package load and a visible tool
  window are observed. Earlier user-reported dock/reopen/local-ST smoke evidence
  belongs to 0.1.1. Core active/dirty evidence below belongs to 0.1.2.
- In the normally launched synthetic host, opening two same-name POUs through
  the IDE command successfully exercises distinct direct-reader identities and
  source content. User confirmation and screenshots show automatic PLC_A/PLC_B
  header changes and `Changes: unsaved changes` after a real unsaved comment.
  The external probe also sees `DocumentSaved = false`, `known-dirty` and the
  changed Automation Interface snapshot in that case.
- Seven additional live direct-reader checks pass: two actual IDE PIDs with the
  same solution/POU, separate saved/unsaved contents, non-ST/no-editor rejection,
  solution close and same-path reopen. The first IDE's user edit remained intact.
  These checks do not prove all in-process display/lifecycle behavior.
- Candidate `0.1.2` implements automatic active-POU following directly through
  the document's TwinCAT ProjectItem, independently of the bounded catalog.
  It checks the native document frame, solution, PLC project and object identity,
  and rejects late reads across lifecycle generations. The native window shows
  compact context/provenance/uncertainty; Refresh/Read/dropdown controls are now
  under Diagnostics.
- Candidate `0.1.3` fixes Connect chat navigating to a stopped service and claiming
  success too early. It can start the protected pinned runtime from a configured
  local profile, sets up a DPAPI-protected UI password in the native window, and
  observes real navigation success/failure and service loss. Real runtime start,
  login, port-conflict refusal and owned shutdown are tested. Native source is
  not attached and a fresh profile has no model/provider enabled.
- Installed x86 0.1.3 first-run password setup and display of the real OpenChamber
  login page are user-confirmed. The subsequent 0.1.5 core chat/provider flow is
  accepted as recorded above. MCP installed acceptance remains open; this is not a complete
  chat/agent MVP acceptance.
- Installed 0.1.5 core chat/provider flow is accepted in `ContextChecks`;
  native-to-MCP transport is implemented in candidate 0.1.8. Local component tests also cover explicit
  composer attachment and session binding.
  Extended lifecycle and
  reliable active/unsaved-editor correlation remain open. No live amd64 host
  is installed for acceptance. All native writes/builds remain unavailable.

The scoped M1.2 implementation and core x86 active/dirty display are verified.
Extended in-process lifecycle, cold-start and large-object responsiveness checks
remain open. Automated window control is unavailable; the user supplied the
visual core evidence. A direct Automation Interface editor-open call crashed a
test host; the later IDE-command route succeeds.
See [active editor implementation and acceptance](ACTIVE_EDITOR.md)
and [Roadmap: M1.2](ROADMAP.md#next-slice-m12-active-editor-following).
For the new connection behavior and first-run setup, see [native chat](NATIVE_CHAT.md).

## Known prototype limitations

- The diagnostic catalog still stops at 200 ST targets. Missing FBs in that
  selector do not indicate missing objects. In `0.1.2`, its completeness warning
  has a separate persistent status and manual reads do not replace active context.
  Automatic following does not enumerate or depend on this catalog.
- Native active-source reads are Automation Interface snapshots. The current custom editor
  did not expose an EnvDTE TextDocument; exact unsaved editor-buffer text is not
  verified. Methods/actions and non-ST objects have no native source attachment;
  candidate 0.1.8 can retain their PLC project for saved-file MCP access.
- COM reads and bounded saved-source correlation currently run on the IDE UI
  thread. Active reads are coalesced at 180 ms with a 1-second fallback poll of
  only the active node. Installed responsiveness/cold-start acceptance is open.
- Cold opening seemed slow. The user clarified that a second click may merely
  have coincided with completion; neither a lost command nor acceptable latency
  has been established. Measure it before changing the opening path.
- Classic x86 shell rejects `/UpdateConfiguration`, even with exit code 0.
  Approved refresh of the existing empty install marker triggered discovery;
  the original menu also required a corrected VSCT parent and merge revision.
- Actual WebView2 rendering, keyboard/focus, native session retention, two-IDE
  isolation and same-path reopen behavior have not been fully accepted.

## Implemented

- Node operator commands `init`, `doctor`, and foreground `start`.
- Exclusive private state initialization, policy integrity checks, isolated
  HOME/XDG paths, restricted inherited environment, explicit source-code
  disclosure consent before provider access, and exact read-tool permissions.
- Loopback-only, password-protected OpenChamber/OpenCode launch with pinned
  version checks, duplicate-start locking, POSIX process-group cleanup and
  Windows Job Object ownership through a native helper.
- A bounded production MCP probe, exercised against both real pinned servers:
  modern documentation protocol and legacy saved-project engineering protocol.
- An installable OpenChamber panel displaying host directory/session context.
  Explicit context attachment, session rebinding and error states; no native
  bridge, file, service or model capability is requested by this panel.
- Portable .NET 8 domain contracts for exact object/baseline-bound proposals,
  operator approval, expiry, one-use serialized apply, pre-write backups,
  readback, partial/unknown outcomes and separately approved rollback.
- Authenticated, bounded, current-user named-pipe diagnostics. Only
  `get-context`, `get-status`, and `read-target` are exposed. The executable
  reports native engineering **unavailable**; domain writes are not on the wire.
- A read-only Windows prototype: secure native JSON leaf reads, private state
  DACLs, environment inventory, PID-selected ROT probe, shared DTE/Automation
  Interface reader, and separate SDK 15/x86 and SDK 17/amd64 VSIX builds with
  WPF/WebView2. See [native prototype](NATIVE_PROTOTYPE.md) for limits and evidence.
- Active-document-first local ST reads, selection/RDT/document/solution event
  subscriptions, generation-guarded publication and cleanup, plus a compact native
  context view with a separate local preview and optional manual diagnostics.

## Evidence and limits

`npm run check` exercises Node contracts and the actual built panel in Chromium
through the real SDK postMessage boundary and a labelled test host. This is not
installation acceptance in the real OpenChamber UI or WebView2.

The .NET regression runner exercises production domain code, private files and
real local named pipes. Its in-memory engineering adapter is synthetic and
exists only in tests. No COM, Automation Interface or compiler result is faked.

The upstream integration suite uses real installed OpenChamber, OpenCode and
MCP processes. Project and corpus fixtures are synthetic; a successful fixture
call does not establish Beckhoff documentation coverage, a live IDE binding,
model-context acceptance or machine safety. OpenCode `2.0.23` registers MCP
plugins lazily: listing agents warms the location before polling `/api/mcp`.
The integration test uses that read-only operation, not a model request, and
asserts discovery of both configured servers. The exact commands are in
[installation](INSTALLATION.md). Native MVP acceptance boxes remain open.

## CI boundary

`Portable checks` runs the root audit, Node tests, production-panel browser
contracts and the portable .NET runner on Linux. A separate Windows job builds
the JSON/Job Object helper and exercises operator/process-tree regressions plus
the real pinned runtime's authenticated bootstrap. Shared dirty-evidence tests
run on both. CI does not install TwinCAT, build/load the vendor-dependent VSIXs,
clone the MCP repositories, or validate unsaved editors/model answers. A
green lifecycle job is not native acceptance. See
[security audit](SECURITY_AUDIT.md) for release blockers.

## Historical prototype gaps / external acceptance required

- Complete x86 lifecycle/focus/resize/cold-start acceptance beyond the confirmed
  smoke test; actual installation and all native acceptance in TcXaeShell64.
- Extended installed lifecycle/focus/responsiveness acceptance of the active-editor
  context and compact host UI beyond the observed x86 core flow. Native WebView2
  first-run/login-page and basic project-bound provider conversation are accepted
  in the tested x86 flow. Wider lifecycle/provider combinations and MCP acceptance
  remain open.
- General unsaved-editor/source/RDT correlation and revision acceptance. The
  synthetic x86 test detected the unsaved comment as `known-dirty`; exact editor
  buffer semantics beyond that observed case remain unverified.
- Live monorepo engineering adapter, operator review integration, live apply or
  rollback, and project-bound compiler diagnostics.
- A supplied Beckhoff corpus or a real provider conversation using both MCPs.
- Native-to-MCP context/session transport. The existing pipe executable and `doctor` remain
  unconnected to the IDE reader and deliberately report native unavailability.
- Full extension install/reload and chat persistence acceptance in OpenChamber.
- Production storage retention, installer/update delivery, signing and release.

Continue with [Windows acceptance](WINDOWS_ACCEPTANCE.md); do not enable writes
because the portable tests pass. No deployment, online change, forcing, PLC
start/stop or runtime write is exposed by this foundation.
## 2026-11-05 local panel and navigation candidate

The embedded session information panel now starts hidden and has a dedicated
right-rail toggle. Its own profile preference survives a service/page restart.
The native project chat bar now supports explicit pinning, including persistent
project preferences and narrow-window focus handling. See
[the runtime behavior](RUNTIME_INTEGRATION.md#optional-session-information-and-pinned-chat-navigation-2026-11-05).

Local verification: X86 and Amd64 hosts build; 132 native policy/context/chat
checks, 99 WPF sidebar checks, 91 actual Host/WebView/runtime navigation checks,
26 adapter checks, 14 upstream settings-registry tests and 12 visibility-hook tests pass. The full UI
TypeScript check and source UI build pass. Existing VSTHRD010 warnings in
KnowledgeIntegration and DiagnosticsIntegration remain. WPF and WebView captures
were inspected for the pinned sidebar and the wide/narrow session panel.
Fixtures use private state and synthetic projects, with no model or PLC action.
This candidate is not pushed or installed and has no live IDE acceptance yet.

The [cold solution-load investigation](SOLUTION_STARTUP_INVESTIGATION.md) remains
open. The captured main thread waited in TwinCAT/Visual Studio toolbox
initialization while restoring a PLC editor. The operator's successful restart
skipped document restoration; this does not establish or exclude an indirect
Assistant effect.
