import {lstat, readdir, readFile, realpath} from 'node:fs/promises'
import {basename, dirname, join, resolve} from 'node:path'

import type {DroidRegistry, PluginHarnessId} from '@domain/plugins'
import {PLUGIN_HARNESSES, USER_MARKETPLACE} from '@domain/plugins'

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

/**
 * Resolves symlinks in `path`. A path that does not exist (a root deleted by hand, or not written yet) resolves its
 * deepest existing ancestor and keeps the rest, so a symlinked home still compares equal.
 */
export async function resolvedPath(path: string): Promise<string> {
  const absolute = resolve(path)
  const real = await realpath(absolute).catch(() => null)
  if (real !== null) return real
  const parent = dirname(absolute)
  return parent === absolute ? absolute : join(await resolvedPath(parent), basename(absolute))
}

/** Droid's registry as the CLI activation step reads it (spec 0003 §5), plus what the duplicate warning needs. */
export interface DroidActivationRegistry extends DroidRegistry {
  /** Marketplace records of another name whose path resolves to forge's cache root or Droid-only root. */
  duplicates: Array<{name: string; path: string}>
}

const marketplaceRecord = (content: unknown): {name: string; path: string} | undefined => {
  if (!isRecord(content) || typeof content.name !== 'string' || !isRecord(content.entry)) return undefined
  const source = content.entry.source
  if (!isRecord(source) || typeof source.path !== 'string') return undefined
  return {name: content.name, path: source.path}
}

const userScoped = (entry: unknown) => isRecord(entry) && entry.scope === 'user'

/**
 * Reads Droid's marketplace records (`known_marketplaces/*.json`) and its user-scope install records from
 * `crucible-forge-user`, comparing paths with symlinks resolved on both sides. Unreadable records count as absent,
 * like the #129 check: the step decides from what Droid will act on.
 */
export async function readDroidActivationRegistry(
  home: string,
  roots: {root: string; cacheRoot: string},
): Promise<DroidActivationRegistry> {
  const registry = join(home, '.factory', 'plugins')
  const forgeRoots = new Set([await resolvedPath(roots.root), await resolvedPath(roots.cacheRoot)])
  let marketplacePath: string | null = null
  const duplicates: DroidActivationRegistry['duplicates'] = []
  for (const content of await readRecords(join(registry, 'known_marketplaces'))) {
    const record = marketplaceRecord(content)
    if (!record) continue
    const path = await resolvedPath(record.path)
    if (record.name === USER_MARKETPLACE) marketplacePath ??= path
    else if (forgeRoots.has(path)) duplicates.push({name: record.name, path})
  }
  const installed = new Set<string>()
  const suffix = `@${USER_MARKETPLACE}`
  const add = (id: string) => {
    if (id.endsWith(suffix) && id.length > suffix.length) installed.add(id.slice(0, -suffix.length))
  }
  for (const content of await readRecords(join(registry, 'installed_plugins')))
    if (isRecord(content) && typeof content.pluginId === 'string' && userScoped(content.entry)) add(content.pluginId)
  const legacy = await readJson(join(registry, 'installed_plugins.json'))
  if (isRecord(legacy) && isRecord(legacy.plugins))
    for (const [id, entries] of Object.entries(legacy.plugins))
      if (Array.isArray(entries) && entries.some(userScoped)) add(id)
  return {marketplacePath, installed: [...installed].sort(), duplicates}
}

async function readRecords(dir: string): Promise<unknown[]> {
  const entries = await readdir(dir, {withFileTypes: true}).catch(() => [])
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json')).map((entry) => entry.name)
  return Promise.all(files.sort().map((name) => readJson(join(dir, name))))
}
