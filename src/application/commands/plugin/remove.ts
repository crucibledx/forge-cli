import type {ProjectConfig} from '@domain/config/types'
import {configWithoutPlugin} from '@infrastructure/config'

import {configDisplayPath} from '../shared/scope'
import {PLUGIN_MESSAGES as M} from './messages'
import type {PluginCommandOptions} from './run'
import {refuseGenerated, requirePlugin, runPluginChange} from './run'

export async function runPluginRemove(name: string, options: Omit<PluginCommandOptions, 'force'>): Promise<void> {
  await runPluginChange(
    {
      command: 'plugin remove',
      plugin: name,
      confirm: M.remove.confirm(name, configDisplayPath()),
      done: () => M.remove.done(name, configDisplayPath()),
      edit: async () => {
        await refuseGenerated(name, 'remove')
        return {
          config: (config) => withoutPlugin(config, name),
          configBytes: (current, config) => configWithoutPlugin(current, config, name),
        }
      },
    },
    options,
  )
}

export function withoutPlugin(config: ProjectConfig, name: string): ProjectConfig {
  requirePlugin(config, name)
  return {...config, plugins: (config.plugins ?? []).filter((entry) => entry.name !== name)}
}
