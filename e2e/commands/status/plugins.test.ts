/**
 * E2E tests for plugins in `forge status` and `forge health` (spec 0003 §7, AC-20): each locked plugin with its
 * version, source and per-harness delivery, and drift between lock, cache and harness settings, including
 * keyed-merge drift.
 */

import {mkdir, readFile, realpath, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {formatOwnedKey, hashOwnedValue} from '@infrastructure/config/keyed-merge'
import {MARKETPLACE_CATALOGS} from '@infrastructure/plugins'
import {buildConfigYaml, writeConfig, writeSourceTree} from '@e2e/fixtures'
import {pluginManifest} from '@e2e/fixtures/plugin-packages'
import {runCommand, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-status-plugins')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'))
const writeJson = (path: string, value: unknown) => writeFile(path, JSON.stringify(value, null, 2) + '\n')
const key = (...path: string[]) => formatOwnedKey({kind: 'member', path})

/** A project that synced a local `hello` plugin to Droid and Claude Code, with a HOME of its own. */
async function synced() {
  const dir = getDir()
  const proj = join(dir, 'proj')
  const home = join(dir, 'home')
  const plugin = join(dir, 'hello')
  await mkdir(home, {recursive: true})
  await writeSourceTree(plugin, {
    'plugin.json': pluginManifest('hello', '1.0.0'),
    skills: {hello: {'SKILL.md': '---\nname: hello\ndescription: Say hello.\n---\n\nHello\n'}},
  })
  await writeConfig(
    proj,
    buildConfigYaml({assistants: ['droid', 'claude-code']}) +
      `plugins:\n  - name: hello\n    source: {type: local, path: ${JSON.stringify(plugin)}}\n`,
  )
  const run = (command: string, args: string[] = []) => runCommand(proj, command, args, {HOME: home})
  const sync = await run('sync')
  expect(sync.exitCode).toBe(0)
  const lock = await readJson(join(proj, '.crucible/forge.lock'))
  const marketplace = Object.keys(
    (await readJson(join(proj, '.factory/settings.local.json'))).extraKnownMarketplaces,
  )[0]
  const version = (harness: string) => lock.plugins[0].emitted?.[harness] ?? '1.0.0'
  return {proj, home, plugin, run, marketplace, version, id: `hello@${marketplace}`}
}

describe('forge status and forge health report plugins (0003 AC-20)', () => {
  it('list each locked plugin with its source and delivery, and no drift right after a sync', async () => {
    const {home, plugin, run, marketplace, version, id} = await synced()
    const status = await run('status')
    expect(status.exitCode).toBe(0)
    const lines = status.output.split('\n').map((line) => line.trim())
    const start = lines.indexOf(`Plugins (project scope, marketplace ${marketplace}):`)
    expect(start).toBeGreaterThan(-1)
    expect(lines.slice(start + 1, start + 6)).toEqual([
      `hello 1.0.0 from local ${plugin}`,
      `Claude Code: ${id} ${version('claude-code')}`,
      `Droid: ${id} ${version('droid')}`,
      '⚠ Droid has not installed it yet; start Droid and check again',
      '✓ Plugins match the lock ✓',
    ])
    expect((await run('health')).output).toContain('Plugins:          1 locked, no drift')

    // The read-only Droid registry check (#129).
    await mkdir(join(home, '.factory/plugins/installed_plugins'), {recursive: true})
    await writeJson(join(home, '.factory/plugins/installed_plugins/hello.json'), {pluginId: id, entry: {}})
    const installed = await run('status')
    expect(installed.output).toContain(`Droid: ${id} ${version('droid')}, installed`)
    expect(installed.output).not.toContain('has not installed it')
  })

  it('report seeded drift between lock, cache and harness settings, and a forced sync clears it', async () => {
    const {proj, run, marketplace, version, id} = await synced()
    const cache = '.crucible/plugins'
    // Cache: one tree edited, one removed.
    const droidTree = `${cache}/hello/${version('droid')}/droid`
    const claudeTree = `${cache}/hello/${version('claude-code')}/claude-code`
    await writeFile(join(proj, droidTree, 'skills/hello/SKILL.md'), 'edited\n')
    await rm(join(proj, claudeTree), {recursive: true})
    // Settings: a key changed outside forge, and one removed.
    const droidSettings = join(proj, '.factory/settings.local.json')
    const droid = await readJson(droidSettings)
    droid.enabledPlugins[id] = false
    await writeJson(droidSettings, droid)
    const claudeSettings = join(proj, '.claude/settings.local.json')
    const claude = await readJson(claudeSettings)
    delete claude.extraKnownMarketplaces[marketplace]
    await writeJson(claudeSettings, claude)

    const expected = [
      `hello: ${claudeTree} is missing from the cache`,
      `hello: ${droidTree} does not match the lock`,
      `hello: .factory/settings.local.json: ${key('enabledPlugins', id)} was changed outside forge`,
      `.claude/settings.local.json: ${key('extraKnownMarketplaces', marketplace)} is missing`,
    ]
    const status = await run('status')
    expect(status.exitCode).toBe(0)
    for (const line of expected) expect(status.output).toContain(line.replace(/^hello: /, ''))
    expect(status.output).toContain('4 plugin drift item(s). Run `forge sync` to restore them')
    const health = await run('health')
    expect(health.output).toContain('Plugins:          1 locked, 4 drift item(s)')
    for (const line of expected) expect(health.output).toContain(line)

    expect((await run('sync', ['--force'])).exitCode).toBe(0)
    expect((await run('status')).output).toContain('Plugins match the lock ✓')
    expect((await run('health')).output).toContain('Plugins:          1 locked, no drift')
  })

  it('report keys that no longer match the lock, and keys the lock no longer names', async () => {
    const {proj, run, marketplace, id} = await synced()
    const root = await realpath(proj)
    // A value forge wrote (state hash matches) that differs from what the lock implies now.
    const stale = {source: {source: 'local', path: join(root, 'elsewhere')}}
    const droidSettings = join(proj, '.factory/settings.local.json')
    const droid = await readJson(droidSettings)
    droid.extraKnownMarketplaces[marketplace] = stale
    await writeJson(droidSettings, droid)
    const statePath = join(proj, '.crucible/sync-state.json')
    const state = await readJson(statePath)
    state.files['.factory/settings.local.json'].ownedKeys[key('extraKnownMarketplaces', marketplace)] =
      hashOwnedValue(stale)
    await writeJson(statePath, state)
    // The lock renames the plugin: its old enabledPlugins keys are no longer implied, the new ones are missing.
    const lockPath = join(proj, '.crucible/forge.lock')
    const lock = await readJson(lockPath)
    lock.plugins[0].name = 'hullo'
    await writeJson(lockPath, lock)

    const output = (await run('status')).output
    expect(output).toContain(
      `.factory/settings.local.json: ${key('extraKnownMarketplaces', marketplace)} does not match the lock`,
    )
    for (const file of ['.factory/settings.local.json', '.claude/settings.local.json']) {
      expect(output).toContain(`${file}: ${key('enabledPlugins', `hullo@${marketplace}`)} is missing`)
      expect(output).toContain(`${file}: ${key('enabledPlugins', id)} is not in the lock`)
    }
  })
  it('report a catalog that no longer lists the plugin, and a settings file it cannot read', async () => {
    const {proj, run, version} = await synced()
    const catalog = `.crucible/plugins/${MARKETPLACE_CATALOGS.droid}`
    await writeJson(join(proj, catalog), {name: 'x', owner: {name: 'x'}, plugins: []})
    await writeFile(join(proj, '.claude/settings.local.json'), '{not json')

    const output = (await run('health')).output
    expect(output).toContain(`hello: ${catalog} does not list it at its locked version`)
    expect(output).toContain('.claude/settings.local.json could not be read for plugin keys')
    expect(output).not.toContain(`${version('droid')}/droid is missing`)
  })
  it('report a missing cache root as drift, as in a fresh checkout', async () => {
    const {proj, run, version} = await synced()
    await rm(join(proj, '.crucible/plugins'), {recursive: true})

    const status = await run('status')
    expect(status.exitCode).toBe(0)
    expect(status.output).toContain('hello 1.0.0 from local')
    expect(status.output).not.toContain('could not be read')
    const missing = [
      `.crucible/plugins/hello/${version('claude-code')}/claude-code is missing from the cache`,
      `.crucible/plugins/hello/${version('droid')}/droid is missing from the cache`,
      `.crucible/plugins/${MARKETPLACE_CATALOGS['claude-code']} does not list it at its locked version`,
      `.crucible/plugins/${MARKETPLACE_CATALOGS.droid} does not list it at its locked version`,
    ]
    for (const line of missing) expect(status.output).toContain(line)
    const health = await run('health')
    expect(health.output).toContain('Plugins:          1 locked, 4 drift item(s)')
    for (const line of missing) expect(health.output).toContain(`hello: ${line}`)
  })

  it('count forge keys left behind by an empty lock as drift', async () => {
    const {proj, run, marketplace, id} = await synced()
    const lockPath = join(proj, '.crucible/forge.lock')
    await writeJson(lockPath, {...(await readJson(lockPath)), plugins: []})

    const health = await run('health')
    expect(health.output).toContain('Plugins:          0 locked, 4 drift item(s)')
    for (const file of ['.factory/settings.local.json', '.claude/settings.local.json']) {
      expect(health.output).toContain(`${file}: ${key('enabledPlugins', id)} is not in the lock`)
      expect(health.output).toContain(`${file}: ${key('extraKnownMarketplaces', marketplace)} is not in the lock`)
    }
  })
})
