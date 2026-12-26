import type {Dirent} from 'node:fs'
import {readdir, readFile, realpath, rm, stat} from 'node:fs/promises'
import {join, relative, resolve, sep} from 'node:path'

import {z} from 'zod'

import type {CodexHomeProblem, HarnessDefinition} from '@domain/harnesses'
import {CODEX_HOME_PROBLEMS, codexHomeProblem} from '@domain/harnesses'
import type {CodexEntry, CodexPluginState, CodexRecord, CodexState} from '@domain/plugins'
import {CODEX_ENTRIES, USER_MARKETPLACE} from '@domain/plugins'

import type {RecordState} from './activation-record'
import {RECORD_STATES, replaceFile} from './activation-record'
import {resolvedPath} from './install-check'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Spec 0008 §6: `$CODEX_HOME`, relative to the working directory as Codex resolves it, else `~/.codex`. */
export function resolveCodexHome(env: Readonly<Record<string, string | undefined>>, home: string, cwd: string): string {
  return env.CODEX_HOME ? resolve(cwd, env.CODEX_HOME) : join(home, '.codex')
}

export const CODEX_MARKETPLACE_ENTRY = {...CODEX_ENTRIES, UNREADABLE: 'unreadable'} as const
export type CodexMarketplaceEntry = (typeof CODEX_MARKETPLACE_ENTRY)[keyof typeof CODEX_MARKETPLACE_ENTRY]

/** Windows paths may carry the `\\?\` prefix and differ in case; elsewhere paths compare as they resolve. */
const comparable = (path: string) => (process.platform === 'win32' ? path.replace(/^\\\\\?\\/, '').toLowerCase() : path)

/** Whether two absolute paths name the same place the way §6 compares them, without resolving symlinks. */
export const samePath = (a: string, b: string) => comparable(resolve(a)) === comparable(resolve(b))

const CONFIG_FILE = 'config.toml'

/** `config.toml` parsed, `null` when it is missing, `undefined` when it cannot be read or parsed. */
async function readConfig(codexHome: string): Promise<Record<string, unknown> | null | undefined> {
  let text: string
  try {
    text = await readFile(join(codexHome, CONFIG_FILE), 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined
  }
  try {
    const config: unknown = Bun.TOML.parse(text)
    return isRecord(config) ? config : undefined
  } catch {
    return undefined
  }
}

async function entryIn(config: Record<string, unknown>, root: string): Promise<CodexEntry> {
  const marketplaces = config.marketplaces
  const entry = isRecord(marketplaces) ? marketplaces[USER_MARKETPLACE] : undefined
  if (!isRecord(entry)) return CODEX_ENTRIES.NONE
  if (entry.source_type !== 'local' || typeof entry.source !== 'string') return CODEX_ENTRIES.ELSEWHERE
  const [source, target] = await Promise.all([resolvedPath(entry.source), resolvedPath(root)])
  return comparable(source) === comparable(target) ? CODEX_ENTRIES.AT_ROOT : CODEX_ENTRIES.ELSEWHERE
}

/**
 * Where Codex's `crucible-forge-user` marketplace entry (`marketplaces.crucible-forge-user` in `config.toml`) points,
 * relative to `root` (spec 0008 §6 "State"): at the root when its `source_type` is `local` and its `source` resolves to
 * the root. A missing file has no entry; a file that cannot be read or parsed is `unreadable`. Read-only.
 */
export async function readCodexMarketplaceEntry(codexHome: string, root: string): Promise<CodexMarketplaceEntry> {
  const config = await readConfig(codexHome)
  if (config === undefined) return CODEX_MARKETPLACE_ENTRY.UNREADABLE
  return config === null ? CODEX_ENTRIES.NONE : entryIn(config, root)
}

/** Codex's `validate_plugin_version_segment`: the cache directory names it accepts as an installed version. */
export const isVersionSegment = (name: string) => name !== '.' && name !== '..' && /^[A-Za-z0-9._+-]+$/.test(name)

const isAbsent = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code ?? String(error)

export interface CodexHomeDestination {
  /** `$CODEX_HOME` as resolved, before symlinks. */
  path: string
  /** Its real path relative to the real home, portable; null when it cannot take deliveries. */
  relative: string | null
  problem: CodexHomeProblem | null
}

/** Strips the Windows `\\?\` prefix a resolved path may carry, keeping a UNC path a UNC path. */
export const withoutLongPathPrefix = (path: string) => path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')

const MISSING_HOME = {kind: CODEX_HOME_PROBLEMS.MISSING} as const

/**
 * Spec 0009 §1: `$CODEX_HOME` with symlinks resolved, as a destination relative to the home, or why it cannot be one.
 * `others` are the harnesses whose folders it must not be inside. A home forge cannot resolve, for any reason, reads as
 * missing, as Codex fails to resolve it too.
 */
export async function codexHomeDestination(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  cwd: string,
  others: readonly HarnessDefinition[],
): Promise<CodexHomeDestination> {
  const path = resolveCodexHome(env, home, cwd)
  let real: string
  try {
    real = await realpath(path)
    if (!(await stat(real)).isDirectory()) return {path, relative: null, problem: MISSING_HOME}
  } catch {
    return {path, relative: null, problem: MISSING_HOME}
  }
  const relativePath = portableRelative(await realpath(home).catch(() => home), real)
  const problem = codexHomeProblem(relativePath, others)
  return {path, relative: problem ? null : relativePath, problem}
}

const portableRelative = (from: string, to: string) =>
  relative(withoutLongPathPrefix(from), withoutLongPathPrefix(to)).split(sep).join('/')

const isInside = (relativePath: string) =>
  relativePath !== '..' && !relativePath.startsWith('../') && !/^([a-z]:)?\//i.test(relativePath)

/**
 * `path` relative to the home (portable, `''` for the home itself), against the home as given or its real path, since
 * a working directory that resolved symlinks yields the latter; null outside it. With `follow`, an existing path is
 * taken at its real path first.
 */
export async function homeRelative(path: string, home: string, follow = false): Promise<string | null> {
  const target = follow ? await realpath(path).catch(() => path) : path
  for (const base of [home, await realpath(home).catch(() => home)]) {
    const relativePath = portableRelative(base, target)
    if (isInside(relativePath)) return relativePath
  }
  return null
}

/** A directory forge could not list for a reason other than its absence, such as `EACCES`. */
class UnreadableDirectory extends Error {
  constructor(
    readonly path: string,
    readonly code: string,
  ) {
    super(`${path}: ${code}`)
  }
}

const directories = async (path: string): Promise<string[]> => {
  let entries: Dirent[]
  try {
    entries = await readdir(path, {withFileTypes: true})
  } catch (error) {
    if (isAbsent(error)) return []
    throw new UnreadableDirectory(path, errorCode(error))
  }
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

/** Codex's `is_installed`: the plugin's cache directory holds a directory whose name is a valid version segment. */
async function installedPlugins(codexHome: string): Promise<Set<string>> {
  const cache = join(codexHome, 'plugins', 'cache', USER_MARKETPLACE)
  const names = await directories(cache)
  const installed = await Promise.all(
    names.map(async (name) => ((await directories(join(cache, name))).some(isVersionSegment) ? name : null)),
  )
  return new Set(installed.filter((name) => name !== null))
}

export const CODEX_STATE_READS = {OK: 'ok', MISSING_HOME: 'missing-home', UNREADABLE: 'unreadable'} as const

export type CodexStateRead =
  | {status: typeof CODEX_STATE_READS.OK; state: CodexState}
  | {status: typeof CODEX_STATE_READS.MISSING_HOME}
  /** `error` is set when a filesystem call failed; without it `config.toml` could not be parsed. */
  | {status: typeof CODEX_STATE_READS.UNREADABLE; path: string; error?: string}

const EMPTY_STATE: CodexState = {marketplace: CODEX_ENTRIES.NONE, plugins: []}

/**
 * Codex's state for forge's marketplace (spec 0008 §6 "State"), read without writing: the marketplace entry, the
 * plugins configured as `plugins."<name>@crucible-forge-user"` (disabled when `enabled = false`) and the ones its cache
 * holds. A missing `config.toml` is an empty state; one that cannot be parsed is `unreadable`. With `homeRequired` (a set
 * `CODEX_HOME`) a home that does not exist is `missing-home`, since Codex fails then too; otherwise it reads as empty.
 * Only absence reads as empty: a home or cache directory that cannot be read, such as for `EACCES`, is `unreadable`.
 */
export async function readCodexState(
  codexHome: string,
  root: string,
  options: {homeRequired?: boolean} = {},
): Promise<CodexStateRead> {
  let exists: boolean
  try {
    exists = (await stat(codexHome)).isDirectory()
  } catch (error) {
    if (!isAbsent(error)) return {status: CODEX_STATE_READS.UNREADABLE, path: codexHome, error: errorCode(error)}
    exists = false
  }
  if (!exists)
    return options.homeRequired
      ? {status: CODEX_STATE_READS.MISSING_HOME}
      : {status: CODEX_STATE_READS.OK, state: EMPTY_STATE}
  const config = await readConfig(codexHome)
  if (config === undefined) return {status: CODEX_STATE_READS.UNREADABLE, path: join(codexHome, CONFIG_FILE)}
  const configured = new Map<string, boolean>()
  const table = config?.plugins
  const suffix = `@${USER_MARKETPLACE}`
  if (isRecord(table))
    for (const [id, value] of Object.entries(table))
      if (id.endsWith(suffix) && id.length > suffix.length)
        configured.set(id.slice(0, -suffix.length), isRecord(value) && value.enabled === false)
  let installed: Set<string>
  try {
    installed = await installedPlugins(codexHome)
  } catch (error) {
    if (!(error instanceof UnreadableDirectory)) throw error
    return {status: CODEX_STATE_READS.UNREADABLE, path: error.path, error: error.code}
  }
  const names = [...new Set([...configured.keys(), ...installed])].sort()
  const plugins: CodexPluginState[] = names.map((name) => ({
    name,
    configured: configured.has(name),
    disabled: configured.get(name) === true,
    installed: installed.has(name),
  }))
  return {
    status: CODEX_STATE_READS.OK,
    state: {marketplace: config ? await entryIn(config, root) : CODEX_ENTRIES.NONE, plugins},
  }
}

/** What forge last ran through the codex CLI, relative to home. Outside the sync transaction and state. */
export const CODEX_ACTIVATION_RECORD_PATH = join('.crucible', 'forge', 'marketplaces', 'codex-activation.json')

const codexRecordSchema = z.object({
  version: z.literal(1),
  codex: z.string().min(1),
  codexHome: z.string().min(1),
  plugins: z.record(z.string(), z.string()),
})

/** Every state but `ok` reads as an empty record; `unreadable` also warns. */
export interface CodexRecordRead {
  state: RecordState
  record: CodexRecord
}

export async function readCodexActivationRecord(home: string): Promise<CodexRecordRead> {
  const empty = (state: RecordState): CodexRecordRead => ({state, record: {plugins: {}}})
  let text: string
  try {
    text = await readFile(join(home, CODEX_ACTIVATION_RECORD_PATH), 'utf8')
  } catch (error) {
    return empty((error as NodeJS.ErrnoException).code === 'ENOENT' ? RECORD_STATES.MISSING : RECORD_STATES.UNREADABLE)
  }
  let content: unknown
  try {
    content = JSON.parse(text)
  } catch {
    return empty(RECORD_STATES.UNREADABLE)
  }
  const version = isRecord(content) ? content.version : undefined
  if (version !== undefined && version !== 1) return empty(RECORD_STATES.OTHER_VERSION)
  const parsed = codexRecordSchema.safeParse(content)
  if (!parsed.success) return empty(RECORD_STATES.UNREADABLE)
  const {codex, codexHome, plugins} = parsed.data
  return {state: RECORD_STATES.OK, record: {codex, codexHome, plugins}}
}

/** Replaces the record by rename, so a crash leaves the old record or the new one, never a partial file. */
export async function writeCodexActivationRecord(
  home: string,
  record: {codex: string; codexHome: string; plugins: Record<string, string>},
): Promise<void> {
  const plugins = Object.fromEntries(Object.entries(record.plugins).sort(([a], [b]) => a.localeCompare(b)))
  const content = {version: 1, codex: record.codex, codexHome: record.codexHome, plugins}
  await replaceFile(join(home, CODEX_ACTIVATION_RECORD_PATH), JSON.stringify(content, null, 2) + '\n')
}

export async function deleteCodexActivationRecord(home: string): Promise<void> {
  await rm(join(home, CODEX_ACTIVATION_RECORD_PATH), {force: true})
}
