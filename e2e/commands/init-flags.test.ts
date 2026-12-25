/**
 * E2E tests for `forge init` and `forge uninstall` without prompts (#133): stdin is not a terminal in `runCommand`,
 * so any prompt these flags leave unanswered fails the run.
 */

import {existsSync} from 'node:fs'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {STATE_PATH} from '@domain/config/paths'
import {HARNESS_PROMPT_MESSAGES} from '@application/commands/shared/harness.prompt'
import {buildConfigYaml, writeConfig, writeSourceTree} from '@e2e/fixtures'
import {
  configFilePath,
  crucibleDirPath,
  INIT_MESSAGES as M,
  readConfig,
  readConfigRaw,
  runCommand,
  runInit,
  TIMEOUT_MS,
  UNINSTALL_MESSAGES as UM,
  useTmpDir,
} from '@e2e/framework'
import {CLI_ENTRY} from '@e2e/framework/constants'
import {runPipe} from '@e2e/framework/pipe'

const getDir = useTmpDir('forge-init-flags')
const GIT_URL = 'git@github.com:org/ai-configs.git'

describe('forge init without prompts', () => {
  it(
    'writes no spinner or cursor control codes when stdout is not a terminal (#168)',
    async () => {
      const dir = getDir()
      const result = await runPipe(
        dir,
        [process.execPath, CLI_ENTRY, '--global', 'init', '--yes', '--harness', 'droid', '--source', GIT_URL],
        {env: {HOME: dir}},
      )
      expect(result.exitCode).toBe(0)
      // Raw channels: the transcript runCommand returns would not show a stray escape code.
      for (const stream of [result.stdout, result.stderr])
        expect(stream).not.toMatch(/\x1b\[[?]?(?:2004|25)[hl]|\x1b\[[0-9;]*[ABCDHJK]/)
      expect(result.stdout).toContain(HARNESS_PROMPT_MESSAGES.scanDone)
    },
    TIMEOUT_MS,
  )

  it(
    'writes the config from --harness and --source with --yes, asking nothing and not syncing',
    async () => {
      const dir = getDir()
      const {exitCode, output} = await runInit(dir, ['--yes', '--harness', 'droid,claude-code', '--source', GIT_URL])
      expect(exitCode).toBe(0)
      expect(output).toContain('Harnesses: droid, claude-code')
      expect(output).toContain(M.outro)
      const config = await readConfig(dir)
      expect(config.harnesses).toEqual([
        {id: 'droid', enabled: true},
        {id: 'claude-code', enabled: true},
      ])
      expect(config.sources).toEqual([{name: 'default', type: 'git', url: GIT_URL, branch: 'main'}])
      expect(config.sync).toBeUndefined()
      expect(config.telemetry).toBeUndefined()
      expect(existsSync(join(dir, STATE_PATH))).toBe(false)
    },
    TIMEOUT_MS,
  )

  it(
    'sets up a local source that forge sync then delivers',
    async () => {
      const dir = getDir()
      const proj = join(dir, 'proj')
      const source = join(dir, 'shared')
      await mkdir(proj, {recursive: true})
      await writeSourceTree(source, {skills: {deploy: {'SKILL.md': '---\nname: deploy\n---\n\n# Deploy\n'}}})

      const init = await runInit(proj, ['--yes', '--harness', 'claude-code', '--source', source])
      expect(init.exitCode).toBe(0)
      expect((await readConfig(proj)).sources).toEqual([{name: 'default', type: 'local', path: source}])
      expect(existsSync(join(proj, STATE_PATH))).toBe(false)
      expect(existsSync(join(proj, '.claude/skills/deploy/SKILL.md'))).toBe(false)

      const sync = await runCommand(proj, 'sync')
      expect(sync.exitCode).toBe(0)
      expect(existsSync(join(proj, STATE_PATH))).toBe(true)
      expect(existsSync(join(proj, '.claude/skills/deploy/SKILL.md'))).toBe(true)
    },
    TIMEOUT_MS,
  )

  it(
    'enables the detected harnesses with --yes alone and adds no source',
    async () => {
      const dir = getDir()
      await mkdir(join(dir, '.cursor'), {recursive: true})
      await Bun.write(join(dir, '.cursor', 'rule.mdc'), 'rule')
      const {exitCode, output} = await runInit(dir, ['--yes'])
      expect(exitCode).toBe(0)
      expect(output).toContain(M.outroNoSource)
      const config = await readConfig(dir)
      expect(config.harnesses).toEqual([{id: 'cursor', enabled: true}])
      expect(config.sources).toEqual([])
    },
    TIMEOUT_MS,
  )

  it.each([
    [['--yes'], M.flags.noHarness],
    [['--yes', '--harness', 'droid,nope'], M.flags.unknownHarness('nope')],
    [['--yes', '--harness', 'droid', '--source', 'org/ai-configs'], M.flags.badSource('org/ai-configs')],
    [['--harness', 'droid'], `Cannot ask "${M.source.addSource}": stdin is not a terminal`],
  ])(
    'fails with %p and writes no config',
    async (args, message) => {
      const dir = getDir()
      const {exitCode, output} = await runInit(dir, args)
      expect(exitCode).toBe(1)
      expect(output.replace(/\s+/g, ' ')).toContain(message)
      expect(existsSync(configFilePath(dir))).toBe(false)
    },
    TIMEOUT_MS,
  )

  it(
    'keeps an existing config unless --force is given',
    async () => {
      const dir = getDir()
      await writeConfig(dir, buildConfigYaml({assistants: ['cursor']}))
      const before = await readConfigRaw(dir)
      const args = ['--yes', '--harness', 'droid']

      const kept = await runInit(dir, args)
      expect(kept.exitCode).toBe(0)
      expect(kept.output).toContain(M.configExists)
      expect(await readConfigRaw(dir)).toBe(before)

      expect((await runInit(dir, [...args, '--force'])).exitCode).toBe(0)
      expect((await readConfig(dir)).harnesses).toEqual([{id: 'droid', enabled: true}])
    },
    TIMEOUT_MS,
  )
})

describe('0008-AC-31 forge init and Codex without prompts', () => {
  it(
    '--yes --global enables a detected Codex and prints its install note',
    async () => {
      const home = getDir()
      await mkdir(join(home, '.codex'), {recursive: true})
      await Bun.write(join(home, '.codex', 'config.toml'), '')
      const {exitCode, output} = await runCommand(home, '--global', ['init', '--yes'], {HOME: home, CODEX_HOME: ''})
      expect(exitCode).toBe(0)
      expect(output).toContain('Codex: forge installs it with the codex CLI after sync (CODEX_HOME: ~/.codex)')
      expect((await readConfig(home)).harnesses).toContainEqual({id: 'codex', enabled: true})
    },
    TIMEOUT_MS,
  )

  it(
    'in a project, --yes leaves out a Codex detected only in the home folder',
    async () => {
      const dir = getDir()
      const home = join(dir, 'home')
      const proj = join(dir, 'proj')
      await mkdir(join(home, '.codex'), {recursive: true})
      await Bun.write(join(home, '.codex', 'config.toml'), '')
      await Bun.write(join(proj, 'CLAUDE.md'), '# Claude')
      const {exitCode, output} = await runCommand(proj, 'init', ['--yes'], {HOME: home, CODEX_HOME: ''})
      expect(exitCode).toBe(0)
      expect(output).not.toContain('Codex: forge installs it')
      expect((await readConfig(proj)).harnesses).toEqual([{id: 'claude-code', enabled: true}])
    },
    TIMEOUT_MS,
  )

  it(
    'in a project with .codex/, --yes preselects Codex and prints no user-config line (spec 0009 AC-8)',
    async () => {
      const dir = getDir()
      const home = join(dir, 'home')
      const proj = join(dir, 'proj')
      await mkdir(join(home, '.codex'), {recursive: true})
      await Bun.write(join(home, '.codex', 'config.toml'), '')
      await mkdir(join(proj, '.codex'), {recursive: true})
      await Bun.write(join(proj, 'CLAUDE.md'), '# Claude')
      const {exitCode, output} = await runCommand(proj, 'init', ['--yes'], {HOME: home, CODEX_HOME: ''})
      expect(exitCode).toBe(0)
      expect(output).not.toContain('Codex plugins are delivered from')
      expect(output).not.toContain('Codex: forge installs it')
      expect((await readConfig(proj)).harnesses).toEqual([
        {id: 'claude-code', enabled: true},
        {id: 'codex', enabled: true},
      ])
    },
    TIMEOUT_MS,
  )

  it(
    'in a project with only an empty .codex/, --yes enables Codex alone (spec 0009 AC-8)',
    async () => {
      const dir = getDir()
      const home = join(dir, 'home')
      const proj = join(dir, 'proj')
      await mkdir(join(home, '.codex'), {recursive: true})
      await Bun.write(join(home, '.codex', 'config.toml'), '')
      await mkdir(join(proj, '.codex'), {recursive: true})
      const {exitCode, output} = await runCommand(proj, 'init', ['--yes'], {HOME: home, CODEX_HOME: ''})
      expect(exitCode).toBe(0)
      expect(output).toContain('.codex/ found')
      expect((await readConfig(proj)).harnesses).toEqual([{id: 'codex', enabled: true}])
    },
    TIMEOUT_MS,
  )
})
describe('forge uninstall --yes', () => {
  it(
    'removes forge without asking',
    async () => {
      const dir = getDir()
      await writeConfig(dir, buildConfigYaml({assistants: ['cursor']}))
      const {exitCode, output} = await runCommand(dir, 'uninstall', ['--yes'])
      expect(exitCode).toBe(0)
      expect(output).not.toContain(UM.confirm)
      expect(output).toContain(UM.done)
      expect(existsSync(crucibleDirPath(dir))).toBe(false)
    },
    TIMEOUT_MS,
  )
})
