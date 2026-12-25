# Forge safety contract

This is implementation guidance for [approved spec 0001](../specs/0001-safety-and-test-hardening.md), not a change
to its frozen acceptance contract. `scripts/safety-ledger.ts` is the executable ledger: every BR has an owning layer,
an example, a counterexample, acceptance IDs and existing test paths. `bun run check:contracts` validates it.

## Rules and migration

| Rule  | Safe example                                                    | Unsafe counterexample                                                                    | Layer and evidence                                            |
| ----- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| BR-01 | Collect every source outcome, abort on any failure              | Treat an unreadable source as empty and delete its files                                 | Application; sync safety tests                                |
| BR-02 | Retain disabled/removed/unknown/ambiguous ownership             | Guess a global owner using a project-only prefix                                         | Domain/application; safety and native platform tests          |
| BR-03 | Delete eligible tracked stale outputs only                      | Discover an untracked sibling or backup as a cleanup candidate                           | Application; planning and CLI snapshots                       |
| BR-04 | Persist installed bytes or explicitly unknown legacy baselines  | Record desired-but-skipped bytes as installed                                            | Domain; state upgrade, reconciliation and properties          |
| BR-05 | Validate a preview without changing protected bytes or reports  | Advance timestamps or write latest reports during preview                                | Application; outcome and CLI contracts                        |
| BR-06 | Restore targets and metadata or identify exact untrusted paths  | Say rollback complete after restoration failed, or infer backup provenance from `.bak`   | Infrastructure; every transaction write/chmod/rename position |
| BR-07 | Permit the selected symlink root, reject links beneath it       | Follow a target/backup/metadata symlink outside the boundary                             | Infrastructure; confinement and external sentinels            |
| BR-08 | Repeat preserves target/backup bytes; silent preserves outcomes | Hide an incomplete recovery emergency or reverse a committed exit after a report failure | Application; outcome tests                                    |
| BR-09 | Drain bounded streams, own deadlines and descendants            | Reuse old prompt bytes or leave an orphan after leader exit                              | Harness; pipe, PTY and lifecycle contracts                    |
| BR-10 | Disposable homes, isolated Git and fake schedulers              | Use operator credentials, live sources or invented readiness                             | Harness; isolation, lane and checker tests                    |
| BR-11 | Own settings keys and array entries by identity, never the file | Rewrite a shared settings file, match array entries by index, delete a user sibling key  | Infrastructure; keyed-merge, sync planning and state tests    |
| BR-12 | Run a harness CLI only after a committed user-scope opt-in run  | Run `droid` in a dry run, after an abort or rollback, or on a key the user changed       | Application; activation runner and fake-`droid` sync tests    |
| BR-13 | Run `codex` only after a committed user-scope run that delivers to Codex or tears down an earlier delivery | Run `codex` in a dry run, after an abort or rollback, or with Codex disabled | Application; Codex activation step and fake-`codex` sync tests |
| BR-14 | Change `$CODEX_HOME` only through the `codex` CLI | Write, merge or delete a file under `$CODEX_HOME` from forge | Application; `CODEX_HOME` snapshot in every fake-`codex` run |

### Keyed merges and state v3 (spec 0003 §6)

BR-11 amends this contract with new rows instead of re-scoping BR-02..06. Its acceptance IDs carry the spec prefix
(`0003-AC-11`) so they never alias spec 0001's `AC-11`.

- **Key-level ownership.** In a shared JSON/JSONC settings file forge owns object members and array entries, never
  the file. Edits are targeted `jsonc-parser` edits: comments, formatting and every key forge does not own keep their
  bytes. Array entries are matched by their declared identity (a field such as `plugins[name=foo]`, or the string
  itself), replaced whole, appended when new, and never matched by index. Duplicate or missing identities in an owned
  array, and an unparseable file, block the plan with a named error.
- **Drift.** An owned key whose value no longer matches its recorded hash, or a user value at a forge-owned key,
  blocks the whole plan. `forge sync --force` overwrites drifted forge-owned files and keys; its only other effect is
  letting sync enable a plugin another marketplace already enables (`docs/plugins.md`). It wins over
  `local_conflict_strategy` for the run, the plan lists every override, and `backup: true` keeps a `.bak` of a file
  whose keys it overrode. `--dry-run` lists the same overrides without writing.
- **Cleanup removes owned keys only.** Keys forge no longer declares are removed regardless of `keep_local`; the
  shared file stays. `forge uninstall` removes owned keys and keeps keys changed outside forge, with a warning.
- **State persistence.** State v3 entries for keyed files carry `ownedKeys` (key path → sha256 of the canonical
  merged value); entries without it own the whole file. v2 and legacy state read as v3 in memory with no owned keys
  and are written as v3 only by a committed transaction. Older CLIs refuse v3 at strict parse; a version above 3 fails
  with an "Upgrade forge" error. Do not downgrade a v3 state file, for the same reasons as v2 below.
- **Whole-file snapshot.** A keyed merge is a whole-file write in the transaction: the snapshot covers the file, and
  rollback restores its exact bytes. Preparation refuses a file that changed since planning.

### Droid CLI activation (spec 0003 §5)

BR-12 covers the one place where a harness program edits forge-owned keys outside forge's transaction. Forge runs the
`droid` CLI only after a committed `forge sync --global` that opted in (`plugin_activation: cli` on the user config's
`droid` entry) or that tears down an earlier opt-in (the activation record or a stale Droid marketplace record), and
never after an abort, a rollback or in a dry run. A project sync never runs it. `forge uninstall --global` runs the
teardown after it has removed forge's keys, and prints each command that failed or was skipped to run by hand. Each command runs with an argument
list, no shell and stdin closed, and only when the settings key it writes or deletes is absent or still holds the value
whose hash state records; a key changed outside forge skips its command with a warning naming the key. The commands
cannot be rolled back: a failure or timeout is a warning, the sync exits 0 and the next sync retries. Droid reformats
the settings object it touches; state hashes compare canonical values, so that is not drift (`0003-AC-27`,
`0003-AC-28`, `0003-AC-31`, `0003-AC-34`, `0003-AC-36`). The same runner finds `codex` for spec 0008: PATH first, then
the recorded executable. On Windows forge never runs a `.cmd`, `.bat` or `.ps1`. An executable launcher such as Bun's
`.exe`, which starts Node.js itself, runs like any other executable. For `droid`, a `.cmd` or `.bat` counts as missing.
For `codex`, forge first reads the `.cmd` and checks that it is npm's Codex shim: the shim must name
`node_modules\@openai\codex\bin\codex.js` under its own folder. Only then does forge run a `codex.exe`, and only one
found at codex.js's own lookup locations under that folder (spec 0008 §6, x64 before arm64), never the shim or
`codex.js` through Node.js. It runs that file with an argument list and records its path. A later run whose PATH has
no `codex` falls back to the recorded file while it is still an executable file. Any other `.cmd` or `.bat`, and a verified shim with no bundled `codex.exe`,
counts as missing and the sync warns (`0008-AC-13`).
What forge plans for `codex` comes from a read-only look at `$CODEX_HOME/config.toml` and Codex's plugin cache, with
Windows paths compared without the `\\?\` prefix and case-insensitively (`0008-AC-10`).

### Codex CLI activation (spec 0008 §6)

BR-13 and BR-14 cover the `codex` CLI, which installs Codex plugins in `$CODEX_HOME` outside forge's transaction.
Forge runs `codex` only after a committed `forge sync --global` with Codex enabled that delivers plugins to Codex or
tears down an earlier delivery (the activation record or a Codex marketplace entry at forge's root), and after
`forge uninstall --global`; never in a dry run, after an abort or a rollback, in a project sync or while Codex is
disabled. The dry run reads Codex's state and lists the commands without starting a `codex` process, not even
`codex --version` (`0008-AC-14`, `0008-AC-16`, `0008-AC-17`, `0008-AC-20`). The commands cannot be rolled back: a
failure or timeout is a warning, the sync exits 0 and the next sync retries; uninstall prints each command left to
run by hand. Forge itself never writes under `$CODEX_HOME`: it only reads `config.toml` and the plugin cache, and
every fake-`codex` e2e run compares a snapshot of `$CODEX_HOME` with the fake CLI's write log (`0008-AC-15`).

### Native plugin MCP (spec 0006 §4)

BR-07 also covers the MCP files of native Droid and Claude Code plugins (`0006-AC-5`): before delivery, a server whose
`command` resolves outside the plugin root, or whose `url` is not an absolute http(s) URL without user information or
a fragment (https unless loopback), or whose header names are invalid or repeated, fails validation with its on-disk
path; a credential header warns.

The same rule covers Codex plugin MCP files (spec 0007 §4, `0007-AC-5` and `0007-AC-6`). A server's `cwd` must stay
inside the plugin, written with `/`; an absolute, drive or UNC path, a `\` and a `..` that climbs out of the root fail
on every OS. Each harness's converted servers then pass the native rules above, and a converted `args` or `cwd` that
resolves outside the plugin root fails as well. A credential header that only references `${VAR}` names does not warn.

The `.mcp.json` forge writes for Codex (spec 0008 §3, `0008-AC-5`) passes the same native rules, with Codex's
`http_headers` checked like `headers`. Codex joins a relative `cwd` to the plugin and forge's converted paths are
relative to that `cwd`, so a `cwd`, or a `./` or `../` command or argument resolved from it, that leaves the plugin
fails validation.

### Compatibility corrections

- Source load/read/resolve errors now fail the whole sync with exit 1 before protected mutation. Diagnostics still
  collect every configured source. A readable empty or fully filtered source is successful input and can clean
  tracked stale files with `keep_local:false`; removing the final configured source remains an error.
- Disabled harnesses retain their files and state. Stale locally edited and legacy-unknown targets obey the same
  conflict policy as updates. Untracked files and generated backups are not discovered for cleanup.
- A target that already exists when sync first tracks it is recorded `preexisting: true` (state v3, written only
  when true). Forge never deletes such a file: `forge uninstall` and `forge source remove` keep it and stop tracking
  it, and a sync whose source drops it reports it `(removed from source; kept, it existed before forge)` and stops
  tracking it. `forge uninstall` removes forge's config, state, plugin locks, caches and compile manifests under
  `.crucible`, and the directory only once it is empty; machine-wide logs, reports and telemetry under
  `~/.crucible/forge/` and other files stay, and a directory it cannot list is named rather than reported empty.
  Before the prompt it refuses any path to remove that leads through a symlink or reparse point below the root.
- Different existing backups, target/backup/metadata collisions, file ancestors, and separator/case/Unicode-NFC
  aliases block the complete plan on every OS. Move the conflicting file deliberately before retrying a dry-run.
  Conservative Unicode case folding also rejects native sigma/final-sigma and expanding case equivalents.
  This includes differently spelled intermediate directories with distinct filenames, before fresh-root preview
  or apply. Identically spelled shared parent directories remain valid.
  This comparison never rewrites actual destination spelling or persisted state keys.
- Windows device names, alternate data streams, and trailing dots/spaces are rejected on Windows only.
  Legal POSIX filenames remain usable; portable case/Unicode collision checks still apply on every OS.
- Config stays version `"1"`. State upgrades to version 2 only in a committed transaction. Loading old state does
  not write it: legacy hashes remain `legacy-unknown` until installation or byte-identical desired content verifies
  them. `local-wins` never invents an installed baseline.
- Do not downgrade a v2 state file to the old CLI. Preserve local edits first, then restore one pre-upgrade
  target/config/state snapshot or deliberately rebuild state. A hash is not a backup.
- State/config timestamps advance together on successful apply, including no-op. Preview and pre-apply errors
  preserve them. When compensation is incomplete, metadata named in the emergency is **untrusted**.
- Legacy Windows backslash keys normalize to slash-separated state keys in memory before planning/status.
  Competing canonical keys fail rather than overwrite one another; case/NFC aliases still fail the full graph.
- On macOS and Linux a tracked key containing both `/` and `\` is ambiguous: it can name a literal-backslash file
  or a different nested file. Every command that reads state (sync, preview, status, health, source, config,
  uninstall) refuses it before any change. Keep both files, then rename the entry to its `/` form only if Forge
  installed the nested file; otherwise remove it. Backslash-only keys from older Windows state still normalize.
- Raw own `__proto__` file keys are unsupported and reject the whole legacy/v2 state before record parsing.
  They must not disappear silently, whether malformed or carrying unknown ownership. Rejection preserves
  protected bytes during apply/preview; ordinary `constructor` and `prototype` keys remain supported.
- Newly generated backups are private, including under umask022. Reusing an existing identical backup does not
  change its permissions. A sync or dry run that replaces or deletes bytes forge did not write says so on the file's
  line and names the backup, or says `no backup`; `forge uninstall` keeps the backups of tracked files and names them.
  Status resolves upstream content for configured disabled harnesses as well as enabled ones; disabling a harness does not imply that its source disappeared.
- Silent mode suppresses normal presentation, not failure exits. Incomplete compensation always emits minimal
  recovery-required stderr, even if reports also fail. Preserve backups/recovery temporaries, restore targets,
  config and state from one known-good snapshot, then dry-run. Do not retry writes with untrusted metadata.

### Limits and current native blockers

**Serialize sync invocations.** This is handled-error compensation, not a crash journal, locking protocol or
power-loss atomicity guarantee. Confinement rejects pre-existing escapes, not hostile concurrent directory swaps.
Existing POSIX permission bits are preserved; new metadata is private. Ownership, timestamps, extended attributes
and alternate data streams are not preserved guarantees.

POSIX sessions use a separate durable process-group owner. IPC disconnect cleans its group even when the outer
validation deadline SIGKILLs the test runner before its `finally` can run. Native Windows retains Job Object ownership.

Windows replacement uses access-preserving `ReplaceFileW` or refuses. Deletion snapshots the DACL and inheritance
control for restoration. Transaction temporaries atomically receive an owner/SYSTEM-only protected DACL before
the first byte, including recovery writes that fail before metadata application. New Windows transaction outputs
retain that private default; existing outputs restore their snapshotted DACL. Harness processes use kill-on-close
Job Objects, a gated trusted bootstrap and suspended target creation, independent of the leader PID.
These paths still require **native Windows verification**, including restricted-access and leader-exits-first
fixtures. Local macOS passes or safe refusal do not establish Windows acceptance.

## Validation and evidence

Use exact Bun `.bun-version` and `bun install --frozen-lockfile`. Full tests remain `bun run test`, always through
the disposable launcher. Focused: `bun run scripts/run-tests.ts -- <paths...>`. Never run raw `bun test`.
The launcher and validation executor disable Bun dotenv autoload before imports. Their isolated environment also
disables it for nested Bun package scripts; operator `BUN_OPTIONS` are not inherited. Explicit fixture preloads retain
this protection. Every shared sandbox environment stops Git discovery before its canonical parent, including commands
starting at the sandbox root and symlink/junction bases inside a checkout. Explicit fixture `git -C` access remains valid.
Default session deadline is 10 seconds with a 20-second test budget; 30-second sessions need
`--timeout-ms 40000` before `--`. PTY text is a transcript, not a reconstructed screen.
Full/checker/platform entrypoints allow40 seconds for the30-second native compiler probe, without extending
ordinary session deadlines. Windows compiles once per sandbox tree before test imports; nested launchers and
validators reuse the nearest enclosing sandbox's build. Fixtures receive separate file copies when `sandbox.env` or
`testEnvironment()` is requested. Command-free fixtures do not write the large
executable. Every command environment prepares its own backend before use, so disposing or altering one backend
cannot affect another. Native Windows completion within the unchanged lane budget must still be verified.

Raw stream channels remain separate. Diagnostics recognize both unchanged raw bytes and streamed terminal-visible
text, projecting sensitive visible spans back across formatting; assertion cursors use a separate unredacted
bounded transcript. This is not a terminal screen emulator. Sandbox setup errors return no exit code and
a sanitized reason, never a passing result.
Decoded exact SAS `sig` is private, including encoded/case spellings; ordinary names such as `design` and `signal`
are not short-substring matches. Incomplete names remain undecided until their boundary is known.
Production diagnostics also mask Basic/Bearer values and credential assignments by default, including
quoted/escaped values, quoted JSON keys, and complete YAML plain, literal and folded scalars, including
multiword and indented continuation lines and doubled single quotes. Generic inline `key=value` diagnostics
retain their token boundary; indented values after a newline are private through their complete scalar body.
Streaming continuation retains bounded phase/indent counters and quote syntax, never discarded scalar words.
Quoted-key continuation retains scalar mode independently, including indentless private sequences.
Basic/Bearer recognition does not narrow an established complete scalar boundary. Whitespace completes exact
short aliases before a delayed delimiter; unfinished names such as `sig` remain eligible to become public `signal`.
Repeated whitespace eviction keeps one complete current-line indentation origin per pending key syntax,
not every suffix column. Independent watchdogs still verify flood completion and later private/public boundaries.
An empty assignment does not hide the next unindented public diagnostic. Dedented public lines remain visible
after nested scalar bodies, including after raw-tail eviction. URL userinfo
stops at authority boundaries, never query/fragment email data. Query delimiters remain separate; streaming continuation retains syntax, never discarded
credential bytes. Renderers and emergency recovery diagnostics sanitize each field before terminal
escaping/trusted formatting and print it once, preserving trusted recovery instructions.
Owned-session public exit/drain waits also observe disposal completion: persistent cleanup denial must reject
within the existing cleanup budget even if exit notification never arrives, not wait for the outer test timeout.
Pipe/PTY failures retain original and cleanup errors with bounded sanitized transcript/invocation/replay context.
Cleanup failures block successful commands but preserve a nonzero exit observed before cleanup or deadline.
The isolated test launcher likewise retains observed test failure exit1 if sandbox cleanup later fails; a passing
batch with incomplete cleanup remains blocked2.

The twelve required modules are quality, business, e2e, human-dx, agent-cli, security, performance, native-macos,
native-windows, build, harness-smoke and plugin-load-check. `scripts/validation-lanes.ts` defines their commands,
scopes, deadlines and AC/BR mappings. plugin-load-check (spec 0004) runs every entry in `pluginLoadCheckJobs` on
`ubuntu-latest`, `macos-26` and `windows-latest` (spec 0008 §8): one per v0.8 plugin harness (Claude Code, Droid) and
scope (user, project), plus the crucible-loop, native-codex, Droid CLI-activation and Codex fixture jobs. On Linux and
Windows each entry is its own matrix job; on macOS one matrix job runs native-macos's checks and then every entry in
sequence, reports each by name and fails if any failed, since GitHub could not reliably provide more than one
macOS arm64 runner per PR. Its timeout is 15 minutes; every other lane keeps 10. The gate's
`needs.lanes.result` covers every job, so a failed job fails `Deterministic gate`, and `check:contracts` rejects a
matrix that drops, duplicates or moves one.
That macOS job uses GitHub's arm64 `macos-26` image (spec 0008 §8; it moved from `macos-15`, which GitHub
repeatedly did not assign, and `macos-14` is retired). Since #6 the native-macos lane
had used `macos-15-intel`, only because GitHub canceled an earlier ARM `macos-latest` job without assigning a runner
after 15 minutes of capacity retries; in v0.11.0 hosted Intel runners stopped being assigned, so it moved back to arm64
with the same checks, deadlines and fail-closed gate. One job, `macos-intel-smoke`, builds forge and runs
`test:compiled` on `macos-15-intel` for the shipped `darwin-x64` binary. It is not one of the twelve required modules:
it sits outside the `lanes` matrix, `Deterministic gate` does not need it, and its timeout is 10 minutes, so a failure
or a missing Intel runner never blocks a merge. `check:contracts` rejects a gate that needs it and any other Intel job.
Suite membership lives in `scripts/registry/suites.ts`, not package-script argument lists. Unit files stay co-located
with their layers; security and platform suites intentionally overlap them. `test:platform` means additional native
OS checks, not all Linux validation: portable suites plus the independent Linux build already cover Linux.
Contract guards reject missing curated paths, files with no declared lane AC label and unmapped declared AC labels.
Labels only prevent attribution drift; executable assertions and independent review remain necessary.
A native lane's checks run locally only on its own OS; another OS's native lane is never emulated, and a local run
does not replace the CI lane.

CI checks out the event's exact tested SHA. The workflow matrix lists each lane's registered package scripts, and
each runs as its own `always()` step, so checks continue after sibling failures and their output is in the job log.
Matrix fail-fast is disabled. The always-run `Deterministic gate` passes only when `needs.lanes.result` is
`success`; a failed, cancelled, skipped or timed-out lane fails it. Because it reads the run's own job results,
"Re-run failed jobs" turns it green once the re-run lanes pass, with no artifact or provider API lookup.
The interactive driver shares the child's absolute session deadline, including unrelated waits after child disposal.
Literal POSIX backslashes in generated target filenames are refused before the first apply; use real directories.
Unknown or ambiguous retained ownership warns even when keep_local is true.

Security runs offline attack scenarios plus `bun audit --json --audit-level=high` with a 60-second deadline, the
security lane's only public-network fixture exception. High/critical runtime **or dev** findings fail. Invalid/unavailable/
unaudited responses block; no ignores or dependency changes are made by the audit.
Audit JSON uses a separate private stdout capture, capped at2MiB and decoded as strict UTF-8 before schema
validation. It is never parsed from redacted/truncated diagnostics: public package names such as `keyv` and
`path-key` are data, not credential assignments. Only validated field-sanitized findings are published; private
structured input is not added to command artifacts. Invalid, incomplete and oversized responses remain blocked.
Known high/critical findings still take precedence over lifecycle warnings or an unavailable exit code.

The plugin load check's network exception is npm registry downloads (`registry.npmjs.org`, Bun's default registry) of
the pinned harness CLIs, on each OS the jobs run on: `@anthropic-ai/claude-code` and `droid` at exact versions through
`bunx`, into a sandbox-local cache; `@openai/codex@0.179.0`, and in the CLI-activation job the `droid` forge runs, at
exact versions installed with `bun add --exact` into job-local directories whose `node_modules/.bin` goes on `PATH`
(spec 0008 AC-22 and §8). On Windows the Codex job instead installs `@openai/codex@0.179.0` from the same registry with
`npm install -g --prefix` into a job-local directory. That directory goes on `PATH` and holds npm's `codex.cmd`, which
forge resolves to the bundled `codex.exe` (spec 0008 §8). The exception also covers the per-OS native packages those
declare at the same exact versions (`@anthropic-ai/claude-code-<os>-<arch>`, `@factory/cli-<os>-<arch>`,
`@openai/codex@<version>-<os>-<arch>`). Their install scripts download nothing. The plugin under test is a local fixture, and the job's own steps download nothing
else. The harness CLIs' own startup traffic is not monitored; it carries no credentials. Lane jobs receive none:
`check:contracts` rejects any `secrets` or `github.token` reference in CI and any lane env beyond
`LOAD_CHECK_HARNESS`, `LOAD_CHECK_SCOPE` and `LOAD_CHECK_FIXTURE`, and the checkout
does not persist its token. Claude Code runs with nonessential traffic disabled and its API base URL set to a closed
local port, so no model request leaves the machine even where a login exists; every credential-less session must
report zero cost, zero API time and no model usage, or the job fails.
Private sandbox roots are replaced before their enclosing repository root, including repository-local roots,
native/canonical aliases and cleanup errors after disposal.
Performance checks offline 10/1000-target cold-help/cold-sync/warm-sync outcomes with 30-second invocation limits.
Timings identify OS/Bun/fixture and are advisory: there is no invented baseline, p95 or latency threshold.

Target automated feedback is normally 5–10 minutes, execution ceiling 15 minutes: lanes at most 10, gate at most 5.
Queue and independent-review times must be reported separately. Ten consecutive no-retry focused passes and native
CI links are required evidence, not something inferred from one local run.

## Merge readiness and owner boundaries

A PR is ready for the owner when all twelve lanes and the always-run `Deterministic gate` pass on its exact tested
merge revision, and the hosted `review` check passes with no unresolved blocking findings. The code owner's approval
is the final decision. The repository has no readiness, producer or attestation collector: the PR body and CI are
the record, and prose saying “ready” is not evidence.

Injected emergency-handler subprocess tests live beside the application sync tests and remain in contracts,
security and platform selections. They do not claim to invoke the real CLI entrypoint.

Human renderer fields are credential-redacted before escaping terminal control characters, including OSC/CSI,
C0/C1, bidi controls and line separators. Trusted renderer styling and structural newlines are added afterward: a
failure that lists several diagnostics prints each on its own line, while a newline inside one diagnostic stays escaped.
Escaping presentation does not rewrite stored paths or user files. Tests inspect actual raw pipe output in
ordinary sync and preview, not a transcript sanitizer that could hide an emitted clipboard/title control.
The same boundary protects unconditional emergency stderr, including silent mode and simultaneous report-storage
failure. Recovery guidance remains mandatory; terminal escaping happens only after credential redaction.

The owner must configure required `Deterministic gate` and independent reviews in branch rules after inspecting
the actual check names. Agents do not change repository settings, merge, release or grant deviations. Report
read-only branch-rule evidence or the access blocker in the implementation PR. A draft/non-draft toggle is not
readiness. Do not repeatedly toggle the state to force a review cycle without an owner request.

Future CLI and MCP interfaces need **separate approved contracts** over shared application use cases and safety
invariants. CLI stdout/exits and MCP schemas/errors remain transport-specific. This work adds no MCP lane, protocol,
compiler semantics, wizard redesign or release schedule. Screen-aware pilots, concurrency/crash recovery, extended
performance and packaging parity are separate follow-ups.
