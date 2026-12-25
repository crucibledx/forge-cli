---
id: "0008"
title: "Codex as a delivery target"
status: approved
scope: project
target_repos: [forge-cli]
assets: needed
size: mission
idea_issue: "crucibledx/forge-cli#184"
created: 2026-12-21
---

# 0008: Codex as a delivery target

> **Amendment (v0.11.0, [#203](https://github.com/crucibledx/forge-cli/issues/203); approved by merging its PR).** Every
> plugin load-check job, Codex's and the earlier Claude Code and Droid jobs, also runs on `macos-15` (arm64) and
> `windows-latest`, one matrix row per job and OS ([§8](#8-load-checks-on-macos-and-windows-v0110)). The required
> `native-macos` lane moves from Intel `macos-15-intel` to `macos-15` as well; Intel macOS keeps one smoke job that
> never blocks a merge. The network exception still allows only exact-pinned npm registry downloads; it now names the
> per-OS packages, and the Droid CLI that forge runs in the CLI-activation job is installed like Codex's. Rows
> AC-32–AC-34 are new; every other acceptance row is unchanged.
>
> **Amendment (v0.11.0, second, [#203](https://github.com/crucibledx/forge-cli/issues/203); approved by merging its
> PR).** On macOS the ten load-check jobs run in sequence as one matrix row on one `macos-15` runner instead of ten
> rows. GitHub could not reliably provide 11 required `macos-15` runners (its annotation: macOS arm64 capacity
> constraints). Coverage is unchanged and each job still passes or fails on its own
> ([§8](#8-load-checks-on-macos-and-windows-v0110)). Two required macOS jobs remain, down from 11: that row and
> `native-macos`. Linux and Windows keep one row per job. AC-32 and AC-33 are reworded; every other acceptance row is
> unchanged.
>
> **Amendment (v0.11.0, third, [#234](https://github.com/crucibledx/forge-cli/issues/234); approved by Nazar on
> 2026-12-24).** One macOS runner per PR: `native-macos`'s checks run first in the macOS load-check row, now
> `native-macos + plugin-load-check (all jobs, macos)`, and there is no separate `native-macos` job. On #230 GitHub
> never assigned that job a runner. Each check is still its own step and fails on its own, and `native-macos` is still
> one of the twelve required modules. The row's timeout is 15 minutes; every other lane keeps 10
> ([§8](#8-load-checks-on-macos-and-windows-v0110)). AC-32 is reworded; every other acceptance row is unchanged.
>
> **Amendment (v0.11.0, fourth, [#202](https://github.com/crucibledx/forge-cli/issues/202); approved by merging its
> PR).** Codex activation on Windows also works with npm's `codex.cmd`. Forge checks that the `.cmd` is npm's Codex
> shim, then runs the `codex.exe` the npm package bundles directly, never the `.cmd` or `codex.js` through Node.js
> ([§6](#6-codex-cli-activation), "npm's `codex.cmd` on Windows"). A Windows probe of Codex 0.179.0 answered the open
> question, and showed that relative `./` MCP commands with `cwd` behave as on Linux and macOS (Sources). The Windows
> `codex-target` row installs Codex with npm, so CI runs that path end to end ([§8](#8-load-checks-on-macos-and-windows-v0110)).
> AC-13, AC-22 and AC-34 are reworded; every other acceptance row is unchanged.
>
> **Amendment (v0.11.0, fifth; approved by Nazar in Slack 2026-12-25 12:46Z, move to another arm64 macOS version).**
> The required macOS row moved from `macos-15` to `macos-26` (arm64) after repeated hosted-runner capacity failures on
> `macos-15`; `macos-14` was retired by GitHub on 2026-11-02, so `macos-26` is the only other standard hosted arm64
> label ([§8](#8-load-checks-on-macos-and-windows-v0110), "macOS runner"). Its steps, their order, its 15-minute timeout
> and `macos-intel-smoke` are unchanged. AC-32 and AC-33 name the new label; every other acceptance row is unchanged.

Builds on [0003](0003-plugin-packages-and-delivery.md) (package, emitters, Droid CLI activation) and
[0007](0007-codex-plugin-sources.md) (Codex layouts as sources). Forge delivers plugins to Codex: a `codex` emitter
writes the Codex plugin tree, and after a committed `forge sync --global` forge installs it with the Codex CLI.
Codex installs plugins only under `$CODEX_HOME`, so delivery is user scope only.
Amends [0005](0005-compile-and-guardian.md) §9 (Codex delivery "at project scope" becomes user scope under
`$CODEX_HOME`; Nazar accepted this on #184) and the Codex part of 0003 §9's v0.10 row; both specs carry a note. 0005
chose project scope because Codex's skill listing drops user-scope skills first (rule 9); how Codex ranks plugin skills
is an open question, and the docs say so. Ships in v0.10.0 as five PRs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/crucibledx/assets/raw/457204cb752e5a15a1ffc30afcc0113c3bdd4d6a/forge/diagrams/dark/forge-codex-delivery.svg">
  <img alt="Codex delivery: the codex emitter writes a Codex plugin tree; forge copies it into a Codex-only marketplace root; after the sync commits, forge runs codex plugin marketplace add and codex plugin add, and Codex copies the tree under CODEX_HOME; forge only reads Codex's config.toml" src="https://github.com/crucibledx/assets/raw/457204cb752e5a15a1ffc30afcc0113c3bdd4d6a/forge/diagrams/light/forge-codex-delivery.svg">
</picture>

## Problem

Forge delivers one plugin source to Droid and Claude Code, and since v0.9.0 it reads Codex plugins. It cannot deliver
anything to Codex: `codex` is not a forge harness, and a user who also works in Codex copies skills into
`~/.agents/skills/` by hand and loses the lock, the report and updates.

Codex has a plugin system with a CLI (openai/codex `rust-v0.179.0`, `codex-rs/cli/src/plugin_cmd.rs`,
`marketplace_cmd.rs`): `codex plugin marketplace add|list|remove`, `codex plugin add|list|remove`, each with
`--json`. `plugin add` copies the plugin into `$CODEX_HOME/plugins/cache/<marketplace>/<plugin>/<version>/` and
enables it in `$CODEX_HOME/config.toml`. There is no project-scope install.

## Complete, don't compete

- Codex reads Claude Code's plugin layout and catalog itself, but nothing installs a forge plugin into Codex, and
  Codex's own marketplaces have no lock across harnesses.
- Forge keeps its promise (one source, one lock, every change listed per harness) and lets Codex own its config and
  install store: forge never writes `config.toml` or anything under `$CODEX_HOME`; the Codex CLI does.

## Goals

- `codex` is a built-in harness; `plugins:` entries with `scope: user` deliver to it.
- The Codex tree holds what Codex loads (skills, commands, MCP servers, hooks) in Codex's format; what Codex does not
  load is reported, never silently lost. A Codex-layout source reaches Codex byte-identical, with no portability lines.
- After each committed `forge sync --global`, Codex has exactly the delivered plugins from forge's marketplace,
  installed at the locked bytes, and retries converge after any failure.
- `forge sync --dry-run`, `forge plugin status` and `forge uninstall --global` cover Codex.

## Non-goals

- Project-scope Codex delivery (Codex has none), and loose-resource sync for Codex (`.agents/skills/`, `AGENTS.md`,
  `.codex/agents/`, `mcp_servers` in `config.toml`): a later spec.
- A Codex compile target (tool-name normalization, description caps, listing budget, guardian): its own issue. The
  Codex tree is emitted from the uncompiled package.
- Writing or merging Codex TOML, setting `bypass_hook_trust` or hook trust state, Codex login, Git marketplaces.
- Rules, agents, output styles, LSP servers and settings for Codex (none is a Codex plugin component; reported).
- Running a `.cmd`, `.bat` or `.ps1` on Windows, or starting npm's `codex.js` with Node.js: for npm's `codex.cmd`
  forge runs the bundled `codex.exe` (§6). An executable launcher on PATH, such as Bun's `.exe`, is run like any other
  executable, whatever it starts. Following other package managers' shims, such as pnpm's. (Load checks on macOS and
  Windows were a non-goal until the v0.11.0 amendment, §8.)

## Design

### 1. Harness

`src/domain/harnesses/codex/index.ts` registers `{id: 'codex', name: 'Codex'}` with detection `~/.codex/` and
`$CODEX_HOME` when set (user config only: in a project, `forge init` does not preselect Codex and a `.codex/` folder
prints `Codex plugins are delivered from ~/.crucible/forge.config.yaml`), no `targetMappings` (loose resources are
reported "not delivered" for Codex, as for any unmapped kind), `components: {}` and `plugin: {emit: 'codex', activate:
'codex-cli', scopes: ['user'], installNote}`.

- `HarnessPluginCapability` gains `scopes?: PluginScope[]` (absent: both) and `register` becomes optional. A harness
  without `register` gets no keyed settings and must set `activate` (a registry test enforces it). Claude Code and
  Droid are unchanged.
- **Scope gate.** `lockPlugins` gains the skip reason `user-scope-only` for a harness whose `scopes` excludes the run's
  scope; like the other reasons it is reported and never persisted. For a `scope: project` plugin whose `harnesses`
  lists `codex` explicitly, the plan and report print `Codex: plugins are delivered at user scope only; move <name>
  to ~/.crucible/forge.config.yaml`; when `codex` is only a default target (no `harnesses`), `--dry-run` and `forge
  plugin status` print `Codex: project plugins are not delivered (user scope only)` once, and sync reports stay
  silent. Neither is an error.
- **Ids.** `PLUGIN_HARNESSES` gains `CODEX: 'codex'`; `CODEX_DIALECT` stays `'codex'`. Every
  `Record<PluginHarnessId, …>` gains a `codex` entry or becomes `Partial`: `VENDOR_NAMESPACES.codex` is `com.openai`
  (the key Codex uses in `extensions`); `MARKETPLACE_CATALOGS` stays without `codex` (§5); `COMPILE_SUPPORT` and
  `PLUGIN_INSTALL_CHECKS` stay without one.
- **Compile.** The `compile.harnesses` schema enum and `forge compile --harness` accept `Object.keys(COMPILE_SUPPORT)`
  instead of `PLUGIN_HARNESS_IDS`, so the config schema does not change and `--harness codex` fails with `compile is
  not supported for codex yet`. In sync, Codex gets that line and the uncompiled tree; `emitted.codex` is never set.
- **0007 code paths.** `convertCodexMcp`, `codexLines` and `codexVariableLines` and 0007's hook rules run only for
  Droid and Claude Code targets; Codex-dialect files reach Codex untouched (§2).
- **Vendor folder.** A top-level `com.openai/` directory is an asset for Droid and Claude Code today; it becomes the
  Codex layer, so those harnesses stop receiving it and their `outputs` change. Such a package gets one line per
  harness: `com.openai/: Codex extension folder, delivered to Codex only`.

### 2. Emitter

**Why the compatibility layout.** Codex 0.179.0 also loads the Agent Plugins layout (root `plugin.json`, `mcp.json`,
`extensions.com.openai`), which OpenAI's plugin docs prefer over the `.codex-plugin/` "compatibility fallback". Forge
emits `.codex-plugin/` because in 0.179.0 only that layout keeps a plugin's commands: Codex turns them into skills
under `.codex-plugin/migrated-command-skills/` on install and skips this for Agent Plugins plugins (`store.rs`, probe
f). Agent Plugins hooks also load only through `extensions.com.openai.hooks`, and the probe's `codex mcp list --json`
showed no server from an Agent Plugins `mcp.json`. When Codex migrates Agent Plugins commands, a follow-up switches
non-Codex sources to that layout; 0003 §9's `agent-plugins` emitter stays planned for Copilot.

`emitCodex` (`src/domain/plugins/emit/codex.ts`, pure) returns `{plugin}`. Output goes to
`<cache>/<name>/<version>/codex/` like the other emitters; `outputs.codex` is its `hashDelivered`. Lock, state and
config schemas do not change (`outputs` and `variants` are keyed by string).

**Codex-layout source.** The tree is the package's files, byte-identical, including `.codex-plugin/`, `.app.json`
and `agents/openai.yaml` (Codex's display metadata). Two targeted edits, no portability line: when the locked version
differs from the manifest's `version` string (trimmed or synthesized, 0007 §2), that value is replaced or the key
added; when `name` is absent or empty after trimming (0007 §2 then names the package from `plugins[].name`), that name
is inserted or replaced. In the root the plugin sits at `<name>/<version>`, and Codex would otherwise take the
directory basename, the version, and refuse the install (`plugin-materialization/src/manifest.rs`, `store.rs`).

**Other layouts** (Agent Plugins, and Claude- or Droid-layout native sources, whose own manifest folders are never
delivered, 0006). The tree is built from `pkg.components.codex`, with `com.openai/` as the vendor layer (0003 §1):

| Component | Codex tree | Portability line (`codex`) |
|---|---|---|
| manifest | `.codex-plugin/plugin.json`: `name`, `version` (locked), then `description`, `author`, `homepage`, `repository`, `license`, `keywords` when the source manifest has them, in that order; then `interface` and `apps` from `extensions["com.openai"]` verbatim (the same keys in both layouts, `agent_plugin_manifest.rs`); two-space indent, final newline; no component keys (Codex defaults to `skills/`, `.mcp.json`, `hooks/hooks.json`, `core-plugins/src/loader.rs`) | other `passThrough` fields and `droppedFields`: `dropped`, 0006's text; other `extensions["com.openai"]` keys: `dropped`, naming the key |
| skill | `skills/<name>/**`, byte-identical | — |
| command | `commands/<name>.md`, byte-identical; Codex turns each command into a skill when it installs the plugin (`plugin-materialization/src/store.rs`, probe f) unless it skips it (below) | per skipped command: `warning`: `Codex skips command <name>: <reason>` |
| hook | `hooks/hooks.json` per §4; other `hooks/**` files byte-identical | §4 |
| mcp | `.mcp.json` per §3 | §3 |
| asset | 0003's asset rule | — |
| agent, rule, output style, LSP, setting | not written | `dropped`: `Codex plugins do not load <kind>s` |

**Command migration.** Pure `codexCommandSkips(commands)` (`src/domain/plugins/codex.ts`) mirrors Codex 0.179.0's
`command_migration.rs` and `command_migration/plugin.rs`, which skip a command silently. Reasons, in Codex's order: a
`README.md` (`README files are not migrated`); no non-empty frontmatter `description` (`no description`); the slug
`source-command-<path, / as ->` over 64 characters (`name over 64 characters`); a body (after the frontmatter) that
contains `$ARGUMENTS`, `$` followed by an ASCII digit, both `{{` and `}}` anywhere, ``!` `` or ``! ` ``, or a
whitespace-separated token of `@` plus at least one character (`uses arguments, templates, shell or file includes`;
`has_unsupported_command_template_features`, every variant one fixture command); two commands with one slug
(`duplicate name`, both); the skill rendered with Codex's template (`render_command_skill`) over 4,000 bytes
(`migrated skill over 4,000 bytes`). Codex-layout sources get no such line: Codex treats them the same from any
source.

### 3. MCP for Codex

Codex ignores Claude Code's `headers` and does not expand variables in plugin MCP files: the probe showed
`${CLAUDE_PLUGIN_ROOT}` kept literally by `codex mcp list --json`, a relative `cwd` joined to the installed plugin
root, and `headers` dropped. Pure `mcpForCodex(path, json)` in `src/domain/plugins/codex.ts` converts a Claude-shaped
file (Agent Plugins MCP after `mapPluginVariables`; a Droid-dialect file after 0006's `rewriteDroidVariables`).
Output: `{"mcpServers": …}`, servers in source order, keys in the order `type`, `command`, `args`, `env`, `env_vars`,
`cwd`, `url`, `http_headers`, `env_http_headers`, `bearer_token_env_var`, `scopes`, `enabled`, two-space indent,
final newline. Lines read `mcp <name>: <text>`.

| Source key | Codex output | Line |
|---|---|---|
| `type: stdio`, `http`, none | Same value; none stays none | — |
| `type: sse` | Server not written | `dropped`: `Codex does not support SSE servers` |
| `command`, `args` | Same, after the root rewrite below | — |
| `${CLAUDE_PLUGIN_ROOT}` in `command`, `args` or `cwd` | Replaced by the relative path from the server's `cwd` to the plugin root (`.`, `..`, …); a server without `cwd` gets `cwd: "."` | — |
| `cwd` `${CLAUDE_PLUGIN_ROOT}/<dir>` | `<dir>` | — |
| `env` value exactly `${NAME}` with the key `NAME` | Key moved to `env_vars` (Codex forwards it from its environment) | — |
| `env` value with `${CLAUDE_PLUGIN_ROOT}` | Replaced as above | `approximated`: `env <key> holds a path relative to the server's working directory` |
| `env` value with any other `${…}` | Kept literally | `warning`: `env <key>: Codex does not expand ${…}; set it in Codex's environment` |
| `url` | Same; with `${…}` kept literally | with `${…}`: `warning`: `url: Codex does not expand ${…}` |
| `headers` value without `${…}` | `http_headers` | — |
| `headers` value exactly `${VAR}` | `env_http_headers[<header>] = VAR` | — |
| `headers.Authorization` exactly `Bearer ${VAR}` | `bearer_token_env_var = VAR` | — |
| other `headers` value with `${…}` | `http_headers`, literal | `warning`: `header <h>: Codex does not expand ${…}` |
| `oauth.scopes` (string, space-separated) | `scopes` (array) | — |
| other `oauth` keys | Not written | `approximated`: `OAuth <key> not carried; Codex registers its own client` |
| `disabled: true` (Droid) | `enabled: false` | — |
| `${CLAUDE_PLUGIN_DATA}` anywhere | Kept literally | `warning`: `Codex does not set CLAUDE_PLUGIN_DATA for MCP servers` |
| any other key | Not written | `dropped`, naming the key |

A `./` command with `cwd: "."` is the form Codex's own plugins use (0007's corpus: 6 stdio servers). 0006's
`checkNativeMcp` runs on the result, with `http_headers` checked like `headers`. The tests join the `security` suite.

### 4. Hooks for Codex

Codex reads Claude Code's hook shape from `hooks/hooks.json` and sets `PLUGIN_ROOT`, `PLUGIN_DATA` and the `CLAUDE_`
names for hook commands (`hooks/src/engine/discovery.rs`). A non-Codex hooks file is delivered with targeted edits
only (`codexHooks` in `dialect.ts`):

- A bare event map is wrapped in `{"hooks": …}` (as `emitClaude` does). Droid-dialect: 0006's variable rewrite;
  `commandRegex` is removed with a `warning` line (`commandRegex not carried; the hook runs for every command`).
- An event missing from `HOOK_MATCH_FIELDS.codex` (0007 §5) is removed: `dropped`: `hook <event>: Codex does not run
  <event> hooks`.
- Handlers: `command` kept; `mcp_tool` kept, `approximated`: `hook <event>/<matcher>: mcp_tool calls server "<s>";
  check that Codex names the plugin's server that way`; any other type removed, `dropped`. A group left without
  handlers is removed.
- Matchers: 0007 §5's matched-field rule, with the source dialect (Agent Plugins counts as `claude-code`) and Codex as
  the target. `CODEX_TOOL_NAMES` (`dialect.ts`) is `Bash`, `apply_patch`, `Edit`, `Write`, `Agent`, `spawn_agent`
  (Codex's hookable tools and aliases, Codex hooks docs), plus any name starting `mcp__`. Codex also matches other
  local function tools such as `update_plan`, so on tool events each `|`-joined name outside that set gets
  `warning`: `hook <event>/<matcher>: <name> is not a known Codex tool name; check that it matches`. Names are not
  rewritten (the Codex compile target's job); Claude Code's `Edit`, `Write`, `Bash` and `Agent` are already Codex
  names.

Codex asks the user to review plugin hooks before they run, again when a hook script changes; forge never sets hook
trust. When §6 step 2 runs `plugin add` for a plugin whose Codex tree has `hooks/hooks.json` (any layout), the report
prints the note `Codex will ask you to review <name>'s hooks (/hooks, or Settings > Hooks in the app)`.

### 5. Codex marketplace root

Droid and Claude Code read catalogs from the cache root, so the Codex catalog goes elsewhere, as 0003 §5 does for
Droid: `~/.crucible/forge/marketplaces/codex/` holds `.agents/plugins/marketplace.json` and, per plugin delivered to
Codex, `<name>/<version>/`, a byte copy of `<cache>/<name>/<version>/codex/`. Catalog (two-space indent in the file):

```json
{"name": "crucible-forge-user", "interface": {"displayName": "Crucible Forge"}, "plugins": [{"name": "<name>", "source": {"source": "local", "path": "./<name>/<version>"}}]}
```

- Codex names the marketplace from the catalog's `name` and reads `.agents/plugins/marketplace.json` first
  (`core-plugins/src/marketplace.rs`); `interface.displayName` labels it in Codex's plugin picker. The probe used
  this shape (no `policy` or `category`), and Codex accepted versions such as `1.0.0+c.0a1b2c3d` and
  `0.0.0+content-0123456789ab` as cache directory names.
- `codexRoot(plugins)` in `src/infrastructure/plugins/marketplace.ts` builds the files; they are cache files planned
  in the sync transaction, rewritten whole, so a rollback restores them. The root exists while plugins are delivered
  to Codex, and also, with an empty `plugins` list, while Codex's marketplace entry points at it: with the root
  missing, `codex plugin list` fails for every marketplace (probe). Otherwise it is removed.
- `forge plugin status` checks the root's catalog and copies against the lock (missing or different entries are
  drift), instead of `catalogDrift`'s cache-root shape.

### 6. Codex CLI activation

Runs after every committed `forge sync --global` with Codex enabled in the user config (never after an abort, a
rollback or a dry run), after `forge uninstall --global`, and at the end of `forge plugin add|remove|update --global`
(0003 §7). A `codex` entry that is absent counts as `enabled: false`. There is no `plugin_activation` key: the CLI is
Codex's only way to install a plugin, so enabling `codex` is the opt-in, and `forge init` says so: the harness picker
shows Codex with the `installNote`, and `--yes` prints `Codex: <installNote>` when it enables Codex.

**Modules.** Pure planner `src/domain/plugins/codex-activation.ts`; `src/infrastructure/plugins/codex-state.ts`
(state read, record); generic `resolveHarnessCli(name, recorded)` and `runHarnessCli(path, args, timeoutMs)` in
`src/infrastructure/plugins/harness-cli.ts`, extracted from `droid-cli.ts` (Windows job object and kill tree
included) and used by both; `src/application/commands/sync/codex-activation.ts` runs the step, reusing
`COMMAND_OUTCOMES`.

**State.** `$CODEX_HOME` (relative: against the working directory, as Codex does), else `~/.codex`. A set
`CODEX_HOME` that does not exist skips the step with one warning (Codex fails too: `failed to resolve CODEX_HOME`).
Forge reads `config.toml` with `Bun.TOML.parse`, in real runs and dry runs alike: the Codex marketplace entry is
`marketplaces.crucible-forge-user`, at the root when `source_type` is `local` and `source` equals the root after
resolving symlinks on both sides (on Windows also stripping `\\?\` and comparing case-insensitively); a plugin is
configured when `plugins."<name>@crucible-forge-user"` exists, and disabled when its `enabled` is `false`. A
configured plugin is installed only when `$CODEX_HOME/plugins/cache/crucible-forge-user/<name>/` holds a directory
whose name is a valid version segment (Codex's `is_installed`, `core-plugin-common/src/installed.rs`), read without
writing. A missing file is an empty state; an unparseable one skips the step with one warning naming the file. Not
`codex plugin list --json`: it hides installs whose marketplace is gone and fails when a marketplace root is missing
(probe). AC-22 checks that it agrees with this read on a healthy install.

**Record.** `~/.crucible/forge/marketplaces/codex-activation.json`: `{"version": 1, "codex": "<absolute path>",
"codexHome": "<absolute path>", "plugins": {"<name>": "<outputs.codex hash>"}}`, written atomically after each
successful command, with 0003 §5's read rules (missing, unreadable or other version reads as empty; unreadable warns).
Codex keys its copy by manifest version, which does not change when a `local` source changes without a version bump,
so the hash decides updates. When the record's `codexHome` differs from the current one, forge reads the recorded
home's `config.toml`: with no `crucible-forge-user` entry or plugin there, it drops the record and goes on; otherwise
it skips the step with one warning naming both homes, followed by the commands to run: one `CODEX_HOME=<recorded>
codex plugin remove <name>@crucible-forge-user` per recorded plugin, then `CODEX_HOME=<recorded> codex plugin
marketplace remove crucible-forge-user`; the next sync then drops the record.

**Commands**, in order, each `codex <args>` with a 120-second timeout:

| Step | When | Args |
|---|---|---|
| 1 | Plugins delivered and no Codex marketplace entry | `plugin marketplace add <root>` |
| 1 | Plugins delivered and the entry points elsewhere | `plugin marketplace remove crucible-forge-user`, then `add` (Codex refuses `add` from a different source; installs stay recorded) |
| 2 | Delivered, not installed, not disabled (including configured with the cache copy missing) | `plugin add <name>@crucible-forge-user` |
| 2 | Delivered, installed, enabled, record hash differs (or record empty) | `plugin add <name>@crucible-forge-user` (re-adding replaces Codex's copy) |
| 2 | Delivered, configured, disabled | none (`codex plugin add` enables it again); the plan and `forge plugin status` note `<name> is disabled in Codex; forge does not update it`; the report warns only when the record hash differs: `<name> is disabled in Codex and out of date; enable it in Codex and run forge sync --global` |
| 3 | Configured or installed from `crucible-forge-user`, not delivered | `plugin remove <name>@crucible-forge-user` (works without the marketplace or its root, probe) |
| cleanup | No plugin delivered and a Codex marketplace entry exists | `plugin marketplace remove crucible-forge-user`, only after every step 3 succeeded (removing it first would leave installs recorded but hidden) |

- **Order rules** (`mayRun`): a timeout skips every later command with one warning; a failed or skipped step-1
  `remove` skips its `add`; a failed step 1 skips step 2 but not step 3; the cleanup waits for step 3. After step 1
  forge re-reads the state and plans steps 2 and 3 again. A record entry is set after a successful `add` and deleted
  after a successful `remove`; an entry whose plugin Codex no longer records is dropped without a command. Forge
  deletes the record once it has no entries and the state, re-read after the commands, has no Codex marketplace entry.
- **State table.** X1: plugins, no entry or one elsewhere → steps 1, 2, 3. X2: plugins, entry at the root → steps
  2, 3. X3: no plugin for Codex (none configured, or Codex left `harnesses`), entry exists → step 3 for every install
  from `crucible-forge-user`, then cleanup; the root stays (empty catalog) until a later read shows no entry. X4: no
  plugin, no entry → step 3 for any install, else nothing. U1/U2: `forge uninstall --global` → as X3/X4 before the
  root is removed, then the record is removed and each failed or skipped command is printed to run by hand. A
  successful run moves X1 to X2 and X3 to X4; a failure keeps the state that retries it.
- **Leftovers.** The record, or a Codex marketplace entry at the root, makes `planPlugins` plan the step even with no
  plugins, lock or cache, like Droid's `activationLeftovers`.
- **Finding `codex`.** `resolveHarnessCli`: PATH (PATHEXT-aware), else the record's `codex` if still executable;
  argument list, no shell, stdin closed, forge's environment passed through. On Windows a `.cmd` or `.bat`
  resolution is never run: npm's Codex shim leads to the bundled `codex.exe` (next item), and any other `.cmd` or
  `.bat` counts as missing: `Codex activation needs codex.exe on PATH (found <path>); see
  docs/plugins.md#enable-codex`. `droid` keeps 0003 §5's rule: a `.cmd` or `.bat` counts as missing.
- **npm's `codex.cmd` on Windows.** `npm install -g @openai/codex` writes `<prefix>\codex.cmd`, `codex.ps1` and an
  `sh` script, each starting `<prefix>\node_modules\@openai\codex\bin\codex.js` with Node.js. `Bun.which('codex')`
  returns the `.cmd`. Forge follows a `.cmd` resolution, from PATH or the record, only after verifying that it is npm's
  Codex shim. Forge reads at most 4 KiB of it, and the text must name `node_modules\@openai\codex\bin\codex.js` under
  the shim's own folder. Current npm writes `%dp0%\…` and older npm `%~dp0\…`; the match is case-insensitive. Forge
  then takes the first executable file at codex.js's own lookup locations under that folder `<dir>`. It checks `x64`
  first, then `arm64`: forge ships a windows-x64 binary, which may run emulated on Windows on Arm beside an arm64
  install. For each, it checks three locations in codex.js's order: `<dir>\node_modules\@openai\codex\node_modules\@openai\codex-win32-<arch>\vendor\<triple>\bin\codex.exe`
  (npm's global layout), `<dir>\node_modules\@openai\codex-win32-<arch>\vendor\<triple>\bin\codex.exe` (hoisted) and
  `<dir>\node_modules\@openai\codex\vendor\<triple>\bin\codex.exe` (codex.js's fallback), with `<triple>`
  `x86_64-pc-windows-msvc` or `aarch64-pc-windows-msvc`. That file is `codex`: forge runs it as above and the record
  keeps its path, so a later run with no `codex` on PATH falls back to it. A verified shim with none of these files
  counts as missing: `Codex activation found npm's codex.cmd (<path>) but not the codex.exe its package bundles;
  reinstall Codex with npm or put codex.exe on PATH; see docs/plugins.md#enable-codex`. Forge sets none of the
  `CODEX_MANAGED_*` variables codex.js passes. Every probed command runs without them.
  Running the `.cmd` itself was rejected. Node's `spawn` refuses a `.cmd` without a shell (`EINVAL`). Bun 1.4.2 runs
  it through `cmd.exe`, but throws for any argument containing `&`, `|`, `"`, `%` or `^`, so a marketplace root
  under a home folder such as `C:\Users\R&D` fails outright. It also adds a `cmd.exe` and a Node.js process.
  Minimum 0.179.0, the probed version: `codex --version` prints `codex-cli <semver>`; lower or unparseable skips the
  step with one warning naming the found and minimum versions.
- **Failures.** A missing or too-old `codex`, a non-zero exit or a timeout cannot roll back the sync: one warning per
  failed command (command line, exit code or "timed out", first stderr line); sync exits 0; the next sync retries.
- **Plan and report.** The dry run reads the state and record and lists the commands under Codex's plugin lines,
  running none (not even `--version`). `installNote`: `forge installs it with the codex CLI after sync (CODEX_HOME:
  <path>)`. The report prints each command's outcome. `forge plugin status` shows Codex rows with `installed` and
  `disabled` from the state read; disabled is not drift, configured without a cache copy is.
- **Disabling Codex** runs nothing and keeps the record and root; the teardown runs when it is enabled again.
- **Safety contract.** BR-12 stays. New rows: BR-13, run `codex` only after a committed user-scope run that delivers
  to Codex or tears down an earlier delivery, never in a dry run or after an abort; BR-14, forge never writes under
  `$CODEX_HOME`. Both go into `docs/safety-contract.md` and `scripts/safety-ledger.ts` with `0008-AC-*` ids;
  `bun run check:contracts` passes.
- **Downgrade.** `docs/plugins.md`: before downgrading below v0.10.0, remove `codex` from the plugins' harnesses and
  run `forge sync --global` until it runs no Codex command.

### 7. Docs

`docs/plugins.md` gains `## Deliver to Codex` with subsections `### Enable Codex` (Windows: `codex.exe` on PATH, or
npm's `codex.cmd`, whose bundled `codex.exe` forge runs; other `.cmd` shims are unsupported), `### What Codex
receives` (§2, why the compatibility layout),
`### Known differences for Codex` (one row per §3 and §4 line text, and a row saying Codex may list plugin skills
after project skills when its listing budget is exceeded), `### What forge runs` (§6 commands, `CODEX_HOME` shared by
the Codex CLI, IDE extension and desktop app, hook review again after a hook script changes, disabling a plugin in
Codex, retry) and `### Leave Codex` (uninstall, the downgrade text of §6). README's harness table gains a Codex row
(`plugins, user scope`). This spec's PR adds the note `Amended by 0008: Codex plugins are delivered at user scope under
$CODEX_HOME.` to 0005 §9 and 0003 §9.

### 8. Load checks on macOS and Windows (v0.11.0)

[#203](https://github.com/crucibledx/forge-cli/issues/203). Until v0.11.0 every load-check job ran on Linux only, so
nothing proved that a harness on macOS or Windows loads what forge installed there.

**Lanes.** Each entry of `pluginLoadCheckJobs` in `scripts/validation-lanes.ts` (Claude Code and Droid per scope with
`cover-all`, the `crucible-loop`, `native-codex` and `cli-activation` jobs, and Codex's `codex-target` job) runs on
`ubuntu-latest`, `macos-26` and `windows-latest`, the images the native lanes use. On Linux and Windows each job is its
own matrix row, 20 rows: Linux rows keep their names and Windows rows append the OS, as in `plugin-load-check (droid,
user scope, cli-activation, windows)`. On macOS one row, `native-macos + plugin-load-check (all jobs, macos)`, runs
`native-macos`'s checks, each its own step as in every lane, then all ten jobs in sequence on the same runner
(`LOAD_CHECK_FIXTURE=all`). Each job in it is still its own check: it has its own sandbox and
deadline; it runs even after an earlier job failed; it prints `PASS` or `FAIL` with its name, the job summary lists it
with its result and a failure adds an error annotation naming it; and the row fails if any job failed. The row's
timeout is 15 minutes, the one exception to the 10-minute lane budget: on `macos-15` `native-macos` took 2–2.5 min on
`main` and the ten jobs about 80 s in #230's CI (4–11 s each). The sequence starts no job after 8 minutes, so even a
hung job leaves every job reported by name, any job not started as failed. Every job
runs the same script, checks and fail-closed rules on every OS, and must finish in the mode (harness or fallback) its
Linux row prints. `check:contracts` requires exactly one row per job on Linux and on Windows, and exactly one macOS row,
which runs `native-macos`'s checks and then every job and sets its own timeout. No job is skipped on any OS; dropping
one needs a further amendment.

**macOS runner.** The macOS row, with the required `native-macos` lane's checks in it, runs on `macos-26`, GitHub's
arm64 image, named exactly as the harness CLIs are pinned: `macos-latest` would move the required lanes to another macOS
release whenever GitHub relabels it, with no PR. The row ran on `macos-15` until the fifth amendment. In December 2026
GitHub repeatedly assigned it no runner: on `main` (c8e9a6e in two of three attempts, ac0c945 in both) and on #236
and #239 the job ended with "not acquired by Runner of type hosted even after multiple attempts". `macos-14` was retired
by GitHub on 2026-11-02, so `macos-26` is the only other standard hosted arm64 label. `macos-latest` currently points
to `macos-26`, so that image may see demand too. `native-macos` ran on `macos-15-intel` since #6 only because GitHub
had then canceled an ARM `macos-latest` job after 15 minutes without a runner; that was a capacity workaround, not
`darwin-x64` coverage. In December 2026 hosted Intel runners stopped being assigned: #228's `native-macos` job twice
ended with "not acquired by Runner of type hosted even after multiple attempts", with no GitHub incident open, so any
required Intel job would block every merge. Forge still ships a `darwin-x64` binary (cross-compiled on Linux by the
release workflow), so one job keeps Intel coverage: `macos-intel-smoke` builds forge and runs `test:compiled` on
`macos-15-intel`. It is outside the `lanes` matrix, `Deterministic gate` does not need it, and its `timeout-minutes`
is 10. A failure, or no Intel runner at all, shows on the PR and never blocks a merge. No other job runs on Intel.
**Installs.** Same registry and pins as on Linux: `registry.npmjs.org` (Bun's default; the repository configures no
other registry), at the exact versions in `scripts/harness-cli.ts`.

| Package | How | Per-OS package fetched with it, same exact version |
|---|---|---|
| `@anthropic-ai/claude-code@2.1.332` | `bunx`, sandbox-local Bun cache | `@anthropic-ai/claude-code-<os>-<arch>`; its postinstall copies the native binary into place |
| `droid@1.27.0` (the job's `droid plugin list`) | `bunx`, sandbox-local Bun cache | `@factory/cli-<os>-<arch>` (`-baseline` on x64 without AVX2) |
| `droid@1.27.0` (the `droid` forge runs in `cli-activation`) | `bun add --exact` into a job-local directory whose `node_modules/.bin` goes first on PATH | the same `@factory/cli-*` package |
| `@openai/codex@0.179.0` | `bun add --exact`, as B3; on Windows `npm install -g --prefix <job-local dir>`, whose folder, holding npm's `codex.cmd`, goes first on PATH | `@openai/codex@0.179.0-<os>-<arch>` (an npm alias in the package) |

The `cli-activation` job used to put a `/bin/sh` wrapper around `bunx droid@1.27.0` on PATH. Windows cannot run it, and
forge refuses a `droid` `.cmd` wrapper (0003 §5; §6), so on every OS the job installs `droid`
like Codex. On Windows Bun's `node_modules/.bin` entries are `.exe` launchers, which forge runs without a shell; they
start the packages' JavaScript entry points with the runner's Node.js, as the Linux launchers do.

No new host: the hosted Windows image's npm uses `registry.npmjs.org` too. For these versions the install scripts
download nothing (the Codex packages have none; Claude Code's copies a file; Droid's links its
native binary in place of its JavaScript launcher, keeps the launcher on Windows, and on Windows x64 asks PowerShell
whether the CPU has AVX2), and the job's own steps download nothing else. The harness CLIs' startup traffic stays
unmonitored and credential-free, as on Linux.

**OS notes.** The Windows Codex row installs Codex with npm, so `codex` resolves to npm's `codex.cmd`. It proves end
to end that forge verifies the shim, runs the bundled `codex.exe` and records it (§6; #202). Bun's `.exe` launcher,
which that row used before, stays covered on Windows by the `cli-activation` row: the `droid` forge runs there is one.
Claude Code on Windows needs Git for Windows, which the hosted image
has. Shell-form hooks in `cover-all` run through `sh -c` where `sh` exists; the check requires only the generated rule
hook, which is argument-form and runs with Node.js on every OS. On macOS Claude Code may look for a login in the
keychain; the hosted runner has none, and the closed `ANTHROPIC_BASE_URL` port and the zero-cost check apply unchanged.

**Cost.** The repository is public, so hosted-runner minutes are free; the cost is queue time. On `main` (2026-12-23)
each Linux load-check job took 10–17 s and the native macOS and Windows lanes about 2.5 min, mostly setup and build.
Every job passes locally on macOS (arm64) with the unchanged script in 6–30 s per fixture. The amendment adds 10 Windows
jobs and one macOS job. GitHub runs at most 5 macOS jobs at once on Free and Team plans, and `macos-15` capacity was
short in December 2026: with one macOS row per job, #230's CI had required macOS jobs cancelled before any runner took
them ("not acquired by Runner of type hosted"), with GitHub's annotation "jobs targeting macOS arm64 runners may
experience longer queue times", on a rerun too, and a separate `native-macos` job then got no runner either. With
`native-macos` folded in, a PR needs one macOS runner; since the fifth amendment it is a `macos-26` runner. The sequence adds about 80 s to `native-macos`'s 2–2.5 min, so
the row is expected to finish before the e2e lane (about 6.5 min), leaving the gate's start time unchanged. The Intel
smoke job queues separately and is not waited for.
## Rollout

Milestone v0.10.0, five PRs under ~1,500 changed lines each; none changes a schema. Diagram: crucibledx/assets
companion PR, linked at its head commit until it merges, then at `main`.

- **A1: emit.** §1, §2, §4, §5, `### Known differences for Codex` (hook rows), fixture
  `e2e/fixtures/plugins/codex-target/` (every §2 component kind, one command per §2 skip reason and per
  template-feature variant, plus a described command whose migrated skill is exactly 4,000 bytes, `hooks/hooks.json`
  with every §4 case, a `com.openai/` folder). The report says `Codex activation arrives in a later release`. Rows
  AC-1–AC-4, AC-6–AC-9, AC-25–AC-28.
- **A2: MCP.** §3, its Known differences rows, `.mcp.json` with one server per row in the fixture. Row AC-5.
- **B1: activation core.** §6 modules (planner, state, record, generic CLI helpers with the Droid runner moved onto
  them). Rows AC-10–AC-13, AC-29.
- **B2: wiring.** Sync, dry run, uninstall, `plugin add|remove|update`, status, leftovers, safety rows, the rest of §7.
  Rows AC-14–AC-21, AC-23, AC-24, AC-30, AC-31.
- **B3: load check.** `codex` job (Linux, like every load-check lane until §8): `CODEX_VERSION = '0.179.0'` and
  `codexCli` in `scripts/harness-cli.ts`; `@openai/codex@0.179.0` installed exactly with `bun add --exact` into a
  job-local directory whose `node_modules/.bin` goes on PATH; the `docs/safety-contract.md` network exception names
  it; matrix entry in `ci.yml` and `scripts/validation-lanes.ts`. Row AC-22.
- **C1: load checks on macOS and Windows (v0.11.0).** §8: Windows rows for every load-check job and the one macOS
  (`macos-26`) row that runs `native-macos`'s checks and then them all in sequence, the non-required `macos-intel-smoke` job, the `cli-activation` job's `droid`
  installed with `bun add --exact`, Windows executable paths in `scripts/harness-cli.ts`, the `check:contracts` rules
  and the safety-contract network exception. One PR. Rows AC-32–AC-34.
- **D1: npm's `codex.cmd` on Windows (v0.11.0, #202).** §6 "npm's `codex.cmd` on Windows" in `resolveCodex`
  (`src/infrastructure/plugins/codex-cli.ts`); the generic `resolveHarnessCli` keeps counting a `.cmd` as missing
  for `droid`. Both warnings, the §7 Windows text, the Windows `codex-target` row's npm install (§8) and the
  safety-contract rows. One PR. Rows AC-13, AC-22, AC-34.

Release note: "Enable the `codex` harness in `~/.crucible/forge.config.yaml` and forge delivers your user-scope plugins
to Codex: it writes a Codex plugin tree and installs it with the codex CLI after `forge sync --global`. Review plugin
hooks in Codex before they run. A top-level `com.openai/` folder
in a plugin now goes to Codex only."

## Open questions

- Rule 9: does Codex's 8,000-character skill listing drop plugin skills with user-scope skills, before project ones?
  Needs a probe with an oversized listing; until then the docs row in §7 warns about it.
- Carried from 0007: how Codex, Droid and Claude Code name a plugin's MCP server in `mcp_tool` hooks and `mcp__`
  matchers (reported `approximated`); Droid's MCP working directory (0007 AC-12 evidence).
- Rules for Codex could become a generated `SessionStart` hook, as for Droid, once Codex's hook output for added
  context is probed.

## Acceptance contract

Written before implementation. The implementing agent may not edit this section. Fixture paths are under
`e2e/fixtures/plugins/`; "fake CLI" is a `codex` test executable that logs its args and edits a sandbox `config.toml`
and cache the way the probe recorded.

| ID | Part | Behavior that must be true | Check (type) | How to run / evidence |
|----|---|----------------------------|--------------|-----------------------|
| AC-1 | A1 | Harness per §1: `codex` registered with detection `~/.codex/` and a set `$CODEX_HOME` (user config only), no target mappings, capability `{emit: 'codex', activate: 'codex-cli', scopes: ['user']}` and no `register`; a capability with neither `register` nor `activate` fails the registry test; Claude Code's and Droid's definitions unchanged | test | registry unit tests |
| AC-2 | A1 | Scope gate per §1: a project plugin with `harnesses: [codex]` gets no Codex tree or root and the per-plugin line; a project config enabling `codex` with defaulted plugins prints the default-target line once in `--dry-run` and `forge plugin status` and nothing in the sync report; `user-scope-only` appears in the report and never in the lock; exit 0 | cli snapshot | sync plan and report snapshots with a sandbox HOME |
| AC-3 | A1 | Emitter per §2 on `codex-target`: manifest bytes exactly as specified, including the carried fields and their order; skills, commands, assets and non-`hooks.json` hook files byte-identical; agents, rules, output styles, LSP and settings absent with one `dropped` line each; every command written byte-identical; one `Codex skips command` warning per skipped command in `codex-target` with its reason text, covering each reason and each template-feature variant (`$ARGUMENTS`, `$1`, `{{` with `}}`, ``!` ``, ``! ` ``, `@file`), none for the 4,000-byte command or for bodies with only `{{` or with `a@b`, and two for the duplicate slug; `extensions["com.openai"]` `interface` and `apps` carried verbatim after the other fields; unsupported manifest fields and other extension keys give §2's lines | test | `emitCodex` unit tests, expected trees and lines as data |
| AC-4 | A1 | Codex-layout passthrough per §2: `native-codex` reaches the Codex tree byte-identical (`.codex-plugin/`, `.app.json`, `agents/` included) with zero portability lines; a manifest with `" 1.2.0 "` and one without `version` get only the targeted version edit; a manifest without `name` and one with `"name": " "` get only the name edit (`plugins[].name`), so the emitted name equals the catalog entry's name | test | emitter tests comparing every file with the source |
| AC-5 | A2 | MCP per §3, one server per table row: output keys, order and format; `sse` absent with its line; `${CLAUDE_PLUGIN_ROOT}` rewritten in `command`, `args`, `cwd` (no cwd → `cwd: "."`; cwd `${CLAUDE_PLUGIN_ROOT}/mcp` → `mcp` with `..` in args); `env` `${NAME}` → `env_vars`, other `${…}` warning; headers literal → `http_headers`, `${VAR}` → `env_http_headers`, `Bearer ${VAR}` → `bearer_token_env_var`, mixed → warning; `oauth.scopes` → array; other `oauth` and unknown keys give their lines; Droid `disabled: true` → `enabled: false`; `checkNativeMcp` rejects an escaping `cwd` or `args` and warns on a literal credential in `http_headers`; a Codex-dialect `.mcp.json` byte-identical; tests in the `security` suite | test | `mcpForCodex` unit tests, input and expected output as data; `scripts/registry/suites.ts` |
| AC-6 | A1 | Hooks per §4: bare map wrapped; Droid `commandRegex` removed with its warning and Droid variables rewritten; `Notification` group removed with its line; `prompt` handler removed, `mcp_tool` kept with its line; group left empty removed; `Read\|Bash` kept with exactly one "Read is not a known Codex tool name" warning, `Bash\|Edit\|mcp__fs__read` no line; `SessionStart` `startup` byte-identical with no line; other bytes unchanged | test | `codexHooks` unit tests, emitter golden |
| AC-7 | A1 | Root per §5: with user plugins for Codex, the root holds exactly §5's catalog and byte copies of each `codex/` tree; the cache root has no `.agents/`; the Claude and Droid catalogs are byte-identical to before; a forced rollback restores the previous root | test + e2e | marketplace unit test; sandboxed sync e2e with a forced rollback |
| AC-8 | A1 | Lock and schemas: `outputs.codex` equals `hashDelivered` of the Codex tree; a cache-hit sync reproduces it; lock, state and config schema snapshots unchanged; `forge compile --harness codex` fails with `compile is not supported for codex yet` | test + cli snapshot | lock round-trip test; schema snapshot comparison; compile command snapshot |
| AC-9 | A1 | Compatibility: `cover-all`, `native-claude`, `native-droid`, `native-codex` and `crucible-loop` goldens for Claude Code and Droid byte-identical; a user config without `codex` produces the same plan, report and files as before; 0007's Codex lines still appear for Droid and Claude Code and never for Codex | test | existing golden suites; sync snapshot without `codex` |
| AC-10 | B1 | State read per §6: `$CODEX_HOME` honored (relative against the working directory), else `~/.codex`; a nonexistent `CODEX_HOME` and an unparseable `config.toml` each skip with their warning; entry at the root after symlink resolution, elsewhere for another path or `source_type` git; on Windows a `\\?\` and differently-cased source matches; configured and disabled read from `plugins."<id>"`; installed only with a valid version directory under the cache (none, a file, and `bad version!` read as not installed; `local` and `1.0.0+c.1` as installed); fixtures include the `config.toml` the probe produced, with user comments | test | `codex-state.ts` unit tests over `config.toml` fixtures; Windows lane |
| AC-11 | B1 | Planner per §6, one case per state-table row X1–X4, U1, U2 and per step row: exact command lists and order; the disabled row gives no command, §6's note, and the warning only when the record hash differs; an empty record gives one `add` per installed enabled plugin; a configured enabled plugin whose cache copy was deleted, with a matching record hash, gives one `add` (recovery); re-planning after step 1 uses the re-read state | test | `codex-activation.ts` unit tests, inputs and expected commands as data |
| AC-12 | B1 | Order rules per §6: a timeout skips the rest with one warning; a failed step-1 `remove` skips its `add`; failed step 1 skips step 2, not step 3; cleanup only after every step 3 succeeded; record entries set and deleted per command; entries for plugins Codex no longer records dropped; record deleted only when empty with no marketplace entry; a `codexHome` mismatch skips with §6's warning and the copy-paste commands, one `plugin remove` per recorded plugin; a mismatch whose recorded home has no `crucible-forge-user` entry or plugin drops the record and runs the step; an unreadable record warns and reads as empty | test | `mayRun` and record unit tests; atomic-write test |
| AC-13 | B1, D1 | Finding `codex`: PATH first, record fallback; on Windows a `.cmd` or `.bat` that is not npm's Codex shim (another `.cmd`, or one naming another package) counts as missing with §6's first warning and docs anchor; npm's shim, in both the `%dp0%` and `%~dp0` forms, resolves to the bundled `codex.exe` at codex.js's lookup locations in §6's order: x64 before arm64, then for each arch the nested layout, then hoisted, then the vendor fallback; a shim reached through the record resolves the same way; the found `codex.exe` is what runs and the path the record keeps; a shim with none of those files counts as missing with §6's second warning; for npm's shim the only process forge starts is the bundled `codex.exe`, never the `.cmd` or Node.js with `codex.js`; forge never spawns a `.cmd`, `.bat` or `.ps1`; a `droid` `.cmd` still counts as missing; `codex-cli 0.178.9` and garbage versions skip with one warning naming found and minimum; spawned with an argument list, stdin closed, the parent environment | test | `harness-cli.ts` and `codex-cli.ts` tests with fake executables and temp-dir npm, hoisted and vendor layouts on every OS (platform and arch as parameters); Windows lane |
| AC-14 | B2 | Sync end to end with the fake CLI: first `forge sync --global` runs `marketplace add <root>` and `plugin add` per plugin; a second unchanged sync runs nothing; a content change without a version bump runs one `plugin add`; adding a plugin runs one `plugin add` and no marketplace command; removing one runs `plugin remove`; removing the last runs `remove`, then the cleanup, and a later sync removes the root; a failing command leaves exit 0, its warning text, and the next sync retries it; the hook-review note appears exactly for the `plugin add` runs of plugins with `hooks/hooks.json`, and not on the unchanged sync | e2e | sandboxed sync e2e with the fake CLI |
| AC-15 | B2 | Never under `$CODEX_HOME`: before and after each forge invocation in AC-14, AC-17 and AC-18 the test snapshots every path and hash under the sandbox `CODEX_HOME`; every changed path appears in the fake CLI's write log | e2e | snapshot diff in those e2e tests |
| AC-16 | B2 | Dry run lists the planned Codex commands and the `installNote`, runs no `codex` process (the fake CLI's log stays empty) and changes no file | cli snapshot | `forge sync --global --dry-run` snapshot with the fake CLI |
| AC-17 | B2 | `forge uninstall --global` with plugins installed in Codex runs `plugin remove` for each, then the cleanup, removes the root and the record, and prints each failed or skipped command to run by hand | e2e + cli snapshot | uninstall e2e with the fake CLI, one run failing a command |
| AC-18 | B2 | `forge plugin add`, `remove` and `update` with `--global` end with the Codex step; in `--json` its warnings join `warnings` | e2e | command e2e with the fake CLI |
| AC-19 | B2 | `forge plugin status --global` shows a Codex row per plugin with `installed` and `disabled`; a disabled plugin is not drift and gets §6's note; a configured plugin without a cache copy is drift; the sync report warns for a disabled plugin only when its hash differs; a root catalog entry or copy that differs from the lock is drift; the cache-root catalogs are not checked for Codex | cli snapshot | status snapshots with `config.toml` and root fixtures |
| AC-20 | B2 | Disabling `codex` (or removing its entry) runs no command and keeps the record and root; re-enabling with no plugin runs the X3 teardown | e2e | sync e2e with the fake CLI |
| AC-21 | B2 | Safety contract: BR-12 unchanged; BR-13 and BR-14 in `docs/safety-contract.md` and `scripts/safety-ledger.ts` with `0008-AC-*` ids; `bun run check:contracts` passes | test | `check:contracts` |
| AC-22 | B3, D1 | Load check `LOAD_CHECK_FIXTURE=codex-target`, `LOAD_CHECK_HARNESS=codex` with real Codex 0.179.0, sandbox `HOME` and `CODEX_HOME`, no login: after `forge sync --global`, `codex plugin list --json` shows each plugin installed and enabled from `crucible-forge-user` at the locked version and agrees with §6's state read; every emitted file exists in the installed copy with equal bytes; `codex mcp list --json` shows the fixture's servers with `cwd` inside the installed copy; a second sync adding a plugin and a third changing content without a version bump leave Codex's copies equal to the new trees; removal leaves no `crucible-forge-user` entry or plugin table. the installed copy's `.codex-plugin/migrated-command-skills/` holds exactly the skills for the commands `codexCommandSkips` keeps; deleting the cache copy and syncing again restores it. On `windows-latest` Codex comes from `npm install -g --prefix` (§8), PATH holds its `codex.cmd` and no `codex.exe`, and the activation record's `codex` is the bundled `codex.exe` under that prefix | e2e | load-check matrix case; job log |
| AC-23 | B2 | Docs: `docs/plugins.md` has `## Deliver to Codex` with the five §7 subsections, one Known differences row per §3 and §4 line text and the skill-listing row, the downgrade sentence of §6; README's harness table has the Codex row; 0005 §9 and 0003 §9 carry §7's note | doc | heading, row and string checks in the docs test |
| AC-24 | B2 | The report prints each Codex command's outcome; A1's interim line is gone | cli snapshot | sync report snapshot with the fake CLI |
| AC-25 | A1 | Native sources to Codex: `native-claude` and `native-droid` give Codex trees with no `.claude-plugin/` or `.factory-plugin/`, the manifest per §2 and their components per §2's table | test | emitter tests over those fixtures |
| AC-26 | A1 | Vendor folder per §1: a package with a top-level `com.openai/` delivers it as the Codex layer only; Droid and Claude Code trees lack it and each get the §1 line | test | package and emitter tests |
| AC-27 | A1 | Root lifecycle per §5: with no plugin for Codex and a Codex marketplace entry at the root, the root stays with an empty `plugins` list; with neither, it is removed | test | sync planner test with state fixtures |
| AC-28 | A1 | Until B2 merges, A1's interim report line `Codex activation arrives in a later release` appears once per sync that delivers to Codex; B2 replaces this snapshot (AC-24) | cli snapshot | report snapshot |
| AC-29 | B1 | The Droid activation passes its existing tests unchanged after moving onto `resolveHarnessCli` and `runHarnessCli` | test | existing `droid-cli` and activation suites |
| AC-30 | B2 | Leftovers per §6: with `plugins:` empty and the cache deleted, a record or a Codex marketplace entry at the root still makes `forge sync --global` run the X3 teardown | e2e | sync e2e with the fake CLI |
| AC-31 | B2 | `forge init` per §1 and §6: the global picker shows Codex with the `installNote` when `~/.codex/` exists; `--yes --global` prints `Codex: <installNote>`; in a project, Codex is not preselected and a `.codex/` folder prints §1's hint | cli snapshot | init snapshots with a sandbox HOME |
| AC-32 | C1 | Matrix per §8: `ci.yml` has exactly one plugin-load-check row per `pluginLoadCheckJobs` entry on `ubuntu-latest` and on `windows-latest`, with Linux row names unchanged and `, windows` appended to the others, and exactly one row on `macos-26`, `native-macos + plugin-load-check (all jobs, macos)` with `LOAD_CHECK_FIXTURE=all`, which runs `native-macos`'s checks as separate steps and then every entry in sequence, with a 15-minute timeout while every other lane keeps 10; one `macos-intel-smoke` job runs `build` and `test:compiled` on `macos-15-intel` with `timeout-minutes` at most 10, and is the only Intel job; `check:contracts` fails for a matrix that drops, duplicates or moves any row, for a second or missing macOS row, a separate `native-macos` job, a macOS row missing `native-macos`'s checks, the load check or its timeout, or running a single job, for a gate that needs the smoke job, and for any other Intel job; the sequence selects every entry, runs every job after a failure, reports each by name and fails if any failed | test | `check:contracts`; its unit tests with each mutated matrix; load-check unit tests for the sequence |
| AC-33 | C1 | Every load-check row on `windows-latest` and every job in the `macos-26` sequence row passes, its harness CLIs report the pinned `--version`, and it prints the same mode (harness or fallback) as its Linux row; the macOS row's job summary lists all ten jobs with their results | e2e | the PR's CI job logs, one per Windows row, and the macOS row's per-job output and job summary |
| AC-34 | C1, D1 | Installs per §8: Claude Code and Droid listing commands run through `bunx` at the exact versions with a sandbox cache; the `cli-activation` job's `droid` on every OS, and Codex on Linux and macOS, are installed with `bun add --exact` into job-local directories and resolved by forge on PATH without a shell (on Windows the `.exe` launcher); on Windows Codex is installed with `npm install -g --prefix` into a job-local directory whose `codex.cmd` forge resolves to the bundled `codex.exe`; `docs/safety-contract.md`'s network exception names the registry host, each package, the Windows npm install and the per-OS packages; `check:contracts` passes | test + doc | `harness-cli.ts` and load-check unit tests for the commands and `.bin` paths per platform; safety-contract text |

## Sources

- Codex CLI probes, 2026-12-21: `@openai/codex@0.179.0` (`codex-cli 0.179.0`) via `npm install -g --prefix
  <sandbox>/npm`, with `HOME` and `CODEX_HOME` in the sandbox, no login; `~/.codex` absent before and after; sandbox
  and install deleted after each probe. Commands: `codex plugin marketplace add <dir> --json` (new; same name from
  another directory: refused; same directory again: `alreadyAdded`; a root with only `.claude-plugin/marketplace.json`:
  accepted), `marketplace list --json`, `marketplace upgrade <name>` (local: "not configured as a Git marketplace"),
  `marketplace remove <name> --json` (absent: exit 1; with a plugin installed: the plugin's table and copy stay and
  `plugin list` stops showing it; with the root deleted: succeeds), `codex plugin add <p>@<m> --json` (new; new
  version; same version with new content: refreshed; a catalog entry added later: installed without a marketplace
  command; while disabled: enabled again; versions with `+` metadata and none: `local`), `codex plugin list --json`
  (with the root deleted: "failed to load configured marketplace snapshot(s)"), `codex plugin remove <p>@<m> --json`
  (absent, without the marketplace, or with the root deleted: exit 0), `codex mcp list --json` (variables literal,
  relative `cwd` joined to the installed copy, `headers` ignored), and `CODEX_HOME` set to a missing directory
  ("failed to resolve CODEX_HOME") and to a relative path (resolved). User `config.toml` content and comments kept
  byte for byte after the removals. Probe f: an Agent Plugins plugin (root `plugin.json` with `$schema` and
  `extensions.com.openai`) and a `.codex-plugin/` plugin from one local marketplace whose catalog has
  `interface.displayName`: both installed; only the `.codex-plugin/` plugin's command was migrated to a skill; `codex
  mcp list --json` showed no server from the Agent Plugins `mcp.json`.
- Windows probe, 2026-12-25 (#202): GitHub `windows-latest` (Windows Server 2025, x64), Bun 1.4.2, npm global prefix
  `C:\npm\prefix`, `@openai/codex@0.179.0` via `npm install -g` and `bun add -g`, sandbox `CODEX_HOME`, no login.
  npm wrote `codex.cmd`, `codex.ps1` and `codex` (sh), each running `"%dp0%\node_modules\@openai\codex\bin\codex.js"`
  or its equivalent with Node.js. The binary was at `<prefix>\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe`,
  beside `codex-package.json` (`layoutVersion` 1, `entrypoint` `bin/codex.exe`). `bun add -g` hoists the platform package
  beside `@openai/codex` and installs a `.exe` launcher. With only npm's install on PATH, `Bun.which('codex')` returned
  the `.cmd`. Run directly, the bundled `codex.exe` ran `--version`, `plugin list`, `plugin marketplace add`,
  `plugin add` and `mcp list` with no Node.js, no shell and no `CODEX_MANAGED_*` variables. Node's `spawn` refused a
  `.cmd` (`EINVAL`). `Bun.spawn` ran it through `cmd.exe` but threw `ERR_INVALID_ARG_VALUE` for arguments with `&`,
  `|`, `"`, `%` or `^`, and no payload ran. MCP: `./x`, `./x` without `.exe`, `.\x.exe`, `./bin/x.exe`, and
  `cwd: "bin"` with `./x.exe`, all started with cwd set to the installed copy joined with `cwd`, and so did a bare `node`
  with `./marker.js`. Servers without `cwd` started in Codex's own working directory, as on macOS. Tarball listings: `@openai/codex@<v>-win32-x64` for 0.160.0,
  0.170.0, 0.179.0, 0.180.0 and 0.181.0-alpha.20, and `-win32-arm64` for 0.179.0, all hold `vendor/<triple>/bin/codex.exe`,
  `bin/codex-code-mode-host.exe`, `codex-path/rg.exe` and `codex-package.json`. `bin/codex.js` of 0.160.0, 0.170.0,
  0.179.0 and 0.180.0 finds the binary the same way: `require.resolve('@openai/codex-win32-<arch>/package.json')`, else
  `@openai/codex/vendor`.
- `openai/codex` at `def35dc` (rust-v0.179.0): `codex-rs/cli/src/plugin_cmd.rs`, `marketplace_cmd.rs`,
  `core-plugins/src/marketplace.rs` (catalog paths and order), `agent_plugin_manifest.rs` (`com.openai` extension
  keys), `core-plugins/src/loader.rs` (default component paths, plugin MCP), `plugin-materialization/src/store.rs`,
  `manifest.rs` (name fallback to the directory basename), `command_migration.rs` and `command_migration/plugin.rs`
  (install, command migration and its skip rules), `core-plugin-common/src/installed.rs` and
  `core-plugins/src/manager.rs` (installed means a version directory in the cache), `hooks/src/engine/discovery.rs`
  (hook environment), `hooks/src/config_rules.rs` and `engine/plugin_trust.rs` (hook trust).
- Codex plugins (Agent Plugins layout; `.codex-plugin/plugin.json` as compatibility fallback; marketplace
  `interface.displayName`): https://developers.openai.com/plugins/build/plugins; hooks (tool names and aliases):
  https://developers.openai.com/codex/hooks (accessed 2026-12-17).
