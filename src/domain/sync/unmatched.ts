import {SOURCE_GLOB_KINDS} from '../harnesses/coverage'
import type {HarnessDefinition} from '../harnesses/types'
import {getHarnessDirMap} from './layout'

/**
 * Source files in a folder that resolved to no target and that no other report covers, sorted. Left out: files at the
 * source root (README, LICENSE), files in a folder of a harness that is not enabled, and, when the source is read as
 * canonical, files in a canonical folder, which the not-delivered report names per harness.
 */
export function findUnmatched(
  paths: readonly string[],
  resolved: ReadonlySet<string>,
  harnesses: readonly HarnessDefinition[],
  canonical: boolean,
): string[] {
  const harnessDirs = new Set(Object.keys(getHarnessDirMap()))
  const enabledDirs = new Set(
    harnesses.flatMap((harness) => harness.targetMappings.map((mapping) => mapping.destination.project.split('/')[0])),
  )
  const canonicalGlobs = canonical ? Object.keys(SOURCE_GLOB_KINDS).map((glob) => new Bun.Glob(glob)) : []
  return paths
    .filter((path) => {
      if (resolved.has(path) || !path.includes('/')) return false
      const topDir = path.split('/')[0]
      if (harnessDirs.has(topDir) && !enabledDirs.has(topDir)) return false
      return !canonicalGlobs.some((glob) => glob.match(path))
    })
    .sort()
}
