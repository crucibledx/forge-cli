/**
 * E2E tests for `forge uninstall`.
 */

import {existsSync} from 'node:fs'
import {mkdir, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

import {snapshot} from '@test-helpers/snapshot'
import {describe, expect, it} from 'bun:test'

import {STATE_PATH} from '@domain/config/paths'
import {hashContent} from '@domain/sync/state'
import {buildConfigYaml, writeConfig, writeSourceTree} from '@e2e/fixtures'
import {
  configFilePath,
  crucibleDirPath,
  N,
  runCommand,
  runUninstallSession,
  TIMEOUT_MS,
  UNINSTALL_MESSAGES as M,
  useTmpDir,
  Y,
} from '@e2e/framework'

import {nativePairBytes, readNativePair, writeAmbiguousPair} from './sync/safety/helpers'

const getDir = useTmpDir('forge-uninstall')

describe('forge uninstall', () => {
  it(
    'fails fast without prompting when stdin is not a terminal and removes nothing',
    async () => {
      const dir = getDir()
      await writeConfig(dir, buildConfigYaml({assistants: ['cursor']}))

      const {exitCode, output} = await runCommand(dir, 'uninstall')

      expect(exitCode).toBe(1)
      expect(output).toContain(`Cannot ask "${M.confirm}": stdin is not a terminal`)
      expect(existsSync(crucibleDirPath(dir))).toBe(true)
    },
    TIMEOUT_MS,
  )
  it(
    'removes .crucible directory when confirmed',
    async () => {
      const dir = getDir()
      await writeConfig(dir, buildConfigYaml({assistants: ['cursor']}))
      expect(existsSync(crucibleDirPath(dir))).toBe(true)

      await runUninstallSession(dir, (cli) => cli.waitForText('Continue?').pressKey(Y).waitForText(M.done))

      expect(existsSync(crucibleDirPath(dir))).toBe(false)
    },
    TIMEOUT_MS,
  )

  it(
    'cancels uninstall when user declines',
    async () => {
      const dir = getDir()
      await writeConfig(dir, buildConfigYaml({assistants: ['cursor']}))

      await runUninstallSession(dir, (cli) => cli.waitForText('Continue?').pressKey(N).waitForText(M.cancelled))

      expect(existsSync(crucibleDirPath(dir))).toBe(true)
    },
    TIMEOUT_MS,
  )

  it(
    'removes synced files during uninstall',
    async () => {
      const dir = getDir()
      await writeConfig(dir, buildConfigYaml({assistants: ['cursor']}))

      // Create a fake synced file and sync state
      const syncedFile = join(dir, '.claude', 'rules', 'deploy.md')
      await mkdir(join(dir, '.claude', 'rules'), {recursive: true})
      await writeFile(syncedFile, '# Deploy')

      const stateFile = join(dir, '.crucible', 'sync-state.json')
      await writeFile(
        stateFile,
        JSON.stringify({
          lastSync: '2026-06-18T12:00:00Z',
          files: {'.claude/rules/deploy.md': {hash: hashContent('# Deploy'), sourceName: 'default'}},
        }),
      )

      await runUninstallSession(dir, (cli) => cli.waitForText('Continue?').pressKey(Y).waitForText(M.done))

      expect(existsSync(syncedFile)).toBe(false)
      expect(existsSync(crucibleDirPath(dir))).toBe(false)
    },
    TIMEOUT_MS,
  )

  for (const literal of ['.claude/skills/a\\b.md', 'notes/a\\b.md'])
    it.skipIf(process.platform === 'win32')(
      `refuses ambiguous POSIX backslash state before prompting or changing files: ${literal}`,
      async () => {
        const dir = getDir()
        await writeConfig(dir, buildConfigYaml({assistants: ['claude-code']}))
        const paths = await writeAmbiguousPair(dir, literal)
        await writeFile(
          join(dir, '.crucible', 'sync-state.json'),
          JSON.stringify({
            lastSync: '',
            files: {[literal]: {hash: hashContent('literal owned bytes'), sourceName: 'default'}},
          }),
        )
        const before = await snapshot(dir)

        const result = await runUninstallSession(dir, (cli) => cli.waitForText('Ambiguous tracked backslash path'))

        expect(result.exitCode).toBe(1)
        expect(await snapshot(dir)).toEqual(before)
        expect(await readNativePair(dir, paths)).toMatchObject({
          exitCode: 0,
          signal: null,
          timedOut: false,
          stdout: nativePairBytes,
        })
      },
      TIMEOUT_MS,
    )

  it(
    'refuses a symlink in the middle of a forge path before prompting or changing anything, leaving its target alone',
    async () => {
      const dir = join(getDir(), 'project')
      const outside = join(getDir(), 'outside')
      await writeConfig(dir, buildConfigYaml({assistants: ['cursor']}))
      for (const file of ['plugins/p/1.0.0/a.md', 'forge.lock', 'compile/manifest.json', 'logs/keep.jsonl']) {
        await mkdir(dirname(join(outside, file)), {recursive: true})
        await writeFile(join(outside, file), 'sentinel')
      }
      await symlink(outside, join(dir, '.crucible', 'forge'), process.platform === 'win32' ? 'junction' : 'dir')
      const synced = join(dir, '.claude', 'rules', 'deploy.md')
      await mkdir(dirname(synced), {recursive: true})
      await writeFile(synced, '# Deploy')
      await writeFile(
        join(dir, STATE_PATH),
        JSON.stringify({
          lastSync: '',
          files: {'.claude/rules/deploy.md': {hash: hashContent('# Deploy'), sourceName: 'default'}},
        }),
      )
      const before = await snapshot(outside)

      const result = await runCommand(dir, 'uninstall', ['--yes'])

      expect(result.exitCode).toBe(1)
      expect(result.output).toContain('symlink/reparse point below root')
      expect(await snapshot(outside)).toEqual(before)
      expect(existsSync(configFilePath(dir))).toBe(true)
      expect(existsSync(synced)).toBe(true)
    },
    TIMEOUT_MS,
  )
})

describe('forge uninstall keeps what was there before forge (#163)', () => {
  it(
    "keeps adopted droids and other tools' files after a global sync, and sync stops tracking an adopted droid its source drops",
    async () => {
      const home = getDir()
      const sourceDir = join(home, 'setup')
      const droids = join(home, '.factory', 'droids')
      const other = join(home, '.crucible', 'other-tool', 'data.json')
      await writeSourceTree(sourceDir, {agents: {'mine.md': '# Mine\n', 'old.md': '# Old\n', 'new.md': '# New\n'}})
      await mkdir(droids, {recursive: true})
      await writeFile(join(droids, 'mine.md'), '# Mine\n')
      await writeFile(join(droids, 'old.md'), '# Old\n')
      await mkdir(dirname(other), {recursive: true})
      await writeFile(other, '{}\n')
      await writeConfig(
        home,
        buildConfigYaml({assistants: ['droid'], localSource: {path: sourceDir}, sync: {keep_local: false}}),
      )
      const run = (...args: string[]) => runCommand(home, '--global', args, {HOME: home})

      expect((await run('sync')).exitCode).toBe(0)
      const state = JSON.parse(await readFile(join(home, STATE_PATH), 'utf8'))
      expect(state.files['.factory/droids/mine.md'].preexisting).toBe(true)
      expect(state.files['.factory/droids/old.md'].preexisting).toBe(true)
      expect(state.files['.factory/droids/new.md'].preexisting).toBeUndefined()

      await rm(join(sourceDir, 'agents', 'old.md'))
      const dropped = await run('sync')
      expect(dropped.exitCode).toBe(0)
      expect(dropped.output).toContain('.factory/droids/old.md  (removed from source; kept, it existed before forge)')
      expect(await readFile(join(droids, 'old.md'), 'utf8')).toBe('# Old\n')
      expect(JSON.parse(await readFile(join(home, STATE_PATH), 'utf8')).files['.factory/droids/old.md']).toBeUndefined()

      const uninstall = await run('uninstall', '--yes')
      expect(uninstall.exitCode).toBe(0)
      expect(uninstall.output).toContain(M.preexistingKept(['.factory/droids/mine.md']))
      expect(await readFile(join(droids, 'mine.md'), 'utf8')).toBe('# Mine\n')
      expect(await readFile(join(droids, 'old.md'), 'utf8')).toBe('# Old\n')
      expect(existsSync(join(droids, 'new.md'))).toBe(false)
      expect(existsSync(join(home, STATE_PATH))).toBe(false)
      expect(existsSync(configFilePath(home))).toBe(false)
      expect(await readFile(other, 'utf8')).toBe('{}\n')
      expect(uninstall.output).toMatch(/Kept files forge does not remove on uninstall: .*\.crucible\/other-tool\n/)
    },
    TIMEOUT_MS,
  )
})

describe('forge uninstall names the backups sync kept (#166)', () => {
  it(
    'keeps the .bak of a replaced local edit, names it, and ignores backups of untracked files',
    async () => {
      const dir = getDir()
      const sourceDir = join(dir, 'source')
      await writeSourceTree(sourceDir, {skills: {'deploy.md': '# Original'}})
      await writeConfig(dir, buildConfigYaml({assistants: ['claude-code'], localSource: {path: sourceDir}}))
      expect((await runCommand(dir, 'sync')).exitCode).toBe(0)
      const synced = join(dir, '.claude', 'skills', 'deploy.md')
      await writeFile(synced, '# User Modified')
      expect((await runCommand(dir, 'sync')).exitCode).toBe(0)
      const untracked = join(dir, '.claude', 'skills', 'mine.md.bak')
      await writeFile(untracked, 'mine')

      const result = await runCommand(dir, 'uninstall', ['--yes'])

      expect(result.exitCode).toBe(0)
      expect(result.output).toContain(M.backupsKept(['.claude/skills/deploy.md.bak']))
      expect(existsSync(synced)).toBe(false)
      expect(await readFile(`${synced}.bak`, 'utf8')).toBe('# User Modified')
      expect(await readFile(untracked, 'utf8')).toBe('mine')
    },
    TIMEOUT_MS,
  )
})
