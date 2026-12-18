/**
 * E2E tests for native plugin sources in `forge plugin validate` and `forge sync` (spec 0006).
 *
 * Covers AC-7 (#108), AC-23, the e2e halves of AC-4, AC-11, AC-12, AC-15 and AC-17.
 */

import {readdirSync} from 'node:fs'
import {cp, mkdir, readFile} from 'node:fs/promises'
import {join, relative} from 'node:path'

import {snapshot} from '@test-helpers/snapshot'
import {describe, expect, it} from 'bun:test'

import {buildConfigYaml, writeConfig} from '@e2e/fixtures'
import {CRUCIBLE_LOOP_DIR, CRUCIBLE_LOOP_GIT, NATIVE_CLAUDE_DIR} from '@e2e/fixtures/plugin-packages'
import {createBareRepo, runCommand, useTmpDir} from '@e2e/framework'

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

/** A project syncing crucible-loop to Droid and Claude Code from `source`, with a HOME of its own. */
async function setup(source: string, extra = '', name = 'project') {
  const dir = join(getDir(), name)
  const proj = join(dir, 'proj')
  const home = join(dir, 'home')
  await mkdir(home, {recursive: true})
  await writeConfig(
    proj,
    buildConfigYaml({assistants: ['droid', 'claude-code']}) +
      `plugins:\n  - name: crucible-loop\n    source: ${source}\n` +
      extra,
  )
  const cache = join(proj, '.crucible', 'plugins')
  /** The tree a harness installs, from the catalog forge wrote for it. */
  const tree = async (catalog: '.factory-plugin' | '.claude-plugin') => {
    const {plugins} = await readJson(join(cache, catalog, 'marketplace.json'))
    expect(plugins.map((plugin: {name: string}) => plugin.name)).toEqual(['crucible-loop'])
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

describe('forge plugin validate reports (AC-23)', () => {
  it('ends with one summary line per harness', async () => {
    const result = await runCommand(getDir(), 'plugin', ['validate', CRUCIBLE_LOOP_DIR])
    expect(result.output.trimEnd().split('\n').slice(-2)).toEqual([
      '  claude-code: 6 skills, 5 agents (3 approximated), 1 hook (approximated: commandRegex mapped to if)',
      '  droid: 6 skills, 5 agents, 1 hook',
    ])
    const json = JSON.parse((await runCommand(getDir(), 'plugin', ['validate', CRUCIBLE_LOOP_DIR, '--json'])).stdout)
    expect(json.summary).toEqual([
      'claude-code: 6 skills, 5 agents (3 approximated), 1 hook (approximated: commandRegex mapped to if)',
      'droid: 6 skills, 5 agents, 1 hook',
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
      '| Native path | `droid` layout | `claude-code` layout | Dialect |',
      'Forge delivers one plugin to Droid and Claude Code and lists every change it made per harness. With ' +
        '`compile.enabled: false`, skill, command, agent and output-style files are byte-identical. Under the ' +
        'defaults, only the edits listed in the compile manifest are allowed.',
      '| Feature | Droid | Claude Code | What forge does |',
      '| `commandRegex` | Filters `Execute` calls | Handler `if`: one rule, tested per subcommand | Simple patterns ' +
        'become `if` rules, one handler copy per alternative, `approximated`; one that does not compile drops the ' +
        'group (Droid ignores it); others removed with a warning line. A Claude Code version that ignores `if` would ' +
        'run every copy on each Bash call |',
      '| `DROID_`/`FACTORY_` variables |',
    ])
      expect(doc.replace(/ +\|/g, ' |').replace(/\| +/g, '| ')).toContain(text)
  })
})
