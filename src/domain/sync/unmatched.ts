import {SOURCE_GLOB_KINDS} from '../harnesses/coverage'
import type {HarnessDefinition} from '../harnesses/types'
import {getHarnessDirMap, harnessDirOf, harnessFolder, inSharedRoot} from './layout'

/**
 * Source files in a folder that resolved to no target and that no other report covers, sorted. Left out: files at the
 * source root (README, LICENSE), files in a folder of a harness that is not enabled, other files in a shared root such
 * as `.agents/`, and, when the source is read as canonical, files in a canonical folder, which the not-delivered
 * report names per harness.
 */
export function findUnmatched(
  paths: readonly string[],
  resolved: ReadonlySet<string>,
  harnesses: readonly HarnessDefinition[],
  canonical: boolean,
  all?: readonly HarnessDefinition[],
): string[] {
  const harnessDirs = Object.keys(getHarnessDirMap(all))
  const enabledDirs = new Set(
    harnesses.flatMap((harness) => harness.targetMappings.map((mapping) => harnessFolder(mapping.destination.project))),
  )
  const canonicalGlobs = canonical ? Object.keys(SOURCE_GLOB_KINDS).map((glob) => new Bun.Glob(glob)) : []
  return paths
    .filter((path) => {
      if (resolved.has(path) || !path.includes('/')) return false
      const dir = harnessDirOf(path, harnessDirs)
      if (dir ? !enabledDirs.has(dir) : inSharedRoot(path)) return false
      return !canonicalGlobs.some((glob) => glob.match(path))
    })
    .sort()
}
