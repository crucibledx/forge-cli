/**
 * E2E tests for `forge init`.
 *
 * Strategy: spawn the CLI in a real PTY (Bun.spawn `terminal` option) so that
 * @clack/prompts enters raw mode. Use waitForText() before each input to wait
 * for the prompt to render — fully deterministic, no fixed sleeps.
 */

import {existsSync} from 'node:fs'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'

import {beforeEach, describe, expect, it} from 'bun:test'
import {map} from 'lodash-es'

import {claudeCode} from '@domain/harnesses/claude-code'
import {cline} from '@domain/harnesses/cline'
import {codex} from '@domain/harnesses/codex'
import {copilot} from '@domain/harnesses/copilot'
import {cursor} from '@domain/harnesses/cursor'
import {droid} from '@domain/harnesses/droid'
import {windsurf} from '@domain/harnesses/windsurf'
import {SCHEDULER_PROMPT_MESSAGES as SchM} from '@application/commands/shared/scheduler.prompt'
import type {GitSourceConfig, LocalSourceConfig} from '@infrastructure/source'
import {
  ARROW_DOWN,
  type CLISession,
  type CliStep,
  CONFIG_FILE,
  configFilePath,
  crucibleDirPath,
  CTRL_C,
  GIT_SOURCE_MESSAGES as GM,
  INIT_MESSAGES as M,
  LOCAL_SOURCE_MESSAGES as LM,
  N,
  readConfig,
  readConfigRaw,
  runInit,
  runInitSession,
  SOURCE_PROMPT_MESSAGES as SM,
  SPACE,
  spawnInteractive,
  SYNC_PROMPT_MESSAGES as SyncM,
  TIMEOUT_MS,
  useTmpDir,
  Y,
} from '@e2e/framework'

// ─── Temp directory ───────────────────────────────────────────────────────────

const getDir = useTmpDir('forge-e2e')

// ─── Reusable drivers ─────────────────────────────────────────────────────────

function declineAllHarnesses(cli: CLISession): CliStep {
  // Multiselect: no harnesses detected in tmp dir, so none pre-selected.
  // Press Enter immediately to confirm with zero selection.
  return cli.waitForText(M.harnesses.select).pressEnter()
}

function declineAll(cli: CLISession): CliStep {
  return (
    declineAllHarnesses(cli)
      // then decline adding a source
      .waitForText(M.source.addSource)
      .pressKey(N)
      // decline schedule
      .waitForText(SchM.enableSchedule)
      .pressKey(N)
      // decline sync settings
      .waitForText(SyncM.gate)
      .pressKey(N)
      // decline telemetry
      .waitForText(M.telemetry.enable)
      .pressKey(N)
  )
}

const SOURCE_URL = 'git@github.com:org/ai-configs.git'

function addSource(cli: CLISession, runSync = N): CliStep {
  return (
    declineAllHarnesses(cli)
      // then accept adding a source
      .waitForText(M.source.addSource)
      .pressKey(Y)
      // accept default source name
      .waitForText(SM.name.message)
      .pressEnter()
      // select source type — press Enter to pick the first option (git)
      .waitForText(M.source.selectType)
      .pressEnter()
      // write source URL
      .waitForText(GM.url.message)
      .write(SOURCE_URL)
      .pressEnter()
      // skip branch - use default
      .waitForText(GM.branch)
      .pressEnter()
      // skip subdirectory - use root
      .waitForText(GM.subdirectory.message)
      .pressEnter()
      // decline advanced filtering
      .waitForText(SM.options.gate)
      .pressKey(N)
      // decline adding another source
      .waitForText(M.source.addAnother)
      .pressKey(N)
      // decline schedule
      .waitForText(SchM.enableSchedule)
      .pressKey(N)
      // decline sync settings
      .waitForText(SyncM.gate)
      .pressKey(N)
      // decline telemetry
      .waitForText(M.telemetry.enable)
      .pressKey(N)
      // decline run sync command
      .waitForText(M.sync.runNow)
      .pressKey(runSync)
  )
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('forge init — e2e', () => {
  it(
    'fails fast without prompting when stdin is not a terminal — no config written',
    async () => {
      const {exitCode, output} = await runInit(getDir())
      expect(exitCode).toBe(1)
      expect(output).toContain(`Cannot ask "${M.harnesses.select}": stdin is not a terminal`)
      expect(existsSync(configFilePath(getDir()))).toBe(false)
    },
    TIMEOUT_MS,
  )
  describe('cancellation', () => {
    it(
      'cancels gracefully on Ctrl+C — no config written',
      async () => {
        const {exitCode} = await runInitSession(getDir(), (cli) => cli.waitForText(M.harnesses.select).pressKey(CTRL_C))
        expect(exitCode === 0 || exitCode === 1).toBe(true)
        expect(existsSync(configFilePath(getDir()))).toBe(false)
      },
      TIMEOUT_MS,
    )
  })

  describe('minimal config (all declined)', () => {
    it(
      'writes a valid config file',
      async () => {
        await runInitSession(getDir(), declineAll)
        expect(existsSync(configFilePath(getDir()))).toBe(true)

        const config = await readConfig(getDir())
        expect(config.version).toBeDefined()
        expect(Array.isArray(config.harnesses)).toBe(true)
        expect(config.harnesses).toHaveLength(0)
        expect(config.sources).toEqual([])
        expect(config.project?.name).toBe(getDir().split('/').at(-1))
      },
      TIMEOUT_MS,
    )

    it(
      'file contains forge header comment',
      async () => {
        await runInitSession(getDir(), declineAll)
        expect(existsSync(configFilePath(getDir()))).toBe(true)

        const raw = await readConfigRaw(getDir())
        expect(raw).toContain('# .crucible/forge.config.yaml')
        expect(raw).toContain('Generated by forge init')
      },
      TIMEOUT_MS,
    )

    it(
      'warns when no harnesses selected',
      async () => {
        const {output} = await runInitSession(getDir(), declineAll)
        expect(output).toContain(M.harnesses.noneSelected)
      },
      TIMEOUT_MS,
    )

    it(
      'shows no-source outro when no source configured',
      async () => {
        const {output} = await runInitSession(getDir(), declineAll)
        expect(output).toContain(M.outroNoSource)
      },
      TIMEOUT_MS,
    )
  })

  describe('harness selection', () => {
    it(
      'enables a single selected harness (Cursor — 5th in list)',
      async () => {
        // List order: claudeCode(0), cline(1), codex(2), copilot(3), cursor(4), droid(5), windsurf(6)
        // Navigate to cursor: Down(×4), Space to toggle, Enter to confirm
        await runInitSession(getDir(), (cli) =>
          cli
            .waitForText(M.harnesses.select)
            .pressKey(ARROW_DOWN) // move to cline
            .pressKey(ARROW_DOWN) // move to codex
            .pressKey(ARROW_DOWN) // move to copilot
            .pressKey(ARROW_DOWN) // move to cursor
            .pressKey(SPACE) // select cursor
            .pressEnter()
            .waitForText(M.source.addSource)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N),
        )
        const config = await readConfig(getDir())
        expect(config.harnesses).toHaveLength(1)
        expect(config.harnesses[0].id).toBe(cursor.id)
        expect(config.harnesses[0].enabled).toBe(true)
      },
      TIMEOUT_MS,
    )

    it(
      'enables multiple selected harnesses (Claude Code + Cursor)',
      async () => {
        // Space on first (claudeCode), Down×4, Space on cursor, Enter
        await runInitSession(getDir(), (cli) =>
          cli
            .waitForText(M.harnesses.select)
            .pressKey(SPACE) // select claudeCode
            .pressKey(ARROW_DOWN) // move to cline
            .pressKey(ARROW_DOWN) // move to codex
            .pressKey(ARROW_DOWN) // move to copilot
            .pressKey(ARROW_DOWN) // move to cursor
            .pressKey(SPACE) // select cursor
            .pressEnter()
            .waitForText(M.source.addSource)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N),
        )
        const config = await readConfig(getDir())
        expect(config.harnesses).toHaveLength(2)

        const ids = map(config.harnesses, (a) => a.id)
        expect(ids).toContainValues([claudeCode.id, cursor.id])
      },
      TIMEOUT_MS,
    )

    it(
      'enables all harnesses when user selects all (Space×7 + Enter)',
      async () => {
        // Select each in turn: Space, Down, Space, Down, ..., Enter
        await runInitSession(getDir(), (cli) =>
          cli
            .waitForText(M.harnesses.select)
            .pressKey(SPACE) // claudeCode
            .pressKey(ARROW_DOWN)
            .pressKey(SPACE) // cline
            .pressKey(ARROW_DOWN)
            .pressKey(SPACE) // codex
            .pressKey(ARROW_DOWN)
            .pressKey(SPACE) // copilot
            .pressKey(ARROW_DOWN)
            .pressKey(SPACE) // cursor
            .pressKey(ARROW_DOWN)
            .pressKey(SPACE) // droid
            .pressKey(ARROW_DOWN)
            .pressKey(SPACE) // windsurf
            .pressEnter()
            .waitForText(M.source.addSource)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N),
        )
        const config = await readConfig(getDir())
        expect(config.harnesses).toHaveLength(7)

        const ids = map(config.harnesses, (a) => a.id)
        expect(ids).toContainValues([claudeCode.id, cursor.id, windsurf.id, copilot.id, cline.id, codex.id, droid.id])
      },
      TIMEOUT_MS,
    )
  })

  describe('source configuration — git', () => {
    it(
      'writes git source with correct url, branch, name and type',
      async () => {
        await runInitSession(getDir(), addSource)
        expect(existsSync(configFilePath(getDir()))).toBe(true)

        const source = (await readConfig(getDir())).sources[0] as GitSourceConfig
        expect(source.type).toBe('git')
        expect(source.url).toBe(SOURCE_URL)
        expect(source.branch).toBe('main')
        expect(source.name).toBe('default')
      },
      TIMEOUT_MS,
    )
  })

  describe('source configuration — local', () => {
    it(
      'writes local source with correct path, name and type',
      async () => {
        const localPath = getDir()
        await runInitSession(getDir(), (cli) =>
          declineAllHarnesses(cli)
            .waitForText(M.source.addSource)
            .pressKey(Y)
            .waitForText(SM.name.message)
            .pressEnter()
            // arrow down to select 'Local directory' (second option)
            .waitForText(M.source.selectType)
            .pressKey(ARROW_DOWN)
            .pressEnter()
            .waitForText(LM.path.message)
            .write(localPath)
            .pressEnter()
            .waitForText(SM.options.gate)
            .pressKey(N)
            .waitForText(M.source.addAnother)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N)
            .waitForText(M.sync.runNow)
            .pressKey(N),
        )
        const config = await readConfig(getDir())
        expect(config.sources[0].type).toBe('local')
        expect((config.sources[0] as LocalSourceConfig).path).toBe(localPath)
        expect(config.sources[0].name).toBe('default')
      },
      TIMEOUT_MS,
    )
  })

  describe('existing config — aborts early', () => {
    const existingContent = '# .crucible/forge.config.yaml\nversion: "1"\nharnesses: []\n'

    beforeEach(async () => {
      await Bun.write(join(crucibleDirPath(getDir()), CONFIG_FILE), existingContent)
    })

    it(
      'exits without writing when config already exists',
      async () => {
        await runInitSession(getDir(), (cli) => cli.waitForText(M.configExists))

        const raw = await readConfigRaw(getDir())
        expect(raw).toEqual(existingContent)
      },
      TIMEOUT_MS,
    )

    it(
      'does not prompt for harnesses or source when config exists',
      async () => {
        const {output} = await runInitSession(getDir(), (cli) => cli.waitForText(M.configExists))

        // Should see the abort message but NOT the harness prompt
        expect(output).not.toContain(M.harnesses.select)
        expect(output).not.toContain(M.source.addSource)
      },
      TIMEOUT_MS,
    )
  })

  describe('init --force overwrites existing config', () => {
    it(
      'proceeds through wizard when --force is set and config exists',
      async () => {
        const dir = getDir()
        await Bun.write(join(crucibleDirPath(dir), CONFIG_FILE), 'version: "1"\nharnesses: []\n')

        await runInitSession(dir, (cli) => declineAll(cli), ['--force'])

        const config = await readConfig(dir)
        expect(config.version).toBeDefined()
        // Config was overwritten (not aborted)
        expect(config.project?.name).toBeDefined()
      },
      TIMEOUT_MS,
    )
  })

  describe('source configuration — advanced', () => {
    it(
      'writes custom branch when user enters one',
      async () => {
        await runInitSession(getDir(), (cli) =>
          declineAllHarnesses(cli)
            .waitForText(M.source.addSource)
            .pressKey(Y)
            .waitForText(SM.name.message)
            .pressEnter()
            .waitForText(M.source.selectType)
            .pressEnter()
            .waitForText(GM.url.message)
            .write(SOURCE_URL)
            .pressEnter()
            .waitForText(GM.branch)
            .write('develop')
            .pressEnter()
            .waitForText(GM.subdirectory.message)
            .pressEnter()
            .waitForText(SM.options.gate)
            .pressKey(N)
            .waitForText(M.source.addAnother)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N)
            .waitForText(M.sync.runNow)
            .pressKey(N),
        )
        const source = (await readConfig(getDir())).sources[0] as GitSourceConfig
        expect(source.branch).toBe('develop')
      },
      TIMEOUT_MS,
    )

    it(
      'writes subdirectory path when user enters one',
      async () => {
        await runInitSession(getDir(), (cli) =>
          declineAllHarnesses(cli)
            .waitForText(M.source.addSource)
            .pressKey(Y)
            .waitForText(SM.name.message)
            .pressEnter()
            .waitForText(M.source.selectType)
            .pressEnter()
            .waitForText(GM.url.message)
            .write(SOURCE_URL)
            .pressEnter()
            .waitForText(GM.branch)
            .pressEnter()
            .waitForText(GM.subdirectory.message)
            .write('packages/ai')
            .pressEnter()
            .waitForText(SM.options.gate)
            .pressKey(N)
            .waitForText(M.source.addAnother)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N)
            .waitForText(M.sync.runNow)
            .pressKey(N),
        )
        const source = (await readConfig(getDir())).sources[0] as GitSourceConfig
        expect(source.path).toBe('packages/ai')
      },
      TIMEOUT_MS,
    )

    it(
      'shows url validation error on empty input and re-prompts',
      async () => {
        await runInitSession(getDir(), (cli) =>
          declineAllHarnesses(cli)
            .waitForText(M.source.addSource)
            .pressKey(Y)
            .waitForText(SM.name.message)
            .pressEnter()
            .waitForText(M.source.selectType)
            .pressEnter()
            // submit empty URL — should trigger validation error
            .waitForText(GM.url.message)
            .pressEnter()
            // wait for the error message to appear, then enter valid URL
            .waitForText(GM.url.required)
            .write(SOURCE_URL)
            .pressEnter()
            .waitForText(GM.branch)
            .pressEnter()
            .waitForText(GM.subdirectory.message)
            .pressEnter()
            .waitForText(SM.options.gate)
            .pressKey(N)
            .waitForText(M.source.addAnother)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N)
            .waitForText(M.sync.runNow)
            .pressKey(N),
        )
        const source = (await readConfig(getDir())).sources[0] as GitSourceConfig
        expect(source.url).toBe(SOURCE_URL)
      },
      TIMEOUT_MS,
    )

    it(
      'reaches sync-now prompt and config is written before sync attempt',
      async () => {
        // Accepting sync-now with a non-cloneable URL will cause sync to fail,
        // but the config MUST already be written before sync is attempted.
        // pass Y to `addSource` to accept sync — will fail because SOURCE_URL is not a real remote
        await runInitSession(getDir(), (cli) => addSource(cli, Y))

        // config was written before sync was attempted
        expect(existsSync(configFilePath(getDir()))).toBe(true)
        const source = (await readConfig(getDir())).sources[0] as GitSourceConfig
        expect(source.url).toBe(SOURCE_URL)
      },
      TIMEOUT_MS,
    )
  })

  describe('detected harnesses', () => {
    it(
      'pre-selects detected harness (.cursor dir) — Enter confirms it',
      async () => {
        // cursor is detected (pre-selected); press Enter immediately to confirm
        await mkdir(join(getDir(), '.cursor'), {recursive: true})
        await Bun.write(join(getDir(), '.cursor', 'no-any.mdc'), 'rule')

        await runInitSession(getDir(), (cli) =>
          cli
            .waitForText(M.harnesses.select)
            .pressEnter()
            .waitForText(M.source.addSource)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N),
        )
        const config = await readConfig(getDir())
        expect(config.harnesses).toHaveLength(1)
        expect(config.harnesses[0].id).toBe(cursor.id)
        expect(config.harnesses[0].enabled).toBe(true)
      },
      TIMEOUT_MS,
    )

    it(
      'deselects pre-selected detected harness — not written to config',
      async () => {
        // cursor detected at list position 4; navigate to it, Space deselects, Enter confirms
        await mkdir(join(getDir(), '.cursor'), {recursive: true})
        await Bun.write(join(getDir(), '.cursor', 'no-any.mdc'), 'rule')

        await runInitSession(getDir(), (cli) =>
          cli
            .waitForText(M.harnesses.select)
            .pressKey(ARROW_DOWN) // move to cline (position 1)
            .pressKey(ARROW_DOWN) // move to codex (position 2)
            .pressKey(ARROW_DOWN) // move to copilot (position 3)
            .pressKey(ARROW_DOWN) // move to cursor (position 4)
            .pressKey(SPACE) // deselect cursor
            .pressEnter()
            .waitForText(M.source.addSource)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N),
        )
        const config = await readConfig(getDir())
        expect(config.harnesses).toHaveLength(0)
      },
      TIMEOUT_MS,
    )

    it(
      'pre-selects detected harness by file evidence (CLAUDE.md → claude-code)',
      async () => {
        // claudeCode detected at position 0 (first item, already focused)
        await Bun.write(join(getDir(), 'CLAUDE.md'), '# Claude instructions')

        await runInitSession(getDir(), (cli) =>
          cli
            .waitForText(M.harnesses.select)
            .pressEnter()
            .waitForText(M.source.addSource)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N),
        )
        const config = await readConfig(getDir())
        expect(config.harnesses).toHaveLength(1)
        expect(config.harnesses[0].id).toBe(claudeCode.id)
        expect(config.harnesses[0].enabled).toBe(true)
      },
      TIMEOUT_MS,
    )

    it(
      'pre-selects detected harness by file evidence (copilot-instructions.md → copilot)',
      async () => {
        // copilot detected at position 2; pressing Enter includes only the pre-selected one
        await mkdir(join(getDir(), '.github'), {recursive: true})
        await Bun.write(join(getDir(), '.github', 'copilot-instructions.md'), '# Copilot instructions')

        await runInitSession(getDir(), (cli) =>
          cli
            .waitForText(M.harnesses.select)
            .pressEnter()
            .waitForText(M.source.addSource)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N),
        )
        const config = await readConfig(getDir())
        expect(config.harnesses).toHaveLength(1)
        expect(config.harnesses[0].id).toBe(copilot.id)
        expect(config.harnesses[0].enabled).toBe(true)
      },
      TIMEOUT_MS,
    )

    it(
      'does not pre-select harness when its directory exists but is empty',
      async () => {
        // empty .cursor/ dir — not detected, so Enter writes no harnesses
        await mkdir(join(getDir(), '.cursor'), {recursive: true})

        await runInitSession(getDir(), (cli) =>
          cli
            .waitForText(M.harnesses.select)
            .pressEnter()
            .waitForText(M.source.addSource)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N),
        )
        const config = await readConfig(getDir())
        expect(config.harnesses).toHaveLength(0)
      },
      TIMEOUT_MS,
    )
  })
})

describe('0008-AC-31 forge init --global and Codex', () => {
  it(
    'the picker shows the codex install note on Codex when ~/.codex exists, and enables it',
    async () => {
      const home = getDir()
      await mkdir(join(home, '.codex'), {recursive: true})
      await Bun.write(join(home, '.codex', 'config.toml'), '')
      // The picker wraps the rest of the note (CODEX_HOME) to the terminal width.
      const note = 'forge installs it with the codex CLI after sync'
      await runInitSession(
        home,
        (cli) =>
          cli
            .waitForText(M.harnesses.select)
            .pressKey(ARROW_DOWN) // move to cline
            .pressKey(ARROW_DOWN) // move to codex, preselected as detected
            .waitForText(note)
            .pressEnter()
            .waitForText(M.source.addSource)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N),
        [],
        (cwd, command, args = []) =>
          spawnInteractive(cwd, '--global', [command, ...args], {HOME: home, CODEX_HOME: ''}),
      )
      expect(map((await readConfig(home)).harnesses, 'id')).toContain(codex.id)
    },
    TIMEOUT_MS,
  )

  it(
    'the picker shows the codex install note on an undetected Codex too, and a manual pick enables it',
    async () => {
      const home = getDir()
      const note = 'forge installs it with the codex CLI after sync'
      await runInitSession(
        home,
        (cli) =>
          cli
            .waitForText(M.harnesses.select)
            .pressKey(ARROW_DOWN) // move to cline
            .pressKey(ARROW_DOWN) // move to codex, not detected: no ~/.codex
            .waitForText(note)
            .pressKey(SPACE)
            .pressEnter()
            .waitForText(M.source.addSource)
            .pressKey(N)
            .waitForText(SchM.enableSchedule)
            .pressKey(N)
            .waitForText(SyncM.gate)
            .pressKey(N)
            .waitForText(M.telemetry.enable)
            .pressKey(N),
        [],
        (cwd, command, args = []) =>
          spawnInteractive(cwd, '--global', [command, ...args], {HOME: home, CODEX_HOME: ''}),
      )
      expect(map((await readConfig(home)).harnesses, 'id')).toContain(codex.id)
    },
    TIMEOUT_MS,
  )
})
