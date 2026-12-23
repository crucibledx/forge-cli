import {existsSync} from 'node:fs'
import {join} from 'node:path'

import type {compile as compileUnit, CompileHarnessData, CompileInputs, CompileManifest} from '@domain/compile'
import {
  COMPILE_INPUT_PARTS,
  COMPILE_STATUSES,
  COMPILE_SUPPORT,
  compileManifestDocument,
  COMPILER_VERSION,
  LISTINGS,
  priorityHint,
  serializeCompileManifest,
  STORE_REASON,
} from '@domain/compile'
import type {CompileConfigInput} from '@domain/config/types'
import {effectiveCompileConfig} from '@domain/config/types'
import {getHarness} from '@domain/harnesses'
import type {
  CompileLockEntry,
  PluginActivation,
  PluginConfig,
  PluginHarnessId,
  PluginLock,
  PluginScope,
} from '@domain/plugins'
import {
  activationLayout,
  buildPluginLock,
  CODEX_RUNS,
  FACTORY_PRINT_RULES_FILE,
  LOCK_ACTIONS,
  PLUGIN_ACTIVATIONS,
  PLUGIN_EMITTERS,
  PLUGIN_HARNESS_IDS,
  PLUGIN_HARNESSES,
  PLUGIN_LAYOUTS,
  PLUGIN_SCOPES,
  portabilityReport,
} from '@domain/plugins'
import type {ResolvedTarget} from '@domain/sync/types'
import * as renderer from '@infrastructure/cli/renderer'
import type {KeyedValue} from '@infrastructure/config/keyed-merge'
import {executableOnPath} from '@infrastructure/fs'
import {createFileReader} from '@infrastructure/fs/reader'
import type {LockedPlugin} from '@infrastructure/plugins'
import {
  ACTIVATION_RECORD_PATH,
  CACHE_GITIGNORE,
  CODEX_ACTIVATION_RECORD_PATH,
  CODEX_CATALOG,
  CODEX_MARKETPLACE_ENTRY,
  CODEX_ROOT,
  codexRoot,
  COMPILE_MANIFEST_DIRS,
  COMPILE_MANIFEST_GITIGNORE,
  DROID_ACTIVATION_ROOT,
  droidRootCatalog,
  droidRootDir,
  findDuplicatePlugins,
  listCacheFiles,
  listCompileManifests,
  lockPlugins,
  MARKETPLACE_CATALOGS,
  marketplaceCatalog,
  marketplaceName,
  PLUGIN_CACHE_DIRS,
  PLUGIN_INSTALL_CHECKS,
  PLUGIN_LOCK_PATHS,
  PLUGIN_REGISTRARS,
  pluginCacheFiles,
  readCodexMarketplaceEntry,
  readCompileManifest,
  readDroidActivationRegistry,
  readPluginLock,
  resolveCodexHome,
  resolvedPath,
  serializePluginLock,
  SKIP_REASONS,
} from '@infrastructure/plugins'

import {homeDisplayPath} from '../shared/scope'
import {CommandError} from '../types'
import type {ActivationState} from './activation'
import type {CodexActivationStep} from './codex-activation'
import {harnessSummaries} from './compile-summary'
import {SYNC_MESSAGES} from './messages'

const M = SYNC_MESSAGES.plugins
export const PLUGIN_SOURCE_NAME = 'plugins'

/** A forge-owned file written whole and not tracked in sync state: the lockfile, cache files and catalogs. */
export interface ManagedFile {
  path: string
  content: string | Uint8Array
  executable?: boolean
}

/** One compile outcome line of the sync report (spec 0005 §5 sync discipline). */
export interface CompileNote {
  harness: string
  /** One-time v0.8 upgrade message, with the unit's status counts; `stored` deferred skills are not user-invocable. */
  upgrade?: {listed: number; deferred: number; stored: number}
  /** `inputs` changed: the named input that changed. */
  recompiled?: string
  /** Enabled and compile-capable, but compile has no support for it yet. */
  unsupported?: boolean
}

export interface PluginReport {
  scope: PluginScope
  marketplace: string
  plugins: LockedPlugin[]
  removed: string[]
  variants: PluginLock['variants']
  compile: CompileNote[]
  /** The manifest documents this plan writes for the enabled, compiled harnesses. */
  manifests: CompileManifest[]
  /**
   * Per harness, when skills were deferred for budget and `compile.priority` is empty: the plugins that lost the most
   * listing slots (spec 0005 §2).
   */
  priorityHints: Partial<Record<PluginHarnessId, Array<{plugin: string; deferred: number}>>>
  /**
   * Per harness with an install check: the delivered plugins its own registry records as installed. A delivered plugin
   * missing here is declared in the harness's settings but not installed.
   */
  harnessInstalled: Partial<Record<PluginHarnessId, string[]>>
  /** Plugins this sync enables that the harness settings file already enables from another marketplace. */
  duplicates: DuplicateNote[]
  /** `compile.enabled`: compile maps tool names in components written for the other harness (spec 0006 §5). */
  compiled: boolean
  /** Droid marketplace records of another name at forge's cache root or Droid-only root (the #125 workaround). */
  marketplaceDuplicates?: Array<{name: string; path: string}>
  /** User scope with Droid enabled: what the Droid CLI activation step decides from (spec 0003 §5). */
  activation?: ActivationState
  /** User scope with Codex enabled: the Codex CLI activation step (spec 0008 §6). */
  codexActivation?: CodexActivationStep
}

export interface DuplicateNote {
  harness: string
  plugin: string
  /** The other marketplace's `enabledPlugins` key, which the user disables to keep only forge's copy. */
  enabledKey: string
  forgeKey: string
  /** The settings file whose value for `enabledKey` wins, `~/`-prefixed under home. */
  file: string
  /** The other harnesses forge delivers the plugin to, for a `harnesses:` entry that leaves this one out. */
  otherHarnesses: string[]
  /** Forge's key is already enabled, from an earlier sync: only warn. Otherwise this sync would enable it. */
  forgeEnabled: boolean
}

export interface PluginPlan {
  files: ManagedFile[]
  /** Cache files to delete, relative to the sync root. */
  prune: string[]
  keyed: Array<{path: string; sourceName: string; values: KeyedValue[]}>
  /** Rule files delivered outside the plugin (Claude Code), synced and tracked like any other target. */
  targets: ResolvedTarget[]
  cacheDir: string
  report: PluginReport | null
}

/**
 * True when an earlier sync left a plugin install behind in this scope (lock entries or cache files, or at user scope
 * the Droid-only root, the Codex root or an activation record), so a config without sources or plugins is still a
 * valid sync: it removes what the install left, and retries a pending Droid or Codex teardown.
 */
export async function pluginInstallExists(root: string, scope: PluginScope): Promise<boolean> {
  const lock = await readPluginLock(join(root, PLUGIN_LOCK_PATHS[scope]))
  if (lock.plugins.length > 0 || (await listCacheFiles(join(root, PLUGIN_CACHE_DIRS[scope]))).length > 0) return true
  return (
    scope === PLUGIN_SCOPES.USER &&
    ((await activationLeftovers(root)) ||
      (await codexLeftovers(root, resolveCodexHome(process.env, root, process.cwd()))))
  )
}

/**
 * Spec 0008 §6 "Leftovers": the Codex root, the Codex activation record, or Codex's marketplace entry at the root (also
 * when the root was deleted by hand) leaves a teardown for a later user sync.
 */
async function codexLeftovers(home: string, codexHome: string): Promise<boolean> {
  const root = join(home, CODEX_ROOT)
  if (existsSync(join(home, CODEX_ACTIVATION_RECORD_PATH))) return true
  if ((await listCacheFiles(root, [CODEX_CATALOG])).length > 0) return true
  return (await readCodexMarketplaceEntry(codexHome, root)) === CODEX_MARKETPLACE_ENTRY.AT_ROOT
}

/**
 * What an earlier `plugin_activation: cli` can leave for a later user sync to tear down: the activation record, the
 * Droid-only root, or Droid's record of `crucible-forge-user` at that root (also when the root was deleted by hand).
 */
async function activationLeftovers(home: string): Promise<boolean> {
  const root = join(home, DROID_ACTIVATION_ROOT)
  if (existsSync(join(home, ACTIVATION_RECORD_PATH)) || (await listCacheFiles(root)).length > 0) return true
  const registry = await readDroidActivationRegistry(home, {root, cacheRoot: join(home, PLUGIN_CACHE_DIRS.user)})
  return registry.marketplacePath === (await resolvedPath(root))
}

/**
 * Applying the plan would enable forge's copy of a plugin next to another marketplace's, so the harness loads both:
 * `forge sync` refuses unless `--force`. An install that already did (an earlier --force, or a sync before this
 * check) keeps syncing with the warning. Read-only callers plan without applying and never refuse.
 */
export function refuseDuplicateEnables(report: PluginReport | null, force: boolean): void {
  const blocked = (report?.duplicates ?? []).filter((duplicate) => !duplicate.forgeEnabled)
  if (blocked.length && !force)
    throw new CommandError(blocked.map(M.duplicateBlocked).join(' '), M.duplicateBlockedHint)
}

/** A plugin's scope must match the config that declares it: one sync root is one transaction. */
export function validatePluginScopes(plugins: readonly PluginConfig[], scope: PluginScope): void {
  const misplaced = plugins.find((plugin) => (plugin.scope ?? scope) !== scope)
  if (!misplaced) return
  if (scope === PLUGIN_SCOPES.PROJECT) throw new CommandError(M.userInProject(misplaced.name), M.userInProjectHint)
  throw new CommandError(M.projectInUser(misplaced.name), M.projectInUserHint)
}

/**
 * Spec 0003 §4–§5 for one scope: lock, emit, cache, catalogs and registrar keys. Acquires and validates every plugin
 * before returning, so any source or validation error aborts the sync before a write.
 */
export async function planPlugins(input: {
  root: string
  home: string
  scope: PluginScope
  plugins: readonly PluginConfig[]
  enabled: ReadonlySet<string>
  /** The scope's raw `compile:` block; defaults apply. */
  compile?: CompileConfigInput
  /** Test seams: compile support data and the compile function itself. */
  compileSupport?: Readonly<Partial<Record<string, CompileHarnessData>>>
  compileRun?: typeof compileUnit
  /** Test seam for the node prerequisite check; defaults to the runtime's PATH resolver. */
  hasExecutable?: (name: string) => boolean | Promise<boolean>
  /** The user config's `plugin_activation` (spec 0003 §5); a project sync never activates through the CLI. */
  activation?: PluginActivation
  /** Codex's home, whose `config.toml` says whether Codex registered the Codex-only root; defaults to `$CODEX_HOME`. */
  codexHome?: string
  /** Plugins whose git `ref` resolves again (`forge plugin update`). */
  refresh?: ReadonlySet<string>
}): Promise<PluginPlan> {
  const {root, scope} = input
  const codexEnabled = scope === PLUGIN_SCOPES.USER && input.enabled.has(PLUGIN_HARNESSES.CODEX)
  const codexHome = input.codexHome ?? resolveCodexHome(process.env, input.home, process.cwd())
  const cacheDir = PLUGIN_CACHE_DIRS[scope]
  const cacheRoot = join(root, cacheDir)
  const lockPath = PLUGIN_LOCK_PATHS[scope]
  const hadLock = existsSync(join(root, lockPath))
  const lock = await readPluginLock(join(root, lockPath))
  // A newer compiler never relocks: refuse before any write, even when there is nothing else to do (spec 0005 §5).
  for (const [harness, entry] of Object.entries(lock.compile ?? {}))
    if (entry.compiler > COMPILER_VERSION)
      throw new CommandError(M.lockFromNewerCompiler(harness, entry.compiler, COMPILER_VERSION))
  const cached = await listCacheFiles(cacheRoot)
  const empty: PluginPlan = {files: [], prune: [], keyed: [], targets: [], cacheDir, report: null}
  if (!input.plugins.length && !lock.plugins.length && !cached.length) {
    const teardown =
      (scope === PLUGIN_SCOPES.USER &&
        input.enabled.has(PLUGIN_HARNESSES.DROID) &&
        (await activationLeftovers(root))) ||
      (codexEnabled && (await codexLeftovers(root, codexHome)))
    if (!teardown) return empty
  }

  const compileConfig = effectiveCompileConfig(input.compile)
  const compileSupport = input.compileSupport ?? COMPILE_SUPPORT

  const capable = [...input.enabled].map(getHarness).filter((harness) => harness.plugin)
  // Only enabled harnesses are delivered to; emitter availability is not installation eligibility. A disabled
  // harness keeps what it installed through frozen retention below, never through fresh emission.
  const deliver = Object.fromEntries(
    capable.map((harness) => {
      const emitter = PLUGIN_EMITTERS[harness.plugin!.emit]
      if (!emitter) throw new Error(`${harness.name} names an unknown plugin emitter: ${harness.plugin!.emit}`)
      return [harness.id, emitter]
    }),
  )
  const outOfScope = capable
    .filter((harness) => harness.plugin!.scopes && !harness.plugin!.scopes.includes(scope))
    .map((harness) => harness.id)
  const retainedHarnesses = PLUGIN_HARNESS_IDS.filter((harness) => !input.enabled.has(harness))
  const manifestDir = join(root, COMPILE_MANIFEST_DIRS[scope])
  // A manifest counts only while it records the inputs of the lock entry it was written with.
  const previousManifests: Partial<Record<PluginHarnessId, CompileManifest>> = {}
  for (const harness of PLUGIN_HARNESS_IDS) {
    const manifest = await readCompileManifest(manifestDir, harness)
    const entry = lock.compile?.[harness]
    if (manifest && entry?.enabled && manifest.inputs === entry.inputs) previousManifests[harness] = manifest
  }
  const result = await lockPlugins({
    plugins: input.plugins,
    lock,
    context: {root, home: input.home},
    cacheRoot,
    defaultHarnesses: [...input.enabled],
    retain: retainedHarnesses,
    deliver,
    outOfScope,
    refresh: input.refresh,
    compile: {
      scope,
      config: compileConfig,
      support: compileSupport,
      manifests: previousManifests,
      run: input.compileRun,
    },
  })
  // The generated Droid rules hook spawns node; fail before any write when a supported standalone install lacks it.
  const rulesPlugins = result.plugins
    .filter((plugin) =>
      plugin.outputs[PLUGIN_HARNESSES.DROID]?.plugin.some((file) => file.path === FACTORY_PRINT_RULES_FILE),
    )
    .map((plugin) => plugin.entry.name)
  if (rulesPlugins.length && !(await (input.hasExecutable ?? executableOnPath)('node')))
    throw new CommandError(M.nodeRequired(rulesPlugins.join(', ')), M.nodeRequiredHint)
  const marketplace = marketplaceName(scope, root)

  // Sync discipline (spec 0005 §5): decide each harness's compile lock entry, report line and output check.
  const compileNotes: CompileNote[] = []
  const compileMap: Record<string, CompileLockEntry> = {}
  const frozenManifests: PluginHarnessId[] = []
  for (const harness of PLUGIN_HARNESS_IDS) {
    const previous = lock.compile?.[harness]
    const fresh = result.compileLock[harness]
    if (!fresh) {
      if (compileConfig.enabled && capable.some((definition) => definition.id === harness) && !compileSupport[harness])
        compileNotes.push({harness, unsupported: true})
      else if (
        !compileConfig.enabled &&
        capable.some((definition) => definition.id === harness) &&
        compileSupport[harness]
      )
        compileMap[harness] = {enabled: false, compiler: COMPILER_VERSION}
      else if (previous && retainedHarnesses.includes(harness)) {
        // A frozen disabled harness keeps its compile entry and manifest, so re-enabling it later can still name
        // the input that changed; an enabled harness whose unit went away loses both.
        compileMap[harness] = previous
        if (previousManifests[harness]) frozenManifests.push(harness)
      }
      continue
    }
    compileMap[harness] = fresh
    const compiled = result.compiles[harness]
    // Reused unit: inputs unchanged and the locked outputs installed verbatim from the cache.
    if (!compiled) continue
    const listed = compiled.components.filter((row) => row.status === COMPILE_STATUSES.LISTED).length
    const deferred = compiled.components.filter((row) => row.status === COMPILE_STATUSES.DEFERRED).length
    const stored = storedCount(compiled.components)
    if (!previous) {
      // The v0.8 upgrade line appears once: when a v0.8 lock gains its first compile entries. A v2 lock that
      // gains a harness's first unit later (new compile support) upgrades silently.
      if (lock.sourceVersion === 1) compileNotes.push({harness, upgrade: {listed, deferred, stored}})
    } else if (!previous.enabled) {
      compileNotes.push({harness, recompiled: 'compile re-enabled'})
    } else if (previous.inputs !== fresh.inputs || previous.compiler !== COMPILER_VERSION) {
      compileNotes.push({
        harness,
        recompiled: recompileReason({
          previous,
          previousManifest: previousManifests[harness],
          current: result.compileInputs[harness],
          lock,
          plugins: result.plugins,
          harness,
        }),
      })
    } else {
      // Inputs unchanged: the compiler must reproduce the locked outputs byte for byte, else the build is broken.
      for (const plugin of result.plugins) {
        const lockedEntry = lock.plugins.find((entry) => entry.name === plugin.entry.name)
        const lockedHash = lockedEntry?.outputs[harness]
        const freshHash = plugin.entry.outputs[harness]
        if (lockedHash !== undefined && freshHash !== undefined && lockedHash !== freshHash)
          throw new CommandError(
            M.compileMismatch(plugin.entry.name, harness, join(COMPILE_MANIFEST_DIRS[scope], `${harness}.json`)),
          )
      }
    }
  }
  const finalLock = buildPluginLock(
    result.plugins.map((plugin) => plugin.entry),
    Object.keys(compileMap).length ? compileMap : undefined,
  )

  // Frozen retention (docs/safety-contract.md): a disabled harness keeps the delivered tree and catalog entry
  // its retained settings keys point at, even for a plugin the config no longer lists. The tree is pruned once
  // ownership permits cleanup: the harness is enabled again, or the keys are gone.
  const frozenPrefixes = lock.plugins.flatMap((entry) =>
    retainedHarnesses
      .filter((harness) => entry.outputs[harness] !== undefined)
      .map((harness) => `${entry.name}/${entry.emitted?.[harness] ?? entry.version}/${harness}/`),
  )
  const isFrozen = (path: string) => frozenPrefixes.some((prefix) => path.startsWith(prefix))

  const desired = new Map<string, ManagedFile>()
  const entries = result.plugins.map((plugin) => plugin.entry)
  for (const plugin of result.plugins)
    for (const file of pluginCacheFiles(plugin.entry, plugin.pkg.files, plugin.outputs)) desired.set(file.path, file)
  if (!result.plugins.length && !frozenPrefixes.length) desired.delete(CACHE_GITIGNORE.path)
  else
    for (const [harness, catalogPath] of Object.entries(MARKETPLACE_CATALOGS) as Array<[PluginHarnessId, string]>)
      desired.set(catalogPath, {
        path: catalogPath,
        content: marketplaceCatalog(
          marketplace,
          harness,
          // An enabled harness lists what this sync delivered; a disabled one keeps the frozen entries its
          // retained settings keys resolve against.
          (input.enabled.has(harness) ? entries : lock.plugins).filter((entry) => entry.outputs[harness] !== undefined),
        ),
      })

  const files: ManagedFile[] = [...desired.values()].map((file) => ({
    path: join(cacheDir, file.path),
    content: file.content,
    executable: file.executable === true,
  }))
  if (input.plugins.length || hadLock) files.push({path: lockPath, content: serializePluginLock(finalLock)})

  // Compile manifests (spec 0005 §2): one document per compiled harness; stale harness manifests are pruned.
  const manifestFiles = new Map<string, ManagedFile>()
  const manifests: CompileManifest[] = []
  const priorityHints: PluginReport['priorityHints'] = {}
  for (const [harness, inputs] of Object.entries(result.compileInputs)) {
    const variant = finalLock.variants[harness]
    const source = result.compiles[harness] ?? previousManifests[harness as PluginHarnessId]
    if (!variant || !source) continue
    const manifest = compileManifestDocument({
      harness: harness as PluginHarnessId,
      scope,
      enabled: true,
      compiler: COMPILER_VERSION,
      inputs,
      components: source.components,
      diagnostics: source.diagnostics,
      budget: source.budget,
      variant,
    })
    manifests.push(manifest)
    const hint = priorityHint(compileConfig, manifest.components)
    if (hint) priorityHints[harness as PluginHarnessId] = hint
    manifestFiles.set(`${harness}.json`, {
      path: join(COMPILE_MANIFEST_DIRS[scope], `${harness}.json`),
      content: serializeCompileManifest(manifest),
    })
  }
  for (const harness of frozenManifests)
    manifestFiles.set(`${harness}.json`, {
      path: join(COMPILE_MANIFEST_DIRS[scope], `${harness}.json`),
      content: serializeCompileManifest(previousManifests[harness]!),
    })
  if (manifestFiles.size)
    manifestFiles.set('.gitignore', {
      path: join(COMPILE_MANIFEST_DIRS[scope], '.gitignore'),
      content: COMPILE_MANIFEST_GITIGNORE.content,
    })
  files.push(...manifestFiles.values())
  const droidEnabled = capable.some((harness) => harness.id === PLUGIN_HARNESSES.DROID)
  const droidRegistry = droidEnabled
    ? await readDroidActivationRegistry(input.home, {root: join(input.home, DROID_ACTIVATION_ROOT), cacheRoot})
    : undefined
  const activation =
    scope === PLUGIN_SCOPES.USER && droidRegistry
      ? await activationRoot({root, cacheRoot, mode: input.activation, registry: droidRegistry, result, files})
      : undefined
  const codexPrune = codexEnabled ? await codexRootFiles({root, codexHome, result, files}) : []
  const codexActivation = codexEnabled ? codexStep(root, codexHome, result) : undefined
  const staleManifests = existsSync(manifestDir)
    ? (await listCompileManifests(manifestDir)).filter((name) => !manifestFiles.has(name))
    : []
  const staleGitignore = !manifestFiles.size && existsSync(join(manifestDir, '.gitignore'))

  const keyed: PluginPlan['keyed'] = []
  const harnessInstalled: PluginReport['harnessInstalled'] = {}
  const duplicates: DuplicateNote[] = []
  const readSettings = await settingsReader(root, input.home)
  for (const harness of capable) {
    const registrar = harness.plugin!.register
    // A harness without a registrar installs through its activation step instead of keyed settings (spec 0008 §1).
    if (registrar === undefined) continue
    const names = entries.filter((entry) => entry.outputs[harness.id] !== undefined).map((entry) => entry.name)
    const register = PLUGIN_REGISTRARS[registrar]
    if (!register) throw new Error(`${harness.name} names an unknown plugin registrar: ${registrar}`)
    if (harness.id === PLUGIN_HARNESSES.DROID && activation)
      // `none` only happens with no plugin delivered to Droid, so forge then owns no Droid key at all.
      activation.state.keys = (key) =>
        key === 'none'
          ? []
          : register({
              scope,
              marketplace,
              cacheRoot: key === 'root' ? activation.state.root : cacheRoot,
              plugins: names,
            }).values
    const droidKey = harness.id === PLUGIN_HARNESSES.DROID ? activation?.state.layout.marketplaceKey : undefined
    // While Droid has a stale record, the marketplace key stays (at the cache root) even with no plugin delivered.
    if (!names.length && droidKey !== 'cache') continue
    const registration = register({
      scope,
      marketplace,
      cacheRoot: droidKey === 'root' ? activation!.state.root : cacheRoot,
      plugins: names,
    })
    keyed.push({path: registration.path, sourceName: PLUGIN_SOURCE_NAME, values: registration.values})
    const check = PLUGIN_INSTALL_CHECKS[harness.id as PluginHarnessId]
    if (check) {
      const installed = await check(input.home)
      harnessInstalled[harness.id as PluginHarnessId] = names.filter((name) => installed.has(`${name}@${marketplace}`))
    }
    const layers = []
    for (const file of registration.enabledIn) layers.push({file, content: await readSettings(file)})
    // `path` is relative to the sync root, which is home in user scope; `enabledIn` names home files with `~/`.
    const writtenIn = scope === PLUGIN_SCOPES.USER ? `~/${registration.path}` : registration.path
    for (const {plugin, enabledKey, file, forgeEnabled} of findDuplicatePlugins(
      layers,
      names,
      marketplace,
      writtenIn,
    )) {
      const entry = entries.find((candidate) => candidate.name === plugin)!
      const otherHarnesses = Object.keys(entry.outputs).filter((id) => id !== harness.id)
      duplicates.push({
        harness: harness.name,
        plugin,
        enabledKey,
        forgeKey: `${plugin}@${marketplace}`,
        file,
        otherHarnesses,
        forgeEnabled,
      })
    }
  }
  return {
    files,
    prune: [
      ...cached.filter((path) => !desired.has(path) && !isFrozen(path)).map((path) => join(cacheDir, path)),
      ...staleManifests.map((name) => join(COMPILE_MANIFEST_DIRS[scope], name)),
      ...(staleGitignore ? [join(COMPILE_MANIFEST_DIRS[scope], '.gitignore')] : []),
      ...(activation?.prune ?? []),
      ...codexPrune,
    ],
    keyed,
    targets: ruleTargets(result.plugins, scope),
    cacheDir,
    report: {
      scope,
      marketplace,
      plugins: result.plugins,
      removed: result.removed,
      variants: finalLock.variants,
      compile: compileNotes,
      manifests,
      priorityHints,
      harnessInstalled,
      duplicates,
      compiled: compileConfig.enabled,
      marketplaceDuplicates: droidRegistry?.duplicates ?? [],
      ...(activation ? {activation: activation.state} : {}),
      ...(codexActivation ? {codexActivation} : {}),
    },
  }
}

/**
 * Spec 0003 §5 "Marketplace root": with `cli` and plugins for Droid, the Droid-only root holds a catalog and a copy of
 * each Droid tree, planned in the sync transaction so a rollback restores it. While Droid records a stale marketplace
 * there the root is kept as it is; otherwise forge removes it. Adds the root's files to `files`.
 */
async function activationRoot(input: {
  root: string
  cacheRoot: string
  mode: PluginActivation | undefined
  registry: ActivationState['registry']
  result: Awaited<ReturnType<typeof lockPlugins>>
  files: ManagedFile[]
}): Promise<{state: ActivationState; prune: string[]}> {
  const {root, registry, result, files} = input
  const droid = PLUGIN_HARNESSES.DROID
  const rootDir = join(root, DROID_ACTIVATION_ROOT)
  const entries = result.plugins.map((plugin) => plugin.entry).filter((entry) => entry.outputs[droid] !== undefined)
  const delivered = entries.map((entry) => ({name: entry.name, hash: entry.outputs[droid]!}))
  const mode = input.mode ?? PLUGIN_ACTIVATIONS.SETTINGS
  const resolvedRoot = await resolvedPath(rootDir)
  const layout = activationLayout({run: mode, delivered, root: resolvedRoot, registry})
  const wanted = new Set<string>()
  const add = (path: string, content: string | Uint8Array, executable = false) => {
    wanted.add(path)
    files.push({path: join(DROID_ACTIVATION_ROOT, path), content, executable})
  }
  if (layout.root === 'write') {
    for (const plugin of result.plugins) {
      const output = plugin.outputs[droid]
      if (!output) continue
      for (const file of output.plugin)
        add(`${droidRootDir(plugin.entry)}/${file.path}`, file.content, file.executable === true)
    }
    add(MARKETPLACE_CATALOGS[droid]!, droidRootCatalog(entries))
  }
  const existing = layout.root === 'keep' ? [] : await listCacheFiles(rootDir)
  return {
    state: {mode, delivered, root: rootDir, resolvedRoot, cacheRoot: input.cacheRoot, registry, layout, keys: () => []},
    prune: existing.filter((path) => !wanted.has(path)).map((path) => join(DROID_ACTIVATION_ROOT, path)),
  }
}

/**
 * Spec 0008 §5: with plugins delivered to Codex, the Codex-only root holds the catalog and a copy of each Codex tree,
 * planned in the sync transaction so a rollback restores it. With none, it stays with an empty catalog while Codex's
 * marketplace entry may point at it (Codex fails to list any plugin when a registered root is missing), and is removed
 * otherwise. Adds the root's files to `files` and returns the root files to prune. A disabled Codex keeps the root.
 */
async function codexRootFiles(input: {
  root: string
  codexHome: string
  result: Awaited<ReturnType<typeof lockPlugins>>
  files: ManagedFile[]
}): Promise<string[]> {
  const rootDir = join(input.root, CODEX_ROOT)
  const delivered = input.result.plugins.flatMap((plugin) => {
    const output = plugin.outputs[PLUGIN_HARNESSES.CODEX]
    return output ? [{entry: plugin.entry, tree: output.plugin}] : []
  })
  const entry = delivered.length ? undefined : await readCodexMarketplaceEntry(input.codexHome, rootDir)
  // An unreadable config.toml may still register the root, so it stays.
  const keep =
    entry === undefined || entry === CODEX_MARKETPLACE_ENTRY.AT_ROOT || entry === CODEX_MARKETPLACE_ENTRY.UNREADABLE
  const wanted = new Set<string>()
  if (keep)
    for (const file of codexRoot(delivered)) {
      wanted.add(file.path)
      input.files.push({path: join(CODEX_ROOT, file.path), content: file.content, executable: file.executable === true})
    }
  const existing = await listCacheFiles(rootDir, [CODEX_CATALOG])
  return existing.filter((path) => !wanted.has(path)).map((path) => join(CODEX_ROOT, path))
}

/** The step follows every committed user sync with Codex enabled; with no plugin delivered it tears down. */
function codexStep(
  root: string,
  codexHome: string,
  result: Awaited<ReturnType<typeof lockPlugins>>,
): CodexActivationStep {
  const delivered = result.plugins.flatMap((plugin) => {
    const hash = plugin.entry.outputs[PLUGIN_HARNESSES.CODEX]
    return hash === undefined ? [] : [{name: plugin.entry.name, hash}]
  })
  const hooks = result.plugins
    .filter((plugin) => plugin.outputs[PLUGIN_HARNESSES.CODEX]?.plugin.some((file) => file.path === CODEX_HOOKS_FILE))
    .map((plugin) => plugin.entry.name)
  return {
    run: CODEX_RUNS.SYNC,
    delivered,
    hooks,
    root: join(root, CODEX_ROOT),
    codexHome,
    codexHomeSet: Boolean(process.env.CODEX_HOME),
  }
}

const CODEX_HOOKS_FILE = 'hooks/hooks.json'

/**
 * Reads a harness settings file named the way `PluginRegistration.enabledIn` names it: a `~/` path through a reader
 * confined to home, any other through one confined to the sync root, so a linked file or parent is an unsafe path.
 */
async function settingsReader(root: string, home: string) {
  const readRoot = await createFileReader(root)
  let readHome: Awaited<ReturnType<typeof createFileReader>> | undefined
  return async (file: string) => {
    if (!file.startsWith('~/')) return readRoot(file)
    if (!existsSync(home)) return null
    readHome ??= await createFileReader(home)
    return readHome(file.slice(2))
  }
}

/** Deferred skills left out of their plugin by the `store` strategy: no longer user-invocable (spec 0005 §5). */
export const storedCount = (components: ReadonlyArray<{status: string; reasons: readonly string[]}>) =>
  components.filter((row) => row.status === COMPILE_STATUSES.DEFERRED && row.reasons.includes(STORE_REASON)).length

/**
 * Names which compile input changed (spec 0005 §5: the sync line says "recompiled for <harness>: <which input
 * changed>"). The previous manifest's per-part hashes are authoritative: they belong to the compile the lock entry
 * records, even when the lock's plugin entries moved on while the harness was disabled. Without one, the lock's
 * plugin pairs stand in. Plugin changes win over the config part, matching the order sync acts on them.
 */
function recompileReason(input: {
  previous: CompileLockEntry
  previousManifest: CompileManifest | undefined
  current: CompileInputs
  lock: PluginLock
  plugins: readonly LockedPlugin[]
  harness: PluginHarnessId
}): string {
  const {previous, previousManifest, current, lock, plugins, harness} = input
  if (previous.compiler !== COMPILER_VERSION)
    return `the compiler version changed (${previous.compiler} -> ${COMPILER_VERSION})`
  if (previousManifest) {
    if (previousManifest.inputParts[COMPILE_INPUT_PARTS.PLUGINS] !== current.parts[COMPILE_INPUT_PARTS.PLUGINS])
      return 'the plugin set changed'
    return 'the compile config changed'
  }
  const lockedPairs = lock.plugins
    .filter((entry) => entry.outputs[harness] !== undefined)
    .map((entry) => [entry.name, entry.contentHash])
    .sort()
  const currentPairs = plugins
    .filter((plugin) => plugin.entry.outputs[harness] !== undefined)
    .map((plugin) => [plugin.entry.name, plugin.entry.contentHash])
    .sort()
  if (JSON.stringify(lockedPairs) !== JSON.stringify(currentPairs)) return 'the plugin set changed'
  return 'the compile config changed'
}

// Sync targets are text: keep a BOM and refuse bytes that would not survive the round trip, so the installed rule
// is exactly the locked output.
const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true})

function ruleText(plugin: string, path: string, content: Uint8Array): string {
  try {
    return decoder.decode(content)
  } catch {
    throw new CommandError(M.ruleNotUtf8(plugin, path), M.ruleNotUtf8Hint)
  }
}

/**
 * Spec 0003 §2: a harness that loads plugin rules from its own rules directory gets them as forge-owned files there,
 * so drift, `keep_local` and removal follow the loose-resource lifecycle. The sync root is home in a user sync.
 */
function ruleTargets(plugins: readonly LockedPlugin[], scope: PluginScope): ResolvedTarget[] {
  return plugins.flatMap((plugin) =>
    Object.entries(plugin.outputs).flatMap(([harnessId, delivered]) => {
      if (!delivered.claudeRules?.length) return []
      const harness = getHarness(harnessId)
      const rule = harness.components.rule
      const dir = scope === PLUGIN_SCOPES.USER ? rule?.global?.replace(/^~\//, '') : rule?.project
      if (!dir) throw new Error(`${harness.name} has no ${scope} rules directory for plugin rule files`)
      return delivered.claudeRules.map((file) => ({
        sourcePath: `${plugin.entry.name}/${file.path}`,
        targetPath: `${dir}${file.path}`,
        content: ruleText(plugin.entry.name, file.path, file.content),
        harnessId,
        sourceName: PLUGIN_SOURCE_NAME,
      }))
    }),
  )
}

function renderActivation(state: ActivationState | undefined, dryRun: boolean): void {
  if (!state?.lines) return
  const A = SYNC_MESSAGES.activation
  const cli = state.mode === PLUGIN_ACTIVATIONS.CLI
  // With `settings` the step is a teardown: silent unless an earlier `cli` left something to do.
  if (state.lines.length || (dryRun && cli)) renderer.render(`  ${A.header(cli, dryRun)}`)
  if (!state.lines.length && dryRun && cli) renderer.renderDim(`    ${A.nothing}`)
  state.lines.forEach((line) => renderer.renderDim(`    ${line}`))
  if (dryRun && state.layout.root === 'keep') renderer.renderDim(`    ${A.staleKept}`)
  state.warnings?.forEach(renderer.renderWarning)
}

function renderCodexActivation(step: CodexActivationStep | undefined, dryRun: boolean): void {
  if (!step?.lines) return
  const A = SYNC_MESSAGES.codexActivation
  // A dry run that delivers to Codex always says what it would run; otherwise the step is silent with nothing to say.
  const listEmpty = dryRun && step.delivered.length > 0
  if (step.lines.length || step.notes?.length || listEmpty)
    renderer.render(`  ${A.header(homeDisplayPath(step.codexHome), dryRun)}`)
  if (!step.lines.length && listEmpty) renderer.renderDim(`    ${A.nothing}`)
  step.lines.forEach((line) => renderer.renderDim(`    ${line}`))
  step.notes?.forEach((line) => renderer.renderDim(`    ${line}`))
  step.warnings?.forEach(renderer.renderWarning)
}

/** Names of the harnesses a project plan skips as user-scope-only for at least one plugin that only defaults to them. */
export function defaultedOutOfScope(report: PluginReport): string[] {
  const harnesses = report.plugins.flatMap((plugin) =>
    plugin.skipped
      .filter(
        ({harness, reason}) => reason === SKIP_REASONS.USER_SCOPE_ONLY && !plugin.config.harnesses?.includes(harness),
      )
      .map(({harness}) => getHarness(harness).name),
  )
  return [...new Set(harnesses)]
}

const ACTIONS = {
  [LOCK_ACTIONS.RESOLVE]: () => M.resolved,
  [LOCK_ACTIONS.LOCKED]: () => M.locked,
  [LOCK_ACTIONS.RELOCK]: (reason?: string) => M.relocked(reason ?? 'source descriptor changed'),
}

/** Spec 0003 §4: the sync report ends with the installed plugin set, per-harness status and the variants. */
export function renderPluginReport(report: PluginReport, dryRun: boolean): void {
  report.plugins.forEach((plugin) => plugin.warnings.forEach(renderer.renderWarning))
  for (const duplicate of report.duplicates) renderer.renderWarning(M.duplicateEnabled(duplicate))
  for (const {name, path} of report.marketplaceDuplicates ?? [])
    renderer.renderWarning(M.marketplaceDuplicate(name, path))
  const cli = report.activation?.mode === PLUGIN_ACTIVATIONS.CLI
  renderer.render(M.header(report.scope, report.marketplace, dryRun))
  for (const plugin of report.plugins) {
    const {name, version} = plugin.entry
    const layout = plugin.pkg.layout === PLUGIN_LAYOUTS.AGENT_PLUGINS ? '' : ` ${M.layout(plugin.pkg.layout)}`
    const synthesized = plugin.pkg.manifest.synthesized ? ` ${M.versionSynthesized}` : ''
    renderer.render(`  ${name}${layout} ${version}: ${ACTIONS[plugin.action](plugin.reason)}${synthesized}`)
    const portability = portabilityReport(plugin.pkg, {compile: report.compiled})
    for (const harness of Object.keys(plugin.outputs)) {
      const definition = getHarness(harness)
      renderer.render(`    ${definition.name}: ${M.installed(`${name}@${report.marketplace}`)}`)
      const activates = cli && definition.plugin?.activate === 'droid-cli'
      const codexHome = definition.plugin?.activate === 'codex-cli' ? report.codexActivation?.codexHome : undefined
      const note = activates
        ? M.cliInstallNote
        : codexHome !== undefined
          ? M.codexInstallNote(homeDisplayPath(codexHome))
          : definition.plugin?.installNote
      if (note) renderer.renderDim(`      ${definition.name} ${note}`)
      const installed = report.harnessInstalled[harness as PluginHarnessId]
      if (installed?.includes(name)) renderer.renderDim(`      ${M.harnessInstalled(definition.name)}`)
      else if (installed) {
        renderer.renderWarning(M.notInstalled(definition.name, `${name}@${report.marketplace}`))
        renderer.renderDim(
          `      ${activates ? M.notInstalledHintCli : M.notInstalledHint(definition.name, report.scope)}`,
        )
      }
      for (const entry of portability[harness as PluginHarnessId] ?? [])
        renderer.renderDim(`      ${entry.status} ${entry.kind} ${entry.name}: ${entry.detail}`)
    }
    for (const {harness, reason} of plugin.skipped) {
      const definition = getHarness(harness)
      // A harness only defaulted in gets one line for the whole plan instead (spec 0008 §1).
      if (reason === SKIP_REASONS.USER_SCOPE_ONLY && !plugin.config.harnesses?.includes(harness)) continue
      const line =
        reason === SKIP_REASONS.USER_SCOPE_ONLY
          ? M.userScopeOnly(name)
          : reason === SKIP_REASONS.NOT_IN_MANIFEST
            ? M.notInManifest(name, definition.name)
            : definition.plugin
              ? M.notEnabled(definition.name)
              : M.notSupported(definition.name)
      renderer.render(`    ${definition.name}: ${line}`)
    }
  }
  report.removed.forEach((name) => renderer.render(`  ${name}: ${M.removed}`))
  if (dryRun) defaultedOutOfScope(report).forEach((harness) => renderer.render(`  ${M.projectNotDelivered(harness)}`))
  renderActivation(report.activation, dryRun)
  renderCodexActivation(report.codexActivation, dryRun)
  for (const note of report.compile) {
    if (note.unsupported) renderer.render(`  ${M.compileNotSupported(note.harness)}`)
    else if (note.upgrade)
      renderer.render(
        `  ${M.compileUpgrade(note.harness, note.upgrade.listed, note.upgrade.deferred, note.upgrade.stored)}`,
      )
    else if (note.recompiled) renderer.render(`  ${M.recompiled(note.harness, note.recompiled)}`)
  }
  for (const {harness, counts, listings, manifest} of harnessSummaries(report)) {
    const skills = listings.find((listing) => listing.listing === LISTINGS.SKILLS)
    const limit = manifest.budget[LISTINGS.SKILLS].limit
    renderer.render(
      `  ${M.harnessLine(harness, counts, storedCount(manifest.components), skills?.forge.chars ?? 0, limit)}`,
    )
    manifest.diagnostics.forEach((diagnostic) => renderer.renderWarning(`${harness}: ${diagnostic.message}`))
    const hint = report.priorityHints[harness]
    if (hint) M.priorityHint(harness, hint).forEach((line) => renderer.renderDim(`  ${line}`))
  }
  const variants = Object.entries(report.variants)
  if (variants.length) {
    renderer.render(M.variants)
    variants.forEach(([harness, variant]) => renderer.render(`  ${harness}: ${variant}`))
  }
}
