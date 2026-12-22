import {createHash} from 'node:crypto'
import {join} from 'node:path'

import type {PluginFile, PluginHarnessId, PluginLockEntry, PluginScope} from '@domain/plugins'
import {PLUGIN_HARNESSES, PLUGIN_SCOPES, USER_MARKETPLACE} from '@domain/plugins'

/** Catalog file per harness, relative to the cache root (spec 0003 §5). Codex reads its catalog elsewhere (spec 0008 §5). */
export const MARKETPLACE_CATALOGS: Readonly<Partial<Record<PluginHarnessId, string>>> = {
  [PLUGIN_HARNESSES.CLAUDE_CODE]: '.claude-plugin/marketplace.json',
  [PLUGIN_HARNESSES.DROID]: '.factory-plugin/marketplace.json',
}

/**
 * Each cache root is its own marketplace: harnesses resolve a same-name marketplace from one settings file whole, so a
 * project name must differ from the user name and from every other project's. `root` is the canonical absolute path.
 */
export function marketplaceName(scope: PluginScope, root: string): string {
  if (scope === PLUGIN_SCOPES.USER) return USER_MARKETPLACE
  return `crucible-forge-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`
}

/** A catalog listing the plugins delivered to `harness`, each pointing at that harness's own emitted tree. */
export function marketplaceCatalog(name: string, harness: string, plugins: readonly PluginLockEntry[]): string {
  return catalog(name, harness, plugins, (dir) => `./${dir}/${harness}`)
}

/**
 * The Droid-only root's catalog (spec 0003 §5 "Marketplace root"): Droid cannot install from a catalog entry outside
 * the marketplace directory, so each entry points at the copy `./<name>/<emitted>` inside the root.
 */
export function droidRootCatalog(plugins: readonly PluginLockEntry[]): string {
  return catalog(USER_MARKETPLACE, PLUGIN_HARNESSES.DROID, plugins, (dir) => `./${dir}`)
}

/** Where a plugin's tree sits under the Droid-only root, relative to it. */
export const droidRootDir = (plugin: PluginLockEntry) =>
  `${plugin.name}/${plugin.emitted?.[PLUGIN_HARNESSES.DROID] ?? plugin.version}`

/** The Codex-only marketplace root (spec 0008 §5), relative to home: Codex reads no catalog at the cache root. */
export const CODEX_ROOT = join('.crucible', 'forge', 'marketplaces', 'codex')
/** The catalog Codex reads first in a marketplace root, relative to it. */
export const CODEX_CATALOG = '.agents/plugins/marketplace.json'

/** Where a plugin's tree sits under the Codex-only root, relative to it. */
export const codexRootDir = (plugin: PluginLockEntry) =>
  `${plugin.name}/${plugin.emitted?.[PLUGIN_HARNESSES.CODEX] ?? plugin.version}`

/**
 * The files of the Codex-only root (spec 0008 §5), relative to it: the catalog, and per plugin a byte copy of its Codex
 * tree at `<name>/<version>/`. With no plugin the catalog lists none, which keeps a registered root readable.
 */
export function codexRoot(plugins: ReadonlyArray<{entry: PluginLockEntry; tree: readonly PluginFile[]}>): PluginFile[] {
  const document = {
    name: USER_MARKETPLACE,
    interface: {displayName: 'Crucible Forge'},
    plugins: plugins.map(({entry}) => ({
      name: entry.name,
      source: {source: 'local', path: `./${codexRootDir(entry)}`},
    })),
  }
  return [
    {path: CODEX_CATALOG, content: new TextEncoder().encode(JSON.stringify(document, null, 2) + '\n')},
    ...plugins.flatMap(({entry, tree}) => tree.map((file) => ({...file, path: `${codexRootDir(entry)}/${file.path}`}))),
  ]
}

function catalog(name: string, harness: string, plugins: readonly PluginLockEntry[], source: (dir: string) => string) {
  const document = {
    name,
    owner: {name: 'Crucible Forge'},
    plugins: plugins.map((plugin) => {
      const emitted = plugin.emitted?.[harness] ?? plugin.version
      return {name: plugin.name, version: emitted, source: source(`${plugin.name}/${emitted}`)}
    }),
  }
  return JSON.stringify(document, null, 2) + '\n'
}
