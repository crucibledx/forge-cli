import {join} from 'node:path'

import type {ListingEntry} from '@domain/compile'
import {foreignListingDirs, listingEntry, listingUsage, pluginListingEntries} from '@domain/compile'
import {getHarness} from '@domain/harnesses'
import type {PluginLock, PluginScope} from '@domain/plugins'
import {PLUGIN_HARNESS_IDS} from '@domain/plugins'
import {redact} from '@domain/redact'
import {resolveExecutable} from '@infrastructure/fs'
import {
  PLUGIN_CACHE_DIRS,
  PLUGIN_LOCK_PATHS,
  readCachedOutput,
  readListingSources,
  readPluginLock,
} from '@infrastructure/plugins'

import {HEALTH_MESSAGES as M} from './messages'

/**
 * Compile warnings for one scope (spec 0005 §10): `forge` missing from PATH, or present only as a Windows shim a
 * hook cannot wrap, and installed listings over their measured cap. The PATH check needs an installed guardian (the
 * lock's generated package, delivered to a harness), since the guardian is what runs `forge` from the harness. An
 * enabled compile alone delivers no guardian (the sync report says `guardian off`). The cap check covers every
 * harness with installed plugin output. The listing is the installed plugin trees plus the harness's own
 * directories, read-only.
 */
export async function compileHealth(input: {
  root: string
  home: string
  scope: PluginScope
  which?: (name: string) => string | null
}): Promise<string[]> {
  const lockPath = PLUGIN_LOCK_PATHS[input.scope]
  let lock: PluginLock
  try {
    lock = await readPluginLock(join(input.root, lockPath))
  } catch (error) {
    return [M.lockUnreadable(lockPath, redact(error instanceof Error ? error.message : String(error)))]
  }
  const warnings: string[] = []
  const guardian = lock.plugins.some(
    (plugin) => plugin.source.type === 'generated' && Object.keys(plugin.outputs).length > 0,
  )
  if (guardian) {
    const forge = (input.which ?? resolveExecutable)('forge')
    if (forge === null) warnings.push(M.forgeNotOnPath)
    else if (/\.(cmd|bat)$/i.test(forge)) warnings.push(M.forgeShimOnly(forge))
  }
  const cacheRoot = join(input.root, PLUGIN_CACHE_DIRS[input.scope])
  const installed = PLUGIN_HARNESS_IDS.filter((harness) =>
    lock.plugins.some((plugin) => plugin.outputs[harness] !== undefined),
  )
  for (const harness of installed) {
    const own: ListingEntry[] = []
    for (const entry of lock.plugins.filter((plugin) => plugin.outputs[harness] !== undefined)) {
      const cached = await readCachedOutput(cacheRoot, entry, harness)
      if (cached) own.push(...pluginListingEntries(harness, entry.name, cached.plugin))
    }
    const sources = await readListingSources(foreignListingDirs(getHarness(harness), input.scope), input)
    const foreign = sources.flatMap((source) => listingEntry(harness, source) ?? [])
    for (const listing of listingUsage(harness, own, foreign))
      if (listing.overCap)
        warnings.push(
          M.overCap(harness, listing.label, listing.forge.chars + (listing.foreign?.chars ?? 0), listing.measuredCap!),
        )
  }
  return warnings
}
