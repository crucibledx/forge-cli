import {realpath} from 'node:fs/promises'
import {join, relative} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {afterEach, beforeEach, describe, expect, it, spyOn} from 'bun:test'

import type {ProjectConfig} from '@domain/config/types'
import {transactionIO} from '@infrastructure/fs/transaction'
import {pluginManifest} from '@e2e/fixtures/plugin-packages'
import {writeSourceTree} from '@e2e/fixtures/sources'

import {runSyncWithDependencies} from './handler'

const getDir = useTmpDir('sync-plugin-commit-order')
const CACHE = '.crucible/plugins'
const CATALOGS = [`${CACHE}/.factory-plugin/marketplace.json`, `${CACHE}/.claude-plugin/marketplace.json`]
const SETTINGS = ['.factory/settings.local.json', '.claude/settings.local.json']

interface Step {
  op: 'write' | 'delete'
  path: string
}

beforeEach(() => {
  spyOn(console, 'log').mockImplementation(() => {})
  spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
  ;(console.log as unknown as {mockRestore: () => void}).mockRestore()
  ;(process.stdout.write as unknown as {mockRestore: () => void}).mockRestore()
})

const writePlugin = (dir: string, name: string, version: string) =>
  writeSourceTree(dir, {
    'plugin.json': pluginManifest(name, version),
    skills: {[name]: {'SKILL.md': `---\nname: ${name}\ndescription: Say ${name}.\n---\n\n${name} ${version}\n`}},
  })

/** A project syncing two plugins to both plugin harnesses, recording every commit step in order. */
async function project() {
  const root = getDir()
  await writePlugin(join(root, 'src', 'hello'), 'hello', '1.0.0')
  await writePlugin(join(root, 'src', 'greet'), 'greet', '1.0.0')
  const config: ProjectConfig = {
    version: '1',
    sources: [],
    harnesses: [
      {id: 'droid', enabled: true},
      {id: 'claude-code', enabled: true},
    ],
    plugins: ['hello', 'greet'].map((name) => ({name, source: {type: 'local', path: join(root, 'src', name)}})),
  }
  const context = {projectRoot: root, projectConfig: config, hasProjectConfig: true}
  const real = await realpath(root)
  const steps: Step[] = []
  const record = (op: Step['op'], path: string) => steps.push({op, path: relative(real, path).replaceAll('\\', '/')})
  const transaction = {
    ...transactionIO,
    replace: async (...args: Parameters<typeof transactionIO.replace>) => {
      await transactionIO.replace(...args)
      record('write', args[1])
    },
    unlink: async (...args: Parameters<typeof transactionIO.unlink>) => {
      await transactionIO.unlink(...args)
      record('delete', String(args[0]))
    },
  }
  const sync = async () => {
    steps.length = 0
    await runSyncWithDependencies(
      {dryRun: false, verbose: false, silent: true},
      {
        io: {resolveProjectRoot: () => root, buildContext: async () => context},
        reports: {
          writeReport: async () => {},
          rotate: async () => {},
          readLatest: async () => null,
          readHistory: async () => [],
          getReportDir: () => root,
        },
        transaction,
      },
    )
    return [...steps]
  }
  return {root, sync}
}

/** The cache-relative plugin trees a catalog points at, read from the catalog this run wrote. */
const catalogSources = async (root: string, catalog: string): Promise<string[]> => {
  const parsed = JSON.parse(await Bun.file(join(root, catalog)).text()) as {plugins: {source: string}[]}
  return parsed.plugins.map((plugin) => join(CACHE, plugin.source).replaceAll('\\', '/') + '/')
}

const indexOf = (steps: Step[], op: Step['op'], path: string) =>
  steps.findIndex((step) => step.op === op && step.path === path)

/** Every catalog lands after each file of every tree it lists, and before any settings file that enables it. */
const expectCatalogOrder = async (root: string, steps: Step[], {settingsWritten}: {settingsWritten: boolean}) => {
  for (const catalog of CATALOGS) {
    const at = indexOf(steps, 'write', catalog)
    expect(at).toBeGreaterThan(-1)
    const trees = await catalogSources(root, catalog)
    expect(trees.length).toBe(2)
    for (const tree of trees) {
      const files = steps.flatMap((step, index) => (step.op === 'write' && step.path.startsWith(tree) ? [index] : []))
      expect(files.length).toBeGreaterThan(0)
      expect(Math.max(...files)).toBeLessThan(at)
    }
    for (const settings of SETTINGS) {
      const enabledAt = indexOf(steps, 'write', settings)
      if (settingsWritten) expect(enabledAt).toBeGreaterThan(at)
      // Unchanged plugin IDs leave the settings untouched; nothing may enable a plugin ahead of its catalog.
      else expect(enabledAt).toBe(-1)
    }
  }
}

describe('forge sync plugin commit order', () => {
  it('writes each catalog after the plugin trees it lists and before the settings that enable them', async () => {
    const {root, sync} = await project()
    await expectCatalogOrder(root, await sync(), {settingsWritten: true})
  })

  it('on an upgrade, writes the new trees before the catalog and deletes the old trees after it', async () => {
    const {root, sync} = await project()
    await sync()
    await writePlugin(join(root, 'src', 'hello'), 'hello', '1.0.1')
    await writePlugin(join(root, 'src', 'greet'), 'greet', '1.0.1')
    const steps = await sync()
    for (const [catalog, harness] of [
      [CATALOGS[0], 'droid'],
      [CATALOGS[1], 'claude-code'],
    ])
      expect((await catalogSources(root, catalog)).sort()).toEqual(
        ['greet', 'hello'].map((name) => `${CACHE}/${name}/1.0.1/${harness}/`),
      )
    await expectCatalogOrder(root, steps, {settingsWritten: false})
    const deletes = steps.flatMap((step, index) =>
      step.op === 'delete' && /\/(hello|greet)\/1\.0\.0\//.test(step.path) ? [index] : [],
    )
    expect(deletes.length).toBeGreaterThan(0)
    const lastCatalog = Math.max(...CATALOGS.map((catalog) => indexOf(steps, 'write', catalog)))
    expect(Math.min(...deletes)).toBeGreaterThan(lastCatalog)
  })
})
