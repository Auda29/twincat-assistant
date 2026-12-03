# Building application inputs

New inputs include the reviewed [Knowledge validation overlay](BETA_HARDENING_20261110.md).
The pinned wheel remains the base input; original/patched module hashes, original
source and a corrected RECORD identify the modified distribution explicitly.
Existing input directories are not patched in place. Build a fresh output root;
the application builder rejects old unpatched Knowledge inputs.

`Build-ApplicationInputs.ps1` prepares the four input directories used by
`Build-ApplicationPackage.ps1`. It does not change the developer source checkout,
operator configuration, existing Python environments, TwinCAT or PLC projects.
Run on Windows x64 with Node 22+, npm, Git, `uv`, and the pinned .NET SDK for the
Engineering provider and WebView2 verification. Downloads and all build work
are isolated under the selected output root; production has no npm, uv or SDK
requirement. The default output is `artifacts/application-inputs`; each output
name must be absent. Use a fresh `-OutputRoot` for a separate run.

```powershell
.\scripts\Build-ApplicationInputs.ps1 -Component Engineering `
  -EngineeringCheckout 'C:\absolute\pinned\engineering'
.\scripts\Build-ApplicationInputs.ps1 -Component Licenses
.\scripts\Build-ApplicationInputs.ps1 -Component KnowledgeProbe `
  -KnowledgeArtifacts 'C:\absolute\release\packages'
.\scripts\Build-ApplicationInputs.ps1 -Component Knowledge `
  -KnowledgeArtifacts 'C:\absolute\release\packages'
```

`All` checks the pinned Knowledge assets before building any component.
It refuses already existing component outputs. If a later build fails, completed
components can be retained while the missing component is retried individually.

The Engineering input requires a detached checkout of `engineering-v0.7.0`.
The checked-out HEAD must match the revision in `upstream/engineering-lock.json`.
For a release pin, the script verifies the published runtime/source archives,
receipt and all four profile catalogs (Analysis 6, Build 11, Editor 16 and Debug 20) against the lock, then uses the published
runtime bytes. Semantic references and call hierarchy are tools on the static
saved-file server. The four native broker catalog counts remain 6, 11, 16 and 20.
Every ZIP entry is validated before extraction, including path, file-type,
duplicate and size checks. Production dependencies and compiled MCP/core files
come from that runtime; the unrelated Pi agent is not included. No
untracked local config, sample project or credentials are copied. It moves the
output inside its temporary build root and calls `plc_read_pou` against a new
synthetic saved-file project. Only after this succeeds does it create and verify
the schema-1 manifest. The output version is the pinned revision. The test does
not access an IDE, ADS, PLC or model. The builder also compiles the upstream
net472 native provider from a clean released source clone, verifies its source
tree against the published receipt and records revision, assembly version and SHA-256
under `native/host/receipt.json`. The application builder verifies the receipt
and assembly identity before copying the module into `host/x86`.

Knowledge uses the hashes in `upstream/knowledge-lock.json` for its artifacts,
the official Python 3.12.10 x64 embeddable ZIP and locked wheel-only
requirements installed by `uv --require-hashes`. The Python ZIP SHA-256 is
`4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3`,
recorded from the official release's Sigstore bundle digest. This pins the
archive bytes; this builder does not independently verify the Sigstore signature.
The embedded interpreter, Python license, wheel metadata and dependency licenses
are retained. The builder launches `python/python.exe -I -B -m twincat_knowledge`
directly from the relocated input. `-B` prevents bytecode caches from modifying
the manifest-protected files. It checks the CLI version, lists the MCP catalog
and calls `tc_get_corpus_status` with empty synthetic state, then verifies the
full manifest again. Windows UCRT and the host's .NET Framework are prerequisites.

Knowledge `v0.1.3` is published under the MIT License at commit
`8c494a8d73f695cc751c8d1a5146ed55c696b2a1`. The builder verifies the license at
`site-packages/twincat_knowledge-0.1.3.dist-info/licenses/LICENSE` against the
locked SHA-256 and copies it to the input's root `LICENSE`. The lock also pins the
wheel, runtime requirements, nine-tool schema and source receipt by SHA-256.
The wheel's `provenance.py` matches the reviewed LF hash. The overlay checks the
original and patched bytes and updates the version-specific wheel `RECORD`.
The historical permission records under `upstream/permissions` describe older
inputs. Public builds refuse development-only pins.

`KnowledgeProbe` runs the same checks in a temporary directory and discards the
result. Neither component includes a documentation corpus.

The complete release pipeline accepts a separate fresh `-BuildDirectory`:

```powershell
.\scripts\Build-Release.ps1 -DotNetRoot C:\path\to\dotnet8 -BuildDirectory C:\path\to\fresh\build
```

It obtains only the exact locked release assets, builds a clean Engineering
source clone, checks the application and installer, and records completed steps
in `BUILD_PROVENANCE.json`. Existing input or installer outputs are never
overwritten. Local execution is labeled `local-windows-source-build`.

The Licenses component downloads the exact running Node version's official
Windows x64 ZIP, checks its SHA-256 against the official HTTPS `SHASUMS256.txt`,
and verifies the archived `node.exe` is byte-identical to the builder's binary
before extracting `LICENSE`. It does not verify the detached Node checksum
signature, so this establishes consistency with the HTTPS source, not a
standalone signature chain. WebView2 license and notice come from the restored
`1.0.4258.31` NuGet archive: its restore metadata must match the host lock, the
archive SHA-512 must match the local NuGet checksum, and `dotnet nuget verify`
must accept its signature. The exact files are extracted from that archive.

The artifacts under `artifacts/application-inputs` are ignored build outputs;
`application-manifest.json` provides file integrity and records x64, not a
publisher signature. `build-provenance.json` records the upstream pins and input
hashes. Build tools or generated binaries may vary bytewise; verify the produced
manifests rather than assuming byte-for-byte reproducibility across tool versions.
The current installer accepts x64 or arm64 backends; this input builder supports
only x64 until separate Python archives and dependencies are pinned and tested.

Run `node --test tests/application-inputs.test.mjs` to check that the input builder
rejects an invalid release wheel before creating any component outputs. The
Engineering and Knowledge component probes use synthetic data only. The
final full application package, installer, live TwinCAT host and actual provider
or documentation corpus need separate acceptance. In particular, installer
rollback is not end-to-end acceptance of managed prompt-policy compatibility.

With the native helper built and the Beta 6–14 release commits available, run
`node --test tests/integration/knowledge-rollback.test.mjs` to verify global
and project policy migration in both directions using synthetic installations.
