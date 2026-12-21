---
id: "0003"
title: "Plugin packages and delivery"
status: approved
scope: project
target_repos: [forge-cli]
assets: none
size: mission
idea_issue: "crucibledx/hq#14"
created: 2026-11-11
---

# 0003: Plugin packages and delivery

> **Amendment (v0.9.0, [#134](https://github.com/crucibledx/forge-cli/issues/134); approved by merging its PR).** An
> opt-in `plugin_activation: cli` on the user config's `droid` entry makes forge install its user-scope plugins with
> the `droid` CLI after sync, for Droid setups that never install a marketplace declared only in settings (§5 "Droid
> CLI activation", AC-9, AC-26 to AC-37, and a BR-12 safety-contract row). The default stays file-only. The probe results behind the design are in
> [§11](#11-amendment-rationale-v090). Every other acceptance row is unchanged.

Part of forge v0.8, together with [0002 harness model and rename](0002-harness-model-and-rename.md) (harness model,
vocabulary) and [0004 plugin load check](0004-plugin-load-check.md) (does the harness load what forge installed).
This spec owns the plugin package format, sources, the lockfile, and delivery. v0.8 delivers plugins into **Droid and
Claude Code**; every other harness, source type and marketplace feature from the original plan has a place in
section 9. **Release boundary:** v0.8.0 is #53 (0002), #54 (§6), #55 (§1–§4) and #56/#57 (§5); the remaining v0.8
items (the §7 plugin commands, §8 marketplace emit, the 0004 load check) land as v0.8.x before v0.9 work starts.

## Problem

Forge syncs loose files from `skills/`, `rules/`, `workflows/` globs. There is no way to deliver a named, versioned
bundle (skills + commands + agents + hooks + MCP + rules) as one unit, pin what was installed, see what changed, or
install it into a harness's own plugin system. Benchmarks and Ember also have no stable tag for "which content was
installed", so a before/after comparison cannot name its arms.

## Complete, don't compete

- **Agent Plugins 1.0** is the package format. Forge **vendors its Apache-2.0 JSON Schemas** (`plugin.schema.json`,
  `mcp.schema.json`) and validates with ajv, honoring the spec's two non-fatal cases (unknown top-level fields;
  non-object `extensions` in 1.0). The `dev.crucibledx.forge` namespace needs no registration (spec §8).
- **Microsoft APM** owns dependency resolution, transitive deps, and org policy; forge rejects multi-plugin dependency
  graphs and points users there.
- **Vercel `skills`**: forge adopts its `skills-lock.json` v2 `computedHash` algorithm verbatim for content hashes
  (MIT).
- **Droid and Claude Code plugin systems** do the loading. Droid accepts Claude Code plugin layouts and translates
  them as it copies a plugin into its cache (renames `.claude-plugin/` → `.factory-plugin/`, merges `agents/` into
  `droids/`, maps `.mcp.json` → `mcp.json`, provides both `DROID_PLUGIN_ROOT` and `CLAUDE_PLUGIN_ROOT`), so forge
  emits **one canonical layout** and never reimplements Droid's translation. Registration uses the settings keys
  both vendors document for team distribution (`extraKnownMarketplaces`, `enabledPlugins`); registrars run no
  harness CLI, except the opt-in Droid CLI activation of §5. **`jsonc-parser`** (MIT, comment-preserving) powers the keyed merges.
- Harness marketplaces stay the vendors'; forge emits catalogs for producers (section 8) instead of running a registry.
- What forge adds: one source package delivered into both harnesses, pinned, locked, transactional, with drift
  reporting and a content tag (`variant`) that Ember and benchmarks share.

## Goals (v0.8)

- Deliver an Agent Plugins 1.0 package, pinned and locked, into Droid and Claude Code through their native plugin
  systems.
- Source plugins from local folders and git (any host, pinned to a resolved commit).
- Record exactly what was installed in a committed lockfile, with content hashes and a per-harness `variant` tag.
- Keep every write inside the safety contract, including keyed merges into harness settings files.
- Let a producer repo publish Droid and Claude Code marketplace catalogs (`forge marketplace emit`, v0.8.x).
- Leave seams for the compiler (spec 0005, planned for v0.9): emitters consume a parsed `PluginPackage`, not raw files.

## Non-goals

- Plugin delivery into any harness other than Droid and Claude Code (section 9).
- No registry, marketplace hosting, or package-manager features (dependency resolution, transitive deps).
- No plugin signing, attestation, or evidence tooling.
- Archive, npm and marketplace-catalog sources; semver ranges; `outdated`/`revert` (section 9).
- Plugin default settings (`dev.crucibledx.forge/settings.json`) are not applied in v0.8; they are reported as
  dropped (section 9).
- Website copy (after v0.8, per 0002).

## Design

### 1. Plugin package

The source of truth is an **Agent Plugins 1.0** package ([spec](https://agent-plugins.org/specification)):

```
my-plugin/
  plugin.json                    # $schema + name required; forge additionally REQUIRES semver `version`
  skills/<name>/SKILL.md         # portable (Agent Skills)
  mcp.json                       # portable (Agent Plugins MCP schema; ${PLUGIN_ROOT}/${PLUGIN_DATA})
  dev.crucibledx.forge/          # forge extension namespace for components the standard doesn't cover
    agents/<name>.md             #   subagents (canonical Claude agent format)
    commands/<name>.md           #   slash commands
    rules/<name>.md              #   rules/instructions (frontmatter `paths` for scoping)
    hooks/hooks.json             #   hooks (Claude event names canonical)
    output-styles/<name>.md      #   output styles
    lsp.json                     #   LSP servers
    settings.json                #   default settings (not applied in v0.8; reported)
  tests/                         # optional, ignored by delivery
```

- `extensions["dev.crucibledx.forge"]` in `plugin.json` declares forge metadata: `minForgeVersion` and `harnesses`
  (supported list).
- **Precedence per harness:** a vendor folder for that harness (`com.anthropic/`, `ai.factory/`) when present →
  `dev.crucibledx.forge/` → portable components.
- A package is the unit of versioning and installation. A repo may hold several packages at declared `path`s.
- The parsed form is a `PluginPackage` record (manifest, components by 0002 kind, resolved assets). Emitters read only
  this record.

### 2. Resource coverage (Droid and Claude Code)

| Kind | Claude Code | Droid |
|---|---|---|
| skill | native (`skills/`) | native (`skills/`) |
| command | native (`commands/`) | native (`commands/`) |
| agent | native (`agents/`) | native (Droid merges `agents/` into `droids/` on install) |
| hook | native (`hooks/hooks.json`, `${CLAUDE_PLUGIN_ROOT}`) | native (same file; Droid provides both `${CLAUDE_PLUGIN_ROOT}` and `${DROID_PLUGIN_ROOT}`) |
| mcp | native (`.mcp.json`) | native (same file, mapped to `mcp.json` on install) |
| output-style | native (`output-styles/`) | native (`output-styles/`) |
| rule (always-on) | adapted: forge-owned files `.claude/rules/<plugin>--<name>.md` (user scope `~/.claude/rules/`) | adapted: a generated `SessionStart` hook in the plugin that prints the rule text |
| rule (path-scoped) | adapted: same files, `paths` frontmatter kept | approximated as always-on (reported) |
| lsp | native (`lspServers`) | dropped (reported) |
| settings (defaults) | dropped in v0.8 (reported) | dropped in v0.8 (reported) |
| reference docs | bundled; bodies use skill-relative paths | bundled; bodies use skill-relative paths |

Reference docs ride inside skills (bundled files a skill points at); they are not a 0002 component kind. Emitted
plugin output never contains absolute paths (plugin-root variables only), so output hashes are machine-independent.
Every adaptation and every drop appears in the **portability report**, per harness, at validate and at sync time.

### 3. Sources

| Source type | Config | Pinning |
|---|---|---|
| `local` (existing) | `path` | Content hash |
| `git` (extended for plugins) | `url`, `path` (package subdir), `ref` (branch, tag or SHA) | `ref` resolves to a commit SHA at lock time |

- `ref` and the `branch` deprecation apply to **plugin sources only** in v0.8; loose-resource git sources keep their
  existing schema untouched.
- With neither `ref` nor `branch` given, the existing default applies (`branch: 'main'`). An explicitly written
  `branch` warns as a deprecated alias for `ref`. `branch` explicitly written **together with** `ref` is a named
  error; the check runs on the raw config before the schema default is applied, so a `ref`-only config never
  misfires.
- For plugin sources, `layout`/`include`/`exclude`/`map` are rejected with a named error: a plugin package is
  self-describing, so source-side remapping would make the lock unverifiable.
- Git uses the user's own credentials, non-interactively (`GIT_TERMINAL_PROMPT=0` contract); `GH_TOKEN` works through
  the `gh` credential helper.

### 4. Lockfile and variant

```yaml
plugins:
  - name: crucible-loop
    source: {type: git, url: git@github.com:crucibledx/factory-loop.git, path: plugins/crucible-loop, ref: main}
    harnesses: [claude-code, droid]   # optional; default: every enabled harness with plugin support
    scope: project                    # project | user
```

- **Scope.** `scope` defaults to the scope of the config the entry sits in, and it must match that config:
  `scope: user` entries belong in the user config (`~/.crucible/forge.config.yaml`) and install with
  `forge sync --global`; `scope: project` entries belong in a project config and install with `forge sync` there. A
  mismatch fails config validation with a named error that says where the entry belongs and which command installs
  it. One sync root is one transaction, so a single sync never touches both scopes.
- **Lockfile** `.crucible/forge.lock` (project, committed) and `~/.crucible/forge/forge.lock` (user). Per plugin:
  name, manifest `version`, source descriptor, resolved commit SHA (git), `contentHash` (skills-lock v2 algorithm over
  the package files), and `outputs[<harness>]`: the same hash over **everything forge delivers to that harness for
  the plugin**, i.e. the emitted plugin directory plus any loose files placed outside it (Claude rule files), each
  keyed by a scope-independent relative destination (`plugin/<path>`, `claude-rules/<file>`). Registrar settings
  keys are not part of it: they carry machine paths and no plugin content.
- **Sync lock discipline (v0.8.0).** `forge sync` is the only locking command until the §7 commands land. For each
  `plugins:` entry: no lock entry → resolve, lock, install. Lock entry present and the source descriptor in config
  is unchanged → install the locked content verbatim. Source descriptor changed (different `url`/`path`/`ref`/
  `scope`) → re-resolve, relock, install. For a `local` source, whose pin is content, sync also relocks when the
  folder's current content hash differs from the locked one and reports the relock; a `local` path that does not
  exist aborts before any write with a source error naming the plugin. A git branch moving upstream does not change
  what sync installs.
- **Variant.** The lockfile has a top-level `variants` map, one entry per harness:
  `variants[<harness>] = "sha256:" + hex(sha256(lines))`, where `lines` is `<name>@<version> <outputHash>\n` for every
  plugin installed into that harness, sorted by name. Both scopes compute it; the **project-scope** variant is what
  Ember's resource resolver and `forge bench` record as `crucible.variant`. It changes when any delivered byte
  changes and never because of config order, paths or timestamps. No separate manifest file is written.
- **Cache.** Forge copies each resolved package and its emitted outputs to `.crucible/plugins/<name>/<version>/`
  (project) or `~/.crucible/forge/plugins/<name>/<version>/` (user), and writes `.crucible/plugins/.gitignore`
  containing `*`: the cache is never committed, the lock is the source of truth. On a cache miss, `forge sync`
  re-fetches (git: the locked SHA; local: re-copies the locked path) before any planning; if the fetch fails, the
  sync aborts before any write with a source error naming the plugin (BR-01 discipline). A successful sync prunes
  cache versions no longer referenced by the lock; removing a plugin removes all its cached versions.
- **Report.** `forge sync` ends its report with the installed plugin set, per-harness status, and the `variants`
  values, so the variant tag is visible without a wave-2 command.

### 5. Delivery: emitters and registrars

**Emitters** (domain, pure): `PluginPackage` × harness → output files + portability report. v0.8 has two:
`claude` (the canonical Claude Code layout: `.claude-plugin/plugin.json`, `skills/`, `commands/`, `agents/`,
`hooks/`, `.mcp.json`, `output-styles/`) and `factory` (the **same canonical layout** plus the generated
`SessionStart` rule hook; Droid translates the layout on install per the Complete-don't-compete section). Output
goes to `<cache>/<name>/<version>/<harness>/`.

**Capability.** 0002's `HarnessPluginCapability` is `{emit: EmitterId; register: RegistrarId; installNote?: string}`:
`installNote` is one short harness-specific line the sync plan and report print under that harness's plugin lines
(Droid: "reads it from settings; sync checks whether Droid installed it", followed by the result of #129's read-only
check of Droid's plugin registry; Claude Code: "installs on next start, once you trust the folder", AC-10's
folder-trust note). The field lands
unset in 0002; #56 sets it on `droid` (`factory`, `droid-settings`) and #57 on `claude-code` (`claude`,
`claude-settings`). An enabled harness without a capability (Cursor, Copilot, Cline, Windsurf today) keeps its
loose-resource sync and gets one report line per plugin: "plugins are not supported for <harness> yet".

**Local marketplace.** Each cache root is a forge-owned marketplace with its own name: `crucible-forge-user` for
the user cache, and `crucible-forge-<id>` for a project cache, where `<id>` is the first 12 hex characters of the
sha256 of the project root's canonical absolute path. Distinct names are required: Claude Code resolves a
same-name `extraKnownMarketplaces` entry from the highest-precedence settings file whole, and its marketplace state
is user-wide, so a shared name would let a project entry shadow the user catalog or another project's. Forge writes
both catalog files — `.claude-plugin/marketplace.json` (read by Claude Code) and
`.factory-plugin/marketplace.json` (read by Droid) — each with one entry per installed plugin carrying the plugin's
`name`, `version` and a relative-path `source` pointing at that harness's own emitted output
(`<name>/<version>/claude-code/` or `<name>/<version>/droid/`), so per-harness vendor overrides reach the right
harness. Forge rewrites these files whole on
every install; they are cache files, not user files. Because the harness installs from forge's copy of the locked
bytes, the installed bytes are the locked bytes and a harness's own update cannot move off the lock.

**Registrars** (infrastructure) are file-only and run no harness CLI (the opt-in Droid CLI activation below runs
after their files are committed). Each writes two keyed entries (section 6):
`extraKnownMarketplaces["<marketplace>"]` (source: the cache root, an absolute path) and
`enabledPlugins["<name>@<marketplace>"] = true`, with `<marketplace>` the scope's name above. The sync report prints
the marketplace name and plugin IDs.

| Harness | Project scope | User scope | Rules |
|---|---|---|---|
| Claude Code | `.claude/settings.local.json` (`directory` source) | `~/.claude/settings.json` | files in `.claude/rules/` (user: `~/.claude/rules/`) |
| Droid | `.factory/settings.local.json` (local-path source) | `~/.factory/settings.json` | generated `SessionStart` hook in the plugin |

Project scope writes the harness's local settings file, not the shared one, because the marketplace path is absolute
and the cache is per machine. Both harnesses install settings-declared plugins themselves (Claude Code on next start,
only once the user trusts the folder); the plan says so. Droid does not install them in every setup, so after each sync
and in the dry run forge reads Droid's plugin registry (`~/.factory/plugins/installed_plugins/`) and warns for each
delivered plugin Droid has not installed (#129). The check only reads files. `forge sync` installs only `scope: project` entries from the
project config and `forge sync --global` only `scope: user` entries from the user config (§4): the two scopes never
share a sync run, a lockfile, a cache root or a marketplace name. Uninstall removes the plugin's two keys, its rule files, and
its cache entry; the marketplace key goes when the last plugin in that scope goes, except that Droid's user-scope key
stays while Droid still records forge's Droid-only marketplace (§5, "Marketplace cleanup"). A key changed outside
forge since forge wrote it now belongs to the user: uninstall keeps it and warns, naming the key.

**Droid CLI activation (opt-in, v0.9.0, #134).** Some Droid setups never install a marketplace that is only declared
in settings: Droid 1.24 in Airgap/BYOK mode, and Droid 1.27.0 without a login, where `droid plugin marketplace list`
stays empty and `droid plugin install` fails with "Add the marketplace first". For those, the user config can opt in:

```yaml
harnesses:
  - id: droid
    enabled: true
    plugin_activation: cli   # settings (default) | cli
```

- **Where it is valid.** `harnessConfigSchema` (`src/infrastructure/config/schema.ts`) gains the optional key and
  `HARNESS_KEYS_READ` lists it, so it is never reported as unread. The config loader accepts it only on the `droid`
  entry of the user config (`~/.crucible/forge.config.yaml`), so it covers `scope: user` plugins only; on another
  harness or in a project config, loading fails with a named error that says where the key is valid. Project scope
  stays file-only: Droid's CLI writes a project install into the shared `.factory/settings.json` (forge writes
  `settings.local.json`) and records every marketplace in `~/.factory/settings.json`, outside the project's
  transaction. A project `forge sync` never runs a harness CLI, whatever the user config says.
- **Architecture.** `HarnessPluginCapability` gains `activate?: ActivatorId`, set to `droid-cli` on `droid` only. A
  pure domain planner turns the delivered plugins, a snapshot of Droid's registry and the activation record into an
  ordered command list; an infrastructure runner resolves `droid`, runs the list and returns one result per command.
  The dry run calls only the planner.
- **Marketplace root.** Droid names a marketplace added from a local directory after the directory's basename, and a
  catalog entry cannot point outside that directory. With `cli`, forge keeps a Droid-only marketplace root at
  `~/.crucible/forge/marketplaces/crucible-forge-user/`. Its `.factory-plugin/marketplace.json` is
  `{name: "crucible-forge-user", owner: {name: "Crucible Forge"}, plugins: [{name, version: <emitted>, source:
  "./<name>/<emitted>"}]}`, where `<emitted>` is the lock entry's `emitted.droid`, else its manifest `version` (the
  value the cache catalog already uses). `<name>/<emitted>/` holds a copy of `<cache>/<name>/<emitted>/droid/` with
  the same bytes, so `outputs` and `variants` do not change. The root's files are cache files planned in the sync
  transaction, so a rollback restores them. The cache root keeps both of its catalogs in both modes; only the Droid
  registrar's `extraKnownMarketplaces["crucible-forge-user"]` points at the Droid-only root instead. Claude Code's
  catalog and keys do not change. Forge rewrites the root whole on every sync that uses it. When the setting goes back
  to `settings` or the last user plugin delivered to Droid goes, the key points at the cache root again and the root
  goes once Droid no longer records a marketplace there (see "Marketplace cleanup").
- **Activation record.** `~/.crucible/forge/marketplaces/activation.json` is `{"version": 1, "droid": "<absolute path>",
  "plugins": {"<name>": "<outputs.droid hash>"}}`: what forge last activated and the `droid` it used. It records what
  Droid did after the commit, so it lives outside the transaction and outside state. Forge writes it atomically
  (temporary file, then rename) after each successful command: `install` and `update` set the plugin's entry,
  `uninstall` deletes it, and an entry whose plugin Droid no longer records as installed from `crucible-forge-user` is
  dropped without a command. An `uninstall` skipped by the ownership check also drops its entry: that plugin's key now
  belongs to the user, and forge does not retry it. Forge deletes the record itself only once it has no entries and
  Droid's registry, re-read after the commands, shows no stale marketplace record (see "Marketplace cleanup"), so a
  failed command, or one skipped after a timeout, keeps it and the next sync retries. Installs Droid makes on its own
  from the settings-declared marketplace never keep it (state table, row S3). A missing record, or one that is
  unreadable or has another `version`, reads as empty; an unreadable one also warns. The dry run reads it.
- **Finding `droid`.** Through the PATHEXT-aware resolver in `src/infrastructure/fs/executable.ts`; when `PATH` has
  none (for example in a scheduled run, whose `PATH` lacks the user's shell setup), the record's `droid` if it is
  still an executable file. Forge spawns the resolved path with an argument list (no shell) and stdin closed. On
  Windows a resolution to a `.cmd` or `.bat` file counts as missing, with the path in the warning, because running it
  needs a shell. The minimum is Droid 1.27.0, the probed version (§11): forge first runs `droid --version`, and a
  lower or unparseable version skips the step with one warning naming the found and minimum versions.
- **Activation step.** After every committed `forge sync --global` with `cli` (never after an abort, a rollback or a
  dry run), forge reads Droid's registry under `~/.factory/plugins/` the way the #129 check does: the marketplace
  records `known_marketplaces/*.json` (`{name, entry: {source: {source, path}}}`) and the install records
  (`{pluginId, entry: {scope}}`), counting only installs whose `entry.scope` is `user`. Paths compare after resolving
  symlinks on both sides. Each command has a 120-second timeout; after the first timeout forge skips the remaining
  commands with one warning. Droid's commands can write or delete one settings key each: the marketplace commands
  `extraKnownMarketplaces["crucible-forge-user"]`, and `install`, `update` and `uninstall` of a plugin
  `enabledPlugins["<name>@crucible-forge-user"]`. **Ownership check:** forge runs a command only when that key in
  `~/.factory/settings.json` is absent or still holds the value whose hash state records. A key changed outside forge
  (for example `enabledPlugins[<id>]` set to `false`, which `forge uninstall` keeps and warns about, §5 Registrars)
  belongs to the user. Forge skips the command and warns, naming the key, exactly as keyed cleanup does. The planner
  gets the kept keys from the owned-key removal plan and the current values of the keys still present.
  With no plugin delivered to Droid at user scope, steps 1 and 2 do not run; step 3 runs, then the marketplace
  cleanup. After any command, the key restore runs (below); the state table lists every case.
  1. `droid plugin marketplace add <root>` when Droid has no marketplace `crucible-forge-user`. When Droid has it from
     another path, `droid plugin marketplace remove crucible-forge-user` runs first. Droid deletes forge's key while
     removing and `add` writes the same value back; a key left missing is written again by the key restore, and a
     missing forge-owned key is not drift (§6). A `remove` or `add` that exits non-zero skips step 2 but not step 3:
     Droid's `uninstall` needs no registered marketplace (§11). One that times out skips every remaining command, step 3
     included, like any timeout. Forge re-reads the install records after this step, because the effect of `marketplace
     remove` on existing installs was not probed.
  2. `droid plugin install <name>@crucible-forge-user --scope user` for each delivered plugin Droid has not
     installed, and `droid plugin update <name>@crucible-forge-user --scope user` for each installed one whose
     `outputs.droid` hash differs from the record's. Droid records its own version id (for example `mxrx6vx1`), not
     the manifest version, which is why forge keeps the record. An empty record means one `update` for every
     installed plugin.
  3. `droid plugin uninstall <name>@crucible-forge-user --scope user` for each plugin Droid records as installed from
     `crucible-forge-user` that this sync does not deliver to Droid (removed from `plugins:`, or Droid left its
     `harnesses`). It runs after forge removed its keys, which already disables the plugin for Droid; Droid's
     uninstall then drops its own copy and leaves the settings file alone. A Droid marketplace record the sync no
     longer uses is removed by the marketplace cleanup below, never by step 3.
- **Leaving `cli`.** A committed user sync while the setting is `settings` (or the key is gone) runs the teardown when
  the record has entries, or when Droid's registry has a stale marketplace record (below) even though the record is
  missing or unreadable. The teardown is decided from Droid's registry each time (rows S1 to S3): while a stale
  marketplace record exists, `uninstall` for each plugin Droid records as installed from `crucible-forge-user` (each
  came through the Droid-only root), then the marketplace cleanup; otherwise `uninstall` only for the record's plugins
  that Droid still records, so installs Droid made on its own from the settings-declared marketplace are left alone;
  then the key restore (below). Forge's keys that are present hold forge's values (drift would have blocked the sync),
  so the commands pass the ownership check. After a failed or timed-out `uninstall`, or one skipped after a timeout, the
  record keeps that entry, with its `droid` path, and the next `settings` sync runs the teardown again. These two
  triggers are the only way a `settings` sync runs a harness CLI.
  Disabling Droid runs nothing: a disabled harness keeps its files and state (`docs/safety-contract.md`), so the
  record, the root, forge's keys and Droid's copy stay, and the teardown runs when Droid is enabled again.
- **Marketplace cleanup.** Droid keeps a marketplace's first path: while its record of `crucible-forge-user` points at
  the Droid-only root, it ignores a marketplace key that points elsewhere (§11), so a later `settings` sync would
  deliver plugins Droid never lists. That record is **stale** when the committed run does not use the root: the setting
  is `settings`, no plugin is delivered to Droid at user scope (none is configured for it, or Droid left `harnesses`),
  or `forge uninstall --global` runs. Paths compare after resolving symlinks; a root deleted by hand compares by its
  absolute path. Forge reads Droid's registry before planning the transaction, so the plan knows whether a stale record
  exists. While one does, the transaction keeps the root's files as they are, and the Droid registrar's desired keys
  include `extraKnownMarketplaces["crucible-forge-user"]` with its `settings`-mode value (the cache root) even when no
  plugin needs it: the transaction keeps the key, repoints it from the root, or re-adds it when it is missing (a missing
  forge-owned key is not drift, §6). After the `uninstall`s, the cleanup runs `droid plugin marketplace remove
  crucible-forge-user`, which Droid refuses while forge's marketplace key is absent (§11). It runs only when every
  `uninstall` before it succeeded or was skipped by the ownership check; after a failed or timed-out one it waits for
  the next sync, so a lost record never hides a Droid copy still installed. Because of the key rule, the command never
  depends on the key having survived an earlier sync, a hand edit or a lost record; because of the root rule, it never
  runs against a directory forge deleted. Once the command succeeds, Droid's registry has no stale record, so the key
  restore removes the root and, when no delivered plugin needs it, the marketplace key; if the key restore fails, the
  next sync's transaction does both, because its registry read finds no stale record. If the command fails, times out or
  is skipped, the root, the marketplace key, the record and Droid's stale record stay, and the next user sync runs the
  cleanup again, with or without plugins. In `cli` mode with plugins delivered, a record at another path is step 1's
  job, not the cleanup's.
- **Key restore.** Droid's `uninstall` deletes `enabledPlugins[<id>]` and its marketplace commands delete the
  marketplace key, also when the committed run still wants that key: `settings` mode delivers the same
  `<name>@crucible-forge-user` ids the teardown uninstalls, and the cleanup needs the marketplace key. So after every
  activation step that ran at least one command, whatever the commands' results, forge re-reads Droid's registry and
  `~/.factory/settings.json` and runs a keys-only transaction that brings forge's Droid keys to the committed run's
  desired state: each desired plugin key that is now absent is written again (a missing forge-owned key is not
  drift, §6); the marketplace key holds the run's value (the root in `cli` mode with plugins; the cache root while a
  stale record remains or a delivered plugin needs it) and is removed otherwise; and once no stale record remains, the
  Droid-only root goes when the run does not use it. Like the sync transaction, it writes only forge-owned keys that
  are absent or still hold forge's value. Restoring plugin keys never waits for the cleanup. If the transaction fails,
  forge warns, and the next user sync writes the same state in its own transaction, which always holds the desired
  keys of its mode (state table).
- **State table.** Every committed user sync with Droid enabled, and every `forge uninstall --global` that runs the
  step, lands in one row. "Stale" is a Droid record of `crucible-forge-user` at the Droid-only root while the run does
  not use the root; the record is the activation record; "cleanup" is `marketplace remove`, held back after a failed or
  timed-out `uninstall`.

  | Row | Run | Droid's `crucible-forge-user` record | Activation record | Sync transaction | Commands | Key restore and record |
  |---|---|---|---|---|---|---|
  | C1 | `cli`, plugins for Droid | none, or another path | any | `cli` keys (marketplace key at the root); root written | step 1 (`add`; another path: `remove`, `add`), step 2, step 3 | keys Droid deleted written again; record updated per command |
  | C2 | `cli`, plugins for Droid | at the root | any | as C1 | step 2 (`update` for all when the record is empty), step 3 | as C1 |
  | C3 | `cli`, no plugin for Droid | at the root (stale) | any | no plugin keys; marketplace key at the cache root; root kept | step 3 for every install from `crucible-forge-user`, then the cleanup | remove succeeded: marketplace key and root removed; otherwise both kept; record deleted once empty with no stale record |
  | C4 | `cli`, no plugin for Droid | none, or another path | any | no Droid keys; root removed | step 3 for every install from `crucible-forge-user`, if any | record deleted once empty |
  | S1 | `settings` | at the root (stale) | any | `settings` keys, marketplace key at the cache root even with no plugin; root kept | `uninstall` for every install from `crucible-forge-user`, then the cleanup | delivered plugins' keys written again in every case; remove succeeded: root removed, marketplace key removed unless a plugin needs it; otherwise both kept; record deleted once empty with no stale record |
  | S2 | `settings` | none, or another path | has entries | `settings` keys; root removed | `uninstall` for each record plugin Droid still records | delivered plugins' keys written again; record deleted once empty |
  | S3 | `settings` | none, or another path | absent, empty or unreadable | `settings` keys; root removed | none (AC-27) | an empty or unreadable record is deleted |
  | U1 | `forge uninstall --global` | at the root | any | no Droid keys but the marketplace key (cache root); root kept | `uninstall` for every install from `crucible-forge-user`, then the cleanup | remove succeeded: marketplace key and root removed; otherwise kept and printed; record removed |
  | U2 | `forge uninstall --global` (`cli` or a record) | none, or another path | any | no Droid keys; root removed | `uninstall` for every install from `crucible-forge-user`, if any | failures printed; record removed |

  Each row is safe: no command runs on a key that is not forge's (ownership check), no plugin key the run delivers stays
  absent after the key restore, and the root and the marketplace key stay while Droid's record points at the root. Each
  converges: the next sync's row comes from Droid's registry and the record as the commands left them, so it retries
  only what failed (C1 with `add` succeeding and `install` failing is C2 next time; a failed `uninstall` keeps its
  record entry, and in C3 and S1 the stale record stays until the cleanup succeeds). A fully successful run moves C1 to
  C2, C3 to C4, and S1 and S2 to S3; C4 and S3 run no command once Droid records nothing more of forge's. U1 and U2
  print what failed, since no later sync runs.
- **Duplicate marketplace.** The #125 workaround, `droid plugin marketplace add ~/.crucible/forge/plugins`, registers
  forge's cache under the name `plugins` and installs a second copy. In both modes, the #129 check warns once for each
  Droid marketplace record of another name whose path resolves to the cache root or the Droid-only root, with the
  remedy `droid plugin marketplace remove <name>`. Forge does not remove it.
- **Failures.** A missing or too-old `droid`, a non-zero exit or a timeout cannot roll back the committed sync. Forge
  prints one warning per failed command with the command line, the exit code (or "timed out") and the first line of
  stderr; the #129 check line still reports what Droid has installed; sync exits 0, like the #129 check. Each step is
  decided from Droid's registry and the record, so the next sync retries.
- **Plan, report, uninstall.** The dry run runs no command, not even `droid --version`, and lists the commands the step
  would run under the Droid plugin lines. With `cli`, Droid's `installNote` reads "forge installs it with the droid CLI
  after sync", and the #129 hint (`src/application/commands/sync/messages.ts`) says to run `forge sync --global` again
  to retry the activation. While a stale marketplace record exists, the plan also says that the marketplace key and the
  root stay for the cleanup. `forge uninstall --global`, when the setting is `cli`, the record exists or Droid has a
  stale marketplace record, removes forge's keys, keeping (or re-adding) the marketplace key while Droid has a stale
  record, and keeps the root while Droid's record points at it; then runs step 3 for every plugin Droid records from
  `crucible-forge-user` (with the ownership check, so a kept key skips its plugin's `uninstall`); then the marketplace
  cleanup and the key restore, which removes the root and the marketplace key once Droid's record is gone (rows U1, U2);
  then removes the record. The root and the record join its `FORGE_PATHS`. No later sync can retry a command that failed
  or was skipped there, so uninstall prints each one as a command to run by hand, with the key that blocked it. When the
  cleanup did not succeed, the root and the marketplace key stay, so the printed `droid plugin marketplace remove
  crucible-forge-user` works, and uninstall prints the root's path to delete after it; Droid deletes the key when the
  command succeeds. The §7 `plugin add`, `remove` and `update` commands end their `--global` runs with the same step; in
  `--json` mode its warnings join the result's `warnings`.
- **Safety contract.** These commands are the one place where a harness program edits forge-owned keys outside
  forge's transaction: they run after the commit and cannot be rolled back, and Droid reformats the settings object
  it touches (comments kept, values equal to forge's, §11). State hashes compare canonical values, so the reformat is
  not drift. The #134 PR adds a BR-12 row to `docs/safety-contract.md` and `scripts/safety-ledger.ts`: run a harness
  CLI only after a committed user-scope run that opted in or that tears down an earlier opt-in (the record or a stale
  marketplace record), and only on keys forge owns with the values forge wrote; never after an abort or in a dry run.
  `bun run check:contracts` must pass.
- **Downgrade.** A forge older than v0.9.0 ignores the key, points the marketplace key back at the cache root and
  leaves the root, the record and Droid's copy behind. `docs/plugins.md` says to set `plugin_activation: settings` and
  run `forge sync --global` until a sync runs no Droid command (teardown and marketplace cleanup done) before
  downgrading.
- **Unchanged.** With the default `settings`, none of this runs and no harness CLI runs (AC-9), unless an earlier
  `cli` setting left a teardown. Registrar keys, state, drift rules and rollback are the same in both modes.

### 6. Safety: keyed-merge mutation

**New mutation kind.** `KEYED_MERGE` joins `MUTATION_TYPES` (today a closed 4-kind union consumed by the transaction
layer and the safety ledger). Its PR amends the frozen contract in the open with **new keyed-merge behavior rows**
rather than re-scoping existing ones: spec 0001, `docs/safety-contract.md`, and `scripts/safety-ledger.ts` gain
BR-11 rows (key-level ownership; cleanup removes owned keys only; state persistence; whole-file snapshot/rollback),
and `bun run check:contracts` must pass. Keyed-merge cases join the native-macos/native-windows lanes.

- Forge owns specific key paths only, never whole files: object members (`extraKnownMarketplaces["<name>"]`,
  `enabledPlugins["<id>"]`) and array entries. Sibling user keys are never touched.
- **Arrays merge by identity key, not by index.** Each owned array path declares its identity: a field
  (`plugins[].name` in catalogs) or, for arrays of strings, the value itself. Forge finds the entries it owns
  (recorded in state) by identity and replaces each one whole, never deep-merging user fields into it; it keeps
  existing order, appends new entries, and on removal deletes exactly its own. A user entry with a forge-owned
  identity is a drift conflict unless its value already equals forge's, which forge adopts as its own; duplicate or
  missing identities in an owned array, and duplicate member names on an owned path, are a named error. The approach
  follows the `mergeByKey` helper in
  [AdaptUI](https://github.com/NazarUsik/AdaptUI/blob/main/src/utils/object/merge.ts) (MIT): same semantics, not the
  code, which rebuilds objects through lodash (dropping comments), uses one key at every depth, folds keyless entries
  into one, and cannot delete. Forge applies each change as a targeted text edit located through `jsonc-parser`'s
  parse tree and scanner, not its `modify` helper (which reformats the touched line and moves trailing comments), so
  comments, formatting, member order and a byte order mark keep their bytes.
- Removing a key also removes each object or array on its path that the removal leaves empty (no members and no
  comments), including one that was already empty before forge's install, because state records forge's values, not
  their containers; an empty settings object means the same to the harness as an absent one. An install followed by
  an uninstall restores the original bytes when forge's keys went into containers that hold other members or that
  forge created. The settings file itself stays, even when forge created it.
- A missing target file is created with only forge's keys. Planning rejects a merge when a forge-owned key was
  modified externally without `--force` (drift error, like file drift today), and when the file is unparseable.
  Backups cover the whole file; rollback restores the snapshot.
- JSON/JSONC only in v0.8. TOML (Codex) comes with the v0.10 harness wave (section 9).

**State v3.** State entries gain `ownedKeys`: key path (array entries by identity, e.g. `plugins[name=foo]`) → sha256
of the merged value (the algorithm state v2 uses for file hashes), so removal touches only forge's keys and drift
detection compares values. Migration mirrors the v2 rules (`src/infrastructure/config/state.ts`): the v2→v3 upgrade
happens only inside a committed transaction; the schema parses strictly; older CLIs refuse a v3 file at state parse
(the existing strict schema already rejects unknown versions); the v3 CLI adds a named downgrade-refusal error for
any version greater than 3. A v2 file reads and upgrades transparently, with empty `ownedKeys`.

**`--force`.** New flag on `forge sync`, `forge plugin add`, and `forge plugin update`: permits overwriting
externally modified forge-owned keys and files (drift), and nothing else. The plan always lists what `--force`
overrode. `--force` wins for the run over `sync.local_conflict_strategy`. It does not override `keep_local`, which
is a sync retention setting, not a conflict strategy: with `keep_local: true` `forge sync` deletes no tracked file,
with or without `--force`; `forge uninstall` ignores it and removes every tracked file. Keyed cleanup deletes no
file, so it runs under `keep_local` too: forge removes the keys it no longer declares and never the shared settings
file. `--yes` (non-interactive confirm) never implies `--force`.

### 7. Commands

Every new command supports `--json` and full flag equivalents; mutating commands also support `--yes`, and cancel
exits non-zero.

| Command | Purpose | Issue |
|---|---|---|
| `forge plugin validate [path]` | Static validation + per-harness portability report (also runs before every install) | #55 |
| `forge sync` | Resolves, locks, emits and installs everything in `plugins:` per the §4 lock discipline | #55, #56, #57 |
| `forge plugin add <name> --source local:<path>\|git:<url> [--path …] [--ref …] [--scope …] [--force]` | Record the plugin in config, resolve, lock, install | wave 2 (v0.8.x) |
| `forge plugin remove <name>` / `forge plugin update [name]` | Remove owned keys and files / re-resolve `ref` and relock | wave 2 (v0.8.x) |
| `forge plugin list [--json]` | Installed plugins, versions, per-harness status and `variants` | wave 2 (v0.8.x) |
| `forge marketplace emit [--check]` | Producer catalogs (section 8) | wave 2 (v0.8.x) |

`forge status` and `forge health` report plugin drift between lock, cache, and harness settings (wave 2, with
`plugin list`). The repo-root `SKILL.md` (forge's agent surface) describes the plugin workflow and ships with
`plugin add`, together with the skills-ref validation port (moved out of #55 to keep it under the size limit).
`docs/plugins.md` (the first-run how-to: config block, what sync writes, the restart/folder-trust step) ships with
#56.

### 8. Marketplace emit (producer side, v0.8.x)

`forge marketplace emit` turns a repo of plugin packages into a marketplace that Droid and Claude Code can install
from without forge. Input is a `marketplace:` section in the producer's forge config (`name`, `owner`, `plugins:`,
a list of package paths, and `output:`, a repo-relative directory, default `dist/plugins/`). Neither harness reads
the Agent Plugins source layout directly (the `dev.crucibledx.forge/` namespace, portable `mcp.json`), so emit
**publishes harness-ready packages**: it runs the §5 emitter for each package and harness into
`<output>/<name>/<harness>/` (`claude-code`, `droid`) and points each catalog at its own harness's tree, never at the
source packages. Trees are per harness because §1's vendor-folder precedence can resolve different component bodies
for each harness (for example `com.anthropic/commands/review.md` vs `ai.factory/commands/review.md`); Droid's layout
translation changes paths, not which override forge selected. Both trees use the canonical Claude layout. Because no
forge runs on the consumer side to place loose files, rules in a published package always use
the generated `SessionStart` rule hook (Claude Code also adds `SessionStart` hook output to context); path-scoped
rules are approximated as always-on and reported. Output is the emitted trees plus
`.claude-plugin/marketplace.json` (entries → `<output>/<name>/claude-code/`) and `.factory-plugin/marketplace.json`
(entries → `<output>/<name>/droid/`), one entry per declared package with its manifest `name`, `version` and that
relative-path source. Producers commit all of it.

- Every declared package passes `forge plugin validate` first; one failure aborts emit before any write.
- Forge owns `<output>/<name>/` for each declared package whole (both harness trees) and rewrites it on every emit.
- Catalogs are written through the keyed-merge mutation (section 6). Forge owns only the `plugins[]` entries for the
  packages it declares, plus top-level fields when it creates the file; hand-written entries survive.
- `--check` writes nothing and exits non-zero, naming each stale catalog or emitted tree, when the files differ from
  what emit would write. Producers run it in CI.

### 9. Later releases

| Item from the original plan | Where it goes |
|---|---|
| Codex and Copilot delivery (`agent-plugins` emitter, Codex/Copilot registrars, TOML keyed merge, their load checks, marketplace catalogs as a source and the Codex/Copilot emit locations) | v0.10 harness wave, after the v0.9 compile release |
| Cursor (`cursor` emitter) and Devin registrar | v0.11 harness wave |
| OpenCode and Kilo (`shim` emitter: a generated JS plugin carrying components through their transform APIs) | v0.11 harness wave |
| Cline and custom harnesses (`pseudo` emitter: data-driven placement via the 0002 `components` model) | v0.11 harness wave |
| Antigravity | Backlog, conditional on owner capacity |
| Semver ranges over tags, tag/manifest version check, `forge plugin outdated` / `revert`, lockfile `previous:` | v0.10 harness wave, with the source work |
| Archive (HTTPS + sha256) and npm sources, `forge plugin import`, `apm.yml` as a source | Backlog, not scheduled |
| Plugin default settings (opt-in keyed merge, `--accept-settings`, `settings: allow`) | v0.10 harness wave |
| `forge plugin pack`, `npx plugins` interop | Backlog, not scheduled |

Amended by 0008: Codex plugins are delivered at user scope under $CODEX_HOME.

### 10. Direction: from delivery to artifact management

With this spec, forge stops being a file sync and becomes a package manager for coding harnesses. A plugin is an
artifact: named, versioned, content-hashed, fetched from a repository, pinned in a lockfile, and installed into
targets. The consumer side reads like npm, but the closer model is the Maven/Gradle family: one declarative source, a
fixed lifecycle (validate → resolve → emit → install), and one output variant per target. That is why the lockfile
records per-harness output hashes and a `variant` per harness: the compile step (spec 0005, planned for v0.9) changes
outputs, not sources, and benchmarks compare variants. Boundaries stay: no transitive dependency resolution (APM),
no registry hosting, and no compiler work in this spec.

### 11. Amendment rationale (v0.9.0)

#134 came out of #125: Droid 1.24 in Airgap/BYOK mode never installed the settings-declared marketplace, and v0.8.0
only added the read-only check (#129). Droid CLI 1.27.0 was probed on 2026-12-17 with a throwaway `HOME` and no
login:

| Probe | Result | Design consequence |
|---|---|---|
| Settings-declared local marketplace only | `marketplace list` empty; `marketplace update <name>` "not found"; `install` "Add the marketplace first" | Activation needs `marketplace add` |
| `marketplace add <dir>` | Registered under the directory basename (manifest `name` is only the display name); writes `extraKnownMarketplaces[<basename>]` with forge's value shape into `~/.factory/settings.json`, even from a project; no write when an equal key exists | Droid-only root named `crucible-forge-user`; user scope only |
| Catalog source `../..` outside the root | `install`: "Could not locate plugin in marketplace" | Tree copies inside the root |
| `install --scope user` / `--scope project` | Writes `enabledPlugins[<id>]: true` into `~/.factory/settings.json` / the shared `<project>/.factory/settings.json`; Droid version id is its own, not the manifest's | User scope only; activation record |
| `update <id>` after a catalog change | Installs the new tree | Step 2 |
| Forge's settings key removed | Marketplace unlisted, plugin disabled; Droid's copy and records stay | Step 3 runs `uninstall` |
| `uninstall` without keys / `marketplace remove` without key | Succeeds, settings untouched / refused ("Unable to resolve plugin settings") | The cleanup keeps or re-adds forge's key until `marketplace remove` succeeds |
| Settings key path changed under a registered marketplace | Unlisted; `marketplace add` reports "already registered from a different source" | Remove then add in step 1; marketplace cleanup when the root is unused |
| Edits by Droid | Touched object reformatted, comments kept, values equal to forge's | No drift |
| Registry records | `known_marketplaces/<name>-<hash>.json` is `{name, entry: {source: {source: "local", path}, installLocation, lastUpdated, autoUpdate}}`; install records are `{pluginId, entry: {scope, installPath, version, source}}` | Registry reads in the activation step |
| Not probed | `marketplace remove`'s effect on existing installs; `remove` by name while forge's key points elsewhere than Droid's record; `remove` while the recorded directory is missing | Re-read after step 1; root kept until the cleanup succeeds; AC-35, AC-36 |

## Rollout

v0.8.0 is the first four steps; the rest lands as v0.8.x before v0.9 work starts. Each step is one issue and one PR
(under ~1,500 changed lines), in dependency order:

- **crucibledx/forge-cli#55** (needs 0002 PR 1): package parser, vendored schemas, `forge plugin validate`, portability
  report types, `plugins:` config, `local`/`git` sources per §3, cache, lockfile with `contentHash`/`outputs`/
  `variants`, and the `cover-all` fixture (`e2e/fixtures/plugins/cover-all/`: every kind in section 2, with expected
  adaptations and drops per harness as data). The skills-ref SKILL.md validation port is **not** here; it ships with
  the wave-2 SKILL.md issue.
- **crucibledx/forge-cli#54**: keyed-merge mutation (JSONC), state v3, `--force`, the BR-11 contract and ledger
  amendments, native-lane cases.
- **crucibledx/forge-cli#56** (needs #53, #54, #55): `factory` emitter, local marketplace, Droid registrar, the
  plugin steps in `forge sync` planning, the `droid` capability, and `docs/plugins.md`.
- **crucibledx/forge-cli#57** (needs #53, #54, #55; rebases on #56's sync wiring if it lands first): `claude` emitter,
  Claude Code registrar, rule files, and the `claude-code` capability.
- **Wave 2 (v0.8.x):** `plugin add/remove/update`; `plugin list` with status/health drift and the repo-root
  `SKILL.md` (+ skills-ref port); `forge marketplace emit` and `--check`; the 0004 load check. Docs per step; web
  repo after v0.8 (0002).
- **crucibledx/forge-cli#134 (v0.9.0):** Droid CLI activation (§5): the `plugin_activation` key and its errors, the
  `activate` capability with its planner and runner, the Droid-only root, the activation record, step 3, leaving
  `cli` and the marketplace cleanup, the duplicate-marketplace warning, the BR-12 row in `docs/safety-contract.md`
  and `scripts/safety-ledger.ts`, `docs/plugins.md` and `docs/forge.config.yaml`, `DROID_VERSION` 1.27.0 in
  `scripts/harness-cli.ts`, and the CLI-activation case in the 0004 load check. One PR; if it would pass ~1,500
  changed lines, the version bump and the load-check case go first as their own PR.

## Open questions

- The minimum Droid version is 1.27.0 because that is the version probed. Moving the load check's `DROID_VERSION` from
  1.20.0 to 1.27.0 also moves the other Droid load-check jobs; the #134 PR reports any job whose result changes, and
  if 1.27.0 cannot be pinned, the minimum and AC-35 follow the version that can.
- Project-scope CLI activation is out of scope while Droid's CLI writes the shared `.factory/settings.json`. Revisit
  if Droid adds a local-settings target for `install --scope project`.
- Droid's settings-declared local-path marketplace source shape and its `SessionStart` hook output contract are
  spikes in #56 against the pinned Droid CLI. If Droid cannot declare a local-directory marketplace in settings, #56
  proposes the alternative as a spec change in its PR; it does not invent one. If the `SessionStart` output contract
  fails, v0.8 reports Droid plugin rules as not delivered, the portability report says so, and rule delivery for
  Droid moves to a follow-up.

## Acceptance contract

| ID | Wave | Behavior that must be true | Check (type) | How to run / evidence |
|------|------|----------------------------|--------------|-----------------------|
| AC-1 | v0.8.0 | `forge plugin validate` accepts a conformant Agent Plugins 1.0 package; rejects missing `$schema`/`name` and non-semver `version`; unknown top-level fields warn, never fail | test | validator unit tests + conformance fixtures |
| AC-2 | v0.8.0 | A git plugin source's `ref` (branch, tag or SHA) resolves to a commit SHA that is locked; with neither `ref` nor `branch`, `main` is assumed; an explicit `branch` warns; `branch` explicitly written with `ref` (checked before the schema default), and plugin sources with `layout`/`include`/`exclude`/`map`, each fail with a named error | test | git resolver + config schema unit tests |
| AC-3 | v0.8.0 | The lockfile records name, version, source descriptor, resolved SHA, `contentHash` (skills-lock v2 algorithm) and per-harness `outputs`; `forge sync` installs exactly the locked content even after the source branch moves | test + e2e | lockfile unit tests + sync e2e with an advanced fixture branch |
| AC-4 | v0.8.0 | Sync follows the §4 lock discipline: creates a lock entry when missing, installs the lock verbatim when the source descriptor is unchanged, relocks on a descriptor change or a changed `local` content hash (and reports it), and aborts before any write when a `local` path does not exist | test + e2e | sync e2e per branch of the discipline |
| AC-5 | v0.8.0 | `outputs[<harness>]` covers the plugin directory and loose rule files; `variants[<harness>]` follows the section 4 formula: identical for the same delivered bytes regardless of config order, project path, scope or time, and different when any delivered byte for that harness changes, including an edit to rule text only | test | variant unit tests: two project roots, reordered config, one-byte change in the plugin, rule-text-only change with an unchanged manifest version |
| AC-6 | v0.8.0 | A plugin that fails validation aborts the sync before any write; a cache miss with an unreachable source aborts before any write with a source error naming the plugin | e2e | failing-validation + offline-cache-miss sync e2e |
| AC-7 | v0.8.0 | The portability report names every adaptation and drop in section 2 per harness, at validate and at sync | cli snapshot | `forge plugin validate` and `forge sync` output on the `cover-all` fixture |
| AC-8 | v0.8.0 | The `claude` and `factory` emitters reproduce their golden output from the `cover-all` fixture (same canonical layout; `factory` adds the `SessionStart` hook), with no absolute paths in it | test | golden snapshot suite per emitter + absolute-path grep |
| AC-9 | v0.8.0 | Droid registration writes `extraKnownMarketplaces["<marketplace>"]` and `enabledPlugins["<name>@<marketplace>"]` (marketplace names per §5) into `.factory/settings.local.json` (project) or `~/.factory/settings.json` (user), invokes no harness CLI with the default `plugin_activation: settings` (CLI activation: AC-26 to AC-37), and the local marketplace lists the locked version | e2e | Droid registration e2e, both scopes; process-spawn assertion |
| AC-10 | v0.8.0 | Claude Code registration writes the same keys into `.claude/settings.local.json` (project) or `~/.claude/settings.json` (user) with a `directory` source, writes rules as `.claude/rules/<plugin>--<name>.md`, invokes no harness CLI, and the plan notes the folder-trust requirement | e2e | Claude registration e2e, both scopes; process-spawn assertion |
| AC-11 | v0.8.0 | Keyed merges preserve comments, formatting, and user sibling keys; external edits to a forge-owned key block the sync without `--force`; an unparseable settings file blocks with a named error; `--force` overrides drift and the plan lists what it overrode | test | jsonc merge unit tests + drift/force cases |
| AC-12 | v0.8.0 | Keyed merges into arrays match entries by the declared identity key, not index: with user entries before, between and after forge's entries (including arrays of strings), a re-run neither duplicates nor drops entries and keeps user order; removal deletes only forge's entries; a duplicate identity or a keyless entry in an owned array fails with a named error | test | array-merge unit tests on catalog and string-array fixtures |
| AC-13 | v0.8.0 | Removing a plugin from `plugins:` and syncing deletes exactly the forge-owned keys and cache entries recorded in state v3, in both scopes, plus any container the key removal leaves empty, and never the settings file; it deletes the plugin's tracked rule files when `keep_local` is false and keeps them when it is true, while key removal runs either way; a forge-owned key edited outside forge blocks that sync without `--force`; `forge uninstall` does the same for project-scope installs, except that it deletes the tracked rule files whatever `keep_local` says and keeps an edited key and warns, naming it | e2e | removal e2e per scope with pre-seeded user keys and one edited forge key, sync run with `keep_local` false and true, uninstall run with `keep_local: true` |
| AC-14 | v0.8.0 | A failed install rolls back the pre-run snapshot, including keyed-merged settings files; `check:contracts` passes with the amended ledger | e2e + contract | rollback e2e with injected apply failure; `bun run check:contracts` |
| AC-15 | v0.8.0 | State v2 files upgrade to v3 inside a committed transaction with empty `ownedKeys`; a v3 file read by an older CLI fails at strict state parse; a state file with a version greater than 3 read by the v3 CLI fails with the named "upgrade forge" error | test | state migration unit tests (upgrade, legacy read, strict-parse refusal, named error on a v4 fixture) |
| AC-16 | v0.8.0 | The cache lives under `.crucible/plugins/` (project) or `~/.crucible/forge/plugins/` (user) with a `.gitignore` of `*`; both local marketplace catalogs list exactly the installed plugins with name, version and relative-path source; a successful sync prunes unreferenced cache versions | e2e | sync e2e, both scopes |
| AC-17 | v0.8.0 | `forge sync` ends its report with the installed plugin set, per-harness status, and the `variants` values | cli snapshot | sync e2e report snapshot |
| AC-18 | v0.8.0 | Only `droid` and `claude-code` declare a plugin capability after #56/#57; an enabled harness without one gets one "not supported yet" report line per plugin, and its loose-resource sync is unchanged | e2e | sync e2e with cursor enabled next to droid; registry unit test |
| AC-19 | v0.8.x | `plugin add`, `remove`, `update` and `list` support `--json` and full flag equivalents, mutating ones support `--yes`, and cancel exits non-zero; `update` relocks a moved `ref` to its new SHA; `list --json` includes `variants` | e2e | agent-mode plugin command e2e |
| AC-20 | v0.8.x | `forge status` and `forge health` report drift between lock, cache and harness settings, including keyed-merge drift | e2e | status/health e2e with seeded drift |
| AC-21 | v0.8.x | The repo-root `SKILL.md` validates against the ported skills-ref rules and describes the plugin workflow | test | skill validation test |
| AC-22 | v0.8.x | `forge marketplace emit` writes one harness-ready tree per declared package and harness, `<output>/<name>/claude-code/` and `<output>/<name>/droid/` (rules as the `SessionStart` hook), and `.claude-plugin/marketplace.json` and `.factory-plugin/marketplace.json` from the `marketplace:` config, one entry per package with its manifest `name`, `version` and a relative-path source pointing at that catalog's harness tree, never the source package; a package with conflicting `com.anthropic/` and `ai.factory/` overrides for the same command yields each harness's own body in its tree; a rerun is byte-identical | test | golden snapshot per catalog and tree from a two-package producer fixture (one with conflicting vendor overrides) + rerun diff |
| AC-23 | v0.8.x | Emit preserves hand-written entries and top-level fields; a declared package that fails validation aborts emit before any write; `--check` writes nothing, exits non-zero naming each stale catalog or emitted tree, and exits 0 when current | e2e | emit e2e: pre-seeded catalog, invalid package, stale and current check cases |
| AC-24 | v0.8.0 | Marketplace identities are distinct per cache root: with a user-scope and a project-scope plugin installed together, and with two projects on one machine, each settings file names its own marketplace, every enabled plugin ID resolves against the catalog that contains it, and removing one scope's or project's plugin leaves the others' keys untouched | e2e | registration e2e: simultaneous scopes, two project roots, both harnesses |
| AC-25 | v0.8.x | A published producer marketplace installs without forge: each harness's own `plugin marketplace add <dir>` + `plugin install <name>@<marketplace>` installs from that harness's tree and lists the plugin enabled at the manifest version, and `claude plugin validate` passes on each emitted tree | e2e | producer case in the 0004 load-check jobs (added by whichever of emit and the load check lands second) |
| AC-26 | v0.9.0 | `plugin_activation` (`settings` or `cli`) loads on the user config's `droid` entry and is not reported as unread; on another harness or in a project config, loading fails with a named error saying where the key is valid | test | schema and config loader unit tests |
| AC-27 | v0.9.0 | With `settings` or the key absent, and no activation record entries or stale Droid marketplace record (state table row S3), no harness CLI runs even with `droid` on `PATH`, also when Droid records installs from `crucible-forge-user` through a marketplace record at the cache root; a project `forge sync` runs none even when the user config has `cli` | e2e | AC-9 runs and a project sync with a recording fake `droid` that must record nothing |
| AC-28 | v0.9.0 | With `cli`, `forge sync --global` writes the Droid-only root in its transaction (catalog name `crucible-forge-user` and owner, entries `./<name>/<emitted>` with `<emitted>` from `emitted.droid` or `version`, trees byte-identical to the cache's Droid trees, `outputs` and `variants` unchanged), points the Droid marketplace key at it, and leaves both cache catalogs and Claude Code's keys as in `settings` mode; an injected apply failure rolls the root back with the rest and runs no `droid` command; when the last user plugin delivered to Droid goes or the setting returns to `settings`, the key points at the cache root and the root stays until the marketplace cleanup succeeds, then goes in the key restore (AC-36, state table rows C3 and S1) | e2e | root e2e with an injected apply failure, last-plugin removal and a mode switch |
| AC-29 | v0.9.0 | Step 1 runs `marketplace add` when Droid has no `crucible-forge-user`, `remove` then `add` when Droid has it from another path, and neither when its path resolves to the root (a symlinked root counts as equal); a `remove` or `add` that exits non-zero skips `install` and `update` but still runs step 3's `uninstall`, and one that times out skips every remaining command, `uninstall` included (AC-32); with no plugin delivered to Droid, step 1 runs no marketplace command, including when Droid has an install record from `crucible-forge-user` but no marketplace record, and step 3's `uninstall` still runs (a stale marketplace record is the cleanup's, AC-36); install records are re-read after step 1 | e2e | fake `droid` on `PATH` that records argv and edits registry fixtures, including a `remove` that deletes an install record |
| AC-30 | v0.9.0 | Step 2 runs `install` for each delivered plugin without a user-scope install record (a project-scope record does not count) and `update` for each whose `outputs.droid` differs from the record, or for every installed one when the record is missing, unreadable (with a warning) or of another version; the record matches its schema, is replaced by rename after each successful command, and loses the entry on `uninstall`; every command is an argument list with no shell and stdin closed | test + e2e | planner unit tests per registry and record state; fake `droid` that asserts closed stdin |
| AC-31 | v0.9.0 | Step 3 runs `uninstall` for each plugin Droid records from `crucible-forge-user` that the sync no longer delivers to Droid (removed, or Droid left its `harnesses`), after the keys are gone, and never runs `marketplace remove` itself; switching to `settings` follows state table rows S1 to S3: with a stale record, `uninstall` for every install from `crucible-forge-user`, then the marketplace cleanup (AC-36); without one, `uninstall` only for the record's plugins Droid still records (an entry Droid no longer records is dropped without a command); the key restore then writes back every delivered plugin's key Droid deleted, whether or not the cleanup ran or succeeded; the record is deleted once empty with no stale record; when an `uninstall` fails or times out, the record keeps that entry, and the next `settings` sync, with no stale record left, runs only that `uninstall` and restores its key; disabling Droid runs nothing and keeps the record and root; `forge uninstall --global` removes the keys (the marketplace key only once no stale record remains), runs `uninstall` for each plugin Droid records from `crucible-forge-user`, record or not (row U2), runs the marketplace cleanup while a stale record exists (row U1), then removes the record, printing each failed or skipped command to run by hand. Ownership check: a command whose settings key is absent or holds forge's recorded value runs; one whose key was changed outside forge (`enabledPlugins[<id>]` set to `false` before `forge uninstall --global`) is skipped with a warning naming the key, and the key keeps its bytes | e2e | removal, harness-narrowing, mode-switch, disable and uninstall runs with the fake `droid`, which deletes the keys the way Droid does; a failing `uninstall` run followed by a retry sync after the marketplace was removed, checking the plugin key is back after each run; an uninstall run with a user-edited `enabledPlugins` key |
| AC-32 | v0.9.0 | A missing `droid`, a version below 1.27.0 or unparseable, a `.cmd` resolution on Windows, a non-zero exit and a timeout each print one warning (command, exit code or "timed out", first stderr line), keep the committed files and exit 0; after the first timeout the remaining commands are skipped; the next sync retries; with no `droid` on `PATH`, the record's `droid` is used | e2e | fake `droid` modes (absent, old version, exit 1, sleeping past a shortened timeout, `.cmd` on native-windows) |
| AC-33 | v0.9.0 | The dry run runs no command and lists the commands the step would run; with `cli`, Droid's `installNote` and the #129 hint use the `cli` wording; in both modes, a Droid marketplace record of another name whose path resolves to forge's cache root or Droid-only root gets one warning with `droid plugin marketplace remove <name>` | cli snapshot | dry-run and #129 output snapshots with seeded registries |
| AC-34 | v0.9.0 | A settings object the fake `droid` reformats while keeping forge's values is not drift on the next sync; `check:contracts` passes with the BR-12 row | e2e + contract | reformatting fake `droid`; `bun run check:contracts` |
| AC-35 | v0.9.0 | With real Droid 1.27.0 and no login, CLI activation installs a user plugin that `droid plugin list --scope user` shows enabled, the next sync reports no drift, and removing the plugin from the config leaves no install record for it | e2e | CLI-activation case in the 0004 load-check jobs with `DROID_VERSION` 1.27.0 |
| AC-36 | v0.9.0 | Marketplace cleanup: whenever Droid's registry records `crucible-forge-user` at the Droid-only root (symlinks resolved; a root deleted by hand by its absolute path) and the committed run does not use the root, the transaction keeps the root and keeps, repoints to the cache root or re-adds `extraKnownMarketplaces["crucible-forge-user"]`; after the `uninstall`s forge runs `marketplace remove crucible-forge-user`; the key restore (state table) always writes back keys Droid deleted and, once the remove succeeded, removes the root and the marketplace key when no plugin needs it; the record goes only when it is empty and the re-read registry has no stale record. Cases: switching to `settings` in the same sync that removes the last plugin delivered to Droid runs the `uninstall`s and `marketplace remove`, and a later `settings`-mode plugin is listed by the fake `droid`'s `marketplace list` and installs; removing the last plugin in `cli` mode runs the cleanup too; with the record deleted or unreadable and the key removed by hand, a `settings` sync re-adds the key and runs `marketplace remove`; a failing or timed-out `marketplace remove` after successful `uninstall`s keeps the root, the marketplace key, the record and Droid's record, still writes back the delivered plugins' keys in the same run, and the next user sync, with or without plugins, retries and converges; a failing key restore warns and the next sync's transaction writes the same state without a command; with the record unreadable, a failing `uninstall` holds `marketplace remove` back and the next sync retries both; an `uninstall` skipped by the ownership check drops its record entry and does not hold the cleanup back; `forge uninstall --global` with a stale record and no record runs the cleanup and, when it fails, keeps the root and the key and prints the remove command and the root's path; the dry run lists `marketplace remove` and says the key and the root stay | e2e | fake `droid` that refuses `marketplace remove` without forge's key, keeps a registered marketplace's first path (lists nothing when the key points elsewhere) and deletes the key on success; failure and timeout modes; an injected key-restore failure |
| AC-37 | v0.9.0 | The §5 state table holds row by row: for each row (C1 to C4, S1 to S3, U1, U2) and each of its activation record states, the sync transaction, the commands, the key restore and the record match the row; after the run every plugin key the run delivers is present, and the root and the marketplace key are present while Droid's record points at the root; the second sync's row follows from the registry and the record the first run left: with every command succeeding C1 → C2, C3 → C4, S1 and S2 → S3, and C4 and S3 then run no command; with each command failing in turn, including partial success (C1 with `add` succeeding and `install` failing → C2), the second sync retries the failed command and nothing that succeeded | test + e2e | planner unit tests, one case per row and record state, expected columns as data; one fake-`droid` e2e per row run twice, once with every command succeeding and once with each failing, including the C1 partial case |

## Sources

- Agent Plugins 1.0 spec and schemas: https://agent-plugins.org/specification, https://github.com/agentplugins/agent-plugins-spec (accessed 2026-11-11).
- Claude Code plugins, marketplaces, settings (`extraKnownMarketplaces` `directory` source, `enabledPlugins`, folder trust) and rules: https://code.claude.com/docs/en/plugins-reference.md, https://code.claude.com/docs/en/plugins/create-marketplace.md, https://code.claude.com/docs/en/settings-reference.md, https://code.claude.com/docs/en/memory.md (accessed 2026-11-25).
- Factory Droid plugins and settings (`extraKnownMarketplaces`, `enabledPlugins`, `settings.local.json`, local marketplaces, Claude-layout translation, plugin-root variables): https://docs.factory.com/harness/plugins, https://docs.factory.com/droid-cli/settings (accessed 2026-11-25).
- Droid CLI plugin commands (`droid plugin marketplace add|list|update|remove`, `droid plugin install|update|uninstall|list --scope`): https://docs.factory.com/harness/plugins (accessed 2026-12-17), probed with Droid CLI 1.27.0 (§11).
- Reused tooling: https://github.com/vercel-labs/skills (lock hash v2), https://www.npmjs.com/package/jsonc-parser, https://github.com/microsoft/apm (accessed 2026-11-11).
