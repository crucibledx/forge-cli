import {mkdir, realpath, symlink, writeFile} from 'node:fs/promises'
import {join, relative} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {PLUGIN_INSTALL_CHECKS, readDroidActivationRegistry, readDroidInstalledPlugins} from './install-check'

const record = (pluginId: string, scope = 'user') =>
  JSON.stringify({schemaVersion: 1, pluginId, entry: {scope, version: 'abc123', source: pluginId.split('@')[1]}})

describe('readDroidInstalledPlugins', () => {
  const dir = useTmpDir('droid-install-check')
  const registry = () => join(dir(), '.factory', 'plugins')
  const writeRecord = async (file: string, content: string) => {
    await mkdir(join(registry(), 'installed_plugins'), {recursive: true})
    await writeFile(join(registry(), 'installed_plugins', file), content)
  }

  it('is registered as the Droid install check', () => {
    expect(PLUGIN_INSTALL_CHECKS.droid).toBe(readDroidInstalledPlugins)
    expect(PLUGIN_INSTALL_CHECKS['claude-code']).toBeUndefined()
  })

  it('finds nothing when Droid has never started under this home', async () => {
    expect([...(await readDroidInstalledPlugins(dir()))]).toEqual([])
  })

  it('reads the plugin IDs of per-install records, user and project scope alike', async () => {
    await writeRecord('hello-crucible-forge-user-user-0a1b2c3d4e5f.json', record('hello@crucible-forge-user'))
    await writeRecord(
      'lint-crucible-forge-0123456789ab-project-ff.json',
      record('lint@crucible-forge-0123456789ab', 'project'),
    )
    expect([...(await readDroidInstalledPlugins(dir()))].sort()).toEqual([
      'hello@crucible-forge-user',
      'lint@crucible-forge-0123456789ab',
    ])
  })

  it('reads the legacy single registry file, skipping IDs with no install entry', async () => {
    await mkdir(registry(), {recursive: true})
    await writeFile(
      join(registry(), 'installed_plugins.json'),
      JSON.stringify({schemaVersion: 1, plugins: {'hello@crucible-forge-user': [{scope: 'user'}], 'gone@mkt': []}}),
    )
    expect([...(await readDroidInstalledPlugins(dir()))]).toEqual(['hello@crucible-forge-user'])
  })

  it('ignores records it cannot read instead of failing the sync', async () => {
    await writeRecord('broken.json', '{not json')
    await writeRecord('no-id.json', JSON.stringify({schemaVersion: 1, entry: {}}))
    await writeRecord('notes.txt', record('txt@mkt'))
    await mkdir(join(registry(), 'installed_plugins', 'dir.json'), {recursive: true})
    await writeFile(join(registry(), 'installed_plugins.json'), '[]')
    await writeRecord('hello.json', record('hello@crucible-forge-user'))
    expect([...(await readDroidInstalledPlugins(dir()))]).toEqual(['hello@crucible-forge-user'])
  })

  it.skipIf(process.platform === 'win32').each(['a FIFO', 'a link to a FIFO'])(
    'skips a legacy registry or record that is %s instead of blocking on it',
    async (kind) => {
      const outside = join(dir(), 'outside')
      await mkdir(outside, {recursive: true})
      // Opening a FIFO with no writer blocks, so a read that does not check the file type hangs the check.
      expect(Bun.spawnSync(['mkfifo', join(outside, 'fifo')]).exitCode).toBe(0)
      await writeRecord('hello.json', record('hello@crucible-forge-user'))
      for (const path of [join(registry(), 'installed_plugins.json'), join(registry(), 'installed_plugins', 'x.json')])
        if (kind === 'a FIFO') expect(Bun.spawnSync(['mkfifo', path]).exitCode).toBe(0)
        else await symlink(join(outside, 'fifo'), path)
      expect([...(await readDroidInstalledPlugins(dir()))]).toEqual(['hello@crucible-forge-user'])
    },
    5_000,
  )
})

describe('readDroidActivationRegistry', () => {
  const dir = useTmpDir('droid-activation-registry')
  const home = () => join(dir(), 'home')
  const registry = () => join(home(), '.factory', 'plugins')
  const roots = () => ({
    root: join(home(), '.crucible', 'forge', 'marketplaces', 'crucible-forge-user'),
    cacheRoot: join(home(), '.crucible', 'forge', 'plugins'),
  })
  const write = async (sub: string, file: string, content: unknown) => {
    await mkdir(join(registry(), sub), {recursive: true})
    await writeFile(join(registry(), sub, file), typeof content === 'string' ? content : JSON.stringify(content))
  }
  const marketplace = (name: string, path: string) => ({
    name,
    entry: {source: {source: 'local', path}, installLocation: path, lastUpdated: 'now', autoUpdate: false},
  })
  const install = (pluginId: string, scope = 'user') => ({
    pluginId,
    entry: {scope, installPath: '/x', version: 'mxrx6vx1'},
  })

  it('finds nothing when Droid has never started under this home', async () => {
    expect(await readDroidActivationRegistry(home(), roots())).toEqual({
      marketplacePath: null,
      installed: [],
      duplicates: [],
    })
  })

  it("reads forge's marketplace record with symlinks resolved, and only user-scope installs from it", async () => {
    await mkdir(roots().root, {recursive: true})
    await symlink(roots().root, join(dir(), 'linked-root'), 'junction')
    await write(
      'known_marketplaces',
      'crucible-forge-user-0a1b.json',
      marketplace('crucible-forge-user', join(dir(), 'linked-root')),
    )
    await write('installed_plugins', 'a.json', install('alpha@crucible-forge-user'))
    await write('installed_plugins', 'b.json', install('beta@crucible-forge-user', 'project'))
    await write('installed_plugins', 'c.json', install('gamma@factory-loop'))
    await write('installed_plugins', 'd.json', '{not json')
    const read = await readDroidActivationRegistry(home(), roots())
    expect(read.marketplacePath).toBe(await realpath(roots().root))
    expect(read.installed).toEqual(['alpha'])
  })

  it('compares a deleted root by its absolute path, with symlinks in its existing ancestors resolved', async () => {
    await write('known_marketplaces', 'm.json', marketplace('crucible-forge-user', roots().root))
    const expected = join(await realpath(dir()), relative(dir(), roots().root))
    expect((await readDroidActivationRegistry(home(), roots())).marketplacePath).toBe(expected)
    await symlink(dir(), join(dir(), 'linked'), 'junction')
    const linked = join(dir(), 'linked', relative(dir(), roots().root))
    await write('known_marketplaces', 'm.json', marketplace('crucible-forge-user', linked))
    expect((await readDroidActivationRegistry(home(), roots())).marketplacePath).toBe(expected)
  })

  it('reads the legacy installed_plugins.json, user-scope entries only', async () => {
    await mkdir(registry(), {recursive: true})
    await writeFile(
      join(registry(), 'installed_plugins.json'),
      JSON.stringify({
        plugins: {
          'alpha@crucible-forge-user': [{scope: 'project'}, {scope: 'user'}],
          'beta@crucible-forge-user': [{scope: 'project'}],
        },
      }),
    )
    expect((await readDroidActivationRegistry(home(), roots())).installed).toEqual(['alpha'])
  })

  it("names marketplace records of another name at forge's cache root or Droid-only root", async () => {
    await mkdir(roots().cacheRoot, {recursive: true})
    await write('known_marketplaces', 'plugins.json', marketplace('plugins', roots().cacheRoot))
    await write('known_marketplaces', 'other.json', marketplace('factory-loop', join(dir(), 'elsewhere')))
    const read = await readDroidActivationRegistry(home(), roots())
    expect(read.duplicates).toEqual([{name: 'plugins', path: await realpath(roots().cacheRoot)}])
    expect(read.marketplacePath).toBeNull()
  })
})
