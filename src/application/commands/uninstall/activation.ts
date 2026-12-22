import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import type {ProjectConfig} from '@domain/config/types'
import type {ActivationLayout} from '@domain/plugins'
import {
  ACTIVATION_RUNS,
  activationLayout,
  CODEX_ENTRIES,
  CODEX_RUNS,
  isStale,
  PLUGIN_ACTIVATIONS,
  PLUGIN_HARNESSES,
  USER_MARKETPLACE,
} from '@domain/plugins'
import type {SyncState} from '@domain/sync/state'
import * as renderer from '@infrastructure/cli/renderer'
import type {KeyedValue} from '@infrastructure/config/keyed-merge'
import {
  ACTIVATION_RECORD_PATH,
  CODEX_ACTIVATION_RECORD_PATH,
  CODEX_ROOT,
  DROID_ACTIVATION_ROOT,
  DROID_SETTINGS,
  PLUGIN_CACHE_DIRS,
  readCodexMarketplaceEntry,
  readDroidActivationRegistry,
  registerDroidSettings,
  resolveCodexHome,
  resolvedPath,
} from '@infrastructure/plugins'

import type {ActivationState} from '../sync/activation'
import {pluginActivation, runActivation} from '../sync/activation'
import type {CodexActivationStep} from '../sync/codex-activation'
import {runCodexActivation} from '../sync/codex-activation'
import {PLUGIN_SOURCE_NAME} from '../sync/plugins'
import {UNINSTALL_MESSAGES as M} from './messages'

/** Spec 0003 §5 "Plan, report, uninstall": the activation step of `forge uninstall --global` (state table rows U1, U2). */
export interface UninstallActivation {
  state: ActivationState
  /** What the key removal keeps: the Droid marketplace key, at the cache root, while Droid records the Droid-only root. */
  keep: Record<string, {sourceName: string; values: KeyedValue[]}>
}

/** The step runs when the setting is `cli`, the activation record exists or Droid has a stale marketplace record. */
export async function planUninstallActivation(
  home: string,
  config: ProjectConfig,
): Promise<UninstallActivation | undefined> {
  const root = join(home, DROID_ACTIVATION_ROOT)
  // Sync's root is the home with symlinks resolved, so the kept key holds the value sync wrote.
  const cacheRoot = join(await resolvedPath(home), PLUGIN_CACHE_DIRS.user)
  const registry = await readDroidActivationRegistry(home, {root, cacheRoot})
  const resolvedRoot = await resolvedPath(root)
  const run = {run: ACTIVATION_RUNS.UNINSTALL, delivered: [], root: resolvedRoot, registry}
  const optedIn = pluginActivation(config) === PLUGIN_ACTIVATIONS.CLI
  if (!optedIn && !existsSync(join(home, ACTIVATION_RECORD_PATH)) && !isStale(run)) return undefined
  const layout = activationLayout(run)
  const keys = (key: ActivationLayout['marketplaceKey']) =>
    key === 'cache'
      ? registerDroidSettings({scope: 'user', marketplace: USER_MARKETPLACE, cacheRoot, plugins: []}).values
      : []
  return {
    state: {mode: ACTIVATION_RUNS.UNINSTALL, delivered: [], root, resolvedRoot, cacheRoot, registry, layout, keys},
    keep: {[DROID_SETTINGS.user]: {sourceName: PLUGIN_SOURCE_NAME, values: keys(layout.marketplaceKey)}},
  }
}

/**
 * Runs the step after forge removed its keys, then prints what is left: no later sync retries a command that failed or
 * was skipped here. Returns whether Droid still records the Droid-only root, which then stays with the marketplace key.
 */
export async function runUninstallActivation(
  activation: UninstallActivation,
  home: string,
  state: SyncState | undefined,
): Promise<{rootKept: boolean}> {
  const step = activation.state
  step.settings = {
    text: await readFile(join(home, DROID_SETTINGS.user), 'utf8').catch(() => null),
    owned: state?.files[DROID_SETTINGS.user]?.ownedKeys ?? {},
  }
  let after = step.registry
  try {
    after = await runActivation(step, home)
  } catch (error) {
    step.warnings = [
      ...(step.warnings ?? []),
      M.droidStepFailed(error instanceof Error ? error.message : String(error)),
    ]
  }
  if (step.lines?.length) {
    renderer.render(M.droidHeader)
    step.lines.forEach((line) => renderer.renderDim(`  ${line}`))
  }
  step.warnings?.forEach(renderer.renderWarning)
  const left = step.unfinished ?? []
  if (left.length) renderer.renderWarning(M.droidByHand)
  left.forEach(({command, key}) => renderer.renderDim(`  ${M.droidCommand(command, key)}`))
  const rootKept = after.marketplacePath === step.resolvedRoot
  if (rootKept) renderer.renderWarning(M.droidRootKept(step.root))
  return {rootKept}
}

/**
 * Spec 0008 §6 rows U1, U2: the Codex teardown of `forge uninstall --global` runs while Codex is enabled or something of
 * an earlier Codex delivery is left: the record, the Codex root, or Codex's marketplace entry at that root.
 */
export async function planUninstallCodex(
  home: string,
  config: ProjectConfig,
): Promise<CodexActivationStep | undefined> {
  const codexHome = resolveCodexHome(process.env, home, process.cwd())
  const root = join(home, CODEX_ROOT)
  const enabled = config.harnesses.some((harness) => harness.id === PLUGIN_HARNESSES.CODEX && harness.enabled !== false)
  const left =
    enabled ||
    existsSync(join(home, CODEX_ACTIVATION_RECORD_PATH)) ||
    existsSync(root) ||
    (await readCodexMarketplaceEntry(codexHome, root)) === CODEX_ENTRIES.AT_ROOT
  if (!left) return undefined
  return {run: CODEX_RUNS.UNINSTALL, delivered: [], root, codexHome, codexHomeSet: Boolean(process.env.CODEX_HOME)}
}

/**
 * Runs the teardown before forge removes the Codex root and record, then prints what is left: no later sync retries a
 * command that failed or was skipped here.
 */
export async function runUninstallCodex(step: CodexActivationStep, home: string): Promise<void> {
  try {
    await runCodexActivation(step, home)
  } catch (error) {
    step.warnings = [
      ...(step.warnings ?? []),
      M.codexStepFailed(error instanceof Error ? error.message : String(error)),
    ]
  }
  if (step.lines?.length) {
    renderer.render(M.codexHeader)
    step.lines.forEach((line) => renderer.renderDim(`  ${line}`))
  }
  step.warnings?.forEach(renderer.renderWarning)
  const left = step.unfinished ?? []
  if (left.length) renderer.renderWarning(M.codexByHand)
  left.forEach((command) => renderer.renderDim(`  ${command}`))
}
