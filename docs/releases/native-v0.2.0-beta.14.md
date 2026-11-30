# TwinCAT Assistant 0.2.0 Beta 14

## Semantic cross-references and call hierarchy

Analysis, Editor and Debug can use two new read-only tools on the static
`engineering` server. `engineering_plc_find_references` finds declarations
and usages in saved PLC source. `engineering_plc_get_call_hierarchy` returns one
hop of callers or callees for a POU or member. Results include section-relative
line and column positions, with separate Property Get and Set bodies.

- `coverage.status` is `complete_for_supported_subset` or `partial`.
  `coverage.nonStObjects` identifies skipped graphical FBD, LD, CFC and SFC
  bodies. Their ST declarations can still be indexed. A partial result leaves
  open the possibility of more references.
- `exact_semantic` confirms a static binding in the indexed files.
  `qualified_match` records a qualified-name match. `ambiguous` and
  `unresolved` remain uncertain. A `dynamic_dispatch` note says the runtime
  implementation is unresolved even when the interface method binds exactly.
- Saved `.TcTTO` calls can appear as `task_entry` edges. The reference tool can
  report `io_mapping` usages from the owning TwinCAT project. Tasks and I/O
  links can also be inspected directly.
- HMAC-SHA-256 authenticates pagination cursors and binds them to the saved
  snapshot and query. A saved edit can invalidate a cursor.

On this Windows workstation, the published runtime returned the first page of
callers for synthetic saved projects in the times below. Measurements include
one MCP request and response per query, with the server already connected. Each
project had two target programs and one call site per remaining POU.

| Saved POUs | First query (cold index) | Repeat query | Query after one saved edit |
| ---: | ---: | ---: | ---: |
| 200 | 517.8 ms | 352.5 ms | 272.2 ms |
| 1,000 | 1,741.8 ms | 766.7 ms | 625.5 ms |

## Profile stability in TwinCAT XAE

Transient Visual Studio and TwinCAT Running Document Table (RDT) attribute and
frame events, such as updates when entering or leaving online mode, preserve
the active Analysis, Editor or Debug profile for the same bound project.
Approvals and live-buffer callbacks stay closed during revalidation. The
native host resumes them only after the WebView acknowledges the active
profile permissions. A real project switch or closure still revokes access
immediately.

## Installation and pinned inputs

Application `0.2.0-beta.14` uses native version `0.2.0.20`. The supported
installation target is TcXaeShell 15 x86 with TwinCAT 3.1.4024.78 on Windows x64.
Update a managed installation in its existing directory after closing the IDE.
Managed Beta 6–13 global and project policies migrate in place and preserve
chat history. See [installation](../INSTALLATION.md) and
[profiles](../EDITOR_PROFILE.md).

Engineering MCP `0.7.0` is pinned at
`45f52011c48ab571b5c527fb22df4d6273c701c7`, with native source tree SHA-256
`fc4b6231ee4209ddcb5788d45607efd47160ef7dcc3ee8b5069213881e6ec277`.
The four native broker catalogs contain 6 Analysis, 11 Build, 16 Editor and
20 Debug tools. The two semantic tools belong to the static server. The
published receipt, archives and catalogs are pinned in the
[Engineering lock](../../upstream/engineering-lock.json).

## Local verification

- All 240 Node tests passed, including Beta 6–13 policy migration and
  profile journal recovery.
- Both x86 and amd64 Release host DLLs built with .NET SDK 8.0.425 selected.
  The .NET 8 suite passed 1,547 native policy, context and chat regressions.
- The seven Engineering release assets matched their SHA-256 pins. Packaged
  Analysis, Build, Editor and Debug passed catalog and bound-operation
  checks on synthetic pipes. Both semantic tools were listed and exercised
  over the static `engineering` server with saved fixtures.
- The standalone native startup fixture passed 169 WPF/WebView2 checks and
  three backend checks. Dialog placement passed 102 checks per architecture,
  x86 and x64, across two displays.

Verification used synthetic projects and standalone fixtures. Full workflow
acceptance in the installed TwinCAT host remains open.
