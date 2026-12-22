import {join} from 'node:path'

import type {ProjectConfig} from '@domain/config/types'
import {PLUGIN_SCOPES} from '@domain/plugins'
import {redactData} from '@domain/redact'
import {isGlobalMode} from '@domain/scope'
import {SYNC_FILE_STATUSES as S} from '@domain/sync/types'
import * as prompts from '@infrastructure/cli/prompts'
import * as renderer from '@infrastructure/cli/renderer'
import io from '@infrastructure/io'
import {PLUGIN_LOCK_PATHS, readPluginLock} from '@infrastructure/plugins'

import {configDisplayPath} from '../shared/scope'
import type {SyncHooks, SyncRun} from '../sync/handler'
import {runSyncWithDependencies} from '../sync/handler'
import {CommandError} from '../types'
import {PLUGIN_MESSAGES as M} from './messages'

export interface PluginCommandOptions {
  force?: boolean
  dryRun?: boolean
  yes?: boolean
  json?: boolean
}

/** One `forge plugin` command that edits the config and syncs its scope in the same transaction (spec 0003 §7). */
export interface PluginChange {
  /** As the JSON result names it, e.g. `plugin add`. */
  command: string
  /** Null for `plugin update` with no name, which updates every plugin. */
  plugin: string | null
  confirm: string
  done: (run: SyncRun) => string
  /** Builds the config edit; a flag error or a refused plugin throws here, before anything is planned. */
  edit: () => Promise<Pick<SyncHooks, 'config' | 'configBytes' | 'refresh'>>
  /** Extra fields of the JSON result. */
  result?: (run: SyncRun | null) => Record<string, unknown>
}

interface Failure {
  message: string
  details: readonly string[]
}

const CHANGED: readonly string[] = [S.NEW, S.UPDATE, S.DELETED]

/** Spec 0005 §5: a plugin forge generates (the guardian) has no config entry to change. */
export async function refuseGenerated(name: string, command: string): Promise<void> {
  const scope = isGlobalMode() ? PLUGIN_SCOPES.USER : PLUGIN_SCOPES.PROJECT
  const lock = await readPluginLock(join(io.resolveProjectRoot(), PLUGIN_LOCK_PATHS[scope]))
  if (lock.plugins.some((entry) => entry.name === name && entry.source.type === 'generated'))
    throw new CommandError(M.generated(name, command), M.generatedHint)
}

/** The config entry a command changes; a name not in the config fails before anything is planned. */
export function requirePlugin(config: ProjectConfig, name: string): void {
  if (!config.plugins?.some((entry) => entry.name === name))
    throw new CommandError(M.notFound(name, configDisplayPath()), M.notFoundHint)
}

export async function runPluginChange(change: PluginChange, options: PluginCommandOptions): Promise<void> {
  const json = Boolean(options.json)
  const dryRun = Boolean(options.dryRun)
  const warnings: string[] = []
  let failure: Failure | null = null
  let run: SyncRun | null = null
  try {
    // Without a terminal the prompt cannot be answered; with one, it would corrupt the JSON.
    if (!options.yes && !dryRun && (json || !process.stdin.isTTY))
      throw new CommandError(M.needsYes(change.command), M.needsYesHint)
    const edit = await change.edit()
    renderer.collectWarnings(json ? warnings : null)
    run = await runSyncWithDependencies(
      {dryRun, verbose: false, silent: json, force: Boolean(options.force)},
      {},
      {
        ...edit,
        confirm: options.yes ? undefined : () => prompts.confirmOrCancel({message: change.confirm}),
        onError: (message, details) => {
          failure = {message, details}
        },
      },
    )
  } catch (error) {
    if (!json) throw error
    process.exitCode = 1
    failure = {message: error instanceof Error ? error.message : String(error), details: []}
  } finally {
    renderer.collectWarnings(null)
  }
  if (run && !run.applied && !dryRun) {
    process.exitCode = 1
    if (!json) renderer.renderWarning(M.cancelled)
  } else if (run?.applied && !json) renderer.renderSuccess(change.done(run))
  // The result carries the source url, collected warnings and diagnostic details verbatim.
  if (json)
    process.stdout.write(JSON.stringify(redactData(jsonResult(change, dryRun, run, warnings, failure)), null, 2) + '\n')
}

function jsonResult(
  change: PluginChange,
  dryRun: boolean,
  run: SyncRun | null,
  warnings: string[],
  error: Failure | null,
) {
  const entry = run?.report?.plugins.find((plugin) => plugin.entry.name === change.plugin)?.entry
  return {
    command: change.command,
    plugin: change.plugin,
    scope: isGlobalMode() ? PLUGIN_SCOPES.USER : PLUGIN_SCOPES.PROJECT,
    dryRun,
    applied: run?.applied ?? false,
    lock: entry ? {version: entry.version, source: entry.source, resolved: entry.resolved ?? null} : null,
    changes: [
      ...(run?.summaries ?? [])
        .filter((summary) => CHANGED.includes(summary.status))
        .map((summary) => ({path: summary.targetPath, harness: summary.harnessId, status: summary.status})),
      ...(run?.keyChanges ?? []).map((item) => ({path: item.path, setting: item.key, status: item.change})),
    ],
    variants: run?.report?.variants ?? {},
    ...change.result?.(run),
    warnings,
    error,
  }
}
