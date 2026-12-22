/**
 * Spec 0008 §6 "Codex CLI activation": the pure decisions behind the step that installs forge's Codex plugins with the
 * codex CLI. Every row of the §6 state table follows from three inputs read fresh on each run: what the run delivers
 * to Codex, Codex's state under `$CODEX_HOME` and the Codex activation record. Infrastructure reads those, runs the
 * commands and writes the record.
 */
import type {CommandOutcome, DeliveredPlugin} from './activation'
import {COMMAND_OUTCOMES, pluginId, USER_MARKETPLACE} from './activation'

/** A committed `forge sync --global` (or `forge plugin add|remove|update --global`), or a `forge uninstall --global`. */
export const CODEX_RUNS = {SYNC: 'sync', UNINSTALL: 'uninstall'} as const
export type CodexRun = (typeof CODEX_RUNS)[keyof typeof CODEX_RUNS]

export const CODEX_STEPS = {MARKETPLACE: 'marketplace', ADD: 'add', REMOVE: 'remove', CLEANUP: 'cleanup'} as const
export type CodexStep = (typeof CODEX_STEPS)[keyof typeof CODEX_STEPS]

/** Where Codex's `marketplaces.crucible-forge-user` entry points, relative to forge's Codex root. */
export const CODEX_ENTRIES = {AT_ROOT: 'at-root', ELSEWHERE: 'elsewhere', NONE: 'none'} as const
export type CodexEntry = (typeof CODEX_ENTRIES)[keyof typeof CODEX_ENTRIES]

/** One plugin Codex knows from `crucible-forge-user`: configured in `config.toml`, installed in its cache, or both. */
export interface CodexPluginState {
  name: string
  /** `plugins."<name>@crucible-forge-user"` exists. */
  configured: boolean
  /** Its `enabled` is `false`. */
  disabled: boolean
  /** The cache holds a valid version directory for it. */
  installed: boolean
}

export interface CodexState {
  marketplace: CodexEntry
  plugins: readonly CodexPluginState[]
}

/** The Codex activation record as read: a missing, unreadable or other-version file reads as empty. */
export interface CodexRecord {
  /** The `codex` the last command ran with. */
  codex?: string
  /** The `$CODEX_HOME` the last command ran against. */
  codexHome?: string
  /** Per plugin, the `outputs.codex` hash forge last added. */
  plugins: Readonly<Record<string, string>>
}

export interface CodexActivationInput {
  run: CodexRun
  /** The plugins this run delivers to Codex; none for an uninstall. */
  delivered: readonly DeliveredPlugin[]
  /** Forge's Codex root, absolute: the source of `plugin marketplace add`. */
  root: string
  state: CodexState
  record: CodexRecord
}

export interface CodexCommand {
  step: CodexStep
  /** The arguments after `codex`. */
  args: readonly string[]
  /** The plugin it adds or removes. */
  plugin?: string
  /** For `add`: the hash the record keeps once it succeeds. */
  hash?: string
}

export interface CodexActivationPlan {
  commands: CodexCommand[]
  /** Record entries whose plugin Codex no longer records: dropped without a command. */
  dropped: string[]
  /** Delivered plugins the user disabled in Codex: forge does not update them; `outOfDate` when the record hash differs. */
  disabled: Array<{name: string; outOfDate: boolean}>
}

const recorded = (plugins: Readonly<Record<string, string>>, name: string) =>
  Object.hasOwn(plugins, name) ? plugins[name] : undefined

const known = (plugin: CodexPluginState) => plugin.configured || plugin.installed

const marketplace = (verb: 'add' | 'remove', target: string): CodexCommand => ({
  step: CODEX_STEPS.MARKETPLACE,
  args: ['plugin', 'marketplace', verb, target],
})

/**
 * The state table's commands. With `afterMarketplace`, step 1 already ran and the state was re-read, so only steps 2
 * and 3 and the cleanup are planned.
 */
export function planCodexActivation(
  input: CodexActivationInput,
  options: {afterMarketplace?: boolean} = {},
): CodexActivationPlan {
  const {run, delivered, root, state, record} = input
  const byName = new Map(state.plugins.filter(known).map((plugin) => [plugin.name, plugin]))
  const commands: CodexCommand[] = []
  const disabled: CodexActivationPlan['disabled'] = []
  const remove = (name: string) =>
    commands.push({step: CODEX_STEPS.REMOVE, args: ['plugin', 'remove', pluginId(name)], plugin: name})
  if (run === CODEX_RUNS.SYNC && delivered.length) {
    if (!options.afterMarketplace && state.marketplace !== CODEX_ENTRIES.AT_ROOT) {
      // Codex refuses `add` while it records the name from another source; the installs stay recorded.
      if (state.marketplace === CODEX_ENTRIES.ELSEWHERE) commands.push(marketplace('remove', USER_MARKETPLACE))
      commands.push(marketplace('add', root))
    }
    for (const {name, hash} of delivered) {
      const plugin = byName.get(name)
      if (plugin?.configured && plugin.disabled)
        disabled.push({name, outOfDate: recorded(record.plugins, name) !== hash})
      // Codex keys its copy by manifest version, which a `local` source keeps across content changes: the hash decides.
      else if (!plugin?.installed || recorded(record.plugins, name) !== hash)
        commands.push({step: CODEX_STEPS.ADD, args: ['plugin', 'add', pluginId(name)], plugin: name, hash})
    }
    const names = new Set(delivered.map(({name}) => name))
    ;[...byName.keys()].filter((name) => !names.has(name)).forEach(remove)
  } else {
    ;[...byName.keys()].forEach(remove)
    if (state.marketplace !== CODEX_ENTRIES.NONE)
      commands.push({...marketplace('remove', USER_MARKETPLACE), step: CODEX_STEPS.CLEANUP})
  }
  return {commands, dropped: Object.keys(record.plugins).filter((name) => !byName.has(name)), disabled}
}

/**
 * Whether a planned command runs, given the outcomes of the commands before it: a timeout skips everything after it;
 * a failed or skipped step-1 `remove` skips its `add`; a failed or skipped step 1 skips step 2 (Codex cannot add from
 * a marketplace it lacks) but not step 3, which works without the marketplace; and the cleanup waits until every
 * step 3 succeeded, since removing the marketplace first would leave installs recorded but hidden.
 */
export function mayRunCodex(
  command: CodexCommand,
  earlier: ReadonlyArray<{command: CodexCommand; outcome: CommandOutcome}>,
): boolean {
  if (earlier.some(({outcome}) => outcome === COMMAND_OUTCOMES.TIMED_OUT)) return false
  const blocked = (step: CodexStep) =>
    earlier.some((entry) => entry.command.step === step && entry.outcome !== COMMAND_OUTCOMES.SUCCEEDED)
  if (command.step === CODEX_STEPS.MARKETPLACE || command.step === CODEX_STEPS.ADD)
    return !blocked(CODEX_STEPS.MARKETPLACE)
  if (command.step === CODEX_STEPS.CLEANUP) return !blocked(CODEX_STEPS.REMOVE)
  return true
}

/**
 * The record's plugins after one command: a successful `add` keeps the new hash; a successful `remove` drops the entry.
 * A `remove` that did not succeed keeps an entry, adding one with no hash when the record had none, so the record
 * keeps the teardown pending once the sync has removed the lock and the cache. Anything else leaves the entry for the
 * next run to retry.
 */
export function codexRecordAfter(
  plugins: Readonly<Record<string, string>>,
  command: CodexCommand,
  outcome: CommandOutcome,
): Record<string, string> {
  // Spread, computed keys and Object.fromEntries define own properties; `next['__proto__'] = hash` would not.
  const {plugin} = command
  if (!plugin) return {...plugins}
  if (command.step === CODEX_STEPS.ADD && outcome === COMMAND_OUTCOMES.SUCCEEDED)
    return {...plugins, [plugin]: command.hash!}
  if (command.step === CODEX_STEPS.REMOVE && outcome === COMMAND_OUTCOMES.SUCCEEDED)
    return Object.fromEntries(Object.entries(plugins).filter(([name]) => name !== plugin))
  if (command.step === CODEX_STEPS.REMOVE) return {...plugins, [plugin]: recorded(plugins, plugin) ?? ''}
  return {...plugins}
}

/**
 * Whether the record file stays after the run. An uninstall always removes it; a sync deletes it once it has no
 * entries and the state, re-read after the commands, has no Codex marketplace entry.
 */
export function keepCodexRecord(run: CodexRun, plugins: Readonly<Record<string, string>>, entry: CodexEntry): boolean {
  if (run === CODEX_RUNS.UNINSTALL) return false
  return Object.keys(plugins).length > 0 || entry !== CODEX_ENTRIES.NONE
}
