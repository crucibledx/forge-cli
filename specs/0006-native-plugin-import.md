---
id: "0006"
title: "Native plugin sources"
status: approved
scope: project
target_repos: [forge-cli]
assets: needed
size: session
idea_issue: "crucibledx/forge-cli#115"
created: 2026-12-03
---

# 0006: Native plugin sources

> **Amendment (v0.9.0, [#136](https://github.com/crucibledx/forge-cli/issues/136) and
> [#137](https://github.com/crucibledx/forge-cli/issues/137); approved by merging its PR).** A native plugin whose
> manifest has no `version`, and a Claude Code plugin with no manifest, are read with a synthesized version instead of
> failing (§1, §2, §7, AC-1, AC-2). A simple `commandRegex` reaches Claude Code as handler `if` rules instead of being
> removed (§4, §5, §9, AC-6, AC-14). Both ship as part 3 (Rollout); the reasons and catalog counts are in
> [Amendment rationale](#amendment-rationale-v090). Every other acceptance row is unchanged.

> **Amendment (v0.11.0, [#135](https://github.com/crucibledx/forge-cli/issues/135); approved by merging its PR).**
> Compile no longer shortens over-cap descriptions by default: they are delivered byte for byte with a
> `description-over-cap` warning, and `compile.minify: true` shortens them (0005 §3 and §11, as amended). Droid's skill
> description cap is 200 (§5, §9). Every acceptance row is unchanged.

> **Superseded in part by [0007](0007-codex-plugin-sources.md) (v0.9.0, #138).** Codex layouts are read: the
> `.codex-plugin/plugin.json` row of §1, `NativeLayoutUnsupported` (§2), §6, the Codex clause of AC-1 and AC-16
> follow 0007, and part 3's manifest-less row also requires no `.codex-plugin/` directory.

Builds on [0003](0003-plugin-packages-and-delivery.md) (package, sources, emitters) and
[0005](0005-compile-and-guardian.md) (compile). Forge reads plugins written in a harness's own layout (Droid's
`.factory-plugin/`, Claude Code's `.claude-plugin/`) as sources, in place, and delivers them to Droid and Claude Code
the way it delivers an Agent Plugins package. Ships in v0.8.0 (due 15 Jan) as two parts. Codex layouts come in a
later release ([#138](https://github.com/crucibledx/forge-cli/issues/138)); v0.8.0 rejects a Codex-only layout with a
named error. Prerequisite: [#127](https://github.com/crucibledx/forge-cli/pull/127) (merged), which gives the Claude
Code tree the `{"hooks": …}` wrapper for every package. First acceptance case:
[#108](https://github.com/crucibledx/forge-cli/issues/108), the Droid-native `crucible-loop` plugin forge cannot read.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/crucibledx/assets/raw/main/forge/diagrams/dark/forge-native-import.svg">
  <img alt="Native plugin sources: a Droid or Claude Code plugin is read in place, mapped onto the PluginPackage layers, compiled and emitted to both harnesses" src="https://github.com/crucibledx/assets/raw/main/forge/diagrams/light/forge-native-import.svg">
</picture>

## Problem

Forge accepts one source layout: an Agent Plugins package with `plugin.json` at its root (0003 §1). Most plugins in
use are written in a harness's own layout instead, and pointing forge at one fails at once:

```text
$ forge plugin validate plugins/crucible-loop
plugin.json: missing at the package root
```

The #102 dogfood hit this with our own `crucible-loop` (#108). The hand conversion moved `droids/` and `hooks/` under
`dev.crucibledx.forge/` and wrote a root manifest; forge then emitted a Droid tree whose skills and droids were
byte-identical to the original. The conversion is mechanical, so forge should do it without touching the files on
disk. The user story from #115: someone moving between Claude Code and Droid points forge at a plugin as it is and
gets it in both harnesses.

Corpus (`anthropics/claude-plugins-official` at `03ee161`, 2026-12-16; 316 catalog entries, 57 plugins in the repo):
every in-repo plugin has `.claude-plugin/plugin.json`; 20 of 57 have no `version` (§2); 12 declare inline
`lspServers`; 2 declare `userConfig` and 1 references `${user_config.…}`; 10 ship `agents/`, 8 ship hooks, 15 ship
MCP servers; 2 use a handler `if` and 1 a Claude-name alternation matcher; none uses `channels` or `dependencies`.
13 catalog entries are `strict: false` (the catalog entry defines the plugin), which forge does not read.

### Amendment rationale (v0.9.0)

Re-checked on 2026-12-17 at the same commit, this time all 316 catalog entries, each external source read at its
pinned commit:

| Catalog entries | Count |
|---|---|
| `.claude-plugin/plugin.json` with `version` | 278 |
| `.claude-plugin/plugin.json` without `version` (19 of 55 in-repo, 12 of 254 external); none of their catalog entries sets `version`, so Claude Code versions them by commit SHA | 31 |
| Only a root `plugin.json` (read under 0003's rules today) | 4 |
| No manifest (`learn-with-coursera`: `strict: false`, its components listed only in the catalog) | 1 |
| A `command` source; a repository that is no longer reachable | 1; 1 |

The 57 plugin directories counted above include 2 that the catalog does not list (`example-plugin`, which has no
`version`, and `claude-for-manufacturing`), hence 20 of 57 there and 19 of 55 here.

- One in ten catalog plugins that have a manifest fails with `NativeManifestVersion` today, and the remedy it names (a
  fork that adds `version`) has to be maintained forever. Claude Code versions such a plugin by its commit. Forge
  versions it by its content hash instead (§2): 19 of the versionless plugins live in one monorepo, and a
  commit-based version would change all of them whenever any folder changes.
- Manifest-less plugins are rare in the catalog, and the one entry also needs its catalog component list, which stays
  a non-goal. The case #136 names is a hand-kept plugin: a folder with `skills/` or `commands/` that Claude Code loads
  without a manifest. §1 reads it as `claude-code`.
- `commandRegex` in use is unanchored and separates words with `\s+`: `crucible-loop` has
  `(git\s+push|gh\s+pr\s+merge|gh\s+api\s+.*merge)`, the `native-droid` fixture `git\s+push` and `rm\s`. A
  literal-prefix rule (#137's wording) maps none of them, so §4 calls a pattern simple when it is alternatives of
  whitespace-separated words, which covers all three. Claude Code's handler `if` holds one permission rule and tests
  each subcommand, so each alternative gets its own handler copy and the group is reported `approximated`.

## Complete, don't compete

- **Each harness pins its own installs.** Droid pins marketplace sources by tag or SHA, and Claude Code marketplaces
  pin with `git-subdir` and `ref`. Neither delivers one source to both harnesses under one lock and one report of
  what changed. That is what forge adds.
- **Claude Code → Droid** gains little from forge beyond that: Droid installs Claude Code layouts by renaming paths
  into its cache, reads `.claude-plugin/marketplace.json`, and its exact-name hook matchers accept Claude tool names.
  A Droid-only user can keep using `droid plugin marketplace add`; docs say so.
- **Droid → Claude Code** is the real gap: Claude Code reads only its own layout and neither vendor emits the other's.
  Forge maps the files, tool names and plugin variables and lists every change.
- **Agent Plugins 1.0** stays forge's authoring format. Native layouts are inputs only: forge never writes them back.

## Goals

- `forge plugin validate`, `forge sync` and `plugins:` accept Droid- and Claude Code-native packages from `local` and
  `git` sources (including `path:` into a repository), read in place.
- The promise, in docs and release notes: **Forge delivers one plugin to Droid and Claude Code and lists every change
  it made per harness. With `compile.enabled: false`, skill, command, agent and output-style files are byte-identical.
  Under the defaults, only the edits listed in the compile manifest are allowed.** The "Known differences" table (§9)
  lists what does not carry over.
- Map native files onto 0003's `PluginPackage` so every emitter, the compiler and the lock work unchanged.
- Round trips Claude Code → Droid → Claude Code and Droid → Claude Code → Droid keep that promise (AC-8, AC-9).
- Tool names in Droid-written agents and hooks reach Claude Code as Claude tool names, never widening an agent.

## Non-goals

- Writing a native layout to a source, or a `forge plugin convert` command. Native input to `forge marketplace emit`
  belongs to 0003 §8's row for that command.
- Native marketplace catalogs as sources (0003 §9). Point `path:` at the plugin directory.
- Custom component paths, inline components other than `lspServers`, and `dependencies` (§2). Components listed only
  in a `strict: false` catalog entry.
- `commandRegex` patterns that §4 does not call simple. Codex layouts: #138.
- A root `plugin.json` without `version`: 0003 §1 still requires it.
- Blocking duplicate installs or reading every settings level: #132 (§8 stays warn-only).
- Loose sources: unchanged by 0006.

## Design

### 1. Layout detection

`readPluginLayout(files)` in `src/domain/plugins/native.ts` (pure) looks only at the package root:

| Root contains | Layout | Manifest |
|---|---|---|
| `plugin.json` | `agent-plugins` (unchanged) | `plugin.json` |
| `.factory-plugin/plugin.json` | `droid` | `.factory-plugin/plugin.json` |
| `.claude-plugin/plugin.json` and no `.factory-plugin/plugin.json` | `claude-code` | `.claude-plugin/plugin.json` |
| `.codex-plugin/plugin.json` and none of the above | error `NativeLayoutUnsupported` | — |
| none of these, no `.claude-plugin/` or `.factory-plugin/` directory, and at least one Claude Code component directory: `skills/`, `commands/`, `agents/` or `output-styles/` (part 3) | `claude-code`, manifest-less | none (§2) |
| none of these (including a `.claude-plugin/` without `plugin.json`) | error `NoPluginManifest` | — |

- A root `plugin.json` wins; each native manifest next to it warns once: `<path>: ignored, plugin.json is the
  manifest`.
- With both native manifests the layout is `droid` (Droid never renames a package that has `.factory-plugin/`). Both
  must carry the same `name` and `version`, else `NativeManifestConflict`. Part 3: a `version` in only one of them is
  a conflict, the other side shown as `missing` (`disagree on "version": "1.0.0" vs missing`); in neither, the
  package is versionless (§2).
- Part 3: the manifest-less row needs a component directory. A folder with only `.mcp.json`, `.lsp.json` or
  `hooks/hooks.json`, such as a repository root named by mistake, still fails with `NoPluginManifest`; next to a
  component directory those files are read as the package's components (§3).
- `.codex-plugin/` and `.app.json` join the reserved names (`canonical.ts`): never shipped, one warning each,
  `<path>: Codex files are not delivered`.
- `PluginPackage` gains `layout` and `manifestPath`. Lock entries do not change: the layout is a function of the
  locked files. `forge plugin validate --json` gains `layout` and `manifestPath`. Part 3: `manifestPath` is
  `string | null`; a manifest-less package has `null` (also in `--json`), and its layout line reads
  `layout: claude-code (no manifest), read in place`.

### 2. Native manifest

`parseNativeManifest(path, json)` in `native.ts` reads plain JSON (no `$schema` required):

| Field | Handling |
|---|---|
| `name` | Required; the Agent Plugins name pattern, else an error naming the manifest path |
| `version` | SemVer string (0003 §1: lock, variant and harness refresh depend on it), else `NativeManifestVersion`; part 3: when the key is absent, synthesized (below), while `null`, `""` and non-strings stay errors |
| `description` | Carried |
| Metadata (`$schema`, `displayName`, `author`, `homepage`, `repository`, `license`, `keywords`, `metadata`, listing fields) | Ignored, no message |
| Component keys (`skills`, `commands`, `agents`, `hooks`, `mcpServers`, `lspServers`, `outputStyles`) naming only the default location (`"./skills/"`, `["./commands/"]`, `"./hooks/hooks.json"`, …) | Accepted |
| `lspServers` as an inline object (12 of 57 corpus plugins) | Copied into the Claude Code tree's manifest; `dropped` for Droid (LSP is dropped for Droid today) |
| Any other component path, list or inline object | `NativeComponentPaths` |
| `userConfig`, `channels` | Copied verbatim into the Claude Code tree's `.claude-plugin/plugin.json`; `dropped` for Droid |
| `dependencies` | `NativeDependencies` |
| Any other field (`defaultEnabled`, `engines`, …) | `dropped` per harness, naming the field |

The result is 0003's `PluginManifest` plus `passThrough` (the copied fields), so the emitted manifest otherwise
looks the same as for an Agent Plugins package. Manifest-field lines use `PortabilityEntry` with `kind: 'manifest'`
and `name` set to the field. Should the pass-through not fit part 1's budget, part 1 instead fails with
`NativeUserConfig` when any file references `${user_config.` and AC-19 moves to part 2; nothing in between ships.

**Synthesized versions (part 3).** A native manifest without a `version` key, and a manifest-less package, get a
version derived from their content, so every content change is a new version in both harnesses and nothing else is:

- The source version is `0.0.0+content-<h>`, `<h>` being the first 12 hex digits of the package's `contentHash`, for
  `local` and `git` sources alike. Like a manifest version, it is a function of the locked files, so compile reuse
  (0005 §5 keys it on `contentHash`) stays correct, and a plugin in a monorepo keeps its version when `forge plugin
  update` moves the commit but not its folder. It is the lock entry's `version` and names the cache copy.
- `synthesizedVersion(contentHash)` in `native.ts` (pure) computes it. The engine sets it on the package right after
  hashing the acquired files, before compile and emit; `validate` sets it after hashing the directory. Until then the
  manifest has no version, and the package records why it was synthesized (no `version` key, or no manifest).
- Each harness receives a converted form, which is that harness's source version for 0005 §5: the version passed to
  `emittedVersion` and in place when the tree is hashed for the compile suffix. Build style (Droid, and a plugin
  harness without compile data) keeps `0.0.0+content-<h>`; prerelease style (Claude Code) moves the tag into the
  prerelease. The exact versions:

  | Harness | Compile changed no byte | Compile changed bytes |
  |---|---|---|
  | Droid | `0.0.0+content-<h>` | `0.0.0+content-<h>.c.<hex>` |
  | Claude Code | `0.0.0-content-<h>` | `0.0.0-content-<h>.c-<hex>` (the compile suffix form from #160) |

  A hyphen joins each tag, so an all-digit hash with a leading zero never forms an invalid numeric prerelease
  identifier. That harness's manifest, catalog entry and cache path carry its version. `emitted[h]` now records any
  harness version that differs from the entry's `version`, not only a compile-suffixed one, so a versionless plugin
  always has `emitted["claude-code"]`; the lock schema does not change, and the `emitted` doc comment in `lock.ts`
  says so.
- Refresh: Droid reinstalls when only build metadata changes (0005 §5 spike); Claude Code loads forge's plugins in
  place, and the new version moves the catalog entry's `source` path. Forge refreshes on any version change, not on
  precedence; `0.0.0` only means that a manifest version above `0.0.0` added later also sorts higher. Every edit of a
  versionless plugin moves its path and sync prunes the old tree, so a running session's hooks and MCP and LSP servers
  point at a removed directory until `/reload-plugins` or a restart (Droid: until it reinstalls); the part 3 release
  note says so. Lock, state and config schemas do not change.
- A manifest-less package takes its name from its `plugins[].name`, so the name-mismatch check does not apply, and it
  has no description or pass-through fields. `forge plugin validate <path>` uses the basename of the resolved
  absolute path (so `validate .` works), which must match the name pattern, else the §2 name error naming the
  directory. Both trees get a generated `.claude-plugin/plugin.json` with that name and the harness's version, as an
  Agent Plugins package does.

Messages (`<m>` is the manifest path, `<p>` an on-disk path):

| Error | Text |
|---|---|
| `NoPluginManifest` | `no plugin manifest at the package root: expected plugin.json, .factory-plugin/plugin.json or .claude-plugin/plugin.json, or, for a Claude Code plugin without a manifest, one of skills/, commands/, agents/ or output-styles/` |
| `NativeLayoutUnsupported` | `.codex-plugin/plugin.json: Codex plugin layouts are not read yet (forge-cli#138). A root plugin.json with extensions["com.openai"] is read today.` |
| `NativeManifestConflict` | `.factory-plugin/plugin.json and .claude-plugin/plugin.json disagree on "<field>": "<a>" vs "<b>"` (part 3: a missing `version` is shown as `missing`, unquoted) |
| `NativeManifestVersion` | `<m>: <v> is not SemVer. Forge locks and refreshes a plugin by its version: use SemVer, such as "version": "0.1.0", or remove "version" so forge synthesizes one.` (`<v>` is the value as JSON: `"1.0"`, `null`, `1`) |
| `NativeComponentPaths` | `<m>: "<key>" points at <value>; forge reads <kind> only from <default>. Move the files there in a fork or local copy, or remove the key.` |
| `NativeDependencies` | `<m>: "dependencies" is not supported: forge does not resolve plugin dependencies. Add each one as its own plugins: entry.` |
| `NativeUserConfig` (fallback only) | `<p>: references ${user_config.<key>}, which Claude Code resolves from the manifest's userConfig; forge does not pass userConfig through yet.` |
| name mismatch (`engine.ts:242`) | `<m>: name "<n>" does not match the configured name` (the manifest path replaces the hard-coded `plugin.json:`) |

### 3. Path mapping

Every native file keeps its on-disk path. The mapping assigns each file a component kind, a name, a layer and a
**dialect** (the harness whose format it is written in). Layers keep 0003 §1's precedence (vendor folder →
`dev.crucibledx.forge/` → portable); a native layout adds none. A path both harnesses load is shared; a path only one
harness loads goes to that harness's vendor layer, unless it is the package's own layout.

| Native path | `droid` layout | `claude-code` layout | Dialect |
|---|---|---|---|
| `skills/<n>/**` | portable skill | portable skill | — (Agent Skills) |
| `commands/<n>.md` | forge-layer command | forge-layer command | layout's |
| `output-styles/<n>.md` | forge-layer output style | forge-layer output style | layout's |
| `hooks/hooks.json` and other `hooks/**` files; for `droid`, a root `hooks.json` when `hooks/hooks.json` is absent (emitted as `hooks/hooks.json`) | forge-layer hook | forge-layer hook | layout's |
| `droids/<n>.md` | forge-layer agent | `ai.factory` agent (wins a name clash, as Droid's install does) | droid |
| `mcp.json` | forge-layer MCP (schema-qualified: see below) | `ai.factory` MCP (Droid prefers it over `.mcp.json`; schema-qualified: see below) | droid |
| `agents/<n>.md` | `com.anthropic` agent | forge-layer agent | claude-code |
| `.mcp.json` | `com.anthropic` MCP | forge-layer MCP | claude-code |
| `.lsp.json` | `com.anthropic` LSP | forge-layer LSP | claude-code |
| everything else | 0003's asset rule; a reserved name not mapped above (`monitors/`, nested `agents/<dir>/`, a non-`.md` file in `commands/`) is reported by on-disk path and not delivered | same | — |

- `PluginComponent` gains `dialect?: PluginHarnessId`; Agent Plugins components have none (forge's agent format is
  Claude's, 0003 §1).
- `layerComponents(files, layout)` and `buildPluginPackage(manifest, files, layout)` take the layout. For native
  layouts root `hooks/`, `mcp.json`, `.mcp.json` and `.lsp.json` are components, not dropped assets, and the
  `groupLayers` "outside a layer" warning is not raised for mapped paths.
- An `mcp.json` declaring the Agent Plugins `$schema` is Agent Plugins MCP (vendored schema, no dialect), as in Droid,
  and Droid's precedence flips for it: when the plugin also ships `.mcp.json`, Droid loads `.mcp.json`. So in either
  layout, a schema-qualified `mcp.json` next to a `.mcp.json` is not delivered and is reported (`mcp.json: not
  delivered; Droid loads .mcp.json when mcp.json declares the Agent Plugins $schema`), and `.mcp.json` is the
  forge-layer MCP both trees receive (dialect `claude-code`). Without a `.mcp.json`, the schema-qualified `mcp.json`
  is the forge-layer MCP.
- `contentHash` (0003 §4) is computed over on-disk paths, so it equals the skills-lock v2 hash of the source
  directory. The cache keeps the native layout; a cache hit re-reads it through the same mapping.
- Messages name on-disk paths (`droids/verifier.md`). The `forge/` reserved-directory check and every 0003 rule apply.

### 4. Validation and emit for native components

**MCP.** A native MCP file must be a JSON object whose `mcpServers` is an object of server objects, each with a
string `command` or a string `url`. Of `checkMcpServers` (`mcp.ts`), these rules apply: `url` (absolute, http or
https, no user information, no fragment, https for non-loopback hosts), header names, duplicate headers and the
credential-header warning, and the root-escape rule for a `command` path after stripping a leading
`${CLAUDE_PLUGIN_ROOT}`, `${DROID_PLUGIN_ROOT}` or `./`. The single-token and `type` rules do not (native formats use
`args` and infer the type). Errors read `<p>/mcpServers/<name>/<field>: <message>`. Both emitters write the file as
`.mcp.json` byte for byte, except the variable mapping below. The tests join the `security` suite.

**Tool events.** Harness data records, per harness, the field each hook event's matcher is tested against:

| Event | Droid | Claude Code |
|---|---|---|
| `PreToolUse`, `PostToolUse` | `tool_name` | `tool_name` |
| `SessionStart` | `source` | `source` |
| `SessionEnd` | `reason` | `reason` |
| `Notification` | `notification_type` | `notification_type` |
| `PreCompact` | `trigger` | `trigger` |
| `SubagentStop` | none (matcher ignored) | agent type |
| `UserPromptSubmit`, `Stop` | none | none |

Lifecycle values are spelled the same where both harnesses define them (`startup|resume`, `manual`, `idle_prompt`).
Every tool-name rule in §4 and §5 (interim drops, `approximated` lines, mapping, `ApplyPatch`) applies to events whose
matched field is `tool_name` in both harnesses. Where the matched field is the same non-tool field in both, the matcher
is delivered byte for byte and gets no line. Where the two harnesses differ (today only `SubagentStop`), the matcher
is delivered unchanged and a group with a non-empty matcher (not `*` or `""`) is reported `approximated`: for Droid,
`hook SubagentStop/<matcher>: Droid ignores the matcher, so this hook runs after every subagent`; for Claude Code,
`hook SubagentStop/<matcher>: Droid ignores this matcher, Claude Code tests it against the agent type, so this hook
may run for fewer subagents`.

**Droid-dialect files in the Claude Code tree.** The `claude` emitter, for `dialect: droid` files only (Agent
Plugins and Claude-dialect files keep today's bytes):

- rewrites `${DROID_PLUGIN_ROOT}`, `${DROID_PLUGIN_DATA}`, `${FACTORY_PROJECT_DIR}`, `${DROID_PROJECT_DIR}` and their
  bare `$NAME` forms (followed by a character outside `[A-Za-z0-9_]` or the end) to `CLAUDE_PLUGIN_ROOT`,
  `CLAUDE_PLUGIN_DATA` and `CLAUDE_PROJECT_DIR` in `hooks.json`, MCP and LSP JSON. Droid sets both names, so the
  Droid tree keeps the original bytes. Any other file (Markdown body, script) that references one gets an
  `approximated` line naming the file; it is never rewritten;
- removes `commandRegex` from Claude's copy and reports a warning-level line: `hook <event>/<matcher>: runs on every
  Bash call; the script must filter or add Claude Code's if field`. Part 3: on `PreToolUse` and `PostToolUse` a
  simple `commandRegex` becomes handler `if` rules instead (below). One that does not compile makes Droid ignore the
  group, so the group is not delivered to Claude Code either and is reported `dropped`: `hook <event>/<matcher>:
  commandRegex does not compile; Droid ignores this group`. An empty one, and one on any other event, filter nothing
  in Droid and are removed with no line.

**`commandRegex` as `if` (part 3).** Droid tests `commandRegex` against the whole command of an `Execute` call.
Claude Code's handler `if` holds one permission rule, `Bash(<pattern>)`, tested against each subcommand, where `*`
matches any text. A `commandRegex` is simple when, without one optional outer `(…)` or `(?:…)`, it is one or more
alternatives separated by `|`, each an optional `^`, then words, separators and wildcards, then an optional `$`:

- a word is literal characters: letters, digits, `_`, `-`, `/`, `:`, `@`, `%`, `,`, `=`, `~`, and `.` or `+` escaped
  as `\.` or `\+` (`\-` and `\/` are accepted too); the first word contains no `=`, because Claude Code strips a
  leading `VAR=value`;
- a separator is a space, `\s` or `\s+`; a wildcard is `.*`;
- every alternative contains a word, and its last word does not end in `:` unless `$` follows (Claude Code reads a
  trailing `:*` as ` *`);
- no handler in the group already sets `if`.

Each alternative becomes `Bash(<p>)`: `*` first unless anchored with `^`, then the words without their escapes, one
space per run of adjacent separators and `*` per wildcard, then `*` last unless anchored with `$`, adjacent `*`
merged: `git\s+push` → `Bash(*git push*)`, `git\s\s+push` → `Bash(*git push*)`, `^git ` → `Bash(git *)`,
`^git push$` → `Bash(git push)`, `rm\s` → `Bash(*rm *)`, `gh\s+api\s+.*merge` → `Bash(*gh api *merge*)`.

The group's handlers are replaced in place by their copies, handler-major: for each handler in order, one copy per
alternative in alternative order. Each copy carries that rule as `if`, inserted right after the handler's `type` key
with that key's indentation, and keeps its other fields unchanged; the rest of the file keeps its bytes. The group gets
an `approximated` line: `hook <event>/<matcher>: commandRegex mapped to if <rules>; Claude Code tests each subcommand
and runs the hook when it cannot split a command`, ending `; a command matching several patterns runs it once per
pattern` when there are two or more alternatives.

- Droid applies `commandRegex` whenever the tool is `Execute`, so under a mixed matcher such as `Execute|Edit` other
  tools never run the group. An `if` naming `Bash` fails for them in Claude Code too, which keeps that behavior.
- The mapping is part of the `claude` emitter, so it also runs with `compile.enabled: false`. There the matcher stays
  `Execute` (§5 maps nothing), which Claude Code never fires, so the group stays inert as it is today.
- Claude Code's hooks reference gives no minimum version for `if`, though it does for newer fields. A version that
  ignored `if` would run every copy on each Bash call; §9 lists this, and the load check (AC-14) logs the Claude Code
  version it ran.

**Part 1 interim, superseded by part 2's §5 tables.** For Claude Code, a Droid-dialect tool-event hook group whose
matcher names a Droid-only tool (`Execute`, `Create`, `ApplyPatch`, `FetchUrl`, `Task`, `LS`) is not delivered and is reported
`dropped: tool-name mapping arrives with forge-cli#115 part 2`; a Droid-dialect agent with `tools` gets
`approximated: tool names not mapped: <names>`.

**Claude-dialect hooks in the Droid tree.** Droid reads a matcher of only letters, digits, `_`, `-`, spaces, `|` and
`,` as a list of exact names that accepts Claude Code names (`Bash`, `Write`, `WebFetch`, `Agent`, `mcp__…`), and
any other matcher as a regex tested against Droid names only. Delivered unchanged; reported `approximated`: a
tool-event regex matcher naming a Claude-only tool; a tool-event exact-name list naming `Edit` without `ApplyPatch`
(Droid does not alias `ApplyPatch` to `Edit`); a handler with `if`. A handler of type `prompt`, `agent` or `http` is reported `dropped`
(Droid ignores it), as is a hook event the target harness does not list in harness data.

Every line above is a portability report line (0003 §2). Markdown bodies are never rewritten.

### 5. Compile and versions

0005 §3's normalize pass keeps its rules (targeted edits, diagnostics, tools only narrow, `invalid` on an empty
mapping, no `model:` added).

**Part 1: dialect equals target means native.** `normalize.ts` treats a component as native when
`component.dialect === harness` as well as when it comes from the harness's vendor folder, so Droid-written droids
reach Droid with `tools` and `model` as written (a comma string stays a string, `Task` stays).

**Part 1: deny lists before tool mapping.** Claude Code applies an agent's `disallowedTools` first and resolves
`tools` against what remains: a tool in both is removed, and a denied entry with a specifier (`Bash(git push *)`)
removes the whole tool. Droid has no deny field, so mapping `tools` alone would grant what Claude Code denies. Whenever
an agent's `tools` are mapped for another harness (0005's `mapAgent` for agents without a dialect or with
`dialect: claude-code` reaching Droid, and part 2's table below), and the agent sets both fields, the denied tool
names (specifiers stripped) are removed from the `tools` list first, then the rest is mapped; the targeted edit
writes only `tools`, and the line reads `tools mapped to <names>; removed <denied> (disallowedTools)`. An effective
list left empty is `invalid` (`TOOLS_UNMAPPED`, `every listed tool is denied by disallowedTools; an empty tools list
would allow every tool`) and not emitted, never written as an empty list. `disallowedTools` without `tools` on an
agent reaching Droid gets a warning-level line: `disallowedTools <names> not enforced: Droid has no deny list`. An
agent reaching Claude Code unmapped keeps both fields as written.

**Part 2: Droid → Claude Code table** in `harness-data.ts`, applied to `dialect: droid` components only:

| Droid | Agent `tools` (narrows) | Hook `matcher` (covers) |
|---|---|---|
| `Read`, `Grep`, `Glob`, `WebSearch`, `TodoWrite`, `Edit` | same name | same name |
| `Create` / `ApplyPatch` / `Execute` / `FetchUrl` | `Write` / `Edit` / `Bash` / `WebFetch` | `Write` / `Edit\|Write` / `Bash` / `WebFetch` |
| `Task` | — (dropped) | `Agent` |
| `LS`, category `mcp` | — (dropped) | — (dropped) |
| category `read-only` / `edit` / `execute` / `web` | `Read, Grep, Glob` / `Edit, Write` / `Bash` / `WebSearch, WebFetch` | — |

- Claude Code names (`Bash`, `Write`, …) map to themselves, so a Claude plugin that went through Droid's install
  (which moves files, not frontmatter) comes back unchanged.
- A Droid-dialect agent `model` that is not `inherit`, a Claude alias or a `claude-` id becomes `inherit`.
- A tool-event matcher that is one name or a `|`-alternation of names is mapped name by name by a targeted edit of that JSON
  string; names without a counterpart drop out; a group left with none is not delivered and reported `dropped`. Any
  other regex is kept and reported `approximated`. `disallowedTools` without `tools` is reported `approximated`.

**Part 2: Claude → Droid, alternations only.** A Claude-dialect tool-event exact-name list naming `Edit` without `ApplyPatch`
gains `|ApplyPatch` for Droid by targeted edit. Other exact-name lists need nothing (Droid accepts Claude names);
regexes stay `approximated` (§4).

With `compile.enabled: false` nothing is mapped and each Droid-dialect agent and hook delivered to Claude Code gets
`approximated: tool names not mapped (compile is disabled)`. Under the defaults compile also applies its usual edits
(missing `name`/`description` filled; Droid skill descriptions over 200 characters are shortened only with
`compile.minify: true`, 0005 as amended for #135); each is in the compile manifest. 0005's rows keep holding for
components without a dialect.

**`COMPILER_VERSION`** (`version.ts`, "bump when compile or emit bytes change"): part 1 bumps 4 → 5 (dialect skip,
emitter rewrites), part 2 bumps 5 → 6 (dialect tables), and part 3 bumps it once more for §4's `commandRegex`
mapping, 7 → 8 (v0.8.1's #160 takes it from 6 to 7 for its compile suffix form). A lock
written by the previous version recompiles on the next sync with the "compiler version changed" line, and the version
golden is renamed.

### 6. Codex

Codex reads a root `plugin.json` with `extensions["com.openai"]` (forge reads it today; the extension is ignored) and
the layout `.codex-plugin/plugin.json` with `.mcp.json`, `.app.json` and `hooks/`. The second is read in a later
release (#138) with its own rows; until then §1 rejects it.

### 7. Reports

- `forge plugin validate` prints `layout: droid (.factory-plugin/plugin.json), read in place`, one line per remapped
  path (`droids/ → Droid droids, Claude Code agents`; `mcp.json → .mcp.json`; `hooks.json → hooks/hooks.json`), then
  the portability report.
- Part 2: `validate` ends with one summary line per harness, for example `claude-code: 5 agents (2 approximated),
  1 hook (warning: commandRegex removed)`. Part 3: a mapped group reads `1 hook (approximated: commandRegex mapped to
  if)`; when one hooks file has groups handled differently, the reasons join with `; ` in the order mapped, removed,
  dropped: `1 hook (approximated: commandRegex mapped to if; warning: commandRegex removed)`. A `local` path under
  `~/.claude/plugins/` or
  `~/.factory/plugins/cache/` warns: `<path> is a harness's installed copy (renamed on install); point forge at the plugin's source`.
- `forge sync`'s plan and report show `(<layout> layout)` after each native plugin's name.
- Part 3: `validate` shows a synthesized version as `version: 0.0.0+content-<h> (synthesized: <m> has no
  "version")`, or `(synthesized: no manifest)`, and `--json` always has `versionSynthesized` (`true` or `false`). The
  sync plan appends `(version synthesized from content)` to the plugin's line.

### 8. Duplicate installs

A user migrating a plugin already has `<name>@<their marketplace>` enabled, and forge enables
`<name>@crucible-forge-…` next to it. Forge warns and changes nothing: Droid settings through #128, Claude Code
settings through #131 (v0.8.0). The warning suggests `harnesses: [<the other harness>]` on the `plugins:` entry.

### 9. Docs

`docs/plugins.md` gains "Native plugin sources" (§3's table, §1's detection, the promise above), a migration how-to
for both directions (a `plugins:` entry with `git` and `path:`, `forge plugin validate`, the §8 duplicate step,
restart, the #129 install check, `claude plugin validate` on the Claude Code tree) and "Known differences":

| Feature | Droid | Claude Code | What forge does |
|---|---|---|---|
| Skill descriptions over 200 chars | Shows the first 199 characters and `…` | Unchanged | Delivered unchanged with a `description-over-cap` warning in the compile manifest; `compile.minify: true` shortens them, each edit listed there |
| `commandRegex` | Filters `Execute` calls | Handler `if`: one rule, tested per subcommand | Simple patterns become `if` rules, one handler copy per alternative, `approximated`; one that does not compile drops the group (Droid ignores it); others removed with a warning line. A Claude Code version that ignores `if` would run every copy on each Bash call |
| Manifest without `version` | — | Versioned by commit SHA | Synthesized from the content hash: `0.0.0+content-<h>`, Claude Code `0.0.0-content-<h>`; each edit moves the plugin's path, so open sessions need `/reload-plugins` or a restart |
| Handler `if` | Not supported | Filters the call | `approximated` for Droid |
| Hook types `prompt`, `agent`, `http` | Ignored | Run | `dropped` for Droid |
| Regex matchers | Tested against Droid names | Claude names | `approximated` |
| `ApplyPatch` | Not aliased to `Edit` | — | Part 2 adds it to Claude `Edit` lists |
| Hook input `tool_name` | Droid name (`Execute`) | Claude name (`Bash`) | Docs only: scripts should check both |
| Agent `tools` `Task`, `LS`, `mcp` | Native | No equivalent | Dropped for Claude Code (part 2), named |
| Agent `disallowedTools` | No deny list | Applied before `tools` | Removed from an explicit `tools` list before mapping; without `tools`, a warning line (Droid allows every tool) |
| `SubagentStop` matcher | Ignored | Tested against the agent type | Delivered unchanged; a matcher other than `*` or `""` is `approximated` both ways |
| Schema-qualified `mcp.json` next to `.mcp.json` | Loads `.mcp.json` | Loads `.mcp.json` | `.mcp.json` delivered to both; `mcp.json` reported, not delivered |
| Non-Claude agent `model` | Native | Unknown | `inherit` for Claude Code (part 2) |
| `userConfig`, `channels`, inline `lspServers` | Not supported | Native | Passed to Claude Code, `dropped` for Droid |
| `DROID_`/`FACTORY_` variables | Native | `CLAUDE_` names only | Rewritten in JSON configs; `approximated` in other files |

The intro "Forge installs Agent Plugins 1.0 packages" also names the native layouts.

## Rollout

Two PRs in v0.8.0, each under ~1,500 hand-written changed lines; copied `crucible-loop` fixture files do not count.
Neither changes the lock, state or config schema.

1. **Part 1: read native layouts** (fixes #108). §1–§4, §5 dialect skip, part 1 bump, §7 layout lines, §9 docs.
   Fixtures: `e2e/fixtures/plugins/native-claude/` (every §3 path, a skill with a bundled file), `native-droid/` (the
   same content in Droid layout) and `crucible-loop/` (a copy of `crucibledx/factory-loop` `plugins/crucible-loop` at
   a named commit, `8b13be2` when this was written, MIT). Rows AC-1–AC-7, AC-10, AC-15, AC-17–AC-21, AC-24.
   Estimate 1,350–1,500 lines.
2. **Part 2: dialect tables and round trips.** §5 tables, part 2 bump, compile-disabled lines, §7 summary and
   installed-copy warning, the `crucible-loop` load-check case. Rows AC-8, AC-9, AC-11, AC-12, AC-14, AC-22, AC-23.
   Estimate 1,000–1,400 lines. If spec approval slips past about 2 Jan, part 2 moves to v0.8.1.
3. **Part 3 (v0.9.0): versions and command filters.** Two PRs, both after v0.8.1's #160 (compile suffix form,
   `COMPILER_VERSION` 7). #136: §1's manifest-less row, §2's synthesized versions and messages, §7's version lines,
   §9's version row, fixtures `native-claude-versionless/` (a manifest without `version`) and `native-claude-bare/`
   (no manifest; `skills/` and `commands/`); the part 3 clauses of AC-1 and AC-2; estimate 700–1,000 lines. #137:
   §4's `commandRegex` mapping, §5's bump 7 → 8, §7's combined summary, §9's `commandRegex` row, the load-check
   expectation; the part 3 clauses of AC-6 and AC-14; estimate 300–600 lines.

Release notes, part 1 and part 2 shipped: "Forge reads Droid and Claude Code plugins in their own layouts. It
delivers one plugin to both and lists every change per harness; with `compile.enabled: false` skill, command, agent
and output-style files arrive byte-identical. Droid tool names in agents and hooks are mapped for Claude Code. See
Known differences." Part 1 only: the same first two sentences, then "Droid agents and hooks reach Claude Code without
tool-name mapping in this release: hook groups that name Droid-only tools are not delivered to Claude Code and are
reported dropped, and agent tool lists are reported approximated. Mapping arrives in v0.8.1." Both: "Lock entries
written by earlier versions recompile once (compiler version changed); Claude Code reinstalls such a plugin once."
Part 3: "Forge reads Claude Code and Droid plugins whose manifest has no version, and Claude Code plugins with no
manifest, versioning them by their content. After syncing an edit to such a plugin, run `/reload-plugins` in Claude
Code or restart the session. Simple Droid `commandRegex` filters reach Claude Code as hook `if` rules."

## Acceptance contract

Written before implementation. The implementing agent may not edit this section.

| ID | Part | Behavior that must be true | Check (type) | How to run / evidence |
|------|---|----------------------------|--------------|-----------------------|
| AC-1 | 1, 3 | Detection per §1: each table row, both native manifests → `droid` (disagreeing `name` or `version` → `NativeManifestConflict`; part 3: also a `version` in only one of them, shown as `missing`), only `.codex-plugin/` → `NativeLayoutUnsupported`, a `.claude-plugin/` without `plugin.json` → `NoPluginManifest`, and so does a directory with no manifest (part 3: unless it has a §1 Claude Code component directory and no `.claude-plugin/` or `.factory-plugin/` directory, when it reads as `claude-code` manifest-less with `manifestPath: null`; a directory with only `.mcp.json` still fails), a root `plugin.json` next to a native manifest warns once per native manifest, `.codex-plugin/` and `.app.json` are not shipped and warn once each; messages match §2. Part 3: `validate` on `native-claude-bare/` prints the manifest-less layout line, and `--json` has `manifestPath: null` | test + cli snapshot | `native.ts` unit tests, one fixture per case; validate text and `--json` snapshots of `native-claude-bare/` |
| AC-2 | 1, 3 | Manifests map per §2: `name`, `version`, `description` carried; a non-SemVer `version` → `NativeManifestVersion` with the §2 text (part 3: also `null`, `""` and a number, `<v>` rendered as JSON); bad name, `dependencies` and non-default component paths fail with their §2 texts; default-location keys pass; other behavior fields → `dropped` lines with `kind: 'manifest'`; metadata gives no message; a name mismatch names the manifest path. Part 3: a manifest without a `version` key, and a manifest-less package, get §2's synthesized versions: `0.0.0+content-<h>` as the lock entry's `version`, and §2's table per harness (compile changed no byte, and changed bytes) in each tree's manifest, catalog entry and cache path, with `emitted["claude-code"]` always recorded; a manifest-less package takes its `plugins[].name` (`validate`: the basename of the resolved path, and a basename that is not a valid name fails with the §2 name error), and `native-claude-bare/`'s `skills/` and `commands/` reach both trees with a generated `.claude-plugin/plugin.json` carrying that name and the harness's version; `validate` (text, and `--json` `versionSynthesized` `true` here and `false` for a versioned package) and the sync plan print §7's version lines; after a file of a local versionless plugin changes, the next sync gives both harnesses a new version, catalog entry and cache path and prunes the old trees; for a git source in a local bare repo, a commit outside the plugin path leaves both versions, catalog entries and tree manifests unchanged, and a commit inside it changes them; `docs/plugins.md` Known differences has §9's version row | test + e2e + cli snapshot | manifest unit tests, one manifest per case; version unit tests, expected strings as data; sync e2e that edits a local plugin and reads both catalogs and trees; sync e2e from a local bare repo with commits outside and inside the plugin path; validate and sync plan snapshots; docs table check |
| AC-3 | 1 | Every §3 row holds for both layouts (kind, name, layer, dialect per path), including `droids/` winning a name clash for Droid in a `claude-code` package, `agents/` reaching only Claude Code in a `droid` package, the root `hooks.json` fallback emitted as `hooks/hooks.json`, a non-`.md` file in `commands/` reported, not delivered, and, in each layout, a `mcp.json` declaring the Agent Plugins `$schema` next to a `.mcp.json` reported and not delivered while both trees receive `.mcp.json` (without `.mcp.json` the schema-qualified `mcp.json` is delivered); messages name on-disk paths; a `forge/` directory fails as in 0003 | test | `buildPluginPackage` tests over `native-claude` and `native-droid`, expected component lists as data |
| AC-4 | 1 | Nothing is renamed: a native package's `contentHash` equals the skills-lock v2 hash of its directory, the cache keeps native paths, and a cache-hit sync reproduces the locked `outputs` | test + e2e | hash test against an independent hash; sync e2e twice with the cache kept |
| AC-5 | 1 | Native MCP passes the §4 shape check and is emitted as `.mcp.json` byte-identical in the Droid tree and in the Claude Code tree (apart from §4's variable rewrite of a Droid-dialect file); each §4 `checkMcpServers` rule rejects its bad case with the on-disk path; a credential header warns; a Droid `mcp.json` with the Agent Plugins `$schema` uses the vendored schema; the tests are in the `security` suite | test | emitter goldens; validation tests listed in `scripts/registry/suites.ts` |
| AC-6 | 1, 3 | In the Claude Code tree of Droid-dialect files: the §4 variables (braced and bare, boundary rule) become `CLAUDE_` names in hooks, MCP and LSP JSON only; other files referencing them get `approximated` and stay byte-identical; Agent Plugins and Claude-dialect files are unchanged; `commandRegex` is absent and the warning-level line is printed (part 3: only for a pattern §4 does not call simple on `PreToolUse` or `PostToolUse`). Part 3: a simple one becomes §4's handler copies (handler-major, `if` inserted right after `type` with its indentation), other bytes unchanged, with the §4 `approximated` line (`git\s+push` → `Bash(*git push*)`, `git\s\s+push` → `Bash(*git push*)`, `^git ` → `Bash(git *)`, `^git push$` → `Bash(git push)`, `rm\s` → `Bash(*rm *)`, a group of two handlers with a two-alternative pattern → four copies in handler-major order and the "once per pattern" ending); a character class, a quantifier other than `\s+`, an inner group, a lookaround, a last word ending in `:` without `$`, or a handler that already sets `if` gets the warning-level line; a `commandRegex` that does not compile drops the group for Claude Code with the §4 `dropped` line; an empty `commandRegex`, and one on another event, is removed with no line; `COMPILER_VERSION` is 8; `docs/plugins.md` Known differences has §9's `commandRegex` row | test | `claude` emitter goldens on `native-droid`; body-hash equality; mapping unit tests, one pattern per case, expected rules as data; docs table check |
| AC-7 | 1 | #108: `forge plugin validate` on `crucible-loop` exits 0, prints the `layout: droid` line and never "plugin.json: missing"; `forge sync` installs it into Droid and Claude Code from a `local` path and from a `git` source with `path: plugins/crucible-loop`; with `compile.enabled: false` the Droid tree's `skills/**` and `agents/*.md` are byte-identical to the source `skills/**` and `droids/*.md`; under the defaults bodies and bundled files are byte-identical and frontmatter differs only by edits listed in the compile manifest | e2e + cli snapshot | validate snapshot; sandboxed sync e2e (local bare repo for `git`) with file comparison |
| AC-8 | 2 | Round trip with `compile.enabled: false`: `native-claude` → `factory` emit → Droid's install renames (helper: `.claude-plugin/` → `.factory-plugin/`, `agents/` into `droids/`, `.mcp.json` → `mcp.json`) → import as `local` → `claude` emit gives skills, commands, agents, output styles, `hooks/hooks.json` and `.mcp.json` byte-identical to the source | test | round-trip test in `src/infrastructure/plugins/` |
| AC-9 | 2 | Round trips under default compile settings, both directions (AC-8's chain, and `native-droid` → `claude` emit → import → `factory` emit → install renames): skill bodies and bundled files byte-identical, frontmatter differing only by compile-manifest edits; agent tool losses are exactly: Droid → Claude Code → Droid loses `Task`, `LS` and category `mcp`; Claude Code → Droid → Claude Code loses `Agent` and scoped `Bash(…)` entries, and `MultiEdit` comes back as `Edit` | test | round-trip test, both directions, losses as data |
| AC-10 | 1 | Agent Plugins packages are unaffected: 0003 `cover-all` emitter goldens and 0005 compile goldens pass with only the compiler version changed | test | existing golden suites |
| AC-11 | 2 | Droid-dialect agents reach Claude Code with `tools` mapped by §5 (names, categories), Claude names kept, unmapped dropped, no tool §5 does not map from the source; all-unmapped → `invalid` `TOOLS_UNMAPPED`; non-Claude `model` → `inherit`; `disallowedTools` without `tools` → `approximated`; with both fields, denied names are removed before mapping (AC-24); agents without a dialect behave as in 0005 | test | normalize goldens on `native-droid` and `crucible-loop` |
| AC-12 | 2 | Droid-dialect matchers reaching Claude Code are mapped per §5 by targeted edit (other bytes unchanged); a group left empty is not delivered and reported `dropped`; other regexes kept and `approximated`; with `compile.enabled: false` nothing is mapped and each Droid-dialect agent and hook gets the compile-disabled line; AC-21's interim lines are gone; matchers of non-tool events (`SessionStart` `startup\|resume`, `Notification` `idle_prompt`, `PreCompact` `manual`) reach Claude Code byte-identical with no line, even where a value is not a tool name | test + cli snapshot | normalize tests; validate and sync snapshots |
| AC-13 | — | Removed: native input to `forge marketplace emit` is 0003 §8's row | N/A | — |
| AC-14 | 2, 3 | Load-check jobs with `LOAD_CHECK_FIXTURE=crucible-loop`: the Claude Code tree passes `claude plugin validate`, Claude Code lists the plugin enabled with its five agents, and its installed `hooks/hooks.json` has the `PreToolUse` matcher `Bash` and no `commandRegex` (part 3: and that group's handler three times, with `if` `Bash(*git push*)`, `Bash(*gh pr merge*)` and `Bash(*gh api *merge*)`); the `native-claude` Claude Code tree, which declares `userConfig` and references `${user_config.key}`, passes `claude plugin validate`; the Droid job lists the plugin enabled when logged in, and without credentials records that it ran in fallback mode and checks the delivered tree | e2e | load-check matrix case; job log names the mode (part 3: and the Claude Code version) |
| AC-15 | 1 | `docs/plugins.md` has "Native plugin sources" with §3's table, the promise sentence, the migration how-to and the "Known differences" table; `validate` and `sync` print the §7 layout lines | doc + cli snapshot | heading and table checks; report snapshots |
| AC-16 | — | Codex layouts and their release are stated | N/A | §6 |
| AC-17 | 1 | A component whose dialect equals the target is native: `crucible-loop`'s `droids/verifier.md` (`tools: ["Read", "Grep", "Glob", "LS", "Execute"]`) and a droid with `tools: Read, Execute, Task` reach Droid byte-identical under default compile | test | normalize test; e2e file comparison |
| AC-18 | 1, 2 | `COMPILER_VERSION` is 5 after part 1 and 6 after part 2; a lock entry from the previous version recompiles with the "compiler version changed" line | test | version golden; sync test with a downgraded lock |
| AC-19 | 1 | For both layouts `userConfig`, `channels` and an inline `lspServers` object appear verbatim in the Claude Code tree's manifest and as `dropped` lines for Droid; Fallback per §2: `NativeUserConfig` with its text, and this row moves to part 2 | test | emitter golden; manifest tests |
| AC-20 | 1 | Claude-dialect hooks reach Droid unchanged, with `approximated` lines for a regex matcher naming a Claude-only tool, an `Edit` list without `ApplyPatch` and a handler `if`, and `dropped` for `prompt`/`agent`/`http` handlers and unlisted events; `SessionStart` `startup\|resume` and `PreCompact` `manual` matchers get no line; a `SubagentStop` group with matcher `reviewer` is delivered unchanged with the §4 Droid `approximated` line (it runs after every subagent), and one with `*` gets no line | test | portability tests on `native-claude` |
| AC-21 | 1 | Until part 2: for Claude Code, a Droid-dialect hook group naming a Droid-only tool is not delivered and reported with §4's `dropped` text (`crucible-loop`'s `Execute` guard among them), a Droid-dialect `SessionStart` group with matcher `startup\|resume` and a `PreCompact` group with `manual` are delivered unchanged with no line, a Droid-dialect `SubagentStop` group with a non-empty matcher other than `*` is delivered unchanged with the §4 Claude Code `approximated` line (with `*`, no line), and a Droid-dialect agent with `tools` gets the `approximated` line naming its tools | test + cli snapshot | portability tests; sync snapshot |
| AC-22 | 2 | A Claude-dialect exact-name matcher naming `Edit` without `ApplyPatch` on `PreToolUse` or `PostToolUse` reaches Droid with `\|ApplyPatch` appended by targeted edit; other Claude-dialect lists, all regexes and every non-tool-event matcher are unchanged | test | normalize tests |
| AC-23 | 2 | `validate` prints the §7 per-harness summary lines; a `local` path under `~/.claude/plugins/` or `~/.factory/plugins/cache/` warns with the §7 text | test + cli snapshot | validate snapshot with a sandbox HOME |
| AC-24 | 1 | Deny lists per §5 part 1, for agents reaching Droid through `mapAgent` (no dialect and `claude-code` dialect): `tools: Read, Bash` with `disallowedTools: Bash` becomes `tools: ["Read"]` (never `Execute`) with the `removed Bash (disallowedTools)` line; `disallowedTools: Bash(git push *)` removes `Bash` the same way; a `tools` list whose every entry is denied → `invalid` `TOOLS_UNMAPPED` with the §5 text and no emitted file; `disallowedTools` without `tools` → the warning-level line; the same agents reach Claude Code byte-identical | test | normalize tests, one agent per case, expected output as data |

## Open questions

None open. Decided on #125: v0.8.0 split, compile stays on by default, part-1-only release reports Droid-only hook
groups as dropped for Claude Code, duplicate installs warn only (#128, #131). v0.8.0 failed versionless plugins with
`NativeManifestVersion` and removed every `commandRegex` with a warning; the v0.9.0 amendment replaces both (#136,
#137).

## Sources

- Claude Code plugin manifest reference: https://code.claude.com/docs/en/plugins/manifest-reference.md (accessed 2026-12-03).
- Droid plugins (native layout, Claude Code translation, plugin variables): https://docs.factory.com/harness/plugins (accessed 2026-12-16).
- Droid hooks (matchers, Claude Code tool names, `commandRegex`, unsupported hook types): https://docs.factory.com/harness/hooks (accessed 2026-12-16).
- OpenAI plugin packaging: https://developers.openai.com/plugins/build/plugins (accessed 2026-12-03).
- `anthropics/claude-plugins-official` at `03ee161` (corpus counts); #102 dogfood, #108; `crucibledx/factory-loop` `plugins/crucible-loop` at `8b13be2`.
- Amendment: every catalog entry of `anthropics/claude-plugins-official` at `03ee161`, external sources at their pinned commits (2026-12-17). Claude Code versions and in-place loading: https://code.claude.com/docs/en/plugins/loading.md; hook `if` and its Bash matching: https://code.claude.com/docs/en/hooks.md; permission rule wildcards: https://code.claude.com/docs/en/permissions.md (accessed 2026-12-17).
