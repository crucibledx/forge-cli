---
id: "0007"
title: "Codex plugin sources"
status: approved
scope: project
target_repos: [forge-cli]
assets: needed
size: session
idea_issue: "crucibledx/forge-cli#138"
created: 2026-12-17
---

# 0007: Codex plugin sources

Builds on [0006](0006-native-plugin-import.md) (native layouts read in place) and
[0003](0003-plugin-packages-and-delivery.md) (package, emitters). Forge reads plugins written in Codex's layout
(`.codex-plugin/plugin.json`) as sources, in place, and delivers them to Droid and Claude Code. Codex as a delivery
target is a later spec (0008); this one only reads.
Supersedes 0006 §6, the `.codex-plugin/plugin.json` row of 0006 §1 with its `NativeLayoutUnsupported` error, and the
Codex clause of 0006 AC-1 and AC-16 (0006 carries a note saying so). Ships in v0.9.0 as two PRs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/crucibledx/assets/raw/26f0ffb85e34d99fce3c159bc24ba179d9c5c33a/forge/diagrams/dark/forge-codex-import.svg">
  <img alt="Codex plugin sources: a Codex plugin is read in place, mapped onto the PluginPackage, compiled and emitted to Droid and Claude Code; what Codex never loads is reported, not delivered" src="https://github.com/crucibledx/assets/raw/26f0ffb85e34d99fce3c159bc24ba179d9c5c33a/forge/diagrams/light/forge-codex-import.svg">
</picture>

## Problem

Since v0.8.0, pointing forge at a Codex plugin fails:

```text
$ forge plugin validate plugins/figma
.codex-plugin/plugin.json: Codex plugin layouts are not read yet (forge-cli#138). ...
```

Codex plugins are the third large native corpus, and their content is the same kind forge already delivers: Agent
Skills, Claude Code-style commands, MCP servers and lifecycle hooks. Someone who finds a plugin in OpenAI's catalog and
works in Claude Code or Droid has to copy its skills by hand and rewrite its MCP file.

Corpus (`openai/plugins` at `b81fd9e`, 2026-12-17): 65 plugins, every one with `.codex-plugin/plugin.json` and none
with another manifest. All 65 declare a SemVer `version` and `interface`; 48 ship `skills/` (32 `SKILL.md` files sit
below another skill: zoom 29, data-analytics 3, each under a parent that has its own `SKILL.md`); 36 ship `.app.json`;
34 ship `.mcp.json` (all wrapped in `mcpServers`; 27 http servers, 7 stdio, 6 of them with `cwd: "."` and `./` paths;
8 with `oauth`, 3 with `env_vars`, 3 with timeouts, 1 with `enabled_tools`); 12 ship `agents/` (mostly
`agents/openai.yaml`; figma, vercel and zoom also `.md` files, figma's and vercel's without frontmatter); 6 ship
`commands/`; 1 sets `hooks: {}`; 2 set `codexSecurity`; figma has a root `hooks.json`, which Codex does not read.

## Complete, don't compete

- Codex reads Claude Code's layout (`.claude-plugin/`) itself; Droid and Claude Code read no Codex file. A
  Codex-only plugin reaches them only by hand.
- Forge adds the reverse direction with the same promise as 0006: one source, one lock, every change listed per
  harness. Codex stays the authority on its format; forge never writes a Codex layout back to a source.

## Goals

- `forge plugin validate`, `forge sync` and `plugins:` accept Codex-layout packages from `local` and `git` sources
  (including `path:`), read in place.
- Forge delivers what Codex loads from the plugin and nothing Codex ignores: skills, commands, MCP servers, hooks.
- With `compile.enabled: false`, skill and command files are byte-identical; MCP and hook files change only by the
  edits §4 and §5 list, each reported.
- Codex-only parts (apps, `interface`) are reported dropped, never silently lost.

## Non-goals

- Codex as a delivery target, its registrar and activation: 0008.
- Codex's agent-plugins root manifest (`plugin.json` with the Agent Plugins `$schema`): read today as Agent Plugins.
- Non-default component paths, inline `mcpServers` and non-empty inline `hooks` (§2), as in 0006.
- Apps (`.app.json`, connectors) and Codex's command-to-skill migration (Droid and Claude Code read commands).
- Codex marketplace catalogs (`.agents/plugins/marketplace.json`) as sources: point `path:` at the plugin.

## Design

### 1. Detection

0006 §1's table changes in two rows; `readPluginLayout` stays pure and root-only:

| Root contains | Layout | Manifest |
|---|---|---|
| `.codex-plugin/plugin.json` and no `plugin.json`, `.factory-plugin/plugin.json` or `.claude-plugin/plugin.json` | `codex` | `.codex-plugin/plugin.json` |
| 0006 part 3's manifest-less row: its condition also requires no `.codex-plugin/` directory | `claude-code`, manifest-less | none |

- `PLUGIN_LAYOUTS` gains `CODEX: 'codex'`, `MANIFEST_PATHS` its manifest. `NATIVE_MESSAGES.codexLayout` is removed.
- `NoPluginManifest` reads: `no plugin manifest at the package root: expected plugin.json, .factory-plugin/plugin.json,
  .claude-plugin/plugin.json or .codex-plugin/plugin.json, or, for a Claude Code plugin without a manifest, one of
  skills/, commands/, agents/ or output-styles/`. A `.codex-plugin/` without `plugin.json` fails with it, also next
  to `skills/`.
- Next to a root `plugin.json`, `.factory-plugin/plugin.json` or `.claude-plugin/plugin.json`, the Codex manifest is
  not read; one line replaces 0006's `.codex-plugin/` warning: `.codex-plugin/plugin.json: ignored, <m> is the
  manifest`. `.app.json` keeps 0006's warning there. No name or version comparison: the Droid or Claude Code manifest
  wins.
- In the `codex` layout, 0006's two Codex warnings are not raised; `.codex-plugin/` (manifest and `interface` assets)
  is never delivered and gives no line, and `.app.json` gets only §3's line.

### 2. Manifest

`parseNativeManifest(path, raw, rules, layout)` gains the layout; for `codex` it reads Codex's legacy manifest with
this key table instead of 0006's `COMPONENT_KEYS`:

| Field | Handling |
|---|---|
| `name` | The Agent Plugins name pattern, else 0006's name error. Absent or empty (Codex then uses the directory name): the manifest has no name, and the engine names the package as 0006 part 3 does for a manifest-less one (`plugins[].name`; `validate`: the basename of the resolved path, checked against the pattern; no name-mismatch check). A present name that differs from `plugins[].name` fails with the name-mismatch error |
| `version` | Trimmed (as Codex does); the trimmed value is the version everywhere (lock, manifests, cache). Then 0006 §2's rule: SemVer, else `NativeManifestVersion` showing the raw value; absent, synthesized per 0006 part 3 |
| `description` | Carried |
| `author`, `homepage`, `repository`, `license`, `keywords`, `$schema` | Ignored, no message |
| `skills`: `./skills/` or `./skills`; `commands`: `./commands/`; `mcpServers`: `./.mcp.json`; `hooks`: `./hooks/hooks.json` (string or one-element list; `./` and a trailing `/` optional) | Accepted. `./hooks.json` and `./mcp.json` are not defaults here |
| `hooks` as an empty object or empty list | Accepted: no hooks. Codex then ignores `hooks/hooks.json`, so forge does not deliver `hooks/` (§3) |
| `apps` (any value), `interface` | `dropped` per harness: `manifest field "apps": Codex apps (connectors) are not delivered`, `manifest field "interface": Codex display fields are not delivered` |
| `agents`, `lspServers`, `outputStyles` | `dropped` per harness: `manifest field "<key>": Codex does not read it` |
| `dependencies` | `NativeDependencies` (0006 text) |
| Any other value of the four component keys, inline `mcpServers`, non-empty inline `hooks` | `NativeComponentPaths` (0006 text) |
| Any other field (`codexSecurity`, `extensions`, …) | `dropped` per harness, 0006's text |

`PluginManifest.droppedFields` becomes `{field, detail?}[]`, so `manifestEntries` prints the custom texts; lines use
`PortabilityEntry` with `kind: 'manifest'`. The emitted Claude Code manifest is the one forge generates for an Agent
Plugins package; nothing is passed through.

### 3. Path mapping

Every file keeps its on-disk path, so `contentHash` is the skills-lock v2 hash of the directory and the cache keeps
the layout (0006 §3). Components sit in the forge layer (`FORGE_NAMESPACE`), as for the other native layouts.

| Codex path | Component | Dialect |
|---|---|---|
| `skills/<n>/**` | portable skill | — (Agent Skills) |
| `skills/<n>/…/SKILL.md` below skill `<n>` | a file of skill `<n>`, byte-identical; `approximated` per harness, naming the on-disk path: `<path>: Droid and Claude Code load only skills/<name>/SKILL.md; this skill ships as a file of skill <n>` | — |
| `skills/<g>/…/SKILL.md` with no `skills/<g>/SKILL.md` | error `CodexSkillGroup` | — |
| `commands/<n>.md` | forge-layer command | none: Codex migrates Claude Code commands, so Agent Plugins rules apply |
| `hooks/hooks.json` and other `hooks/**` files | forge-layer hook. With an empty manifest `hooks`, all of `hooks/` is not delivered: `hooks/: not delivered; the manifest's empty "hooks" replaces it` | codex |
| `.mcp.json` | forge-layer MCP, converted (§4) | codex |
| `.app.json` | not delivered; the `apps` line, or without the key a not-delivered warning `.app.json: Codex apps (connectors) are not delivered` | — |
| `agents/`, `droids/`, `output-styles/`, `monitors/`, `rules/`, `mcp.json`, `lsp.json`, `.lsp.json`, `settings.json`, root `hooks.json`, `.factory-plugin/`, `.claude-plugin/` | not delivered, one warning each: 0006's `<path>: not read from a codex plugin (not delivered)` | — |
| everything else (`scripts/`, `mcp/`, `assets/`, `README.md`, …) | 0003's asset rule | — |

- The not-delivered row is the point of this layout: Codex never loads those paths, and delivering them would make
  Droid or Claude Code load them (figma's frontmatter-less `agents/*.md` as agents, its root `hooks.json` as Droid
  hooks). Root `hooks.json` is not a reserved name, so `isNativeOnly(path, layout)` also returns true for it in the
  `codex` layout; the others are reserved and reported by `nativeSlot`.
- `CodexSkillGroup`: `skills/<g>/: has no SKILL.md, so Droid and Claude Code would not load the skills below it.
  Move each skill up to skills/<name>/ in a fork or local copy.` (no corpus plugin hits it).
- The `forge/` reserved-directory check and every 0003 rule apply; messages name on-disk paths.

**Interfaces.** `PluginDialect = PluginHarnessId | 'codex'` types `PluginComponent.dialect` and `NativeSlot.dialect`;
`nativeSlot` and `layerComponents` take `NativeLayout` (`droid | claude-code | codex`). `REMAPS` is keyed by
`NativeLayout` and gets `codex: [.mcp.json → .mcp.json (converted)]`. `NormalizeTable.dialects` is keyed by
`PluginDialect`. `dialectEntries` gets a `codex` branch (§5) instead of falling through to the Droid or Claude
functions. `emitFactory` gains the per-component transform `emitClaude` has, and both route `dialect: codex` files
to §4 and §5. Part A only: Codex hooks are not delivered and are reported `dropped` per harness: `hooks/hooks.json:
Codex hooks are delivered from the next release`.

### 4. MCP conversion

Codex's MCP file uses its own keys, so both emitters write a converted `.mcp.json` instead of copying bytes. Pure
`convertCodexMcp(path, json, harness)` in `src/domain/plugins/codex.ts` returns the servers and report lines;
`check.ts` runs it, then 0006's `checkNativeMcp` (`src/infrastructure/plugins/mcp.ts`) on each harness's result, so
domain never imports infrastructure.

**Shape.** A JSON object. It is wrapped when its only key is `mcpServers` and that value is an object; otherwise it
is a plain server map (Codex reads both). Each server is an object with a string `command` or a string `url`, not
both; `type`, when present, is `stdio`, `http` or `streamable_http` and agrees with it; `args` and `env_vars` are
string arrays; `env` maps strings to strings; `cwd` is a string. Errors read `<p>/mcpServers/<name>/<field>:
<message>`.

**Per server**, in source order, the output keys in the order `type`, `command`, `args`, `env`, `cwd`, `url`,
`headers`, `oauth`, written as `{"mcpServers": …}` with two-space indent and a final newline:

| Codex key | Output | Line (per harness) |
|---|---|---|
| `command`, `args`, `env`, `url` | Same | — |
| `type`, or none | `stdio` for a command server, `http` for a url server (`streamable_http` included) | — |
| `cwd` | `${CLAUDE_PLUGIN_ROOT}` for `.`, `./` or `${PLUGIN_ROOT}`; `${CLAUDE_PLUGIN_ROOT}/<dir>` for `<dir>`, `./<dir>`, `<dir>/` or `${PLUGIN_ROOT}/<dir>` (the form forge already emits for Agent Plugins MCP). Each `command` and `args` value starting `./` also becomes `${CLAUDE_PLUGIN_ROOT}/<dir>/…`, so it resolves whatever directory the harness starts in. Absent: no `cwd`, nothing rewritten | — |
| `cwd` starting `/`, `\` or a drive letter (`C:`), containing `\`, or leaving the root through `..` | Error on every OS: `cwd: <value> must be a path inside the plugin, with /` | — |
| `http_headers` | `headers` | — |
| `bearer_token_env_var` | Claude Code: `headers.Authorization` = `Bearer ${<VAR>}` | Droid: warning-level: `bearer_token_env_var not carried; set the header in Droid's MCP settings` |
| `env_http_headers` | Claude Code: `headers[<h>]` = `${<VAR>}` | Droid: warning-level, as above with the key |
| `scopes` | Claude Code: `oauth.scopes`, joined with spaces | Droid: `approximated`: `scopes not carried; Droid requests the server's scopes` |
| `oauth.client_id` | Not written (a client registered for Codex has Codex's redirect URIs) | `approximated`: `OAuth client for Codex not carried; <harness> registers its own` |
| other `oauth` keys, `oauth_resource` | Not written | `approximated`, naming the key |
| `env_vars` | Not written | `approximated`: `env_vars not carried; <harness> starts the server with its own environment` |
| `enabled_tools`, `disabled_tools` | Not written | warning-level: `<key> not carried; every tool of the server is available` |
| `startup_timeout_sec`, `startup_timeout_ms`, `tool_timeout_sec`, `required` | Not written | `approximated`, naming the key |
| `enabled: false` | The server is not written | `dropped`: `disabled in Codex` |
| `enabled: true`, `title`, `description`, `icons` | Not written | — |
| any other key | Not written | `dropped`, naming the key |

Lines read `mcp <name>: <text>`. `${PLUGIN_ROOT}` and `${PLUGIN_DATA}`, braced or bare (`$` directly before the
name, followed by a character outside `[A-Za-z0-9_]` or the end), become `CLAUDE_PLUGIN_ROOT` and
`CLAUDE_PLUGIN_DATA` in every string. Droid expands the `CLAUDE_` names in MCP files, as 0006 already relies on for
Claude-dialect `.mcp.json`. `checkNativeMcp`'s root-escape rule extends to `args` values and `cwd` that start with
`${CLAUDE_PLUGIN_ROOT}/` (after the rewrite, `./../x` would escape), and a credential header whose value only
references `${VAR}` names does not warn. The tests join the `security` suite.

### 5. Hooks (part B)

Codex hooks use Claude Code's file shape (`{"hooks": {<event>: [{matcher, hooks: [handler]}]}}`). Both emitters
deliver `hooks/hooks.json` with targeted edits only, as 0006 §4 does for Droid-dialect files; other bytes are kept.

**Emitter, both trees, every run** (`codexHooksFor(harness)` in `dialect.ts`):

- `${PLUGIN_ROOT}`, `${PLUGIN_DATA}` and their bare forms become the `CLAUDE_` names (§4's rule), in the hooks file
  only; Codex, Droid and Claude Code all set the `CLAUDE_` names. Every other delivered text file of the package
  (component or asset) that references `PLUGIN_ROOT` or `PLUGIN_DATA` gets an `approximated` line and is never
  rewritten; `PortabilityEntry.kind` gains `'file'` for an asset, `name` its path.
- An event missing from `HOOK_MATCH_FIELDS.codex` (below), such as `Notification` or `PostToolUseFailure`, is removed
  from both trees by a targeted edit and reported `dropped`: `hook <event>: Codex does not run <event> hooks`.
  An event Codex runs but the target harness does not list (`PreModelRequest`, `PostModelRequest` for both; for
  Droid also `PermissionRequest`, `SubagentStart`, `PostCompact`, `Interrupt`) keeps its bytes and is reported
  `dropped`, as 0006 does: the harness ignores it.
- Handlers: `command` is kept. `mcp_tool` (same fields in Codex and Claude Code) is kept for Claude Code with
  `approximated`: `hook <event>/<matcher>: mcp_tool calls server "<s>"; check that Claude Code names the plugin's
  server that way`, and removed for Droid with a `dropped` line. Any other type (`prompt`, `agent`, `http`) is
  removed from both with a `dropped` line: Codex skips it, so delivering it would run what Codex never runs. A group
  left without handlers is removed.

**Matched fields.** `HOOK_MATCH_FIELDS` (`src/domain/plugins/dialect.ts`, the hook events each harness lists) is
keyed by `PluginDialect` and gains a `codex` entry: `PreToolUse`, `PostToolUse`, `PermissionRequest` →
`tool_name`; `SessionStart` → `source`; `SessionEnd` → `reason`; `PreCompact`, `PostCompact` → `trigger`;
`SubagentStart`, `SubagentStop` → `codex_agent_type` (Codex subagent types are not agent names);
`UserPromptSubmit`, `Stop`, `Interrupt`, `PreModelRequest`, `PostModelRequest` → none. Claude Code's entry gains
`PostCompact: 'trigger'` and `Interrupt: 'source'` (the interrupt source, `user`, `session` or `system`). Between
the source dialect and each target, for a narrowing matcher (not `*` or `""`): the same non-tool field means byte for
byte and no line; otherwise the group is delivered unchanged and `approximated`, `hook <event>/<matcher>:` then
`<harness> tests this matcher against <field>, Codex against <codex field>`, `<harness> ignores the matcher, so this
hook runs on every <event>`, or `Codex ignores this matcher; <harness> tests it against <field>, so this hook may
run less often`.

**Tool names (compile normalize, `dialect: codex` only).** Events whose field is `tool_name` in both
`HOOK_MATCH_FIELDS.codex` and the target's entry are tool events (`PermissionRequest` included for Claude Code). A
Codex parser strips one `^…$` around the whole matcher; when the rest is names joined by `|`, it is mapped name by
name by a targeted edit of that JSON string (names keep their first position; duplicates and anchors go). The tables
are `DialectTable`s, `CODEX_TO_CLAUDE` and `CODEX_TO_DROID` in `COMPILE_SUPPORT[<harness>].normalize.dialects.codex`,
with `matchers` per the table below and `matcherPrefixes: ['mcp__']`:

| Codex | Claude Code | Droid |
|---|---|---|
| `Bash` | `Bash` | `Bash` (Droid's exact-name lists accept Claude names) |
| `apply_patch`, `Edit`, `Write` (Codex aliases all three to file edits) | `Edit\|Write` | `Edit\|Write\|ApplyPatch` |
| `Agent`, `spawn_agent` | `Agent` | `Agent` |
| `mcp__<server>__<tool>` | unchanged, `approximated`: plugin server names differ per harness | same |
| any other name (`update_plan`, `WebSearch`, which Codex never hooks) | dropped from the list | same |

A group left with no names is removed and reported `dropped`: `hook <event>/<matcher>: no <harness> tool matches`.
Any other regex (`mcp__fs__.*`) is kept and `approximated`: `regex tested against <harness> tool names`. With
`compile.enabled: false` nothing is mapped and each Codex-dialect hooks file gets `approximated: tool names not
mapped (compile is disabled)`; `apply_patch` then matches nothing in either harness.

### 6. Compile and versions

Skills and commands carry no dialect, so 0005's normalize rules apply unchanged (Codex skills are Agent Skills; Codex
commands are Claude Code commands), and other packages' bytes do not change. Part B lands after #137 and bumps
`COMPILER_VERSION` 8 → 9: `GOLDEN_PACKAGES` (`src/domain/compile/golden-fixture.ts`) gains a `dialect: codex` hooks
unit, so the guard covers the Codex matcher mapping. A lock entry from version 8 recompiles with the "compiler
version changed" line. Lock, state and config schemas do not change.

### 7. Reports

- `forge plugin validate` prints `layout: codex (.codex-plugin/plugin.json), read in place`, then `.mcp.json →
  .mcp.json (converted)` when present (from `REMAPS`), then the portability report and 0006's per-harness summary
  lines.
- `forge sync`'s plan and report show `(codex layout)` after the plugin's name.
- `validate --json` reports `layout: "codex"` and `manifestPath: ".codex-plugin/plugin.json"`.

### 8. Docs

`docs/plugins.md` "Native plugin sources": the §1 row replaces "not read yet (#138)"; the paragraph that says
`.codex-plugin/` is never delivered gains the codex rules of §2; the path mapping table gains a `codex` column (§3);
a short "From Codex" how-to (`plugins:` entry with `git` and `path:`, `validate`, the summary lines, OAuth sign-in on
first use); and these "Known differences" rows:

| Feature | Codex | Droid / Claude Code | What forge does |
|---|---|---|---|
| Apps (`.app.json`), `interface` | Native | None | `dropped` |
| Skills below another skill | Loaded as skills | Only `skills/<name>/SKILL.md` | Shipped as files of the parent, `approximated` |
| `agents/`, root `hooks.json` | Not loaded | Would load | Not delivered |
| MCP `oauth.client_id` | Codex's client | Own client | Not carried; sign in once per harness |
| MCP `env_vars`, timeouts, tool filters | Supported | Not in plugin MCP files | Not carried, named (tool filters warn) |
| MCP `cwd` | Joined to the plugin root | Plugin root (Claude Code); Droid not documented | `${CLAUDE_PLUGIN_ROOT}` form, `./` paths rewritten |
| Hook trust review | Required before plugin hooks run | Runs on install | Docs only: review `hooks/` before syncing |
| `apply_patch` matcher | File edits | `Edit\|Write` (Droid also `ApplyPatch`) | Mapped (compile on) |
| `PreModelRequest`, `PostModelRequest` | Supported | None | `dropped` |
| `mcp_tool` handler | Supported | Claude Code only | Kept for Claude Code (`approximated`), `dropped` for Droid |

## Rollout

Two PRs in v0.9.0 (milestone v0.9.0), each under ~1,500 changed lines; neither changes a schema. Part A lands after
#136 (it reuses the manifest-less naming, the synthesized version and the new `NoPluginManifest` text), part B after
#137 (compiler version 8). Diagram: [crucibledx/assets#38](https://github.com/crucibledx/assets/pull/38), linked
at its head commit until it merges, then at `main`.

- **Part A: read the layout.** §1–§4, §7, §8 except the hook rows, the interim hook drop (§3), the 0006 note, fixture
  `e2e/fixtures/plugins/native-codex/` (every §2 field and §3 path: nested skill, commands, `.app.json`,
  `agents/openai.yaml` and a frontmatter-less `agents/*.md`, root `hooks.json`, `hooks/hooks.json`, a script that
  references `$PLUGIN_ROOT`, `.mcp.json` with one server per §4 row). Rows AC-1–AC-6, AC-9 (layout lines), AC-11.
  Estimate 1,100–1,400 lines; if it passes ~1,500, §4 and AC-5/AC-6 move to their own PR.
- **Part B: hooks.** §5, §6's bump, the hook rows of §8, the `native-codex` load-check case. Rows AC-7, AC-8, AC-9
  (summary lines), AC-10, AC-12. Estimate 700–1,000 lines.

Release note: "Forge reads Codex plugins (`.codex-plugin/`) and delivers their skills, commands, MCP servers and
hooks to Droid and Claude Code; apps and display fields are reported dropped. Sign in to OAuth MCP servers once per
harness."

## Open questions

- Droid's working directory for plugin MCP servers is not documented. The `./` rewrite makes commands resolve either
  way; a server that opens relative files at runtime would depend on Droid honoring `cwd`. AC-12 records what Droid
  does.
- How Droid and Claude Code name a plugin's MCP server in `mcp_tool` hooks and `mcp__` matchers (Claude Code
  prefixes plugin servers in tool names). Reported `approximated` until probed; no corpus plugin uses either.
- Skills below another skill are shipped as files of the parent. Hoisting them to `skills/<name>/` would match Codex
  more closely but breaks their relative links; decide if a user asks.

## Acceptance contract

Written before implementation. The implementing agent may not edit this section.

| ID | Part | Behavior that must be true | Check (type) | How to run / evidence |
|----|---|----------------------------|--------------|-----------------------|
| AC-1 | A | Detection per §1: `.codex-plugin/plugin.json` alone → `codex` with that manifest; next to `plugin.json`, `.factory-plugin/plugin.json` or `.claude-plugin/plugin.json` the other manifest wins and the Codex one gives exactly one line, §1's text, with `.app.json`'s 0006 warning once; in the `codex` layout neither 0006 Codex warning appears and `.codex-plugin/**` is not delivered and gives no line; a `.codex-plugin/` without `plugin.json`, alone and next to `skills/`, fails with §1's exact `NoPluginManifest` text; `NATIVE_MESSAGES.codexLayout` is gone and no source string contains `not read yet (forge-cli#138)` | test | `native.ts` unit tests, one file list per case; source grep in the test |
| AC-2 | A | Manifest per §2, one manifest per row: valid `name` carried; invalid name fails with 0006's text; absent or empty `name` takes `plugins[].name` (validate: basename; an invalid basename fails with the name error); a present `name` differing from `plugins[].name` fails with the name-mismatch error; `" 1.2.0 "` locks and emits `1.2.0`, `"1.0"` fails with `NativeManifestVersion` showing `"1.0"`, absent gets 0006 part 3's synthesized version; the default component keys pass (`./skills/`, `./skills`, `["./skills/"]`, `./commands/`, `./.mcp.json`, `./hooks/hooks.json`) and `./hooks.json`, `./mcp.json`, other paths, inline `mcpServers` and non-empty inline `hooks` fail with `NativeComponentPaths`; `hooks: {}` and `[]` mean no hooks; `dependencies` fails with `NativeDependencies`; `apps`, `interface`, `agents`, `lspServers`, `outputStyles` and `codexSecurity` give `dropped` lines with §2's texts and `kind: 'manifest'`; metadata gives no line | test | manifest unit tests, expected results as data |
| AC-3 | A | Path mapping per §3 on `native-codex`: skills portable and byte-identical; a nested `SKILL.md` shipped inside its parent with the `approximated` line naming its path; a skill group without `SKILL.md` → `CodexSkillGroup` with §3's text; commands with no dialect; `.mcp.json` converted; `hooks/hooks.json` dialect `codex`, and in part A not delivered with the interim `dropped` line; with `hooks: {}` all of `hooks/` absent with §3's line; `.app.json`, root `hooks.json` and every other not-delivered path absent from both trees with one line each; `scripts/` and `assets/` shipped; a `forge/` directory fails as in 0003 | test | `buildPluginPackage` and emitter tests over `native-codex` and variants, expected components and lines as data |
| AC-4 | A | Nothing renamed: `contentHash` equals the skills-lock v2 hash of the directory; with `compile.enabled: false` both trees' skills and commands are byte-identical to the source; under defaults only compile-manifest edits differ; a cache-hit sync reproduces the locked `outputs`; the same holds from a `local` path and from a `git` source with `path:` | test + e2e | hash test against an independent hash; sandboxed sync e2e (local bare repo for `git`) run twice with the cache kept, file comparison |
| AC-5 | A | MCP conversion per §4, every table row on its own server, per harness: output keys, order (including a server with `cwd`, `headers` and `oauth`) and format; wrapped and plain server maps both read, and a plain map with a server named `mcpServers` next to another server read as plain; `streamable_http` and no-type servers typed; `cwd` `.`, `./`, `mcp`, `./mcp/` and `${PLUGIN_ROOT}/mcp` normalised with `./` values rewritten, absent `cwd` rewrites nothing; `/x`, `\x`, `C:\x`, `C:/x`, `\\host\x`, `.\mcp` and `./../x` fail with §4's text on every OS lane; `bearer_token_env_var` and `env_http_headers` become Claude Code headers and Droid warnings; `scopes` reach Claude Code's `oauth.scopes`; `client_id`, `env_vars`, timeouts and `required` give `approximated` lines, tool filters warning-level lines, `enabled: false` a `dropped` line and no server, unknown keys `dropped`, metadata nothing; `PLUGIN_ROOT`/`PLUGIN_DATA` braced and bare become `CLAUDE_` names and `$CLAUDE_PLUGIN_ROOT` is untouched; tests in the `security` suite | test | `codex.ts` unit tests, input and expected output per harness as data; `scripts/registry/suites.ts` |
| AC-6 | A | MCP validation: each §4 shape rule rejects its bad case with `<p>/mcpServers/<name>/<field>`; both `command` and `url` fail; converted servers fail `checkNativeMcp` (non-https remote url, user info, a `command`, an `args` value or a `cwd` escaping `${CLAUDE_PLUGIN_ROOT}`) naming `.mcp.json`; a literal credential header warns and a `${VAR}`-only one does not | test | validation tests in the `security` suite |
| AC-7 | B | Hook emit per §5 on `native-codex`, both trees: `PLUGIN_ROOT`/`PLUGIN_DATA` rewritten in `hooks/hooks.json` only, and a script referencing `$PLUGIN_ROOT` byte-identical with its `kind: 'file'` line; `Notification` and `PostToolUseFailure` groups removed from both with §5's line; `PreModelRequest` and `PostModelRequest` kept and reported `dropped` for both; `PermissionRequest`, `SubagentStart`, `PostCompact` and `Interrupt` reported `dropped` for Droid and delivered to Claude Code; `mcp_tool` kept for Claude Code with its line and removed for Droid; `prompt` and `agent` handlers removed from both; a group left without handlers removed; other bytes unchanged | test | emitter goldens for both trees; byte comparison outside the edits |
| AC-8 | B | Matchers per §5: each table row (`^Bash$` → `Bash`; `Edit` → `Edit\|Write` for Claude Code and `Edit\|Write\|ApplyPatch` for Droid; `apply_patch\|Bash` → `Edit\|Write\|Bash`; `spawn_agent` → `Agent`; `mcp__fs__read` kept with its line; `update_plan` alone → group removed with §5's text); a `PermissionRequest` `apply_patch` matcher mapped for Claude Code; a regex kept with its line; with compile disabled nothing mapped and the compile-disabled line; matched fields: `SessionStart` `startup\|resume` and `PreCompact` `manual` byte-identical with no line, `SubagentStop` `worker` `approximated` for both with §5's texts, `Interrupt` `user` `approximated` for Claude Code with the "Codex ignores this matcher" text, `*` no line | test | normalize and dialect unit tests, expected strings as data |
| AC-9 | A, B | Reports per §7: `validate` text and `--json` on `native-codex` show the layout line, `.mcp.json → .mcp.json (converted)` and (part B) the summary lines; the sync plan and the sync report show `(codex layout)` | cli snapshot | validate, sync plan and sync report snapshots with a sandbox HOME |
| AC-10 | B | Other packages: `cover-all`, `native-claude`, `native-droid` and `crucible-loop` goldens are byte-identical apart from the compiler version; `COMPILER_VERSION` is 9 and a lock written at 8 recompiles with the "compiler version changed" line; Claude Code's `HOOK_MATCH_FIELDS` lists `PostCompact` and `Interrupt`; the lock, state and config schemas are unchanged | test | existing golden suites; version golden; sync test with a downgraded lock; schema snapshot comparison |
| AC-11 | A, B | `docs/plugins.md` has §1's row in place of "not read yet (#138)", the `codex` path-mapping column, the "From Codex" how-to and §8's Known differences rows (hook rows with part B); 0006 carries the supersession note | doc | heading, row and note checks in the docs test |
| AC-12 | B | Load-check jobs with `LOAD_CHECK_FIXTURE=native-codex`: the Claude Code tree passes `claude plugin validate`, Claude Code lists the plugin enabled, and its installed `.mcp.json` and `hooks/hooks.json` equal the emitted ones; the Droid job passes 0004's existing Droid checks in the mode it runs in. Evidence only, not pass/fail: the log names the mode and the working directory Droid gives the fixture's stdio server when it can start one | e2e | load-check matrix case; job log |
## Sources

- `openai/codex` at `cba116c` (rust-v0.178.0): `core-plugins/src/loader.rs`, `manifest.rs`, `store.rs`,
  `plugin-materialization/src/command_migration*.rs` (manifest discovery, legacy fields, recursive skill discovery,
  command migration). `openai/plugins` at `b81fd9e` (corpus counts, 2026-12-17).
- Codex plugins: https://developers.openai.com/plugins/build/plugins; Codex hooks (events, matchers, tool aliases,
  `mcp_tool`, `PLUGIN_ROOT`, trust review): https://developers.openai.com/codex/hooks (accessed 2026-12-17).
- Claude Code hooks (events, `mcp_tool`): https://code.claude.com/docs/en/hooks.md; MCP (plugin server working
  directory, `oauth`): https://code.claude.com/docs/en/mcp.md (accessed 2026-12-17).
