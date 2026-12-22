/**
 * The Codex-only marketplace root in the sync plan (spec 0008 §5): 0008-AC-7 (planner half) and 0008-AC-27.
 */
import {mkdir, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import type {PluginConfig} from '@domain/plugins'
import {CODEX_CATALOG, CODEX_ROOT, PLUGIN_CACHE_DIRS} from '@infrastructure/plugins'
import {CODEX_TARGET_DIR} from '@e2e/fixtures/plugin-packages'

import type {PluginPlan} from './plugins'
import {planPlugins} from './plugins'

const dir = useTmpDir('codex-root-plan')
const home = () => join(dir(), 'home')
const codexHome = () => join(dir(), 'codex')
const target: PluginConfig = {name: 'codex-target', source: {type: 'local', path: CODEX_TARGET_DIR}}
const ALL = ['droid', 'claude-code', 'codex']

const plan = (plugins: PluginConfig[] = [target], enabled = ALL) =>
  planPlugins({
    root: home(),
    home: home(),
    scope: 'user',
    plugins,
    enabled: new Set(enabled),
    hasExecutable: () => true,
    codexHome: codexHome(),
  })
const commit = async ({files, prune}: PluginPlan) => {
  for (const file of files) {
    await mkdir(join(home(), file.path, '..'), {recursive: true})
    await writeFile(join(home(), file.path), file.content)
  }
  for (const path of prune) await rm(join(home(), path), {force: true})
}
const under = (prefix: string, paths: string[]) =>
  paths.filter((path) => path.startsWith(prefix + '/')).map((path) => path.slice(prefix.length + 1))
const posix = (path: string) => path.replaceAll('\\', '/')
const root = posix(CODEX_ROOT)
const filePaths = (result: PluginPlan) => result.files.map((file) => posix(file.path))
const content = (result: PluginPlan, path: string) => {
  const found = result.files.find((file) => posix(file.path) === path)
  return found && Buffer.from(found.content).toString('utf8')
}
const registerRoot = async (source = join(home(), CODEX_ROOT)) => {
  await mkdir(codexHome(), {recursive: true})
  await writeFile(
    join(codexHome(), 'config.toml'),
    `[marketplaces.crucible-forge-user]\nsource_type = "local"\nsource = ${JSON.stringify(source)}\n`,
  )
}

describe('0008-AC-7 the Codex-only root in the plan', () => {
  it('holds exactly the catalog and a byte copy of each Codex tree; the cache root has no .agents/', async () => {
    await mkdir(home(), {recursive: true})
    const result = await plan()
    const cache = posix(PLUGIN_CACHE_DIRS.user)
    const tree = `${cache}/codex-target/1.0.0/codex`
    const treeFiles = under(tree, filePaths(result))
    expect(treeFiles.length).toBeGreaterThan(0)
    expect(under(root, filePaths(result)).sort()).toEqual(
      [CODEX_CATALOG, ...treeFiles.map((path) => `codex-target/1.0.0/${path}`)].sort(),
    )
    for (const path of treeFiles)
      expect(content(result, `${root}/codex-target/1.0.0/${path}`)).toBe(content(result, `${tree}/${path}`))
    expect(JSON.parse(content(result, `${root}/${CODEX_CATALOG}`)!)).toEqual({
      name: 'crucible-forge-user',
      interface: {displayName: 'Crucible Forge'},
      plugins: [{name: 'codex-target', source: {source: 'local', path: './codex-target/1.0.0'}}],
    })
    expect(under(cache, filePaths(result)).some((path) => path.startsWith('.agents/'))).toBe(false)
  })

  it('leaves the Claude Code and Droid catalogs as they are without Codex', async () => {
    await mkdir(home(), {recursive: true})
    const withCodex = await plan()
    const without = await plan([target], ['droid', 'claude-code'])
    expect(under(root, filePaths(without))).toEqual([])
    for (const catalog of ['.claude-plugin/marketplace.json', '.factory-plugin/marketplace.json']) {
      const path = `${posix(PLUGIN_CACHE_DIRS.user)}/${catalog}`
      expect(content(withCodex, path)).toBeDefined()
      expect(content(withCodex, path)).toBe(content(without, path))
    }
  })
})

describe('0008-AC-27 the root without plugins for Codex', () => {
  const copies = (result: PluginPlan) => under(root, result.prune.map(posix))

  it('stays with an empty catalog while Codex registers it, and goes once nothing does', async () => {
    await mkdir(home(), {recursive: true})
    await commit(await plan())
    await registerRoot()
    const registered = await plan([])
    expect(under(root, filePaths(registered))).toEqual([CODEX_CATALOG])
    expect(JSON.parse(content(registered, `${root}/${CODEX_CATALOG}`)!).plugins).toEqual([])
    expect(copies(registered).length).toBeGreaterThan(0)
    expect(copies(registered).every((path) => path.startsWith('codex-target/1.0.0/'))).toBe(true)
    await commit(registered)

    await rm(join(codexHome(), 'config.toml'))
    const unregistered = await plan([])
    expect(under(root, filePaths(unregistered))).toEqual([])
    expect(copies(unregistered)).toEqual([CODEX_CATALOG])
  })

  it('is removed when Codex registers another path, and kept while config.toml cannot be read', async () => {
    await mkdir(home(), {recursive: true})
    await commit(await plan())
    await registerRoot(join(dir(), 'elsewhere'))
    expect(under(root, filePaths(await plan([])))).toEqual([])
    await writeFile(join(codexHome(), 'config.toml'), '[marketplaces\n')
    expect(under(root, filePaths(await plan([])))).toEqual([CODEX_CATALOG])
  })

  it('is kept untouched while Codex is disabled', async () => {
    await mkdir(home(), {recursive: true})
    await commit(await plan())
    const disabled = await plan([target], ['droid', 'claude-code'])
    expect(under(root, filePaths(disabled))).toEqual([])
    expect(copies(disabled)).toEqual([])
  })
})
