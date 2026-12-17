import {lstat, readdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'

import type {PluginHarnessId} from '@domain/plugins'
import {PLUGIN_HARNESSES} from '@domain/plugins'

/** The plugin IDs (`<name>@<marketplace>`) a harness records as installed, read from its own files under home. */
export type PluginInstallCheck = (home: string) => Promise<ReadonlySet<string>>

const readJson = async (path: string): Promise<unknown> => {
  try {
    // Regular files only, links not followed: opening a FIFO or device under the user's home would block or misread.
    if (!(await lstat(path)).isFile()) return undefined
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Droid keeps one record per install in `~/.factory/plugins/installed_plugins/*.json` (`{pluginId, entry}`), for
 * project-scope installs too, and older versions keep them all in `installed_plugins.json`
 * (`{plugins: {<pluginId>: entry[]}}`). A missing or unreadable record counts as not installed: the check only reads
 * and never fails a sync.
 */
export async function readDroidInstalledPlugins(home: string): Promise<ReadonlySet<string>> {
  const registry = join(home, '.factory', 'plugins')
  const ids = new Set<string>()
  const recordDir = join(registry, 'installed_plugins')
  const records = await readdir(recordDir, {withFileTypes: true}).catch(() => [])
  for (const record of records.filter((entry) => entry.isFile() && entry.name.endsWith('.json'))) {
    const content = await readJson(join(recordDir, record.name))
    if (isRecord(content) && typeof content.pluginId === 'string') ids.add(content.pluginId)
  }
  const legacy = await readJson(join(registry, 'installed_plugins.json'))
  if (isRecord(legacy) && isRecord(legacy.plugins))
    for (const [id, entries] of Object.entries(legacy.plugins))
      if (Array.isArray(entries) && entries.length) ids.add(id)
  return ids
}

/**
 * Keyed by harness: a harness that may leave a settings-declared plugin uninstalled gets a read-only check of its own
 * plugin registry after sync. Forge never runs the harness CLI to install it (spec 0003 §5).
 */
export const PLUGIN_INSTALL_CHECKS: Readonly<Partial<Record<PluginHarnessId, PluginInstallCheck>>> = {
  [PLUGIN_HARNESSES.DROID]: readDroidInstalledPlugins,
}
