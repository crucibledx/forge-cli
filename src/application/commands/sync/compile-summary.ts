import type {CompileManifest, CompileStatus, ListingEntry, ListingUsage} from '@domain/compile'
import {COMPILE_STATUSES, listingUsage, pluginListingEntries} from '@domain/compile'
import type {PluginHarnessId} from '@domain/plugins'

import type {PluginReport} from './plugins'

/** One compiled harness of a plan: its manifest, status counts and listing usage (spec 0005 §10). */
export interface HarnessSummary {
  harness: PluginHarnessId
  manifest: CompileManifest
  counts: Record<CompileStatus, number>
  listings: ListingUsage[]
}

/** Forge's share of a harness's listings: the entries of every plugin tree this plan delivers to it. */
export function forgeListingEntries(report: PluginReport, harness: PluginHarnessId): ListingEntry[] {
  return report.plugins.flatMap((plugin) => {
    const delivered = plugin.outputs[harness]
    return delivered ? pluginListingEntries(harness, plugin.entry.name, delivered.plugin) : []
  })
}

/** Per compiled harness of the plan; `foreign` adds the read-only foreign-listing estimate where it was scanned. */
export function harnessSummaries(
  report: PluginReport,
  foreign: Partial<Record<PluginHarnessId, ListingEntry[]>> = {},
): HarnessSummary[] {
  return report.manifests.map((manifest) => {
    const counts = Object.fromEntries(Object.values(COMPILE_STATUSES).map((status) => [status, 0])) as Record<
      CompileStatus,
      number
    >
    for (const component of manifest.components) counts[component.status]++
    return {
      harness: manifest.harness,
      manifest,
      counts,
      listings: listingUsage(
        manifest.harness,
        forgeListingEntries(report, manifest.harness),
        foreign[manifest.harness],
      ),
    }
  })
}
