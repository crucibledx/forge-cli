import type {PluginComponent} from './types'

/**
 * Whether a parsed `hooks.json` is a bare event map rather than a `{"hooks": {...}}` wrapper. Droid loads both shapes;
 * Claude Code loads only the wrapper.
 */
export function isBareHookMap(document: unknown): document is Record<string, unknown> {
  return typeof document === 'object' && document !== null && !Array.isArray(document) && !('hooks' in document)
}

/** Whether a hook component's `hooks.json` is a bare event map; an unparsable file is left to validation. */
export function hasBareHookMap(component: PluginComponent): boolean {
  const file = component.files.find((candidate) => candidate.path === `${component.root}/hooks.json`)
  if (!file) return false
  try {
    return isBareHookMap(JSON.parse(new TextDecoder().decode(file.content)))
  } catch {
    return false
  }
}
