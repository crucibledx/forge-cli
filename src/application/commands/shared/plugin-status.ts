import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'

import {canonicalJson} from '@domain/compile'
import type {ProjectConfig} from '@domain/config/types'
import {getAllHarnesses, getHarness} from '@domain/harnesses'
import type {PluginHarnessId, PluginLock, PluginLockEntry, PluginScope} from '@domain/plugins'
import {hashDelivered, PLUGIN_HARNESS_IDS, PLUGIN_HARNESSES, PLUGIN_SCOPES} from '@domain/plugins'
import type {SyncState} from '@domain/sync/state'
import type {OwnedKey} from '@infrastructure/config/keyed-merge'
import {formatOwnedKey, hashOwnedValue, parseOwnedKey, readKeyedValues} from '@infrastructure/config/keyed-merge'
import {createConfinement} from '@infrastructure/fs/confinement'
import {createFileReader} from '@infrastructure/fs/reader'
import {
  CODEX_CATALOG,
  CODEX_ROOT,
  CODEX_STATE_READS,
  codexRoot,
  codexRootDir,
  MARKETPLACE_CATALOGS,
  marketplaceName,
  PLUGIN_CACHE_DIRS,
  PLUGIN_INSTALL_CHECKS,
  PLUGIN_LOCK_PATHS,
  PLUGIN_REGISTRARS,
  readCachedOutput,
  readCodexRootCopy,
  readCodexState,
  readPluginLock,
  resolveCodexHome,
} from '@infrastructure/plugins'

import {PLUGIN_SOURCE_NAME} from '../sync/plugins'
import {PLUGIN_STATUS_MESSAGES as M} from './messages'

type FileReader = (path: string) => Promise<Buffer | null>

export interface PluginHarnessStatus {
  harness: PluginHarnessId
  /** `<name>@<marketplace>`, the key the harness enables. */
  id: string
  /** The version this harness receives: the emitted version when compile changed its tree. */
  version: string
  /** Whether the harness has installed the plugin; absent where forge has no read-only install check (#129). */
  installed?: boolean
  /** Codex: the user disabled the plugin in Codex, which forge then leaves alone (spec 0008 §6). */
  disabled?: boolean
}

export interface PluginStatus {
  name: string
  version: string
  source: string
  harnesses: PluginHarnessStatus[]
  drift: string[]
}

/** Spec 0003 §7 (AC-20): the locked plugins of one scope and their drift between lock, cache and harness settings. */
export interface PluginStatusReport {
  scope: PluginScope
  marketplace: string
  plugins: PluginStatus[]
  /** Drift no single plugin owns: the marketplace key, or a forge-owned key the lock no longer names. */
  drift: string[]
}

/**
 * Spec 0008 §1: the names of the enabled harnesses that receive plugins at user scope only, when `scope` is outside
 * theirs and some configured plugin targets every enabled harness by default.
 */
export function defaultedOutOfScopeHarnesses(config: ProjectConfig, scope: PluginScope): string[] {
  if (!(config.plugins ?? []).some((plugin) => plugin.harnesses === undefined)) return []
  return config.harnesses
    .filter((entry) => entry.enabled !== false)
    .map((entry) => getAllHarnesses().find((harness) => harness.id === entry.id))
    .filter((harness) => harness?.plugin?.scopes && !harness.plugin.scopes.includes(scope))
    .map((harness) => harness!.name)
}

/** Every drift line of a report, plugin lines first. */
export const allDrift = (report: PluginStatusReport) => [
  ...report.plugins.flatMap((plugin) => plugin.drift.map((line) => `${plugin.name}: ${line}`)),
  ...report.drift,
]

function describeSource(entry: PluginLockEntry): string {
  const {source} = entry
  if (source.type === 'generated') return M.sourceGenerated
  if (source.type === 'local') return M.sourceLocal(source.path)
  return M.sourceGit(source.url, source.path, source.ref, entry.resolved?.slice(0, 12))
}

/**
 * Read-only. Null when the scope has neither a locked plugin nor a forge-owned plugin key to report; a lock that
 * cannot be read throws, as everywhere else.
 */
export async function readPluginStatus(input: {
  root: string
  home: string
  scope: PluginScope
  state: SyncState
}): Promise<PluginStatusReport | null> {
  const {home, scope, state} = input
  const root = (await createConfinement(input.root)).root
  const lock = await readPluginLock(join(root, PLUGIN_LOCK_PATHS[scope]))
  const ownedFiles = Object.entries(state.files).filter(
    ([, entry]) => entry.sourceName === PLUGIN_SOURCE_NAME && Object.keys(entry.ownedKeys ?? {}).length,
  )
  if (!lock.plugins.length && !ownedFiles.length) return null
  const shown = (path: string) => (scope === PLUGIN_SCOPES.USER ? `~/${path}` : path)
  const cacheDir = PLUGIN_CACHE_DIRS[scope]
  const cacheRoot = join(root, cacheDir)
  const marketplace = marketplaceName(scope, root)
  const delivered = (harness: PluginHarnessId) => lock.plugins.filter((entry) => entry.outputs[harness] !== undefined)
  const harnesses = PLUGIN_HARNESS_IDS.filter((harness) => delivered(harness).length)
  const installed = new Map<PluginHarnessId, ReadonlySet<string>>()
  for (const harness of harnesses) {
    const check = PLUGIN_INSTALL_CHECKS[harness]
    if (check) installed.set(harness, await check(home))
  }
  // Codex's own state, read the way the activation step reads it. A read that fails shows no row state and is drift.
  const codexHome = resolveCodexHome(process.env, home, process.cwd())
  const codexRead =
    scope === PLUGIN_SCOPES.USER && harnesses.includes(PLUGIN_HARNESSES.CODEX)
      ? await readCodexState(codexHome, join(root, CODEX_ROOT))
      : undefined
  const codexState = codexRead?.status === CODEX_STATE_READS.OK ? codexRead.state : undefined

  const plugins: PluginStatus[] = []
  for (const entry of lock.plugins) {
    const drift: string[] = []
    const statuses: PluginHarnessStatus[] = []
    for (const harness of PLUGIN_HARNESS_IDS.filter((id) => entry.outputs[id] !== undefined)) {
      const version = entry.emitted?.[harness] ?? entry.version
      const id = `${entry.name}@${marketplace}`
      const records = installed.get(harness)
      if (harness === PLUGIN_HARNESSES.CODEX && codexState) {
        const codex = codexState.plugins.find((plugin) => plugin.name === entry.name)
        statuses.push({harness, id, version, installed: codex?.installed ?? false, disabled: codex?.disabled ?? false})
        // Codex then lists the plugin without files to load; a disabled one is the user's to enable first.
        if (codex?.configured && !codex.installed && !codex.disabled)
          drift.push(M.codexCacheMissing(id, join(codexHome, 'plugins', 'cache', marketplace, entry.name)))
      } else statuses.push({harness, id, version, ...(records ? {installed: records.has(id)} : {})})
      const tree = shown(join(cacheDir, entry.name, version, harness).replaceAll('\\', '/'))
      const cached = await readCachedOutput(cacheRoot, entry, harness)
      if (!cached) drift.push(M.cacheMissing(tree))
      else if (hashDelivered(cached) !== entry.outputs[harness]) drift.push(M.cacheDiffers(tree))
    }
    plugins.push({name: entry.name, version: entry.version, source: describeSource(entry), harnesses: statuses, drift})
  }
  const report: PluginStatusReport = {scope, marketplace, plugins, drift: []}
  if (codexRead?.status === CODEX_STATE_READS.UNREADABLE)
    report.drift.push(M.codexStateUnreadable(codexRead.path, codexRead.error ?? 'invalid TOML'))
  // Read through the root, which exists, rather than the cache root, which a fresh checkout does not have yet.
  const read = await createFileReader(root)
  await catalogDrift(
    report,
    lock,
    (path) => read(join(cacheDir, path)),
    (path) => shown(join(cacheDir, path).replaceAll('\\', '/')),
  )
  if (scope === PLUGIN_SCOPES.USER) await codexRootDrift(report, lock, root, read)
  await keyDrift(report, lock, {read, cacheRoot, state, shown, delivered, harnesses})
  return report
}

/** The Codex-only root (spec 0008 §5) must list every plugin delivered to Codex and hold its tree as locked. */
async function codexRootDrift(report: PluginStatusReport, lock: PluginLock, home: string, read: FileReader) {
  const entries = lock.plugins.filter((entry) => entry.outputs[PLUGIN_HARNESSES.CODEX] !== undefined)
  if (!entries.length) return
  const shown = (path: string) => `~/${join(CODEX_ROOT, path).replaceAll('\\', '/')}`
  const catalog = parsedJson(await read(join(CODEX_ROOT, CODEX_CATALOG)))
  const listed = pluginsOf(catalog)
  let missing = false
  for (const entry of entries) {
    const drift = report.plugins.find((plugin) => plugin.name === entry.name)!.drift
    const path = `./${codexRootDir(entry)}`
    const found = listed.some((item) => {
      const {name, source} = (item ?? {}) as {name?: unknown; source?: {source?: unknown; path?: unknown}}
      return name === entry.name && source?.source === 'local' && source.path === path
    })
    if (!found) {
      missing = true
      drift.push(M.catalogMissing(shown(CODEX_CATALOG)))
    }
    const copy = await readCodexRootCopy(home, entry)
    if (!copy) drift.push(M.rootCopyMissing(shown(codexRootDir(entry))))
    else if (hashDelivered({plugin: copy}) !== entry.outputs[PLUGIN_HARNESSES.CODEX])
      drift.push(M.cacheDiffers(shown(codexRootDir(entry))))
  }
  // Forge writes the catalog whole, so any other difference (its marketplace name, an extra, repeated or malformed
  // entry) is drift as well. Entry order carries no meaning.
  const expected = JSON.parse(
    new TextDecoder().decode(codexRoot(entries.map((entry) => ({entry, tree: []})))[0].content),
  )
  const unordered = (document: unknown) => {
    if (typeof document !== 'object' || document === null || !Array.isArray((document as {plugins?: unknown}).plugins))
      return document
    return {
      ...document,
      plugins: pluginsOf(document).toSorted((a, b) => canonicalJson(a).localeCompare(canonicalJson(b))),
    }
  }
  if (!missing && !isDeepStrictEqual(unordered(catalog), unordered(expected)))
    report.drift.push(M.cacheDiffers(shown(CODEX_CATALOG)))
}

/** A JSON file's content; a missing or unreadable file reads as null. */
function parsedJson(content: Buffer | null): unknown {
  try {
    return JSON.parse(content?.toString('utf8') ?? 'null')
  } catch {
    return null
  }
}

/** A catalog's `plugins` list; an unreadable catalog lists nothing. */
function pluginsOf(catalog: unknown): unknown[] {
  const plugins = (catalog as {plugins?: unknown} | null)?.plugins
  return Array.isArray(plugins) ? plugins : []
}

/** Each harness's marketplace catalog must list every plugin delivered to it at its version and tree. */
async function catalogDrift(
  report: PluginStatusReport,
  lock: PluginLock,
  read: FileReader,
  shown: (path: string) => string,
): Promise<void> {
  for (const harness of PLUGIN_HARNESS_IDS) {
    const entries = lock.plugins.filter((entry) => entry.outputs[harness] !== undefined)
    const path = MARKETPLACE_CATALOGS[harness]
    if (!entries.length || path === undefined) continue
    const listed = pluginsOf(parsedJson(await read(path)))
    for (const entry of entries) {
      const version = entry.emitted?.[harness] ?? entry.version
      const want = JSON.stringify({name: entry.name, version, source: `./${entry.name}/${version}/${harness}`})
      const found = listed.some((item) => {
        const {name, version: listedVersion, source} = (item ?? {}) as Record<string, unknown>
        return JSON.stringify({name, version: listedVersion, source}) === want
      })
      if (!found) report.plugins.find((plugin) => plugin.name === entry.name)!.drift.push(M.catalogMissing(shown(path)))
    }
  }
}

/**
 * Keyed-merge drift: each registrar key the lock implies against the settings file and the hash state recorded when
 * forge wrote it, and each key state says forge owns that the lock no longer implies.
 */
async function keyDrift(
  report: PluginStatusReport,
  lock: PluginLock,
  context: {
    read: FileReader
    cacheRoot: string
    state: SyncState
    shown: (path: string) => string
    delivered: (harness: PluginHarnessId) => PluginLockEntry[]
    harnesses: PluginHarnessId[]
  },
): Promise<void> {
  const {read, cacheRoot, state, shown} = context
  const desired = new Map<string, Map<string, {key: OwnedKey; value: unknown}>>()
  for (const harness of context.harnesses) {
    const register = PLUGIN_REGISTRARS[getHarness(harness).plugin?.register ?? '']
    if (!register) continue
    const names = context.delivered(harness).map((entry) => entry.name)
    const registration = register({scope: report.scope, marketplace: report.marketplace, cacheRoot, plugins: names})
    const values = desired.get(registration.path) ?? new Map()
    for (const item of registration.values) values.set(formatOwnedKey(item.key), item)
    desired.set(registration.path, values)
  }
  for (const [path, entry] of Object.entries(state.files))
    if (entry.sourceName === PLUGIN_SOURCE_NAME && entry.ownedKeys && !desired.has(path)) desired.set(path, new Map())

  const owner = (id: string) =>
    lock.plugins.find(
      (entry) =>
        id === formatOwnedKey({kind: 'member', path: ['enabledPlugins', `${entry.name}@${report.marketplace}`]}),
    )
  const add = (id: string, line: string) => {
    const plugin = owner(id) && report.plugins.find((item) => item.name === owner(id)!.name)
    ;(plugin ? plugin.drift : report.drift).push(line)
  }
  for (const [path, values] of desired) {
    const owned = state.files[path]?.ownedKeys ?? {}
    const ids = [...new Set([...values.keys(), ...Object.keys(owned)])]
    const file = shown(path)
    const text = (await read(path))?.toString('utf8') ?? '{}'
    let current: Array<{found: boolean; value?: unknown}>
    try {
      current = readKeyedValues(
        text,
        ids.map((id) => values.get(id)?.key ?? parseOwnedKey(id)),
      )
    } catch (error) {
      report.drift.push(M.settingsUnreadable(file, error instanceof Error ? error.message : String(error)))
      continue
    }
    ids.forEach((id, index) => {
      const {found, value} = current[index]
      const wanted = values.get(id)
      const changed = found && hashOwnedValue(value) !== owned[id]
      if (wanted && !found) add(id, M.keyMissing(file, id))
      else if (wanted && hashOwnedValue(value) !== hashOwnedValue(wanted.value))
        add(id, changed ? M.keyChanged(file, id) : M.keyStale(file, id))
      else if (!wanted && found) add(id, changed ? M.keyChanged(file, id) : M.keyExtra(file, id))
    })
  }
}
