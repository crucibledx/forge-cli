import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {basename, join, relative} from 'node:path'

import type {ProjectConfig, Source} from '@domain/config/types'
import type {HarnessConfig} from '@domain/harnesses'
import {isGlobalMode} from '@domain/scope'
import * as prompts from '@infrastructure/cli/prompts'
import * as renderer from '@infrastructure/cli/renderer'
import {projectConfigExists, writeProjectConfig} from '@infrastructure/config'
import io from '@infrastructure/io'
import {createFileLogger} from '@infrastructure/logger'
import {resolveCodexHome} from '@infrastructure/plugins'
import {getSchedulerBackend} from '@infrastructure/scheduler'

import {resolveForgeCommand} from '../shared'
import {promptHarnessSelection, runHarnessScan} from '../shared/harness.prompt'
import {PLUGIN_STATUS_MESSAGES as PS} from '../shared/messages'
import {promptSchedule, SCHEDULER_PROMPT_MESSAGES as SP} from '../shared/scheduler.prompt'
import {configDisplayPath, homeDisplayPath} from '../shared/scope'
import {promptNewSource} from '../shared/source.prompt'
import {promptSyncSettings, SYNC_PROMPT_MESSAGES as SyncP} from '../shared/sync.prompt'
import {CommandError} from '../types'
import {parseHarnessFlag, parseSourceFlag} from './flags'
import {INIT_MESSAGES as M} from './messages'
import type {InitCommandAction} from './types'

const CODEX = 'codex'

export const runInit: InitCommandAction = async (options) => {
  let configVersion = 0
  const logger = createFileLogger()

  const projectRoot = io.resolveProjectRoot()
  prompts.intro(M.intro)

  // 1. Abort if config already exists — unless --force
  if (projectConfigExists(projectRoot) && !options.force) {
    logger.info('init aborted: config already exists', {projectRoot})
    renderer.renderWarning(M.configExists)
    prompts.outro(M.outroCancelled)
    return
  }

  // 2. Scan for existing AI configs
  const scan = runHarnessScan(projectRoot)

  renderer.renderNewline()
  renderer.renderInfo(M.detected)
  renderer.renderDetectionResults(scan.detectionResults)
  renderer.renderNewline()

  // 3. Ask which harnesses to enable — detected ones pre-selected. --harness answers it; --yes takes the detected ones.
  // A harness forge delivers plugins to at user scope only (Codex) is never preselected for a project config.
  const runScope = isGlobalMode() ? 'user' : 'project'
  const deliversHere = (id: string) =>
    scan.allHarnesses.find((h) => h.id === id)?.plugin?.scopes?.includes(runScope) ?? true
  const detectedIds = scan.detectionResults.filter((r) => r.detected && deliversHere(r.id)).map((r) => r.id)
  // Enabling Codex is the opt-in to running the codex CLI after each user sync (spec 0008 §6), so init says so.
  const codexNote = PS.codexInstallNote(homeDisplayPath(resolveCodexHome(process.env, homedir(), process.cwd())))
  const codexDetected = scan.detectionResults.some((r) => r.id === CODEX && r.detected)
  if (runScope === 'project' && existsSync(join(projectRoot, '.codex'))) renderer.renderDim(M.codexProjectHint)
  let harnesses: HarnessConfig[]
  if (options.harness !== undefined) harnesses = parseHarnessFlag(options.harness, scan.allHarnesses)
  else if (options.yes) {
    if (!detectedIds.length)
      throw new CommandError(M.flags.noHarness, M.flags.harnessHint(scan.allHarnesses.map((h) => h.id).join(', ')))
    harnesses = detectedIds.map((id) => ({id, enabled: true}))
  } else
    harnesses = await promptHarnessSelection(
      scan,
      detectedIds,
      runScope === 'user' && codexDetected ? {[CODEX]: codexNote} : {},
    )
  if (options.harness !== undefined || options.yes) {
    renderer.renderInfo(M.flags.harnesses(harnesses.map((h) => h.id)))
    if (runScope === 'user' && harnesses.some((h) => h.id === CODEX)) renderer.renderInfo(M.flags.codex(codexNote))
  }

  // 4. Ask for sources — loop until user declines. --source answers it; --yes adds none.
  const sources: Source[] = []
  if (options.source !== undefined) sources.push(parseSourceFlag(options.source))

  let addMore =
    options.source === undefined &&
    !options.yes &&
    (await prompts.confirm({
      message: M.source.addSource,
      initialValue: true,
    }))

  while (addMore) {
    sources.push(await promptNewSource(sources.map((s) => s.name)))

    addMore = await prompts.confirm({
      message: M.source.addAnother,
      initialValue: false,
    })
  }

  // 5. Ask for schedule
  let schedule: string | undefined
  const wantsSchedule =
    !options.yes &&
    (await prompts.confirm({
      message: SP.enableSchedule,
      initialValue: false,
    }))
  if (wantsSchedule) {
    schedule = await promptSchedule()
  }

  // 6. Ask for sync settings
  let syncSettings: Record<string, unknown> | undefined
  const wantsSyncSettings =
    !options.yes &&
    (await prompts.confirm({
      message: SyncP.gate,
      initialValue: false,
    }))
  if (wantsSyncSettings) {
    syncSettings = await promptSyncSettings()
  }

  // 7. Ask about telemetry
  const wantsTelemetry =
    !options.yes &&
    (await prompts.confirm({
      message: M.telemetry.enable,
      initialValue: false,
    }))
  if (wantsTelemetry) {
    renderer.renderDim(M.telemetry.enabled)
  }

  // 8. Build and write config
  const syncBlock = {...(schedule ? {schedule} : {}), ...(syncSettings ?? {})}
  const config: ProjectConfig = {
    version: `${++configVersion}`,
    // The user config describes no project: its root is the home directory.
    ...(isGlobalMode() ? {} : {project: {name: basename(projectRoot)}}),
    harnesses,
    sources,
    ...(Object.keys(syncBlock).length > 0 ? {sync: syncBlock} : {}),
    ...(wantsTelemetry ? {telemetry: {enabled: true}} : {}),
  }

  const configPath = await writeProjectConfig(projectRoot, config)
  logger.info('init completed', {
    harnesses: harnesses.map((a) => a.id),
    sources: sources.map((s) => s.name),
    schedule: schedule ?? null,
  })

  renderer.renderNewline()
  renderer.renderSuccess(M.configWrittenTo(isGlobalMode() ? configDisplayPath() : relative(projectRoot, configPath)))
  renderer.renderNewline()

  // 8. Offer to install scheduler if schedule was set
  if (schedule) {
    const installScheduler = await prompts.confirm({
      message: M.scheduler.installNow,
      initialValue: true,
    })
    if (installScheduler) {
      try {
        const backend = getSchedulerBackend()
        await backend.install(projectRoot, schedule, resolveForgeCommand())
        renderer.renderSuccess(M.scheduler.installed)
      } catch (err) {
        renderer.renderWarning(M.scheduler.failed(err instanceof Error ? err.message : String(err)))
      }
    }
  }

  // 9. Offer to sync now. --yes never syncs: a script runs `forge sync` itself and gets its exit code.
  if (sources.length > 0 && !options.yes) {
    const syncNow = await prompts.confirm({
      message: M.sync.runNow,
      initialValue: true,
    })

    if (syncNow) {
      const {syncCommand} = await import('../sync')
      await syncCommand.action({dryRun: false, verbose: options.verbose})
      return
    }
  }

  prompts.outro(sources.length > 0 ? M.outro : M.outroNoSource)
}
