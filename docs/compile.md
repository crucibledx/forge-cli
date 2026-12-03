# Compile

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/crucibledx/assets/raw/main/forge/diagrams/dark/forge-compiler-pipeline.svg">
  <img alt="Forge compile pipeline: validate, resolve, compile (one unit per harness and scope), emit, install" src="https://github.com/crucibledx/assets/raw/main/forge/diagrams/light/forge-compiler-pipeline.svg">
</picture>

`forge sync` compiles every plugin it delivers, one compile unit per (harness, scope), before emission
(spec [0005](../specs/0005-compile-and-guardian.md)). The unit is everything [0003](./plugins.md) delivers to that
harness in that scope, so one scope's plugins are always compiled together and never mixed with the other scope's.

This version ships the core (the compile unit, its config, lock v2, the manifest and the sync discipline) and three
passes, in order: **link** (dependency edges from frontmatter `requires`, `subagent_type` references and explicit
`/<name>` mentions), **normalize** and **dedupe** ([below](#normalize-and-dedupe)); profile, minify, budget and
guardian land in later issues. Every component the compile leaves alone is emitted byte-identical to v0.8, so a
plugin no pass touches installs exactly what v0.8 produced.

## Config

`compile:` lives in the config of the scope it compiles, like `plugins:`:

```yaml
compile:
  enabled: true # default; false keeps v0.8 output
  priority: [] # plugins that come first: dedupe keeps theirs; the budget pass (later issue) lists them first
  keep: [] # component ids always listed, even as duplicates
  defer: [] # component ids always deferred (later issue)
  profile: false # false | rank | prune | {mode, include, exclude} (later issue)
  guardian: {hook: auto, mcp: auto, min_score: 6} # or `guardian: off` (later issue)
  harnesses: # per-harness budget and cap overrides (later issue)
    droid: {skills: 9500, skill_description: 199}
```

The schema rejects unknown keys. This version acts on `enabled`, `priority` and `keep`; the rest are validated and
locked now so the later passes can read them without a config migration. `keep` entries are `Bun.Glob` patterns over
whole component ids.

## What sync writes

- **Lock v2** (`.crucible/forge.lock`, user scope `~/.crucible/forge/forge.lock`): `version: 2` plus, per compiled
  harness, `compile[<harness>] = {enabled, inputs: "sha256:…", compiler: <n>}`. `inputs` hashes the effective compile
  config and harness data, the compiler version and the unit's sorted `(name, contentHash)` pairs — never the
  project path, config order or time. A v0.8 lock (`version: 1`) upgrades on the next sync.
- **Manifests** (`.crucible/compile/<harness>.json`, user scope `~/.crucible/forge/compile/`): one canonical-JSON
  document per compiled harness, next to a `.gitignore` of `*`. Per component: id (`<plugin>/<kind>/<name>`), status,
  reasons, entry cost and diagnostics; plus `inputs` and the `variants[<harness>]` the compile produced. No
  timestamps, no per-machine values; the schema is [schemas/compile-manifest.v1.json](schemas/compile-manifest.v1.json).
  A harness no longer compiled has its manifest pruned, and `forge uninstall` removes the manifests with the rest of
  the project state.
- **Emitted versions**, when a compile changes a plugin's bytes for a harness (a pass edited or left out one of its
  components): the emitted `plugin.json` version, catalog entry and cache path gain `c.<hex>` (first 8 hex of the
  output hash, computed with the source version in place) as build identifiers (`1.2.3` → `1.2.3+c.<hex>`, Droid) or
  prerelease identifiers (`1.2.3` → `1.2.3-c.<hex>`, Claude Code, which keeps source build metadata). The lock
  records `emitted[<harness>]` per plugin; cache pruning keeps every source and emitted version the lock names.
  Variant lines keep the source `<name>@<version>`.

## Sync discipline

| Lock state                                     | Sync does                                                                                                                                                                  |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compile[h].compiler` newer than this forge's  | refuses before any write: "upgrade forge"                                                                                                                                  |
| lock `version` newer than 2                    | refuses before any write: "upgrade forge"                                                                                                                                  |
| no `compile[h]`, compile enabled (a v0.8 lock) | compiles, relocks, prints once: "forge 0.9 compiles plugins for `<harness>`: N listed, M deferred. Set `compile.enabled: false` to keep v0.8 output. See docs/compile.md." |
| compile disabled                               | writes `compile[h] = {enabled: false, compiler}`, relocks `outputs` to v0.8's bytes when they differ                                                                       |
| `inputs` unchanged, plugins reused             | installs the locked outputs verbatim                                                                                                                                       |
| `inputs` unchanged, cache miss                 | recompiles; the result must hash to the locked `outputs`, else aborts before any write naming the plugin, harness and manifest path                                        |
| `inputs` changed                               | recompiles, relocks, reports "recompiled for `<harness>`: `<which input changed>`"                                                                                         |

An older compiler never relocks a newer lock, so mixed-version teams cannot flip it. A harness that is enabled for
plugins but has no compile support yet gets one report line, "compile is not supported for `<harness>` yet", and
v0.8-identical output.

## Statuses and diagnostics

Every component of the unit lands in the manifest with a status: `listed`, `deferred`, `pruned` or `invalid`
(spec 0005 §1). Normalize marks an agent `invalid` and dedupe defers repeated skills; the later passes introduce
`pruned` and budget deferral. Diagnostics carry a severity and a code from the closed table in the manifest schema;
the link pass adds `link-unresolved` when a `requires` or `subagent_type` names nothing in the unit (a `/<name>`
mention that matches nothing is prose, not a reference).

## Normalize and dedupe

### Normalize

Normalize applies the harness's normalize table to skills and agents, so a component written for one harness loads
the way its author meant on the other.

| Harness     | Normalize does                                                                                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Droid       | A skill without `name` gets its directory name. A skill or agent without `description` gets its first non-empty body line, Claude Code's own fallback. An agent's Claude Code model alias becomes `inherit`; its Claude Code tool names map to Droid's. |
| Claude Code | A skill or agent without `description` gets a warning; nothing is edited.                                                                                                                                                                               |

The model aliases are `default`, `best`, `fable`, `sonnet`, `opus`, `haiku`, `sonnet[1m]`, `opus[1m]` and
`opusplan`; a full model id is left alone. Tool names map to the Droid tool with the same reach: `Write` → `Create`,
`MultiEdit` → `Edit`, `Bash` → `Execute`, `WebFetch` → `FetchUrl`, and Droid's own names (`Read`, `Grep`, `Glob`,
`LS`, `Edit`, `WebSearch`, `TodoWrite`, …) stay. A name with no Droid tool of the same reach, such as `Bash(git:*)`
or `NotebookEdit`, is dropped rather than widened, so an agent's tools only ever narrow. Delegation (`Agent`, or
`Task`) is dropped as well: a custom droid runs as a subagent, and Droid subagents cannot spawn subagents.
Claude Code MCP tool names (`mcp__<server>__<tool>`) are dropped too: Droid accepts registered MCP tool ids but does
not document their form, and an unknown id fails Droid's validation. An agent that needs an MCP tool on Droid can
ship a Droid copy in `ai.factory/`. A comma-separated `tools` string becomes a list, split only at commas outside
parentheses, so a scoped entry such as `Agent(worker, Read)` stays one entry and is dropped whole; a Droid tool category
(`read-only`, `edit`, `execute`, `web`, `mcp`) is left alone. An agent none of whose tools map is `invalid` and left out of its plugin with a `tools-unmapped`
error, because an empty list would allow every tool.

Components from the harness's own extension folder (`ai.factory/` for Droid) are already written for it, so their
model and tools are not mapped. Normalize fills only keys that are absent or blank, never edits a body, never adds
`model:`, and only touches the frontmatter keys it reports: every other byte of the file stays as it was. A file
whose frontmatter is not a plain YAML mapping (a parse error, an explicit `null`, a list, or an alias that refers
back into itself) is left alone with a `frontmatter-invalid` warning, because its keys cannot be read; so is a file
that is not valid UTF-8, or one whose edit would change any other byte or key.
Each edit is a warning in the manifest:

| Code                  | Meaning                                                             |
| --------------------- | ------------------------------------------------------------------- |
| `frontmatter-invalid` | the frontmatter is not a plain YAML mapping, so nothing was edited  |
| `name-added`          | a skill got its directory name as `name`                            |
| `description-added`   | a skill or agent got its first body line as `description`           |
| `description-missing` | no `description`, and none was added                                |
| `model-mapped`        | a Claude Code model alias became `inherit`                          |
| `tools-mapped`        | `tools` was mapped to Droid's names, naming any tool dropped        |
| `tools-unmapped`      | error: no tool maps, so the agent is `invalid`                      |
| `duplicate`           | dedupe: the component repeats another plugin's (below)              |
| `near-duplicate`      | dedupe: its description overlaps another plugin's component (below) |

### Dedupe

Two components are duplicates when they come from different plugins and have the same kind and identical normalized
content: every frontmatter key except `name`, the body, and every bundled file by hash. Skills that differ only in a
bundled file, or in a key such as `allowed-tools`, are not duplicates. The first in priority order stays: `keep`
matches, then plugins in `compile.priority` order, then components with more dependents in the unit, then plugin
name, then component name.

- A repeated **skill** is `deferred` with the reason "duplicate of `<id>`" and stays in its plugin with
  `disable-model-invocation: true`, so it leaves the model's listing but can still be invoked by name. A skill `keep`
  matches stays listed, with a warning, and so does one whose frontmatter cannot be edited.
- A repeated **Claude Code rule file** is emitted once. On Droid, rules travel in each plugin's own session hook, so
  a repeat is reported and kept.
- Repeated **agents and commands** are reported and still emitted: each plugin's namespace keeps them apart.
- **Near-duplicates**: when the descriptions of two same-kind skills, agents or commands from different plugins share
  at least half their words (word Jaccard ≥ 0.5, ignoring case, punctuation and common stopwords), the later one in
  priority order gets a `near-duplicate` warning. Nothing else changes.

Dedupe never renames anything.

## `forge compile`

```bash
forge compile [--harness <id>] [--scope project|user] [--json] [--check] [--strict-cap] [--explain <id>]
```

`forge compile` shows what `forge sync` would compile, and writes nothing. It plans from the current config exactly as
sync's planning does: local sources are read in place and new or changed git sources are fetched into temporary
storage, never into the project, the plugin cache, the lock or the manifests. Its first line is always
"Plan only; nothing written. Run `forge sync` to apply." `--scope` picks the config (default: the project, or the
user config with `--global`); `--harness` limits the report to one harness.

Per compiled harness the report prints:

- **components**: the count per status (`listed`, `deferred`, `pruned`, `invalid`);
- **each listing** (Droid: skills and droids; Claude Code: skills and commands, and subagents): forge's share in
  characters, costed the way the harness renders an entry (Droid skills `name + 3 + description`, droids
  `name + 25 + description`; Claude Code `plugin:name + 4 + description`, plus `when_to_use` for skills), and the
  budget, which stays off until the budget pass lands;
- **outside forge's plugins**: the foreign-listing estimate (below) and, where the harness has one, the measured cap;
- **diagnostics**, with severity, code and component id.

```text
Plan only; nothing written. Run `forge sync` to apply.
  droid (project scope):
    components: 1 listed, 0 deferred, 0 pruned, 0 invalid
    skills listing: forge 18 chars (1 entry), budget off
      outside forge's plugins: 26 chars (1 entry, read-only scan of the harness's own directories)
      total 44 of the measured cap of about 15,000 chars
```

### Foreign listing

Built-ins, loose skills and other plugins share each listing with forge's plugins. `forge compile` scans the harness's
own skill, droid, agent and command directories read-only (project scope: the project's `.factory/skills/`,
`.claude/skills/` and so on, plus the user's `~/.factory/skills/`, `~/.claude/skills/`; user scope: the user's only)
and prints their cost next to forge's share. The **measured cap** is how large a listing was measured to grow before
the harness drops entries: about 15,000 characters for Droid skills. Claude Code has no fixed cap (it ranks overflow
by usage and scales with the context window), so the report points at `/context` instead. Entries with
`disable-model-invocation: true` are not listed and cost nothing. Built-in skills and plugins installed outside forge
are not counted.

The scan only feeds the report: compiled output, the lock and the manifests are identical whatever the machine has in
those directories.

### `--json`

Prints the compile manifest document (the one sync writes to `.crucible/compile/<harness>.json`, validated by
[schemas/compile-manifest.v1.json](schemas/compile-manifest.v1.json)) on stdout, and everything else, the plan-only
line and errors included, on stderr. One document per run: when the plan compiles more than one harness, pass
`--harness`.

### `--check` in CI

`forge compile --check` exits 1 when the plan differs from the lock (a plugin not locked yet, changed or removed, or a
compile config change that would recompile a harness) or any component has an `error` diagnostic, and 0 otherwise. A
listing over its measured cap prints a warning; add `--strict-cap` to fail on it too. Run it in CI after committing
the lock. The lock is one file per scope, so the lock comparison covers every harness in the scope even with
`--harness`; the diagnostic and cap checks follow `--harness`.

```bash
forge compile --check
```

### `--explain <id>`

Prints one component's status in each compiled harness, the reason chain behind it, its diagnostics and the remedy
(for a deferred skill: add it to `compile.keep`). Component ids are `<plugin>/<kind>/<name>`, as in the manifest.

### Sync and health

`forge sync` ends its plugin report with one line per compiled harness: the listed and deferred counts, forge's
share of the skills listing (`/budget` once a budget applies) and the guardian state:

```text
droid: 1 listed, 0 deferred (18 chars), guardian off
```

`forge health` warns, for a scope whose lock records an enabled compile, when `forge` is not on `PATH` (or only as a
Windows `.cmd`/`.bat` shim that harness hooks cannot wrap), since the compile guardian runs `forge` from harness
hooks, and when an installed listing plus the foreign estimate exceeds its measured cap.
