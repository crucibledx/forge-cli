import {homedir} from 'node:os'
import {join} from 'node:path'

import type {ProjectConfig} from '@domain/config/types'
import {SYNC_CONFIG_DEFAULTS} from '@domain/config/types'
import {formatShortDateTime} from '@domain/format'
import type {HarnessDefinition} from '@domain/harnesses'
import {getAllHarnesses, getHarness} from '@domain/harnesses'
import type {PluginScope} from '@domain/plugins'
import {hashDelivered, PLUGIN_SCOPES} from '@domain/plugins'
import {redact} from '@domain/redact'
import {describeCron, nextCronRun} from '@domain/scheduler'
import {isGlobalMode} from '@domain/scope'
import type {DriftSummary} from '@domain/sync/drift'
import {detectDrift, detectFullDrift} from '@domain/sync/drift'
import {behindLink, splitLinkedEntries} from '@domain/sync/linked'
import {resolveSourceConflicts} from '@domain/sync/merge'
import {resolveTargets} from '@domain/sync/resolver'
import type {SyncState, SyncStateEntry} from '@domain/sync/state'
import * as renderer from '@infrastructure/cli/renderer'
import {loadSyncState} from '@infrastructure/config'
import {readDiskContents} from '@infrastructure/fs'
import io from '@infrastructure/io'
import {createFileLogger} from '@infrastructure/logger'
import {PLUGIN_CACHE_DIRS, PLUGIN_LOCK_PATHS, readCachedOutput, readPluginLock} from '@infrastructure/plugins'
import {getSchedulerBackend} from '@infrastructure/scheduler'
import {loadSourceFiles} from '@infrastructure/source'

import {codexEnabledIn, findCodexLinks, notCheckedLines, prepareCodexRun} from '../shared/codex-run'
import {PLUGIN_STATUS_MESSAGES as PS} from '../shared/messages'
import {defaultedOutOfScopeHarnesses, readPluginStatus} from '../shared/plugin-status'
import {PLUGIN_SOURCE_NAME} from '../sync/plugins'
import {CommandError} from '../types'
import {displayDrift, displayPlugins} from './display'
import {STATUS_MESSAGES as M} from './messages'
import type {StatusCommandAction} from './types'

export const runStatus: StatusCommandAction = async () => {
  const logger = createFileLogger()
  const projectRoot = io.resolveProjectRoot()
  const context = await io.buildContext(projectRoot)

  if (!context.projectConfig) {
    throw new CommandError(M.errors.noConfig, M.errors.noConfigHint)
  }

  const config = context.projectConfig
  const syncState = await loadSyncState(projectRoot)

  if (!syncState.lastSync) {
    renderer.renderWarning(M.errors.neverSynced)
    await showConfigContext(config, projectRoot)
    await showPlugins(projectRoot, syncState, config)
    return
  }
  const codex = await prepareCodexRun(isGlobalMode(), codexEnabledIn(config))
  const links = (await findCodexLinks(projectRoot, codex, isGlobalMode(), Object.keys(syncState.files))).map(
    ({path}) => path,
  )
  const {state: checked, linked} = splitLinkedEntries(syncState, links)
  const diskContents = await readDiskContents(projectRoot, checked)

  // Try to fetch remote state for richer drift info
  const fetched = await fetchRemoteContents(config, codex.harnesses)
  const remoteContents =
    fetched &&
    Object.fromEntries(Object.entries(fetched).filter(([path]) => !links.some((link) => behindLink(path, link))))

  const scope = isGlobalMode() ? PLUGIN_SCOPES.USER : PLUGIN_SCOPES.PROJECT
  const summary = remoteContents
    ? sourceDrift(checked, diskContents, remoteContents, await lockedPluginRules(projectRoot, scope))
    : detectDrift(checked, diskContents)

  logger.debug('status checked', {driftCount: summary.files.length, hasRemote: !!remoteContents})
  displayDrift(summary, codex.harnesses)
  notCheckedLines(linked, isGlobalMode()).forEach(renderer.renderWarning)
  await showPlugins(projectRoot, syncState, config)
}

async function showPlugins(root: string, state: SyncState, config: ProjectConfig): Promise<void> {
  const global = isGlobalMode()
  try {
    const scope = global ? PLUGIN_SCOPES.USER : PLUGIN_SCOPES.PROJECT
    const report = await readPluginStatus({root, home: homedir(), scope, state})
    if (report) displayPlugins(report, global)
    for (const harness of defaultedOutOfScopeHarnesses(config, scope))
      renderer.renderDim(PS.projectNotDelivered(harness))
  } catch (error) {
    renderer.renderWarning(M.plugins.unreadable(redact(error instanceof Error ? error.message : String(error))))
  }
}

async function showConfigContext(config: ProjectConfig, projectRoot: string): Promise<void> {
  renderer.renderNewline()
  renderer.renderDim(M.context.harnesses(config.harnesses.filter((a) => a.enabled !== false).map((a) => a.id)))

  if (config.sources.length > 0) {
    renderer.renderDim(M.context.sources(config.sources.map((s) => s.name)))
  } else {
    renderer.renderDim(M.context.noSources)
  }

  const srcStrategy = config.sync?.source_conflict_strategy ?? SYNC_CONFIG_DEFAULTS.source_conflict_strategy
  const localStrategy = config.sync?.local_conflict_strategy ?? SYNC_CONFIG_DEFAULTS.local_conflict_strategy
  const backup = config.sync?.backup ?? SYNC_CONFIG_DEFAULTS.backup
  renderer.renderDim(M.context.syncStrategy(srcStrategy, localStrategy))
  renderer.renderDim(M.context.syncBackup(backup))

  const schedule = config.sync?.schedule
  const backend = getSchedulerBackend()
  const installed = await backend.isInstalled(projectRoot)

  if (schedule) {
    renderer.renderDim(M.context.schedule(describeCron(schedule)))
  } else {
    renderer.renderDim(M.context.noSchedule)
  }

  if (installed) {
    renderer.renderSuccess(M.context.schedulerInstalled)
  } else {
    renderer.renderDim(M.context.schedulerNotInstalled)
  }

  renderer.renderNewline()

  if (config.sources.length === 0) {
    renderer.renderDim(M.context.hintNoSources)
  } else if (installed && schedule) {
    const next = nextCronRun(schedule)
    const nextStr = next ? formatShortDateTime(next) : 'unknown'
    renderer.renderDim(M.context.hintSchedulerActive(nextStr))
  } else if (schedule && !installed) {
    renderer.renderDim(M.context.hintScheduleNotInstalled)
  } else {
    renderer.renderDim(M.context.hintNoSchedule)
  }
}

const ruleDecoder = new TextDecoder('utf-8', {ignoreBOM: true})

/**
 * The plugin rule files the current lock delivers, read from the plugin cache as sync installs them. `unread` holds the
 * rule-file name prefix (`<dir><plugin>--`) of each locked delivery whose cached tree does not match the lock, or every
 * harness rules directory when the lock cannot be read: rules there get a local-only check, never a false removal.
 */
async function lockedPluginRules(
  root: string,
  scope: PluginScope,
): Promise<{contents: Record<string, string>; unread: string[]}> {
  const contents: Record<string, string> = {}
  const unread: string[] = []
  const rulesDir = (harness: HarnessDefinition) => {
    const rule = harness.components.rule
    return scope === PLUGIN_SCOPES.USER ? rule?.global?.replace(/^~\//, '') : rule?.project
  }
  const lock = await readPluginLock(join(root, PLUGIN_LOCK_PATHS[scope])).catch(() => null)
  if (!lock) return {contents, unread: getAllHarnesses().flatMap((harness) => rulesDir(harness) ?? [])}
  const cacheRoot = join(root, PLUGIN_CACHE_DIRS[scope])
  for (const entry of lock.plugins)
    for (const harness of Object.keys(entry.outputs)) {
      const dir = rulesDir(getHarness(harness))
      if (!dir) continue
      const cached = await readCachedOutput(cacheRoot, entry, harness)
      // A missing rules directory or rule file reads as fewer rules; only the locked hash makes the list complete.
      if (!cached || hashDelivered(cached) !== entry.outputs[harness]) {
        // Rule files are named `<plugin>--<rule>.md` (claudeRuleFileName).
        unread.push(`${dir}${entry.name}--`)
        continue
      }
      for (const file of cached.claudeRules ?? []) contents[`${dir}${file.path}`] = ruleDecoder.decode(file.content)
    }
  return {contents, unread}
}

/**
 * Source files and the plugin rules the lock delivers are compared with what they would install; a tracked file
 * neither delivers is removed from source. A plugin rule whose delivery cannot be read, and that no source delivers,
 * gets a local-only check.
 */
function sourceDrift(
  state: SyncState,
  disk: Record<string, string | Uint8Array | null>,
  remote: Record<string, string>,
  rules: {contents: Record<string, string>; unread: string[]},
): DriftSummary {
  const unread = (path: string, entry: SyncStateEntry) =>
    entry.sourceName === PLUGIN_SOURCE_NAME &&
    !Object.hasOwn(remote, path) &&
    rules.unread.some((prefix) => path.startsWith(prefix))
  const subset = (keep: boolean) => ({
    ...state,
    files: Object.fromEntries(Object.entries(state.files).filter(([path, entry]) => unread(path, entry) === keep)),
  })
  const full = detectFullDrift(subset(false), disk, {...remote, ...rules.contents})
  return {...full, files: [...full.files, ...detectDrift(subset(true), disk).files]}
}

/** Null when a source cannot be read; with no sources configured, every tracked file is out of source. */
async function fetchRemoteContents(
  config: ProjectConfig,
  harnesses: readonly HarnessDefinition[],
): Promise<Record<string, string> | null> {
  if (config.sources.length === 0) return {}

  try {
    // Sync deliberately retains disabled targets; status must still compare them to their real upstream.
    const harnessDefs = config.harnesses.map((a) => harnesses.find(({id}) => id === a.id) ?? getHarness(a.id))
    const allResolved = []

    for (const source of config.sources) {
      const sourceFiles = await loadSourceFiles(source)
      const resolved = resolveTargets(sourceFiles, harnessDefs, source.name, source.layout)
      allResolved.push(...resolved)
    }

    const strategy = config.sync?.source_conflict_strategy ?? SYNC_CONFIG_DEFAULTS.source_conflict_strategy
    const merged = resolveSourceConflicts(allResolved, strategy)

    const contents: Record<string, string> = {}
    for (const target of merged) {
      contents[target.targetPath] = target.content
    }
    return contents
  } catch {
    return null
  }
}
