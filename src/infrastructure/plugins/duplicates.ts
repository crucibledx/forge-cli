import type {ParseError} from 'jsonc-parser'
import {parse} from 'jsonc-parser'

/** An `enabledPlugins` key that already turns on a plugin forge enables, from another marketplace. */
export interface DuplicatePlugin {
  plugin: string
  enabledKey: string
  /** The settings file whose value for `enabledKey` wins, as the layer names it. */
  file: string
  /** The merged layers already enable forge's own key for the plugin, so a sync enables nothing new. */
  forgeEnabled: boolean
}

/** One settings file a harness merges `enabledPlugins` from, and its bytes (`null` when missing). */
export interface SettingsLayer {
  file: string
  content: Uint8Array | null
}

/**
 * The `enabledPlugins` keys that enable one of `plugins` from a marketplace other than `marketplace` once the harness
 * merges `layers` (lowest precedence first, a later file's value for a key overriding an earlier one's), where forge's
 * own key for the plugin is enabled once forge writes it as true into the layer named `writtenIn`, so the harness
 * would load two copies. A later layer that sets forge's key keeps it off, and then there is no second copy. A missing
 * or unparsable layer contributes nothing: the keyed merge reports the file it writes itself. The caller reads each
 * file through the confined reader, so a linked settings file or parent fails as an unsafe path before anything is
 * read.
 */
export function findDuplicatePlugins(
  layers: readonly SettingsLayer[],
  plugins: readonly string[],
  marketplace: string,
  writtenIn: string,
): DuplicatePlugin[] {
  const parsed = layers.map(({file, content}) => ({file, values: enabledPlugins(content)}))
  const effective = new Map<string, {enabled: boolean; file: string}>()
  for (const {file, values} of parsed)
    for (const [key, enabled] of Object.entries(values))
      if (typeof enabled === 'boolean') effective.set(key, {enabled, file})
  const enabledAfterWrite = (key: string) => {
    for (const {file, values} of [...parsed].reverse()) {
      if (file === writtenIn) return true
      if (typeof values[key] === 'boolean') return values[key]
    }
    return false
  }
  return [...effective].flatMap(([enabledKey, {enabled, file}]) => {
    const at = enabledKey.lastIndexOf('@')
    const plugin = enabledKey.slice(0, at)
    const owner = enabledKey.slice(at + 1)
    const forgeKey = `${plugin}@${marketplace}`
    if (!enabled || at <= 0 || owner === marketplace || !plugins.includes(plugin) || !enabledAfterWrite(forgeKey))
      return []
    return [{plugin, enabledKey, file, forgeEnabled: effective.get(forgeKey)?.enabled === true}]
  })
}
function enabledPlugins(content: Uint8Array | null): Record<string, unknown> {
  if (content === null) return {}
  const errors: ParseError[] = []
  const text = new TextDecoder().decode(content).replace(/^\uFEFF/, '')
  const settings: unknown = parse(text, errors, {allowTrailingComma: true})
  if (errors.length || !isObject(settings) || !isObject(settings.enabledPlugins)) return {}
  return settings.enabledPlugins
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
