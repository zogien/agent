# Installation, per-install state, and bundled governance kernels

> This document records the upstream Metacodes CLI installer and its release
> layout. See the [AgentCore SDK guide](../sdk/README.md) for this fork's archives
> and host integration.

The original CLI implemented the design below.

## 1. Principles

1. **Multi-platform and complete by default.** Every supported platform
   (release targets: `x86_64-linux-gnu`, `aarch64-linux-gnu`, `aarch64-macos`,
   `x86_64-macos`, `x86_64-windows-gnu`)
   installs with the TUI, the complete TinyKG (`tinykg` + `tinykgd`), and both
   Lean governance kernels. No user-side Lean toolchain is required.
2. **The core is an SDK; the TUI is a thin shell.** `metacodes-core`
   (`src/lib.zig`) and the AgentCore binary bundle never decide *where* state
   lives. The host (the CLI/TUI `main`, or an embedding application) resolves
   the state root and passes it in, exactly as AgentCore already receives
   `workspace_home`.
3. **Installs coexist and are isolated.** One machine may carry several
   installs, each with its own store, credentials, sessions and Lean rules. A
   default never couples two installs; a broken install configuration fails
   closed instead of falling back to another install's state.

## 2. Install layout

```
<prefix>/
├── bin/metacodes[.exe], bin/rg[.exe]
├── libexec/metacodes/
│   ├── metacodes-formal-kernel[.exe]   + .provenance.json + .build-receipt.json
│   └── metacodes-project-kernel[.exe]  + .provenance.json
├── vendor/tinykg/tinykg[.exe], tinykgd[.exe]  + .provenance.json each
├── sdk/agentcore/                      the AgentCore bundle as built by
│                                       `agentcore:bundle` (include/metask/agentcore.h,
│                                       lib/, bindings/zig, bindings/rust, manifest)
├── share/licenses/, share/doc/
├── etc/metacodes/install.json          written by the installer only
└── state/                              default state root, created by the installer
```

The release archive is this tree without `etc/` and `state/`. Kernel digests
are pinned into `bin/metacodes` at build time (`-Dformal-kernel-sha256`,
`-Dproject-kernel-sha256`), so `doctor --strict` proves every runtime asset
beside the executable is the one this build was made with.

## 3. State root

Resolution policy (host layer only, `packages/base/src/util/state_root.zig`, pure
`resolveFrom`), first match wins:

1. `--state-dir <dir>` (argv[1] to also cover subcommands);
2. `METACODES_HOME`;
3. `<prefix>/etc/metacodes/install.json` beside the physical executable:
   `{"schema_version":"metacodes-install-v1","version":"…","state_root":"state"}`,
   a relative root being relative to `<prefix>` so the whole install can move
   (an optional `update_source` member says where `metacodes update` looks);
4. `$HOME/.metacodes` (development builds; installs predating this design).

A present but invalid `install.json`, or a relative override, stops the CLI
(`doctor` still runs and reports it). A root that cannot be created (a
read-only or missing home) only warns: each subsystem degrades as it did
without `$HOME`. The resolved root carries no trailing separator.

The record names one root for everyone who runs that install. A system-wide
install (`--prefix /opt/metacodes` by root) therefore needs `--state-dir` (or
each user's `METACODES_HOME`): its default `<prefix>/state` is created 0700
for the installing user. A process teammate receives the lead's root as its
leading `--state-dir`.

Everything that used to live under `~/.metacodes` lives under the root with
the same relative names (`config.json`, `auth.json`, `oauth/`, `kg/`,
`projects/`, `teams/`, `plans/`, `worktrees/`, `history`, `pastes/`,
`models.toml`, `context_caps.json`, `ledger/`, `agents/`, `CLAUDE.md`,
`AGENTS.md`, `skills/`, `research/`), and the REPL's `/v1/models` copies live in
`cache/models/`. Project-scoped `<project>/.metacodes/` and
the user's `~/.claude/` are unchanged. The more specific overrides
(`METACODES_CONFIG_FILE`, `METACODES_AUTH_FILE`, `METACODES_KG_STORE`, …) still
win over the root.

Core receives the root explicitly: the CLI resolves it once and hands it to
`App`; `App` passes it to `ToolContext.state_root`, the swarm context, the KG
client and every subsystem constructor. No `src/lib.zig` module reads the
process-global resolution.

## 4. Installer

`bin/metacodes install --prefix <dir> [--state-dir <dir>] [--sdk <bundle>]
[--link <dir> [--link-name <name>]] [--upgrade] [--allow-downgrade] [--force]
[--release-base <url> | --checkout <dir>]` (apps/cli/src/app/install.zig),
run from an extracted release unit or one staged from source (`release:verify`):

1. refuses a prefix that holds anything but this product's install unless
   `--force`, and another version of it unless `--upgrade` (or `--force`);
   `--upgrade` never replaces a newer version with an older one (semantic
   version order, pre-releases before their release, build metadata ignored)
   unless `--allow-downgrade` (or `--force`), so the installer's "latest
   release" path cannot move an install backwards when GitHub's Latest label
   points at an older version. The unit being installed makes this check.
   Releases up to 0.5.0 predate it (their `install --help` does not name
   `--allow-downgrade`, which they reject as unknown); for those,
   `scripts/install.sh` and `scripts/install.ps1` compare the unit's
   `manifest.json` version with the prefix's install record themselves, in
   the same order (one table, `version_order_cases`, holds all three
   implementations), and pass `--allow-downgrade` only to a unit that knows it;
   refuses a bad `--sdk` bundle and a taken launcher name (step 5) before it
   writes anything; writes only under `<prefix>`, the state root and the
   `--link` directory;
2. writes the chosen state root into `etc/metacodes/install.json` and creates
   the state root (0700), first, so a copy that fails half way can be
   retried without `--force`. A reinstall or upgrade keeps the existing root
   by default. The update source is recorded only for a development unit:
   `--checkout` (the checkout that built it) records the checkout, and a stable
   unit installed over a checkout clears it. `--release-base` is checked and not
   recorded, since every install updates from CloudBase;
3. copies every file the unit's `manifest.json` lists and re-hashes it at the
   destination (a damaged unit fails on the first mismatch); when it replaces
   another version, removes the files the old manifest listed and the new one
   does not. The state root is never touched;
4. with `--sdk`, replaces `<prefix>/sdk/agentcore/` with the AgentCore bundle,
   each file verified against that bundle's manifest;
5. with `--link`, writes a launcher script (POSIX `sh`, Windows `.cmd`) that
   `exec`s the installed executable. The name must be free or hold this
   install's own launcher (in any form `metacodes install` wrote); a symlink
   is never written through, and anything else needs `--force`. A name held
   by another metacodes install is refused with that install's prefix and
   version, so the user can update it, pick another `--link-name`, or force.
   The POSIX script first exports its own path as `METACODES_LAUNCHER`: the
   executable starts as `<prefix>/bin/metacodes` whatever the launcher is
   called, so this is how its hints name the command the user ran
   (`metacodes-dev login`, #482). Every process a session starts inherits
   the variable, so the executable believes it only when the file it names
   is a launcher that execs it;
6. runs the installed `bin/metacodes doctor --strict` in an empty environment
   (POSIX) and requires every runtime asset adjacent and the state root to come
   from the install record.

Before it writes anything the installer stops this install's TinyKG service
(`update.stopServices`, as `metacodes update` does): on Windows `tinykgd.exe`
keeps running after the last window closes (#1241) and would hold its file.
A file the installer still cannot replace ends the install with
`ReplaceRefused` and a plain hint instead of a bare `AccessDenied`: on
Windows that is a metacodes session still running from the install, or a
service that would not stop, and the hint asks to close every metacodes
window and run the installer again.

What it prints depends on who installs. A release install (no `--checkout`
in its record) is for everyday users: it prints `metacodes <version> is
installed.` and `run: <command>`, and nothing else on success; a failed
self-check writes the doctor's report to `metacodes-install-<pid>.log` in the
temporary directory and names that file. An install from a checkout is for
developers and keeps every detail: files verified, state root, `.env`
template, update source, launcher, SDK and `doctor: ok`, and a failing
doctor's whole report in the terminal. `--verbose` prints the details for a
release install too, and the doctor's whole report either way. The line that
says whether an upgrade moved the earlier settings, sign-in and sessions into
the shared state root, or kept them where they were (below), is printed in
every mode, and only when there was something to move.

`scripts/install.sh` (macOS/Linux; default prefix `~/.local/opt/metacodes`,
launcher in `~/.local/bin`) and `scripts/install.ps1` (Windows; default prefix
`%LOCALAPPDATA%\Programs\metacodes`, `<prefix>\bin` added to the user PATH
unless `-NoPath`) obtain a unit, check its digests, unpack it, and call
steps 1–6 with `--upgrade`, so the install logic exists once, in Zig.
For release installs at the default prefix, both scripts pass
`--shared-state` when the release unit supports it and no state directory
was specified. On macOS/Linux this also requires the standard launcher name.
The installer gives an explicit `--state-dir` first priority, followed by
a recorded absolute root or a custom relative root. With `--shared-state`,
a fresh install or an upgrade from the relative root `state` uses the
home directory's `.metacodes` instead. Other fresh installs use
`<prefix>/state`. The original state stays available with a leading
`--state-dir` on CLI invocations. Rerun the installer script to switch an
existing standard install to this default. `metacodes update` uses the
recorded root. CI runs both scripts on the verified release unit, and
release.yml on the archives it publishes. For an isolated install with no
local config or stored credentials, `install.sh` suggests how to reuse an
existing authenticated home state directory.

`install.sh` obtains the unit one of three ways:

- **a published release** (no argument; `curl -fsSL
  https://raw.githubusercontent.com/metask-ai/metacodes/main/scripts/install.sh | sh`):
  the latest tag (the `/releases/latest` redirect, no API call) or
  `--version`, the host's archive (`aarch64-macos`, `x86_64-linux-gnu`) and the
  matching AgentCore SDK archive, each checked against the release's
  `metacodes-<tag>-SHA256SUMS`. `--release-base` names a mirror with the same
  `download/<tag>/<asset>` layout. A unit whose manifest is not schema 2 (a
  release before the installer) is refused rather than executed: its
  executable would read `install` as a prompt;
- **a checkout** (`--dev`, or `--source <dir>` when piped): kernels,
  `kernel_pins.py`, `agentcore:archive`, the Rust interface and
  `release:verify`, ReleaseSafe as release.yml builds them, into
  `<checkout>/zig-out/dev-unit`. The Rust interface is built when `cargo` is
  on `PATH`: `apps/cli/tui-rs/scripts/release-build.sh` for the host's
  release target, against the AgentCore bundle just staged, into
  `<checkout>/zig-out/dev-unit-tui`, and `release:verify` takes it with
  `-Dtui-bin` and `-Dtui-notices`, so the unit carries `bin/metacodes-tui`
  as a published one does. Without `cargo` the script says in one line that
  this install comes without the Rust interface and uses the built-in one,
  and installs the rest. A Rust build that fails does the same: one line
  names the build log, the failed build's output stays in that log, the
  rest of the unit is installed and the exit code is 0. Rerunning
  `install.sh --dev` once the build works adds the interface; `metacodes
  update` does not rebuild a checkout. The script removes the
  `dev-unit` and `dev-unit.log` of an earlier build and builds into
  `<checkout>/zig-out`, so before it deletes or builds anything it checks
  that directory, creating it when it is absent: it must be a plain
  directory of the checkout, not a symlink and not a file, whose physical
  path is the checkout's `zig-out`. Otherwise `--dev` refuses with one line
  that names the path and says to make it a plain directory or remove it,
  exits 1, and has deleted and written nothing, there or where a symlink
  points. The script also clears the bundle an earlier build staged under
  `zig-out/dev-unit-tui`, so it builds the interface only when that path
  is a plain directory of the checkout too; when it is a symlink or a file
  the script deletes and writes nothing there, says so in one line and
  installs without the interface, and an SDK it still has to build is
  staged in the run's temporary directory. Every other step that fails
  stops the install. The build prints one line a step and writes its
  output to `<checkout>/zig-out/dev-unit.log`; such a step prints the last 40 lines
  of that log and its path, and `install.sh` exits with the step's exit code.
  `--verbose` sends the whole build output to the terminal instead, and
  passes `--verbose` on to a unit whose `install --help` names it
  (`install.ps1 -Verbose` does the same on Windows). For a published
  release, `install.sh` prints only `downloading metacodes <version>...`
  and, when stderr is a terminal, curl's progress bar (`wget
  --show-progress` where wget has it) for the release and SDK archives, not
  for `SHA256SUMS`; the target and release base, a missing SDK, the note about a separate
  state root and other launchers on PATH need `--verbose`. `install.ps1`
  prints only that a new terminal is needed when it added the install to the
  user PATH. The install is
  named after the checkout: the main checkout is `metacodes-dev`, a linked
  git worktree `metacodes-dev-<worktree directory>`, so testing a worktree
  never replaces the main checkout's install. Its default prefix follows the
  checkout (`~/.local/opt/metacodes-dev[-<worktree>]`) whatever the launcher
  is called, so a rerun finds it again; a release's is
  `~/.local/opt/<launcher name>`. Without `--link-name`, a rerun or
  `--uninstall` uses the name of the launcher that already execs the install;
- **an archive or unit directory** named on the command line.

A released install and development installs therefore coexist by default,
with separate prefixes, launchers and state roots. An install is a copy of the
unit, each file replaced atomically, so rebuilding, switching branches or
removing a worktree never disturbs a running install. An upgrade lets a
session that is still running the old executable keep running, but not keep
working fully: the Lean kernels are re-hashed against the old executable's
pins on every use, so its next formal check fails closed until it restarts. `install.sh` records where it
got the unit — `--release-base <the base it downloaded from>`, or with `--dev`
`--checkout <checkout>` — for a unit whose installer knows the options, and
`metacodes update` then brings the install up to date from there.

`install.sh --uninstall` (with the same `--dev`/`--prefix`/`--link-name`
selection) removes an install: only a prefix holding this product's install
record, never while a process runs from it, together with its launcher when
that launcher is this install's own. A state root inside the prefix goes with
it when it is still the active state root. An outside root such as
`~/.metacodes` is kept. With an outside root, uninstall refuses to remove the
prefix while its old `state` directory still has files. Move the old state
outside the prefix before uninstalling.

## 5. Kernels in release builds

Each release job installs the pinned elan (`scripts/ci/install-elan.sh`, under
Git Bash on Windows), builds both kernels natively with their scripts (axiom
audit, native smoke, `check_kernel_self_contained.py`, provenance), and builds
the executable with the kernel digests pinned (`scripts/kernel_pins.py`). The
kernels link the Lean runtime, GMP and libuv statically; their licence texts
ship under `share/licenses/` (vendor/lean-runtime/). Every unit is built on a
hosted runner of its own architecture, because the kernels, `release:verify`
and the AgentCore gate all run what they build: aarch64-linux on the arm64
Linux runner, x86_64-macos on the Intel macOS runner (#307). The executable is
built for an explicit target, not the runner's own: the baseline CPU and the
oldest glibc or macOS the platform supports (`doc/RELEASE_RUNNER.md`, "CLI
target"). Built for the runner, the 0.8.0 units needed GLIBC_2.36 and AVX2 on
x86_64 Linux, AVX-512 on Windows and macOS 26.6 on aarch64 macOS. The kernels
were never affected: Lean builds them for the baseline CPU, and they need
GLIBC_2.14 at most. `release/LAYOUT.md`,
`release/manifest.schema.json` and `scripts/verify_install_prefix.py` list the
kernels and `tinykgd` as required runtime assets.

## 6. Tests

`zig build test` builds both kernels from the checkout (`kernels:stage`,
`-Dlean-kernels=auto|on|off`) into the build's own prefix and hands them to
kernel-gated tests through `METACODES_TEST_<KIND>_KERNEL_PATH`; the digest
comes from the provenance sidecar (`packages/guard/src/formal/test_kernel.zig`). CI runs with
`-Dlean-kernels=on` wherever elan is provisioned, so the gate cannot silently
degrade to skips.
