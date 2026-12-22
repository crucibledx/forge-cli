/**
 * E2E tests for native plugin sources in `forge plugin validate` and `forge sync` (specs 0006 and 0007).
 *
 * Covers 0006 AC-7 (#108), AC-23, the e2e halves of AC-4, AC-11, AC-12, AC-15 and AC-17; 0007 AC-9 and the e2e half
 * of AC-4.
 */

import {existsSync, readdirSync} from 'node:fs'
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises'
import {join, relative} from 'node:path'

import {snapshot} from '@test-helpers/snapshot'
import {configFilePath} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {hashPluginFiles} from '@domain/plugins'
import {buildConfigYaml, writeConfig} from '@e2e/fixtures'
import {
  CRUCIBLE_LOOP_DIR,
  CRUCIBLE_LOOP_GIT,
  fixtureFiles,
  NATIVE_CLAUDE_BARE_DIR,
  NATIVE_CLAUDE_DIR,
  NATIVE_CLAUDE_VERSIONLESS_DIR,
  NATIVE_CODEX_DIR,
  NATIVE_CODEX_GIT,
  VERSIONLESS_GIT_INSIDE,
  VERSIONLESS_GIT_OUTSIDE,
  VERSIONLESS_GIT_V1,
} from '@e2e/fixtures/plugin-packages'
import {addBranchToBareRepo, createBareRepo, runCommand, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-sync-native')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'))
const files = (root: string) =>
  readdirSync(root, {recursive: true, withFileTypes: true})
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort()
/** Frontmatter and body of a Markdown file; the body is everything after the closing `---` line. */
const split = (text: string) => {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text)
  return match ? {frontmatter: match[1], body: text.slice(match[0].length)} : {frontmatter: '', body: text}
}

const LAYOUT_LINES = [
  '  layout: droid (.factory-plugin/plugin.json), read in place',
  '    droids/ → Droid droids, Claude Code agents',
  '  Portability for claude-code:',
]
const MAPPED_LINES = [
  'approximated agent researcher: dropped LS: no Claude Code counterpart',
  'approximated agent spec-reviewer-product: dropped LS: no Claude Code counterpart',
  'approximated agent verifier: dropped LS: no Claude Code counterpart',
  'approximated hook PreToolUse/Execute: commandRegex mapped to if Bash(*git push*), Bash(*gh pr merge*), ' +
    'Bash(*gh api *merge*); Claude Code tests each subcommand and runs the hook when it cannot split a command; a ' +
    'command matching several patterns runs it once per pattern',
]
const IF_RULES = ['Bash(*git push*)', 'Bash(*gh pr merge*)', 'Bash(*gh api *merge*)']
const AGENTS = ['code-reviewer', 'researcher', 'spec-reviewer-arch', 'spec-reviewer-product', 'verifier']
const COMPILE_DISABLED_LINES = [...AGENTS, 'hooks'].map(
  (name) => `approximated ${name === 'hooks' ? 'hook' : 'agent'} ${name}: tool names not mapped (compile is disabled)`,
)
/** AC-21's part 1 lines, which the §5 tables replace. */
const INTERIM = /tool names not mapped: |arrives with forge-cli#115 part 2/

/** A project syncing `plugin` (crucible-loop) to Droid and Claude Code from `source`, with a HOME of its own. */
async function setup(source: string, extra = '', name = 'project', plugin = 'crucible-loop') {
  const dir = join(getDir(), name)
  const proj = join(dir, 'proj')
  const home = join(dir, 'home')
  await mkdir(home, {recursive: true})
  await writeConfig(
    proj,
    buildConfigYaml({assistants: ['droid', 'claude-code']}) +
      `plugins:\n  - name: ${plugin}\n    source: ${source}\n` +
      extra,
  )
  const cache = join(proj, '.crucible', 'plugins')
  /** The tree a harness installs, from the catalog forge wrote for it. */
  const tree = async (catalog: '.factory-plugin' | '.claude-plugin') => {
    const {plugins} = await readJson(join(cache, catalog, 'marketplace.json'))
    expect(plugins.map((entry: {name: string}) => entry.name)).toEqual([plugin])
    return join(cache, plugins[0].source)
  }
  return {dir, proj, home, cache, tree, sync: (...args: string[]) => runCommand(proj, 'sync', args, {HOME: home})}
}
const local = (path: string) => `{type: local, path: ${JSON.stringify(path)}}`

describe('forge plugin validate on native layouts (AC-7, AC-15)', () => {
  it('accepts crucible-loop with the droid layout lines and never asks for plugin.json', async () => {
    const result = await runCommand(getDir(), 'plugin', ['validate', CRUCIBLE_LOOP_DIR])
    expect(result.exitCode).toBe(0)
    const lines = result.output.split('\n')
    const at = lines.indexOf('  ✓ Plugin crucible-loop@0.1.0 is valid')
    expect(lines.slice(at + 1, at + 1 + LAYOUT_LINES.length)).toEqual(LAYOUT_LINES)
    for (const line of MAPPED_LINES) expect(result.output).toContain(`    ${line}`)
    expect(result.output).not.toMatch(INTERIM)
    expect(result.output).not.toContain('plugin.json: missing')
    expect(
      JSON.parse((await runCommand(getDir(), 'plugin', ['validate', CRUCIBLE_LOOP_DIR, '--json'])).stdout),
    ).toMatchObject({valid: true, name: 'crucible-loop', layout: 'droid', manifestPath: '.factory-plugin/plugin.json'})
  })

  it('prints the claude-code layout and each remapped path for native-claude', async () => {
    const result = await runCommand(getDir(), 'plugin', ['validate', NATIVE_CLAUDE_DIR])
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain(
      [
        '  layout: claude-code (.claude-plugin/plugin.json), read in place',
        '    droids/ → Droid droids only',
        '    mcp.json → .mcp.json, Droid only',
      ].join('\n'),
    )
  })
})

describe('forge sync installs crucible-loop (AC-7, #108)', () => {
  it('from a local path into both harnesses; a second sync with the cache kept changes nothing (AC-4)', async () => {
    const {proj, cache, tree, sync} = await setup(local(CRUCIBLE_LOOP_DIR))
    const first = await sync()
    expect(first.exitCode).toBe(0)
    expect(first.output).toContain('crucible-loop (droid layout) 0.1.0: resolved and locked')
    for (const line of MAPPED_LINES) expect(first.output).toContain(`        ${line}`)
    expect(first.output).not.toMatch(INTERIM)
    expect(first.output).not.toContain('compile is disabled')

    const droid = await readJson(join(proj, '.factory/settings.local.json'))
    const claude = await readJson(join(proj, '.claude/settings.local.json'))
    const [marketplace] = Object.keys(droid.extraKnownMarketplaces)
    expect(droid.enabledPlugins).toEqual({[`crucible-loop@${marketplace}`]: true})
    expect(claude.enabledPlugins).toEqual({[`crucible-loop@${marketplace}`]: true})
    expect(files(await tree('.claude-plugin'))).toContain('.claude-plugin/plugin.json')

    // Defaults: bodies, bundled files and droids byte-identical; frontmatter differs only by listed edits.
    const droidTree = await tree('.factory-plugin')
    const manifest = await readJson(join(proj, '.crucible/compile/droid.json'))
    const edited = new Set(
      manifest.components
        .filter((row: {diagnostics: unknown[]}) => row.diagnostics.length)
        .map((row: {id: string}) => row.id),
    )
    const skills = files(join(CRUCIBLE_LOOP_DIR, 'skills'))
    expect(files(join(droidTree, 'skills'))).toEqual(skills)
    for (const path of skills) {
      const [source, delivered] = await Promise.all(
        [CRUCIBLE_LOOP_DIR, droidTree].map((root) => readFile(join(root, 'skills', path), 'utf8')),
      )
      if (!path.endsWith('/SKILL.md')) expect([path, delivered]).toEqual([path, source])
      else {
        expect([path, split(delivered).body]).toEqual([path, split(source).body])
        if (delivered !== source) expect(edited).toContain(`crucible-loop/skill/${path.split('/')[0]}`)
      }
    }
    // AC-11, AC-12: Claude Code gets Claude tool names and the Bash matcher, by targeted edit.
    const claudeTree = await tree('.claude-plugin')
    const tools = async (name: string) =>
      /^tools: (.*)$/m.exec(split(await readFile(join(claudeTree, 'agents', `${name}.md`), 'utf8')).frontmatter)?.[1]
    expect(await tools('verifier')).toBe('[Read, Grep, Glob, Bash]')
    expect(await tools('researcher')).toBe('[Read, Grep, Glob, WebSearch, WebFetch]')
    const hooks = await readFile(join(claudeTree, 'hooks/hooks.json'), 'utf8')
    expect(JSON.parse(hooks).hooks.PreToolUse.map((group: object) => Object.keys(group))).toEqual([
      ['matcher', 'hooks'],
    ])
    expect(JSON.parse(hooks).hooks.PreToolUse[0].matcher).toBe('Bash')
    // AC-6: the commandRegex became one handler copy per alternative, each with its if rule.
    expect(JSON.parse(hooks).hooks.PreToolUse[0].hooks.map((handler: {if?: string}) => handler.if)).toEqual(IF_RULES)

    // AC-17: droids, the verifier with Droid tool names included, reach Droid byte-identical.
    for (const path of files(join(CRUCIBLE_LOOP_DIR, 'droids')))
      expect(await readFile(join(droidTree, 'agents', path), 'utf8')).toBe(
        await readFile(join(CRUCIBLE_LOOP_DIR, 'droids', path), 'utf8'),
      )

    const lock = await readFile(join(proj, '.crucible/forge.lock'), 'utf8')
    const cached = await snapshot(cache)
    const second = await sync()
    expect(second.exitCode).toBe(0)
    expect(second.output).not.toContain('resolved and locked')
    expect(await readFile(join(proj, '.crucible/forge.lock'), 'utf8')).toBe(lock)
    expect(await snapshot(cache)).toEqual(cached)
  })

  it('with compile.enabled: false, the Droid tree is the source skills and droids byte for byte', async () => {
    const {tree, sync} = await setup(local(CRUCIBLE_LOOP_DIR), 'compile:\n  enabled: false\n')
    const result = await sync()
    expect(result.exitCode).toBe(0)
    // AC-12: nothing is mapped for Claude Code, and each Droid-dialect agent and hook says so.
    for (const line of COMPILE_DISABLED_LINES) expect(result.output).toContain(`        ${line}`)
    expect(result.output).not.toContain('no Claude Code counterpart')
    const claudeHooks = await readJson(join(await tree('.claude-plugin'), 'hooks/hooks.json'))
    expect(claudeHooks.hooks.PreToolUse[0].matcher).toBe('Execute')
    expect(claudeHooks.hooks.PreToolUse[0].hooks.map((handler: {if?: string}) => handler.if)).toEqual(IF_RULES)
    const droidTree = await tree('.factory-plugin')
    for (const [delivered, source] of [
      ['skills', 'skills'],
      ['agents', 'droids'],
    ]) {
      expect(files(join(droidTree, delivered))).toEqual(files(join(CRUCIBLE_LOOP_DIR, source)))
      for (const path of files(join(CRUCIBLE_LOOP_DIR, source)))
        expect(await readFile(join(droidTree, delivered, path))).toEqual(
          await readFile(join(CRUCIBLE_LOOP_DIR, source, path)),
        )
    }
  })

  it('from a git source with path: plugins/crucible-loop, locking the same content as the local copy', async () => {
    const localSetup = await setup(local(CRUCIBLE_LOOP_DIR), '', 'local')
    expect((await localSetup.sync()).exitCode).toBe(0)
    const localLock = await readJson(join(localSetup.proj, '.crucible/forge.lock'))

    const url = await createBareRepo(getDir(), CRUCIBLE_LOOP_GIT)
    const {proj, sync} = await setup(`{type: git, url: ${JSON.stringify(url)}, path: plugins/crucible-loop}`, '', 'git')
    const result = await sync()
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('crucible-loop (droid layout) 0.1.0: resolved and locked')
    const lock = await readJson(join(proj, '.crucible/forge.lock'))
    expect(lock.plugins[0]).toMatchObject({source: {type: 'git', path: 'plugins/crucible-loop'}})
    expect(lock.plugins[0].contentHash).toBe(localLock.plugins[0].contentHash)
    expect(lock.plugins[0].outputs).toEqual(localLock.plugins[0].outputs)
  })
})

describe('versionless Claude Code plugins (AC-1, AC-2 part 3)', () => {
  const VERSIONLESS = 'native-claude-versionless'
  /** `0.0.0+content-<h>`, `<h>` from the fixture's skills-lock v2 hash computed here, not by the command. */
  const synthesized = (dir: string) => `0.0.0+content-${hashPluginFiles(fixtureFiles(dir)).slice(0, 12)}`

  it('validate prints the manifest-less layout line and the synthesized version line, in text and --json', async () => {
    const version = synthesized(NATIVE_CLAUDE_BARE_DIR)
    // Spec 0008 §2: greet's body uses $ARGUMENTS, so Codex does not turn it into a skill.
    const skipLine = 'Codex skips command greet: uses arguments, templates, shell or file includes'
    const result = await runCommand(getDir(), 'plugin', ['validate', NATIVE_CLAUDE_BARE_DIR])
    expect(result.exitCode).toBe(0)
    expect(result.output.trimEnd().split('\n')).toEqual([
      `  ✓ Plugin native-claude-bare@${version} is valid`,
      '  layout: claude-code (no manifest), read in place',
      `    version: ${version} (synthesized: no manifest)`,
      '  Portability for claude-code:',
      '    every component is delivered natively',
      '  Portability for droid:',
      '    every component is delivered natively',
      '  Portability for codex:',
      `    warning command greet: ${skipLine}`,
      '  claude-code: 1 skill, 1 command',
      '  droid: 1 skill, 1 command',
      '  codex: 1 skill, 1 command (1 warning)',
    ])
    const json = JSON.parse(
      (await runCommand(getDir(), 'plugin', ['validate', NATIVE_CLAUDE_BARE_DIR, '--json'])).stdout,
    )
    expect(json).toEqual({
      valid: true,
      name: 'native-claude-bare',
      version,
      versionSynthesized: true,
      layout: 'claude-code',
      manifestPath: null,
      errors: [],
      warnings: [],
      portability: {
        'claude-code': [],
        codex: [{kind: 'command', name: 'greet', status: 'warning', detail: skipLine}],
        droid: [],
      },
      summary: [
        'claude-code: 1 skill, 1 command',
        'droid: 1 skill, 1 command',
        'codex: 1 skill, 1 command (1 warning)',
      ],
    })
  })
  it('validate names a manifest without "version", and --json says false for a declared version', async () => {
    const version = synthesized(NATIVE_CLAUDE_VERSIONLESS_DIR)
    const result = await runCommand(getDir(), 'plugin', ['validate', NATIVE_CLAUDE_VERSIONLESS_DIR])
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain(
      [
        `  ✓ Plugin ${VERSIONLESS}@${version} is valid`,
        '  layout: claude-code (.claude-plugin/plugin.json), read in place',
        `    version: ${version} (synthesized: .claude-plugin/plugin.json has no "version")`,
      ].join('\n'),
    )
    const json = async (dir: string) =>
      JSON.parse((await runCommand(getDir(), 'plugin', ['validate', dir, '--json'])).stdout)
    expect(await json(NATIVE_CLAUDE_VERSIONLESS_DIR)).toMatchObject({version, versionSynthesized: true})
    expect(await json(CRUCIBLE_LOOP_DIR)).toMatchObject({version: '0.1.0', versionSynthesized: false})
  })

  /** Each harness's catalog version and tree, and the lock entry. */
  const installed = async (proj: string, cache: string) => {
    const lock = await readJson(join(proj, '.crucible/forge.lock'))
    const entry = lock.plugins[0]
    const catalog = async (dir: string) => (await readJson(join(cache, dir, 'marketplace.json'))).plugins[0]
    const [droid, claude] = await Promise.all([catalog('.factory-plugin'), catalog('.claude-plugin')])
    const manifest = async (plugin: {source: string}) =>
      readJson(join(cache, plugin.source, '.claude-plugin/plugin.json'))
    return {entry, droid, claude, manifests: [await manifest(droid), await manifest(claude)]}
  }

  it('a local plugin: an edit gives both harnesses a new version, catalog entry and cache path, and prunes the old trees', async () => {
    const source = join(getDir(), 'edit', VERSIONLESS)
    await cp(NATIVE_CLAUDE_VERSIONLESS_DIR, source, {recursive: true})
    const {proj, cache, sync} = await setup(local(source), '', 'edit', VERSIONLESS)
    const first = await sync()
    expect(first.exitCode).toBe(0)
    const v1 = synthesized(source)
    expect(first.output).toContain(
      `${VERSIONLESS} (claude-code layout) ${v1}: resolved and locked (version synthesized from content)`,
    )
    const before = await installed(proj, cache)
    expect(before.entry.version).toBe(v1)
    expect(before.droid.version).toStartWith(v1)
    expect(before.claude.version).toStartWith(v1.replace('+', '-'))
    expect(before.entry.emitted['claude-code']).toBe(before.claude.version)
    expect(before.manifests.map((m: {name: string; version: string}) => [m.name, m.version])).toEqual([
      [VERSIONLESS, before.droid.version],
      [VERSIONLESS, before.claude.version],
    ])

    await writeFile(
      join(source, 'skills/hello/SKILL.md'),
      '---\nname: hello\ndescription: Say hello.\n---\n\nEdited.\n',
    )
    const second = await sync()
    expect(second.exitCode).toBe(0)
    const v2 = synthesized(source)
    expect(v2).not.toBe(v1)
    const after = await installed(proj, cache)
    expect(after.entry.version).toBe(v2)
    expect(after.droid.version).toStartWith(v2)
    expect(after.claude.version).toStartWith(v2.replace('+', '-'))
    for (const harness of ['droid', 'claude'] as const) {
      expect(after[harness].source).not.toBe(before[harness].source)
      expect(existsSync(join(cache, after[harness].source))).toBe(true)
      expect(existsSync(join(cache, before[harness].source))).toBe(false)
    }
  })

  it('a git source: a commit outside the plugin path changes nothing, one inside it moves both versions', async () => {
    const url = await createBareRepo(getDir(), VERSIONLESS_GIT_V1)
    await addBranchToBareRepo(getDir(), url, 'outside', VERSIONLESS_GIT_OUTSIDE)
    await addBranchToBareRepo(getDir(), url, 'inside', VERSIONLESS_GIT_INSIDE)
    const git = (ref: string) => `{type: git, url: ${JSON.stringify(url)}, path: plugins/${VERSIONLESS}, ref: ${ref}}`
    const first = await setup(git('main'), '', 'git', VERSIONLESS)
    expect((await first.sync()).exitCode).toBe(0)
    const v1 = await installed(first.proj, first.cache)

    const project = configFilePath(first.proj)
    const config = await readFile(project, 'utf8')
    await writeFile(project, config.replace('ref: main', 'ref: outside'))
    const outside = await first.sync()
    expect(outside.output).toContain('relocked (source descriptor changed)')
    const v2 = await installed(first.proj, first.cache)
    expect(v2.entry.resolved).not.toBe(v1.entry.resolved)
    expect([v2.entry.version, v2.entry.emitted, v2.droid, v2.claude, v2.manifests]).toEqual([
      v1.entry.version,
      v1.entry.emitted,
      v1.droid,
      v1.claude,
      v1.manifests,
    ])

    await writeFile(project, config.replace('ref: main', 'ref: inside'))
    expect((await first.sync()).exitCode).toBe(0)
    const v3 = await installed(first.proj, first.cache)
    expect(v3.entry.version).not.toBe(v1.entry.version)
    expect(v3.droid.version).not.toBe(v1.droid.version)
    expect(v3.claude.version).not.toBe(v1.claude.version)
    expect(v3.manifests.map((m: {version: string}) => m.version)).toEqual([v3.droid.version, v3.claude.version])
  })
})
describe('Codex plugin sources (spec 0007 AC-4, AC-9)', () => {
  const CODEX_LAYOUT = '  layout: codex (.codex-plugin/plugin.json), read in place'
  const LINES = [
    'dropped hook Notification: Codex does not run Notification hooks',
    'dropped hook PostToolUse/update_plan: no Droid tool matches',
    'approximated hook SubagentStart/worker: Claude Code tests this matcher against agent_type, Codex against ' +
      'codex_agent_type',
    'approximated file scripts/start.sh: references $PLUGIN_ROOT, which Claude Code does not set; not rewritten',
    'approximated mcp workspace: oauth.callback_port not carried',
    'dropped mcp disabled: disabled in Codex',
    'approximated skill skills/hello/deep/SKILL.md: Droid and Claude Code load only skills/<name>/SKILL.md; this ' +
      'skill ships as a file of skill hello',
  ]
  const TREE = [
    '.claude-plugin/plugin.json',
    '.mcp.json',
    'README.md',
    'assets/notes.txt',
    'commands/greet.md',
    'hooks/check.sh',
    'hooks/hooks.json',
    'mcp/server.js',
    'scripts/start.sh',
    'skills/hello/SKILL.md',
    'skills/hello/deep/SKILL.md',
    'skills/hello/reference.md',
  ]

  it('validate prints the codex layout line and the per-harness lines, in text and --json', async () => {
    const result = await runCommand(getDir(), 'plugin', ['validate', NATIVE_CODEX_DIR])
    expect(result.exitCode).toBe(0)
    const lines = result.output.split('\n')
    const at = lines.indexOf('  ✓ Plugin native-codex@1.2.0 is valid')
    expect(lines.slice(at + 1, at + 4)).toEqual([
      CODEX_LAYOUT,
      '    .mcp.json → .mcp.json (converted)',
      '  Portability for claude-code:',
    ])
    for (const line of LINES) expect(result.output).toContain(`    ${line}`)
    const summary = (harness: string) =>
      `${harness}: 1 skill (1 approximated), 1 command, 1 hook (1 approximated, 1 dropped), 1 MCP config ` +
      '(1 approximated, 1 dropped, 1 warning), 3 manifest fields dropped'
    // Spec 0008 §2: a Codex-layout source reaches Codex unchanged, so Codex gets no line.
    const codex = 'codex: 1 skill, 1 command, 1 hook, 1 MCP config'
    expect(lines.filter(Boolean).slice(-3)).toEqual([
      `  ${summary('claude-code')}`,
      `  ${summary('droid')}`,
      `  ${codex}`,
    ])
    const json = JSON.parse((await runCommand(getDir(), 'plugin', ['validate', NATIVE_CODEX_DIR, '--json'])).stdout)
    expect(json.summary).toEqual([summary('claude-code'), summary('droid'), codex])
    expect(json.portability.codex).toEqual([])
    expect(json).toMatchObject({
      valid: true,
      name: 'native-codex',
      version: '1.2.0',
      versionSynthesized: false,
      layout: 'codex',
      manifestPath: '.codex-plugin/plugin.json',
      errors: [],
    })
    expect(json.portability.droid).toContainEqual({
      kind: 'mcp',
      name: 'disabled',
      status: 'dropped',
      detail: 'disabled in Codex',
    })
  })

  it('the sync plan and report show (codex layout); a second sync with the cache kept changes nothing', async () => {
    const {proj, home, cache, tree, sync} = await setup(local(NATIVE_CODEX_DIR), '', 'codex', 'native-codex')
    const plan = await runCommand(proj, 'sync', ['--dry-run'], {HOME: home})
    expect(plan.exitCode).toBe(0)
    expect(plan.output).toContain('native-codex (codex layout) 1.2.0')
    const first = await sync()
    expect(first.exitCode).toBe(0)
    expect(first.output).toContain('native-codex (codex layout) 1.2.0: resolved and locked')
    for (const line of LINES) expect(first.output).toContain(line)
    for (const catalog of ['.factory-plugin', '.claude-plugin'] as const) {
      const root = await tree(catalog)
      expect(files(root).filter((path) => !path.startsWith('.factory-plugin/'))).toEqual(TREE)
      expect(await readFile(join(root, 'skills/hello/deep/SKILL.md'))).toEqual(
        await readFile(join(NATIVE_CODEX_DIR, 'skills/hello/deep/SKILL.md')),
      )
      const {mcpServers} = await readJson(join(root, '.mcp.json'))
      expect(mcpServers.local).toMatchObject({type: 'stdio', command: '${CLAUDE_PLUGIN_ROOT}/scripts/start.sh'})
      expect(mcpServers.disabled).toBeUndefined()
    }
    const lock = await readFile(join(proj, '.crucible/forge.lock'), 'utf8')
    const cached = await snapshot(cache)
    const second = await sync()
    expect(second.exitCode).toBe(0)
    expect(second.output).not.toContain('resolved and locked')
    expect(await readFile(join(proj, '.crucible/forge.lock'), 'utf8')).toBe(lock)
    expect(await snapshot(cache)).toEqual(cached)
  })

  it("from a git source with path:, locking the local copy's content; a second sync changes nothing (AC-4)", async () => {
    const localSetup = await setup(local(NATIVE_CODEX_DIR), '', 'codex-local', 'native-codex')
    expect((await localSetup.sync()).exitCode).toBe(0)
    const localLock = await readJson(join(localSetup.proj, '.crucible/forge.lock'))

    const url = await createBareRepo(getDir(), NATIVE_CODEX_GIT)
    const source = `{type: git, url: ${JSON.stringify(url)}, path: plugins/native-codex}`
    const {proj, cache, sync} = await setup(source, '', 'codex-git', 'native-codex')
    const first = await sync()
    expect(first.exitCode).toBe(0)
    expect(first.output).toContain('native-codex (codex layout) 1.2.0: resolved and locked')
    const lock = await readJson(join(proj, '.crucible/forge.lock'))
    expect(lock.plugins[0]).toMatchObject({source: {type: 'git', path: 'plugins/native-codex'}})
    expect(lock.plugins[0].contentHash).toBe(localLock.plugins[0].contentHash)
    const text = await readFile(join(proj, '.crucible/forge.lock'), 'utf8')
    const cached = await snapshot(cache)
    const second = await sync()
    expect(second.exitCode).toBe(0)
    expect(second.output).not.toContain('resolved and locked')
    expect(await readFile(join(proj, '.crucible/forge.lock'), 'utf8')).toBe(text)
    expect(await snapshot(cache)).toEqual(cached)
  })
})
describe('forge plugin validate reports (AC-23)', () => {
  it('ends with one summary line per harness', async () => {
    const result = await runCommand(getDir(), 'plugin', ['validate', CRUCIBLE_LOOP_DIR])
    expect(result.output.trimEnd().split('\n').slice(-3)).toEqual([
      '  claude-code: 6 skills, 5 agents (3 approximated), 1 hook (approximated: commandRegex mapped to if)',
      '  droid: 6 skills, 5 agents, 1 hook',
      '  codex: 6 skills, 5 agents (5 dropped), 1 hook (1 warning)',
    ])
    const json = JSON.parse((await runCommand(getDir(), 'plugin', ['validate', CRUCIBLE_LOOP_DIR, '--json'])).stdout)
    expect(json.summary).toEqual([
      'claude-code: 6 skills, 5 agents (3 approximated), 1 hook (approximated: commandRegex mapped to if)',
      'droid: 6 skills, 5 agents, 1 hook',
      'codex: 6 skills, 5 agents (5 dropped), 1 hook (1 warning)',
    ])
  })

  const INSTALLED = [
    ['Claude Code', '.claude/plugins/cache/their-marketplace/crucible-loop/0.1.0'],
    ['Droid', '.factory/plugins/cache/their-marketplace/crucible-loop'],
  ]
  it.each(INSTALLED)("warns when the path is %s's installed copy, and not for a source", async (_name, path) => {
    const home = join(getDir(), 'home')
    await cp(CRUCIBLE_LOOP_DIR, join(home, path), {recursive: true})
    const warning = (shown: string) =>
      `⚠ ${shown} is a harness's installed copy (renamed on install); point forge at the plugin's source`
    const inside = await runCommand(home, 'plugin', ['validate', path], {HOME: home})
    expect(inside.exitCode).toBe(0)
    expect(inside.output).toContain(warning(path))
    const outside = await runCommand(getDir(), 'plugin', ['validate', CRUCIBLE_LOOP_DIR], {HOME: home})
    expect(outside.output).not.toContain('installed copy')
    const json = JSON.parse((await runCommand(home, 'plugin', ['validate', path, '--json'], {HOME: home})).stdout)
    expect(json.warnings).toContain(warning(path).slice(2))
  })

  it('warns when sync installs a local plugin from an installed copy', async () => {
    const path = join(getDir(), 'project', 'home', INSTALLED[1][1])
    await cp(CRUCIBLE_LOOP_DIR, path, {recursive: true})
    const {sync} = await setup(local(path))
    const result = await sync()
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain(
      `${path} is a harness's installed copy (renamed on install); point forge at the plugin's source`,
    )
  })
})

describe('docs/plugins.md native plugin sources (AC-15)', () => {
  it('has the section, the path table, the promise, the migration how-to and Known differences', async () => {
    const doc = (await readFile(join(import.meta.dir, '../../../docs/plugins.md'), 'utf8')).replace(/\s+/g, ' ')
    for (const text of [
      '## Native plugin sources',
      '### Migrate a plugin',
      '### Known differences',
      '| Native path | `droid` layout | `claude-code` layout | `codex` layout | Dialect |',
      'Forge delivers one plugin to Droid and Claude Code and lists every change it made per harness. With ' +
        '`compile.enabled: false`, skill, command, agent and output-style files are byte-identical. Under the ' +
        'defaults, only the edits listed in the compile manifest are allowed.',
      '| Feature | Droid | Claude Code | What forge does |',
      '| `commandRegex` | Filters `Execute` calls | Handler `if`: one rule, tested per subcommand | Simple patterns ' +
        'become `if` rules, one handler copy per alternative, `approximated`; one that does not compile drops the ' +
        'group (Droid ignores it); others removed with a warning line. A Claude Code version that ignores `if` would ' +
        'run every copy on each Bash call |',
      '| Manifest without `version` | — | Versioned by commit SHA | Synthesized from the content hash: `0.0.0+content-<h>`, ' +
        "Claude Code `0.0.0-content-<h>`; each edit moves the plugin's path, so open sessions need `/reload-plugins` " +
        'or a restart |',
      '| `DROID_`/`FACTORY_` variables |',
    ])
      expect(doc.replace(/ +\|/g, ' |').replace(/\| +/g, '| ')).toContain(text)
  })
})

describe('docs/plugins.md Codex plugin sources (0007 AC-11)', () => {
  it('has the codex detection row, path-mapping column, how-to, Known differences rows and the 0006 note', async () => {
    const read = async (path: string) =>
      (await readFile(join(import.meta.dir, '../../..', path), 'utf8'))
        .replace(/\s+/g, ' ')
        .replace(/ +\|/g, ' |')
        .replace(/\| +/g, '| ')
    const doc = await read('docs/plugins.md')
    for (const text of [
      '| `.codex-plugin/plugin.json` and none of the above | `codex` | `.codex-plugin/plugin.json` |',
      '| Native path | `droid` layout | `claude-code` layout | `codex` layout | Dialect |',
      '### From Codex',
      '| Feature | Codex | Droid / Claude Code | What forge does |',
      '| Apps (`.app.json`), `interface` | Native | None | `dropped` |',
      '| Skills below another skill | Loaded as skills | Only `skills/<name>/SKILL.md` | Shipped as files of the parent, ' +
        '`approximated` |',
      '| `agents/`, root `hooks.json` | Not loaded | Would load | Not delivered |',
      "| MCP `oauth.client_id` | Codex's client | Own client | Not carried; sign in once per harness |",
      '| MCP `env_vars`, timeouts, tool filters | Supported | Not in plugin MCP files | Not carried, named (tool filters warn) |',
      '| MCP `cwd` | Joined to the plugin root | Plugin root (Claude Code); Droid not documented | ' +
        '`${CLAUDE_PLUGIN_ROOT}` form, `./` paths rewritten |',
      '| Hook trust review | Required before plugin hooks run | Runs on install | Docs only: review `hooks/` before ' +
        'syncing |',
      '| `apply_patch` matcher | File edits | `Edit\\|Write` (Droid also `ApplyPatch`) | Mapped (compile on) |',
      '| `PreModelRequest`, `PostModelRequest` | Supported | None | `dropped` |',
      '| `mcp_tool` handler | Supported | Claude Code only | Kept for Claude Code (`approximated`), `dropped` for Droid |',
    ])
      expect(doc).toContain(text)
    expect(doc).not.toContain('not read yet (#138)')
    expect(await read('specs/0006-native-plugin-import.md')).toContain(
      '> **Superseded in part by [0007](0007-codex-plugin-sources.md) (v0.9.0, #138).** Codex layouts are read',
    )
  })
})
