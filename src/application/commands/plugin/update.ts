import {LOCK_ACTIONS} from '@domain/plugins'

import {configDisplayPath} from '../shared/scope'
import type {SyncRun} from '../sync/handler'
import {PLUGIN_MESSAGES as M} from './messages'
import type {PluginCommandOptions} from './run'
import {refuseGenerated, requirePlugin, runPluginChange} from './run'

export async function runPluginUpdate(name: string | undefined, options: PluginCommandOptions): Promise<void> {
  const updated = (run: SyncRun | null) =>
    (run?.report?.plugins ?? [])
      .filter((plugin) => plugin.action === LOCK_ACTIONS.RELOCK && (name === undefined || plugin.entry.name === name))
      .map((plugin) => plugin.entry.name)
  await runPluginChange(
    {
      command: 'plugin update',
      plugin: name ?? null,
      confirm: M.update.confirm(name, configDisplayPath()),
      done: (run) => {
        const names = updated(run)
        return names.length ? M.update.done(names) : M.update.upToDate(name)
      },
      edit: async () => {
        if (name !== undefined) await refuseGenerated(name, 'update')
        return {
          refresh: (config) => {
            if (name === undefined) return new Set((config.plugins ?? []).map((entry) => entry.name))
            requirePlugin(config, name)
            return new Set([name])
          },
        }
      },
      result: (run) => ({updated: updated(run)}),
    },
    options,
  )
}
