import {isAbsolute, relative, resolve} from 'node:path'

import type {ProjectConfig} from '@domain/config/types'
import type {PluginConfig, PluginSourceConfig} from '@domain/plugins'
import {configWithPlugin} from '@infrastructure/config'
import io from '@infrastructure/io'
import {pluginConfigSchema} from '@infrastructure/plugins'

import {configDisplayPath} from '../shared/scope'
import {CommandError} from '../types'
import {PLUGIN_MESSAGES as M} from './messages'
import type {PluginCommandOptions} from './run'
import {runPluginChange} from './run'

export interface PluginAddOptions extends PluginCommandOptions {
  source?: string
  path?: string
  ref?: string
  scope?: string
}

export async function runPluginAdd(name: string, options: PluginAddOptions): Promise<void> {
  await runPluginChange(
    {
      command: 'plugin add',
      plugin: name,
      confirm: M.add.confirm(name, configDisplayPath()),
      done: () => M.add.done(name, configDisplayPath()),
      edit: async () => {
        const plugin = pluginEntry(name, options, io.resolveProjectRoot())
        return {
          config: (config) => withPlugin(config, plugin),
          configBytes: (current, config) => configWithPlugin(current, config, plugin),
        }
      },
    },
    options,
  )
}

/** The config entry the flags describe, validated as the config loader would. */
export function pluginEntry(name: string, options: PluginAddOptions, root: string, cwd = process.cwd()): PluginConfig {
  const [kind, ...rest] = (options.source ?? '').split(':')
  const value = rest.join(':')
  let source: PluginSourceConfig
  if (kind === 'local' && value) {
    if (options.path !== undefined || options.ref !== undefined) throw new CommandError(M.add.gitOnly, M.add.sourceHint)
    source = {type: 'local', path: localPath(value, root, cwd)}
  } else if (kind === 'git' && value)
    source = {
      type: 'git',
      url: value,
      ...(options.path !== undefined && {path: options.path}),
      ...(options.ref !== undefined && {ref: options.ref}),
    }
  else throw new CommandError(M.add.badSource(options.source), M.add.sourceHint)
  const entry = {name, source, ...(options.scope !== undefined && {scope: options.scope})}
  const parsed = pluginConfigSchema.safeParse(entry)
  if (!parsed.success)
    throw new CommandError(
      M.add.invalid(
        name,
        parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      ),
      M.add.sourceHint,
    )
  return parsed.data
}

/**
 * A path inside the sync root, absolute or not, is written relative to it, which is what a local source resolves
 * against, so a project config stays portable. A path outside the root is written absolute, and a `~`-based path
 * as given.
 */
function localPath(value: string, root: string, cwd: string): string {
  if (/^~(?=$|[/\\])/.test(value)) return value
  const absolute = resolve(cwd, value)
  const rel = relative(root, absolute)
  if (rel === '..' || /^\.\.[\\/]/.test(rel) || isAbsolute(rel)) return isAbsolute(value) ? value : absolute
  return rel.replaceAll('\\', '/') || '.'
}

export function withPlugin(config: ProjectConfig, plugin: PluginConfig): ProjectConfig {
  if (config.plugins?.some((entry) => entry.name === plugin.name))
    throw new CommandError(M.add.exists(plugin.name, configDisplayPath()), M.add.existsHint(plugin.name))
  return {...config, plugins: [...(config.plugins ?? []), plugin]}
}
