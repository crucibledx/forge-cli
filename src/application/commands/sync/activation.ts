import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import type {ProjectConfig} from '@domain/config/types'
import type {
  ActivationCommand,
  ActivationInput,
  ActivationLayout,
  ActivationRecord,
  ActivationRun,
  CommandOutcome,
  DeliveredPlugin,
  DroidRegistry,
  PluginActivation,
} from '@domain/plugins'
import {
  ACTIVATION_RUNS,
  ACTIVATION_STEPS,
  COMMAND_OUTCOMES,
  isStale,
  keepRecord,
  MARKETPLACE_KEY,
  mayRun,
  planActivation,
  PLUGIN_ACTIVATIONS,
  PLUGIN_HARNESSES,
  pluginId,
  pluginKey,
  recordAfter,
  USER_MARKETPLACE,
} from '@domain/plugins'
import type {SyncStateEntry} from '@domain/sync/state'
import type {Mutation} from '@domain/sync/types'
import {MUTATION_TYPES} from '@domain/sync/types'
import type {KeyedValue, OwnedKey} from '@infrastructure/config/keyed-merge'
import {formatOwnedKey, hashOwnedValue, readKeyedValues} from '@infrastructure/config/keyed-merge'
import {
  ACTIVATION_RECORD_PATH,
  deleteActivationRecord,
  DROID_COMMAND_TIMEOUT_MS,
  DROID_MIN_VERSION,
  DROID_SETTINGS,
  meetsDroidMinimum,
  parseDroidVersion,
  PLUGIN_INSTALL_CHECKS,
  readActivationRecord,
  readDroidActivationRegistry,
  RECORD_STATES,
  resolveDroid,
  runDroid,
} from '@infrastructure/plugins'
import {writeActivationRecord} from '@infrastructure/plugins'

import {restoreKeys} from './key-restore'
import {SYNC_MESSAGES} from './messages'
import type {PluginReport} from './plugins'

const messagesFor = (run: ActivationRun) =>
  run === ACTIVATION_RUNS.UNINSTALL ? SYNC_MESSAGES.uninstallActivation : SYNC_MESSAGES.activation

/** The settings file as the committed run leaves it: what the ownership check compares forge's keys against. */
export interface SettingsSnapshot {
  text: string | null
  /** State v3 `ownedKeys` of `~/.factory/settings.json` after the run. */
  owned: Readonly<Record<string, string>>
}

/** Spec 0003 §5 "Droid CLI activation", for a user sync with Droid enabled or a `forge uninstall --global`. */
export interface ActivationState {
  mode: ActivationRun
  delivered: DeliveredPlugin[]
  /** The Droid-only root, absolute, and the same path with symlinks resolved. */
  root: string
  resolvedRoot: string
  cacheRoot: string
  /** Droid's registry as read before planning the transaction. */
  registry: DroidRegistry
  layout: ActivationLayout
  /** The Droid registrar's desired keys for this run with the marketplace key where `layout` puts it. */
  keys: (marketplaceKey: ActivationLayout['marketplaceKey']) => KeyedValue[]
  settings?: SettingsSnapshot
  /** Dry run: the commands the step would run. Committed run: the commands that succeeded. */
  lines?: string[]
  warnings?: string[]
  /** Committed run: each planned command that did not succeed, with the key that blocked it when the ownership check did. */
  unfinished?: Array<{command: string; key?: string}>
}

/** The `droid` entry's opt-in; `settings` when absent. */
export const pluginActivation = (config: ProjectConfig): PluginActivation =>
  config.harnesses.find((harness) => harness.id === PLUGIN_HARNESSES.DROID)?.plugin_activation ??
  PLUGIN_ACTIVATIONS.SETTINGS

/**
 * The step follows every committed user sync with Droid enabled, and the dry run previews it. With `settings` it only
 * runs a command to tear down what an earlier `cli` left (the record's plugins or a stale marketplace record).
 */
export const stepRuns = (state: ActivationState | undefined): state is ActivationState => state !== undefined

export async function plannedDroidSettings(
  root: string,
  mutations: readonly Mutation[],
  keyed: Readonly<Record<string, SyncStateEntry | null>>,
): Promise<SettingsSnapshot> {
  const path = DROID_SETTINGS.user
  const merge = mutations.find((mutation) => mutation.type === MUTATION_TYPES.KEYED_MERGE && mutation.path === path)
  const text =
    merge?.type === MUTATION_TYPES.KEYED_MERGE
      ? merge.content
      : await readFile(join(root, path), 'utf8').catch(() => null)
  return {text, owned: keyed[path]?.ownedKeys ?? {}}
}

/**
 * Ownership check: the keys Droid's commands would write or delete that are present without the value state records
 * for them. Those belong to the user, and the planner skips their commands.
 */
function foreignKeys(settings: SettingsSnapshot | undefined, names: Iterable<string>): Set<string> {
  if (!settings?.text) return new Set()
  const keys: Array<{label: string; key: OwnedKey}> = [
    {label: MARKETPLACE_KEY, key: {kind: 'member', path: ['extraKnownMarketplaces', USER_MARKETPLACE]}},
    ...[...new Set(names)].map((name) => ({
      label: pluginKey(name),
      key: {kind: 'member' as const, path: ['enabledPlugins', pluginId(name)]},
    })),
  ]
  const values = readKeyedValues(
    settings.text,
    keys.map(({key}) => key),
  )
  return new Set(
    keys
      .filter(({key}, i) => {
        const id = formatOwnedKey(key)
        const owned = Object.hasOwn(settings.owned, id) ? settings.owned[id] : undefined
        return values[i].found && owned !== hashOwnedValue(values[i].value)
      })
      .map(({label}) => label),
  )
}

const inputFor = (state: ActivationState, record: ActivationRecord, registry: DroidRegistry): ActivationInput => ({
  run: state.mode,
  delivered: state.delivered,
  root: state.resolvedRoot,
  registry,
  record,
  foreignKeys: foreignKeys(state.settings, [
    ...state.delivered.map(({name}) => name),
    ...registry.installed,
    ...Object.keys(record.plugins),
  ]),
})

export const commandLine = (command: Pick<ActivationCommand, 'args'>) =>
  ['droid', ...command.args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg))].join(' ')

const recordPath = join('~', ACTIVATION_RECORD_PATH).replaceAll('\\', '/')

/** The dry run runs no command, not even `droid --version`: it lists what the step would run. */
export async function previewActivation(state: ActivationState, home: string): Promise<void> {
  const M = messagesFor(state.mode)
  const read = await readActivationRecord(home)
  state.warnings = read.state === RECORD_STATES.UNREADABLE ? [M.recordUnreadable(recordPath)] : []
  state.lines = planActivation(inputFor(state, read.record, state.registry)).commands.map((command) =>
    command.skipped ? M.wouldSkip(commandLine(command), command.key) : commandLine(command),
  )
}

export interface ActivationDependencies {
  resolve?: typeof resolveDroid
  run?: typeof runDroid
  timeoutMs?: number
}

const activationTimeout = () => Number(process.env.FORGE_TEST_DROID_TIMEOUT_MS) || DROID_COMMAND_TIMEOUT_MS

const firstLine = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) ?? ''

const without = (plugins: Readonly<Record<string, string>>, names: readonly string[]) =>
  Object.fromEntries(Object.entries(plugins).filter(([name]) => !names.includes(name)))

/**
 * Runs the step after the commit. Nothing here can roll the sync back: every failure is a warning, and the next sync
 * decides again from Droid's registry and the record, so it retries what failed. Returns Droid's registry as the
 * commands left it.
 */
export async function runActivation(
  state: ActivationState,
  home: string,
  dependencies: ActivationDependencies = {},
): Promise<DroidRegistry> {
  const M = messagesFor(state.mode)
  const lines: string[] = []
  const warnings: string[] = []
  const unfinished: NonNullable<ActivationState['unfinished']> = []
  state.lines = lines
  state.warnings = warnings
  state.unfinished = unfinished
  const roots = {root: state.root, cacheRoot: state.cacheRoot}
  const read = await readActivationRecord(home)
  if (read.state === RECORD_STATES.UNREADABLE) warnings.push(M.recordUnreadable(recordPath))
  let droid = read.record.droid
  let plugins: Record<string, string> = {...read.record.plugins}
  let saved = read.state === RECORD_STATES.OK ? JSON.stringify(plugins) : null
  const save = async () => {
    if (!droid) return
    try {
      await writeActivationRecord(home, {droid, plugins})
      saved = JSON.stringify(plugins)
    } catch (error) {
      warnings.push(M.recordWriteFailed(recordPath, error instanceof Error ? error.message : String(error)))
    }
  }
  const first = planActivation(inputFor(state, read.record, state.registry))
  plugins = without(plugins, first.dropped)
  let executed = 0
  const done: Array<{command: ActivationCommand; outcome: CommandOutcome}> = []
  let planned = first.commands
  try {
    if (first.commands.length) {
      const resolved = (dependencies.resolve ?? resolveDroid)(read.record.droid)
      const run = dependencies.run ?? runDroid
      const timeout = dependencies.timeoutMs ?? activationTimeout()
      if ('missing' in resolved)
        warnings.push(resolved.shellScript ? M.droidNeedsShell(resolved.shellScript) : M.droidMissing)
      else {
        const probe = await run(resolved.path, ['--version'], timeout)
        const version = probe.outcome === COMMAND_OUTCOMES.SUCCEEDED ? parseDroidVersion(probe.stdout) : null
        const probeLine = commandLine({args: ['--version']})
        if (probe.outcome === COMMAND_OUTCOMES.FAILED)
          warnings.push(M.probeFailed(probeLine, probe.exitCode, firstLine(probe.stderr)))
        else if (probe.outcome === COMMAND_OUTCOMES.TIMED_OUT) warnings.push(M.probeTimedOut(probeLine, timeout / 1000))
        else if (!version || !meetsDroidMinimum(version)) warnings.push(M.droidTooOld(version, DROID_MIN_VERSION))
        else {
          const path = resolved.path
          droid = path
          const execute = async (commands: ReturnType<typeof planActivation>['commands']) => {
            for (const command of commands) {
              let outcome: CommandOutcome
              if (command.skipped) {
                outcome = COMMAND_OUTCOMES.SKIPPED_OWNER
                warnings.push(M.ownerSkipped(commandLine(command), command.key))
              } else if (!mayRun(command, done)) outcome = COMMAND_OUTCOMES.SKIPPED
              else {
                const result = await run(path, command.args, timeout)
                executed++
                outcome = result.outcome
                if (outcome === COMMAND_OUTCOMES.SUCCEEDED) lines.push(M.ran(commandLine(command)))
                else if (outcome === COMMAND_OUTCOMES.FAILED)
                  warnings.push(M.failed(commandLine(command), result.exitCode, firstLine(result.stderr)))
                else warnings.push(M.timedOut(commandLine(command), timeout / 1000))
              }
              done.push({command, outcome})
              const before = JSON.stringify(plugins)
              plugins = recordAfter(plugins, command, outcome)
              if (outcome === COMMAND_OUTCOMES.SUCCEEDED || JSON.stringify(plugins) !== before) await save()
            }
          }
          const marketplace = first.commands.filter((command) => command.step === ACTIVATION_STEPS.MARKETPLACE)
          let rest = first.commands.filter((command) => command.step !== ACTIVATION_STEPS.MARKETPLACE)
          await execute(marketplace)
          if (marketplace.length) {
            // The effect of `marketplace remove` on existing installs was not probed: plan steps 2 and 3 afresh.
            const registry = await readDroidActivationRegistry(home, roots)
            const next = planActivation(inputFor(state, {droid, plugins}, registry), {afterMarketplace: true})
            plugins = without(plugins, next.dropped)
            rest = next.commands
            planned = [...marketplace, ...rest]
          }
          await execute(rest)
          const skipped = done.filter(({outcome}) => outcome === COMMAND_OUTCOMES.SKIPPED)
          if (skipped.length) warnings.push(M.skipped(skipped.map(({command}) => commandLine(command))))
        }
      }
    }
  } finally {
    // A missing droid or a run that threw leaves every planned command that did not succeed.
    const outcomes = new Map(done.map(({command, outcome}) => [command, outcome]))
    for (const command of planned) {
      const outcome = outcomes.get(command) ?? COMMAND_OUTCOMES.SKIPPED
      if (outcome !== COMMAND_OUTCOMES.SUCCEEDED)
        unfinished.push({
          command: commandLine(command),
          ...(outcome === COMMAND_OUTCOMES.SKIPPED_OWNER || command.skipped ? {key: command.key} : {}),
        })
    }
  }
  const after = await readDroidActivationRegistry(home, roots)
  if (executed)
    await restoreKeys(state, home, after).catch((error: unknown) =>
      warnings.push(M.keyRestoreFailed(error instanceof Error ? error.message : String(error))),
    )
  const stale = isStale({run: state.mode, delivered: state.delivered, root: state.resolvedRoot, registry: after})
  if (!keepRecord(state.mode, plugins, stale)) {
    if (read.state !== RECORD_STATES.MISSING || saved !== null) await deleteActivationRecord(home)
  } else if (JSON.stringify(plugins) !== saved) await save()
  return after
}

/** Runs the step and refreshes the #129 check line, which reports what Droid has installed after it. */
export async function activateAfterCommit(report: PluginReport, home: string): Promise<void> {
  const state = report.activation
  if (!stepRuns(state)) return
  try {
    await runActivation(state, home)
  } catch (error) {
    state.warnings = [
      ...(state.warnings ?? []),
      SYNC_MESSAGES.activation.stepFailed(error instanceof Error ? error.message : String(error)),
    ]
  }
  const check = PLUGIN_INSTALL_CHECKS[PLUGIN_HARNESSES.DROID]
  if (check && report.harnessInstalled[PLUGIN_HARNESSES.DROID]) {
    const installed = await check(home)
    report.harnessInstalled[PLUGIN_HARNESSES.DROID] = state.delivered
      .map(({name}) => name)
      .filter((name) => installed.has(pluginId(name)))
  }
}
