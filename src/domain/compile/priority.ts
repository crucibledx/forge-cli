import type {CompileConfig} from '../config/types'
import type {CompileDiagnostic} from './types'
import {DIAGNOSTIC_CODES as D} from './types'
import {compareIds} from './version'

/** Whether a component id matches any of the patterns; patterns are `Bun.Glob`s over whole ids (spec 0005 §2). */
export function globMatcher(patterns: readonly string[]): (id: string) => boolean {
  const globs = patterns.map((pattern) => new Bun.Glob(pattern))
  return (id) => globs.some((glob) => glob.match(id))
}

/** Whether a component id matches any `compile.keep` pattern. */
export const keepMatcher = (config: CompileConfig) => globMatcher(config.keep)

/** The first `compile.defer` pattern a component id matches, for the reason text. */
export function deferMatch(config: CompileConfig): (id: string) => string | undefined {
  const globs = config.defer.map((pattern) => [pattern, new Bun.Glob(pattern)] as const)
  return (id) => globs.find(([, glob]) => glob.match(id))?.[0]
}

/**
 * Warnings for `compile.keep`, `compile.defer` and `compile.priority` entries that match nothing in the unit
 * (spec 0005 §2): a typo would otherwise change nothing silently.
 */
export function configDiagnostics(config: CompileConfig, ids: readonly string[]): CompileDiagnostic[] {
  const plugins = new Set(ids.map((id) => id.split('/')[0]))
  const unmatched = (key: string, entry: string): CompileDiagnostic => ({
    code: D.CONFIG_UNMATCHED,
    severity: 'warning',
    message: `compile.${key} entry \`${entry}\` matches nothing in this unit`,
  })
  return [
    ...(['keep', 'defer'] as const).flatMap((key) =>
      config[key].filter((pattern) => !ids.some(globMatcher([pattern]))).map((pattern) => unmatched(key, pattern)),
    ),
    ...config.priority.filter((plugin) => !plugins.has(plugin)).map((plugin) => unmatched('priority', plugin)),
  ]
}

/**
 * The §2 priority order over the unit's component ids, as a comparator: `keep` matches, then plugins in
 * `compile.priority` order, then components with more in-unit dependents, then plugin name, then component name.
 * Profile matches slot in after `compile.priority` once the profile pass exists (issue 7). Config order of
 * `plugins:` never counts.
 */
export function priorityOrder(
  config: CompileConfig,
  links: Readonly<Record<string, readonly string[]>>,
): (a: string, b: string) => number {
  const kept = keepMatcher(config)
  const dependents = new Map<string, number>()
  for (const deps of Object.values(links)) for (const dep of deps) dependents.set(dep, (dependents.get(dep) ?? 0) + 1)
  const rank = (plugin: string) => {
    const index = config.priority.indexOf(plugin)
    return index < 0 ? config.priority.length : index
  }
  const [plugin, name] = [(id: string) => id.split('/')[0], (id: string) => id.slice(id.lastIndexOf('/') + 1)]
  return (a, b) =>
    Number(kept(b)) - Number(kept(a)) ||
    rank(plugin(a)) - rank(plugin(b)) ||
    (dependents.get(b) ?? 0) - (dependents.get(a) ?? 0) ||
    compareIds(plugin(a), plugin(b)) ||
    compareIds(name(a), name(b)) ||
    compareIds(a, b)
}

/** Reason prefix of a budget deferral; the priority hint counts these. */
export const OVER_BUDGET = 'over budget'

/**
 * The priority hint (spec 0005 §2): when skills were deferred for budget and `compile.priority` is empty, the plugins
 * that lost the most listing slots, most first (at most three), or null when no hint applies.
 */
export function priorityHint(
  config: CompileConfig,
  components: ReadonlyArray<{id: string; reasons: readonly string[]}>,
): Array<{plugin: string; deferred: number}> | null {
  if (config.priority.length) return null
  const lost = new Map<string, number>()
  for (const {id, reasons} of components)
    if (reasons.some((reason) => reason.startsWith(OVER_BUDGET))) {
      const plugin = id.split('/')[0]
      lost.set(plugin, (lost.get(plugin) ?? 0) + 1)
    }
  if (!lost.size) return null
  return [...lost]
    .map(([plugin, deferred]) => ({plugin, deferred}))
    .sort((a, b) => b.deferred - a.deferred || compareIds(a.plugin, b.plugin))
    .slice(0, 3)
}
