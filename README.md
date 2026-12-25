<div align="center">

# Forge CLI

**One source of truth for every AI tool your team uses.**

[![CI](https://github.com/crucibledx/forge-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/crucibledx/forge-cli/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-0.11.0-%23e84d00)](https://github.com/crucibledx/forge-cli/releases)
[![npm](https://img.shields.io/npm/v/@crucibledx/forge-cli?color=%23cb3837)](https://www.npmjs.com/package/@crucibledx/forge-cli)
[![License: MIT](https://img.shields.io/badge/license-MIT-%23a0aec0)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/crucibledx/assets/raw/main/forge/demos/dark/01-set-and-forget.gif">
  <source media="(prefers-color-scheme: light)" srcset="https://github.com/crucibledx/assets/raw/main/forge/demos/light/01-set-and-forget.gif">
  <img alt="Forge CLI — set and forget" src="https://github.com/crucibledx/assets/raw/main/forge/demos/light/01-set-and-forget.gif" width="720">
</picture>

</div>

---

Your team uses Claude Code, Cursor, Windsurf, Copilot, and Cline. Maybe all of them. Maybe different ones per repo.

Someone writes a great deployment skill for Claude Code — it lives in `.claude/skills/deploy.md`. The Cursor team never sees it. Copilot has its own version, three weeks out of date.

**10 repos × 5 AI tools = 50 config files.** Copy-paste. Drift. Nobody knows what's current.

Forge fixes that. Write your AI skills, rules, and workflows once. Sync them everywhere — in the right format, in the right place.

## Install

**Homebrew** (macOS / Linux)

```bash
brew install crucibledx/tap/forge
```

**Scoop** (Windows)

```powershell
scoop bucket add crucibledx https://github.com/crucibledx/scoop-bucket
scoop install forge
```

**npm / bun** (requires the [Bun](https://bun.sh) runtime, 1.4.2 or later)

```bash
bun add -g @crucibledx/forge-cli
# or: npm install -g @crucibledx/forge-cli
```

**Shell script** (macOS / Linux — downloads standalone binary)

```bash
curl -fsSL https://raw.githubusercontent.com/crucibledx/forge-cli/main/scripts/install.sh | sh
```

**Manual download** — grab the binary for your platform from [Releases](https://github.com/crucibledx/forge-cli/releases), extract, and add to your `PATH`.

## Quick Start

```bash
forge init    # wizard detects your coding harnesses, configures a source
forge sync    # pulls files, transforms & places them for each tool
forge health  # dashboard: sync status, drift, source reachability
```

That's it. Commit `.crucible/forge.config.yaml` so the whole team stays in sync.

From a script or an agent, where there is no terminal to answer prompts:

```bash
forge init --yes --harness claude-code,droid --source git@github.com:org/ai-configs.git
forge sync
```

`--yes` answers every question no flag answers with its default: the detected harnesses when `--harness` is not given,
no source unless `--source` names a git URL or a local directory, no schedule, telemetry off, and no sync.
`forge uninstall --yes` removes forge without asking.

## How It Works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/crucibledx/assets/raw/main/platform/diagrams/dark/platform-flow.svg">
  <img alt="Platform Flow" src="https://github.com/crucibledx/assets/raw/main/platform/diagrams/light/platform-flow.svg">
</picture>

Define shared skills, rules, workflows and agents in a source repo:

```
my-source/
  skills/
    deploy.md
    testing.md
  rules/
    code-style.md
  workflows/
    review.md
  agents/
    reviewer.md
```

Forge auto-detects the layout and maps each file to every harness's native format:

| Harness                | Target paths                                                                | Auto-transform               |
| ---------------------- | --------------------------------------------------------------------------- | ---------------------------- |
| **Claude Code**        | `.claude/skills/`, `.claude/rules/`, `.claude/commands/`, `.claude/agents/` | —                            |
| **Cursor**             | `.cursor/rules/`                                                            | `.md` → `.mdc` + frontmatter |
| **Windsurf**           | `.windsurf/rules/`, `.windsurf/workflows/`                                  | frontmatter injection        |
| **GitHub Copilot**     | `.github/skills/`, `.github/instructions/`                                  | `.md` → `.instructions.md`   |
| **Cline**              | `.cline/skills/`, `.clinerules/`                                            | —                            |
| **Codex**              | plugins, user scope                                                         | —                            |
| **Droid**              | `.factory/skills/`, `.factory/commands/`, `.factory/droids/` (no rules)     | —                            |

Only active tools are synced. If your project doesn't use Windsurf, Forge won't touch `.windsurf/`. Adding a new harness is [one file](docs/how-to-add-harness.md).

## See It in Action

### Drift detection & easy updates

> Check status, spot drift, add a second source, sync — no YAML editing, no guessing.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/crucibledx/assets/raw/main/forge/demos/dark/02-easy-updates.gif">
  <source media="(prefers-color-scheme: light)" srcset="https://github.com/crucibledx/assets/raw/main/forge/demos/light/02-easy-updates.gif">
  <img alt="Forge CLI — easy updates" src="https://github.com/crucibledx/assets/raw/main/forge/demos/light/02-easy-updates.gif" width="720">
</picture>

### Power user: merge strategies & dry-run

> Fine-grained source control, include/exclude filters, conflict resolution, dry-run preview, health dashboard.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/crucibledx/assets/raw/main/forge/demos/dark/03-power-user.gif">
  <source media="(prefers-color-scheme: light)" srcset="https://github.com/crucibledx/assets/raw/main/forge/demos/light/03-power-user.gif">
  <img alt="Forge CLI — power user" src="https://github.com/crucibledx/assets/raw/main/forge/demos/light/03-power-user.gif" width="720">
</picture>

## Commands

| Command                   | Description                                                                       |
| ------------------------- | --------------------------------------------------------------------------------- |
| `forge init`              | Interactive wizard — detect tools, configure sources (`--yes` skips prompts)      |
| `forge sync`              | Fetch, transform, and place files for each harness                                |
| `forge sync --dry-run`    | Preview all changes without writing                                               |
| `forge sync --force`      | Overwrite edited forge-owned files and keys; allow duplicate plugins              |
| `forge status`            | Show drift between last sync and filesystem, and each plugin with its drift       |
| `forge health`            | SLI dashboard — sync frequency, drift, reachability, plugins                      |
| `forge config`            | Interactive config editor                                                         |
| `forge source list`       | List sources with sync counts                                                     |
| `forge source add`        | Add a source interactively                                                        |
| `forge source remove`     | Remove a source + optional cleanup                                                |
| `forge source edit`       | Edit source with pre-filled values                                                |
| `forge scheduler install` | Register OS-level auto-sync (launchd/crontab/schtasks)                            |
| `forge plugin add`        | Add a [plugin](docs/plugins.md) to the config, then lock and install it           |
| `forge plugin list`       | List locked plugins, their delivery and drift per harness, and the variants       |
| `forge plugin update`     | Relock plugins whose git ref moved upstream                                       |
| `forge plugin remove`     | Remove a plugin with its settings keys, files and cached versions                 |
| `forge plugin validate`   | Validate a [plugin package](docs/plugins.md); per-harness portability             |
| `forge compile`           | Show what sync would [compile](docs/compile.md), without writing                  |
| `forge telemetry`         | Show telemetry status and collected data; `forge telemetry reset` clears events   |
| `forge uninstall`         | Remove config, scheduler, and the files forge created (`--yes` skips asking)      |

Full reference → [crucibledx.dev/forge/commands](https://crucibledx.dev/forge/commands)

## Sources

### Git (recommended)

```yaml
sources:
  - name: org-standards
    type: git
    url: git@github.com:acme/ai-configs.git
    branch: main
    path: skills # optional: sync only a subfolder
    map: skills # with path: puts the subfolder's files back under skills/ so they map to each harness
    include: ['*.md'] # optional: glob filters
```

### Local directory

```yaml
sources:
  - name: team-rules
    type: local
    path: ../shared-ai-configs
```

### Source layouts

Forge auto-detects how your source is organized — no configuration needed:

- **Canonical** — `skills/`, `rules/`, `workflows/`, `agents/` folders, distributed and transformed per harness
- **Pre-structured** — contains `.claude/`, `.cursor/`, `.factory/` dirs, copied as-is
- **Hybrid** — mix of both, auto-detected by default

`forge sync` names any source file in a folder that no enabled harness has a location for, so nothing is dropped silently.

## Sync Engine

- **Multi-source** — collect every source outcome; any failed acquisition aborts the complete sync before protected writes
- **SHA-256 change detection** — no unnecessary writes
- **Conflict strategies** — source `first-wins`/`last-wins`/`error`; local `remote-wins`/`local-wins`/`error`
- **Backup** — a `.bak` copy before forge overwrites or deletes bytes it did not write (local edits, untracked files).
  The file's line says so, for example `(update, local edit replaced, backup: SKILL.md.bak)`, in the dry run too, and
  `forge uninstall` keeps these backups and names them
- **Dry-run** — preview everything before writing
- **Rollback** — handled failures compensate targets and metadata; incomplete recovery names untrusted paths instead of claiming success
- **Auto-sync** — OS-level scheduling: launchd (macOS), crontab (Linux), Task Scheduler (Windows)

### Safety and migration

Serialize sync invocations. Empty readable sources can clean tracked stale files with `keep_local:false`; disabled
harnesses and untracked files are retained. Different existing backups and portable case/Unicode/path collisions
block planning, including case-fold-equivalent spellings such as sigma/final sigma, without renaming stored paths.
State v2 preserves conservative `legacy-unknown` baselines; do not downgrade without preserving
edits and restoring a consistent target/config/state snapshot. Silent mode still emits incomplete-recovery emergencies.
This is not crash recovery or concurrent-writer safety, and ownership/xattrs/timestamps/alternate streams are not
preservation guarantees. Windows access preservation and durable descendant ownership still require native Windows
validation. See [the safety ledger, limits and recovery guide](docs/safety-contract.md).

Shared JSON/JSONC settings files get keyed merges. Forge edits only the keys it owns (state v3
`ownedKeys`), keeps comments, formatting and your keys, and blocks when you edited one of its keys; `forge sync --force`
overwrites them, lists each overridden key and, with `backup: true`, keeps a `.bak` of the file. An older forge refuses
v3 state instead of misreading it.

## Best With a Skills Platform

Forge pulls from any git repo. But for teams building shared AI resources at scale, pair it with the [Forge Skills Starter](https://github.com/crucibledx/forge-skills-starter) — a convention-over-configuration platform for designing, developing, testing, and delivering AI skills, rules, and
workflows.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/crucibledx/assets/raw/main/platform/diagrams/dark/platform-structure.svg">
  <img alt="Platform Structure" src="https://github.com/crucibledx/assets/raw/main/platform/diagrams/light/platform-structure.svg">
</picture>

## Part of Crucible

Forge is the distribution engine of the [Crucible](https://crucibledx.dev) platform — open-source tools that make coding harnesses work better.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/crucibledx/assets/raw/main/crucible/diagrams/dark/crucible-ecosystem.svg">
  <img alt="Crucible Ecosystem" src="https://github.com/crucibledx/assets/raw/main/crucible/diagrams/light/crucible-ecosystem.svg">
</picture>

## Development

```bash
bun install --frozen-lockfile # use exact Bun version from .bun-version
bun run dev -- <command>  # run locally
bun run test              # every test suite, in disposable home/temp dirs (never raw `bun test`)
bun run typecheck         # tsc --noEmit
bun run build             # compile to dist/
```

DDD architecture: `domain/` (pure logic) → `application/` (commands) → `infrastructure/` (I/O). Adding a new harness or source type = one file, zero changes to existing commands.

## License

[MIT](LICENSE)
