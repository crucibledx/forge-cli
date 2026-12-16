import {readFile} from 'node:fs/promises'

import type {ParseError} from 'jsonc-parser'
import {parse} from 'jsonc-parser'

/** An `enabledPlugins` key that already turns on a plugin forge enables, from another marketplace. */
export interface DuplicatePlugin {
  plugin: string
  enabledKey: string
}

/**
 * The `enabledPlugins` keys of a harness settings file that enable one of `plugins` from a marketplace other than
 * `marketplace`, so the harness would load two copies once forge enables its own. Read-only. A missing file has none,
 * and so does an unparsable one: the keyed merge reports that file itself.
 */
export async function findDuplicatePlugins(
  path: string,
  plugins: readonly string[],
  marketplace: string,
): Promise<DuplicatePlugin[]> {
  const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  })
  if (text === null) return []
  const errors: ParseError[] = []
  const settings: unknown = parse(text.replace(/^\uFEFF/, ''), errors, {allowTrailingComma: true})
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
