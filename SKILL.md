---
name: forge-cli
description: Install and manage harness plugins and shared skills with the forge CLI. Use when asked to add, update or remove a plugin for Claude Code, Droid or Codex, check a plugin package before installing it, or see what forge installed and whether it drifted.
---

# Forge: plugins for every harness

Forge delivers one plugin package to every enabled harness (Claude Code, Droid, Codex) and locks what it installed.
Run every command non-interactively: pass `--yes` to apply a change and `--json` to read the result.

## Scopes

- **Project** (default): the entry goes into `.crucible/forge.config.yaml` and the lock into `.crucible/forge.lock`,
  which is committed. Run commands from the project root.
- **User**: add `--global`. The entry goes into `~/.crucible/forge.config.yaml` and installs for every project.
  Codex plugins are user scope only.

## Workflow

1. Check the package: `forge plugin validate <path> --json`. Stop on `valid: false`; read `portability` for what each
   harness adapts or drops.
2. Preview the install: `forge plugin add <name> --source local:<path> --dry-run --json`, or for a repository
   `--source git:<url> [--path <dir in repo>] [--ref <branch, tag or full SHA>]`.
3. Apply it: the same command with `--yes --json`. Forge records the entry in the config, resolves and locks the
   plugin (a git source locks the commit SHA), writes the harness files and settings, and syncs the rest of the
   scope in the same transaction. A failure writes nothing, the config included.
4. Read the result: `applied`, `lock` (`version`, `source`, `resolved`), `changes`, `variants` and `warnings`. A
   warning that a plugin is declared but not installed means the harness still has to load it: restart the harness,
   or trust the folder in Claude Code.
5. Later, `forge plugin list --json` shows each locked plugin with its `source`, `resolved` commit, per-harness
   delivery and `drift`, plus the `variants`; `forge sync` (with `--global` for user scope) reinstalls the locked
   versions. A git branch moving upstream changes nothing until you run `forge plugin update <name> --yes --json` (no
   name: every plugin), which relocks each moved `ref` to its new SHA and lists those plugins in `updated`.
6. To uninstall one plugin: `forge plugin remove <name> --yes --json`. Forge deletes its entry, settings keys, files
   and every cached version.

## Rules

- `forge plugin add` refuses a name already in the config (`PluginExists`); `remove` and `update` refuse a name
  that is not there (`PluginNotFound`) and a plugin forge generates, such as the guardian (`GeneratedPlugin`).
- `--force` overwrites forge-owned files and settings keys that were changed outside forge. Use it only when the user
  asks; `--yes` never implies it.
- Without `--yes`, a change asks for confirmation; with no terminal, or with `--json`, it refuses instead. Cancelling
  exits non-zero and writes nothing.
- With `plugin_activation: cli` on the user config's `droid` entry, or with Codex enabled, a `--global` add, update or remove ends by
  running the harness CLI to install, update or remove the plugin. Its failures are warnings: the add stands and the next
  `forge sync --global` retries.

See `docs/plugins.md` for the package format and what each harness receives.
