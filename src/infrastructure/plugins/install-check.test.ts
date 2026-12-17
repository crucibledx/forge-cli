import {mkdir, symlink, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {PLUGIN_INSTALL_CHECKS, readDroidInstalledPlugins} from './install-check'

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
