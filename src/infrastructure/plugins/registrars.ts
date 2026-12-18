import type {PluginScope} from '@domain/plugins'

import {registerClaudeSettings} from './claude-settings'
import type {PluginRegistrar} from './registrar'

export const DROID_SETTINGS: Readonly<Record<PluginScope, string>> = {
  project: '.factory/settings.local.json',
  user: '.factory/settings.json',
}

/**
 * Droid merges settings by level, the more local level winning, and within a level `settings.local.json` over
 * `settings.json`: user (`~/.factory/`), then project (`<root>/.factory/`).
 */
const DROID_ENABLED_IN: Readonly<Record<PluginScope, string[]>> = {
  project: [
    '~/.factory/settings.json',
    '~/.factory/settings.local.json',
    '.factory/settings.json',
    '.factory/settings.local.json',
  ],
  user: ['~/.factory/settings.json', '~/.factory/settings.local.json'],
}

/** Spec 0003 §5: Droid reads a settings-declared marketplace from a local directory under the key it is declared with. */
export const registerDroidSettings: PluginRegistrar = ({scope, marketplace, cacheRoot, plugins}) => ({
  path: DROID_SETTINGS[scope],
  enabledIn: DROID_ENABLED_IN[scope],
  values: [
    {
      key: {kind: 'member', path: ['extraKnownMarketplaces', marketplace]},
      value: {source: {source: 'local', path: cacheRoot}},
    },
    ...plugins.map((plugin) => ({
      key: {kind: 'member' as const, path: ['enabledPlugins', `${plugin}@${marketplace}`]},
      value: true,
    })),
  ],
})

/** Keyed by `HarnessPluginCapability.register` (spec 0003 §5). Entries are kept apart so each registrar lands on its own. */
export const PLUGIN_REGISTRARS: Readonly<Record<string, PluginRegistrar>> = {
  'claude-settings': registerClaudeSettings,

  'droid-settings': registerDroidSettings,
}
