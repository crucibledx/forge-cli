import {existsSync} from 'node:fs'
import {readdir, rmdir} from 'node:fs/promises'
import {dirname, join, relative} from 'node:path'

import type {DeliveredFiles, PluginFile, PluginLock, PluginLockEntry, PluginScope} from '@domain/plugins'
import {hashPluginFiles, PLUGIN_SCOPES} from '@domain/plugins'

import {PluginCacheError} from './errors'
import {readPluginFiles} from './files'
import {PLUGIN_NAME} from './manifest'
import {CODEX_ROOT, codexRootDir, MARKETPLACE_CATALOGS} from './marketplace'

/** Relative to the project root (project scope) or home (user scope). Never committed: the lock is the truth. */
export const PLUGIN_CACHE_DIRS: Record<PluginScope, string> = {
  [PLUGIN_SCOPES.PROJECT]: join('.crucible', 'plugins'),
  [PLUGIN_SCOPES.USER]: join('.crucible', 'forge', 'plugins'),
}
export const CACHE_GITIGNORE: PluginFile = {path: '.gitignore', content: Buffer.from('*\n')}
const SOURCE_DIR = 'source'

/** Beside a harness's plugin directory: the rule files delivered outside it, which its `outputs` hash also covers. */
const rulesDir = (harness: string) => `${harness}.rules`

/**
 * Files to write under the cache root: the package copy, each harness's emitted plugin directory and the rule files
 * delivered beside it.
 */
export function pluginCacheFiles(
  entry: PluginLockEntry,
  files: PluginFile[],
  outputs: Record<string, DeliveredFiles>,
): PluginFile[] {
  const base = `${entry.name}/${entry.version}`
  return [
    CACHE_GITIGNORE,
    ...files.map((file) => ({...file, path: `${base}/${SOURCE_DIR}/${file.path}`})),
    // A compiled harness tree lives at the emitted version; the source copy stays at the source version (§5).
    ...Object.entries(outputs).flatMap(([harness, delivered]) => {
      const dir = `${entry.name}/${entry.emitted?.[harness] ?? entry.version}`
      return [
        ...delivered.plugin.map((file) => ({...file, path: `${dir}/${harness}/${file.path}`})),
        ...(delivered.claudeRules ?? []).map((file) => ({...file, path: `${dir}/${rulesDir(harness)}/${file.path}`})),
      ]
    }),
  ]
}

/** The cached package copy for a lock entry, or null on a miss or when it no longer matches `contentHash`. */
export async function readCachedPlugin(cacheRoot: string, entry: PluginLockEntry): Promise<PluginFile[] | null> {
  const dir = join(cacheRoot, entry.name, entry.version, SOURCE_DIR)
  if (!existsSync(dir)) return null
  const files = await readPluginFiles(dir).catch(() => null)
  return files && hashPluginFiles(files) === entry.contentHash ? files : null
}

/**
 * The cached delivered files of one harness for a lock entry (at its emitted version): the plugin directory and the
 * rule files beside it, or null when the directory is missing or either is unreadable. No rules directory means no
 * rule files. The caller verifies the result against the locked `outputs` hash.
 */
export async function readCachedOutput(
  cacheRoot: string,
  entry: PluginLockEntry,
  harness: string,
): Promise<DeliveredFiles | null> {
  const base = join(cacheRoot, entry.name, entry.emitted?.[harness] ?? entry.version)
  const dir = join(base, harness)
  if (!existsSync(dir)) return null
  const plugin = await readPluginFiles(dir).catch(() => null)
  const rules = join(base, rulesDir(harness))
  const claudeRules = existsSync(rules) ? await readPluginFiles(rules).catch(() => null) : []
  return plugin && claudeRules && {plugin, ...(claudeRules.length ? {claudeRules} : {})}
}

/** A plugin's copy under the Codex-only root in `home` (spec 0008 §5); null when it is missing or unreadable. */
export async function readCodexRootCopy(home: string, entry: PluginLockEntry): Promise<PluginFile[] | null> {
  const dir = join(home, CODEX_ROOT, codexRootDir(entry))
  return existsSync(dir) ? readPluginFiles(dir).catch(() => null) : null
}

/**
 * Cache directories (`<name>` or `<name>/<version>`) that no lock entry references. Only plugin-name directories
 * count, so the marketplace catalogs (`.claude-plugin/`, `.factory-plugin/`) beside them are never pruned.
 */
export async function unreferencedCacheDirs(cacheRoot: string, lock: PluginLock): Promise<string[]> {
  const list = async (dir: string) =>
    (await readdir(dir, {withFileTypes: true}).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name)
  const stale: string[] = []
  for (const name of (await list(cacheRoot)).filter((dir) => PLUGIN_NAME.test(dir))) {
    const entry = lock.plugins.find((plugin) => plugin.name === name)
    if (!entry) stale.push(name)
    else {
      // Pruning keeps every source and emitted version the lock names (spec 0005 §5).
      const kept = new Set([entry.version, ...Object.values(entry.emitted ?? {})])
      for (const version of await list(join(cacheRoot, name))) if (!kept.has(version)) stale.push(`${name}/${version}`)
    }
  }
  return stale
}

/**
 * Relative paths of the forge-managed files under a cache root: plugin directories, the marketplace catalogs and the
 * cache .gitignore. A missing root is an empty cache; any other read failure aborts with a PluginCacheError so a
 * half-readable cache can never look empty and be pruned or skipped over. `catalogs` names the catalogs a root
 * holds; the Codex-only root has its own.
 */
export async function listCacheFiles(
  cacheRoot: string,
  catalogs: readonly string[] = Object.values(MARKETPLACE_CATALOGS),
): Promise<string[]> {
  const entries = await readdir(cacheRoot, {withFileTypes: true, recursive: true}).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw new PluginCacheError(cacheRoot, error.message)
    },
  )
  const managed = new Set<string>([...catalogs, CACHE_GITIGNORE.path])
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(cacheRoot, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .filter((path) => managed.has(path) || (path.includes('/') && PLUGIN_NAME.test(path.split('/')[0])))
    .sort()
}

/** Removes the directories a prune emptied, deepest first; a directory that still holds anything stays. */
export async function removeEmptyCacheDirs(cacheRoot: string, removed: readonly string[]): Promise<void> {
  const dirs = new Set<string>()
  for (const path of removed) for (let dir = dirname(path); dir !== '.' && dir !== ''; dir = dirname(dir)) dirs.add(dir)
  for (const dir of [...dirs].sort((a, b) => b.length - a.length))
    await rmdir(join(cacheRoot, dir)).catch(() => undefined)
}
