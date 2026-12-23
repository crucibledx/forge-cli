import {homedir} from 'node:os'
import {join} from 'node:path'

import {PLUGIN_SCOPES} from '@domain/plugins'
import {redactData} from '@domain/redact'
import {isGlobalMode} from '@domain/scope'
import * as renderer from '@infrastructure/cli/renderer'
import {loadSyncState} from '@infrastructure/config'
import io from '@infrastructure/io'
import {PLUGIN_LOCK_PATHS, readPluginLock} from '@infrastructure/plugins'

import {readPluginStatus} from '../shared/plugin-status'
import {displayPlugins} from '../status/display'
import {PLUGIN_MESSAGES as M} from './messages'

/** Spec 0003 §7: the locked plugins of the scope, their per-harness delivery and drift, and the lock's `variants`. */
export async function runPluginList(options: {json?: boolean}): Promise<void> {
  const global = isGlobalMode()
  const scope = global ? PLUGIN_SCOPES.USER : PLUGIN_SCOPES.PROJECT
  const root = io.resolveProjectRoot()
  let result
  try {
    const lock = await readPluginLock(join(root, PLUGIN_LOCK_PATHS[scope]))
    const report = await readPluginStatus({root, home: homedir(), scope, state: await loadSyncState(root)})
    if (!options.json) {
      if (report) displayPlugins(report, global)
      else renderer.renderDim(M.list.empty(scope))
      const variants = Object.entries(lock.variants)
      if (variants.length) renderer.render(M.list.variants)
      variants.forEach(([harness, variant]) => renderer.render(`  ${harness}: ${variant}`))
      return
    }
    result = {
      scope,
      marketplace: report?.marketplace ?? null,
      plugins: (report?.plugins ?? []).map(({name, version, harnesses, drift}) => {
        const entry = lock.plugins.find((locked) => locked.name === name)
        return {name, version, source: entry?.source ?? null, resolved: entry?.resolved ?? null, harnesses, drift}
      }),
      drift: report?.drift ?? [],
      variants: lock.variants,
      error: null as {message: string} | null,
    }
  } catch (error) {
    if (!options.json) throw error
    process.exitCode = 1
    const message = error instanceof Error ? error.message : String(error)
    result = {scope, marketplace: null, plugins: [], drift: [], variants: {}, error: {message}}
  }
  // Sources carry the url as configured, which can hold a credential.
  process.stdout.write(JSON.stringify(redactData(result), null, 2) + '\n')
}
