/**
 * Spec 0003 §5 "Droid CLI activation": the pure decisions behind the opt-in activation step. Every row of the §5
 * state table follows from three inputs read fresh on each run: what the run delivers to Droid, Droid's registry and
 * the activation record. Infrastructure reads those, runs the commands and writes the record.
 */

/** The marketplace name of forge's user-scope cache root, and of the Droid-only root Droid registers it from. */
export const USER_MARKETPLACE = 'crucible-forge-user'

export const PLUGIN_ACTIVATIONS = {SETTINGS: 'settings', CLI: 'cli'} as const
export type PluginActivation = (typeof PLUGIN_ACTIVATIONS)[keyof typeof PLUGIN_ACTIVATIONS]

/** A committed `forge sync --global` in either mode, or a `forge uninstall --global` that runs the step. */
export const ACTIVATION_RUNS = {...PLUGIN_ACTIVATIONS, UNINSTALL: 'uninstall'} as const
export type ActivationRun = (typeof ACTIVATION_RUNS)[keyof typeof ACTIVATION_RUNS]

export const ACTIVATION_STEPS = {
  MARKETPLACE: 'marketplace',
  INSTALL: 'install',
  UNINSTALL: 'uninstall',
  CLEANUP: 'cleanup',
} as const
export type ActivationStep = (typeof ACTIVATION_STEPS)[keyof typeof ACTIVATION_STEPS]

export const COMMAND_OUTCOMES = {
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  TIMED_OUT: 'timed-out',
  /** The ownership check skipped it: its settings key holds a value forge did not write. */
  SKIPPED_OWNER: 'skipped-owner',
  /** Not run because an earlier command failed or timed out. */
  SKIPPED: 'skipped',
} as const
export type CommandOutcome = (typeof COMMAND_OUTCOMES)[keyof typeof COMMAND_OUTCOMES]

/** The settings key Droid writes or deletes for the forge marketplace, named the way warnings print it. */
export const MARKETPLACE_KEY = `extraKnownMarketplaces["${USER_MARKETPLACE}"]`
export const pluginId = (name: string) => `${name}@${USER_MARKETPLACE}`
export const pluginKey = (name: string) => `enabledPlugins["${pluginId(name)}"]`

/** What Droid's registry under `~/.factory/plugins/` says about forge's marketplace. */
export interface DroidRegistry {
  /** Droid's record of `crucible-forge-user`: its path with symlinks resolved, or null when Droid has none. */
  marketplacePath: string | null
  /** Plugins Droid records as installed from `crucible-forge-user` at user scope. */
  installed: readonly string[]
}

/** The activation record as read: a missing, unreadable or other-version file reads as empty. */
export interface ActivationRecord {
  /** The `droid` the last command ran with. */
  droid?: string
  /** Per plugin, the `outputs.droid` hash forge last installed or updated. */
  plugins: Readonly<Record<string, string>>
}

export interface DeliveredPlugin {
  name: string
  /** The lock entry's `outputs.droid` hash. */
  hash: string
}

export interface ActivationInput {
  run: ActivationRun
  /** The plugins this run delivers to Droid at user scope; none for an uninstall. */
  delivered: readonly DeliveredPlugin[]
  /** The Droid-only root, symlinks resolved the same way as `registry.marketplacePath`. */
  root: string
  registry: DroidRegistry
  record: ActivationRecord
  /** Settings keys (`MARKETPLACE_KEY`, `pluginKey`) that hold a value forge did not write: Droid may not touch them. */
  foreignKeys: ReadonlySet<string>
}

export interface ActivationCommand {
  step: ActivationStep
  /** The arguments after `droid`. */
  args: readonly string[]
  /** The settings key the command writes or deletes. */
  key: string
  /** The plugin it installs, updates or uninstalls. */
  plugin?: string
  /** For `install` and `update`: the hash the record keeps once it succeeds. */
  hash?: string
}

export interface ActivationPlan {
  /** In order; `skipped` marks a command the ownership check skips, with a warning naming its key. */
  commands: Array<ActivationCommand & {skipped?: true}>
  /** Record entries whose plugin Droid no longer records: dropped without a command. */
  dropped: string[]
}

/** The Droid-only root and the Droid marketplace key, as the sync transaction and the key restore leave them. */
export interface ActivationLayout {
  root: 'write' | 'keep' | 'remove'
  /** Where `extraKnownMarketplaces["crucible-forge-user"]` points, or `none` when forge owns no such key. */
  marketplaceKey: 'root' | 'cache' | 'none'
}

const usesRoot = (run: ActivationRun, delivered: number) => run === ACTIVATION_RUNS.CLI && delivered > 0

/** Droid records forge's marketplace at the Droid-only root while the run does not use it (§5 "Marketplace cleanup"). */
export function isStale(input: Pick<ActivationInput, 'run' | 'delivered' | 'root' | 'registry'>): boolean {
  return input.registry.marketplacePath === input.root && !usesRoot(input.run, input.delivered.length)
}

/**
 * The state table's "Sync transaction" column, and the key restore's target after the commands. While a stale record
 * exists, the root and a cache-root marketplace key stay so `marketplace remove` can succeed.
 */
export function activationLayout(
  input: Pick<ActivationInput, 'run' | 'delivered' | 'root' | 'registry'>,
): ActivationLayout {
  if (usesRoot(input.run, input.delivered.length)) return {root: 'write', marketplaceKey: 'root'}
  if (isStale(input)) return {root: 'keep', marketplaceKey: 'cache'}
  const needed = input.run === ACTIVATION_RUNS.SETTINGS && input.delivered.length > 0
  return {root: 'remove', marketplaceKey: needed ? 'cache' : 'none'}
}

const scoped = (verb: string, name: string) => ['plugin', verb, pluginId(name), '--scope', 'user']

// Own properties only: a plugin named `constructor` must not match what every object inherits.
const recorded = (plugins: Readonly<Record<string, string>>, name: string) =>
  Object.hasOwn(plugins, name) ? plugins[name] : undefined

/**
 * The state table's "Commands" column. With `afterMarketplace`, step 1 already ran and the registry was re-read, so
 * only steps 2 and 3 and the cleanup are planned.
 */
export function planActivation(input: ActivationInput, options: {afterMarketplace?: boolean} = {}): ActivationPlan {
  const {run, delivered, root, registry, record} = input
  const installed = new Set(registry.installed)
  const commands: ActivationCommand[] = []
  const uninstall = (name: string) =>
    commands.push({
      step: ACTIVATION_STEPS.UNINSTALL,
      args: scoped('uninstall', name),
      key: pluginKey(name),
      plugin: name,
    })
  if (usesRoot(run, delivered.length)) {
    if (!options.afterMarketplace && registry.marketplacePath !== root) {
      if (registry.marketplacePath !== null)
        commands.push({
          step: ACTIVATION_STEPS.MARKETPLACE,
          args: ['plugin', 'marketplace', 'remove', USER_MARKETPLACE],
          key: MARKETPLACE_KEY,
        })
      commands.push({
        step: ACTIVATION_STEPS.MARKETPLACE,
        args: ['plugin', 'marketplace', 'add', root],
        key: MARKETPLACE_KEY,
      })
    }
    for (const {name, hash} of delivered) {
      if (!installed.has(name))
        commands.push({
          step: ACTIVATION_STEPS.INSTALL,
          args: scoped('install', name),
          key: pluginKey(name),
          plugin: name,
          hash,
        })
      else if (recorded(record.plugins, name) !== hash)
        commands.push({
          step: ACTIVATION_STEPS.INSTALL,
          args: scoped('update', name),
          key: pluginKey(name),
          plugin: name,
          hash,
        })
    }
    const names = new Set(delivered.map(({name}) => name))
    registry.installed.filter((name) => !names.has(name)).forEach(uninstall)
  } else {
    const stale = isStale(input)
    // Without a stale record, Droid's own installs from the settings-declared marketplace are not forge's to remove.
    const everyInstall = stale || run !== ACTIVATION_RUNS.SETTINGS
    registry.installed.filter((name) => everyInstall || Object.hasOwn(record.plugins, name)).forEach(uninstall)
    if (stale)
      commands.push({
        step: ACTIVATION_STEPS.CLEANUP,
        args: ['plugin', 'marketplace', 'remove', USER_MARKETPLACE],
        key: MARKETPLACE_KEY,
      })
  }
  return {
    commands: commands.map((command) => (input.foreignKeys.has(command.key) ? {...command, skipped: true} : command)),
    dropped: Object.keys(record.plugins).filter((name) => !installed.has(name)),
  }
}

/**
 * Whether a planned command runs, given the outcomes of the commands before it: a timeout skips everything after it;
 * a failed or skipped `marketplace remove` skips the `add` after it, which Droid refuses while it records another
 * path; a failed or skipped step 1 skips step 2 (Droid cannot install from a marketplace it lacks) but not step 3;
 * and the cleanup waits until every `uninstall` succeeded or was skipped by the ownership check, so a lost record
 * never hides a Droid copy still installed.
 */
export function mayRun(
  command: ActivationCommand,
  earlier: ReadonlyArray<{command: ActivationCommand; outcome: CommandOutcome}>,
): boolean {
  if (earlier.some(({outcome}) => outcome === COMMAND_OUTCOMES.TIMED_OUT)) return false
  const blocking = (step: ActivationStep, allowed: readonly CommandOutcome[]) =>
    earlier.some((entry) => entry.command.step === step && !allowed.includes(entry.outcome))
  if (command.step === ACTIVATION_STEPS.MARKETPLACE || command.step === ACTIVATION_STEPS.INSTALL)
    return !blocking(ACTIVATION_STEPS.MARKETPLACE, [COMMAND_OUTCOMES.SUCCEEDED])
  if (command.step === ACTIVATION_STEPS.CLEANUP)
    return !blocking(ACTIVATION_STEPS.UNINSTALL, [COMMAND_OUTCOMES.SUCCEEDED, COMMAND_OUTCOMES.SKIPPED_OWNER])
  return true
}

/**
 * The record's plugins after one command: `install` and `update` keep the new hash once they succeed; `uninstall`
 * drops the entry once it succeeds, and also when the ownership check skipped it, since that key now belongs to the
 * user and forge does not retry it. An `uninstall` that did not run to success keeps an entry, adding one with no hash
 * when the record had none (it was lost, or never had the plugin): the record is what keeps the teardown pending once
 * the sync has removed the lock, the cache and the root. Anything else leaves the entry for the next run to retry.
 */
export function recordAfter(
  plugins: Readonly<Record<string, string>>,
  command: ActivationCommand,
  outcome: CommandOutcome,
): Record<string, string> {
  // Spread, computed keys and Object.fromEntries define own properties; `next['__proto__'] = hash` would not.
  const {plugin} = command
  if (!plugin) return {...plugins}
  if (command.step === ACTIVATION_STEPS.INSTALL && outcome === COMMAND_OUTCOMES.SUCCEEDED)
    return {...plugins, [plugin]: command.hash!}
  if (
    command.step === ACTIVATION_STEPS.UNINSTALL &&
    (outcome === COMMAND_OUTCOMES.SUCCEEDED || outcome === COMMAND_OUTCOMES.SKIPPED_OWNER)
  )
    return Object.fromEntries(Object.entries(plugins).filter(([name]) => name !== plugin))
  if (command.step === ACTIVATION_STEPS.UNINSTALL) return {...plugins, [plugin]: recorded(plugins, plugin) ?? ''}
  return {...plugins}
}

/**
 * Whether the record file stays after the run. An uninstall always removes it, since no later sync reads it; a sync
 * deletes it once it has no entries and the re-read registry shows no stale marketplace record, so a pending
 * `uninstall` or cleanup is retried next time.
 */
export function keepRecord(run: ActivationRun, plugins: Readonly<Record<string, string>>, stale: boolean): boolean {
  if (run === ACTIVATION_RUNS.UNINSTALL) return false
  return Object.keys(plugins).length > 0 || stale
}
