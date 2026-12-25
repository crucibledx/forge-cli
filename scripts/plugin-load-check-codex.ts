import {existsSync, readdirSync, statSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join, relative, resolve, sep} from 'node:path'

import {z} from 'zod'

import {USER_MARKETPLACE} from '../src/domain/plugins/activation'
import {codexCommandSkips, codexMigratedSkillName} from '../src/domain/plugins/codex'
import type {CodexState} from '../src/domain/plugins/codex-activation'
import type {PluginComponent} from '../src/domain/plugins/types'
import {samePath} from '../src/infrastructure/plugins/codex-state'

/**
 * Spec 0008 AC-22: what the codex load-check job asserts about real Codex after `forge sync --global`. Each helper
 * takes what Codex printed or wrote and the trees forge emitted, so the assertions are unit-tested without Codex.
 */

export interface Check {
  check: string
  ok: boolean
  detail?: string
}
const check = (name: string, ok: boolean, detail?: string): Check => ({check: name, ok, ...(detail ? {detail} : {})})

export interface Delivered {
  name: string
  version: string
}

const listSchema = z.object({
  installed: z.array(
    z.object({
      name: z.string(),
      marketplaceName: z.string(),
      version: z.string().nullish(),
      installed: z.boolean(),
      enabled: z.boolean(),
    }),
  ),
})

/** The plugins `codex plugin list --json` shows from forge's marketplace, or the parse error. */
export function codexListed(stdout: string): {plugins?: z.infer<typeof listSchema>['installed']; error?: string} {
  let json: unknown
  try {
    json = JSON.parse(stdout)
  } catch (error) {
    return {error: String(error)}
  }
  const parsed = listSchema.safeParse(json)
  if (!parsed.success) return {error: parsed.error.message}
  return {plugins: parsed.data.installed.filter((plugin) => plugin.marketplaceName === USER_MARKETPLACE)}
}

/**
 * Each delivered plugin is installed and enabled from `crucible-forge-user` at the locked version, Codex lists no
 * other plugin from it, and forge's own state read (§6) agrees on which plugins are installed and enabled.
 */
export function codexListChecks(
  stdout: string,
  delivered: readonly Delivered[],
  state: CodexState | undefined,
): Check[] {
  const {plugins, error} = codexListed(stdout)
  if (!plugins) return [check('codex plugin list --json parses', false, error)]
  const checks = delivered.map(({name, version}) => {
    const entry = plugins.find((plugin) => plugin.name === name)
    return check(
      `codex plugin list shows ${name}@${USER_MARKETPLACE} installed and enabled at ${version}`,
      entry?.installed === true && entry.enabled && entry.version === version,
      JSON.stringify(entry ?? null),
    )
  })
  const listed = plugins.filter((plugin) => plugin.installed).map((plugin) => plugin.name)
  const names = delivered.map((plugin) => plugin.name)
  checks.push(
    check(
      `codex plugin list shows no other plugin from ${USER_MARKETPLACE}`,
      listed.every((name) => names.includes(name)),
      listed.join(', '),
    ),
  )
  const read = state?.plugins.filter((plugin) => plugin.installed && !plugin.disabled).map((plugin) => plugin.name)
  const enabled = plugins.filter((plugin) => plugin.installed && plugin.enabled).map((plugin) => plugin.name)
  checks.push(
    check(
      "forge's state read agrees with codex plugin list on the installed, enabled plugins",
      read !== undefined && JSON.stringify([...read].sort()) === JSON.stringify([...enabled].sort()),
      `state read: ${read?.join(', ') ?? 'unreadable'}; codex: ${enabled.join(', ')}`,
    ),
  )
  return checks
}

function files(dir: string): string[] {
  return readdirSync(dir, {recursive: true, withFileTypes: true})
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort()
}

/** Every file of the emitted tree exists in Codex's installed copy with equal bytes. */
export async function codexCopyChecks(name: string, tree: string, copy: string): Promise<Check> {
  const label = `Codex's installed copy of ${name} holds every emitted file with equal bytes`
  if (!existsSync(copy)) return check(label, false, `${copy} is missing`)
  const [missing, differing]: string[][] = [[], []]
  for (const file of files(tree)) {
    const installed = join(copy, file)
    if (!existsSync(installed)) missing.push(file)
    else if (!(await readFile(installed)).equals(await readFile(join(tree, file)))) differing.push(file)
  }
  return check(
    label,
    missing.length === 0 && differing.length === 0,
    `missing: ${missing.join(', ') || 'none'}; differing: ${differing.join(', ') || 'none'}`,
  )
}

/** The emitted tree's commands as the components `codexCommandSkips` reads. */
async function treeCommands(tree: string): Promise<PluginComponent[]> {
  const dir = join(tree, 'commands')
  if (!existsSync(dir)) return []
  const names = readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .sort()
  return Promise.all(
    names.map(async (file) => ({
      kind: 'command' as const,
      name: file.slice(0, -3),
      origin: '',
      root: `commands/${file}`,
      files: [{path: `commands/${file}`, content: new Uint8Array(await readFile(join(dir, file)))}],
    })),
  )
}

/**
 * The installed copy's `.codex-plugin/migrated-command-skills/` holds exactly the skills for the kept commands, each a
 * directory with a `SKILL.md`: these files are Codex's output, so the emitted-tree comparison cannot see them.
 */
export async function migratedSkillChecks(name: string, tree: string, copy: string): Promise<Check> {
  const commands = await treeCommands(tree)
  const skipped = new Set(codexCommandSkips(commands).map((skip) => skip.name))
  const expected = commands
    .filter((command) => !skipped.has(command.name))
    .map((command) => codexMigratedSkillName(command.name))
    .sort()
  const dir = join(copy, '.codex-plugin', 'migrated-command-skills')
  const actual = existsSync(dir)
    ? readdirSync(dir, {withFileTypes: true})
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : []
  const empty = actual.filter((skill) => !statSync(join(dir, skill, 'SKILL.md'), {throwIfNoEntry: false})?.isFile())
  return check(
    `Codex migrated exactly ${name}'s commands that codexCommandSkips keeps`,
    JSON.stringify(actual) === JSON.stringify(expected) && empty.length === 0,
    `expected: ${expected.join(', ') || 'none'}; installed: ${actual.join(', ') || 'none'}; without SKILL.md: ${empty.join(', ') || 'none'}`,
  )
}

const mcpListSchema = z.array(
  z.object({name: z.string(), transport: z.object({type: z.string(), cwd: z.string().nullish()}).passthrough()}),
)
const mcpFileSchema = z.object({
  mcpServers: z.record(z.string(), z.object({command: z.string().optional()}).passthrough()),
})

/**
 * The emitted `.mcp.json` holds each `expected` server and `codex mcp list --json` shows each emitted one, every stdio
 * one with `cwd` inside the copy. `expected` comes from the fixture, so a server delivery dropped cannot pass unseen.
 */
export function codexMcpChecks(emitted: unknown, stdout: string, copy: string, expected: readonly string[]): Check[] {
  const file = mcpFileSchema.safeParse(emitted)
  const servers = file.success ? Object.entries(file.data.mcpServers) : []
  const stdio = servers.filter(([, server]) => server.command !== undefined).map(([name]) => name)
  const absent = expected.filter((name) => !servers.some(([server]) => server === name))
  const checks = [
    check('the emitted .mcp.json has a stdio server', stdio.length > 0, JSON.stringify(emitted ?? null)),
    check(
      `the emitted .mcp.json has servers ${expected.join(', ')}`,
      absent.length === 0,
      `missing: ${absent.join(', ')}`,
    ),
  ]
  let json: unknown
  try {
    json = JSON.parse(stdout)
  } catch (error) {
    return [...checks, check('codex mcp list --json parses', false, String(error))]
  }
  const listed = mcpListSchema.safeParse(json)
  if (!listed.success) return [...checks, check('codex mcp list --json parses', false, listed.error.message)]
  const inside = (cwd: string) => {
    const path = resolve(cwd)
    return path === resolve(copy) || path.startsWith(resolve(copy) + sep)
  }
  for (const name of new Set([...servers.map(([server]) => server), ...expected])) {
    const entry = listed.data.find((server) => server.name === name)
    checks.push(check(`codex mcp list shows server ${name}`, entry !== undefined))
    if (entry && stdio.includes(name)) {
      const cwd = entry.transport.cwd
      checks.push(
        check(
          `codex runs server ${name} with cwd inside the installed copy`,
          typeof cwd === 'string' && !cwd.includes('${') && inside(cwd),
          `cwd: ${cwd ?? 'none'}; copy: ${copy}`,
        ),
      )
    }
  }
  return checks
}

/**
 * On Windows Codex came from `npm install -g --prefix <prefix>`: `codex` on PATH is npm's `codex.cmd` there, PATH
 * has no `codex.exe`, and the activation record keeps the bundled `codex.exe` forge ran instead.
 */
export function npmCodexChecks(
  found: {codex: string | null; codexExe: string | null},
  record: unknown,
  prefix: string,
  bundled: string,
): Check[] {
  const recorded = z.object({codex: z.string()}).safeParse(record)
  return [
    check(
      `codex on PATH is npm's codex.cmd in ${prefix}`,
      found.codex !== null && samePath(found.codex, join(prefix, 'codex.cmd')),
      found.codex ?? '(none)',
    ),
    check('PATH has no codex.exe', found.codexExe === null, found.codexExe ?? undefined),
    check(
      `the activation record's codex is the bundled ${bundled}`,
      recorded.success && samePath(recorded.data.codex, bundled),
      JSON.stringify(record ?? null),
    ),
  ]
}

/** After removal Codex's `config.toml` has no `crucible-forge-user` marketplace entry and no plugin table from it. */
export function codexRemovedChecks(configToml: string | undefined): Check[] {
  let config: Record<string, unknown> = {}
  try {
    if (configToml !== undefined) config = Bun.TOML.parse(configToml) as Record<string, unknown>
  } catch (error) {
    return [check('config.toml parses', false, String(error))]
  }
  const marketplaces = (config.marketplaces ?? {}) as Record<string, unknown>
  const plugins = Object.keys((config.plugins ?? {}) as Record<string, unknown>).filter((id) =>
    id.endsWith(`@${USER_MARKETPLACE}`),
  )
  return [
    check(`config.toml has no ${USER_MARKETPLACE} marketplace entry`, !(USER_MARKETPLACE in marketplaces)),
    check(`config.toml has no plugin table from ${USER_MARKETPLACE}`, plugins.length === 0, plugins.join(', ')),
  ]
}
