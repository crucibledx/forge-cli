---
id: "0006"
title: "Native plugin import"
status: draft
scope: project
target_repos: [forge-cli]
assets: needed
size: session
idea_issue: "crucibledx/forge-cli#115"
created: 2026-12-03
---

# 0006: Native plugin import

Builds on [0003](0003-plugin-packages-and-delivery.md) (package, sources, emitters) and
[0005](0005-compile-and-guardian.md) (compile). Forge reads plugins written in a harness's own layout (Droid's
`.factory-plugin/`, Claude Code's `.claude-plugin/`) as sources, in place, and delivers them to every plugin harness
the way it delivers an Agent Plugins package. Codex layouts are named here and read with the v0.10 Codex target.
First acceptance case: [#108](https://github.com/crucibledx/forge-cli/issues/108), the Droid-native `crucible-loop`
plugin that forge cannot read today.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/crucibledx/assets/raw/main/forge/diagrams/dark/forge-native-import.svg">
  <img alt="Native import: a Droid or Claude Code plugin is read in place, mapped onto the PluginPackage layers, compiled and emitted to both harnesses" src="https://github.com/crucibledx/assets/raw/main/forge/diagrams/light/forge-native-import.svg">
</picture>

## Problem

Forge accepts exactly one source layout: an Agent Plugins package with `plugin.json` at its root (0003 §1). Almost
every plugin people already use is written in a harness's own layout instead. Pointing forge at one fails before
anything else happens:

```text
$ forge plugin validate plugins/crucible-loop
plugin.json: missing at the package root
```

The #102 dogfood hit this with our own `crucible-loop` plugin (#108). The hand conversion that made it work moved
`droids/` to `dev.crucibledx.forge/agents/`, `hooks/` to `dev.crucibledx.forge/hooks/` and wrote a new root manifest;
forge then emitted a Droid tree whose skills and droids were byte-identical to the original. The conversion is
mechanical, so forge should do it, without touching the files on disk. The user story from #115: someone who uses
Claude Code plugins and moves to Droid (or the other way round) points forge at the plugin as it is and gets it in
both harnesses, with no renaming or restructuring by hand.

## Complete, don't compete

- **Droid** already installs Claude Code layouts by renaming paths into its cache (`.claude-plugin/` →
  `.factory-plugin/`, `agents/` merged into `droids/`, `.mcp.json` → `mcp.json`). It does nothing for the other
  direction and has no lock, pin or cross-harness report. Forge keeps relying on that translation for delivery (0003
  §5) and uses the same rules, read in reverse, to map native packages.
- **Claude Code** reads only its own layout, and fails to load a hooks file without the `{"hooks": …}` wrapper that
  Droid's examples omit. Neither vendor has a reason to emit the other's layout.
- **Agent Plugins 1.0** stays forge's authoring format. Native layouts are inputs only: forge never writes them back to
  a source and never asks authors to switch.
- What forge adds: one pinned, locked source in any of the three layouts, compiled for each harness with a report of
  what changed and why.

## Goals

- `forge plugin validate`, `forge sync` and the `plugins:` config accept Droid-native and Claude Code-native packages
  from `local` and `git` sources, read in place.
- Map native files onto 0003's `PluginPackage` (manifest, components, layers) so every emitter, the compiler and the
  lock work unchanged.
- Round trip: Claude Code → Droid → Claude Code and Droid → Claude Code → Droid with byte-identical skills.
- Tool names in Droid-written agents and hooks reach Claude Code as Claude tool names, never widening an agent.
- Name the Codex layouts and when they are read.

## Non-goals

- Writing a native layout to a source directory, or a `forge plugin convert` command. Publishing harness-ready trees
  is 0003 §8 `forge marketplace emit`, which accepts native packages once both land (AC-13).
- Native marketplace catalogs as sources (`.factory-plugin/marketplace.json`): 0003 §9, v0.10. Point `path:` at the
  plugin directory instead.
- Custom component paths and inline components declared in a native manifest (§2), plugin dependencies, and
  Claude-only manifest features such as `userConfig` (reported as dropped, see Open questions).
- Loose-resource sync of `droids/` (#103) and every other v0.7 loose source.
- Reading Codex layouts before the v0.10 Codex target (§6).

## Design

### 1. Layout detection

`readPluginLayout(files)` is a pure domain function over the acquired package files. It looks only at the package
root:

| Root contains | Layout | Manifest |
|---|---|---|
| `plugin.json` | `agent-plugins` (today's behavior, unchanged) | `plugin.json` |
| `.factory-plugin/plugin.json` | `droid` | `.factory-plugin/plugin.json` |
| `.claude-plugin/plugin.json`, no `.factory-plugin/` | `claude-code` | `.claude-plugin/plugin.json` |
| only `.codex-plugin/plugin.json` | error `NativeLayoutUnsupported`: "Codex plugin layouts are read starting with forge's Codex target (v0.10)" | — |
| none of these | error: "no plugin manifest: expected plugin.json, .factory-plugin/plugin.json or .claude-plugin/plugin.json at the package root" | — |

- A root `plugin.json` wins: native manifests next to it are ignored with one warning each.
- With both `.factory-plugin/plugin.json` and `.claude-plugin/plugin.json`, the layout is `droid` (Droid never renames
  a package that has `.factory-plugin/`). Both manifests must carry the same `name` and `version`, else
  `NativeManifestConflict` names both files and fields.
- `PluginPackage` gains `layout` (the value above) and `manifestPath`. Lock entries do not change: the layout is a
  function of the locked files.

### 2. Native manifest

Forge reads a native manifest as plain JSON, not against the Agent Plugins schema (`$schema` is not required).

| Field | Handling |
|---|---|
| `name` | Required; must match the Agent Plugins name pattern forge already enforces, else an error naming the manifest path |
| `version` | Required and SemVer, as for every forge package (0003 §1): the lock, variant and harness refresh depend on it. Missing or invalid: `NativeManifestVersion` naming the manifest path and the line to add |
| `description` | Carried |
| Metadata (`$schema`, `displayName`, `author`, `homepage`, `repository`, `license`, `keywords`, `metadata`, directory listing fields) | Ignored, no message |
| Component keys (`skills`, `commands`, `agents`, `hooks`, `mcpServers`, `lspServers`, `outputStyles`) | Accepted when the value only names that component's default location (`"./skills/"`, `["./commands/"]`, `"./hooks/hooks.json"`, ...). Any other path, list or inline object: `NativeComponentPaths` naming the key; forge reads the standard layout only |
| `dependencies` | Error: forge does not resolve plugin dependencies (0003 non-goal; points at Microsoft APM) |
| Any other field (`userConfig`, `channels`, `defaultEnabled`, `engines`, `network`, `experimental`, ...) | Reported `dropped` per harness in the portability report, naming the field |

The parsed result is 0003's `PluginManifest` (`name`, `version`, `description`, empty `forge` extension), so the
emitted `.claude-plugin/plugin.json` looks the same as for an Agent Plugins package.

### 3. Path mapping

Every native file keeps its on-disk path. The importer assigns each file a component kind, a name, a layer and a
**dialect** (the harness whose format the file is written in). Layers keep 0003 §1's precedence (vendor folder →
`dev.crucibledx.forge/` → portable); a native layout never adds a layer.

The rule: a path both harnesses load belongs to the shared layers; a path only one harness loads belongs to that
harness's vendor layer, unless it is the package's own layout, in which case it is shared so other harnesses get it
compiled as usual.

| Native path | `droid` layout | `claude-code` layout | Dialect |
|---|---|---|---|
| `skills/<n>/**` | portable skill | portable skill | — (Agent Skills) |
| `commands/<n>.md` | forge-layer command | forge-layer command | layout's |
| `output-styles/<n>.md` | forge-layer output style | forge-layer output style | layout's |
| `hooks/**` (`hooks/hooks.json` required); Droid also a root `hooks.json` when `hooks/hooks.json` is absent | forge-layer hook | forge-layer hook | layout's |
| `droids/<n>.md` | forge-layer agent | `ai.factory` agent (wins on a name clash, as Droid's install does) | droid |
| `mcp.json` | forge-layer MCP | `ai.factory` MCP (Droid uses it over `.mcp.json`) | droid |
| `agents/<n>.md` | `com.anthropic` agent | forge-layer agent | claude-code |
| `.mcp.json` | `com.anthropic` MCP | forge-layer MCP | claude-code |
| `.lsp.json` | `com.anthropic` LSP | forge-layer LSP | claude-code |
| everything else | 0003's asset rule: shipped as is unless the name is reserved; a reserved name not mapped above (`monitors/`, nested `agents/<dir>/`, executable Droid command files) is reported with its on-disk path and not delivered | same | — |

- `PluginComponent` gains `dialect?: PluginHarnessId`. Components from Agent Plugins packages have none and keep
  today's meaning (forge's agent format is Claude's, 0003 §1).
- An `mcp.json` that declares the Agent Plugins `$schema` is read as Agent Plugins MCP (validated by the vendored
  schema, no dialect), matching Droid's own rule.
- `contentHash` (0003 §4) is computed over the files with their on-disk paths, so it equals the skills-lock v2 hash
  of the source directory. The cache keeps the native layout; a cache hit re-reads it through the same mapping.
- Validation errors and warnings name on-disk paths (`droids/verifier.md`), never internal ones.
- The `forge/` reserved-directory check and every 0003 validation rule apply to native packages unchanged.

### 4. Validation and emit for native components

**MCP.** A native MCP file (`dialect` set) is checked for shape only: a JSON object whose `mcpServers` is an object of
server objects, each with a string `command` or a string `url`. Anything else is an error naming the on-disk path. A
literal credential header warns. Both emitters write it to `.mcp.json` byte for byte (the Agent Plugins path keeps
reformatting through `mcpConfig`), except the Claude Code variable mapping below.

**Hooks for Claude Code.** The `claude` emitter:

- wraps a bare event map in `{"hooks": …}`. This also fixes Agent Plugins packages whose `hooks.json` uses the bare
  form, which 0003's validator accepts and Claude Code fails to load today;
- rewrites `${DROID_PLUGIN_ROOT}`, `${DROID_PLUGIN_DATA}` and their bare `$NAME` forms to the `CLAUDE_` names in
  `hooks.json`, MCP and LSP config (Droid provides both names, so the Droid tree keeps the original bytes);
- removes Droid-only hook fields (`commandRegex`) from Claude's copy and reports the hook `approximated`: it now runs
  for every call of its matched tool, and the hook script must filter.

Each of these is a portability report line (0003 §2). Markdown bodies are never rewritten: a skill, agent, command or
output style that references a `DROID_` variable gets an `approximated` line for Claude Code instead, because skills
must stay byte-identical.

**Droid.** The `factory` emitter is unchanged: native Claude-dialect components already reach Droid in the canonical
layout Droid translates on install.

### 5. Compile: dialect-aware normalize

0005 §3's normalize pass maps Claude tool names and model aliases for Droid and skips components from the harness's
own vendor folder. 0006 adds dialect to that decision without changing the pass's rules (targeted edits, diagnostics,
tools only narrow, `invalid` on an empty mapping, no `model:` added):

- A component whose `dialect` equals the target harness counts as native, like a vendor-folder component: no tool or
  model mapping. So Droid-written droids reach Droid with their tools and model as written.
- Claude Code's normalize table gains a Droid-dialect entry, applied only to `dialect: droid` components:

| Droid | Agent `tools` (narrows) | Hook `matcher` (covers) |
|---|---|---|
| `Read`, `Grep`, `Glob`, `WebSearch`, `TodoWrite`, `Edit` | same name | same name |
| `Create` | `Write` | `Write` |
| `ApplyPatch` | `Edit` | `Edit\|Write` |
| `Execute` | `Bash` | `Bash` |
| `FetchUrl` | `WebFetch` | `WebFetch` |
| `Task` | — (dropped) | `Agent` |
| `LS` | — (dropped) | — (dropped) |
| category `read-only` / `edit` / `execute` / `web` | `Read, Grep, Glob` / `Edit, Write` / `Bash` / `WebSearch, WebFetch` | — |
| category `mcp` | — (dropped) | — |

- Names that are already Claude Code tool names (`Bash`, `Write`, `WebFetch`, `Agent`, ...) map to themselves, so a
  Claude Code plugin that went through Droid's install (which moves files, not frontmatter) comes back unchanged.
- A Droid-dialect agent's `model` that is not `inherit`, a Claude alias or a `claude-` model id becomes `inherit`
  (`MODEL_MAPPED`).
- Hook matchers: a matcher that is one tool name or a `|`-alternation of tool names is mapped name by name with a
  targeted edit of that JSON string; names without a counterpart are dropped from the alternation. A matcher group
  left with no name is not delivered and is reported `dropped` (a guard that silently stops matching must be visible).
  Any other regex is left as is and reported `approximated`.
- The tables are harness data in `src/domain/compile/harness-data.ts`, checked against the pinned CLIs in M2's load
  check (AC-14).
- With `compile.enabled: false`, nothing is mapped and the portability report marks each Droid-dialect agent and hook
  delivered to Claude Code `approximated: tool names not mapped (compile is disabled)`.
- Claude-dialect hooks delivered to Droid are not mapped, as today for Agent Plugins packages (see Open questions).

0005's acceptance rows keep holding: no row changes for components without a dialect.

### 6. Codex (v0.10)

Codex reads two layouts: a portable Agent Plugins package with `extensions["com.openai"]` in its root `plugin.json`
(forge reads it today; the extension is ignored), and the compatibility layout `.codex-plugin/plugin.json` with
`skills: "./skills/"`, `.mcp.json`, `.app.json` and `hooks/`. The second is read with the v0.10 Codex target (0003
§9), which adds its row to §1's table, `.codex-plugin/` to the reserved names, and its own acceptance rows. Until
then §1 rejects it with `NativeLayoutUnsupported`.

### 7. Reports

- `forge plugin validate` prints, for a native package, `layout: droid (.factory-plugin/plugin.json), read in place`
  and one line per remapped directory (`droids/ → agents for every harness`), then the usual portability report.
- `forge sync`'s plan and report show the layout next to each native plugin.
- `docs/plugins.md` gains "Native plugin layouts" with §3's table and the round-trip example.

## Rollout

Two PRs, each under ~1,500 changed lines, after 0005 issue 3 (normalize, #114, merged). Both are v0.9.x; neither
changes the lock, state or config schema.

1. **M1: read native layouts** (fixes #108). §1–§4, §7: detection, native manifest, path mapping with dialects,
   native MCP, Claude hooks wrapper, variable mapping and `commandRegex` removal, report lines, docs. Fixtures:
   `e2e/fixtures/plugins/native-claude/` (every §3 path, a skill with a bundled file), `native-droid/` (same
   content in Droid layout) and `crucible-loop/` (a copy of `crucibledx/factory-loop` `plugins/crucible-loop` at a
   named commit, MIT). Closes AC-1 to AC-10 and AC-15.
2. **M2: dialect normalize.** §5 tables, hook matcher mapping, the compile-disabled report line, the crucible-loop
   case in the 0004 load-check jobs. Closes AC-11, AC-12 and AC-14.

AC-13 lands with whichever of M1 and `forge marketplace emit` ships second. Release notes: native packages are
accepted; Agent Plugins packages with a bare-map `hooks.json` get a changed (now loadable) Claude Code tree and a new
variant.

## Open questions

- **Version-less native plugins.** Claude Code and Droid treat `version` as optional; forge requires it (§2). Should
  forge synthesize one (for example `0.0.0+src.<contentHash prefix>`), given that 0005's spike found only Droid
  refreshes on build-metadata changes?
- **Claude-only manifest fields.** `userConfig`, `channels` and `defaultEnabled` are dropped (§2). Passing them through
  to the Claude Code tree of a Claude-layout package would keep such plugins working there; it needs its own rules for
  Droid. Data first: count how many plugins in the 0005 POC corpus use them, and custom component paths.
- **Claude tool names in Droid hooks.** Does Droid map `Bash`, `Write` and friends in Claude-layout hook matchers on
  install? Spike in M2 against the pinned Droid CLI; if not, a follow-up adds the reverse matcher table.
- **`commandRegex`.** If Claude Code gains a command filter for hooks, M2 maps to it instead of removing the field.

## Acceptance contract

Written before implementation. The implementing agent may not edit this section.

| ID | M | Behavior that must be true | Check (type) | How to run / evidence |
|------|---|----------------------------|--------------|-----------------------|
| AC-1 | 1 | Layout detection follows §1: root `plugin.json` → `agent-plugins`, `.factory-plugin/plugin.json` → `droid`, `.claude-plugin/plugin.json` → `claude-code`, both native manifests → `droid` (disagreeing `name` or `version` fails with `NativeManifestConflict`), only `.codex-plugin/` → `NativeLayoutUnsupported`, none → the error listing the three manifest paths; a root `plugin.json` next to a native manifest warns once per native manifest | test | `readPluginLayout` unit tests, one fixture per row |
| AC-2 | 1 | Native manifests map per §2: `name`, `version`, `description` carried; a missing or non-SemVer `version` fails with `NativeManifestVersion` naming the manifest path; a name outside the Agent Plugins pattern fails; `dependencies` fails; component keys naming default locations pass and any other value fails with `NativeComponentPaths` naming the key; other behavior fields appear as `dropped` lines per harness; metadata fields produce no message | test | manifest unit tests with one manifest per case |
| AC-3 | 1 | Every row of §3's table holds for both layouts: kind, name, layer and dialect per path, including `droids/` beating `agents/` on a name clash for Droid in a `claude-code` package, `agents/` reaching only Claude Code in a `droid` package, and Droid's root `hooks.json` fallback; unmapped reserved paths are reported by on-disk path and not delivered; error and warning text names on-disk paths; a native package with a `forge/` directory fails as in 0003 | test | `buildPluginPackage` unit tests over `native-claude` and `native-droid` with expected component lists as data |
| AC-4 | 1 | Nothing is renamed: `contentHash` of a native package equals the skills-lock v2 hash of its directory as on disk, the cache source copy keeps native paths, and a cache-hit sync reproduces the locked `outputs` | test + e2e | hash unit test against an independent hash of the fixture directory; sync e2e run twice with the cache kept |
| AC-5 | 1 | Native MCP files pass the §4 shape check and are emitted as `.mcp.json` byte-identical to the source in the Droid tree; malformed native MCP fails with an error naming the on-disk path; a literal credential header warns; a Droid `mcp.json` with the Agent Plugins `$schema` is validated by the vendored schema | test | emitter goldens + validation unit tests |
| AC-6 | 1 | The Claude Code tree's `hooks/hooks.json` always has the `{"hooks": …}` wrapper, for native and Agent Plugins packages; `DROID_` plugin variables (braced and bare) become `CLAUDE_` names in hooks, MCP and LSP config of the Claude Code tree only; `commandRegex` is absent from the Claude Code tree and the hook is reported `approximated`; no Markdown body changes, and a body referencing a `DROID_` variable gets an `approximated` line | test | `claude` emitter goldens on `native-droid` and a bare-map Agent Plugins fixture; body-hash equality |
| AC-7 | 1 | #108: `forge plugin validate` on the `crucible-loop` fixture exits 0, prints the `layout: droid` line and never "plugin.json: missing"; `forge sync` with it as a `local` source installs into Droid and Claude Code; the Droid tree's `skills/**` and `agents/*.md` are byte-identical to the source `skills/**` and `droids/*.md` | e2e + cli snapshot | validate snapshot; sandboxed sync e2e with file comparison |
| AC-8 | 1 | Round trip with `compile.enabled: false`: `native-claude` → `factory` emit → Droid's documented install renames (test helper: `.claude-plugin/` → `.factory-plugin/`, `agents/` into `droids/`, `.mcp.json` → `mcp.json`) → import as `local` → `claude` emit yields skills, commands, agents, output styles, `hooks/hooks.json` and `.mcp.json` byte-identical to the source | test | round-trip test in `src/infrastructure/plugins/` |
| AC-9 | 1 | Round trip with default compile settings, both directions: AC-8's chain, and `native-droid` → `claude` emit → import that tree as `local` → `factory` emit → Droid's install renames; every `skills/**` file at the end is byte-identical to the source | test | round-trip test, both directions |
| AC-10 | 1 | Agent Plugins packages are unaffected: the 0003 `cover-all` emitter goldens and the 0005 compile goldens pass unchanged, except the bare-map hooks fixture of AC-6 | test | existing golden suites |
| AC-11 | 2 | Droid-dialect agents reach Claude Code with `tools` mapped through §5's table (names and categories), Claude tool names kept, unmapped names dropped, and no tool in the result that §5 does not map from the source list; an agent whose list maps to nothing is `invalid` with `TOOLS_UNMAPPED`; a non-Claude `model` becomes `inherit`; Droid applies no tool or model mapping to Droid-dialect agents; agents without a dialect behave as in 0005 | test | normalize goldens on `native-droid` and `crucible-loop` for both harnesses |
| AC-12 | 2 | Droid-dialect hook matchers reaching Claude Code are mapped per §5 by targeted edit (other bytes unchanged); a group left with no tool is not delivered and reported `dropped`; other regexes are kept and reported `approximated`; Claude tool names in a Droid-dialect matcher are kept; Claude-dialect hooks reaching Droid are unchanged; with `compile.enabled: false` nothing is mapped and each Droid-dialect agent and hook gets the `approximated` line | test + cli snapshot | normalize unit tests; validate and sync report snapshots |
| AC-13 | 1 / emit | `forge marketplace emit` accepts a native package path and writes the same harness trees as for its Agent Plugins equivalent | test | emit golden on `native-claude` (added by whichever lands second) |
| AC-14 | 2 | In the 0004 load-check jobs, the `crucible-loop` fixture installed through forge passes `claude plugin validate` on its Claude Code tree, both harnesses list it enabled, Claude Code lists its five agents, and the installed Claude Code copy of its `hooks/hooks.json` has the `PreToolUse` matcher `Bash` | e2e | load-check matrix case |
| AC-15 | 1 | `docs/plugins.md` has a "Native plugin layouts" section with §3's table; `forge plugin validate` and `forge sync` print the §7 layout lines | doc + cli snapshot | heading check; report snapshots |
| AC-16 | — | Codex layouts and their release are stated | N/A | §6 of this spec |

## Sources

- Claude Code plugin manifest reference and standard layout: https://code.claude.com/docs/en/plugins/manifest-reference.md (accessed 2026-12-03).
- Factory Droid plugins (native layout, Claude Code translation, hooks, MCP, plugin-root variables): https://docs.factory.com/harness/plugins (accessed 2026-12-03).
- OpenAI plugin packaging (portable manifest, `.codex-plugin/` compatibility layout): https://developers.openai.com/plugins/build/plugins (accessed 2026-12-03).
- #102 dogfood report and #108 hand conversion; `crucibledx/factory-loop` `plugins/crucible-loop` at `d5a4182`.
