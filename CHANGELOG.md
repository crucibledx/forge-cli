# Changelog

All notable changes to `@crucibledx/forge-cli` are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [0.11.0] — 2026-12-25

Descriptions and Windows release: compile no longer rewrites plugin descriptions by default, Codex activation works
with npm's Codex install on Windows, and CI load-checks plugins in the real harness CLIs on macOS and Windows too. See
[Compile](https://github.com/crucibledx/forge-cli/blob/main/docs/compile.md) and
[Plugin delivery](https://github.com/crucibledx/forge-cli/blob/main/docs/plugins.md).

### Added

- **Codex activation on Windows with npm's Codex** — with Codex installed by `npm install -g @openai/codex`, `forge sync --global` activates Codex plugins through npm's `codex.cmd`. Forge checks that the `codex.cmd` is npm's Codex shim, then runs the `codex.exe` that the npm package bundles directly, and keeps it for the next sync (a scheduled sync with no `codex` on `PATH`, for example). It never runs the `.cmd` itself or `codex.js` through Node.js. When the package holds no `codex.exe`, the sync warns: reinstall Codex with npm or put `codex.exe` on `PATH`. Any other `.cmd` or `.bat` shim is still never run, counts as missing and gets a warning.

### Changed

- **Descriptions are delivered unchanged by default** — compile no longer rewrites description text. A description over its listing's cap (Droid skills and droids, Claude Code skills, commands and subagents) is delivered byte for byte with one `description-over-cap` warning in the compile manifest, naming its length, the cap and what the harness shows of it. Agents past their listing budget keep their descriptions, with a `budget-overflow` warning. Neither warning fails `forge compile --check`. The new `compile.minify: true` (default `false`) turns the old edits back on: over-cap descriptions are shortened (`description-minified`) and agent descriptions are cut to fit the budget (`description-shrunk`).
- **Droid skill description cap is 200** — Droid skill descriptions are measured the way Droid 1.27.0 measures them, in code points after collapsing each run of whitespace to one space and trimming the ends, against a cap of 200 instead of 199. Droid shows a description of up to 200 characters whole, so one of exactly 200 is no longer warned about or shortened. `compile.harnesses.droid.skill_description` still overrides the cap.
- **Recompiled plugins** — the compiler version is now 11, so the first sync after upgrading recompiles and relocks the plugins it delivers and says `recompiled for <harness>: the compiler version changed (10 -> 11)` for a lock written by 0.10.0. Descriptions that 0.10.0 shortened are then delivered whole unless `compile.minify` is `true`. Until that sync, `forge compile --check` exits 1 because the lock would change: a project that runs it in CI needs the relocked lock committed.
- **Load-check lanes on macOS and Windows** — CI's plugin load check, which installs fixture plugins with the built forge binary and asks each pinned harness CLI whether it loaded them, runs each of its 10 jobs on Linux and on Windows, and all of them in one sequential job on macOS after the native macOS checks, so a PR needs one macOS runner. That required macOS job runs on `macos-26`. A non-required `macos-15-intel` job builds and runs the compiled-binary tests. `check:contracts` rejects changes to this layout.

### Fixed

- **Windows test sandbox `PATH`** — on Windows the test launcher's sandbox environment has exactly one `PATH` key, with the sandbox's `bin` first. Before, a stale `Path` copied from the parent hid the sandbox's `bin` from child processes that read `Path`.
## [0.10.0] — 2026-12-23

Codex and plugin commands release: forge delivers user plugins to Codex and installs them with the codex CLI, and
`forge plugin add`, `remove`, `update` and `list` change and show plugins without hand edits to the config. See
[Plugin delivery](https://github.com/crucibledx/forge-cli/blob/main/docs/plugins.md).

### Added

- **Codex as a delivery target** — the built-in `codex` harness receives user-scope plugins from `forge sync --global`; project plugins are never delivered to Codex (`user-scope-only`). Forge emits each plugin in Codex's `.codex-plugin/` layout: skills, commands and assets are copied byte for byte, agents, rules, output styles, LSP and settings are left out with one line each, every command Codex would skip is reported, and hooks get targeted edits. A plugin already in Codex's layout passes through unchanged apart from its name and version. MCP servers are converted to Codex's `.mcp.json` keys, with every loss reported. The plugins are listed in a Codex-only marketplace root, `~/.crucible/forge/marketplaces/codex/`, which Droid and Claude Code never read. `forge compile --harness codex` says compile is not supported for Codex yet.
- **Codex activation** — after each committed `forge sync --global` with Codex enabled, forge registers that root and installs, updates and removes the plugins with the codex CLI (`codex plugin marketplace add|remove`, `codex plugin add|remove`). It reads `$CODEX_HOME/config.toml` but never writes it. The dry run lists the commands without running any; a failed or skipped command is a warning and the next sync retries. A plugin disabled in Codex is left disabled. `forge uninstall --global` removes what forge installed and prints any command left to run by hand. `forge status` shows each Codex plugin as installed or disabled, and `forge init --global` offers Codex. Checked against the real Codex 0.179.0.
- **`forge plugin add`** — `forge plugin add <name> --source local:<path>|git:<url>` (with `--path`, `--ref` and `--scope`) adds the entry to the scope's config, keeping its comments and key order, and locks and installs the plugin in the same transaction as the config edit: a failure, rollback or cancel leaves the config unchanged. Every plugin change command takes `--dry-run`, asks before it writes (`--yes` answers, and is required without a terminal or with `--json`) and prints one JSON result with `--json`. The repo-root `SKILL.md` describes this workflow for agents.
- **`forge plugin remove` and `forge plugin update`** — `remove <name>` deletes the entry with its settings keys, files, lock entry and every cached version. `update [name]` resolves the git `ref` of one plugin, or of every plugin, again and relocks each ref that moved upstream, which `forge sync` never does. Both refuse the generated compile guardian (`GeneratedPlugin`) and a name that is not in the config (`PluginNotFound`) without writing anything.
- **`forge plugin list`** — lists the scope's locked plugins with their version, source, per-harness id, version and installed state, drift, and the lock's `variants`; with `--json`, as one JSON result with credentials redacted. It only reads.

### Changed

- **Recompiled plugins** — the compiler version is now 10, so the first sync after upgrading recompiles and relocks the plugins it delivers.

### Fixed

- **Forge-owned settings keys** — `forge sync` and its dry run list each forge-owned settings key they add, replace or remove, under `Forge-owned settings:`, instead of rewriting them silently.
- **Source lines in sync output** — a dry run with no sources says `No sources configured; would sync plugins only.` instead of printing an empty `Would sync from:`, and the acquisition line reads `Acquired "<src>": N target(s) resolved.` instead of saying targets already in sync were not yet installed.
- **Files a source drops under `keep_local`** — with `keep_local: true`, a file forge wrote that its source no longer delivers is kept and still tracked, and sync and its dry run now say so: `(removed from source; kept, keep_local is true)`. A file that existed before forge is released from tracking, whatever `keep_local` says, with `(removed from source; kept, it existed before forge)`. `forge status` reports such files as removed from source, also when no sources are configured.
- **Redacted output** — in captured output and reports, a heading that ends in a credential-like label, such as `Settings keys:`, no longer hides the lines after it at the same indent. Deeper lines and list items under it stay redacted.
## [0.9.0] — 2026-12-18

Plugin sources and activation release: forge reads plugins written for Codex, can activate user plugins in Droid
through the droid CLI, and shows plugins and their drift in `forge status` and `forge health`. See
[Plugin delivery](https://github.com/crucibledx/forge-cli/blob/main/docs/plugins.md).

### Added

- **Codex plugin sources** — a plugin in Codex's own layout (`.codex-plugin/plugin.json`) is read in place from `local` and `git` sources and delivered to Droid and Claude Code, with every change listed per harness. Its `.mcp.json` is converted to each harness's format (`${PLUGIN_ROOT}` and `${PLUGIN_DATA}` become the `CLAUDE_` names, bearer-token and environment headers and OAuth scopes become Claude Code headers and `oauth.scopes`), and its `hooks/hooks.json` is delivered by targeted edits: events and handler types a harness would run where Codex does not are removed, and tool matchers are mapped. A manifest without `name` takes the name of its `plugins:` entry. Fields and paths Codex never loads are reported and left out.
- **Droid CLI activation (opt-in)** — `plugin_activation: cli` on the Droid harness in the user config makes `forge sync --global` install, update and uninstall user plugins through the droid CLI (Droid 1.27.0 or later), from a Droid-only marketplace root. A missing or old `droid`, a failed command or a timeout is a warning and the next sync retries; the dry run lists the commands without running any. Setting it back to `settings` uninstalls what forge activated and restores the settings keys, and `forge uninstall --global` does the same, printing any command left to run by hand. Forge also warns about a second Droid marketplace that points at its plugin cache.
- **Plugins in `forge status` and `forge health`** — `forge status` lists each locked plugin of the scope with its version, its source and, per harness, the plugin id and the version that harness receives, with Droid's installed check. It reports drift between the lock, the plugin cache, the marketplace catalog and the forge-owned settings keys, and says that `forge sync` restores them. `forge health` shows the plugin count and the drift items. Both only read.
- **Versionless and manifest-less Claude Code plugins** — a Droid or Claude Code manifest without `version`, and a Claude Code plugin without a manifest (a folder with `skills/`, `commands/`, `agents/` or `output-styles/`), get a version synthesized from the content hash (`0.0.0+content-<h>`; Claude Code gets `0.0.0-content-<h>`). `forge plugin validate` and the sync plan say the version is synthesized. Every edit of such a plugin is a new version and moves its install path; a running session points at the removed directory until `/reload-plugins` or a restart (Droid: until it reinstalls).
- **`commandRegex` as Claude Code `if` rules** — a simple `commandRegex` on a `PreToolUse` or `PostToolUse` group of a Droid hooks file reaches Claude Code as one handler copy per alternative with an `if` rule (for example `git\s+push` becomes `Bash(*git push*)`), reported as approximated; a `commandRegex` that does not compile drops its group. Other patterns are still removed with a warning.

### Changed

- **Recompiled plugins** — the compiler version is now 9, so the first sync after upgrading recompiles and relocks the plugins it delivers.
- **PATH warning in `forge health`** — the warning that `forge` is not on `PATH` now needs an installed compile guardian; an enabled compile alone reports `guardian off`.
## [0.8.1] — 2026-12-18

Fix release for v0.8.0.

### Fixed

- **Claude Code emitted versions** — a compiled Claude Code plugin's emitted version is always valid SemVer (`1.2.3-c-<hex>` instead of `1.2.3-c.<hex>`, which was invalid when the hex part was all digits and started with `0`). Sync no longer writes a lock that the next command fails to read. A lock written by 0.8.0 with such a version still parses, and the next sync recompiles and rewrites it.
- **Files that predate forge** — `forge uninstall` and source removal keep files that existed before forge first synced them, instead of deleting them. Uninstall removes only forge's own paths under `.crucible` (for the user scope, `~/.crucible` keeps its logs, reports and telemetry) and lists what it kept. With `keep_local: false`, a preexisting file a source drops is kept and no longer tracked.
- **Replaced local edits** — when `forge sync` or its dry run replaces or removes a local edit, the file's line says so and names the backup, or says none is kept (`backup: false`). `forge uninstall` names the backups of local edits it keeps.
- **Last sync time** — `forge sync` prints the last sync time in local time with its UTC offset, for example `Last sync: 2026-12-17 19:27 (UTC+01:00)`, instead of UTC without a zone.
- **Global messages** — with `-g`/`--global`, messages name the user config (`~/.crucible/forge.config.yaml`) and suggest commands with `--global`. `forge -g init` no longer writes a `project:` name into the user config.
- **Spinner codes in redirected output** — `forge init` and git source verification print no cursor-control codes when stdout is not a terminal.
## [0.8.0] — 2026-12-17

Plugin release: forge installs plugins into Droid and Claude Code, both Agent Plugins packages and plugins in either
harness's own layout, compiles them for each harness, and adds the Droid harness. See
[Plugin delivery](https://github.com/crucibledx/forge-cli/blob/main/docs/plugins.md) and
[Compile](https://github.com/crucibledx/forge-cli/blob/main/docs/compile.md).

### Added

- **Droid** — built-in `droid` harness: detected from `.factory/` (project) and `~/.factory/` (global); skills sync to `.factory/skills/`, workflows to `.factory/commands/` and agents to `.factory/droids/`. Droid has no rules directory, so `forge sync` reports source rules as not delivered to Droid.
- **Agents** — a canonical `agents/` source folder syncs subagents to `.claude/agents/` (Claude Code) and custom droids to `.factory/droids/` (Droid), or to the same folders under `~` with `--global`. A pre-structured `.factory/droids/` folder is delivered as-is.
- **Harness components** — each harness definition lists the component kinds it can load (skills, rules, commands, subagents, hooks, MCP servers, output styles) and where, with a closed format registry. See `docs/how-to-add-harness.md`.
- **Plugins** — `plugins:` entries in the forge config install [Agent Plugins 1.0](https://agent-plugins.org) packages from `local` and `git` sources into Droid and Claude Code. `forge sync` resolves each to a locked content hash or commit, emits one tree per harness and installs it through a local marketplace per scope; rules reach Claude Code as rule files and Droid through a generated `SessionStart` hook, and a bare `hooks.json` event map gets the `{"hooks": ...}` wrapper Claude Code needs.
- **`forge plugin validate`** — validates a plugin package and prints what each harness gets (adapted, approximated or dropped), ending with one summary line per harness; `--json` for scripts.
- **Native plugin sources** — plugins in Droid's (`.factory-plugin/`) or Claude Code's (`.claude-plugin/`) own layout are read in place and delivered to both harnesses, with every change forge makes listed per harness. `crucible-loop` validates and installs from a `local` path or a `git` source with `path:`.
- **Tool names across harnesses** — agent `tools` and hook matchers are mapped between Droid and Claude Code names (for example `Execute` and `Bash`, `Create` and `Write`) by targeted edits; a tool with no counterpart is dropped and reported, never widened. A local plugin path inside a harness's installed copy gets a warning to point forge at the source instead.
- **Compile** — `forge sync` compiles the plugins it delivers for each harness and scope before installing them: link, normalize (Droid fills a missing skill `name` or `description` and maps models and tools), dedupe, and listing budgets with description minify and deferral. Configure it under `compile:`; `enabled: false` installs the plugins uncompiled.
- **`forge compile`** — shows what `forge sync` would compile, without writing: status counts, listing costs and diagnostics per harness. `--json` prints the compile manifest, `--check` exits 1 when the lock would change, `--explain <id>` traces one component.
- **Droid install check** — after `forge sync` and in its dry run, forge reports for each plugin delivered to Droid whether Droid has installed it, and what to do if not.
- **Duplicate plugin check** — `forge sync` and its dry run fail before any write when Claude Code (user, project or local settings) or Droid (any settings level) already enables a plugin of the same name from another marketplace, and name the `enabledPlugins` key to set to `false`. `--force` enables forge's copy anyway, with a warning.
- **Keyed settings merge** — shared JSON/JSONC settings files get keyed merges: forge edits only the keys it owns (state v3 `ownedKeys`), keeps comments, formatting and your keys, and blocks when you edited one of its keys. `forge sync --force` overwrites them and lists each overridden key. An older forge refuses v3 state instead of misreading it.
- **Setup without prompts** — `forge init --yes --harness <ids> --source <url-or-path>` sets forge up from a script or an agent, and `forge uninstall --yes` removes it without asking.

### Changed

- **Assistants are now harnesses** — "AI assistants" are called coding harnesses in the CLI, config, reports and docs. The config key is `harnesses:`; `assistants:` is still read through v0.x and removed at v1.0. A config with both keys fails to load and asks you to keep one. The first forge write converts a canonical top-level `assistants:` key line in place, as a rename-only edit that keeps your comments; quoted or otherwise non-standard spellings are left as they are and reported. Sync reports record `harnesses`; `forge health` still reads older reports with `assistants`.
- **Downgrade note** — a converted config (only `harnesses:`) is rejected by forge 0.7 and earlier, whose schema requires `assistants:`. Rename the key back by hand before downgrading.
- **Extensions** — forge's own unbuilt extension point is now named "extension" (`io/extension`, `ExtensionRequest`/`ExtensionResponse`), so "plugin" means a harness plugin from here on.
- **Unread config keys** — `forge sync` and `forge health` warn about config keys forge does not read, including keys inside `harnesses[]` and `sources[]` entries. The reference `docs/forge.config.yaml` documents only keys forge reads; `targets:` is gone from it.
- **Package description** — npm and Homebrew describe forge as "One source of truth for every AI tool your team uses".

### Fixed

- **Silently dropped source files** — `forge sync` names the source files in a folder that no enabled harness has a location for (for example `droids/` or `.factory/agents/`) instead of skipping them without a word. Files at the source root and folders of harnesses you have not enabled are left out.
- **Git sources pinned to a tag or commit** — a tag-pinned source syncs again from the warm cache instead of failing after the first sync; a source pinned to a commit SHA syncs on its first run, also from a relative local url; setup verification accepts tags and SHAs, and checks that the remote has the SHA.
- **Option-like git values** — a git source `url` or `branch`, or a plugin lock `url` or `ref`, that starts with `-` is refused before git runs, and every git call ends option parsing before configured values.
- **Config edits on sync** — `forge sync` changes only `lastSync` in `forge.config.yaml`, keeping comments, key order and style, instead of rewriting the file.
- **Prompts without a terminal** — `forge init`, `forge config`, `forge source`, `forge scheduler` and `forge uninstall` no longer hang when stdin is not a terminal (an agent, a provisioning script, CI, `</dev/null`). The first prompt fails right away with exit code 1, names the question it could not ask and says how to set forge up without prompts. Nothing is written.
- **Repeated upstream updates** — `forge sync` no longer backs up a file forge installed and nobody changed since, so the second upstream change to a file no longer fails with "Different backup already exists". Local edits, untracked files and legacy baselines are still backed up before an overwrite, and a different existing `.bak` still blocks the plan for them.
- **Multi-line errors** — errors that list several diagnostics print one per line, instead of a literal `\u000a`.
## [0.7.0] — 2026-11-25

Hardening release: sync now fails closed, keeps what it cannot prove it owns, and recovers or names what it could not
restore. See [Safety and migration](https://github.com/crucibledx/forge-cli#safety-and-migration) and the
[safety contract](https://github.com/crucibledx/forge-cli/blob/main/docs/safety-contract.md).

### Changed

- **Sync fails closed** — every source outcome is collected first; any failed source aborts the whole sync before protected writes, instead of being treated as empty.
- **Ownership** — disabled assistants and untracked files are retained; only tracked stale outputs are cleaned. Empty readable sources can clean tracked stale files with `keep_local: false`.
- **State v2** — sync state records installed bytes per file. Existing state is read as conservative `legacy-unknown` baselines. Do not downgrade without restoring a consistent target/config/state snapshot.
- **Planning blocks collisions** — differing existing backups and portable case, Unicode and path collisions (including case-fold-equivalent spellings) stop the plan instead of overwriting.
- **Rollback** — handled failures restore targets and metadata; an incomplete recovery names the untrusted paths instead of claiming success. `--silent` still prints incomplete-recovery emergencies.
- **Dry run** — `forge sync --dry-run` never writes reports, timestamps or protected files.
- **Bun** — requires Bun 1.4.2 or later.
- **Release pipeline** — releases wait for green CI on the tagged commit, smoke-test the built binary, and publish to npm first via npm trusted publishing with provenance; GitHub Releases, Homebrew and Scoop follow only after npm succeeds. Prereleases publish to the npm `next` tag only.

### Fixed

- **npm** — `@crucibledx/forge-cli` on npm was stuck at 0.6.22 while Homebrew and Scoop had 0.6.24; this release brings npm back in line.
- **Legacy POSIX state** — refuses ambiguous backslash state keys instead of deleting unrelated files; literal-backslash project roots are supported.
- **Windows** — the directory preflight evaluates inherited deny ACLs, so a dry run that passes no longer fails at apply.
- **Diagnostics** — credentials are redacted after escaped whitespace and non-string values in JSON diagnostics; CR/CRLF YAML diagnostics keep their public siblings.
- **Cleanup** — cleanup probes are bounded within the cleanup deadline.
## [0.6.24] — 2026-08-13

### Changed

- **npm publishing** — use granular access token (`NPM_TOKEN` secret) for CI publishing. OIDC Trusted Publishing returned 404 on scoped packages.

## [0.6.23] — 2026-08-09

### Changed

- **npm publishing** — switched from stored `NPM_TOKEN` secret to OIDC Trusted Publishing with `--provenance`. No secrets needed, plus supply chain attestation on npmjs.com.

## [0.6.22] — 2026-08-09

### Fixed

- **File deletion on Bun** — `node:fs` `unlink`, `rmSync`, and `Bun.file().unlink()` all silently fail on Bun Linux. Switched to `rm()` from `node:fs/promises` with `{force: true}` which works reliably.
- **Lint warnings** — removed unused `ensureDirs` function and `HISTORY_DIR` constant in report writer. Fixed import sort in `writer.test.ts`.

## [0.6.21] — 2026-08-09

### Fixed

- **`deleteSourceFiles` silently failed on Linux** — Bun's async `unlink` from `node:fs/promises` completes without error but doesn't delete files on Linux CI. Switched to sync `rmSync` from `node:fs`.

## [0.6.20] — 2026-08-09

### Fixed

- **Report service tests** — tests wrote to real `~/.crucible/forge/reports/` causing failures when history exceeded 50 entries. Now uses isolated temp dir via optional `reportDir` param on `createReportService`.
- **Source cleanup test** — `existsSync` returned stale results after `unlink` on CI. Replaced with async `stat()`.
- **CI test reporter** — switched from `dorny/test-reporter` to `mikepenz/action-junit-report@v5` which handles Bun's nested `<testsuite>` JUnit format. Added `checks: write` permission and dual reporter output.

## [0.6.19] — 2026-08-09

### Added

- **CI workflow** — GitHub Actions CI with formatting, linting, typecheck, and test jobs.
- **Release workflow** — automated cross-platform binary builds, GitHub Release, npm publish, Homebrew tap and Scoop bucket updates.
- **JUnit test reports** — CI publishes test results for easy failure inspection.
- **Install script** — `scripts/install.sh` for standalone binary installation on macOS/Linux.
- **npm entrypoint** — `bin/forge.mjs` for `npx`/`bunx` usage.
- **Scoop support** — Windows users can install via `scoop install forge`.
- **Multiple install methods** in README — Homebrew, Scoop, npm/bun, shell script, manual download.

### Fixed

- **Missing dependencies** — `lodash-es`, `strip-ansi`, `@types/lodash-es` added to `package.json` (previously resolved via workspace hoisting only).

### Changed

- **`package.json`** — added `files`, `repository`, `homepage`, `publishConfig`, `engines` fields for npm publishing.

## [0.6.18] — 2026-06-22

### Fixed

- **Source edit UX** — editing a source now pre-fills all fields with current values as editable text (`initialValue`) instead of showing them as dim placeholder text. Pressing Enter keeps the current value instead of triggering validation errors ("URL is required") or silently clearing fields.
- **Source type pre-selection** — the source type select now pre-selects the current type when editing, so pressing Enter keeps it without needing to navigate.
- **Advanced options visibility** — include/exclude patterns and map prefix now show current values as editable pre-filled text instead of generic placeholder hints, so users can see and modify existing values.

### Changed

- **`prompts.text()` auto-suppresses placeholder** when `initialValue` is set — callers pass both `placeholder` and `initialValue`, the wrapper handles the logic. Eliminates repeated conditional checks across all prompt call sites.
- **Sync settings pre-selection** — source/local conflict strategy selects now pre-select the current value via `initialValue`.
- **Scheduler prompt** — existing cron expression is now shown as editable pre-filled text instead of a dim placeholder.

### Added

- **E2E tests** — "keeps current path when pressing Enter on pre-filled local source" and "preserves advanced source options when pressing Enter through pre-filled fields".
- **`BACKSPACE` key constant** in e2e framework for clearing pre-filled text fields.

## [0.6.17] — 2026-06-22

### Fixed

- **Git cache key collision** — two sources pointing to the same repo URL but different branches now get separate cache directories. Previously, `--depth 1` (implies `--single-branch`) caused the second branch to fail with `pathspec did not match`.

### Added

- **E2E test** — `syncs two sources from same repo with different branches` covers the multi-branch regression.
- **`addBranchToBareRepo` test helper** — pushes additional branches to existing bare repos for multi-branch e2e scenarios.

## [0.6.16] — 2026-06-22

### Changed

- **`status/handler.ts`** — replaced last `process.exit(1)` with `throw CommandError` for consistency with all other handlers.
- **Removed `lodash-es` dependency** — replaced `groupBy` with native `Object.groupBy`, `escapeRegExp` with inline helper, `map` with native `.map()`. One fewer runtime dependency.

## [0.6.15] — 2026-06-22

### Added

- **Telemetry system** — opt-in anonymous usage tracking with local JSONL storage (`~/.crucible/forge/telemetry/`).
- **`forge telemetry` command** — shows telemetry status, config resolution, event count, what's collected, and how to enable/disable.
- **Telemetry config** — `telemetry.enabled` field in project and global config; project overrides global.
- **Init telemetry prompt** — `forge init` asks whether to enable telemetry (defaults to no).
- **Config edit telemetry section** — `forge config edit` includes a telemetry toggle.
- **Config show telemetry section** — `forge config show` displays telemetry status.
- **Telemetry hook** — `postAction` hook emits lightweight events for trackable commands (sync, init, config, status, health, scheduler).
- **`forge telemetry reset`** — clears all stored telemetry events.
- **Dynamic `success` tracking** — telemetry events record `success: false` when a command fails instead of hardcoded `true`.
- **Pluggable backend interface** — `TelemetryBackend` ready for future remote backends (PostHog, OTLP, webhook).

### Changed

- **`wrapAction` error handling** — sets `process.exitCode = 1` instead of `process.exit(1)` so `postAction` hooks still fire on failure.

## [0.6.14] — 2026-06-19

### Fixed

- **Path traversal guard** — `safeResolve()` in `mutations.ts` and `rollback.ts` prevents file operations outside the project root.
- **Symlink skip** — `collectFiles()` now skips symbolic links to prevent following malicious symlinks to sensitive directories.
- **XML escape in plist** — `buildPlist()` escapes label, projectRoot, and command arguments to prevent XML injection in launchd scheduler config.
- **`health/handler.ts`** — replaced direct `node:fs` imports with `countLogFiles()` from infrastructure logger.

### Changed

- **`matchGlob` → `Bun.Glob`** — replaced prefix-based glob matching with real glob matching via `Bun.Glob`.
- **Silent mode** — replaced `console.log = () => {}` mutation with `renderer.setSilent()` flag at the render layer.
- **Dispatch maps** — replaced `switch` statements with `Record<string, Handler>` dispatch maps in `mutations.ts` and `rollback.ts`.
- **`process.exit()` → `throw CommandError`** — all handler `process.exit(1)` calls replaced with `throw CommandError(message, suggestion)`, caught at the parser boundary. Improves testability and cleanup guarantees.
- Updated `docs/how-to-add-assistant.md` to reflect current `destination: {project, global?}` structure.

### Added

- `CommandError` class in `application/commands/types.ts` for structured handler errors with optional suggestion.
- `PathTraversalError` and `safeResolve()` exports from `@infrastructure/fs`.
- `countLogFiles()` in `@infrastructure/logger`.
- Security tests for path traversal protection (4 tests) and symlink skipping (2 tests).

---

## [0.6.13] — 2026-06-18

### Added

- **`forge source edit`** — new subcommand to edit an existing source configuration interactively, with pre-filled values via `configureSource(existing)`.
- **`forge uninstall`** — new command that removes the `.crucible` directory, uninstalls the scheduler, and deletes all synced files (with confirmation prompt).
- **`forge init --force`** — new `--force` flag to overwrite existing configuration during re-initialization.
- **`forge source list`** — now displays advanced source options (layout, include, exclude, map) when configured.
- **`forge status`** — now shows sync strategy settings (source/local conflict strategies, backup) in the config context display.
- `removeCrucibleDir()` infrastructure function for safe `.crucible` directory removal.

### Fixed

- Fixed test isolation: uninstall handler test no longer mocks `node:fs/promises` globally (mocks at infrastructure boundary instead), which was causing flaky failures in git cache cleanup tests.

---

## [0.6.12] — 2026-06-18

### Added

- **`forge config show`** — new subcommand that prints the current configuration: project info, assistants (with enable/disable status), sources (with type-specific fields and advanced options), sync settings (with `(default)` markers), and schedule (with human-readable cron description).

---

## [0.6.11] — 2026-06-18

### Changed

- **Source edit pre-fills existing values** — editing a source in `forge config` now shows current url, branch, path, layout, include, exclude, and map as defaults instead of blank prompts.
- **Advanced source options gate defaults to Yes** when editing a source that already has layout, include, exclude, or map configured.
- **Current value hints** in source layout select and sync settings selects show `(current)` next to the active option.

---

## [0.6.10] — 2026-06-18

### Added

- **Sync settings wizard** — new "Sync settings" section in `forge config` and "Configure sync settings?" gate in `forge init` exposing all 4 sync options: source conflict strategy, local conflict strategy, backup, and keep-local.
- **Shared sync prompt** — `promptSyncSettings()` in `shared/sync.prompt.ts` reusable across init and config commands.

---

## [0.6.9] — 2026-06-18

### Added

- **Source layout override** — `layout` field on source config (`auto`, `canonical`, `pre-structured`) to explicitly control how source files are interpreted instead of relying on auto-detection.
- **Advanced source options wizard** — interactive prompt gate "Configure advanced source options?" during `forge init`, `forge config`, and `forge source add` that exposes layout selection, include/exclude patterns, and map prefix.

### Changed

- Renamed internal filter gate to unified "advanced source options" gate covering layout + filtering in one flow.

---

## [0.6.8] — 2026-06-17

### Added

- **Source filtering** — `include` and `exclude` glob patterns on source config to control which files are synced (e.g. `include: ["skills/**"]` to sync only skills from a large repo).
- **Source mapping** — `map` field on source config to prepend a virtual directory prefix, allowing flat sources to be placed into canonical structure (e.g. `map: "skills"` turns `SKILL.md` into `skills/SKILL.md`).
- **`loadSourceFiles()`** — new infrastructure function encapsulating the full source pipeline (load → collect → filter/map), keeping command handlers clean.

---

## [0.6.7] — 2026-06-11

### Changed

- **Design doc cleanup** — marked `docs/forge-v0.1` through `v0.5` as ✅ implemented, updated `forge-v0.6.md` with shipped status for logging, health, README, CONTRIBUTING, and LICENSE.
- **Monorepo design docs** — added status annotations to `design/crucible-architecture.md`, `crucible-first-cli.md`, and `crucible-project-structure.md` noting stale references (binary name, config path, Go rewrite) while preserving content as historical record.

---

## [0.6.6] — 2026-06-11

### Added

- **MIT License** — `LICENSE` file and `license` field in `package.json`.
- **CONTRIBUTING.md** — setup, testing, architecture overview, code style, and commit conventions.

---

## [0.6.5] — 2026-06-10

### Changed

- **TargetMapping destination** — `destination` is now a `{project, global?}` object instead of a plain string, supporting separate project and global paths per assistant mapping.
- **Global destination fallback** — resolver falls back to `project` path when `global` is not defined, so only mappings with genuinely different global paths need a `global` field.
- **Global mode state** moved to `domain/scope/` — `isGlobalMode`/`setGlobalMode` live in domain, resolver reads scope directly instead of threading a parameter through all functions.
- **Cline global paths** — use `~/Cline/Rules/` and `~/Cline/Workflows/` per official Cline docs.
- **Windsurf rules** — project-only (global rules is a single file, not a directory).
- Updated all assistant definitions (Claude Code, Cursor, Windsurf, Copilot, Cline) with correct project/global paths.
- Updated resolver tests, layout, reader, and registry to use new `destination.project` accessor.

### Fixed

- **Health report** — renamed misleading "Config drift" label to "Sync drift" (it checks synced files, not config).

---

## [0.6.4] — 2026-06-10

### Added

- **`forge source` command** — manage sync sources from the CLI:
  - `forge source list` — show configured sources with type, detail, and synced file counts.
  - `forge source add` — add a new source interactively (reuses shared prompts).
  - `forge source remove` — remove a source with optional cleanup of synced files and sync state.
  - Running `forge source` with no subcommand defaults to `list`.
- **Source cleanup on remove via `forge config`** — when removing a source through the config editor, now prompts to clean synced files too.
- **Shared source cleanup utilities** (`shared/source.cleanup.ts`) — `getFilesForSource`, `countFilesForSource`, `removeSourceFromState`, `deleteSourceFiles` used by both `forge source remove` and `forge config` source section.
- Unit tests for source cleanup utilities and source handler.
- E2E tests for `forge source list`, `forge source add`, and `forge source remove` (split into `e2e/commands/source/`).

### Fixed

- Flaky report history test — check entry ordering instead of absolute last position.
- Config source section test missing `loadSyncState`/`writeSyncState` mocks after cleanup feature was added.

---

## [0.6.3] — 2026-06-09

### Added

- **`forge health` command** — SLI dashboard showing last sync, sync frequency, sync drift, source reachability, active assistants, log and report stats.
- **Sync Reports** — every `forge sync` now produces a `SyncReport` written to `~/.crucible/forge/reports/`:
  - `latest.json` — always the most recent sync result.
  - `history/YYYY-MM-DD-HHmmss.json` — retained for 30 days (matches log rotation).
- **`SyncReport` domain type** (`domain/sync/report.ts`) — captures timing, file counts (synced/skipped/conflicts/errors), drift details, and success status.
- **`infrastructure/report` module** — report writer, reader, and 30-day rotation.
- E2E tests for `forge health` and sync report generation.
- Unit tests for `buildSyncReport`, report service, and `forge health` handler.

### Changed

- **Extracted `resolveForgeCommand`** from 3 copies into `application/commands/shared/resolve-command.ts`.
- **Extracted date formatters** (`formatTimeAgo`, `formatDateTime`, `formatShortDateTime`) into `domain/format/` — removed duplicates from status/display, health/handler, scheduler/handler, status/handler.
- **SyncReport conflicts count** now correctly counts skipped-due-to-conflict files instead of always 0.

---

## [0.6.2] — 2026-06-09

### Added

- **`forge init` — offer to install scheduler** after setting a schedule during init wizard.
- **`forge config` scheduler section — offer to install scheduler** immediately after setting a schedule.
- **`forge status` — rich context when no sync state exists:**
  - Shows assistants, sources, schedule, and scheduler install status.
  - Smart hints based on state: next auto-sync time, missing scheduler install, no sources, or manual sync suggestion.
- **`forge scheduler install` — warn if no sources configured** (scheduler would have nothing to sync).

### Changed

- **`forge sync` no-source error** now suggests `forge config` (not `forge init`) when config already exists.

### Fixed

- Log level filtering test now handles large log files without false failures.

---

## [0.6.1] — 2026-06-09

### Added

- **`debugCommandHook`** — program-level `preAction` hook that logs every command invocation with its name and options at debug level. Automatic coverage for all current and future commands.

### Changed

- **Structured logging injected across all commands and source loaders.**
  - `forge init` — logs config creation with assistants, sources, and schedule.
  - `forge config` — logs config updates and missing-config warnings.
  - `forge scheduler` — logs install, uninstall, schedule changes, and errors.
  - `forge status` — logs drift check results at debug level.
  - Git source loader — logs clone vs fetch, cache state at debug level.
  - Local source loader — logs path resolution and missing-path errors.

---

## [0.6.0] — 2026-06-09

### Added

- **Structured logging via pino** — all sync events are written as JSON lines to `~/.crucible/forge/logs/forge-YYYY-MM-DD.jsonl`.
- `FileLogger` interface with `error`, `warn`, `info`, `debug`, `trace` methods and structured data support.
- `--log-level <level>` program option (silent, error, warn, info, debug, trace) — controls file log verbosity.
- `setLogLevel` / `getLogLevel` module state with `preAction` program hook.
- Date-based log files with automatic rotation (deletes files older than 30 days).
- `readRecent()` reads across the last 5 daily log files for `forge scheduler status`.
- 8 unit tests for file logger (interface, state, writing, reading, filtering, rotation).

### Changed

- Replaced custom plain-text `SchedulerLogger` with pino-based `FileLogger`.
- Log path moved from `~/.crucible/logs/scheduled/forge.sync.log` to `~/.crucible/forge/logs/`.
- Sync handler now logs key events: start, resolve, conflicts, completion, errors.

---

## [0.5.1] — 2026-06-09

### Added

- **Hybrid source layout** — sources can now mix canonical files (`rules/`, `skills/`) with assistant-specific directories (`.claude/`, `.cursor/`, etc.). Canonical files are transformed and distributed to all enabled assistants; pre-structured files are copied as-is to their original paths.
- `SOURCE_LAYOUTS.HYBRID` layout type, auto-detected when both patterns are present.
- `partitionByLayout()` splits source files for independent resolution.
- 3 unit tests for hybrid resolver, 3 for `partitionByLayout`, 2 e2e tests for mixed sources.

---

## [0.5.0] — 2026-06-09

Milestone: **"Smart Sources"** — pre-structured source layouts, global config support.

### Added

- **Pre-structured source layout** — sources containing assistant-specific directories (`.claude/`, `.cursor/`, `.windsurf/`, `.github/`, `.cline/`) are auto-detected and copied as-is without transforms.
- **Layout auto-detection** — `detectSourceLayout()` classifies sources as `canonical` or `pre-structured` based on top-level directory names. No config field needed — forge always does the right thing.
- **Global config (`--global`)** — `forge --global <command>` operates on `~/.crucible/forge.config.yaml` and syncs to `~/`.

### Changed

- `collectFiles()` now includes known assistant dot-directories (`.claude/`, `.cursor/`, etc.) at source root.
- **Resolver encapsulation** — `resolveTargets()` auto-detects layout and dispatches via `Record<SourceLayout, ResolverFn>` map. Sync handler calls one function with zero layout knowledge.
- `SOURCE_LAYOUTS` const object replaces string literals; `SourceLayout` type derived from it.
- Program-level options and hooks extracted to `application/program.ts` + `application/hooks.ts`.

---

## [0.4.5] — 2026-06-03

### Added

- **Cron validation in config schema** — `sync.schedule` is now validated via zod refine on config load. Invalid cron expressions are rejected at parse time with a clear `"Invalid cron expression"` error, not just at scheduler install.
- 3 e2e tests for `forge sync --silent` (no output on success, files still synced, non-zero exit on missing config).
- 4 unit tests for cron schedule validation in config schema.

---

## [0.4.4] — 2026-06-03

### Added

- **Next run display** in `forge scheduler status` — shows the next scheduled run date/time calculated from the cron expression (via `cron-parser`).
- **30-day log rotation** — scheduled sync runs (`--silent`) automatically prune log entries older than 30 days after each run.

### Dependencies

- Added `cron-parser@5.5.0` for next cron occurrence calculation.

---

## [0.4.3] — 2026-06-03

### Changed

- **Native OS scheduler backend** — replaced `Bun.cron` with direct OS-level job registration. No runtime dependency on `bun` binary.
  - **macOS**: launchd plist in `~/Library/LaunchAgents/` with `StartCalendarInterval` for fixed times, `StartInterval` for intervals
  - **Linux**: crontab entry with comment markers for clean install/uninstall
  - **Windows**: Task Scheduler via `schtasks.exe` with cron-to-schedule mapping (daily, weekly, minute/hour intervals)
- **Self-registering scheduler registry** — each platform scheduler lives in its own file and registers itself. Adding a new platform requires zero changes to existing code.
- Scheduler command is now passed as a full string from the application layer — infrastructure schedulers are command-agnostic.
- Removed `worker.ts` — scheduler no longer needs a separate worker script.
- **macOS**: use `launchctl bootstrap/bootout` instead of deprecated `load/unload`.
- **macOS**: use `process.getuid()` instead of spawning `id -u`.

### Fixed

- **Compiled binary scheduler install** — `dist/forge scheduler install` no longer fails with "Failed to resolve path". The job runs the forge binary directly instead of requiring a `.ts` worker file.
- **Crontab reinstall orphan bug** — `install` now removes both the marker comment and the command line below it, preventing orphan entries on schedule update.
- **Launchd step value crash** — cron expressions like `*/5 * * * *` now correctly use `StartInterval` instead of producing invalid plist XML.
- **Paths with spaces** — crontab entries now quote `projectRoot`, schtasks quotes all command arguments.

---

## [0.4.2] — 2026-06-03

### Added

- **Interactive `forge scheduler`** — running with no subcommand shows current status, then offers an action menu (install / uninstall / change schedule / done) with a "anything else?" loop. Status refreshes after each action.
- **Cron preview + confirm** — `promptSchedule()` now shows a human-readable description after input (e.g. `→ At 09:00, only on Monday`) and asks to confirm before saving. Declines loop back to re-enter.
- CLI parser now supports parent action + subcommands simultaneously (parent runs when no subcommand given).
- 4 unit tests for interactive scheduler menu.

### Fixed

- Install output no longer shows misleading "registered" warning before the actual install attempt.

---

## [0.4.1] — 2026-06-03

### Added

- **Scheduler section in `forge config`** — set, change, or clear the `sync.schedule` cron expression interactively.
- **Schedule prompt in `forge init`** — optional step after sources to configure automatic sync schedule.
- **Shared `promptSchedule()`** — reusable cron input prompt with inline validation via `Bun.cron.parse()` and human-readable preview via `cronstrue`. Context-aware: shows current value when editing, example when new.
- 6 unit tests for the scheduler config section.

---

## [0.4.0] — 2026-06-03

Milestone: **"Auto-Pilot"** — scheduled sync via OS-level cron, `forge scheduler` commands, unattended error logging.

### Added

- **`forge scheduler install`** — registers an OS-level cron job via `Bun.cron` (launchd on macOS, crontab on Linux, Task Scheduler on Windows).
- **`forge scheduler uninstall`** — removes the registered scheduled task.
- **`forge scheduler status`** — shows whether the scheduler is installed, the schedule description, last run info, and log path.
- **Subcommand support** in CLI parser — `CommandDefinition` now supports optional `subcommands[]` array, handled by Commander.
- **`--silent` flag** on `forge sync` (optional) — suppresses all console output for unattended/scheduled runs. Errors still cause non-zero exit.
- **`sync.schedule`** config field — optional cron expression (e.g. `"0 9 * * 1"`) for automatic sync.
- **Scheduler infrastructure** — `Bun.cron` OS-level API with worker script (`scheduled()` handler), cross-platform out of the box.
- **File logger** — `infrastructure/logger/` writes timestamped log entries (`[ts] LEVEL | message`) to `~/.crucible/logs/scheduled/forge.sync.log`.
- **Cron validation** via `Bun.cron.parse()`, **human-readable descriptions** via `cronstrue`.
- **Shared messages** — `noConfig`/`noConfigHint` extracted to `shared/messages.ts`, reused across sync, status, and scheduler.
- 6 unit tests (cron + logger) + 6 e2e tests (scheduler commands).

---

## [0.3.11] — 2026-06-02

### Added

- **`keep_local: false` file cleanup** — when `sync.keep_local` is `false` in config, files tracked in sync state but no longer present in any source are deleted on sync. Default remains `true` (keep stale files).
  - `DELETED` status added to `SYNC_FILE_STATUSES` for display.
  - Stale file detection compares sync state keys against resolved target paths.
  - 3 unit tests + 4 E2E tests for keep_local behavior (default keep, explicit delete, dry-run, still-in-source).
- **Rich `forge status` output** — status now fetches remote sources and compares with local state using `detectFullDrift()`:
  - `↓` remote updated — source changed, local unchanged
  - `✗` conflict — both local and remote changed
  - `+` new in source — file added to source since last sync
  - `-` removed from source — file no longer in any source
  - Falls back gracefully to simple drift detection when sources are unavailable.
  - 8 unit tests for `detectFullDrift()`.
- **Strategy banner** in `forge sync` output — shows active source and local conflict strategies before file list.
- **Summary counters** in sync output for deleted, skipped, and error counts.

### Changed

- `forge sync` output message uses `file(s)` instead of `files` for consistency.
- `displayPlan()` now accepts `SyncConfig` for strategy banner rendering.
- `DRIFT_STATUSES` extended with `remote_updated`, `conflict`, `new_in_source`, `removed_from_source`.
- Drift renderers in `infrastructure/cli/renderer.ts` extended for all new statuses.

---

## [0.3.10] — 2026-05-22

### Added

- **`forge status`** — new command showing drift between last sync state and current filesystem.
  Reads `sync-state.json`, hashes each tracked file on disk, and displays per-assistant drift grouped by status.
  - `✓` in sync — file unchanged since last sync
  - `✗` locally modified — disk hash differs from stored hash
  - `-` deleted — file removed from disk
- **Drift detection** (`domain/sync/drift.ts`) — pure function `detectDrift()` comparing sync state hashes against disk content. Returns `DriftSummary` with `in_sync`, `modified`, or `deleted` per file.
- **`DRIFT_STATUSES`** const object with derived `DriftStatus` type.
- **`formatTimeAgo()`** — human-readable relative time for last sync display.
- 7 unit tests for drift detection, 13 unit tests for status handler/display, 6 E2E tests covering never-synced, all-in-sync, modified, deleted, mixed drift, and missing config.

### Changed

- **DDD layering cleanup** — removed direct `node:fs` usage from application handlers:
  - `readFileContent()` and `readDiskContents()` moved to `infrastructure/fs/reader.ts`.
  - `sync/handler.ts` now uses `readFileContent` from `@infrastructure/fs` instead of `existsSync`/`readFile`.
- **`resolveAssistantByPath()`** added to `domain/assistants/registry.ts` — derives assistant from `targetMappings.destination`, replacing hardcoded path prefixes.
- **Drift renderers** moved from status handler to `infrastructure/cli/renderer.ts` (consistent with `syncStatusRenderers`).
- **Status handler split** — `handler.ts` is now a thin orchestrator; display logic lives in `display.ts`.

---

## [0.3.9] — 2026-05-22

### Added

- **Local conflict strategy** (`domain/sync/conflict.ts`) — detects when a locally modified file also changed remotely since last sync. Three strategies:
  - `remote-wins` (default): overwrite local changes
  - `local-wins`: skip the file, keep local edits
  - `error`: abort sync with conflict details
- **Backup support** — when `sync.backup: true` (default) and `remote-wins` overwrites a locally modified file, a `.bak` copy is created before overwriting.
- **`LocalConflictError`** — custom error with structured `conflicts` array for batch reporting.
- **`detectLocalConflict()` + `resolveLocalConflict()`** — pure domain functions using sync state hashes for three-way comparison (local vs stored vs remote).
- **`skipped` sync file status** — files kept by `local-wins` render with `⊘` indicator.
- 5 unit tests for conflict detection/resolution, 9 E2E tests covering all strategies, backup on/off, and non-conflict edge cases.

### Changed

- **Const object pattern for all domain literals** — `SYNC_FILE_STATUSES`, `MUTATION_TYPES`, `CONFLICT_ACTIONS` replace bare string unions. Renderer, handler, mutations, and rollback all use computed keys.
- **`buildPlan` refactored** — extracted `classifyExisting()` and `processTarget()` as hoisted closured functions, reducing nesting in the main loop.
- All `mock.module('@infrastructure/config')` stubs now include `loadSyncState` to prevent Bun mock leak across test files.
- Removed unused `SyncPlan` and `SyncResult` types.

---

## [0.3.8] — 2026-05-21

### Added

- **Source conflict resolution** (`domain/sync/merge.ts`) — pure function `resolveSourceConflicts()` deduplicates targets when multiple sources produce the same `targetPath`.
  - Strategies:
    - `last-wins`: later source wins
    - `first-wins`: earlier source wins
    - `error`: throw with conflict details
- **`SourceConflictError`** — custom error with structured `conflicts` array listing all colliding paths and their sources.
- **Sync handler integration** — `runSync` now applies `source_conflict_strategy` (from config or default `last-wins`) between fetch and plan phases. Strategy `error` aborts sync with clear error message.
- 11 unit tests covering all three strategies, edge cases (same-source duplicates, order preservation).
- **E2E: source conflict tests** (`e2e/commands/sync/conflicts.test.ts`) — 5 tests covering last-wins (default + explicit), first-wins, error strategy, and non-conflicting multi-source sync.
- **E2E: rollback tests** (`e2e/commands/sync/rollback.test.ts`) — 3 tests covering rollback of written files on mutation failure, cleanup of new files, and error reporting.
- **`buildConfigYaml` extended** — supports `localSources[]` (multiple local sources) and `sync` config block for E2E test setup.

---

## [0.3.7] — 2026-05-21

### Added

- **Source naming prompt** — `promptNewSource()` now asks for a source name during init/config with smart defaults (`default` for first, `source-N` for subsequent). Validates against duplicates.
- **Sync config block** — new `sync` section in project config schema supporting `source_conflict_strategy`, `local_conflict_strategy`, `backup`, and `keep_local`. All fields optional with sensible defaults.
- **Const object literals for strategies** — `SOURCE_CONFLICT_STRATEGIES` and `LOCAL_CONFLICT_STRATEGIES` as single source of truth, replacing repeated string literal unions. Zod schema derives enums from these objects.

### Changed

- `promptNewSource()` signature simplified — removed redundant `existingCount` param, reuses `placeholder()` for default value.

---

## [0.3.6] — 2026-05-21

### Added

- **Sync state** (`sync-state.json`) — SHA-256 content hashes written to `.crucible/sync-state.json` after each successful sync. Domain types + helpers in `domain/sync/state.ts`, infrastructure read/write in `infrastructure/config/state.ts`.
- **`sourceName` on `ResolvedTarget`** — each resolved target now carries its source name for sync state tracking. `resolveTargets()` accepts optional `sourceName` parameter.
- **`buildSyncState()`** — pure domain function that builds `SyncState` from resolved targets.
- **Sync handler writes state** — `executePlan()` now builds and persists sync state, and uses its `lastSync` timestamp for config update.

### Fixed

- All `mock.module('@infrastructure/config')` test stubs now include `writeSyncState` to prevent Bun test runner cross-file mock conflicts.

---

## [0.3.5] — 2026-05-21

### Changed

- **Removed global/project config merging** — global and project configs are now fully independent scopes (per v0.5 design). Deleted `mergeConfigs()`, `GlobalConfig` type, and `defaults` wrapper from global schema. Global config now uses the same schema as project config.
- **Simplified IOContext** — removed `globalConfig` field. `buildContext()` only loads project config.
- **Sync handler** — no longer merges configs; uses `projectConfig` directly with explicit "no config" error when missing.

### Removed

- `domain/config/merge.ts` + `merge.test.ts` — config merging logic (15 tests removed).
- `loadGlobalConfig()` and `getGlobalConfigPath()` from config infrastructure barrel — will be re-added when `--global` flag is implemented.

---

## [0.3.4] — 2026-05-20

### Added

- **E2E testing framework** (`e2e/framework/`) — replaced monolithic `helpers.ts` with focused modules: `spawn.ts` (PTY session), `run.ts` (non-interactive runner + per-command helpers), `keys.ts` (terminal constants), `config.ts` (config reader), `constants.ts` (CLI entry, timeout), `git.ts` (`createBareRepo` for git source tests).
- **E2E fixtures module** (`e2e/fixtures/`) — reusable test data builders: `buildConfigYaml()` (local + git sources), `writeConfig()`, `setupLocalSync()`, `writeSourceTree()`, `readTarget()`, and sample content constants (`RULE_WITH_PATHS`, `SKILL_DEPLOY`, etc.).
- **Sync e2e tests** — 26 tests across 4 files:
  - `local.test.ts` — core sync flow: placement, dry-run, idempotency, update detection, multi-assistant, empty source
  - `transforms.test.ts` — per-assistant transform coverage: cursor (rename + frontmatter), copilot (rename + frontmatter), windsurf (frontmatter only), claude-code (passthrough), no-frontmatter passthrough
  - `git.test.ts` — git source via local bare repo: skills sync, transforms, custom branch
  - `edge-cases.test.ts` — missing config, no sources, disabled assistants, nonexistent path, spaces in filenames, nested dirs, 50-file performance (with real file count verification)
- **v0.5 design doc** (`docs/forge-v0.5.md`) — "Smart Sources": pre-structured source support, layout detection, passthrough mode for shared repos with assistant-specific directories.

### Changed

- **E2E test restructure** — moved tests from `e2e/` root to `e2e/commands/` with command-specific subfolders. Deleted old `helpers.ts`. Consolidated `runConfigSession` and `runInitSession` into `framework/run.ts`.

### Fixed

- **Transform self-registration** — transforms were never loaded at runtime because `@domain/transforms` barrel (with side-effect imports) was not imported by `main.ts`. Added `import '@domain/transforms'` to `main.ts`.

---

## [0.3.3] — 2026-05-20

### Added

- **Sync handler unit tests** — 18 tests covering `validateConfig`, `buildPlan`, `displayPlan`, `executePlan`. Tests use real filesystem for `buildPlan` (temp dirs) and mock infrastructure boundary for renderer/fs/config/io.
  Covers: new/update/no_change/error statuses, mixed file sets, per-file error recovery, dry-run rendering, rollback on failure, config write skip when null.

---

## [0.3.2] — 2026-05-20

### Changed

- **Parallel source fetching** — all sources are fetched concurrently via `Promise.allSettled`, then resolved sequentially. Failed sources are reported but don't block others.
- **Per-file error handling** — `buildPlan` catches errors per target file (e.g. permission denied, binary read failure). Failed files get `status: 'error'` and are excluded from mutations. Error count shown in summary.
- **`SyncFileStatus` type** — new `'error'` status added to `SyncFileSummary`, rendered with red `✗` in output.
- Spinner removed from fetch phase (parallel fetching renders status after all sources complete).

---

## [0.3.1] — 2026-05-20

### Changed

- **Sync handler messages extracted** — all user-facing strings moved to `sync/messages.ts`, consistent with init/config pattern.
- **Sync handler split into focused functions** — `runSync` is now a thin orchestrator calling `validateConfig`, `fetchAndResolve`, `buildPlan`, `displayPlan`, `executePlan`. Each function has a single responsibility and typed inputs/outputs.

---

## [0.3.0] — 2026-05-20

### Milestone — "Sync Solid"

*See `docs/forge-v0.3.md` for design.*

---

## [0.2.0] — 2026-05-20

### Milestone — "Config Control"

### Added

- **`forge config`** — interactive config editor with registry-driven section select loop. Each config section (assistants, sources) is a self-contained editor registered via self-registration pattern. The handler is generic — zero changes needed when adding new sections.
- **Multi-source support** — `source:` becomes `sources:` (array). Auto-migration wraps existing single source. Init gains "Add another source?" loop with auto-naming.
- **Sync handler iterates all sources** — `forge sync` pulls and resolves files from every configured source.
- **Shared prompts** — assistant detection+multiselect and source type+configure extracted to `commands/shared/`, reused by both init and config.

### Changed

- **Self-registering transformer pipeline** — replaced string-based `transform`/`contentTransform` fields with `transforms: TransformStep[]` array. Each transformer is a self-contained module in `domain/transforms/<name>/` with `TransformContext` pipeline (`{filename, content}` in → out). No closed type union — fully open for extension.
- **Self-registering modules across the board** — commands, assistants, config sections, source loaders, source schema, and transformers all use the same mutable-registry + side-effect-import pattern. Adding a new variant requires only creating a file and a barrel import.
- **Security hardening on transformers** — rename rejects path separators in params; frontmatter-rename uses `escapeRegExp` and rejects newlines to prevent YAML injection.
- **Dynamic source config schema** — `sourceConfigSchema` built from `loadersRegistry` at import time instead of hardcoded discriminated union.
- **Prettier replaces @stylistic/eslint-plugin** — formatting fully delegated to Prettier, ESLint handles code quality only.

### Documentation

- `docs/how-to-add-command.md`
- `docs/how-to-add-assistant.md`
- `docs/how-to-add-config-section.md`
- `docs/how-to-add-transformer.md`

**Dropped from earlier v0.2 plans:** `forge config set/show/diff/promote`, `forge update`, config layers (local/project/global).

---

## [0.1.9] — 2026-05-06

### Added

- **Local path validation at configure time** — the local source loader now validates the path inline (before the wizard exits): empty → re-prompts with "Path is required"; path doesn't exist → "Directory not found"; path is a file → "Path exists but is not a directory". Uses `~` expansion consistent with `load()`.
- **Git source connectivity check** — after collecting URL/branch/subdirectory, a spinner runs `git ls-remote --exit-code <url> refs/heads/<branch>` with a 10s timeout and `ConnectTimeout=5` for SSH. On success: "Source verified". On failure: warning with the error detail — source is still saved, user can fix access and verify with `forge sync --dry-run`.
- `GIT_TERMINAL_PROMPT=0` applied to all git operations to prevent interactive credential prompts.
- Exported `validateLocalPath` and `verifyGitSource` for direct unit testing.
- `log` (clack inline logging) added to `@infrastructure/cli/prompts` barrel.
- 5 new unit tests: `validateLocalPath` (empty, valid, not-found, file, ~ expansion); `verifyGitSource` (success, failure).

---

## [0.1.8] — 2026-05-06

### Fixed

- **Recursive file check for directory detection** — replaced the shallow entry-count check with a recursive `hasAnyFile()` scan. A directory is only detected if it contains at least one non-hidden *file* anywhere in its tree. Empty subdirectories (e.g. `~/.claude/skills/` auto-created by Claude Code on first launch) no longer falsely trigger detection.
- Removed misleading item-count label from directory evidence (was `".claude/ found (1 items)"`, now `.claude/ found`).
- 2 new unit tests: empty-subdirectory non-detection, nested-file detection.

---

## [0.1.7] — 2026-05-06

### Changed

- **Config-exists check moved before scan** — `forge init` now aborts immediately if `.crucible/forge.config.yaml` already exists, before the detection spinner even starts. No wasted work.
- **Conditional outro** — if no source was configured, the outro now reads *"Done. Add a source to .crucible/forge.config.yaml to enable sync."* instead of the misleading sync hint.
- **Warning on zero assistants** — if the user confirms the multiselect with nothing selected, a warning is shown: *"No assistants selected — edit .crucible/forge.config.yaml to add some later."* Config is still written.
- **Global detection hint shows actual path** — the multiselect hint for globally detected assistants now shows the evidence path (e.g. `~/.claude/ found (3 items)`) instead of the generic `"detected globally"`.
- 2 new unit tests: abort-before-scan, no-assistants warning.
- 2 new e2e tests: no-assistants warning output, no-source outro output.

---

## [0.1.6] — 2026-05-06

### Changed

- **Empty directories are no longer detected** — a directory must contain at least one non-hidden item to count as evidence. An empty `~/.claude/` or `.cursor/` is treated as an install artifact, not active configuration.
- Files are unaffected — their existence alone is still a valid detection signal.
- Updated scanner unit tests: empty-dir test now expects `detected: false`; 1 new unit test for empty global dir; non-empty dir tests now explicitly write a file.
- 1 new e2e test: empty `.cursor/` dir does not pre-select Cursor in the multiselect.

---

## [0.1.5] — 2026-05-06

### Changed

- **Global assistant detection** — `scanForAssistants` now checks `~/`-prefixed paths against HOME in addition to project paths. Each assistant definition includes global dirs/files sourced from research.
- **Scope-aware hint in multiselect** — detected assistants now show `"detected"` (project) or `"detected globally"` depending on where they were found. Project scope wins if both match.
- Updated detection paths per research, removing overly generic signals:
  - Claude Code: adds `~/.claude/` global dir; removes redundant sub-dirs
  - Cursor: adds `.cursorrules` (legacy) + `~/.cursor/mcp.json` (global, user-configured MCP)
  - Windsurf: adds `~/.codeium/windsurf/` global dir; removes redundant sub-dirs
  - Copilot: replaces generic `.github/` dir with `.github/instructions/` + adds `~/.copilot/`; `AGENTS.md` excluded (too generic — all tools support it)
  - Cline: adds `~/.cline/` global dir
- `scanForAssistants` is now synchronous (was `async Promise<>`)
- `DetectionResult` gains `scope?: 'project' | 'global'`
- e2e tests set `HOME=cwd` for the spawned process to isolate from real user global configs
- 5 new scanner unit tests covering global path resolution, scope field, and project-wins-over-global precedence

---

## [0.1.4] — 2026-05-06

### Changed

- **`SourceLoaderEntry` gains `configure()` method** — each source loader now owns its own wizard prompts. Adding a new source type requires only creating a new file in `infrastructure/source/<type>/` with `alias`, `label`, `configure`, and `load`. No changes to `init` handler or any command.
- **`init` handler is now source-type agnostic** — replaced `sourceConfigurators` map with a single `getSourceLoader(type).configure()` call. The handler has zero knowledge of git/local prompt details.
- Each source dir split into focused files: `messages.ts` (prompt strings), `loader.ts` (implementation), `index.ts` (barrel)
- `GIT_SOURCE_MESSAGES` exported from `infrastructure/source/git/messages.ts`
- `LOCAL_SOURCE_MESSAGES` exported from `infrastructure/source/local/messages.ts`
- `DEFAULT_SOURCE_NAME` moved to `infrastructure/source/constants.ts`, re-exported from barrel
- Removed `source.git`, `source.local`, `source.defaultName` from `init/messages.ts`
- **Dir-per-assistant** in `domain/assistants/` — each assistant is now `<name>/index.ts` instead of `<name>.ts`, ready for future per-assistant files (transformers, schemas, etc.)
- Test files renamed: `index.test.ts` → `loader.test.ts` in each source dir; import directly from focused files
- Handler unit tests no longer know about source prompt message strings — mocks `configure()` directly

---

## [0.1.3] — 2026-05-06

### Changed

- **`forge init` assistant selection is now a single multiselect** — replaced per-assistant confirm prompts with one `multiselect` showing all assistants at once
- Detected assistants are pre-selected with a `"detected"` hint
- `prompts.multiselect` wrapper now supports `initialValues` (passed through to `@clack/prompts`)
- `SPACE` key constant added to e2e helpers
- Updated all unit and e2e tests for the new interaction model

---

## [0.1.2] — 2026-05-05

### Changed

- **`forge init` no longer overwrites existing config** — if `.crucible/forge.config.yaml` is found, the wizard aborts with a message pointing to `forge config` (coming in v0.2)
- Removed the "Overwrite existing config?" confirm prompt entirely
- Updated unit and e2e tests: removed overwrite tests, added abort-on-existing tests

---

## [0.1.1] — 2026-05-05

### Added

- **Local source type** — `forge init` now supports `type: local` sources (reads from a local directory, no network required)
- **Source-type select in init wizard** — instead of jumping straight to git URL, users now pick a source type first (`Git (SSH / HTTPS)` or `Local directory`)
- `getSourceLoaderOptions()` helper on the source barrel — populates the select from the loader registry; adding a new source type requires no handler changes
- `label` field on `SourceLoaderEntry` for display in the select prompt
- Unit tests for `localLoader` and `getSourceLoaderOptions`

---

## [0.1.0] — 2026-05-05

### Added

- `forge init` wizard — scans for existing AI configs, prompts per-assistant, writes `.crucible/forge.config.yaml`
- `forge sync` — pulls from a single git source, places files into correct assistant paths
- `forge sync --dry-run` — previews what would change without writing
- Auto-target resolution for Claude Code, Cursor, Windsurf, Copilot, Cline
- File transforms: `.md → .mdc` (Cursor), `.md → .instructions.md` (Copilot)
- SHA-based file change detection (no unnecessary rewrites)
- Git source support (SSH + HTTPS), shallow clone with temp-dir caching
- Global + project config merge (`~/.crucible/forge.config.yaml` + `.crucible/forge.config.yaml`)
- Single binary build via `bun build --compile`
- Full unit + e2e test suite (Bun test runner + PTY-based e2e)
