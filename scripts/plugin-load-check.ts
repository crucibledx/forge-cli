import {appendFileSync, existsSync, readdirSync} from 'node:fs'
import {cp, mkdir, readFile, realpath, rename, rm, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'

import {z} from 'zod'

import {codexCommandLine} from '../src/application/commands/sync/codex-activation'
import {SYNC_MESSAGES} from '../src/application/commands/sync/messages'
import {pluginId, USER_MARKETPLACE} from '../src/domain/plugins/activation'
import {DROID_ACTIVATION_ROOT} from '../src/infrastructure/plugins/activation-record'
import {
  CODEX_ACTIVATION_RECORD_PATH,
  CODEX_STATE_READS,
  readCodexState,
} from '../src/infrastructure/plugins/codex-state'
import {readDroidInstalledPlugins} from '../src/infrastructure/plugins/install-check'
import {CODEX_ROOT} from '../src/infrastructure/plugins/marketplace'
import {
  bunInstall,
  CLAUDE_VERSION,
  claudeCli,
  claudeMadeNoModelCall,
  type CliInstall,
  CODEX_VERSION,
  codexInstall,
  completed,
  diagnostic,
  DROID_VERSION,
  droidCli,
  droidPackage,
  parseEvents,
  run,
  type RunResult,
  succeeded,
} from './harness-cli'
import {
  codexCopyChecks,
  codexListChecks,
  codexListed,
  codexMcpChecks,
  codexRemovedChecks,
  migratedSkillChecks,
  npmCodexChecks,
} from './plugin-load-check-codex'
import {repositoryRoot} from './repository-root'
import {createTestSandbox, type TestSandbox, withPath} from './test-sandbox'
import {MACOS_SEQUENCE, type PluginLoadCheckJob, pluginLoadCheckJobs} from './validation-lanes'

/**
 * Plugin load check (spec 0004): the compiled forge binary installs the cover-all fixture as a local plugin for one
 * harness and scope in a disposable HOME and project, then the pinned harness CLI is asked whether it loaded it, the
 * rule delivery is checked, the plugin is removed and the harness is asked again. No API keys and no model calls.
 *
 * Neither CLI lists a settings-declared plugin before a session has registered its marketplace:
 * - Claude Code registers it when a session starts. `claude -p` without credentials is that trigger: it starts a
 *   session, prints the loaded plugins in its `system/init` event and stops at a synthetic "Not logged in" reply.
 *   `claude plugin list` omits plugins from directory marketplaces, so the init event is the harness's listing.
 * - Droid registers it only in a logged-in session, so without credentials the job falls back (see `fallback`).
 *
 * The settings keys and the offline layout walk (settings marketplace source → catalog → entry source → manifest)
 * run in both modes: Claude Code accepts a plugin without a manifest, so only the walk and the validator's manifest
 * line tell the broken fixture variant from a valid delivery.
 *
 * Env: LOAD_CHECK_HARNESS / LOAD_CHECK_SCOPE select one job (default: every job of the fixture),
 * LOAD_CHECK_FORCE_FALLBACK=1 forces fallback mode, LOAD_CHECK_FIXTURE=broken-manifest-path moves the delivered
 * manifest to a wrong path after sync, and LOAD_CHECK_FIXTURE=crucible-loop installs the Droid-layout crucible-loop
 * plugin instead and checks what spec 0006's dialect tables deliver (AC-14). LOAD_CHECK_FIXTURE=native-codex
 * installs the Codex-layout fixture and compares Claude Code's installed `.mcp.json` and hooks with the emitted ones
 * (spec 0007 AC-12). LOAD_CHECK_FIXTURE=cli-activation sets `plugin_activation: cli` and checks that forge installs
 * cover-all with the real droid CLI (spec 0003 AC-35). LOAD_CHECK_FIXTURE=codex-target installs the pinned Codex CLI
 * and checks that forge installs codex-target, and then native-codex, through it (spec 0008 AC-22).
 * Every job runs on Linux, macOS and Windows (spec 0008 §8). Shell-form hooks run through `sh -c` where `sh` exists;
 * the generated rule hook, which the check requires, is argument-form and needs node.
 */

/** The harnesses forge delivers to through settings keys; Codex's job has its own flow. */
type Harness = Exclude<PluginLoadCheckJob['harness'], 'codex'>
type SettingsJob = Extract<PluginLoadCheckJob, {harness: Harness}>
type CodexJob = Extract<PluginLoadCheckJob, {harness: 'codex'}>
export type Fixture =
  'cover-all' | 'broken-manifest-path' | 'crucible-loop' | 'native-codex' | 'cli-activation' | 'codex-target'

const PLUGIN = 'cover-all'
const fixtureDir = (plugin: string) => resolve(repositoryRoot, 'e2e/fixtures/plugins', plugin)
const FIXTURE_DIR = fixtureDir(PLUGIN)

interface FixtureSpec {
  plugin: string
  /** The `fixture` of the load-check jobs it runs in; cover-all jobs have none. */
  jobs: string
  /** Whether the fixture ships rules, whose delivery each job checks. */
  rules: boolean
  /** The agents a Claude Code session must list for the plugin. */
  agents: readonly string[]
  /** Delivered files whose copies in Claude Code's plugin cache must equal the emitted ones. */
  installedCopies?: readonly string[]
}
const COVER_ALL: FixtureSpec = {plugin: PLUGIN, jobs: PLUGIN, rules: true, agents: []}
export const FIXTURES: Readonly<Record<Fixture, FixtureSpec>> = {
  'cover-all': COVER_ALL,
  'broken-manifest-path': COVER_ALL,
  'crucible-loop': {
    plugin: 'crucible-loop',
    jobs: 'crucible-loop',
    rules: false,
    agents: ['code-reviewer', 'researcher', 'spec-reviewer-arch', 'spec-reviewer-product', 'verifier'],
  },
  'native-codex': {
    plugin: 'native-codex',
    jobs: 'native-codex',
    rules: false,
    agents: [],
    installedCopies: ['.mcp.json', 'hooks/hooks.json'],
  },
  'cli-activation': {plugin: PLUGIN, jobs: 'cli-activation', rules: false, agents: []},
  'codex-target': {plugin: 'codex-target', jobs: 'codex-target', rules: false, agents: []},
}
const MANIFEST = '.claude-plugin/plugin.json'
// The CI lane has 10 minutes including checkout, install and build; leave room for those and cleanup.
const JOB_BUDGET_MS = 7 * 60 * 1000
const TRANSCRIPT_CHARS = 4000

export const harnessLayout = {
  'claude-code': {
    tree: 'claude-code',
    catalog: '.claude-plugin/marketplace.json',
    source: 'directory',
    settings: {project: '.claude/settings.local.json', user: '.claude/settings.json'},
  },
  droid: {
    tree: 'droid',
    catalog: '.factory-plugin/marketplace.json',
    source: 'local',
    settings: {project: '.factory/settings.local.json', user: '.factory/settings.json'},
  },
} as const

export interface Check {
  check: string
  ok: boolean
  detail?: string
}

export interface LoadCheckReport {
  job: PluginLoadCheckJob
  mode: string
  checks: Check[]
  transcript: {label: string; text: string}[]
  /** The sandbox path and error when removing it failed after the checks ran; a warning, never a failed check. */
  cleanup?: string
}

const check = (name: string, ok: boolean, detail?: string): Check => ({check: name, ok, ...(detail ? {detail} : {})})

export type JsonFile = {state: 'missing'} | {state: 'invalid'; error: string} | {state: 'ok'; value: unknown}

async function readJsonFile(path: string): Promise<JsonFile> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {state: 'missing'}
    return {state: 'invalid', error: String(error)}
  }
  try {
    return {state: 'ok', value: JSON.parse(text)}
  } catch (error) {
    return {state: 'invalid', error: String(error)}
  }
}

async function readJson(path: string): Promise<unknown> {
  const file = await readJsonFile(path)
  return file.state === 'ok' ? file.value : undefined
}

/**
 * Settings for the checks: a missing file is empty settings (valid after removal), an unreadable or corrupt one
 * fails, so a removal that leaves a broken settings file never counts as removed.
 */
export function settingsOf(file: JsonFile, label: string): {settings: unknown; problem?: Check} {
  if (file.state === 'ok') return {settings: file.value}
  if (file.state === 'missing') return {settings: {}}
  return {settings: {}, problem: check(`${label} is readable JSON`, false, file.error)}
}

const settingsSchema = z.object({
  extraKnownMarketplaces: z
    .record(z.string(), z.object({source: z.object({source: z.string(), path: z.string()})}))
    .optional(),
  enabledPlugins: z.record(z.string(), z.unknown()).optional(),
})

/** The forge-written settings keys: present and pointing at a marketplace source while installed, gone after removal. */
export function settingsChecks(
  settings: unknown,
  harness: Harness,
  marketplace: string,
  installed: boolean,
  plugin = PLUGIN,
): Check[] {
  const parsed = settingsSchema.safeParse(settings ?? {})
  const id = `${plugin}@${marketplace}`
  if (!parsed.success) return [check('settings file parses', false, parsed.error.message)]
  const known = parsed.data.extraKnownMarketplaces?.[marketplace]
  const enabled = parsed.data.enabledPlugins?.[id]
  if (!installed)
    return [
      check(`settings no longer enable ${id}`, enabled === undefined),
      check(`settings no longer declare marketplace ${marketplace}`, known === undefined),
    ]
  return [
    check(`settings enable ${id}`, enabled === true, `enabledPlugins[${id}] = ${JSON.stringify(enabled)}`),
    check(
      `settings declare marketplace ${marketplace} as a ${harnessLayout[harness].source} source`,
      known?.source.source === harnessLayout[harness].source && known.source.path.length > 0,
      JSON.stringify(known ?? null),
    ),
  ]
}

const catalogSchema = z.object({
  name: z.string(),
  plugins: z.array(z.object({name: z.string(), version: z.string().optional(), source: z.string()})),
})
const manifestSchema = z.object({name: z.string(), version: z.string()})

/**
 * Follows the path the harness takes from the settings key to the plugin: marketplace source directory → its catalog
 * → the entry's source → a directory whose manifest names the locked plugin and version.
 */
export async function layoutChecks(
  settings: unknown,
  harness: Harness,
  marketplace: string,
  version: string,
  plugin = PLUGIN,
): Promise<Check[]> {
  const source = settingsSchema.safeParse(settings ?? {}).data?.extraKnownMarketplaces?.[marketplace]?.source.path
  if (!source) return [check('layout: settings name a marketplace source directory', false)]
  const catalogPath = join(source, harnessLayout[harness].catalog)
  const catalog = catalogSchema.safeParse(await readJson(catalogPath))
  if (!catalog.success) return [check(`layout: ${catalogPath} is a marketplace catalog`, false, catalog.error.message)]
  const entry = catalog.data.plugins.find((each) => each.name === plugin)
  const checks = [
    check(`layout: catalog is named ${marketplace}`, catalog.data.name === marketplace, catalog.data.name),
    check(`layout: catalog lists ${plugin}`, entry !== undefined, JSON.stringify(catalog.data.plugins)),
  ]
  if (!entry) return checks
  const manifestPath = join(resolve(source, entry.source), MANIFEST)
  const manifest = manifestSchema.safeParse(await readJson(manifestPath))
  checks.push(
    check(
      `layout: ${manifestPath} names ${plugin} ${version}`,
      manifest.success && manifest.data.name === plugin && manifest.data.version === version,
      manifest.success ? JSON.stringify(manifest.data) : 'manifest missing or invalid',
    ),
  )
  return checks
}

/** After removal the catalog, if still there, no longer lists the plugin. */
export async function catalogDropped(source: string, harness: Harness, plugin = PLUGIN): Promise<Check> {
  const name = `catalog no longer lists ${plugin}`
  const file = await readJsonFile(join(source, harnessLayout[harness].catalog))
  if (file.state === 'missing') return check(name, true)
  if (file.state === 'invalid') return check(name, false, file.error)
  const catalog = catalogSchema.safeParse(file.value)
  return check(
    name,
    catalog.success && catalog.data.plugins.every((each) => each.name !== plugin),
    catalog.success ? undefined : catalog.error.message,
  )
}

/** Each fixture rule's text without its frontmatter, keyed by rule name. */
export async function fixtureRules(fixture = FIXTURE_DIR): Promise<Record<string, string>> {
  const dir = join(fixture, 'dev.crucibledx.forge', 'rules')
  const rules: Record<string, string> = {}
  for (const file of readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .sort())
    rules[file.slice(0, -3)] = (await readFile(join(dir, file), 'utf8'))
      .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
      .trim()
  return rules
}

const initEvent = z.object({
  type: z.literal('system'),
  subtype: z.literal('init'),
  plugins: z.array(z.object({source: z.string(), version: z.string().optional()})),
  agents: z.array(z.string()).optional(),
})
const initOf = (events: unknown[]) =>
  events.map((event) => initEvent.safeParse(event)).find((parsed) => parsed.success)?.data

/** The plugins a Claude Code session loaded, from its `system/init` event; undefined when there is no such event. */
export function claudeInitPlugins(events: unknown[]): {source: string; version?: string}[] | undefined {
  return initOf(events)?.plugins
}

/** The agents a plugin contributes to a Claude Code session, from its `system/init` event, without the prefix. */
export function claudeInitAgents(events: unknown[], plugin: string): string[] {
  return (initOf(events)?.agents ?? [])
    .filter((agent) => agent.startsWith(`${plugin}:`))
    .map((agent) => agent.slice(plugin.length + 1))
    .sort()
}

const hookGroups = z.object({
  hooks: z.record(z.string(), z.array(z.object({matcher: z.string().optional()}).passthrough())),
})

/** The handler `if` rules crucible-loop's `commandRegex` becomes in Claude Code's copy, one handler copy each. */
export const CRUCIBLE_LOOP_IF_RULES = ['Bash(*git push*)', 'Bash(*gh pr merge*)', 'Bash(*gh api *merge*)']

/**
 * Spec 0006 AC-14: crucible-loop's `PreToolUse` hook as each harness receives it. Claude Code's copy has the matcher
 * mapped to `Bash`, no `commandRegex` and the handler once per pattern with its `if` rule; Droid's keeps `Execute`
 * with its `commandRegex`. Only Claude Code needs the `{"hooks": …}` wrapper; Droid loads a bare event map too, and
 * its copy keeps the source's shape.
 */
export function crucibleLoopHookChecks(hooks: unknown, harness: Harness, label: string): Check[] {
  const wrapped = hookGroups.safeParse(hooks)
  const parsed = wrapped.success || harness === 'claude-code' ? wrapped : hookGroups.safeParse({hooks})
  if (!parsed.success) return [check(`${label} is a wrapped hooks file`, false, parsed.error.message)]
  const groups = parsed.data.hooks.PreToolUse ?? []
  const [matcher, regex] = harness === 'claude-code' ? ['Bash', false] : ['Execute', true]
  return [
    check(
      `${label} has the PreToolUse matcher ${matcher}`,
      groups.length === 1 && groups[0].matcher === matcher,
      JSON.stringify(groups.map((group) => group.matcher)),
    ),
    check(
      `${label} ${regex ? 'keeps' : 'has no'} commandRegex`,
      groups.every((group) => 'commandRegex' in group === regex),
    ),
    ...(regex ? [] : [ifRulesCheck(label, groups[0]?.hooks)]),
  ]
}

function ifRulesCheck(label: string, handlers: unknown): Check {
  const rules = Array.isArray(handlers) ? handlers.map((handler) => (handler as {if?: unknown} | null)?.if) : []
  return check(
    `${label} runs the handler once per pattern, with if ${CRUCIBLE_LOOP_IF_RULES.join(', ')}`,
    JSON.stringify(rules) === JSON.stringify(CRUCIBLE_LOOP_IF_RULES),
    JSON.stringify(rules),
  )
}

/**
 * `droid plugin list` prints one block per plugin; one block must carry the exact plugin id, the exact version and the
 * Enabled status as whole fields, so a longer id or a version like 11.0.0 never matches. Without `version` any version
 * counts: a plugin the droid CLI installed carries Droid's own version id, not the manifest's.
 */
export function droidListShows(stdout: string, id: string, version?: string): boolean {
  return stdout.split(/\n\s*\n/).some((block) => {
    const fields = block.split(/[\s()[\],:;|]+/).filter(Boolean)
    return (
      fields.includes(id) &&
      fields.includes('Enabled') &&
      (version === undefined || fields.some((field) => field.replace(/^v/, '') === version))
    )
  })
}

/** The Droid listing counts only from a command that succeeded. */
export const droidListed = (list: RunResult, id: string, version: string) =>
  succeeded(list) && droidListShows(list.stdout, id, version)

/**
 * A credential-less session exits nonzero by design, but it must have run to completion: a timeout, a spawn error or
 * a failed process-tree cleanup fails it even when its stdout looks valid.
 */
export function sessionChecks(label: string, probe: RunResult, events: unknown[]): Check[] {
  const noModel = claudeMadeNoModelCall(events)
  return [
    check(`${label} ran to completion`, completed(probe), diagnostic(probe)),
    check(`${label} made no model call`, noModel.ok, noModel.detail),
  ]
}

const hooksSchema = z.object({
  hooks: z.object({
    SessionStart: z.array(
      z.object({
        hooks: z.array(z.object({type: z.string(), command: z.string(), args: z.array(z.string()).optional()})),
      }),
    ),
  }),
})

interface Context {
  job: SettingsJob
  fixture: FixtureSpec
  binary: string
  project: string
  home: string
  /** The sandbox root, outside HOME: CLIs installed with `bun add` go in a directory under it. */
  root: string
  env: Record<string, string>
  cliEnv: Record<string, string>
  deadline: number
  checks: Check[]
  transcript: {label: string; text: string}[]
}

async function exec(
  ctx: Pick<Context, 'project' | 'deadline' | 'transcript'>,
  label: string,
  command: string[],
  env: Record<string, string>,
  capMs: number,
  cwd = ctx.project,
) {
  const result = await run(command, cwd, env, ctx.deadline, capMs)
  ctx.transcript.push({label: `${label}: ${command.join(' ')}`, text: diagnostic(result, TRANSCRIPT_CHARS)})
  return result
}

function paths(job: SettingsJob, project: string, home: string) {
  const root = job.scope === 'project' ? project : home
  const forge = job.scope === 'project' ? join(project, '.crucible') : join(home, '.crucible', 'forge')
  return {
    config: join(root, '.crucible', 'forge.config.yaml'),
    lock: join(forge, 'forge.lock'),
    cache: join(forge, 'plugins'),
    settings: join(root, harnessLayout[job.harness].settings[job.scope]),
    rules: join(root, '.claude', 'rules'),
    sync: job.scope === 'project' ? ['sync'] : ['--global', 'sync'],
  }
}

const forgeConfig = (harness: Harness, plugin?: string, activation?: 'cli') =>
  [
    'version: "1"',
    'assistants:',
    `  - id: ${harness}`,
    '    enabled: true',
    ...(activation ? [`    plugin_activation: ${activation}`] : []),
    'sync:',
    '  keep_local: false',
    ...(plugin
      ? ['plugins:', `  - name: ${plugin}`, `    source: {type: local, path: ${JSON.stringify(fixtureDir(plugin))}}`]
      : []),
    'telemetry:',
    '  enabled: false',
    '',
  ].join('\n')

/** Claude Code's own listing: the init event of a session started without credentials. */
async function claudeSession(ctx: Context, label: string) {
  const probe = await exec(
    ctx,
    label,
    [...claudeCli, '-p', 'plugin load check', '--output-format', 'stream-json', '--verbose', '--max-turns', '1'],
    ctx.cliEnv,
    90000,
  )
  const events = parseEvents(probe.stdout)
  ctx.checks.push(...sessionChecks(label, probe, events))
  return {probe, events, plugins: claudeInitPlugins(events)}
}

/** Decides the mode and asserts the harness's own listing in harness mode. Returns the fallback reason, if any. */
async function harnessProof(ctx: Context, id: string, version: string, forced: boolean): Promise<string | undefined> {
  if (forced) return 'forced by LOAD_CHECK_FORCE_FALLBACK=1'
  if (ctx.job.harness === 'claude-code') {
    const session = await claudeSession(ctx, 'claude session')
    // The session listing works without credentials, so a missing init event is a failure, never a fallback.
    ctx.checks.push(
      check('claude session printed an init event', session.plugins !== undefined, diagnostic(session.probe)),
    )
    ctx.checks.push(
      check(
        `claude session loaded ${id} at ${version}`,
        session.plugins?.some((plugin) => plugin.source === id && plugin.version === version) === true,
        JSON.stringify(session.plugins ?? null),
      ),
    )
    const {plugin, agents} = ctx.fixture
    if (agents.length)
      ctx.checks.push(
        check(
          `claude session lists ${plugin}'s ${agents.length} agents`,
          JSON.stringify(claudeInitAgents(session.events, plugin)) === JSON.stringify([...agents].sort()),
          JSON.stringify(claudeInitAgents(session.events, plugin)),
        ),
      )
    // Today's list omits directory-marketplace plugins; should it list this one, it must agree with the session.
    const list = await exec(ctx, 'claude plugin list', [...claudeCli, 'plugin', 'list', '--json'], ctx.cliEnv, 60000)
    ctx.checks.push(check('claude plugin list --json runs', succeeded(list), diagnostic(list)))
    const listed = z
      .array(z.object({id: z.string(), version: z.string().optional(), enabled: z.boolean().optional()}))
      .safeParse(parseEvents(list.stdout.replaceAll('\n', ' '))[0])
      .data?.find((plugin) => plugin.id === id)
    if (listed)
      ctx.checks.push(
        check(
          `claude plugin list shows ${id} enabled at ${version}`,
          listed.enabled === true && listed.version === version,
        ),
      )
    return undefined
  }
  // The non-model trigger: a marketplace update. Droid (1.20.0 to 1.27.0) registers settings-declared marketplaces only when a
  // logged-in session starts, so without credentials the update finds nothing and the job falls back.
  const update = await exec(ctx, 'droid trigger', [...droidCli, 'plugin', 'marketplace', 'update'], ctx.cliEnv, 60000)
  ctx.checks.push(check('droid plugin marketplace update runs', succeeded(update), diagnostic(update)))
  const marketplaces = await exec(
    ctx,
    'droid marketplaces',
    [...droidCli, 'plugin', 'marketplace', 'list'],
    ctx.cliEnv,
    60000,
  )
  ctx.checks.push(check('droid plugin marketplace list runs', succeeded(marketplaces), diagnostic(marketplaces)))
  const marketplace = id.slice(id.indexOf('@') + 1)
  if (!succeeded(update) || !succeeded(marketplaces)) return undefined
  if (!marketplaces.stdout.includes(marketplace))
    return `droid has not registered marketplace ${marketplace} after \`droid plugin marketplace update\` (${update.stdout.trim() || 'no output'}; list: ${marketplaces.stdout.trim() || 'no output'}); it registers settings-declared marketplaces only in a logged-in session, and this job has no credentials`
  const list = await exec(
    ctx,
    'droid plugin list',
    [...droidCli, 'plugin', 'list', '--scope', ctx.job.scope],
    ctx.cliEnv,
    60000,
  )
  ctx.checks.push(
    check(`droid plugin list shows ${id} Enabled at ${version}`, droidListed(list, id, version), diagnostic(list)),
  )
  return undefined
}

async function harnessVersion(ctx: Context) {
  const [cli, pinned] = ctx.job.harness === 'claude-code' ? [claudeCli, CLAUDE_VERSION] : [droidCli, DROID_VERSION]
  const result = await exec(ctx, 'harness version', [...cli, '--version'], ctx.cliEnv, 180000)
  const reported = result.stdout.trim().split(/\s/)[0] ?? ''
  console.log(`harness version: ${ctx.job.harness} ${reported || '(none)'} (pinned ${pinned})`)
  ctx.checks.push(check(`${ctx.job.harness} --version is ${pinned}`, succeeded(result) && reported === pinned))
}

/** Spec 0006 AC-14: the dialect tables' result in the delivered tree, and in any copy Claude Code installed from it. */
async function crucibleLoopDelivered(ctx: Context, tree: string) {
  const {harness} = ctx.job
  ctx.checks.push(
    ...crucibleLoopHookChecks(await readJson(join(tree, 'hooks', 'hooks.json')), harness, `${tree}/hooks/hooks.json`),
  )
  const agents = existsSync(join(tree, 'agents')) ? readdirSync(join(tree, 'agents')).sort() : []
  const expected = ctx.fixture.agents.map((agent) => `${agent}.md`)
  ctx.checks.push(
    check(`delivered tree has the ${expected.length} agents`, agents.join() === expected.join(), agents.join(', ')),
  )
  const installed = join(ctx.home, '.claude', 'plugins', 'cache')
  if (harness !== 'claude-code' || !existsSync(installed)) return
  for (const entry of readdirSync(installed, {recursive: true, encoding: 'utf8'}))
    if (entry.endsWith(join('hooks', 'hooks.json')) && entry.split(/[/\\]/).includes(ctx.fixture.plugin))
      ctx.checks.push(...crucibleLoopHookChecks(await readJson(join(installed, entry)), harness, `installed ${entry}`))
}

/**
 * Spec 0007 AC-12: every copy Claude Code installed of the plugin holds each delivered file, equal to the emitted one.
 * Claude Code installs a copy at `<cache>/<marketplace>/<plugin>/<version>`; it may load a directory marketplace in
 * place, so no installed copy at all is reported, not failed.
 */
export async function installedCopyChecks(
  tree: string,
  installedRoot: string,
  plugin: string,
  files: readonly string[],
): Promise<Check[]> {
  const subdirectories = (dir: string) =>
    existsSync(dir)
      ? readdirSync(dir, {withFileTypes: true})
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
          .sort()
      : []
  const copies = subdirectories(installedRoot).flatMap((marketplace) =>
    subdirectories(join(installedRoot, marketplace, plugin)).map((version) => `${marketplace}/${plugin}/${version}`),
  )
  return Promise.all(
    files.map(async (file) => {
      const emitted = await readFile(join(tree, file), 'utf8')
      const [missing, differing]: string[][] = [[], []]
      for (const copy of copies) {
        const path = join(installedRoot, copy, file)
        if (!existsSync(path)) missing.push(`${copy}/${file}`)
        else if ((await readFile(path, 'utf8')) !== emitted) differing.push(`${copy}/${file}`)
      }
      return check(
        `installed copies of ${plugin}'s ${file} equal the emitted one`,
        missing.length === 0 && differing.length === 0,
        copies.length
          ? `missing: ${missing.join(', ') || 'none'}; differing: ${differing.join(', ') || 'none'}`
          : 'no installed copy: loaded in place',
      )
    }),
  )
}
/** Spec 0006 AC-14: native-claude's Claude Code tree, with `userConfig` and `${user_config.key}`, validates. */
async function nativeClaudeValidates(ctx: Context) {
  const where = paths(ctx.job, ctx.project, ctx.home)
  await Bun.write(where.config, forgeConfig(ctx.job.harness, 'native-claude'))
  const sync = await exec(ctx, 'forge sync native-claude', [ctx.binary, ...where.sync], ctx.env, 90000)
  ctx.checks.push(check('forge sync native-claude exits 0', succeeded(sync), diagnostic(sync)))
  const version = lockedVersion(await readJson(where.lock), 'native-claude', ctx.job.harness)
  ctx.checks.push(check('lock pins native-claude', version !== undefined, where.lock))
  if (version)
    await claudeValidate(ctx, join(where.cache, 'native-claude', version, harnessLayout[ctx.job.harness].tree))
}

const lockSchema = z.object({
  plugins: z.array(
    z.object({name: z.string(), version: z.string(), emitted: z.record(z.string(), z.string()).optional()}),
  ),
})

/** The version a harness receives: the emitted version when compile changed the tree (spec 0005 §5). */
export function lockedVersion(lock: unknown, plugin: string, harness: string): string | undefined {
  const entry = lockSchema.safeParse(lock).data?.plugins.find((each) => each.name === plugin)
  return entry && (entry.emitted?.[harness] ?? entry.version)
}

async function rulesDelivered(ctx: Context, tree: string, rulesDir: string) {
  const rules = await fixtureRules()
  if (ctx.job.harness === 'claude-code') {
    for (const [name, text] of Object.entries(rules)) {
      const file = join(rulesDir, `${PLUGIN}--${name}.md`)
      const content = existsSync(file) ? await readFile(file, 'utf8') : undefined
      ctx.checks.push(check(`rule file ${file} carries the fixture's ${name} rule`, content?.includes(text) === true))
    }
    return
  }
  const hooks = hooksSchema.safeParse(await readJson(join(tree, 'hooks', 'hooks.json')))
  if (!hooks.success) {
    ctx.checks.push(check('droid plugin hooks/hooks.json registers SessionStart hooks', false, hooks.error.message))
    return
  }
  const env = {...ctx.env, CLAUDE_PLUGIN_ROOT: tree, DROID_PLUGIN_ROOT: tree}
  const outputs: string[] = []
  for (const hook of hooks.data.hooks.SessionStart.flatMap((entry) => entry.hooks)) {
    if (hook.type !== 'command') continue
    const expand = (value: string) => value.replaceAll(/\$\{(?:CLAUDE|DROID)_PLUGIN_ROOT\}/g, tree)
    const command = hook.args ? [expand(hook.command), ...hook.args.map(expand)] : ['sh', '-c', expand(hook.command)]
    const result = await exec(ctx, 'droid SessionStart hook', command, env, 30000)
    if (succeeded(result)) outputs.push(result.stdout)
  }
  ctx.checks.push(
    check(
      "droid plugin's SessionStart hook prints every fixture rule",
      outputs.some((output) => Object.values(rules).every((text) => output.includes(text))),
      `rules: ${Object.keys(rules).join(', ')}`,
    ),
  )
}

async function claudeValidate(ctx: Context, tree: string) {
  const result = await exec(
    ctx,
    'claude plugin validate',
    [...claudeCli, 'plugin', 'validate', tree],
    ctx.cliEnv,
    60000,
  )
  // A directory without a manifest validates as loose components; the plugin manifest line proves it was found.
  ctx.checks.push(
    check(
      `claude plugin validate ${tree} passes on the plugin manifest`,
      succeeded(result) && result.stdout.includes('Validating plugin manifest'),
      diagnostic(result),
    ),
  )
}

/**
 * Spec 0003 AC-35: with `plugin_activation: cli`, a user sync installs the plugin with the real droid CLI, no login
 * needed, so Droid lists it without the logged-in session settings-only delivery waits for; the next sync has nothing
 * to run, and removing the plugin from the config uninstalls it. Always harness mode: fallback has nothing to prove.
 */
async function cliActivationIn(ctx: Context): Promise<string> {
  const where = paths(ctx.job, ctx.project, ctx.home)
  const {plugin} = ctx.fixture
  const id = pluginId(plugin)
  // forge runs this `droid`; the job's own listing keeps using droidCli, like every other Droid job.
  const droidDir = join(ctx.root, 'droid-cli')
  const bin = await installExact(ctx, 'droid', DROID_VERSION, droidDir, bunInstall(droidDir, 'droid', droidPackage))
  if (!bin) return 'not reached (droid did not install)'
  const env = withPath(ctx.env, bin)
  const sync = (label: string, extra: string[] = []) =>
    exec(ctx, label, [ctx.binary, ...where.sync, ...extra], env, 240000)
  const droidList = (label: string) =>
    exec(ctx, label, [...droidCli, 'plugin', 'list', '--scope', 'user'], ctx.cliEnv, 60000)
  const ran = (result: RunResult, command: string) =>
    check(`forge ran \`${command}\``, result.stdout.includes(`ran ${command}`), diagnostic(result))

  await Bun.write(where.config, forgeConfig(ctx.job.harness, plugin, 'cli'))
  const first = await sync('forge sync (cli activation)')
  ctx.checks.push(check('forge sync exits 0', succeeded(first), diagnostic(first)))
  ctx.checks.push(ran(first, `droid plugin marketplace add ${join(ctx.home, DROID_ACTIVATION_ROOT)}`))
  ctx.checks.push(ran(first, `droid plugin install ${id} --scope user`))
  const list = await droidList('droid plugin list')
  ctx.checks.push(
    check(
      `droid plugin list --scope user shows ${id} Enabled`,
      succeeded(list) && droidListShows(list.stdout, id),
      diagnostic(list),
    ),
  )
  const installed = settingsOf(await readJsonFile(where.settings), where.settings)
  if (installed.problem) ctx.checks.push(installed.problem)
  ctx.checks.push(...settingsChecks(installed.settings, ctx.job.harness, USER_MARKETPLACE, true, plugin))

  const plan = await sync('forge sync --dry-run (no drift)', ['--dry-run'])
  ctx.checks.push(
    check(
      'the next sync plans no droid command and reports no drift',
      succeeded(plan) && plan.stdout.includes(SYNC_MESSAGES.activation.nothing) && !plan.stdout.includes('drift'),
      diagnostic(plan),
    ),
  )

  await Bun.write(where.config, forgeConfig(ctx.job.harness, undefined, 'cli'))
  const removal = await sync('forge sync after removal')
  ctx.checks.push(check('forge sync after removal exits 0', succeeded(removal), diagnostic(removal)))
  ctx.checks.push(ran(removal, `droid plugin uninstall ${id} --scope user`))
  // Spec 0003 §11 left `marketplace remove` unprobed: the cleanup must succeed and the key restore drop the root.
  ctx.checks.push(ran(removal, `droid plugin marketplace remove ${USER_MARKETPLACE}`))
  ctx.checks.push(check('the Droid-only root is gone', !existsSync(join(ctx.home, DROID_ACTIVATION_ROOT))))
  const records = await readDroidInstalledPlugins(ctx.home)
  ctx.checks.push(check(`Droid keeps no install record for ${id}`, !records.has(id), [...records].join(', ')))
  const after = await droidList('droid plugin list after removal')
  ctx.checks.push(
    check(`droid plugin list no longer shows ${id}`, succeeded(after) && !after.stdout.includes(id), diagnostic(after)),
  )
  const removed = settingsOf(await readJsonFile(where.settings), where.settings)
  if (removed.problem) ctx.checks.push(removed.problem)
  ctx.checks.push(...settingsChecks(removed.settings, ctx.job.harness, USER_MARKETPLACE, false, plugin))
  return 'harness (droid plugin list after CLI activation, no login)'
}

const CODEX_PLUGIN = 'codex-target'
// Codex-layout, so the second plugin also covers byte-identical delivery; cover-all does not target Codex.
const CODEX_SECOND_PLUGIN = 'native-codex'
// codex-target's servers that reach Codex; its `legacy` SSE server is dropped, since Codex has no SSE transport.
const CODEX_MCP_SERVERS = ['notes', 'notes-in-dir', 'keyed', 'remote']

interface CodexContext extends Omit<Context, 'job' | 'fixture'> {
  job: CodexJob
  /** Sandbox directory outside HOME for the Codex CLI install. */
  installDir: string
}

/** Installs a pinned CLI with `install` into `dir`; returns its PATH entry, or undefined after a failed check. */
async function installExact(
  ctx: Pick<Context, 'project' | 'deadline' | 'transcript' | 'checks' | 'cliEnv'>,
  name: 'codex' | 'droid',
  pinned: string,
  dir: string,
  install: CliInstall,
): Promise<string | undefined> {
  await Bun.write(join(dir, 'package.json'), `{"name": "${name}-cli-sandbox", "private": true}\n`)
  const add = await exec(ctx, `install ${name}`, install.command, ctx.cliEnv, 240000, dir)
  ctx.checks.push(check(`${install.command.join(' ')} succeeds`, succeeded(add), diagnostic(add)))
  if (!succeeded(add)) return undefined
  const version = await exec(ctx, 'harness version', [install.cli, '--version'], ctx.cliEnv, 60000)
  // `codex-cli 0.179.0`, `1.27.0`: the version is the last word.
  const reported = version.stdout.trim().split(/\s/).at(-1) ?? ''
  console.log(`harness version: ${name} ${reported || '(none)'} (pinned ${pinned})`)
  ctx.checks.push(check(`${name} --version is ${pinned}`, succeeded(version) && reported === pinned))
  return install.bin
}
const codexConfig = (sources: Record<string, string>) =>
  [
    'version: "1"',
    'harnesses:',
    '  - id: codex',
    '    enabled: true',
    ...(Object.keys(sources).length ? ['plugins:'] : []),
    ...Object.entries(sources).flatMap(([name, path]) => [
      `  - name: ${name}`,
      `    source: {type: local, path: ${JSON.stringify(path)}}`,
    ]),
    'telemetry:',
    '  enabled: false',
    '',
  ].join('\n')

/**
 * Spec 0008 AC-22: with the real Codex CLI and no login, `forge sync --global` installs codex-target through Codex's
 * own commands. After each sync `codex plugin list --json` must agree with the delivered plugins and with forge's
 * state read, and Codex's copies must equal the emitted trees. The job then deletes Codex's copy, adds a plugin,
 * changes content without a version bump and removes every plugin, checking Codex after each sync.
 */
async function codexLoadCheckIn(ctx: CodexContext): Promise<string> {
  const config = join(ctx.home, '.crucible', 'forge.config.yaml')
  const forge = join(ctx.home, '.crucible', 'forge')
  const codexHome = join(ctx.home, '.codex')
  const root = join(ctx.home, CODEX_ROOT)
  await mkdir(codexHome, {recursive: true})
  const install = codexInstall(ctx.installDir)
  const bin = await installExact(ctx, 'codex', CODEX_VERSION, ctx.installDir, install)
  if (!bin) return 'not reached (codex did not install)'
  const {cli} = install
  const env: Record<string, string> = {...withPath(ctx.env, bin), CODEX_HOME: codexHome}
  const codexEnv = {...withPath(ctx.cliEnv, bin), CODEX_HOME: codexHome}
  const source = join(ctx.home, 'sources', CODEX_PLUGIN)
  await cp(fixtureDir(CODEX_PLUGIN), source, {recursive: true})
  const sources: Record<string, string> = {[CODEX_PLUGIN]: source}

  const sync = async (label: string) => {
    const result = await exec(ctx, label, [ctx.binary, '--global', 'sync'], env, 240000)
    ctx.checks.push(check(`${label} exits 0`, succeeded(result), diagnostic(result)))
    return result.stdout
  }
  const ran = (label: string, stdout: string, command: string, expected = true) =>
    ctx.checks.push(
      check(
        `${label} ${expected ? 'ran' : 'did not run'} \`${command}\``,
        stdout.includes(`ran ${command}`) === expected,
      ),
    )
  const add = (name: string) => `codex plugin add ${name}@${USER_MARKETPLACE}`
  const agrees = async (label: string, names: string[]) => {
    const lock = await readJson(join(forge, 'forge.lock'))
    const delivered = names.map((name) => ({name, version: lockedVersion(lock, name, 'codex') ?? '(not locked)'}))
    const list = await exec(ctx, `${label}: codex plugin list`, [cli, 'plugin', 'list', '--json'], codexEnv, 60000)
    const read = await readCodexState(codexHome, root, {homeRequired: true})
    ctx.checks.push(check(`${label}: codex plugin list --json runs`, succeeded(list), diagnostic(list)))
    ctx.checks.push(
      ...codexListChecks(list.stdout, delivered, read.status === CODEX_STATE_READS.OK ? read.state : undefined).map(
        (item) => ({...item, check: `${label}: ${item.check}`}),
      ),
    )
    for (const {name, version} of delivered) {
      const tree = join(forge, 'plugins', name, version, 'codex')
      const copy = join(codexHome, 'plugins', 'cache', USER_MARKETPLACE, name, version)
      for (const item of [await codexCopyChecks(name, tree, copy), await migratedSkillChecks(name, tree, copy)])
        ctx.checks.push({...item, check: `${label}: ${item.check}`})
    }
  }

  await Bun.write(config, codexConfig(sources))
  const first = await sync('first forge sync')
  ran('first forge sync', first, codexMarketplaceAdd(root))
  ran('first forge sync', first, add(CODEX_PLUGIN))
  if (process.platform === 'win32') {
    const which = (name: string) => Bun.which(name, {PATH: env.PATH})
    const record = await readJson(join(ctx.home, CODEX_ACTIVATION_RECORD_PATH))
    const found = {codex: which('codex'), codexExe: which('codex.exe')}
    ctx.checks.push(...npmCodexChecks(found, record, ctx.installDir, cli))
  }
  await agrees('after the first sync', [CODEX_PLUGIN])
  const version = lockedVersion(await readJson(join(forge, 'forge.lock')), CODEX_PLUGIN, 'codex') ?? '(not locked)'
  const copy = join(codexHome, 'plugins', 'cache', USER_MARKETPLACE, CODEX_PLUGIN, version)
  const mcp = await exec(ctx, 'codex mcp list', [cli, 'mcp', 'list', '--json'], codexEnv, 60000)
  ctx.checks.push(check('codex mcp list --json runs', succeeded(mcp), diagnostic(mcp)))
  ctx.checks.push(
    ...codexMcpChecks(
      await readJson(join(forge, 'plugins', CODEX_PLUGIN, version, 'codex', '.mcp.json')),
      mcp.stdout,
      copy,
      CODEX_MCP_SERVERS,
    ),
  )

  await rm(join(codexHome, 'plugins', 'cache', USER_MARKETPLACE, CODEX_PLUGIN), {recursive: true, force: true})
  ran('the sync after deleting the copy', await sync('forge sync after deleting the copy'), add(CODEX_PLUGIN))
  await agrees('after restoring the copy', [CODEX_PLUGIN])

  sources[CODEX_SECOND_PLUGIN] = fixtureDir(CODEX_SECOND_PLUGIN)
  await Bun.write(config, codexConfig(sources))
  const second = await sync('forge sync adding a plugin')
  ran('the sync adding a plugin', second, add(CODEX_SECOND_PLUGIN))
  ran('the sync adding a plugin', second, 'codex plugin marketplace', false)
  await agrees('after adding a plugin', [CODEX_PLUGIN, CODEX_SECOND_PLUGIN])

  const skill = join(source, 'skills', 'review', 'SKILL.md')
  await writeFile(skill, `${await readFile(skill, 'utf8')}\nChanged without a version bump.\n`)
  const third = await sync('forge sync after a content change')
  ran('the sync after a content change', third, add(CODEX_PLUGIN))
  ran('the sync after a content change', third, add(CODEX_SECOND_PLUGIN), false)
  await agrees('after a content change', [CODEX_PLUGIN, CODEX_SECOND_PLUGIN])

  await Bun.write(config, codexConfig({}))
  const removal = await sync('forge sync after removal')
  for (const name of [CODEX_PLUGIN, CODEX_SECOND_PLUGIN])
    ran('the sync after removal', removal, `codex plugin remove ${name}@${USER_MARKETPLACE}`)
  ran('the sync after removal', removal, `codex plugin marketplace remove ${USER_MARKETPLACE}`)
  const toml = await readFile(join(codexHome, 'config.toml'), 'utf8').catch(() => undefined)
  ctx.checks.push(...codexRemovedChecks(toml))
  const list = await exec(ctx, 'codex plugin list after removal', [cli, 'plugin', 'list', '--json'], codexEnv, 60000)
  const left = codexListed(list.stdout).plugins
  ctx.checks.push(
    check(
      `codex plugin list shows nothing from ${USER_MARKETPLACE} after removal`,
      succeeded(list) && left !== undefined && left.length === 0,
      diagnostic(list),
    ),
  )
  return 'harness (codex plugin list --json and codex mcp list --json, no login)'
}
/**
 * The `.claude.json` that trusts `project`. Claude Code looks a project up by its path with forward slashes on Windows,
 * so a backslash key alone leaves the folder untrusted and the session loads no project plugin.
 */
export function claudeTrust(project: string, platform: NodeJS.Platform = process.platform) {
  const keys = platform === 'win32' ? new Set([project, project.replaceAll('\\', '/')]) : [project]
  return {projects: Object.fromEntries([...keys].map((key) => [key, {hasTrustDialogAccepted: true}]))}
}

/** The line forge reports for registering `root`, quoted the way forge quotes it on `platform`. */
export const codexMarketplaceAdd = (root: string, platform: NodeJS.Platform = process.platform) =>
  codexCommandLine({args: ['plugin', 'marketplace', 'add', root]}, platform)

async function loadCheckIn(ctx: Context, fixture: Fixture, forceFallback: boolean): Promise<string> {
  const {job} = ctx
  const where = paths(job, ctx.project, ctx.home)
  if (job.harness === 'claude-code' && job.scope === 'project')
    await writeFile(join(ctx.home, '.claude.json'), JSON.stringify(claudeTrust(ctx.project), null, 2) + '\n', {
      mode: 0o600,
    })
  const {plugin} = ctx.fixture
  await harnessVersion(ctx)
  if (fixture === 'cli-activation') return cliActivationIn(ctx)
  await Bun.write(where.config, forgeConfig(job.harness, plugin))
  await exec(ctx, 'forge plan', [ctx.binary, ...where.sync, '--dry-run'], ctx.env, 90000)
  const sync = await exec(ctx, 'forge sync (portability report)', [ctx.binary, ...where.sync], ctx.env, 90000)
  ctx.checks.push(check('forge sync exits 0', succeeded(sync), diagnostic(sync)))
  const marketplace = new RegExp(`installed as ${plugin}@(\\S+)`).exec(sync.stdout)?.[1]
  const version = lockedVersion(await readJson(where.lock), plugin, job.harness)
  ctx.checks.push(check(`sync report names ${plugin}@<marketplace>`, marketplace !== undefined))
  ctx.checks.push(check(`lock pins ${plugin}`, version !== undefined, where.lock))
  if (!marketplace || !version) return 'not reached (sync did not install the plugin)'
  const id = `${plugin}@${marketplace}`
  const tree = join(where.cache, plugin, version, harnessLayout[job.harness].tree)
  if (fixture === 'broken-manifest-path') await rename(join(tree, MANIFEST), join(tree, 'plugin.json'))

  const reason = await harnessProof(ctx, id, version, forceFallback)
  const mode = reason
    ? `fallback (${reason})`
    : `harness (${job.harness === 'claude-code' ? 'claude session init event, started by claude -p without credentials' : 'droid plugin list'})`
  console.log(`load-check mode: ${mode}`)
  const installed = settingsOf(await readJsonFile(where.settings), where.settings)
  if (installed.problem) ctx.checks.push(installed.problem)
  const settings = installed.settings
  ctx.checks.push(...settingsChecks(settings, job.harness, marketplace, true, plugin))
  ctx.checks.push(...(await layoutChecks(settings, job.harness, marketplace, version, plugin)))
  if (job.harness === 'claude-code') await claudeValidate(ctx, tree)
  if (ctx.fixture.rules) await rulesDelivered(ctx, tree, where.rules)
  if (ctx.fixture.agents.length) await crucibleLoopDelivered(ctx, tree)
  if (job.harness === 'claude-code' && ctx.fixture.installedCopies)
    ctx.checks.push(
      ...(await installedCopyChecks(
        tree,
        join(ctx.home, '.claude', 'plugins', 'cache'),
        plugin,
        ctx.fixture.installedCopies,
      )),
    )
  // Evidence only (spec 0007 AC-12): Droid starts a plugin's stdio MCP servers only in a logged-in session.
  if (job.harness === 'droid' && fixture === 'native-codex')
    console.log(
      `droid stdio server working directory: not observed in ${mode.split(' ')[0]} mode; no logged-in session starts it`,
    )

  await Bun.write(where.config, forgeConfig(job.harness))
  const removal = await exec(ctx, 'forge sync after removal', [ctx.binary, ...where.sync], ctx.env, 90000)
  ctx.checks.push(check('forge sync after removal exits 0', succeeded(removal), diagnostic(removal)))
  const removed = settingsOf(await readJsonFile(where.settings), where.settings)
  if (removed.problem) ctx.checks.push(removed.problem)
  ctx.checks.push(...settingsChecks(removed.settings, job.harness, marketplace, false, plugin))
  ctx.checks.push(check(`${plugin} cache entry is gone`, !existsSync(join(where.cache, plugin))))
  ctx.checks.push(await catalogDropped(where.cache, job.harness, plugin))
  if (job.harness === 'claude-code') {
    const left = existsSync(where.rules)
      ? readdirSync(where.rules).filter((name) => name.startsWith(`${plugin}--`))
      : []
    ctx.checks.push(check('claude rule files are gone', left.length === 0, left.join(', ')))
  }
  if (!reason) {
    if (job.harness === 'claude-code') {
      const session = await claudeSession(ctx, 'claude session after removal')
      ctx.checks.push(
        check(
          `claude session no longer loads ${id}`,
          session.plugins !== undefined && session.plugins.every((plugin) => plugin.source !== id),
          JSON.stringify(session.plugins ?? null),
        ),
      )
    } else {
      const list = await exec(
        ctx,
        'droid plugin list after removal',
        [...droidCli, 'plugin', 'list', '--scope', job.scope],
        ctx.cliEnv,
        60000,
      )
      ctx.checks.push(check(`droid plugin list no longer shows ${id}`, succeeded(list) && !list.stdout.includes(id)))
    }
  }
  if (job.harness === 'claude-code' && ctx.fixture.agents.length) await nativeClaudeValidates(ctx)
  return mode
}

export async function loadCheck(
  job: PluginLoadCheckJob,
  fixture: Fixture = 'cover-all',
  forceFallback = false,
  deadline = Infinity,
): Promise<LoadCheckReport> {
  const binary = resolve(repositoryRoot, process.platform === 'win32' ? 'dist/forge.exe' : 'dist/forge')
  const report: LoadCheckReport = {job, mode: 'not reached', checks: [], transcript: []}
  if (!existsSync(binary)) {
    report.checks.push(check('compiled forge binary exists (run `bun run build` first)', false, binary))
    return report
  }
  const sandbox = createTestSandbox('forge-load-check-')
  try {
    const env = sandbox.env
    const base = {
      binary,
      project: await realpath(sandbox.project),
      home: await realpath(env.HOME),
      root: await realpath(sandbox.root),
      env,
      // Package caches stay inside the sandbox, so each run fetches exactly the pinned versions.
      cliEnv: {
        ...env,
        BUN_INSTALL_CACHE_DIR: join(sandbox.root, 'bun-cache'),
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        // A closed local port: even if a developer's keychain login were found, no model request leaves the machine.
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
      },
      deadline: Math.min(performance.now() + JOB_BUDGET_MS, deadline),
      checks: report.checks,
      transcript: report.transcript,
    }
    report.mode =
      job.harness === 'codex'
        ? await codexLoadCheckIn({...base, job, installDir: join(sandbox.root, 'codex-cli')})
        : await loadCheckIn({...base, job, fixture: FIXTURES[fixture]}, fixture, forceFallback)
  } catch (error) {
    report.checks.push(check('load check setup', false, String(error).slice(-TRANSCRIPT_CHARS)))
  } finally {
    disposeSandbox(report, sandbox)
  }
  return report
}

export function disposeSandbox(report: LoadCheckReport, sandbox: Pick<TestSandbox, 'root' | 'dispose'>): void {
  try {
    sandbox.dispose()
  } catch (error) {
    report.cleanup = `${sandbox.root}: ${String(error)}`
  }
}

/** The jobs the CI matrix env selects; an empty LOAD_CHECK_FIXTURE is cover-all, like an unset one. */
export function selectJobs(env: Record<string, string | undefined>): PluginLoadCheckJob[] {
  const fixture = FIXTURES[(env.LOAD_CHECK_FIXTURE || 'cover-all') as Fixture]?.jobs
  const jobs = pluginLoadCheckJobs.filter(
    (job) =>
      ('fixture' in job ? job.fixture : PLUGIN) === fixture &&
      (!env.LOAD_CHECK_HARNESS || job.harness === env.LOAD_CHECK_HARNESS) &&
      (!env.LOAD_CHECK_SCOPE || job.scope === env.LOAD_CHECK_SCOPE),
  )
  if (!jobs.length)
    throw new Error(
      `No load-check job for LOAD_CHECK_HARNESS=${env.LOAD_CHECK_HARNESS} LOAD_CHECK_SCOPE=${env.LOAD_CHECK_SCOPE} ` +
        `LOAD_CHECK_FIXTURE=${env.LOAD_CHECK_FIXTURE}`,
    )
  return jobs
}

export const passed = (report: LoadCheckReport) => report.checks.length > 0 && report.checks.every((item) => item.ok)

export interface LoadCheckRun {
  job: PluginLoadCheckJob
  fixture: Fixture
}

/** The job's name as its matrix row shows it, without the OS. */
export const runName = ({job, fixture}: LoadCheckRun) =>
  `${job.harness}, ${job.scope} scope${fixture === 'cover-all' ? '' : `, ${fixture}`}`

/**
 * The runs the CI matrix env selects: `LOAD_CHECK_FIXTURE=all` is every job in `pluginLoadCheckJobs` with its own
 * fixture (the macOS row, spec 0008 §8); any other fixture is `selectJobs` with that fixture.
 */
export function selectRuns(env: Record<string, string | undefined>): LoadCheckRun[] {
  if (env.LOAD_CHECK_FIXTURE === MACOS_SEQUENCE.fixture) {
    if (env.LOAD_CHECK_HARNESS || env.LOAD_CHECK_SCOPE)
      throw new Error(`LOAD_CHECK_FIXTURE=${MACOS_SEQUENCE.fixture} runs every job; set no harness or scope`)
    return pluginLoadCheckJobs.map((job) => ({job, fixture: 'fixture' in job ? job.fixture : PLUGIN}))
  }
  const fixture = (env.LOAD_CHECK_FIXTURE || PLUGIN) as Fixture
  if (!Object.hasOwn(FIXTURES, fixture)) throw new Error(`Unknown LOAD_CHECK_FIXTURE=${fixture}`)
  return selectJobs(env).map((job) => ({job, fixture}))
}

/**
 * No job starts after this, and none runs past it: the macOS row runs every job within the 10-minute lane budget, and
 * a hung job must still leave every job reported by name before the runner is killed.
 */
export const SEQUENCE_BUDGET_MS = 8 * 60 * 1000

const cell = (text: string) => text.replaceAll('|', '\\|')

export interface RunDependencies {
  check: (run: LoadCheckRun, deadline: number) => Promise<LoadCheckReport>
  log: (line: string) => void
  /** Appends Markdown to the job summary; each job's line is written as soon as it finishes. */
  summary: (markdown: string) => void
  /** Prints GitHub error annotations for failed jobs. */
  annotate: boolean
  now: () => number
}

/**
 * Runs each job in turn, each on its own: a failure never stops a later job. Every job is reported by name, in the log
 * and the summary, and the result is true only if every job passed.
 */
export async function runLoadChecks(runs: readonly LoadCheckRun[], deps: RunDependencies): Promise<boolean> {
  const deadline = deps.now() + SEQUENCE_BUDGET_MS
  const failed: string[] = []
  deps.summary('### Plugin load check\n\n| Job | Result | Mode | Seconds |\n| --- | --- | --- | --- |\n')
  for (const run of runs) {
    const name = runName(run)
    if (deps.now() >= deadline) {
      failed.push(name)
      deps.log(`FAIL ${name} (not started: the ${SEQUENCE_BUDGET_MS / 60000}-minute sequence budget ran out)`)
      deps.summary(`| ${name} | FAIL | not started: the sequence budget ran out | 0 |\n`)
      continue
    }
    deps.log(`== plugin load check: ${name} ==`)
    const started = deps.now()
    const report = await deps.check(run, deadline).catch((error): LoadCheckReport => ({
      job: run.job,
      mode: 'not reached',
      checks: [check('load check ran', false, String(error).slice(-TRANSCRIPT_CHARS))],
      transcript: [],
    }))
    const seconds = Math.round((deps.now() - started) / 1000)
    // Details of passing checks are noise in the job log; a failure prints its detail and the transcript.
    for (const item of report.checks) deps.log(JSON.stringify(item.ok ? {check: item.check, ok: true} : item))
    const ok = passed(report)
    deps.log(`${ok ? 'PASS' : 'FAIL'} ${name} (mode: ${report.mode})`)
    if (report.cleanup) {
      deps.log(`WARN ${name}: sandbox cleanup failed: ${report.cleanup}`)
      if (deps.annotate)
        deps.log(`::warning title=plugin-load-check (${name})::sandbox cleanup failed: ${report.cleanup}`)
    }
    deps.summary(`| ${name} | ${ok ? 'PASS' : 'FAIL'} | ${cell(report.mode)} | ${seconds} |\n`)
    if (ok) continue
    failed.push(name)
    for (const entry of report.transcript) deps.log(`--- ${entry.label}\n${entry.text}`)
  }
  if (runs.length > 1) deps.log(`plugin load check: ${runs.length - failed.length} of ${runs.length} jobs passed`)
  for (const name of failed) {
    deps.log(`FAIL ${name}`)
    if (deps.annotate)
      deps.log(`::error title=plugin-load-check (${name})::${name} failed; see its FAIL line in the log`)
  }
  return failed.length === 0
}

if (import.meta.main) {
  let runs: LoadCheckRun[] = []
  try {
    runs = selectRuns(process.env)
  } catch (error) {
    console.error((error as Error).message)
    process.exit(1)
  }
  const summaryFile = process.env.GITHUB_STEP_SUMMARY
  const forceFallback = process.env.LOAD_CHECK_FORCE_FALLBACK === '1'
  const ok = await runLoadChecks(runs, {
    check: ({job, fixture}, deadline) => loadCheck(job, fixture, forceFallback, deadline),
    log: (line) => console.log(line),
    summary: (markdown) => {
      if (summaryFile) appendFileSync(summaryFile, markdown)
    },
    annotate: process.env.GITHUB_ACTIONS === 'true',
    now: () => performance.now(),
  })
  process.exitCode = ok ? 0 : 1
}
