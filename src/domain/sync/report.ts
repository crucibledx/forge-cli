import type {DriftEntry} from './drift'
import {DRIFT_STATUSES} from './drift'

export interface SyncReportFiles {
  synced: number
  skipped: number
  conflicts: number
  errors: number
}

export interface SyncReportDrift {
  detected: boolean
  files_drifted: number
  details: DriftEntry[]
}

export interface SyncReport {
  timestamp: string
  duration_ms: number
  sources: string[]
  harnesses: string[]
  files: SyncReportFiles
  drift: SyncReportDrift
  success: boolean
  error?: string
  /** One-time notes from the plan, such as spec 0009's Codex upgrade line; absent when there are none. */
  notices?: string[]
}

export function buildSyncReport(opts: {
  startTime: number
  sources: string[]
  harnesses: string[]
  synced: number
  skipped: number
  conflicts: number
  errors: number
  driftDetails: DriftEntry[]
  success: boolean
  error?: string
  notices?: string[]
}): SyncReport {
  const drifted = opts.driftDetails.filter((d) => d.status !== DRIFT_STATUSES.IN_SYNC)
  return {
    timestamp: new Date().toISOString(),
    duration_ms: Date.now() - opts.startTime,
    sources: opts.sources,
    harnesses: opts.harnesses,
    files: {
      synced: opts.synced,
      skipped: opts.skipped,
      conflicts: opts.conflicts,
      errors: opts.errors,
    },
    drift: {
      detected: drifted.length > 0,
      files_drifted: drifted.length,
      details: opts.driftDetails,
    },
    success: opts.success,
    error: opts.error,
    ...(opts.notices?.length && {notices: opts.notices}),
  }
}
