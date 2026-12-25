# Plugin delivery

Forge installs [Agent Plugins 1.0](https://agent-plugins.org) packages, and plugins in Droid's or Claude Code's own
layout (see [Native plugin sources](#native-plugin-sources)), into coding harnesses. You declare plugins in
the forge config; `forge sync` resolves, locks, emits and installs them. This is the first-run how-to; the full
contract is [spec 0003](../specs/0003-plugin-packages-and-delivery.md).

Droid and Claude Code are supported. An enabled harness without plugin support gets one report line per plugin
("plugins are not supported for \<harness\> yet") and its loose-resource sync is unchanged.

## Configure

```yaml
# .crucible/forge.config.yaml
plugins:
  - name: crucible-loop
    source: {type: git, url: git@github.com:crucibledx/factory-loop.git, path: plugins/crucible-loop, ref: main}
    harnesses: [claude-code, droid] # optional; default: every enabled harness with plugin support
    scope: project # optional; default: the scope of this config file
```

Sources:

- `local`: `{type: local, path: <dir>}` — pinned by a content hash of the package files.
- `git`: `{type: git, url: <url>, path: <package subdir>, ref: <branch, tag or SHA>}` — `ref` resolves to a commit
  SHA at lock time (default `main`). Git uses your own credentials, non-interactively.

### Add from the command line

`forge plugin add` writes the entry for you and syncs the scope in the same transaction:

```bash
forge plugin add crucible-loop --source git:git@github.com:crucibledx/factory-loop.git --path plugins/crucible-loop --ref main
forge plugin add my-plugin --source local:./plugins/my-plugin --global   # user scope
```

It shows the plan and asks before writing; `--yes` applies without asking, `--dry-run` only shows the plan, and
`--json` prints the result (`applied`, `lock`, `changes`, `variants`, `warnings`, `error`) and needs `--yes` or
`--dry-run`. Answering no exits 1 and writes nothing. `--force` means what it means on `forge sync`. A local path is
written relative to the project root (or home, with `--global`) when it is inside it, and absolute otherwise. The
config keeps its comments. Because the run is a full sync of the scope, it also applies pending source updates; the
plan lists them before you confirm. A name already in the config fails with `PluginExists`, and a failed or
cancelled run leaves the config unchanged. A `--global` run ends with the Droid and Codex CLI activation steps, as
`forge sync --global` does; in `--json` their warnings join `warnings`.

## Scope must match the config

A plugin's scope must match the config file it is declared in, because one sync root is one transaction:

| Entry                      | Declared in                               | Installed by                 |
| -------------------------- | ----------------------------------------- | ---------------------------- |
| `scope: project` (default) | a project's `.crucible/forge.config.yaml` | `forge sync` in that project |
| `scope: user`              | `~/.crucible/forge.config.yaml`           | `forge sync --global`        |

A mismatch fails config validation with a named error that says where the entry belongs and which command installs
it. The two scopes never share a sync run, a lockfile, a cache root or a marketplace name, so covering both means
running both syncs.

## What sync writes

Project scope (relative to the project root) / user scope (relative to your home):

- `.crucible/forge.lock` / `~/.crucible/forge/forge.lock` — the committed lock: each plugin's version, source
  descriptor, resolved commit, content hash, per-harness output hashes, and a `variants` value per harness.
- `.crucible/plugins/` / `~/.crucible/forge/plugins/` — the cache, never committed (`.gitignore` is `*`): the package
  copy and one emitted tree per harness (`<plugin>/<version>/claude-code/`, `<plugin>/<version>/droid/`), with a
  copy of the plugin's Claude Code rule files beside its tree (`<plugin>/<version>/claude-code.rules/`), plus the
  marketplace catalogs (`.claude-plugin/marketplace.json` for Claude Code, `.factory-plugin/marketplace.json` for
  Droid), each pointing at its own harness's trees.
- Per harness, forge-owned keys merged into its settings file without touching your other keys:
  `extraKnownMarketplaces["<marketplace>"]` pointing at the cache root, and `enabledPlugins["<plugin>@<marketplace>"]`
  set to `true` for each plugin:

  | Harness     | Project scope                  | User scope                 | Marketplace source |
  | ----------- | ------------------------------ | -------------------------- | ------------------ |
  | Claude Code | `.claude/settings.local.json`  | `~/.claude/settings.json`  | `directory` source |
  | Droid       | `.factory/settings.local.json` | `~/.factory/settings.json` | `local` source     |

  Project scope writes the harness's local settings file, not the shared one, because the cache path is absolute and
  per machine.

  Sync and its dry run refuse, before changing anything, to enable a plugin that a harness already enables under the
  same name from another marketplace, because the harness would then load two copies. The error names the
  `enabledPlugins` key to set to `false` and the file it is in, and, when forge delivers the plugin to other harnesses
  too, the `harnesses:` list that leaves this harness out. `forge sync --force` enables forge's copy anyway; from then
  on, and for an install that already had both enabled, sync only warns. The check reads every settings file the
  harness merges `enabledPlugins` from, later files winning per key:

  | Harness     | Project scope                                                                                                          | User scope                                                   |
  | ----------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
  | Claude Code | `~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json`                                      | `~/.claude/settings.json`                                    |
  | Droid       | `~/.factory/settings.json`, `~/.factory/settings.local.json`, `.factory/settings.json`, `.factory/settings.local.json` | `~/.factory/settings.json`, `~/.factory/settings.local.json` |

  A linked settings file or folder fails the sync as an unsafe path, like every other file sync reads.

Marketplace names are distinct per cache root: `crucible-forge-user` for the user scope and `crucible-forge-<id>` per
project (`<id>` derives from the project path), so a project never shadows the user catalog or another project's.

Plugin rules are delivered per harness:

- Claude Code: one forge-owned rule file per rule, `.claude/rules/<plugin>--<rule>.md` (user scope:
  `~/.claude/rules/`), with `paths` frontmatter kept, so a path-scoped rule stays path-scoped. Sync tracks these files
  like any other synced file: a hand edit is a local conflict, and removal follows `keep_local`.
- Droid: a generated `SessionStart` hook inside the emitted Droid plugin (Droid adds the hook's output to the session
  context); a path-scoped rule is approximated as always-on.

LSP servers reach Claude Code (`.lsp.json` in its tree) and are dropped for Droid; plugin default settings are not
applied to either harness in v0.8. The sync report names every such adaptation and drop per harness, and ends with
the installed plugin set, per-harness status and the `variants` values.

## Lock discipline

- No lock entry: resolve, lock, install.
- Unchanged source descriptor: install the locked content verbatim. A git branch moving upstream does not change
  what sync installs.
- Changed descriptor, or changed content of a `local` source: relock and report it.
- A plugin that fails validation, a `local` path that does not exist, or an unreachable source on a cache miss:
  the sync aborts before any write, naming the plugin.

## After sync

Restart the harness. Claude Code installs settings-declared plugins on its next start, and a project's plugins only
once you trust the project folder; the sync report says so under each Claude Code plugin.

Droid is meant to install them from settings too, but does not in every setup: Droid 1.24 in Airgap Mode, for one, never
installed a marketplace declared only in settings. So after each sync, and in the dry run, forge reads Droid's own
plugin registry (`~/.factory/plugins/installed_plugins/`, which also records project-scope installs) and reports each
delivered plugin: "Droid has installed it", or a warning that `<name>@<marketplace>` is declared in Droid's settings
but not installed yet. Start Droid, then run `forge sync --dry-run` (`forge sync --global --dry-run` for the user
scope) to check again. If the warning stays after Droid has started, Droid is not installing plugins from settings in
your setup, and the plugin's skills, droids, hooks and MCP servers are not active in Droid. The check only reads
Droid's files. Forge runs the droid CLI only when you opt in, below.

## Droid CLI activation (opt-in)

Some Droid setups never install a marketplace that is only declared in settings: Droid in Airgap or BYOK mode, and
Droid 1.27.0 without a login, where `droid plugin marketplace list` stays empty and `droid plugin install` fails with
"Add the marketplace first". For those, the user config can let forge install user plugins with the droid CLI:

```yaml
# ~/.crucible/forge.config.yaml
harnesses:
  - id: droid
    enabled: true
    plugin_activation: cli # settings (default) | cli
```

The key is valid only on the `droid` entry of the user config, so it covers `scope: user` plugins. On another harness
or in a project config, loading fails with an error that says where it belongs. A project `forge sync` never runs a
harness CLI.

With `cli`, each committed `forge sync --global` also:

- writes a Droid-only marketplace root, `~/.crucible/forge/marketplaces/crucible-forge-user/`, with a copy of each
  plugin's Droid tree, and points `extraKnownMarketplaces["crucible-forge-user"]` in `~/.factory/settings.json` at
  it (Droid names a local marketplace after its directory). Claude Code's keys and the cache do not change;
- then runs, as needed, `droid plugin marketplace add <root>`, `droid plugin install <name>@crucible-forge-user --scope
user` for a new plugin, `droid plugin update ...` for a changed one, and `droid plugin uninstall ...` for a plugin
  the sync no longer delivers to Droid.

Forge needs Droid 1.27.0 or later. It uses the `droid` on `PATH`, or the one it used last time when `PATH` has none
(a scheduled sync, for example). Each command runs without a shell, with a 120-second timeout. A missing or old
`droid`, a failed command or a timeout is a warning: the sync stays committed, exits 0, and the next sync retries.
Forge keeps what it activated in `~/.crucible/forge/marketplaces/activation.json`. A command whose settings key you
changed by hand (for example `enabledPlugins["<name>@crucible-forge-user"]` set to `false`) is skipped, with a
warning that names the key. `forge sync --global --dry-run` lists the commands without running any.

**Leaving `cli`.** Set `plugin_activation: settings` (or remove the key) and run `forge sync --global`. Forge
uninstalls the plugins it installed through the droid CLI, runs `droid plugin marketplace remove crucible-forge-user`
so Droid reads the marketplace from settings again, writes back the plugin keys Droid's commands deleted, and then
removes the Droid-only root. Removing the last user plugin delivered to Droid does the same. If a command fails, the
next `forge sync --global` retries it, with or without plugins. Disabling Droid runs nothing: the next sync with Droid
enabled finishes the teardown.

**`forge uninstall --global`** runs the same teardown: `droid plugin uninstall` for each plugin Droid installed from
`crucible-forge-user`, then the marketplace removal. No later sync can retry, so it prints each command that failed
or was skipped to run by hand. While Droid still records the Droid-only root, the root and the marketplace key stay,
so the printed `droid plugin marketplace remove crucible-forge-user` works. Delete the root after it succeeds.

**Duplicate marketplace.** In both modes, forge warns about a Droid marketplace of another name that points at forge's
cache or the Droid-only root, such as the `plugins` marketplace that `droid plugin marketplace add
~/.crucible/forge/plugins` creates. Droid then installs a second copy; the warning names the
`droid plugin marketplace remove <name>` that fixes it.

**Downgrading forge.** A forge older than v0.9.0 ignores `plugin_activation`. It points the marketplace key back at
the cache and leaves the Droid-only root, the activation record and Droid's installs behind. Before downgrading, set
`plugin_activation: settings` and run `forge sync --global` until a sync runs no droid command.

## Check plugins

`forge status` lists each locked plugin of the scope with its version, its source (a git source also shows the
`ref` and the resolved commit), and per harness the `<name>@<marketplace>` id and the version that harness receives,
with Droid's installed check. It then reports drift between the lock, the plugin cache and the harness settings:

- a cached tree that is missing or whose contents no longer match the lock;
- a marketplace catalog that no longer lists the plugin at its locked version;
- a forge-owned settings key that is missing, was changed outside forge, no longer matches the lock, or is still in
  the settings although the lock no longer names it.

`forge health` shows the number of locked plugins and the same drift. `forge sync` restores drifted plugins; a key
changed outside forge needs `forge sync --force`, as in a plain sync. Both commands only read.

`forge plugin list` shows the same plugin listing and drift without the file status, and ends with the lock's
`variants`. With `--json` it prints `scope`, `marketplace`, `plugins` (each with `name`, `version`, the locked
`source`, the `resolved` commit, `harnesses` and `drift`), `drift` that no single plugin owns, `variants` and
`error`. It only reads; drift does not change its exit code, an unreadable lock does.

## Update or remove

To update, change the source, `ref` or the package itself and sync again; sync relocks and reports the change. To
remove a plugin, delete its `plugins:` entry and sync: forge removes its settings keys, its cache entry and any old
cached versions, and the marketplace key goes when the scope's last plugin goes. Its Claude Code rule files are deleted
when `keep_local` is false and kept when it is true. `forge uninstall` does the same for a project install, and
deletes the rule files whatever `keep_local` says.

A forge-owned key you edited by hand belongs to you: sync blocks with a drift error unless you pass `--force` (the
plan lists what `--force` overrode), and `forge uninstall` keeps the key and warns, naming it.

From the command line, `forge plugin update [name]` resolves the git `ref` of the named plugin (with no name: of every
plugin in the config) again and relocks each one whose ref moved to its new SHA, which a plain sync never does; a
`local` plugin relocks when its content changed, as on sync. It prints `<name> is up to date` when nothing moved, and
in `--json` lists the relocked plugins in `updated`. `forge plugin remove <name>` deletes the entry and syncs, with
the effects above. Both work like `forge plugin add`: plan, confirmation (`--yes`, `--dry-run`, `--json`), cancel
exits 1, one transaction with the config edit, and on `--global` the Droid and Codex activation steps. `update` takes
`--force`; `remove` does not need it. A name not in the config fails with `PluginNotFound`, and a plugin forge
generates (the guardian) with `GeneratedPlugin`.

## Native plugin sources

Forge also reads plugins written for Droid or Claude Code in their own layout, from `local` and `git` sources
(including `path:` into a repository), in place. **Forge delivers one plugin to Droid and Claude Code and lists every
change it made per harness. With `compile.enabled: false`, skill, command, agent and output-style files are
byte-identical. Under the defaults, only the edits listed in the compile manifest are allowed.** "Known differences"
below lists what does not carry over.

### Detection

Forge looks only at the package root:

| Root contains                                                                                                                                    | Layout                     | Manifest                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- | ----------------------------- |
| `plugin.json`                                                                                                                                    | Agent Plugins              | `plugin.json`                 |
| `.factory-plugin/plugin.json`                                                                                                                    | `droid`                    | `.factory-plugin/plugin.json` |
| `.claude-plugin/plugin.json` and no `.factory-plugin/plugin.json`                                                                                | `claude-code`              | `.claude-plugin/plugin.json`  |
| `.codex-plugin/plugin.json` and none of the above                                                                                                | `codex`                    | `.codex-plugin/plugin.json`   |
| none of these, no `.claude-plugin/`, `.factory-plugin/` or `.codex-plugin/` directory, and `skills/`, `commands/`, `agents/` or `output-styles/` | `claude-code`, no manifest | —                             |
| none of these (including a `.claude-plugin/` or `.codex-plugin/` without `plugin.json`)                                                          | error: no plugin manifest  | —                             |

A root `plugin.json` wins, and each native manifest next to it warns that it is ignored. With both native manifests
the layout is `droid`, and both must carry the same `name` and `version` (or both leave `version` out). A native
manifest needs `name`; its `version`, when present, must be SemVer. Forge locks and refreshes a plugin by its version,
so a manifest without `version`, and a Claude Code plugin without a manifest, get one synthesized from the content
hash: `0.0.0+content-<h>`, `<h>` being the first 12 hex digits of the lock's `contentHash` (Claude Code gets
`0.0.0-content-<h>`). A plugin without a manifest takes the name of its `plugins:` entry; `forge plugin validate` uses
the directory's name. A folder with only `.mcp.json`, `.lsp.json` or `hooks/` still needs a manifest.
Component keys may only name the default locations; `userConfig`, `channels` and an inline `lspServers` object are
copied into the Claude Code tree's manifest and dropped for Droid; `dependencies` is not supported; any other field is
reported as dropped. A Codex manifest may leave out `name`, as Codex then uses the directory's name: the plugin takes
the name of its `plugins:` entry (`forge plugin validate`: the directory's name), and a different `name` fails. Its
`version` is trimmed first. `apps` and `interface` are reported dropped, and so are `agents`, `lspServers` and
`outputStyles`, which Codex does not read. Next to another manifest, `.codex-plugin/plugin.json` is ignored with one
line. `.codex-plugin/` and `.app.json` are never delivered.

### Path mapping

Every file keeps its on-disk path, so the lock's content hash is the skills-lock v2 hash of the source directory and
the cache keeps the native layout. Each path maps onto a component; the dialect is the harness whose format the file
is written in:

| Native path                                                                                                | `droid` layout                                                                                                                                 | `claude-code` layout                 | `codex` layout                                                                                                                     | Dialect          |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `skills/<n>/**`                                                                                            | skill, both harnesses                                                                                                                          | skill, both harnesses                | skill, both harnesses; a `SKILL.md` below another skill ships as a file of it, and a skill folder without its own `SKILL.md` fails | — (Agent Skills) |
| `commands/<n>.md`                                                                                          | command, both harnesses                                                                                                                        | command, both harnesses              | command, both harnesses, no dialect                                                                                                | layout's         |
| `output-styles/<n>.md`                                                                                     | output style, both harnesses                                                                                                                   | output style, both harnesses         | not delivered                                                                                                                      | layout's         |
| `hooks/hooks.json` and other `hooks/**` files; for `droid`, a root `hooks.json` without `hooks/hooks.json` | hooks, both harnesses                                                                                                                          | hooks, both harnesses                | hooks, both harnesses, events and matchers converted; a root `hooks.json` is not delivered                                         | layout's         |
| `droids/<n>.md`                                                                                            | agent, both harnesses                                                                                                                          | Droid droid only (wins a name clash) | not delivered                                                                                                                      | droid            |
| `mcp.json`                                                                                                 | MCP, both harnesses                                                                                                                            | Droid only                           | not delivered                                                                                                                      | droid            |
| `agents/<n>.md`                                                                                            | Claude Code agent only                                                                                                                         | agent, both harnesses                | not delivered                                                                                                                      | claude-code      |
| `.mcp.json`                                                                                                | Claude Code only                                                                                                                               | MCP, both harnesses                  | MCP, both harnesses, converted to their format (`codex` dialect)                                                                   | claude-code      |
| `.lsp.json`                                                                                                | Claude Code only                                                                                                                               | LSP, Claude Code                     | not delivered                                                                                                                      | claude-code      |
| anything else                                                                                              | asset; a reserved path that is not mapped (`monitors/`, nested `agents/<dir>/`, a non-`.md` file in `commands/`) is reported and not delivered | same                                 | same; `.app.json` is not delivered                                                                                                 | —                |

MCP servers are delivered as `.mcp.json` to both trees. An `mcp.json` declaring the Agent Plugins `$schema` next to a
`.mcp.json` is reported and not delivered, as Droid then loads `.mcp.json`. A file already in the target harness's
format reaches that harness as written: Droid droids reach Droid byte-identical, Claude Code agents reach Claude Code
byte-identical. `forge plugin validate` prints the layout and each remapped path, for example:

```text
  layout: droid (.factory-plugin/plugin.json), read in place
    droids/ → Droid droids, Claude Code agents
```

and `forge sync` shows `(<layout> layout)` after each native plugin's name. A synthesized version gets a line of its
own in `validate`, such as `version: 0.0.0+content-5a92ad5f3410 (synthesized: no manifest)`, and `--json` has
`versionSynthesized`; the sync plan ends the plugin's line with `(version synthesized from content)`. `validate` ends
with one summary line per harness, counting the components of each kind and how many of them have a report line of
each status. Hooks name what happened to each `commandRegex` instead (mapped, removed, dropped), joined
with `; `:

```text
  claude-code: 6 skills, 5 agents (3 approximated), 1 hook (approximated: commandRegex mapped to if)
  droid: 6 skills, 5 agents, 1 hook
```

A `local` path under `~/.claude/plugins/` or `~/.factory/plugins/cache/` is a harness's installed copy, which the
install renamed; `validate` and `sync` warn and ask for the plugin's source.

### Tool names

Compile maps the tool names of a file written for the other harness, by targeted edit, and lists each edit in the
compile manifest:

| Droid                                                    | Agent `tools` for Claude Code                                       | Hook matcher for Claude Code                  |
| -------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------- |
| `Read`, `Grep`, `Glob`, `WebSearch`, `TodoWrite`, `Edit` | same name                                                           | same name                                     |
| `Create` / `ApplyPatch` / `Execute` / `FetchUrl`         | `Write` / `Edit` / `Bash` / `WebFetch`                              | `Write` / `Edit\|Write` / `Bash` / `WebFetch` |
| `Task`                                                   | dropped                                                             | `Agent`                                       |
| `LS`, category `mcp`                                     | dropped                                                             | dropped                                       |
| category `read-only` / `edit` / `execute` / `web`        | `Read, Grep, Glob` / `Edit, Write` / `Bash` / `WebSearch, WebFetch` | —                                             |

Claude Code names map to themselves, so a Claude Code plugin that went through Droid's install comes back unchanged.
An agent left with no tool is not delivered; a Droid agent `model` Claude Code does not know becomes `inherit`. A hook
group left with no tool is not delivered and reported `dropped`; a regex matcher is kept and reported `approximated`.
Matchers of events that do not match tool names (`SessionStart`, `Notification`, `PreCompact`) are never changed. For
Droid, a Claude Code exact-name matcher naming `Edit` gains `|ApplyPatch`. With `compile.enabled: false` nothing is
mapped, and each Droid agent and hook delivered to Claude Code is reported `tool names not mapped (compile is
disabled)`.

### Migrate a plugin

The same steps work in both directions, for a Droid plugin you also want in Claude Code and the other way round.

1. Add a `plugins:` entry pointing at the plugin's source, not at a harness's installed copy (the install renames
   files):

   ```yaml
   plugins:
     - name: crucible-loop
       source: {type: git, url: git@github.com:crucibledx/factory-loop.git, path: plugins/crucible-loop}
   ```

2. Run `forge plugin validate <path to the plugin>` on a checkout and read the layout lines and the portability
   report per harness.
3. If a harness already enables the plugin from its original marketplace, sync names the `enabledPlugins` key and the
   file it is in. Set that key to `false`, or list only the other harness in the entry's `harnesses:`, so the harness
   loads one copy.
4. Run `forge sync` and restart each harness.
5. Run `forge sync --dry-run` once Droid has started: it reports whether Droid installed the plugin (see "After sync").
6. Optionally run `claude plugin validate` on the Claude Code tree, `.crucible/plugins/<plugin>/<version>/claude-code`
   (user scope: under `~/.crucible/forge/plugins/`).

### From Codex

A Codex plugin (`.codex-plugin/plugin.json`) is read the same way. A Codex marketplace is a repository, so point
`path:` at the plugin's folder, not at the marketplace catalog:

```yaml
plugins:
  - name: notes
    source: {type: git, url: https://github.com/example/codex-plugins.git, path: plugins/notes}
```

Run `forge plugin validate` on a checkout first. It prints `layout: codex (.codex-plugin/plugin.json), read in place`,
one report line per part Droid or Claude Code does not get as written (apps, display fields, a skill nested in another
skill), and the summary lines per harness. Paths Codex never loads, such as `agents/` and a root `hooks.json`, are
listed and left out, so Droid and Claude Code do not load them either.

`.mcp.json` is converted to each harness's format, and each server key that does not carry over gets a report line.
A Codex OAuth client is registered for Codex only, so the first time you use a server that signs in with OAuth, sign
in once in each harness.

### Known differences

| Feature                                         | Droid                           | Claude Code                                   | What forge does                                                                                                                                                                                                                                                       |
| ----------------------------------------------- | ------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skill descriptions over 200 chars               | Shows the first 199 chars and `…` | Unchanged                                   | Delivered unchanged with a `description-over-cap` warning in the compile manifest; `compile.minify: true` shortens them, each edit listed there                                                                                                                       |
| `commandRegex`                                  | Filters `Execute` calls         | Handler `if`: one rule, tested per subcommand | Simple patterns become `if` rules, one handler copy per alternative, `approximated`; one that does not compile drops the group (Droid ignores it); others removed with a warning line. A Claude Code version that ignores `if` would run every copy on each Bash call |
| Manifest without `version`                      | —                               | Versioned by commit SHA                       | Synthesized from the content hash: `0.0.0+content-<h>`, Claude Code `0.0.0-content-<h>`; each edit moves the plugin's path, so open sessions need `/reload-plugins` or a restart                                                                                      |
| Handler `if`                                    | Not supported                   | Filters the call                              | `approximated` for Droid                                                                                                                                                                                                                                              |
| Hook types `prompt`, `agent`, `http`            | Ignored                         | Run                                           | `dropped` for Droid                                                                                                                                                                                                                                                   |
| Regex matchers                                  | Tested against Droid names      | Claude names                                  | `approximated`                                                                                                                                                                                                                                                        |
| `ApplyPatch`                                    | Not aliased to `Edit`           | —                                             | Added to Claude Code `Edit` matchers for Droid                                                                                                                                                                                                                        |
| Hook input `tool_name`                          | Droid name (`Execute`)          | Claude name (`Bash`)                          | Docs only: scripts should check both                                                                                                                                                                                                                                  |
| Agent `tools` `Task`, `LS`, `mcp`               | Native                          | No equivalent                                 | Dropped for Claude Code, named in the report                                                                                                                                                                                                                          |
| Agent `disallowedTools`                         | No deny list                    | Applied before `tools`                        | Removed from an explicit `tools` list before mapping; without `tools`, a warning line (Droid allows every tool)                                                                                                                                                       |
| `SubagentStop` matcher                          | Ignored                         | Tested against the agent type                 | Delivered unchanged; a matcher other than `*` or `""` is `approximated` both ways                                                                                                                                                                                     |
| Schema-qualified `mcp.json` next to `.mcp.json` | Loads `.mcp.json`               | Loads `.mcp.json`                             | `.mcp.json` delivered to both; `mcp.json` reported, not delivered                                                                                                                                                                                                     |
| Non-Claude agent `model`                        | Native                          | Unknown                                       | `inherit` for Claude Code                                                                                                                                                                                                                                             |
| `userConfig`, `channels`, inline `lspServers`   | Not supported                   | Native                                        | Passed to Claude Code, `dropped` for Droid                                                                                                                                                                                                                            |
| `DROID_`/`FACTORY_` variables                   | Native                          | `CLAUDE_` names only                          | Rewritten in JSON configs; `approximated` in other files                                                                                                                                                                                                              |

From Codex:

| Feature                                | Codex                            | Droid / Claude Code                             | What forge does                                            |
| -------------------------------------- | -------------------------------- | ----------------------------------------------- | ---------------------------------------------------------- |
| Apps (`.app.json`), `interface`        | Native                           | None                                            | `dropped`                                                  |
| Skills below another skill             | Loaded as skills                 | Only `skills/<name>/SKILL.md`                   | Shipped as files of the parent, `approximated`             |
| `agents/`, root `hooks.json`           | Not loaded                       | Would load                                      | Not delivered                                              |
| MCP `oauth.client_id`                  | Codex's client                   | Own client                                      | Not carried; sign in once per harness                      |
| MCP `env_vars`, timeouts, tool filters | Supported                        | Not in plugin MCP files                         | Not carried, named (tool filters warn)                     |
| MCP `cwd`                              | Joined to the plugin root        | Plugin root (Claude Code); Droid not documented | `${CLAUDE_PLUGIN_ROOT}` form, `./` paths rewritten         |
| Hook trust review                      | Required before plugin hooks run | Runs on install                                 | Docs only: review `hooks/` before syncing                  |
| `apply_patch` matcher                  | File edits                       | `Edit\|Write` (Droid also `ApplyPatch`)         | Mapped (compile on)                                        |
| `PreModelRequest`, `PostModelRequest`  | Supported                        | None                                            | `dropped`                                                  |
| `mcp_tool` handler                     | Supported                        | Claude Code only                                | Kept for Claude Code (`approximated`), `dropped` for Droid |

## Deliver to Codex

With `codex` enabled in `~/.crucible/forge.config.yaml`, `forge sync --global` writes a Codex plugin tree per plugin
(`<cache>/<name>/<version>/codex/`) and copies it into the Codex-only marketplace root,
`~/.crucible/forge/marketplaces/codex/`, with the catalog Codex reads (`.agents/plugins/marketplace.json`). Codex
installs only at user scope, so project plugins are never delivered to Codex. After the sync commits, forge installs
the plugins in Codex with the codex CLI, and the report lists each codex command it ran.

### Enable Codex

Enable `codex` in the user config. Codex installs plugins only for the user, so it receives `scope: user` plugins:

```yaml
# ~/.crucible/forge.config.yaml
harnesses:
  - id: codex
    enabled: true
```

Enabling Codex is the opt-in to running the codex CLI, the only way to install a Codex plugin, so there is no
separate key. `forge init --global` preselects Codex when `~/.codex/` exists or `CODEX_HOME` is set and shows what
enabling it does. A project `forge init` does not preselect Codex, and a `.codex/` folder in the project prints a hint
that points to the user config. A `scope: project` plugin that lists `codex` in `harnesses` gets a plan line telling
you to move it to `~/.crucible/forge.config.yaml`.

Forge needs Codex 0.179.0 or later. It uses the `codex` on `PATH`, or the one it used last time when `PATH` has none
(a scheduled sync, for example). On Windows, activation needs `codex.exe` on `PATH`, or npm's `codex.cmd` from
`npm install -g @openai/codex`. Forge checks that the `codex.cmd` is npm's Codex shim, then runs the `codex.exe` the npm
package bundles directly, never the `.cmd` or `codex.js` through Node.js, and uses that `codex.exe` next time. When the
package holds no `codex.exe`, the sync warns: reinstall Codex with npm or put `codex.exe` on `PATH`. Other `.cmd` or
`.bat` shims are unsupported: forge never runs them, so they count as missing and the sync warns.

### What Codex receives

Each plugin's Codex tree uses Codex's compatibility layout: `.codex-plugin/plugin.json` with `skills/`, `commands/`,
`hooks/hooks.json` and `.mcp.json`. Codex 0.179.0 also loads the Agent Plugins layout, which OpenAI's docs prefer, but
only the `.codex-plugin/` layout keeps a plugin's commands: Codex turns each command into a skill when it installs the
plugin.

A Codex-layout source reaches Codex byte for byte, except that forge sets `version` to the locked version and fills
in a missing `name`. Other layouts are converted: the manifest keeps `name`, the locked `version`, `description`,
`author`, `homepage`, `repository`, `license` and `keywords`, plus `interface` and `apps` from
`extensions["com.openai"]`; skills, commands and other hook files are copied as they are; hooks and MCP servers follow
the tables below. Agents, rules, output styles, LSP servers and settings are not Codex plugin components and are
reported as dropped. A top-level `com.openai/` folder is the Codex layer and reaches Codex only.

Codex silently skips some commands when it installs a plugin, so forge reports each one as `Codex skips command
<name>: <reason>`: a `README.md`, no `description`, a name over 64 characters, a body that uses arguments, templates,
shell or file includes, a duplicate name, or a migrated skill over 4,000 bytes. `forge compile` does not support Codex
yet, so Codex receives the uncompiled tree.

### Known differences for Codex

| Feature                           | Codex                                                     | What forge does                      |
| --------------------------------- | --------------------------------------------------------- | ------------------------------------ |
| Skill listing over Codex's budget | May list plugin skills after project skills (not documented) | Nothing; Codex decides the order |

Hooks reach Codex as `hooks/hooks.json` in Claude Code's shape, with targeted edits only:

| Feature                                                     | Codex                                                                                                  | What forge does                                                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Bare event map                                              | Reads `{"hooks": …}`                                                                                   | Wrapped                                                                                                       |
| Droid `commandRegex`                                        | Not supported                                                                                          | Removed, `warning`: `commandRegex not carried; the hook runs for every command`                               |
| Events Codex does not run, such as `Notification`           | Not run                                                                                                | Event removed, `dropped`: `Codex does not run <event> hooks`                                                  |
| Handler types other than `command` and `mcp_tool`           | Not run                                                                                                | Handler removed, `dropped`: `Codex does not run hook handlers of type "<type>"`; an emptied group goes too    |
| `mcp_tool` handler                                          | Calls the named server                                                                                 | Kept, `approximated`: `mcp_tool calls server "<server>"; check that Codex names the plugin's server that way` |
| Tool names outside Codex's set in a matcher, such as `Read` | Matches `Bash`, `apply_patch`, `Edit`, `Write`, `Agent`, `spawn_agent`, `mcp__*` and other local tools | Kept as written, `warning` per name: `<name> is not a known Codex tool name; check that it matches`           |

MCP servers reach Codex as `.mcp.json` in Codex's form: Codex expands no variables in plugin MCP files, joins a
relative `cwd` to the installed plugin, and ignores `headers`. Each line reads `mcp <server>: <text>`:

| Feature                                                                             | Codex                                                                     | What forge does                                                                                                                                    |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type: sse`                                                                         | Not supported                                                             | Server not written, `dropped`: `Codex does not support SSE servers`                                                                                |
| `type: streamable-http` (Agent Plugins)                                             | Named `http`                                                              | Written as `http`                                                                                                                                  |
| `${CLAUDE_PLUGIN_ROOT}` in `command`, `args` or `cwd`                               | Not expanded; a relative `cwd` is joined to the plugin                    | Replaced by the path from the server's `cwd` to the plugin (`.`, `..`); no `cwd` becomes `cwd: "."`, `${CLAUDE_PLUGIN_ROOT}/<dir>` becomes `<dir>` |
| `cwd` outside the plugin with `${CLAUDE_PLUGIN_ROOT}` in `command`, `args` or `env` | No path to the plugin                                                     | Kept, `warning`: `cwd <cwd> is outside the plugin; ${CLAUDE_PLUGIN_ROOT} kept literally`                                                           |
| `env` value `${NAME}` under the key `NAME`                                          | Forwarded from Codex's environment by `env_vars`                          | Moved to `env_vars`                                                                                                                                |
| `env` value with `${CLAUDE_PLUGIN_ROOT}`                                            | Not expanded                                                              | Replaced as above, `approximated`: `env <key> holds a path relative to the server's working directory`                                             |
| `env` value with another `${…}`                                                     | Not expanded                                                              | Kept, `warning`: `env <key>: Codex does not expand ${…}; set it in Codex's environment`                                                            |
| `url` with `${…}`                                                                   | Not expanded                                                              | Kept, `warning`: `url: Codex does not expand ${…}`                                                                                                 |
| `headers`                                                                           | Ignored; reads `http_headers`, `env_http_headers`, `bearer_token_env_var` | Literal values to `http_headers`, `${VAR}` to `env_http_headers`, `Authorization: Bearer ${VAR}` to `bearer_token_env_var`                         |
| Other header values with `${…}`                                                     | Not expanded                                                              | Kept in `http_headers`, `warning`: `header <header>: Codex does not expand ${…}`                                                                   |
| `oauth.scopes`                                                                      | `scopes` list                                                             | Split into `scopes`                                                                                                                                |
| Other `oauth` keys                                                                  | Codex registers its own OAuth client                                      | Not written, `approximated`: `OAuth <key> not carried; Codex registers its own client`                                                             |
| Droid `disabled: true`                                                              | `enabled: false`                                                          | Written as `enabled: false`                                                                                                                        |
| `${CLAUDE_PLUGIN_DATA}`                                                             | Not set for MCP servers                                                   | Kept, `warning`: `Codex does not set CLAUDE_PLUGIN_DATA for MCP servers`                                                                           |
| Any other key, such as `timeout`                                                    | Not read                                                                  | Not written, `dropped`: `<key> not carried`                                                                                                        |

`forge validate` checks the converted file too: a `cwd`, command or argument that leaves the plugin once resolved from
the server's `cwd` is an error. A Codex package's own `.mcp.json` reaches Codex byte for byte.

### What forge runs

After each committed `forge sync --global` with Codex enabled, forge reads `$CODEX_HOME/config.toml` (`~/.codex` when
`CODEX_HOME` is unset) and Codex's plugin cache, and runs only the commands that bring Codex to the delivered plugins:

| When                                                                      | Command                                                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Codex has no `crucible-forge-user` marketplace                            | `codex plugin marketplace add ~/.crucible/forge/marketplaces/codex`                         |
| Codex's `crucible-forge-user` marketplace points elsewhere                | `codex plugin marketplace remove crucible-forge-user`, then the `add` above                 |
| A plugin is new, missing from Codex's cache, or changed since forge installed it | `codex plugin add <name>@crucible-forge-user`                                        |
| Codex has a plugin from `crucible-forge-user` that forge no longer delivers | `codex plugin remove <name>@crucible-forge-user`                                          |
| No plugin is delivered to Codex                                           | `codex plugin marketplace remove crucible-forge-user`, after every `plugin remove` succeeded |

Each command runs without a shell, with stdin closed and a 120-second timeout. `forge sync --global --dry-run` lists
the commands without running any, not even `codex --version`, and the report lists each command's outcome. Forge
never writes under `$CODEX_HOME`; the codex CLI does. Forge keeps the plugins it installed, with a hash of each Codex
tree, in `~/.crucible/forge/marketplaces/codex-activation.json`, so a plugin whose content changed is installed again
even without a version bump.

- **One `CODEX_HOME`.** The Codex CLI, the IDE extension and the desktop app share `CODEX_HOME`, so the plugins forge
  installs appear in all three. Run forge with the `CODEX_HOME` Codex uses. When it changes while plugins are still
  installed in the old home, forge skips the Codex step and prints the commands that remove them from there.
- **Hook review.** Codex asks you to review a plugin's hooks before they run (`/hooks`, or Settings > Hooks in the
  app), and again after a hook script changes. The report says so for each plugin with hooks that forge installs.
  Forge never sets hook trust.
- **Disabled in Codex.** Forge leaves a plugin you disabled in Codex alone, since `codex plugin add` would enable it
  again, and `forge status --global` notes it. When it is out of date, the sync warns: enable it in Codex and run
  `forge sync --global`.
- **Retry.** A missing or older `codex`, a failed command or a timeout is a warning: the sync stays committed, exits
  0, and the next `forge sync --global` retries. A timeout skips the remaining commands.
- **Status.** `forge status --global` shows for each Codex plugin whether Codex installed it and whether it is
  disabled. A plugin Codex records without a cache copy is drift, and `forge sync --global` installs it again. Codex
  state forge cannot read, such as an invalid `config.toml`, is drift as well.

### Leave Codex

To stop delivering a plugin to Codex, remove `codex` from its `harnesses` (or remove the plugin) and run
`forge sync --global`: forge runs `codex plugin remove` for it, and for the last one also removes the marketplace; a
later sync removes the root. Disabling Codex in the config runs nothing and keeps the record and the root; the
teardown runs when Codex is enabled again.

`forge uninstall --global` runs the same teardown before it removes forge's files, then removes the root and the
record. No later sync can retry, so it prints each command that failed or was skipped to run by hand.

**Downgrading forge.** Before downgrading below v0.10.0, remove `codex` from the plugins' harnesses and run
`forge sync --global` until it runs no Codex command.
