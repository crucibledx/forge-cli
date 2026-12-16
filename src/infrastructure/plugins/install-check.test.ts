import {mkdir, writeFile} from 'node:fs/promises'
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
})
