import {lstat} from 'node:fs/promises'

import {CONFIG_PATH, STATE_PATH} from '@domain/config/paths'
import {isGlobalMode} from '@domain/scope'
import {CODEX_LOOSE_MESSAGES as CM, shown} from '@domain/sync/codex-loose'
import {splitLinkedEntries} from '@domain/sync/linked'
import type {SyncState} from '@domain/sync/state'
import {isKeyedEntry} from '@domain/sync/state'
import * as prompts from '@infrastructure/cli/prompts'
import * as renderer from '@infrastructure/cli/renderer'
import {loadProjectConfig, loadSyncState, removeForgeFiles} from '@infrastructure/config'
import {createConfinement} from '@infrastructure/fs/confinement'
import io from '@infrastructure/io'
import {createFileLogger} from '@infrastructure/logger'
import {
  ACTIVATION_RECORD_PATH,
  CODEX_ACTIVATION_RECORD_PATH,
  CODEX_ROOT,
  COMPILE_MANIFEST_DIRS,
  DROID_ACTIVATION_ROOT,
  PLUGIN_CACHE_DIRS,
  PLUGIN_LOCK_PATHS,
} from '@infrastructure/plugins'
import {getSchedulerBackend} from '@infrastructure/scheduler'

import {codexEnabledIn, findCodexLinks, prepareCodexRun} from '../shared/codex-run'
import {commitOwnedKeyRemoval, planOwnedKeyRemoval} from '../shared/keyed.cleanup'
import {deleteSourceFiles} from '../shared/source.cleanup'
import {CommandError} from '../types'
import {planUninstallActivation, planUninstallCodex, runUninstallActivation, runUninstallCodex} from './activation'
import {UNINSTALL_MESSAGES as M} from './messages'

/**
 * What forge keeps under `.crucible` for one install: config, state, plugin lock, cache and compile manifests, for
 * either scope, and at user scope the Droid and Codex activation records and roots. Logs, reports and telemetry
 * under `~/.crucible/forge/` are machine-wide and stay.
 */
const FORGE_PATHS = [
  CONFIG_PATH,
  STATE_PATH,
  ...Object.values(PLUGIN_LOCK_PATHS),
  ...Object.values(PLUGIN_CACHE_DIRS),
  ...Object.values(COMPILE_MANIFEST_DIRS),
  ACTIVATION_RECORD_PATH,
  DROID_ACTIVATION_ROOT,
  CODEX_ACTIVATION_RECORD_PATH,
  CODEX_ROOT,
]

export async function runUninstall(options: {yes?: boolean} = {}): Promise<void> {
  const logger = createFileLogger()
  const projectRoot = io.resolveProjectRoot()
  const config = await loadProjectConfig(projectRoot)

  if (!config) {
    throw new CommandError(M.errors.noConfig, M.errors.noConfigHint)
  }
  // Unreadable or ambiguous tracked state must refuse before the prompt and before any scheduler or file change, and
  // so must a Droid settings file the activation teardown writes to even when state records no key in it.
  // Spec 0009 §1: entries behind a Codex link stay where they are and leave state without being read.
  const loaded = await loadSyncState(projectRoot)
  const codexRun = await prepareCodexRun(isGlobalMode(), codexEnabledIn(config))
  const {state: syncState, linked} = splitLinkedEntries(
    loaded,
    (await findCodexLinks(projectRoot, codexRun, isGlobalMode(), Object.keys(loaded.files))).map(({path}) => path),
  )
  const preview = isGlobalMode() ? await planUninstallActivation(projectRoot, config) : undefined
  await planOwnedKeyRemoval(projectRoot, syncState, preview?.keep)
  // So must a path to remove that leads through a symlink below the project root: the removal would land outside it.
  const confinement = await createConfinement(projectRoot)
  for (const path of [...FORGE_PATHS, ...createdFiles(syncState)]) await confinement.resolve(path)

  prompts.intro(M.intro)

  const confirmed =
    options.yes ||
    (await prompts.confirm({
      message: M.confirm,
      initialValue: false,
    }))
  if (!confirmed) {
    prompts.outro(M.cancelled)
    return
  }

  // 1. Uninstall scheduler
  await uninstallScheduler(projectRoot)

  // 2. Remove forge-owned settings keys, planned again because the files may have changed during the prompt.
  //    Before synced files, so a refused removal leaves the install whole. While Droid records the Droid-only root,
  //    the marketplace key stays (at the cache root) so the teardown's `marketplace remove` can succeed.
  const activation = isGlobalMode() ? await planUninstallActivation(projectRoot, config) : undefined
  const keyRemoval = await planOwnedKeyRemoval(projectRoot, syncState, activation?.keep)
  const settingsFiles = await commitOwnedKeyRemoval(projectRoot, keyRemoval)
  if (settingsFiles) renderer.renderSuccess(M.ownedKeysRemoved(settingsFiles))
  keyRemoval.kept.forEach((key) => renderer.renderWarning(M.ownedKeyKept(key)))
  const {rootKept} = activation
    ? await runUninstallActivation(activation, projectRoot, keyRemoval.state ?? syncState)
    : {rootKept: false}
  const codex = isGlobalMode() ? await planUninstallCodex(projectRoot, config) : undefined
  if (codex) await runUninstallCodex(codex, projectRoot)

  // 3. Remove synced files. Backups hold local edits forge replaced, so they stay and are named.
  await removeSyncedFiles(projectRoot, syncState)
  for (const {link, entries} of linked) {
    const paths = Object.keys(entries).sort()
    renderer.renderWarning(CM.linkLeft(shown(link, isGlobalMode()), paths.length, paths))
  }
  const backups = await keptBackups(confinement, syncState)
  if (backups.length) renderer.renderDim(M.backupsKept(backups))

  // 4. Remove forge's own files under .crucible, and the directory once nothing else is in it
  const {left, unreadable} = await removeForgeFiles(
    projectRoot,
    FORGE_PATHS.filter((path) => !rootKept || path !== DROID_ACTIVATION_ROOT),
  )
  renderer.renderSuccess(M.configRemoved)
  if (left.length) renderer.renderDim(M.crucibleKept(left))
  if (unreadable.length) renderer.renderWarning(M.crucibleUnreadable(unreadable))

  logger.info('uninstall completed', {projectRoot})
  prompts.outro(M.done)
}

async function uninstallScheduler(projectRoot: string): Promise<void> {
  const backend = getSchedulerBackend()
  const installed = await backend.isInstalled(projectRoot)

  if (!installed) {
    renderer.renderDim(M.schedulerNotInstalled)
    return
  }

  try {
    await backend.uninstall(projectRoot)
    renderer.renderSuccess(M.schedulerRemoved)
  } catch {
    renderer.renderDim(M.schedulerNotInstalled)
  }
}

async function keptBackups(
  confinement: Awaited<ReturnType<typeof createConfinement>>,
  syncState: SyncState,
): Promise<string[]> {
  const found: string[] = []
  for (const path of Object.keys(syncState.files).sort()) {
    const backup = `${path}.bak`
    const info = await confinement
      .resolve(backup)
      .then((resolved) => lstat(resolved))
      .catch(() => null)
    if (info?.isFile()) found.push(backup)
  }
  return found
}

const createdFiles = (syncState: SyncState): string[] =>
  Object.entries(syncState.files)
    .filter(([, entry]) => !isKeyedEntry(entry) && !entry.preexisting)
    .map(([path]) => path)

async function removeSyncedFiles(projectRoot: string, syncState: SyncState): Promise<void> {
  const created = createdFiles(syncState)
  const kept = Object.entries(syncState.files)
    .filter(([, entry]) => !isKeyedEntry(entry) && entry.preexisting)
    .map(([path]) => path)

  if (created.length === 0) renderer.renderDim(M.syncedFilesNone)
  else {
    const {cleaned, errors} = await deleteSourceFiles(projectRoot, created)
    renderer.renderSuccess(M.syncedFilesRemoved(cleaned))
    if (errors) renderer.renderWarning(M.syncedFilesFailed(errors))
  }
  if (kept.length) renderer.renderDim(M.preexistingKept(kept.sort()))
}
