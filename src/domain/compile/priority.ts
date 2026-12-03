import type {CompileConfig} from '../config/types'
import {compareIds} from './version'

/** Whether a component id matches any `compile.keep` pattern; patterns glob whole ids (spec 0005 §2). */
export function keepMatcher(config: CompileConfig): (id: string) => boolean {
  const globs = config.keep.map((pattern) => new Bun.Glob(pattern))
  return (id) => globs.some((glob) => glob.match(id))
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
