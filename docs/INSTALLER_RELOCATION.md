# Managed configuration across installed versions

Installed applications use `versions/<version>/application` beneath the same
installer-owned root. On a version change, the global profile and project
configuration may still contain the previous package's absolute Node,
Knowledge client and MCP paths. The current runtime verifies the installer root
marker and current selection and accepts only exact sibling layouts with fixed
packaged entrypoints. It never launches code from the previous package.

- For an in-place upgrade with a retained sibling, the runtime verifies both
  package manifests and runtime markers and checks that the version directories
  are real directories without symlinks or redirection.
- After a clean uninstall and reinstall into the same installer-owned root, the
  runtime verifies the current installation and package strictly. It reconstructs
  the exact historical policy for the recorded managed sibling paths and requires
  a byte-for-byte match in the serialized policy comparison. The profile's
  referenced user-owned configuration files must still exist. The absent old
  directory cannot itself be verified against a manifest.

An inventory checks file integrity. Publisher identity requires independent
verification.

The existing profile consent lock and project lock/journal serialize the
respective updates. The prior configuration must exactly match a current or
explicitly enumerated earlier Analysis prompt, the fixed read-only permissions,
and the corresponding settings. Unknown prompts, policy changes, foreign
paths, corrupted packages and unrelated installations remain refused. The
project's original workspace and receipt are retained; no chats, credentials,
provider consent or project binding are copied into a new profile. MCP paths
are reselected from the active package using the existing native MCP setup or
the locked global profile update. CLI-style startup without an MCP setup
callback also rebases validated old executable paths before rewriting the
configuration. Direct Knowledge commands without a Node broker follow the
same bounded package identity checks.

Ordinary rollback requires that both installed versions contain this relocation support
and recognize the precise prompts they encounter. An older binary cannot be
made to understand a newer prompt or this migration after it has been shipped;
those incompatible rollbacks must fail closed rather than accept unreviewed
policy. This migration requires an installer-owned selector, which earlier
unpackaged prototypes lack.

The global profile now writes a bounded, validated before/after journal before
changing either file. Inspection completes an interrupted recorded update only
when both live files still match recorded endpoints and both recorded pairs
pass the managed policy and package checks. Foreign changes remain refused.
A killed writer can leave model-consent.lock: establish that every profile writer
has exited before manually removing that one lock, then restart to recover.
Never delete the journal or rewrite policy by hand. The project update has its existing validated journal. Process start,
installation state updates and profile migration do not form a single
cross-process transaction, and package manifest verification does not protect
against replacement by someone who can rewrite the package and its manifest.

`tests/integration/application-package.test.mjs` constructs two separate
synthetic packages, starts the protected launcher for version 1, version 2 and
rollback to version 1, and opens the same synthetic project each time. It also
checks older prompts, modified permissions, unknown prompts, changed package
files and chat/login/binding sentinels. `tests/managed-relocation.test.mjs`
checks the bounded path and installer selection rules independently. These tests
make no provider calls, perform no PLC actions and do not establish live IDE
acceptance.


The explicit [C1 to known C0 bridge](POLICY_ROLLBACK.md) generates the exact
older policy before switching files, using current verified code and target
source hashes. It does not claim the old binary learned the new prompt.
