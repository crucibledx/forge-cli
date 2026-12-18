# Contributing to Forge CLI

Thanks for your interest in contributing! This guide covers everything you need to get started.

## Prerequisites

- [Bun](https://bun.sh), exact version in `.bun-version` (currently 1.4.2)
- Node.js 20+ (for some tooling)
- Git

## Setup

```bash
git clone https://github.com/crucibledx/forge-cli.git
cd forge-cli
bun install --frozen-lockfile
```

## Development

```bash
bun run dev -- <command>   # run locally (e.g. bun run dev -- sync)
bun run build              # compile to single binary at dist/forge
```

## Testing

```bash
bun run test               # all tests (unit + e2e)
bun run test:unit          # unit tests only (src/)
bun run test:e2e           # e2e tests only (e2e/)
bun run test:properties    # four 100-case properties, fixed replay seed
bun run test:human         # persisted PTY wizard journeys
bun run test:agent         # closed stdin, separate streams
bun run test:security      # offline attack/rollback/redaction checks
bun run check:security-audit # public advisory metadata, 60-second bound
bun run test:performance   # offline 10/1000-target correctness and advisory timings
bun run test:platform      # current OS only; the other native OS runs only in its CI lane
bun run check:contracts    # ledger, registry, workflow/toolchain boundaries
bun run build && bun run test:harness-smoke  # real sync smoke, see below
bun run build && bun run test:plugin-load-check  # plugin load check, see below
```

Named suite membership is maintained in `scripts/registry/suites.ts`; package scripts only select a suite.
Tests remain co-located under `src/` or in `e2e/`. Security/platform selections intentionally overlap those files.
`test:platform` adds native OS checks; portable tests and the independent Linux build already validate Linux.

- Unit tests mock at the infrastructure boundary, never at the file level.
- E2e tests use temp directories and spawn the real CLI.
- Use the isolated launcher for focused tests:
  `bun run scripts/run-tests.ts -- e2e/framework/contracts/`.
  It sets disposable home/temp/cache roots before any test import and replaces scheduler commands with offline fakes.
  Bun dotenv autoload is disabled before preloads, including nested `bun run` children. Explicit fixture preloads
  remain supported without restoring repository `.env` credentials. Shared sandbox environments bound Git discovery
  before the canonical sandbox parent, including commands starting at its root and symlink/junction placements.
  Explicit `git -C` access to fixture repositories still works without reading the enclosing checkout's config.
  A canonical sandbox parent containing the native Git path-list delimiter is rejected with cleanup, not passed
  as an ambiguous ceiling list. Native fixture identity uses unique bytes, not equivalent8.3/full path spelling.
  Sessions have a 10-second total deadline and a 20-second runner budget. For a 30-second session, select
  `--timeout-ms 40000` before `--`. PTY output is a transcript, not a terminal screen.
  Full/checker/platform entrypoints select40 seconds for the bounded native compiler probe; ordinary session
  deadlines remain10 seconds. Windows compiles the isolated fake scheduler once per sandbox tree, before test
  imports: nested launchers, validators and test processes reuse the nearest enclosing sandbox's build. A fixture
  materializes its independent file copy when its command environment is requested, never for pure filesystem
  setup and never through a shared mutable executable. Both `sandbox.env` and `testEnvironment()` prepare it before use.
- `test:harness-smoke` needs network access and no credentials. The compiled binary syncs the pinned
  `forge-skills-starter` tag into fresh Claude Code and Droid project folders in a disposable sandbox, and pinned
  `@anthropic-ai/claude-code` and `droid` packages run through `bunx` there (about 1 GB of temporary cache, removed
  afterwards). Claude Code must list the synced skills and commands without making a model call. Droid has no offline
  listing command, so it gets the closest non-model checks (`droid doctor --json`, `droid exec --list-tools`) and the
  synced files are checked on disk. Forge has no Droid sync target yet.
- `test:plugin-load-check` (spec 0004) needs network access for the same pinned CLIs and no credentials. Per harness
  and scope, the compiled binary installs the `cover-all` plugin fixture into a disposable HOME and project, the
  harness reports whether it loaded it, the rule delivery is checked, and the plugin is removed and checked again. It
  prints `load-check mode: harness (...)` or `load-check mode: fallback (<reason>)`. Claude Code's listing is the
  init event of a credential-less `claude -p` session (`claude plugin list` omits directory-marketplace plugins);
  Droid falls back today because even after `droid plugin marketplace update` it registers settings-declared
  marketplaces only in a logged-in session. Select one job with
  `LOAD_CHECK_HARNESS=claude-code|droid` and `LOAD_CHECK_SCOPE=user|project`, force fallback with
  `LOAD_CHECK_FORCE_FALLBACK=1`, and run the negative case with `LOAD_CHECK_FIXTURE=broken-manifest-path`, which
  moves the delivered manifest to a wrong path after sync and must fail in both modes. Droid's rule hook needs `node`
  on PATH. `LOAD_CHECK_FIXTURE=cli-activation` (Droid, user scope) sets `plugin_activation: cli` and puts the pinned
  droid on PATH for forge: the real CLI installs the plugin without a login, `droid plugin list` must show it enabled,
  the next dry run must plan no droid command, and removing the plugin must leave no Droid install record.
- Never run raw `bun test`: legacy cache-cleanup tests must not use the operator's temp/cache roots.
- A successful local build is not a native Windows/macOS substitute. CI runs all twelve independent lanes, one step
  per check with its output in the job log, and an always-run `Deterministic gate` that fails unless every lane
  succeeded. "Re-run failed jobs" works.
  See the [safety contract](docs/safety-contract.md).
- A PR is ready to merge when every lane and `Deterministic gate` pass, the hosted `review` check passes with no
  unresolved blocking findings, and the code owner approves. There is no separate evidence or attestation command.
  Required branch rules/reviews are configured by the owner only; agents report enforcement evidence or access blockers.

## Before You Submit

Run the full pre-commit checklist:

```bash
bun run format             # prettier
bun run lint:fix           # eslint auto-fix
bun run typecheck          # tsc --noEmit, must exit 0
bun run test               # all tests must pass
```

## Architecture

DDD with three layers:

- **`domain/`** — pure types, logic, schemas. No I/O, no framework deps. Imports nothing outside itself.
- **`application/`** — command handlers that orchestrate domain + infrastructure. Imports from both.
- **`infrastructure/`** — all I/O: filesystem, git, CLI prompts, config parsing. Imports from domain only.

### Adding Things

| What            | Where                               | How                                                                        |
| --------------- | ----------------------------------- | -------------------------------------------------------------------------- |
| New harness     | `domain/harnesses/<name>/index.ts`  | Create file, add to `registry.ts`                                          |
| New source type | `infrastructure/source/<type>/`     | `messages.ts` + `loader.ts` + `index.ts`, add to `source/index.ts`         |
| New command     | `application/commands/<name>/`      | `index.ts` (definition) + `handler.ts` (logic), add to `commands/index.ts` |
| New transform   | `domain/transforms/<name>/index.ts` | Create file, add to `registry.ts`                                          |

Zero changes to existing commands or handlers required.

### Import Rules

- **Cross-layer**: use path aliases (`@domain/*`, `@application/*`, `@infrastructure/*`)
- **Within a layer**: use relative imports
- Domain must never import from application or infrastructure
- Infrastructure must never import from application

## Code Style

- **Functions, not classes** — plain functions and object literals. Classes only for custom errors.
- **Maps over switch/case** — `Record<string, Handler>` for dispatch.
- **Const objects for union types** — define a `const` object, derive the union with `typeof OBJ[keyof typeof OBJ]`:
  ```ts
  export const SYNC_FILE_STATUSES = {NEW: 'new', UPDATE: 'update'} as const
  export type SyncFileStatus = (typeof SYNC_FILE_STATUSES)[keyof typeof SYNC_FILE_STATUSES]
  ```
- **Formatting** — Prettier handles it. No semicolons, single quotes, trailing commas.
- **Linting** — ESLint for code quality. `simple-import-sort` for import ordering.

## Commit Messages

Format: `type(version): description`

```
feat(v0.6.5): global destination resolution for harness target mappings
fix: rename 'Config drift' to 'Sync drift' in health report
docs: update README with install instructions
```

Version tags use annotated tags: `git tag -a v0.6.5 -m "v0.6.5"`

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
