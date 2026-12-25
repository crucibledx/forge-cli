---
id: "0009"
title: "Codex loose-resource sync"
status: approved
scope: project
target_repos: [forge-cli]
assets: needed
size: mission
idea_issue: "crucibledx/forge-cli#201"
created: 2026-12-25
---

# 0009: Codex loose-resource sync

Builds on [0008](0008-codex-delivery-target.md) (the `codex` harness, `$CODEX_HOME`) and on the keyed ownership and
state v3 of [0003](0003-plugin-packages-and-delivery.md) §6. Since v0.10.0 forge delivers only plugins to Codex, and
only at user scope. This spec delivers the loose resources too: skills to `.agents/skills/`, agents to
`.codex/agents/`, and rules to one forge block in `AGENTS.md`, at project and user scope. It amends 0008 §1 (Codex gets
target mappings) and its rule that forge never writes under `$CODEX_HOME`, and the safety contract's BR-14; both carry
a note. MCP servers (`mcp_servers` in `config.toml`) move to a follow-up spec that defines a loose `mcp/` source for
Claude Code, Droid and Codex together. Ships in v0.12.0 as four PRs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/crucibledx/assets/raw/9461a238b94ac498f2a8c93514122e04bec24c63/forge/diagrams/dark/forge-codex-loose-resources.svg">
  <img alt="Codex loose resources: forge copies skills to .agents/skills, turns agents into .codex/agents TOML files, and writes rules as one forge block in AGENTS.md when agents_md is true, at project and user scope; Codex loads each, the project agent layer only in trusted projects; forge records ownership in state v3 and never sets Codex trust" src="https://github.com/crucibledx/assets/raw/9461a238b94ac498f2a8c93514122e04bec24c63/forge/diagrams/light/forge-codex-loose-resources.svg">
</picture>

## Problem

A team that syncs skills, rules and agents to Claude Code and Droid with forge gets nothing in Codex from the same
source: `forge sync` reports `skills/`, `rules/` and `agents/` as not delivered for Codex. Codex users copy skills into
`.agents/skills/`, paste rules into `AGENTS.md` and write `.codex/agents/*.toml` by hand, and lose forge's drift
report, overwrite protection and cleanup.

Where Codex 0.179.0 reads each resource (openai/codex `rust-v0.179.0` and a sandbox probe, see Sources):

| Resource | Project | User | Notes |
|---|---|---|---|
| Skills | `.agents/skills/` in every directory from the working directory up to the repo root | `~/.agents/skills/` | Not trust-gated. Skipped: no frontmatter, unparseable frontmatter, `name` over 64 characters, no `description`. |
| Instructions | `AGENTS.md` per directory, repo root down to the working directory | `$CODEX_HOME/AGENTS.md` | Project files are skipped in a project marked untrusted; `AGENTS.override.md` wins in its directory; the project chain is capped at 32 KiB by default (`project_doc_max_bytes`). |
| Custom agents | `.codex/agents/**/*.toml` | `$CODEX_HOME/agents/**/*.toml` | Project layer only in trusted projects. `name`, `description`, `developer_instructions` required; any Codex config key allowed. |

## Complete, don't compete

- Codex owns discovery, project trust and its config; forge writes only the files and the block it owns, in Codex's
  formats, and never sets trust or any Codex setting.
- Two open-source tools already generate Codex files from one source: rulesync (`dyoshikawa/rulesync`) and Ruler
  (`intellectronica/ruler`, which writes whole files such as `AGENTS.md` with optional `.bak` backups and reverts
  from them; its revert does not cover subagents). Forge differs in what it owns and records: one marked block, never a
  whole shared file; hash-based drift that refuses to overwrite without `--force`; uninstall from recorded state; and
  plugins plus loose resources from one config and one report.
- No harness vendor syncs one source into Codex, Claude Code and Droid; Codex's own installers (`$skill-installer`,
  plugins) cover only Codex.

## Goals

- With `codex` enabled, canonical `skills/` and `agents/` reach Codex at project and user scope; `rules/` reach it at
  each scope whose config opts in. Pre-structured `.agents/skills/` and `.codex/agents/` sources are copied
  unchanged.
- Forge owns its files and one marked block per `AGENTS.md`: every other byte of that file stays as it was, and a user
  edit to the block is drift, never silently overwritten.
- `--dry-run`, `forge status`, `forge health`, `forge uninstall`, `--force` and `backup` cover the new targets as they
  cover files and JSON keys today; every loss is reported.

## Non-goals

- MCP servers for Codex, and a loose `mcp/` source for any harness: the follow-up spec (open question 6).
- Workflows for Codex: Codex has no loose command folder; `workflows/` stays "not delivered" for Codex.
- Setting project trust, `project_doc_max_bytes`, `[agents]` or any other Codex setting; writing `AGENTS.override.md`;
  the deprecated `$CODEX_HOME/skills/`; path-scoped rules as nested `AGENTS.md` files; a Codex compile target.
- Copying a source's `.codex/config.toml`, `.codex/skills/` or any `.codex/` file other than `.codex/agents/**`.

## Design

### 1. Harness, destinations and ownership

`src/domain/harnesses/codex/index.ts` gains (types in `src/domain/harnesses/types.ts`):

```ts
targetMappings: [
  {sourceGlob: 'skills/**', destination: {project: '.agents/skills/', global: '.agents/skills/'}},
  {sourceGlob: 'agents/**', destination: {project: '.codex/agents/', global: '$CODEX_HOME/agents/'},
   transforms: [{transformer: 'codex-agent-toml', params: {}}]},
],
blocks: [{sourceGlob: 'rules/**', destination: {project: 'AGENTS.md', global: '$CODEX_HOME/AGENTS.md'},
  block: 'rules', optIn: 'agents_md'}],

interface TargetBlock {
  sourceGlob: string
  destination: TargetDestination // a file, not a folder
  block: string                   // marker name, [a-z0-9-]+
  optIn?: 'agents_md'             // the harness-entry key that enables the block at that config's scope
}
```

- **Blocks.** `HarnessDefinition.blocks?: TargetBlock[]` is new and documented in `docs/how-to-add-harness.md`.
- **Per-run definitions.** The application layer calls `resolveCodexHome` (`src/infrastructure/plugins/codex-state.ts`)
  once per run, resolves symlinks (on Windows also stripping `\\?\`, compared case-insensitively, as 0008 §6), and
  passes its home-relative form to a pure domain function `withDestinationVars(harnesses, {CODEX_HOME})`, which
  returns definitions with `$CODEX_HOME` replaced. The registry is never mutated. `resolveTargets`,
  `resolveHarnessByPath`, `resolveHarnessBySettingsPath`, the new `resolveHarnessByBlockPath`, `getHarnessDirMap`,
  `findUnmatched` and `findUndelivered` take these definitions as an optional `harnesses` argument (default: the
  registry). Tracked paths stay home-relative.
- **Unusable `$CODEX_HOME`.** Missing, outside the real home, equal to it, or inside another harness's destination
  folder (such as `~/.factory`): nothing under any `$CODEX_HOME` destination is written or deleted, earlier deliveries
  there are retained (BR-02, BR-03), and the plan prints `Codex: $CODEX_HOME (<path>) is <missing: create it or run
  codex once|outside your home directory|your home directory|inside <harness>'s folder>; agents and rules are not
  delivered`, after 0008 §6's activation line when both apply. Skills still go to `~/.agents/skills/`.
- **Moved `$CODEX_HOME`.** The earlier home is the folder of a tracked `block.rules` entry whose path is not the current
  `$CODEX_HOME/AGENTS.md`, else `codexHome` in 0008's `codex-activation.json`. When one is found, the plan adds `Codex:
  CODEX_HOME changed; forge keeps what it delivered under ~/<old> (<n> tracked items); delete them by hand`; the items
  are retained either way with the existing ownership warning.
- **Symlinks.** Before planning, forge checks each Codex path it would write through: project `.agents`,
  `.agents/skills`, `.codex`, `.codex/agents` and `AGENTS.md`; `~/.agents`, `~/.agents/skills`, and the resolved
  `$CODEX_HOME/agents` and `$CODEX_HOME/AGENTS.md`, with `lstat` only (`findLinkedPaths` in `src/infrastructure/fs/`).
  A symlink or junction drops that resource's targets before confinement sees them, with `Codex: <path> is a symlink;
  forge does not write through it; <skills|agents|rules> are not delivered` (an `AGENTS.md` linked to `CLAUDE.md` is
  common). Other harnesses in the run and the other Codex resources are unaffected.
- **Tracked entries behind a link.** A link can appear after a sync delivered there. A pure
  `splitLinkedEntries(state, links)` (`src/domain/sync/`) takes every state entry whose path is a linked path or lies
  under one (files under a linked folder, the `block.rules` entry of a linked `AGENTS.md`) out of the run before any
  read: sync's pass over tracked paths that are no longer desired (`sync/handler.ts`), keyed planning, keyed cleanup,
  status, health and uninstall never read, write or delete them. Sync carries them into the new state unchanged and
  prints `Codex: forge keeps <n> tracked items behind <path> as they are until it is a real folder (file) again`; the
  run does not fail. Status and health list each as `<path>: not checked; <link> is a symlink`. Once the link is a real
  folder or file again, the next sync plans those entries as usual (missing files are recreated, the block is
  restored). `forge uninstall` does not refuse for them: it leaves them in place, drops them from state and prints
  `Codex: <path> is a symlink; forge leaves <n> tracked items behind it and no longer tracks them: <paths>`. Any other
  tracked path through a symlink still refuses as today (BR-07).
- **Owner resolution.** `resolveHarnessByBlockPath(path, harnesses)` (`src/domain/harnesses/registry.ts`) returns the
  harness whose scope-resolved `blocks` destination equals the path. It replaces `resolveHarnessBySettingsPath` for
  `.md` keyed entries in `sync/handler.ts` keyed planning, `shared/keyed.cleanup.ts` and uninstall, so a root
  `AGENTS.md` has the owner `codex`.
- **Pre-structured sources.** `getHarnessDirMap` (`src/domain/sync/layout.ts`) and `findUnmatched`
  (`src/domain/sync/unmatched.ts`) match a destination's folder as a path prefix instead of its first segment, so
  `.agents/skills/**` and `.codex/agents/**` are Codex's and `.agents/plugins/**` is not. Those two pass through byte
  for byte; other `.codex/**` files are listed as unmatched and never copied; other `.agents/**` files (such as a Codex
  plugin marketplace) are ignored silently and do not change the layout classification. With Codex disabled, both
  folders behave like any disabled harness's folder today.
- **Detection.** Project detection adds `.codex/`; `forge init` in a project preselects Codex when it exists and no
  longer prints 0008's `Codex plugins are delivered from ~/.crucible/forge.config.yaml` (0008 §1's plugin plan lines are
  unchanged).
- **Rules opt-in.** `AGENTS.md` is a personal or shared file, so rules reach it only when the `codex` entry of that
  scope's config (project, or `~/.crucible/forge.config.yaml`) sets `agents_md: true`. `HARNESS_KEYS_READ` and the
  schema (`src/infrastructure/config/schema.ts`), `HarnessConfig` and the config writer used by `forge init` and
  `forge config` learn the key; on another entry it is the config error `agents_md is set on the <id> harness entry,
  but it is valid only on the codex entry`. `findUndelivered` gets the scope and the opt-in: without it, Codex's
  generic `rules/` line becomes `rules/: not delivered to Codex; set agents_md: true on the codex harness to write them
  to <AGENTS.md|$CODEX_HOME/AGENTS.md>`; turning it off prints `rules/: agents_md is off; forge removes its block from
  <file>` (open question 2).
- **Trust note.** A project plan with a `.codex/agents/` target prints `Codex: loads .codex/agents/ only in trusted
  projects; start codex in this folder and accept the trust prompt` when `$CODEX_HOME/config.toml`, read with 0008
  §6's reader and never written, has no `trust_level = "trusted"` entry for the project's canonical path.
- **First sync after upgrading.** When a plan has Codex loose writes and no tracked path of that scope resolves to the
  owner `codex`, it prints once: `Codex: forge now also delivers <skills|agents|rules, as planned> to Codex (v0.12.0);
  see docs/codex.md`. It is in the dry-run output and the report, and a scheduled sync writes it to the scheduler log
  (open question 5).

### 2. Skills

Copied byte for byte like every harness's skills. Codex's skip rules (`codex-rs/skills/src/parser.rs`) are mirrored as
`warning` lines and the skill is still copied: `skill <dir>: Codex skips it: <no frontmatter|frontmatter is not valid
YAML|name is over 64 characters|no description>; fix its SKILL.md`. Droid keeps one of two same-named skills and marks
the other Overridden (Sources); Cursor and GitHub Copilot also read `.agents/skills/` and `~/.agents/skills/` and
document no such rule. When either is enabled at the same scope the plan prints once: `Codex: <names> also read
<.agents/skills/|~/.agents/skills/>; skills forge delivers to them are listed twice there` (open question 3).

### 3. Agents

Transform `codex-agent-toml` (`src/domain/transforms/`) turns a Markdown agent into `<basename>.toml`, keeping
subfolders. It is the first `FileTransformer = (context, params) => FileTransformResult`, with `FileTransformResult =
{file: TransformContext | null; lines: ReportLine[]}` (new in `src/domain/transforms/types.ts`); existing
`Transformer`s are unchanged, and `applyTransforms` stops at a `null` file (not delivered). A new
`resolveTargetsWithLines` returns `{targets, lines}`; `resolveTargets` stays as its wrapper, so other callers are
unchanged. Sync planning (`sync/handler.ts`) calls the new function and renders the lines in the Codex group of the plan
and report, like 0008's conversion lines.

| Source | Codex output | Report line |
|---|---|---|
| frontmatter `name`, else the file basename | `name` | `default`, `worker` or `explorer`: `warning`: `agent <name> replaces Codex's built-in <name> agent` |
| `description` (non-blank) | `description` | missing or blank: not delivered, `agent <file>: Codex needs a description; add one to its frontmatter` |
| body after the frontmatter | `developer_instructions` | blank: not delivered, `agent <file>: Codex needs instructions (the body is empty)` |
| `tools` or `disallowedTools` present | not delivered | `agent <name>: Codex agents cannot restrict tools (they inherit the parent's sandbox); not delivered so its tools are never widened. Add a .codex/agents/<name>.toml to the source to deliver it` (open question 4) |
| `model` | not written | `approximated`: `agent <name>: model <v> not carried (model names differ between harnesses); Codex uses its [agents] default or the parent session's model` |
| any other key | not written | `dropped`: `agent <name>: <key> not carried` |

Claude Code and Droid agents often set `tools`, so many agents are expected to take the "not delivered" row until open
question 4 is answered. Output: `name` and `description` as TOML basic strings, then `developer_instructions` as a
multi-line literal string (`'''`); a body that contains `'''`, ends in `'`, or holds a control character other than
tab, LF or CR falls back to a multi-line basic string with escapes. LF line endings, final newline; `Bun.TOML.parse`
returns exactly the three values. A post-pass `checkCodexAgentNames` warns when two delivered agents of one scope share
a `name`, across subfolders and pre-structured files: `agent name <n> is used by <a> and <b>; Codex loads one`.
Pre-structured `.codex/agents/*.toml` pass through; one that does not parse or lacks a required key gets a `warning`
naming it and is still copied. An agent delivered earlier that becomes not delivered leaves the plan like any dropped
target (deleted, or kept under `keep_local`), next to its line.

### 4. Rules: the forge block in `AGENTS.md`

Rules have no Codex folder, so forge owns one block in `$CODEX_HOME/AGENTS.md` (user scope) and in the project root's
`AGENTS.md` (project scope), at each scope that sets `agents_md: true`. Pure parse, locate, render and content assembly
live in `src/domain/sync/markdown-block.ts`; `src/infrastructure/config/markdown-block-engine.ts` adapts it to §5's
`KeyedEngine`.

```markdown
<!-- forge:begin rules: generated from rules/ by forge; edit the source, not this block -->
<!-- rules/code-style.md -->
<rule body>

<!-- rules/api/http.md -->
Applies to files matching: `src/api/**`
<rule body>
<!-- forge:end rules -->
```

- **Content.** Rules in source order, then path order within a source; frontmatter removed. Assembly runs
  `resolveSourceConflicts` (`src/domain/sync/merge.ts`) keyed on the source-relative rule path, so the same rule in two
  sources follows the source conflict strategy. A rule with `paths` or `globs` gets the `Applies to files matching:`
  line and `approximated`: `rule <file>: Codex has no path scoping; the scope is written as text`. A rule containing
  `<!-- forge:begin` or `<!-- forge:end` stops the sync: `rule <file> contains a forge block marker`.
- **Placement.** Line ending: the file's first one, else LF; a UTF-8 BOM is kept. A missing or zero-byte file, or one
  holding only a BOM, becomes the (BOM and) block plus one line ending. An existing block has only the bytes from its
  begin marker to its end marker replaced. Otherwise forge appends a line ending, the block and a line ending, so a
  file ending in a line ending gets one blank line before the block, and one without gets none.
- **Separator provenance.** The bytes around the markers belong to forge only if forge inserted them, so the entry
  records it as `blockSeparators: {before: 'none' | 'blank-line' | 'terminator', after: boolean}`. `before` is
  `blank-line` for an append to a file that ended in a line ending (forge's line ending made the empty line),
  `terminator` for an append to one that did not (forge's line ending ended the user's last line), and `none` for a
  created, zero-byte or BOM-only file and for an adopted block (below); `after` is true except for an adopted block.
  Replacing a block in place keeps the recorded value; a restore (markers gone) records the append it performs.
- **Removal.** Forge deletes the bytes from its begin marker to its end marker, then the one line ending right after
  the end marker if `after` is true and it is there, then the one line ending right before the begin marker only when:
  `before` is `blank-line` and that line ending is preceded by another line ending or the start of the file (the
  empty line is still there), or `before` is `terminator` and nothing follows the removed block (the user's line is
  last again). So remove after add restores the original bytes for both appends (`before\n` and `before`); when the
  user deletes the blank line, `before\n<block>\n` with `blank-line` becomes `before\n`, while the same bytes with
  `terminator` become `before`. An adopted block leaves every byte outside its markers (`before\n<block>\nafter\n`
  becomes `before\n\nafter\n`), and a user edit next to the block never joins two lines. Whether a file left zero
  bytes, or only a BOM, is deleted is decided from the stored entry's `preexisting` flag, which §5's engine receives:
  without it the file is deleted through a new `KEYED_DELETE` mutation (`src/domain/sync/types.ts`), which the
  transaction backs up and restores like any write; with it the file is kept.
- **Ownership.** The keyed entry has one owned key, `block.rules` (0003's key format; `isOwnedKey` accepts it), whose
  hash is `hashOwnedValue` of the text from the start of the begin marker to the end of the end marker, LF-normalized.
  `keyedStateEntry` gains an optional `placement: {preexisting, blockSeparators}` argument and writes both onto the
  entry. `preexisting` is set when the first merge sees an existing file, zero bytes included, and for an adopted
  block; both carry forward on every later merge. `sourceName` is the first source in config order that contributes a
  rule; `forge source remove` leaves the entry to the next sync, which rebuilds the block without that source's rules.
- **Broken markers.** More than one begin marker, an end before its begin, or a missing marker stops the sync with
  `<file>: forge block markers are broken (<detail>); fix or remove them`, and nothing is written.
- **Drift and force.** Block text that differs from the recorded hash is drift: the sync stops, `--force` overwrites
  and lists the override, `backup: true` keeps a `.bak` of the file. A block not in state is adopted when it equals
  forge's block (0003 §6's equal-value rule) and is drift otherwise. A tracked block whose markers are both gone is
  added again and reported as restored, as the JSON engine does for a missing key.
- **Lifecycle.** While Codex is enabled, the block file of each opted-in scope is always planned, with an empty block
  when no rules are left, which removes it; turning `agents_md` off plans the same removal. `forge uninstall` removes an
  unchanged block and keeps an edited one with a warning, releasing ownership (`planOwnedKeyRemoval`'s keep policy).
  With Codex disabled the block is retained with the BR-02 warning.
- **Warnings.** At project scope, a block that ends past byte 32,768 of the root `AGENTS.md` (the first file of
  Codex's project chain; `$CODEX_HOME/AGENTS.md` is outside that budget): `AGENTS.md: the forge block ends at byte <n>;
  Codex reads at most 32 KiB of project instructions by default (project_doc_max_bytes), so rules past that point are
  not loaded`. A non-empty `AGENTS.override.md` beside it: `Codex reads AGENTS.override.md instead of <file>; forge
  rules are not loaded there`. At project scope, when Cursor or GitHub Copilot is enabled: `<names> load each rule
  twice: from <their rules folders> and from AGENTS.md`; when Droid is enabled, Droid's group reports `rules/: loaded by
  Droid from the forge block in AGENTS.md` instead of "not delivered".

### 5. Keyed engines, status and uninstall

- **Engine dispatch.** `KeyedEngine` in `src/infrastructure/config/keyed-engine.ts`: `merge({text, owned, placement,
  desired, drift}) => {content: string | null; deleteFile: boolean; owned; placement; changed; drifted}` and
  `read(text, owned) => {key, state: 'equal'|'modified'|'missing'}[]`. `placement` is the stored entry's
  `{preexisting, blockSeparators}`, `undefined` for an untracked file; the result's `placement` is what the new entry
  records, and every caller passes it to `keyedStateEntry`. The block engine sets `deleteFile` only when the removal
  leaves zero bytes or only a BOM and the input `placement` has no `preexisting`, so a forge-created and a preexisting
  file with the same text get opposite results. It is picked by file extension: `.json` and `.jsonc` wrap today's
  `keyed-merge.ts` (ignore `placement`, return `undefined`, never `deleteFile`), `.md` uses the block engine. The call
  sites that switch, each passing the stored entry's placement: `sync/handler.ts` keyed planning,
  `shared/keyed.cleanup.ts` (keyed cleanup and uninstall's `planOwnedKeyRemoval`), and status and health.
  `sync/key-restore.ts` and `shared/plugin-status.ts` only touch plugin JSON keys and stay as they are. `KeyedFile`
  keeps its shape; a block is one value at its owned key.
- **Status and health.** `detectDrift` and `detectFullDrift` (`src/domain/sync/drift.ts`) use the domain block parser
  to report a `.md` keyed entry as a file-level row: `<file>: forge block modified` or `forge block missing`, with
  `forge sync --force restores it` or `forge sync restores it`. `forge health` counts these rows in its drift count.
- **Plan and report.** Files as today, then `<file>: forge block (create|update|remove|restore)`, then the §1–§4
  lines. `--dry-run` writes nothing (BR-05).
- **State** stays v3. The entry schema (`src/infrastructure/config/state.ts`) gains one optional, strict field,
  `blockSeparators: {before: 'none' | 'blank-line' | 'terminator'; after: boolean}`, accepted only beside a `block.*`
  owned key; `preexisting` is already allowed. Downgrading below v0.12.0 is unsupported, as for every state change.

### 6. Safety contract

BR-14 becomes "Change `$CODEX_HOME` through the `codex` CLI, except forge's loose targets: files it tracks under
`$CODEX_HOME/agents/`, its block in `$CODEX_HOME/AGENTS.md`, and the `.bak` copies `backup: true` makes of them" (open
question 1). New BR-15: "Own one marked block in a shared Markdown file, never the file"; counterexample "Regenerate
`AGENTS.md`, or touch text outside the markers". BR-02 is unchanged. Both rows go into `docs/safety-contract.md` and
`scripts/safety-ledger.ts`, checked by `check:contracts`; 0008-AC-15's `CODEX_HOME` invariant is amended by AC-26.

### 7. Docs

README's harness table: the Codex row lists `.agents/skills/`, `.codex/agents/` and a block in `AGENTS.md`.
`docs/forge.config.yaml` documents `agents_md`; the Droid harness comment says rules can reach Droid through the block.
`docs/plugins.md` "Enable Codex" links a new `docs/codex.md` with the headings `## What forge delivers`, `## Rules in
AGENTS.md`, `## Trust` (with the `[projects."<path>"] trust_level` entry Codex writes), `## Upgrading from v0.11` and
`## Other tools that read these files`. `docs/how-to-add-harness.md` documents `blocks`; `docs/safety-contract.md`
carries §6. 0008 gets a note under its header pointing here.

### 8. Load check

The `codex-target` load-check job (Linux, macOS, Windows; no new CI row) gains a loose step over a new fixture
`e2e/fixtures/loose/codex/` (one skill, one rule with `paths`, one agent). The sandbox project is `git init`'d (Codex's
default project root marker) and its config and the user config set `agents_md: true`. The step syncs at project and
user scope, then runs the pinned `codex debug prompt-input` from the project root and checks that it lists the skill
from `.agents/skills/` at both scopes and contains both forge blocks. It then runs `forge uninstall` at both scopes and
checks the skill and blocks are gone and both `AGENTS.md` files are byte-identical to their pre-sync content. Codex has
no command that lists custom agents without a model call, so agents are covered by §3's tests against Codex's rules.

## Rollout

Milestone v0.12.0, four PRs under ~1,500 changed lines each, each green on its own. Diagram: crucibledx/assets
companion PR, linked at its head commit until it merges, then at `main`. No compiler version change; plugins are
unaffected. #201 stays open for `mcp_servers` until the follow-up spec lands.

- **A1: destinations and skills.** §1 except the agents mapping, trust note and opt-in; §2. Rows AC-1–AC-9.
- **A2: agents.** The agents mapping, §3, the trust note, the agents symlink check. Rows AC-10–AC-15.
- **B: the `AGENTS.md` block.** §1's opt-in, §4, §5, §6. Rows AC-16–AC-27.
- **C: load check and docs.** §7, §8. Rows AC-28–AC-30.

Release note: "With `codex` enabled, `forge sync` also delivers skills to `.agents/skills/`, agents to
`.codex/agents/`, and, with `agents_md: true` on the codex harness, rules to a forge block in `AGENTS.md` or
`$CODEX_HOME/AGENTS.md`. If you enabled Codex for plugins, your next sync, scheduled ones included, starts writing
skills and agents; run `forge sync --dry-run` first. Codex loads `.codex/agents/` only in trusted projects."

## Open questions

1. BR-14: may forge write its own agent files and block under `$CODEX_HOME` (this spec), or should user scope get only
   skills (`~/.agents/skills/` is outside `$CODEX_HOME`)?
2. Rules reach `AGENTS.md` only with `agents_md: true`, at either scope (this spec). Should user scope default to on?
   And should the block later become a harness-neutral `AGENTS.md` target that Droid can enable on its own?
3. `.agents/skills/` is also read by Cursor and GitHub Copilot: keep it with the note (this spec), or use the
   trust-gated `.codex/skills/` when one of them is enabled?
4. An agent that restricts its tools is not delivered (this spec), and that is most Claude Code and Droid agents.
   Should a config key allow delivering them with their tools widened and a warning?
5. Existing Codex users get skills and agents on their next sync, scheduled or not, with a one-time note (this spec).
   Should that need an explicit opt-in, or should scheduled syncs hold new Codex targets until a foreground sync?
6. `mcp_servers` from #201 moves to a follow-up spec with a loose `mcp/` source for Claude Code (`.mcp.json`), Droid
   (`~/.factory/mcp.json`) and Codex (`config.toml`, a comment-preserving TOML table edit). Agreed?

## Acceptance contract

Written before implementation. The implementing agent may not edit this section. "Fixture" is
`e2e/fixtures/loose/codex/`; "sandbox" is the test launcher's disposable home with `CODEX_HOME` inside it.

| ID | PR | Behavior that must be true | Check (type) | How to run / evidence |
|---|---|---|---|---|
| AC-1 | A1 | With `codex` enabled, `skills/**` lands in `.agents/skills/` (project) and `~/.agents/skills/` (user), byte for byte, also when `CODEX_HOME` points elsewhere in the home; `skills/` is no longer "not delivered" for Codex | e2e | sync both scopes over the fixture; compare bytes and paths |
| AC-2 | A1 | Each of Codex's four skill skip rules gives its §2 warning and the skill is still copied; a valid skill gives none | test + cli snapshot | rule tests per case; dry-run snapshot |
| AC-3 | A1 | The §2 duplicate-listing line prints once at a scope where Cursor or Copilot is enabled with Codex, naming that scope's folder; not for Codex alone or Codex with Droid | cli snapshot | dry-run snapshots per combination and scope |
| AC-4 | A1 | `$CODEX_HOME` per §1: unset uses `~/.codex`; relative resolves against the working directory; a symlink to a folder inside home uses the real path, tracked home-relative; missing, outside home, equal to home, or inside another harness's folder prints its warning, writes and deletes nothing under it, retains earlier deliveries there, and still delivers skills; the registry is unchanged after a run | test + cli snapshot | `withDestinationVars` and resolution unit tests; dry-run and sync snapshots per case |
| AC-5 | A1 | `CODEX_HOME` changed between runs: entries under the old home are retained; §1's line names the old home when a `block.rules` entry or the activation record gives it, and only the ownership warnings print otherwise; the new home gets the delivery; no state entry is lost | e2e | sync, change `CODEX_HOME`, sync; with and without each source of the old home |
| AC-6 | A1 | A symlinked project `.agents` or `.agents/skills`, or `~/.agents` or `~/.agents/skills` (POSIX symlink, Windows junction), drops Codex skills with §1's line while every other harness in the run is delivered. Sync, then replace a delivered folder with a link: the next sync, `forge status` and `forge health` exit as without the link, read nothing through it (confined reader spy), keep its tracked entries in state byte for byte and print §1's lines; Codex agents and the other harnesses are still delivered; after the link becomes a real folder again the next sync recreates the skills; `forge uninstall` with the link in place succeeds, leaves the linked target's bytes unchanged and prints its line | e2e + test | symlink fixtures; sync-then-link cases at both scopes; `splitLinkedEntries` tests; Windows lane for the junction |
| AC-7 | A1 | Pre-structured `.agents/skills/**` and `.codex/agents/**` are copied unchanged; other `.codex/**` are listed as unmatched and never written; other `.agents/**` are ignored silently; layout classification and unmatched lists of the existing fixtures and of a 0007 Codex plugin source are unchanged | e2e + test | pre-structured fixture; `layout.ts` and `unmatched.ts` tests |
| AC-8 | A1 | `forge init` in a project with `.codex/` preselects Codex and prints no 0008 user-config line; `workflows/` stays "not delivered" for Codex | cli snapshot | init and dry-run snapshots |
| AC-9 | A1 | From a v0.11 state and config with `codex` enabled, the first sync at each scope with Codex loose writes prints §1's upgrade line once, listing only the planned kinds, in dry-run, the report and a scheduled run's log; the next sync does not; a plan with no Codex loose writes never prints it | e2e | v0.11 fixture; two syncs per scope; scheduler fake; all-skipped case |
| AC-10 | A2 | `agents/**` becomes `.codex/agents/<sub>/<basename>.toml` per §3's table; `Bun.TOML.parse` returns exactly `name`, `description`, `developer_instructions` for bodies with `'''`, `"""`, backslashes, CRLF, a control character, and a trailing `'` and `''` | test | transform unit tests, input and expected output as data |
| AC-11 | A2 | No description, an empty body, or `tools`/`disallowedTools` means not delivered with §3's line; `model`, other keys and built-in names give theirs; an agent delivered earlier that becomes not delivered is deleted (kept under `keep_local`) and reported | test + e2e | transform tests; e2e adding `tools` to a delivered agent |
| AC-12 | A2 | Two agents of one scope with one `name`, across subfolders and pre-structured files, give the §3 warning; a pre-structured `.toml` that does not parse or lacks a key warns and is still copied | test + cli snapshot | `checkCodexAgentNames` tests; dry-run snapshot |
| AC-13 | A2 | Agents land at `.codex/agents/` (project) and `$CODEX_HOME/agents/` (user); `agents/` is no longer "not delivered"; a second sync keeps them without an ownership warning; an agent removed from the source is deleted; `forge uninstall` at both scopes removes skills and agents | e2e | sync both scopes twice, remove a source agent, uninstall |
| AC-14 | A2 | The trust note prints once in a project plan with a `.codex/agents/` target when `config.toml` has no trusted entry for the project, not when it has one, never at user scope; `config.toml` bytes unchanged | cli snapshot | dry-run snapshots: untrusted, trusted, global |
| AC-15 | A2 | A symlinked project `.codex` or `.codex/agents`, or `$CODEX_HOME/agents`, drops Codex agents with §1's line; other harnesses are delivered; the sync-then-link cases of AC-6 hold for delivered agents | e2e | symlink fixtures; AC-6's sync-then-link cases for agents; Windows lane for the junction |
| AC-16 | B | With `agents_md: true`, rules become one block per §4 in `$CODEX_HOME/AGENTS.md` (user config) and the project root `AGENTS.md` (project config): source then path order, frontmatter removed, scoped rules with the `Applies to` line and `approximated`; `isOwnedKey('block.rules')` holds | test + e2e | domain `markdown-block.ts` golden tests; e2e both scopes |
| AC-17 | B | Create, update and remove per §4's placement and removal rules: for files with no final newline, one, two, zero bytes, a BOM, CRLF and mixed endings, text outside the block keeps its bytes and remove after add restores the original bytes exactly; the recorded `blockSeparators` match §4 for create, zero-byte, BOM-only, append after a line ending, append without one, and adopt; the user deletes the blank line before a block appended to `before\n`, giving `before\n<block>\n`, and removal yields `before\n`, while the same bytes from an untouched append to `before` yield `before` (two distinct byte-equality cases); removing an adopted block between user paragraphs (`before\n<block>\nafter\n`, LF and CRLF, and at the start and end of the file) deletes only the marker-to-marker bytes; after user text is added before or after an appended or created block, or the blank line before an appended block is deleted, removal joins no two lines and changes no user byte | test | byte-equality tests per input shape and per edit |
| AC-18 | B | Duplicate, misordered or missing markers, and a rule containing a marker, stop the sync with §4's error and write nothing | test + cli snapshot | one case each; exit code and snapshot |
| AC-19 | B | An edited block is drift: sync stops, `--force` overwrites and lists it, `backup: true` keeps `.bak`; a block not in state is adopted when equal (recorded `preexisting` with no separators, and the file's bytes outside the markers are unchanged by sync and by a later `forge uninstall`) and is drift otherwise; a block whose markers are gone is restored and reported; `forge status` and `forge health` show §5's rows | e2e | edit, equal and unequal unknown, deleted blocks; status and health output |
| AC-20 | B | With Codex enabled and no rules left or `agents_md` turned off, and on `forge uninstall` at both scopes, the block and its line endings are removed; a file without `preexisting` left empty is deleted through `KEYED_DELETE` and a preexisting one kept, also after several syncs; uninstall keeps an edited block with a warning and releases it; with Codex disabled the block is retained with the BR-02 warning. The block engine given identical `text`, `owned` and `desired` returns `deleteFile` true for a `placement` without `preexisting` and false with it; sync planning, keyed cleanup and uninstall pass the stored entry's placement; the state loader accepts `blockSeparators` only beside a `block.*` owned key | e2e + test | each trigger over created and preexisting files; engine tests with placement as the only difference; call-site tests; `keyedStateEntry` and state loader tests |
| AC-21 | B | The project-scope 32 KiB warning, the `AGENTS.override.md` and read-twice warnings and Droid's `rules/` line print per §4; a symlinked `AGENTS.md` drops rules with §1's line; the sync-then-link cases of AC-6 hold for a tracked block at both scopes, and the linked file and its target keep their bytes | cli snapshot + e2e | dry-run snapshots per case; AC-6's sync-then-link cases for `AGENTS.md` and `$CODEX_HOME/AGENTS.md` |
| AC-22 | B | `agents_md` is read (`HARNESS_KEYS_READ`), typed and written by `forge init`/`forge config` only on the `codex` entry of project and user configs; elsewhere §1's config error; without it §1's `rules/` line replaces the generic one; turning it off prints its line | test + cli snapshot | schema, loader and writer tests; dry-run snapshots |
| AC-23 | B | The block entry records the first contributing source; the same rule path in two sources follows `first-wins`, `last-wins` and `error`; after `forge source remove` the next sync drops that source's rules from the block | e2e + test | multi-source fixture |
| AC-24 | B | `KeyedEngine` dispatch: `.json` keyed behavior unchanged (existing keyed tests pass unmodified); `.md` entries use the block engine in sync planning, keyed cleanup, status and health | test | dispatch tests per call site; existing suites |
| AC-25 | B | `--dry-run` lists every block change and writes nothing; a failed transaction restores `AGENTS.md` bytes exactly, including after a `KEYED_DELETE` | e2e + test | byte snapshot before and after; failure injection at each write |
| AC-26 | B | Every forge run's diff under the sandbox `CODEX_HOME` equals the fake `codex` CLI's writes plus forge's tracked agent files, its block and their `.bak` copies, nothing else (amends 0008-AC-15) | e2e | snapshot diff in the 0008 activation tests and this spec's e2e tests, with and without `backup: true` |
| AC-27 | B | `docs/safety-contract.md` and `scripts/safety-ledger.ts` carry the amended BR-14 and BR-15; `check:contracts` passes, and fails when either row is removed | test | `bun run check:contracts`; its drift test |
| AC-28 | C | The `codex-target` load check's loose step passes on Linux, macOS and Windows with Codex 0.179.0 per §8 | e2e | CI rows of the job |
| AC-29 | C | Docs per §7: README Codex row, `docs/codex.md` with its five headings, `docs/forge.config.yaml` `agents_md`, `docs/how-to-add-harness.md` `blocks`, the Droid comment, and the notes in 0008 and the safety contract | doc | grep for each file and heading |
| AC-30 | A1–C | Claude Code, Droid and the other harnesses' sync output and targets are unchanged, apart from Droid's `rules/` line when a project block is written | e2e | existing golden and snapshot suites pass unchanged |
## Sources

- openai/codex `rust-v0.179.0`: `codex-rs/ext/skills/src/host_roots.rs` (skill roots: `~/.agents/skills`,
  `.agents/skills` from the working directory to the project root, project `.codex/skills`, deprecated
  `$CODEX_HOME/skills`), `codex-rs/skills/src/parser.rs` (frontmatter, 64-character `name`, `description` required),
  `codex-rs/agent-roles/src/loader.rs`, `discovery.rs`, `agent_role_config.rs` (`<config folder>/agents/**/*.toml` per
  layer; `name`, `description`, `developer_instructions`; other keys are Codex config), `codex-rs/core/src/agents_md.rs`
  (`AGENTS.override.md`; `project_doc_max_bytes` budgets the project chain only; no project files when untrusted).
- Codex docs (accessed 2026-12-25): https://developers.openai.com/codex/skills, /codex/subagents (built-in `default`,
  `worker`, `explorer`; a same-named custom agent replaces one), /codex/guides/agents-md, /codex/config-basic (project
  `.codex/` layers load only when trusted).
- Sandbox probe, 2026-12-25, macOS arm64: `@openai/codex@0.179.0` via `npm install -g --prefix`, `HOME` and
  `CODEX_HOME` in the sandbox, no login. `codex debug prompt-input` listed skills from `~/.agents/skills/` and the
  project's `.agents/skills/` (names only), a nested `.agents/skills/` only from inside that folder, and not a skill
  without `description`; it included `$CODEX_HOME/AGENTS.md` and the project `AGENTS.md` with HTML comment markers kept.
- Other readers of `.agents/skills/` and `AGENTS.md`: https://docs.factory.ai/cli/configuration/skills (Droid reads
  `.agents/skills/`; a same-named skill is Overridden), https://cursor.com/docs/context/skills,
  https://docs.github.com/en/copilot/concepts/customizations/agent-skills.
- Other tools: https://github.com/dyoshikawa/rulesync, https://github.com/intellectronica/ruler.
