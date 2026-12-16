import type {ParseError} from 'jsonc-parser'
import {parse} from 'jsonc-parser'

/** An `enabledPlugins` key that already turns on a plugin forge enables, from another marketplace. */
export interface DuplicatePlugin {
  plugin: string
  enabledKey: string
}

/**
 * The `enabledPlugins` keys of a harness settings file's bytes that enable one of `plugins` from a marketplace other
 * than `marketplace`, so the harness would load two copies once forge enables its own. A missing file (`null`) has
 * none, and so does an unparsable one: the keyed merge reports that file itself. The caller reads the file through
 * the confined reader, so a linked settings file or parent fails as an unsafe path before anything is read.
 */
export function findDuplicatePlugins(
  content: Uint8Array | null,
  plugins: readonly string[],
  marketplace: string,
): DuplicatePlugin[] {
  if (content === null) return []
  const errors: ParseError[] = []
  const text = new TextDecoder().decode(content).replace(/^\uFEFF/, '')
  const settings: unknown = parse(text, errors, {allowTrailingComma: true})
  if (errors.length || !isObject(settings) || !isObject(settings.enabledPlugins)) return []
  return Object.entries(settings.enabledPlugins).flatMap(([enabledKey, enabled]) => {
    const at = enabledKey.lastIndexOf('@')
    const plugin = enabledKey.slice(0, at)
    const owner = enabledKey.slice(at + 1)
    return enabled === true && at > 0 && owner !== marketplace && plugins.includes(plugin) ? [{plugin, enabledKey}] : []
  })
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
