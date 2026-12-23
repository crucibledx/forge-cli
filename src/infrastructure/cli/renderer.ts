import pc from 'picocolors'

import type {DetectionResult} from '@domain/harnesses'
import type {OutputEntry} from '@domain/protocol/types'
import type {DriftStatus} from '@domain/sync/drift'
import {DRIFT_STATUSES} from '@domain/sync/drift'
import type {SyncFileStatus} from '@domain/sync/types'
import {SYNC_FILE_STATUSES} from '@domain/sync/types'
import type {KeyChange} from '@infrastructure/config/keyed-merge'

import {terminalText} from './terminal-text'

let silent = false
let warningSink: string[] | null = null

export function setSilent(value: boolean): void {
  silent = value
}

/** While set, every warning is also collected here, so a silent `--json` run can still report it. */
export function collectWarnings(sink: string[] | null): void {
  warningSink = sink
}

function log(...args: string[]): void {
  // Renderers sanitize fields before trusted formatting. Re-parsing escaped
  // newlines here would merge public diagnostics into an earlier credential.
  if (!silent) console.log(...args)
}

export function renderHeader(title: string): void {
  title = terminalText(title)
  const line = '─'.repeat(title.length + 4)
  log()
  log(pc.bold(`  ┌${line}┐`))
  log(pc.bold(`  │  ${title}  │`))
  log(pc.bold(`  └${line}┘`))
  log()
}

export function renderDetectionResults(results: DetectionResult[]): void {
  for (const r of results) {
    const icon = r.detected ? pc.green('✓') : pc.dim('○')
    const name = terminalText(r.name)
    const label = r.detected ? pc.white(name) : pc.dim(name)
    const detail = r.evidence ? pc.dim(`  (${terminalText(r.evidence)})`) : r.detected ? '' : pc.dim('  (not detected)')
    log(`  ${icon} ${label}${detail}`)
  }
}

/** What happens to bytes forge did not write, for example `local edit replaced, backup: SKILL.md.bak`. */
export interface SyncFileDetail {
  localEdit?: true
  backup?: string
}

function localEditNote(detail: SyncFileDetail, verb: string): string {
  if (!detail.localEdit) return ''
  const name = detail.backup?.split(/[/\\]/).pop()
  return `, local edit ${verb}, ${name ? `backup: ${terminalText(name)}` : 'no backup'}`
}

const syncStatusRenderers: Record<string, (path: string, dryRun: boolean, detail: SyncFileDetail) => void> = {
  [SYNC_FILE_STATUSES.NEW]: (path, dryRun) =>
    log(`  ${dryRun ? pc.green('+') : pc.green('✓')}  ${pc.white(path)}  ${pc.dim('(new)')}`),
  [SYNC_FILE_STATUSES.UPDATE]: (path, dryRun, detail) =>
    log(
      `  ${dryRun ? pc.yellow('~') : pc.green('✓')}  ${pc.white(path)}  ${pc.dim(`(update${localEditNote(detail, 'replaced')})`)}`,
    ),
  [SYNC_FILE_STATUSES.NO_CHANGE]: (path) => log(`  ${pc.dim('=')}  ${pc.dim(path)}  ${pc.dim('(no change)')}`),
  [SYNC_FILE_STATUSES.SKIPPED]: (path) => log(`  ${pc.yellow('⊘')}  ${pc.yellow(path)}  ${pc.dim('(local-wins)')}`),
  [SYNC_FILE_STATUSES.DELETED]: (path, dryRun, detail) =>
    log(
      `  ${dryRun ? pc.red('-') : pc.red('✓')}  ${pc.red(path)}  ${pc.dim(`(removed from source${localEditNote(detail, 'removed')})`)}`,
    ),
  [SYNC_FILE_STATUSES.RELEASED]: (path) =>
    log(`  ${pc.dim('=')}  ${pc.white(path)}  ${pc.dim('(removed from source; kept, it existed before forge)')}`),
  [SYNC_FILE_STATUSES.KEPT]: (path) =>
    log(`  ${pc.dim('=')}  ${pc.white(path)}  ${pc.dim('(removed from source; kept, keep_local is true)')}`),
  [SYNC_FILE_STATUSES.ERROR]: (path) => log(`  ${pc.red('✗')}  ${pc.red(path)}  ${pc.red('(error)')}`),
}

export function renderSyncFile(
  path: string,
  status: SyncFileStatus,
  dryRun: boolean,
  detail: SyncFileDetail = {},
): void {
  const render = syncStatusRenderers[status]
  if (render) render(terminalText(path), dryRun, detail)
}

const keyChangeRenderers: Record<KeyChange, (item: string, dryRun: boolean) => void> = {
  add: (item, dryRun) =>
    log(`  ${dryRun ? pc.green('+') : pc.green('✓')}  ${pc.white(item)}  ${pc.dim('(key added)')}`),
  update: (item, dryRun) =>
    log(`  ${dryRun ? pc.yellow('~') : pc.green('✓')}  ${pc.white(item)}  ${pc.dim('(key updated)')}`),
  remove: (item, dryRun) => log(`  ${dryRun ? pc.red('-') : pc.red('✓')}  ${pc.red(item)}  ${pc.dim('(key removed)')}`),
}

/** One forge-owned settings key a sync adds, replaces or removes, named as `<file> <key path>`. */
export function renderKeyChange(item: string, change: KeyChange, dryRun: boolean): void {
  keyChangeRenderers[change](terminalText(item), dryRun)
}

const driftStatusRenderers: Record<string, (path: string) => void> = {
  [DRIFT_STATUSES.LEGACY_UNKNOWN]: (path) => log(`  ${pc.yellow('?')}  ${path}  (legacy-unknown baseline)`),
  [DRIFT_STATUSES.IN_SYNC]: (path) => log(`  ${pc.green('✓')}  ${pc.dim(path)}  ${pc.dim('(in sync)')}`),
  [DRIFT_STATUSES.MODIFIED]: (path) => log(`  ${pc.yellow('✗')}  ${pc.yellow(path)}  ${pc.dim('(locally modified)')}`),
  [DRIFT_STATUSES.DELETED]: (path) => log(`  ${pc.red('-')}  ${pc.red(path)}  ${pc.dim('(deleted)')}`),
  [DRIFT_STATUSES.REMOTE_UPDATED]: (path) => log(`  ${pc.blue('↓')}  ${pc.white(path)}  ${pc.dim('(remote updated)')}`),
  [DRIFT_STATUSES.CONFLICT]: (path) =>
    log(`  ${pc.red('✗')}  ${pc.red(path)}  ${pc.dim('(locally modified — conflict)')}`),
  [DRIFT_STATUSES.NEW_IN_SOURCE]: (path) => log(`  ${pc.green('+')}  ${pc.green(path)}  ${pc.dim('(new in source)')}`),
  [DRIFT_STATUSES.REMOVED_FROM_SOURCE]: (path) =>
    log(`  ${pc.red('-')}  ${pc.red(path)}  ${pc.dim('(removed from source)')}`),
}

export function renderDriftFile(path: string, status: DriftStatus): void {
  const render = driftStatusRenderers[status]
  if (render) render(terminalText(path))
}

export function renderSuccess(message: string): void {
  log(`  ${pc.green('✓')} ${terminalText(message)}`)
}

export function renderInfo(message: string): void {
  log(`  ${pc.blue('ℹ')} ${terminalText(message)}`)
}

export function renderWarning(message: string): void {
  warningSink?.push(message)
  log(`  ${pc.yellow('⚠')} ${terminalText(message)}`)
}

/** Each detail gets its own line; a newline inside the message or one detail stays escaped. */
export function renderError(message: string, suggestion?: string, details: readonly string[] = []): void {
  log(`  ${pc.red('✗')} ${pc.red(terminalText(message))}`)
  for (const detail of details) log(`    ${pc.red(terminalText(detail))}`)
  if (suggestion) {
    log(`    ${pc.dim(terminalText(suggestion))}`)
  }
}

export function renderDim(message: string): void {
  log(`  ${pc.dim(terminalText(message))}`)
}

export function render(message: string): void {
  log(`  ${terminalText(message)}`)
}

export function renderNewline(): void {
  log()
}

const levelRenderers: Record<string, (message: string) => void> = {
  success: renderSuccess,
  info: renderInfo,
  warn: renderWarning,
  error: (msg) => renderError(msg),
  debug: renderDim,
}

export function renderOutputEntries(entries: OutputEntry[]): void {
  for (const entry of entries) {
    const render = levelRenderers[entry.level]
    if (render) render(entry.message)
    if (entry.detail) {
      renderDim(`  ${entry.detail}`)
    }
  }
}
