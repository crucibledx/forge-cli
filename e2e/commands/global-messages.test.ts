/**
 * E2E tests for what `--global` commands tell the user (#164): the user config's path and `--global` commands, never
 * the project's.
 */

import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {writeSourceTree} from '@e2e/fixtures'
import {configFilePath, readConfig, runCommand, TIMEOUT_MS, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-global-messages')

describe('forge --global messages', () => {
  it(
    'names the user config and global commands from init to uninstall',
    async () => {
      const home = getDir()
      const source = join(home, 'shared')
      await writeSourceTree(source, {skills: {deploy: {'SKILL.md': '---\nname: deploy\n---\n\n# Deploy\n'}}})
      const run = (command: string, ...args: string[]) => runCommand(home, '--global', [command, ...args], {HOME: home})

      const init = await run('init', '--yes', '--harness', 'droid', '--source', source)
      expect(init.exitCode).toBe(0)
      expect(init.output).toContain('Config written to ~/.crucible/forge.config.yaml')
      expect(init.output).toContain('Run `forge sync --global` to fetch shared skills')
      expect(init.output).not.toContain('Config written to .crucible')
      const raw = await readFile(configFilePath(home), 'utf8')
      expect(raw.split('\n')[0]).toBe('# ~/.crucible/forge.config.yaml')
      expect((await readConfig(home)).project).toBeUndefined()

      const status = await run('status')
      expect(status.output).toContain('No sync state found — run `forge sync --global` first.')
      const health = await run('health')
      expect(health.exitCode).toBe(0)
      expect(health.output).toContain('No sync reports found. Run `forge sync --global` first.')

      // The command the messages print works as written.
      const sync = await runCommand(home, 'sync', ['--global'], {HOME: home})
      expect(sync.exitCode).toBe(0)
      expect(sync.output).toContain('.factory/skills/deploy/SKILL.md')

      const uninstall = await run('uninstall', '--yes')
      expect(uninstall.exitCode).toBe(0)
      expect(uninstall.output).toContain('Forge has been uninstalled from your user scope (~/.crucible).')
      expect(uninstall.output).not.toContain('from this project')
    },
    TIMEOUT_MS,
  )

  it(
    'keeps the project wording without --global',
    async () => {
      const dir = getDir()
      const init = await runCommand(dir, 'init', ['--yes', '--harness', 'droid', '--source', 'git@github.com:o/r.git'])
      expect(init.output).toContain('Config written to .crucible/forge.config.yaml')
      expect(init.output).toContain('Run `forge sync` to fetch shared skills')
      expect((await readFile(configFilePath(dir), 'utf8')).split('\n')[0]).toBe('# .crucible/forge.config.yaml')
      expect((await readConfig(dir)).project).toBeDefined()
      expect((await runCommand(dir, 'status')).output).toContain('No sync state found — run `forge sync` first.')
      expect((await runCommand(dir, 'health')).output).toContain('No sync reports found. Run `forge sync` first.')
      const uninstall = await runCommand(dir, 'uninstall', ['--yes'])
      expect(uninstall.output).toContain('Forge has been uninstalled from this project.')
    },
    TIMEOUT_MS,
  )

  it(
    'mentions -g in the uninstall help',
    async () => {
      const {output} = await runCommand(getDir(), 'uninstall', ['--help'])
      expect(output.replace(/\s+/g, ' ')).toContain('from this project (with -g, from your user scope)')
    },
    TIMEOUT_MS,
  )
})
