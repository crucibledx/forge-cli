import {homedir} from 'node:os'

import {formatTimeAgo} from '@domain/format'
import {PLUGIN_SCOPES} from '@domain/plugins'
import {redact} from '@domain/redact'
import {describeCron} from '@domain/scheduler'
import {isGlobalMode} from '@domain/scope'
import {detectDrift} from '@domain/sync/drift'
import {splitLinkedEntries} from '@domain/sync/linked'
import * as renderer from '@infrastructure/cli/renderer'
import {loadSyncState} from '@infrastructure/config'
import {readDiskContents} from '@infrastructure/fs'
import io from '@infrastructure/io'
import {countLogFiles, getLogDir} from '@infrastructure/logger'
import {createReportService} from '@infrastructure/report'
import {getSchedulerBackend} from '@infrastructure/scheduler'
import {getSourceLoader} from '@infrastructure/source'

import {SHARED_MESSAGES} from '../shared'
import {codexEnabledIn, findCodexLinks, notCheckedLines, prepareCodexRun} from '../shared/codex-run'
import {allDrift, readPluginStatus} from '../shared/plugin-status'
import {CommandError} from '../types'
import {compileHealth} from './compile'
import {HEALTH_MESSAGES as M} from './messages'
import type {HealthCommandAction} from './types'

export const runHealth: HealthCommandAction = async () => {
  const projectRoot = io.resolveProjectRoot()
  const context = await io.buildContext(projectRoot)

  if (!context.projectConfig) {
    throw new CommandError(M.errors.noConfig, M.errors.noConfigHint)
  }

  const config = context.projectConfig
  const reports = createReportService()
  const latest = await reports.readLatest()

  renderer.renderNewline()
  renderer.renderHeader(M.header)

  // Last sync
  if (latest) {
    renderer.renderDim(M.lastSync(formatTimeAgo(latest.timestamp), latest.success))
  } else {
    renderer.renderDim(M.lastSyncNever)
  }

  // Sync frequency
  const schedule = config.sync?.schedule
  if (schedule) {
    const backend = getSchedulerBackend()
    const installed = await backend.isInstalled(projectRoot)
    renderer.renderDim(M.syncFrequency(describeCron(schedule), installed))
  } else {
    renderer.renderDim(M.syncFrequencyNone)
  }

  // Sync drift
  const syncState = await loadSyncState(projectRoot)
  if (syncState.lastSync) {
    const codex = await prepareCodexRun(isGlobalMode(), codexEnabledIn(config))
    const links = await findCodexLinks(projectRoot, codex, isGlobalMode(), Object.keys(syncState.files))
    const {state: checked, linked} = splitLinkedEntries(
      syncState,
      links.map(({path}) => path),
    )
    const diskContents = await readDiskContents(projectRoot, checked)
    const drift = detectDrift(checked, diskContents)
    const driftedCount = drift.files.filter((f) => f.status !== 'in_sync').length
    renderer.renderDim(M.syncDrift(driftedCount))
    notCheckedLines(linked, isGlobalMode()).forEach(renderer.renderWarning)
  } else {
    renderer.renderDim(M.syncDrift(0))
  }

  // Sources
  const sourceCount = config.sources.length
  let reachable = 0
  for (const source of config.sources) {
    try {
      const loader = getSourceLoader(source.type)
      await loader.load(source)
      reachable++
    } catch {
      // source not reachable
    }
  }
  renderer.renderDim(M.sources(sourceCount, reachable))

  if (context.ignoredConfigKeys?.length)
    renderer.renderWarning(SHARED_MESSAGES.ignoredConfigKeys(context.ignoredConfigKeys))

  // Harnesses
  const activeHarnesses = config.harnesses.filter((a) => a.enabled !== false).map((a) => a.id)
  renderer.renderDim(M.harnesses(activeHarnesses))

  // Plugins (spec 0003 §7, AC-20)
  const scope = isGlobalMode() ? PLUGIN_SCOPES.USER : PLUGIN_SCOPES.PROJECT
  try {
    const report = await readPluginStatus({root: projectRoot, home: homedir(), scope, state: syncState})
    const drift = report ? allDrift(report) : []
    renderer.renderDim(M.plugins(report?.plugins.length ?? 0, drift.length))
    drift.forEach((line) => renderer.renderWarning(line))
  } catch (error) {
    renderer.renderDim(M.pluginsNotChecked(redact(error instanceof Error ? error.message : String(error))))
  }

  // Compile
  for (const warning of await compileHealth({root: projectRoot, home: homedir(), scope}))
    renderer.renderWarning(warning)

  // Logs
  const logDir = getLogDir()
  const logCount = countLogFiles()
  renderer.renderDim(M.logs(logDir, logCount))

  // Reports
  const reportDir = reports.getReportDir()
  const history = await reports.readHistory(10_000)
  renderer.renderDim(M.reports(reportDir, history.length))
  if (!latest) renderer.renderInfo(M.noReport)

  renderer.renderNewline()
}
