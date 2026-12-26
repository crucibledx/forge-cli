import {formatTimeAgo} from '@domain/format'
import type {HarnessDefinition, HarnessId} from '@domain/harnesses'
import {getHarness, resolveHarnessByPath} from '@domain/harnesses'
import type {DriftSummary} from '@domain/sync/drift'
import {DRIFT_STATUSES} from '@domain/sync/drift'
import * as renderer from '@infrastructure/cli/renderer'

import {PLUGIN_STATUS_MESSAGES as PS} from '../shared/messages'
import type {PluginStatusReport} from '../shared/plugin-status'
import {allDrift} from '../shared/plugin-status'
import {STATUS_MESSAGES as M} from './messages'

export {formatTimeAgo}

function harnessIdForPath(targetPath: string, harnesses?: readonly HarnessDefinition[]): HarnessId {
  return resolveHarnessByPath(targetPath, harnesses)?.id ?? 'unknown'
}

// ─── Display ─────────────────────────────────────────────────────────────────

export function displayDrift(summary: DriftSummary, harnesses?: readonly HarnessDefinition[]): void {
  renderer.renderInfo(M.output.lastSync(formatTimeAgo(summary.lastSync)))
  renderer.renderNewline()

  if (summary.files.length === 0) {
    renderer.renderSuccess(M.output.allInSync)
    return
  }

  const byHarness = Object.groupBy(summary.files, (f) => harnessIdForPath(f.targetPath, harnesses))

  for (const [harnessId, files] of Object.entries(byHarness)) {
    if (!files) continue
    renderer.render(
      `${harnessId === 'unknown' ? 'Unknown or ambiguous ownership' : getHarness(harnessId as HarnessId).name}:`,
    )
    for (const file of files) {
      renderer.renderDriftFile(file.targetPath, file.status)
    }
    renderer.renderNewline()
  }

  const counts = {
    legacyUnknown: summary.files.filter((f) => f.status === DRIFT_STATUSES.LEGACY_UNKNOWN).length,
    modified: summary.files.filter((f) => f.status === DRIFT_STATUSES.MODIFIED).length,
    deleted: summary.files.filter((f) => f.status === DRIFT_STATUSES.DELETED).length,
    remoteUpdated: summary.files.filter((f) => f.status === DRIFT_STATUSES.REMOTE_UPDATED).length,
    conflict: summary.files.filter((f) => f.status === DRIFT_STATUSES.CONFLICT).length,
    newInSource: summary.files.filter((f) => f.status === DRIFT_STATUSES.NEW_IN_SOURCE).length,
    removedFromSource: summary.files.filter((f) => f.status === DRIFT_STATUSES.REMOVED_FROM_SOURCE).length,
  }

  if (counts.remoteUpdated > 0) renderer.renderInfo(M.summary.remoteUpdated(counts.remoteUpdated))
  if (counts.newInSource > 0) renderer.renderInfo(M.summary.newInSource(counts.newInSource))
  if (counts.modified > 0) renderer.renderWarning(M.summary.modified(counts.modified))
  if (counts.conflict > 0) renderer.renderWarning(M.summary.conflict(counts.conflict))
  if (counts.deleted > 0) renderer.renderWarning(M.summary.deleted(counts.deleted))
  if (counts.removedFromSource > 0) renderer.renderDim(M.summary.removedFromSource(counts.removedFromSource))
  if (counts.legacyUnknown > 0)
    renderer.renderWarning(
      `${counts.legacyUnknown} file(s): legacy-unknown baseline; previous state does not prove installed bytes.`,
    )

  const hasActionable =
    counts.modified +
      counts.legacyUnknown +
      counts.deleted +
      counts.remoteUpdated +
      counts.conflict +
      counts.newInSource +
      counts.removedFromSource >
    0
  if (hasActionable) {
    renderer.renderNewline()
    renderer.renderDim(M.output.hint)
  }
}

/** Spec 0003 §7 (AC-20): each locked plugin, where it is delivered, and drift between lock, cache and settings. */
export function displayPlugins(report: PluginStatusReport, global: boolean): void {
  renderer.renderNewline()
  renderer.render(M.plugins.header(report.scope, report.marketplace))
  for (const plugin of report.plugins) {
    renderer.render(M.plugins.plugin(plugin.name, plugin.version, plugin.source))
    for (const {harness, id, version, installed, disabled} of plugin.harnesses) {
      const name = getHarness(harness).name
      renderer.render(M.plugins.harness(name, id, version, installed, disabled))
      if (disabled) renderer.renderDim(`      ${PS.codexDisabled(plugin.name)}`)
      else if (installed === false)
        renderer.renderWarning(harness === 'codex' ? M.plugins.codexNotInstalled : M.plugins.notInstalled(name))
    }
    plugin.drift.forEach((line) => renderer.renderWarning(line))
  }
  report.drift.forEach((line) => renderer.renderWarning(line))
  const drift = allDrift(report).length
  if (drift) renderer.renderDim(M.plugins.drift(drift, global))
  else renderer.renderSuccess(M.plugins.inSync)
}
