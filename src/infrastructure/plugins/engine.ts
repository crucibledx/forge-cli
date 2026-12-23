import type {CompileHarnessData, CompileInputs, CompileResult} from '@domain/compile'
import {
  compile as compileUnit,
  compileInputs,
  COMPILER_VERSION,
  harnessSourceVersion,
  stampEmitted,
} from '@domain/compile'
import type {CompileConfig} from '@domain/config/types'
import type {
  DeliveredFiles,
  EnabledCompileLockEntry,
  LockAction,
  PluginConfig,
  PluginLock,
  PluginLockEntry,
  PluginPackage,
  PluginScope,
} from '@domain/plugins'
import {
  buildPluginLock,
  decideLockAction,
  hashDelivered,
  hashPluginFiles,
  LOCK_ACTIONS,
  lockedSource,
  NATIVE_MESSAGES,
  sourceWarnings,
} from '@domain/plugins'

import {readCachedOutput, readCachedPlugin} from './cache'
import {checkPluginFiles} from './check'
import {PluginSourceError, PluginValidationError} from './errors'
import type {AcquiredPlugin, PluginSourceContext} from './source'
import {acquirePluginSource} from './source'

/** Produces the files forge delivers for one harness (the emitters of #56/#57). */
export type PluginDeliver = (pkg: PluginPackage) => DeliveredFiles

export interface LockPluginsInput {
  /** The `plugins:` entries of one scope. */
  plugins: readonly PluginConfig[]
  /** That scope's current lock (`emptyPluginLock()` when there is none). */
  lock: PluginLock
  context: PluginSourceContext
  /** That scope's plugin cache root; a matching cached package avoids a fetch. */
  cacheRoot: string
  /** Harnesses a plugin targets when its config lists none: the enabled harnesses. */
  defaultHarnesses: readonly string[]
  /**
   * Disabled harnesses whose settings registration the caller keeps. A previously installed output of one is frozen:
   * its hash carries into the new lock untouched (nothing is re-emitted), so the delivered tree, catalog entry and
   * variant survive exactly as installed while the harness is disabled.
   */
  retain?: readonly string[]
  /** Emitters by harness. A targeted harness without one is reported in `skipped`, not delivered. */
  deliver: Readonly<Partial<Record<string, PluginDeliver>>>
  /** Harnesses whose plugin capability excludes this scope: targeted, they are skipped as `user-scope-only`. */
  outOfScope?: readonly string[]
  /** Plugins whose git `ref` resolves again (`forge plugin update`); a ref that moved relocks to its new commit. */
  refresh?: ReadonlySet<string>
  /**
   * Compile units (spec 0005 §1): one compile per (harness, scope) over everything delivered to that harness,
   * before emission. Harnesses outside `support` emit v0.8 bytes. `compile.enabled: false` is the identity.
   */
  compile?: {
    scope: PluginScope
    config: CompileConfig
    support: Readonly<Partial<Record<string, CompileHarnessData>>>
    /**
     * The `inputs` each harness's on-disk compile manifest records. A unit whose fresh inputs equal both the lock's
     * `compile[<harness>].inputs` and its manifest's reuses the locked emitted trees from the cache instead of
     * compiling, provided every cached tree still hashes to the locked `outputs` (spec 0005 §5).
     */
    manifests?: Readonly<Partial<Record<string, {inputs: string}>>>
    /** Test seam; defaults to the domain compile. */
    run?: typeof compileUnit
  }
}

export const SKIP_REASONS = {
  NO_PLUGIN_SUPPORT: 'no-plugin-support',
  NOT_IN_MANIFEST: 'not-in-manifest',
  USER_SCOPE_ONLY: 'user-scope-only',
} as const
export type SkipReason = (typeof SKIP_REASONS)[keyof typeof SKIP_REASONS]

export interface LockedPlugin {
  config: PluginConfig
  entry: PluginLockEntry
  pkg: PluginPackage
  /** `locked`: installed verbatim from the lock; `resolve`: first lock; `relock`: see `reason`. */
  action: LockAction
  reason?: string
  /** Freshly emitted files per harness; only enabled harnesses are ever emitted. */
  outputs: Record<string, DeliveredFiles>
  /** Frozen output hashes carried from the previous lock for retained disabled harnesses (see LockPluginsInput). */
  retainedOutputs: Record<string, string>
  skipped: Array<{harness: string; reason: SkipReason}>
  warnings: string[]
}

export interface LockPluginsResult {
  lock: PluginLock
  plugins: LockedPlugin[]
  /** Names in the previous lock that the config no longer lists. */
  removed: string[]
  /** Per compiled harness: the unit's result, including the manifest rows and link edges. */
  compiles: Record<string, CompileResult>
  /** Harnesses whose unit reused the locked emitted trees: no compile ran, so they have no `compiles` entry. */
  reused: string[]
  /** Per compile unit (compiled or reused): the fresh `compile[<harness>]` lock entry. */
  compileLock: Record<string, EnabledCompileLockEntry>
  /** Per compile unit: the inputs behind `compileLock[<harness>].inputs`, with the per-part hashes. */
  compileInputs: Record<string, CompileInputs>
}

interface Acquired {
  config: PluginConfig
  previous?: PluginLockEntry
  action: LockAction
  reason?: string
  pkg: PluginPackage
  contentHash: string
  resolved?: string
  /** Harnesses this plugin is emitted for (targeted, deliverable, not ruled out by its manifest). */
  emitTargets: string[]
  skipped: LockedPlugin['skipped']
  warnings: string[]
}

/**
 * Spec 0003 §4 lock discipline for one scope. Reads sources and the cache but writes nothing forge protects, so a
 * failure (`PluginSourceError`, `PluginValidationError`) aborts before any write; the caller plans the lockfile and
 * cache writes (`serializePluginLock`, `pluginCacheFiles`) from the result.
 */
export async function lockPlugins(input: LockPluginsInput): Promise<LockPluginsResult> {
  const acquired: Acquired[] = []
  for (const config of input.plugins) acquired.push(await acquireOne(config, input))

  // Compile: one unit per (harness, scope), over everything delivered to that harness (spec 0005 §1). The inputs
  // fingerprint comes first: unchanged inputs with a verified cached tree reuse the locked outputs (spec 0005 §5).
  const compiles: Record<string, CompileResult> = {}
  const compiled = new Map<Acquired, Map<string, CompileResult['packages'][number]>>()
  const reusedOutputs = new Map<Acquired, Map<string, DeliveredFiles>>()
  const reused: string[] = []
  const compileLock: Record<string, EnabledCompileLockEntry> = {}
  const unitInputs: Record<string, CompileInputs> = {}
  if (input.compile?.config.enabled) {
    const run = input.compile.run ?? compileUnit
    const units = new Map<string, Acquired[]>()
    for (const plugin of acquired)
      for (const harness of plugin.emitTargets)
        if (input.compile.support[harness] !== undefined) units.set(harness, [...(units.get(harness) ?? []), plugin])
    for (const [harness, unit] of units) {
      const inputs = compileInputs({
        config: input.compile.config,
        harnessData: input.compile.support[harness],
        compilerVersion: COMPILER_VERSION,
        plugins: unit.map((plugin) => ({name: plugin.config.name, contentHash: plugin.contentHash})),
      })
      unitInputs[harness] = inputs
      compileLock[harness] = {enabled: true, inputs: inputs.hash, compiler: COMPILER_VERSION}
      const hits = await reuseLockedUnit(harness, unit, inputs.hash, input)
      if (hits) {
        reused.push(harness)
        for (const [plugin, delivered] of hits)
          reusedOutputs.set(plugin, (reusedOutputs.get(plugin) ?? new Map()).set(harness, delivered))
        continue
      }
      const result = run({
        packages: unit.map((plugin) => plugin.pkg),
        harness: harness as never,
        scope: input.compile.scope,
        config: input.compile.config,
        harnessData: input.compile.support[harness],
      })
      compiles[harness] = result
      result.packages.forEach((compiledPackage, index) => {
        const perPlugin = compiled.get(unit[index]) ?? new Map()
        perPlugin.set(harness, compiledPackage)
        compiled.set(unit[index], perPlugin)
      })
    }
  }

  const plugins = acquired.map((plugin) => emitOne(plugin, input, compiled.get(plugin), reusedOutputs.get(plugin)))
  const entries = plugins.map((plugin) => plugin.entry)

  const names = new Set(input.plugins.map((plugin) => plugin.name))
  return {
    lock: buildPluginLock(entries),
    plugins,
    removed: input.lock.plugins.filter((entry) => !names.has(entry.name)).map((entry) => entry.name),
    compiles,
    reused,
    compileLock,
    compileInputs: unitInputs,
  }
}

/**
 * The locked emitted trees of a unit whose inputs are unchanged, read back from the cache with the rule files
 * delivered beside them, or null when any is missing or no longer hashes to its locked output (a cache miss: the
 * caller compiles and checks the result). The rules come from the cache too, not from a fresh emission, because
 * compile may have dropped some (a Claude Code rule repeated across plugins is emitted once). The executable bit is
 * never hashed, so it comes from the source package's emission, not from the cached tree.
 */
async function reuseLockedUnit(
  harness: string,
  unit: readonly Acquired[],
  inputs: string,
  input: LockPluginsInput,
): Promise<Map<Acquired, DeliveredFiles> | null> {
  const locked = input.lock.compile?.[harness]
  if (!locked?.enabled || locked.inputs !== inputs || locked.compiler !== COMPILER_VERSION) return null
  if (input.compile?.manifests?.[harness]?.inputs !== inputs) return null
  const deliver = input.deliver[harness]!
  const hits = new Map<Acquired, DeliveredFiles>()
  for (const plugin of unit) {
    const output = plugin.previous?.outputs[harness]
    if (!plugin.previous || output === undefined) return null
    const cached = await readCachedOutput(input.cacheRoot, plugin.previous, harness)
    if (!cached) return null
    const fresh = deliver(plugin.pkg)
    const executable = new Set(fresh.plugin.filter((file) => file.executable).map((file) => file.path))
    const delivered: DeliveredFiles = {
      ...cached,
      plugin: cached.plugin.map(({path, content}) => ({
        path,
        content,
        ...(executable.has(path) ? {executable: true} : {}),
      })),
    }
    if (hashDelivered(delivered) !== output) return null
    hits.set(plugin, delivered)
  }
  return hits
}

async function acquireOne(config: PluginConfig, input: LockPluginsInput): Promise<Acquired> {
  const previous = input.lock.plugins.find((entry) => entry.name === config.name)
  let {action, reason} = decideLockAction(config, previous)
  let acquired: AcquiredPlugin
  if (action !== LOCK_ACTIONS.LOCKED || !previous) acquired = await acquirePluginSource(config, input.context)
  else if (previous.source.type === 'git' && input.refresh?.has(config.name)) {
    acquired = await acquirePluginSource(config, input.context)
    if (acquired.resolved !== previous.resolved) [action, reason] = [LOCK_ACTIONS.RELOCK, 'ref moved']
  } else if (previous.source.type === 'git') acquired = await acquireLocked(config, previous, input)
  else {
    acquired = await acquirePluginSource(config, input.context)
    if (hashPluginFiles(acquired.files) !== previous.contentHash)
      [action, reason] = [LOCK_ACTIONS.RELOCK, 'local content changed']
  }
  const check = checkPluginFiles(acquired.files, {name: config.name}, acquired.dirs)
  if (!check.pkg) throw new PluginValidationError(config.name, check.errors)
  const pkg = check.pkg
  // A package without a manifest takes its configured name, so only a manifest can mismatch.
  if (pkg.manifestPath !== null && pkg.manifest.name !== config.name)
    throw new PluginValidationError(config.name, [NATIVE_MESSAGES.nameMismatch(pkg.manifestPath, pkg.manifest.name)])
  const supported = pkg.manifest.forge.harnesses
  const skipped: LockedPlugin['skipped'] = []
  const emitTargets: string[] = []
  const targeted = new Set(config.harnesses ?? input.defaultHarnesses)
  for (const harness of targeted) {
    if (input.outOfScope?.includes(harness)) skipped.push({harness, reason: SKIP_REASONS.USER_SCOPE_ONLY})
    else if (!input.deliver[harness]) skipped.push({harness, reason: SKIP_REASONS.NO_PLUGIN_SUPPORT})
    else if (supported && !supported.includes(harness)) skipped.push({harness, reason: SKIP_REASONS.NOT_IN_MANIFEST})
    else emitTargets.push(harness)
  }
  return {
    config,
    previous,
    action,
    reason,
    pkg,
    contentHash: hashPluginFiles(acquired.files),
    resolved: acquired.resolved,
    emitTargets,
    skipped,
    warnings: [...sourceWarnings(config), ...(acquired.warnings ?? []), ...check.warnings],
  }
}

async function acquireLocked(config: PluginConfig, entry: PluginLockEntry, input: LockPluginsInput) {
  const acquired: AcquiredPlugin =
    (await readCachedPlugin(input.cacheRoot, entry).then((files) => files && {files, resolved: entry.resolved})) ??
    (await acquirePluginSource(config, input.context, entry.resolved))
  if (hashPluginFiles(acquired.files) !== entry.contentHash)
    throw new PluginSourceError(
      config.name,
      `content at locked commit ${entry.resolved} does not match the lock's contentHash`,
    )
  return acquired
}

function emitOne(
  acquired: Acquired,
  input: LockPluginsInput,
  compiled: Map<string, CompileResult['packages'][number]> | undefined,
  reused: Map<string, DeliveredFiles> | undefined,
): LockedPlugin {
  const outputs: Record<string, DeliveredFiles> = {}
  const emitted: Record<string, string> = {}
  for (const harness of acquired.emitTargets) {
    const hit = reused?.get(harness)
    if (hit) {
      outputs[harness] = hit
      const lockedEmitted = acquired.previous?.emitted?.[harness]
      if (lockedEmitted !== undefined) emitted[harness] = lockedEmitted
      continue
    }
    const deliver = input.deliver[harness]!
    const compiledPackage = compiled?.get(harness)
    const style = input.compile?.support[harness]?.versionSuffix
    const version = harnessSourceVersion(acquired.pkg.manifest, style)
    const pkg = compiledPackage?.pkg ?? acquired.pkg
    const delivered = deliver(version === pkg.manifest.version ? pkg : {...pkg, manifest: {...pkg.manifest, version}})
    let final = version
    if (compiledPackage?.changed) {
      // Compile changed bytes: the emitted version, catalog entry and cache path gain the suffix, computed with
      // the harness's source version in place; outputs then hash the final bytes (spec 0005 §5).
      const stamped = stampEmitted(delivered, version, input.compile!.support[harness]!.versionSuffix)
      final = stamped.version
      outputs[harness] = stamped.delivered
    } else outputs[harness] = delivered
    if (final !== acquired.pkg.manifest.version) emitted[harness] = final
  }
  // Frozen retention: a retained disabled harness keeps its previous output hash instead of a fresh emission,
  // so its delivered files stay valid while its registration is retained (docs/safety-contract.md). The emitted
  // tree's version is retained with it, explicitly once the source version moves on, so catalog entries and cache
  // paths still resolve against the frozen tree.
  const retainedOutputs: Record<string, string> = {}
  const retainedEmitted: Record<string, string> = {}
  const previous = acquired.previous
  for (const harness of input.retain ?? []) {
    const hash = previous?.outputs[harness]
    if (previous && hash !== undefined && outputs[harness] === undefined) {
      retainedOutputs[harness] = hash
      const treeVersion = previous.emitted?.[harness] ?? previous.version
      if (treeVersion !== acquired.pkg.manifest.version) retainedEmitted[harness] = treeVersion
    }
  }
  const allEmitted = {...retainedEmitted, ...emitted}
  const entry: PluginLockEntry = {
    name: acquired.config.name,
    version: acquired.pkg.manifest.version,
    source: lockedSource(acquired.config.source),
    ...(acquired.resolved === undefined ? {} : {resolved: acquired.resolved}),
    contentHash: acquired.contentHash,
    outputs: {
      ...Object.fromEntries(Object.entries(outputs).map(([harness, files]) => [harness, hashDelivered(files)])),
      ...retainedOutputs,
    },
    ...(Object.keys(allEmitted).length ? {emitted: allEmitted} : {}),
  }
  return {
    config: acquired.config,
    entry,
    pkg: acquired.pkg,
    action: acquired.action,
    reason: acquired.reason,
    outputs,
    retainedOutputs,
    skipped: acquired.skipped,
    warnings: acquired.warnings,
  }
}
